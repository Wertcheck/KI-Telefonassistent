/* Telefonie im Betrieb: Provider-Ereignisse (signierter generischer Webhook, Replay-Schutz, Wiederholung, Dead-Letter), Routing-Zustand,
   Rufnummern-Pool-Pflege (Ruhezeit ablaufen lassen, Warnung bei niedrigem Bestand), Kundenstatus mit Weiterleitungsanleitung und Sandbox-Anrufsimulation.
   Alle Zugriffe auf die Telefonie-Tabellen laufen über SECURITY-DEFINER-Funktionen (Migration 0008); die Kunden-API hat keinen Direktzugriff.
   Echt vs. simuliert: Provider-Ereignisse von einem LIVE-Treiber werden gespeichert und für Routing-Zustand/Betreiberübersicht ausgewertet; sie lösen KEINE Anrufe aus
   (Anrufe kommen ausschließlich über den signierten Voice-Webhook). Die Anrufsimulation gibt es nur mit den Treibern sandbox/test-live und schreibt keine Anrufdatensätze. */
import { ApiError } from './identity.mjs';

const ROUTING_LABEL = { ok: 'Erreichbar', degraded: 'Eingeschränkt', unreachable: 'Nicht erreichbar', unknown: 'Unbekannt' };
const MAX_EVENT_BYTES = 8192;

export function createTelephonyOps({ db, config, telephony, notify, logger = { info() {}, warn() {}, error() {} } }) {
  const caps = () => telephony.capabilities();

  async function routing() {
    const r = (await db.system((c) => c.query('SELECT * FROM telephony_routing_get()'))).rows[0] || {};
    return { state: r.state || 'unknown', label: ROUTING_LABEL[r.state || 'unknown'], detail: r.detail || '', checkedAt: r.checked_at || null };
  }

  /** Wirkung eines (geprüften) Ereignisses. Wirft bei technischen Fehlern → Wiederholung/Dead-Letter. */
  async function apply(ev) {
    switch (ev.type) {
      case 'routing.degraded': case 'routing.unreachable': case 'routing.restored': {
        const state = ev.type === 'routing.restored' ? 'ok' : ev.type === 'routing.degraded' ? 'degraded' : 'unreachable';
        await db.system((c) => c.query('SELECT telephony_routing_set($1,$2)', [state, ev.detail || 'Meldung des Anbieters']));
        return 'processed';
      }
      case 'number.released':
        await db.system((c) => c.query('SELECT telephony_routing_set($1,$2)', ['degraded', 'Anbieter meldet die Freigabe einer Pool-Nummer – Betreiber prüfen (scripts/operator.mjs pool-assignments).']));
        return 'processed';
      case 'call.incoming': case 'call.ended': case 'call.failed':
        return 'processed';   // nur protokolliert: Anrufe und Voice-Sitzungen entstehen über den signierten Voice-Webhook, nie aus diesem Ereignis
      default: return 'ignored';
    }
  }

  async function store(parsed) {
    return (await db.system((c) => c.query('SELECT telephony_event_register($1,$2,$3,$4,$5) AS id', [parsed.eventId, parsed.type, parsed.did, parsed.callRef, JSON.stringify({ detail: parsed.detail || '' })]))).rows[0].id;
  }
  async function finish(id, ev) {
    try { const st = await apply(ev); await db.system((c) => c.query('SELECT telephony_event_done($1,$2,$3)', [id, st, null])); return st; }
    catch (e) {
      const st = (await db.system((c) => c.query('SELECT telephony_event_done($1,$2,$3) AS s', [id, 'failed', String(e.message).slice(0, 200)]))).rows[0].s;
      logger.warn?.('telefonie.ereignis_fehler', { id: String(id), status: st }); return st;   // kein Inhalt im Log
    }
  }

  const self = {
    /** Webhook-Eingang. Rohkörper wurde bereits gelesen; Signatur und Zeitfenster werden hier geprüft. */
    async ingest({ rawBody, headers }) {
      if (Buffer.byteLength(rawBody || '') > MAX_EVENT_BYTES) return { status: 413, body: { error: 'zu_gross' } };
      const v = telephony.verifyWebhook({ headers, rawBody });
      if (!v.ok) { logger.warn?.('telefonie.webhook_abgelehnt', { reason: v.reason }); return { status: 400, body: { error: 'signatur' } }; }
      let payload; try { payload = JSON.parse(rawBody); } catch { return { status: 400, body: { error: 'json' } }; }
      const ev = telephony.parseEvent(payload);
      if (!ev) return { status: 422, body: { error: 'ereignis', message: 'Unbekanntes oder unvollständiges Ereignis.' } };
      const id = await store(ev);
      if (id === null) return { status: 200, body: { ok: true, duplicate: true } };   // Replay: bereits angenommen
      const st = await finish(id, ev);
      return { status: 200, body: { ok: true, status: st } };   // Fehler werden intern wiederholt; der Anbieter muss nicht erneut senden
    },
    /** Wiederholt fällige Ereignisse (Backoff) – periodisch aufgerufen. */
    async processDue() {
      const rows = (await db.system((c) => c.query('SELECT * FROM telephony_event_claim(20)'))).rows;
      const out = { processed: 0, failed: 0, dead: 0 };
      for (const r of rows) {
        const st = await finish(r.id, { type: r.type, did: r.did, callRef: r.call_ref, detail: r.payload?.detail || '' });
        if (st === 'dead') out.dead++; else if (st === 'failed') out.failed++; else out.processed++;
      }
      return out;
    },
    /** Pool-Pflege: Ruhezeiten beenden, alte Ereignisse löschen, Routing prüfen, bei niedrigem Bestand den Betreiber per E-Mail warnen (höchstens alle 24 h). */
    async maintenance() {
      const out = { released: 0, purged: 0, alerted: false, routing: null };
      out.released = (await db.system((c) => c.query('SELECT pool_release_due() AS n'))).rows[0].n;
      out.purged = (await db.system((c) => c.query('SELECT telephony_event_purge() AS n'))).rows[0].n;
      const alert = (await db.system((c) => c.query('SELECT * FROM pool_alert_due()'))).rows[0];
      if (alert) {
        out.alerted = true;
        if (config.operator.email) await notify.send({ template: 'pool_low', to: config.operator.email, data: { free: alert.free_count, threshold: alert.threshold } });
        else logger.warn?.('telefonie.pool_niedrig', { frei: alert.free_count, schwelle: alert.threshold, hinweis: 'TELVO_OPERATOR_EMAIL fehlt: keine Warnmail' });
      }
      if (telephony.driver === 'sipgate') {   // nur der echte Treiber prüft den Anbieter; die Sandbox bekommt ihren Zustand aus dem Modus
        const h = await telephony.routingHealth();
        if (h.state !== 'unknown') await db.system((c) => c.query('SELECT telephony_routing_set($1,$2)', [h.state, h.detail]));
        out.routing = h.state;
      }
      return out;
    },
    /** Kundenstatus der Telefonie (nur eigener Mandant) mit providerneutraler Weiterleitungsanleitung. */
    async status(tenantId) {
      const { job, route } = await db.withTenant(tenantId, async (c) => ({
        job: (await c.query(`SELECT stage, mode, telephony FROM provisioning_jobs ORDER BY created_at DESC LIMIT 1`)).rows[0] || null,
        route: (await c.query(`SELECT did_e164, status FROM phone_routes ORDER BY created_at LIMIT 1`)).rows[0] || null,
      }));
      const tel = job?.telephony && Object.keys(job.telephony).length ? job.telephony : null;
      const simulated = Boolean(tel?.sandbox) || (!tel && caps().simulated);
      const did = route?.did_e164 || tel?.didE164 || null;
      const variant = tel?.variant || 'neu';
      let state, label, hint;
      if (!job) { state = 'nicht_eingerichtet'; label = 'Noch nicht eingerichtet'; hint = 'Starten Sie die Einrichtung im Portal; Rufnummer und Weiterleitung werden dabei vorbereitet.'; }
      else if (job.stage === 'active' && route?.status === 'aktiv') { state = 'aktiv'; label = 'Aktiv'; hint = 'Ihre Rufnummer ist live und nimmt Anrufe an.'; }
      else if (job.stage === 'active' && route?.status === 'pausiert') { state = 'angehalten'; label = 'Angehalten'; hint = 'Die Rufnummer nimmt derzeit keine Anrufe an (Pause, Löschantrag oder Vertragsstatus).'; }
      else if (job.stage === 'active') { state = 'keine_nummer'; label = 'Keine Rufnummer'; hint = 'Der Assistent ist eingerichtet, aber es ist keine Rufnummer zugeordnet (z. B. nach Vertragsende). Starten Sie die Einrichtung erneut.'; }
      else if (job.stage === 'sandbox_complete') { state = 'sandbox'; label = 'Testbetrieb (nicht aktiv)'; hint = 'Der Testlauf ist abgeschlossen. Es wurde nichts geschaltet; für den Live-Betrieb ist ein eingerichteter Telefonieanbieter nötig.'; }
      else if (['blocked', 'failed'].includes(job.stage)) { state = 'blockiert'; label = job.stage === 'blocked' ? 'Wartet auf eine Voraussetzung' : 'Fehlgeschlagen'; hint = 'Details und nächste Schritte sehen Sie unter „Einrichtung“.'; }
      else if (job.stage === 'canceled') { state = 'nicht_eingerichtet'; label = 'Abgebrochen'; hint = 'Die Einrichtung wurde abgebrochen. Sie können sie erneut starten.'; }
      else { state = 'in_einrichtung'; label = 'In Einrichtung'; hint = 'Die Telefonie wird gerade vorbereitet.'; }
      return {
        state, label, hint, simulated, driver: telephony.driver, live: telephony.live && !simulated,
        mode: job?.mode || null, variant, existingNumber: tel?.existingNumber || null, number: did, simulatedNumber: tel?.simulatedNumber || null,
        route: route ? { status: route.status } : null,
        routing: await routing(),
        instructions: telephony.forwardingInstructions({ variant, did, existingNumber: tel?.existingNumber }),
        capabilities: { driver: caps().driver, simulated: caps().simulated, live: caps().live, note: caps().note },
      };
    },
    /** Sandbox-Anrufsimulation (nur sandbox/test-live): eingehender Anruf → Routenauflösung → (simulierte) Voice-Sitzung → Ende. Schreibt KEINE Anrufdatensätze. */
    async simulateCall(tenantId, { durationSec = 42 } = {}) {
      if (!telephony.sandboxControl) throw new ApiError(404, 'nicht_gefunden', 'Nicht gefunden.');
      const mode = telephony.sandboxControl.mode();
      const { route, tenantStatus } = await db.withTenant(tenantId, async (c) => ({
        route: (await c.query(`SELECT did_e164, status FROM phone_routes ORDER BY created_at LIMIT 1`)).rows[0] || null,
        tenantStatus: (await c.query(`SELECT status FROM tenants`)).rows[0]?.status,
      }));
      const callId = `sim-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
      const trace = [{ step: 'eingehender_anruf', ok: true, detail: 'SANDBOX: simulierter Anruf' }];
      const fin = (outcome, extra = {}) => ({ simulated: true, callId, outcome, mode, trace, ...extra });
      if (mode === 'provider_timeout') { trace.push({ step: 'anbieter', ok: false, detail: 'Zeitüberschreitung beim Anbieter (simuliert)' }); return fin('abgewiesen', { reason: 'provider_timeout' }); }
      if (mode === 'routing_unreachable') { trace.push({ step: 'routing', ok: false, detail: 'Routing nicht erreichbar (simuliert)' }); return fin('abgewiesen', { reason: 'routing_unreachable' }); }
      if (mode === 'number_busy') { trace.push({ step: 'nummer', ok: false, detail: 'Nummer belegt (simuliert)' }); return fin('besetzt', { reason: 'number_busy' }); }
      if (!route) { trace.push({ step: 'route', ok: false, detail: 'Keine Route: dem Mandanten ist keine aktive Rufnummer zugeordnet (Sandbox schaltet keine).' }); return fin('abgewiesen', { reason: 'keine_route' }); }
      trace.push({ step: 'route', ok: route.status === 'aktiv', detail: `Route ${route.status}` });
      if (route.status !== 'aktiv' || tenantStatus !== 'aktiv') return fin('abgewiesen', { reason: 'route_oder_mandant_inaktiv' });
      trace.push({ step: 'voice_sitzung', ok: true, detail: 'SANDBOX: Voice-Sitzung simuliert (kein OpenAI-Aufruf, kein Audio)' });
      trace.push({ step: 'ende', ok: true, detail: `Ende nach ${durationSec} s (simuliert)` });
      return fin('beendet', { did: route.did_e164, seconds: durationSec });
    },
    routing,
    sandboxControl: () => telephony.sandboxControl,
  };
  return self;
}
