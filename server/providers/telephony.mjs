/* Telefonie-Adapter für die Einrichtung (Rufnummer + Weiterleitung). Treiber (TELVO_TELEPHONY_DRIVER):
     none      – nicht konfiguriert: die Einrichtung stoppt mit dem Status „blocked“ und einer verständlichen Meldung.
     sandbox   – SIMULATION: es wird keine Rufnummer bestellt oder geschaltet; der Auftrag kann nie aktiv werden (Modus „sandbox“).
                 Steuerbare Fehlermodi (TELVO_TELEPHONY_SANDBOX_MODE bzw. Dev-Endpunkt): ok | provider_timeout | number_busy | routing_unreachable.
     sipgate   – Live-Anbindung (VORBEREITET, gegen die echte sipgate-API NICHT verifiziert): Telvo-eigene Rufnummern aus dem Pool (Tabelle number_pool).
                 Verlangt die ausdrückliche Betreiberbestätigung, dass die Pool-Nummern beim Anbieter auf voice.telvo.de zeigen (TELVO_TELEPHONY_ROUTING_CONFIRMED=1).
                 Eine Bestellung/Rückgabe von Nummern beim Anbieter findet NICHT automatisch statt.
     test-live – nur außerhalb der Produktion (Automatiktests): verhält sich wie „live“, ohne Anbieter zu kontaktieren.

   ADAPTER-INTERFACE (jeder Treiber MUSS es vollständig erfüllen; geprüft von server/test/telephony2.test.mjs „Konformität“):
     driver, live, sandbox                                  Kennzeichnung (live=true nur bei echter Schaltung)
     capabilities()                                         { driver, live, simulated, realTestCall, note, features:{ prepare, release, statusCheck, routingHealth, webhooks, outboundCalls } }
     prepare({variant, existingNumber, claim})              → { mode:'sandbox'|'live', telephony:{ provider, sandbox, variant, didE164, forwardingTarget, note, … } }
                                                            Wirft Fehler mit `blocked:true` (+code) bei fehlender Voraussetzung (Auftrag wird „blocked“), sonst einen normalen Fehler (Wiederholung mit Backoff).
     release({did, reason})                                 → { ok, simulated, providerAction:'none'|'simuliert', note }  (Deprovisionierung beim Anbieter; die Pool-/Routenfreigabe macht die Datenbank)
     statusCheck({did})                                     → { state:'ok'|'degraded'|'unreachable'|'unknown', detail, simulated, verified }
     routingHealth()                                        → { state, detail, simulated, verified, checkedAt }
     verifyWebhook({headers, rawBody, now})                 → { ok, reason? }   HMAC-SHA256 (x-telvo-signature: t=<s>,v1=<hex>), Zeitfenster gegen Replay
     parseEvent(payload)                                    → { eventId, type, did, callRef, state? } | null   (generisches Ereignisformat, siehe EVENT_TYPES)
     forwardingInstructions({variant, did, existingNumber}) → { title, steps[], notes[], numberKnown, simulated }  (providerneutral, keine Anbieterdetails)
     sandboxControl                                         nur sandbox/test-live: { mode(), setMode(m), MODES }
   Der Adapter entscheidet nur, OB und WIE eine Nummer bereitgestellt werden kann. Die Aktivierung selbst geschieht nie hier,
   sondern ausschließlich über operator_activate_job() in der Datenbank. */
import { verify as verifySignature } from '../webhook.mjs';
import { createProviderHttp } from './http.mjs';

export const TELEPHONY_DRIVERS = ['none', 'sandbox', 'sipgate', 'test-live'];
export const SANDBOX_MODES = ['ok', 'provider_timeout', 'number_busy', 'routing_unreachable'];
/** Generisches Ereignisformat des Anbieter-Webhooks (POST /api/v1/webhooks/telephony). */
export const EVENT_TYPES = ['call.incoming', 'call.ended', 'call.failed', 'routing.degraded', 'routing.unreachable', 'routing.restored', 'number.released'];
const E164 = /^\+[1-9][0-9]{6,14}$/;

/** Providerneutrale Anleitung zur Rufumleitung. Keine Anbietername, keine erfundenen Menüpfade oder Codes. */
export function forwardingInstructions({ variant, did, existingNumber, simulated = false } = {}) {
  const target = did || null;
  const where = target || 'die Telvo-Rufnummer, die Ihnen im Portal angezeigt wird';
  const notes = [];
  if (simulated) notes.push('SANDBOX: Dies ist eine Vorschau. Es gibt noch keine echte Telvo-Rufnummer; richten Sie jetzt noch nichts bei Ihrem Telefonanbieter ein.');
  if (variant === 'weiterleitung') {
    notes.push('Richten Sie die Umleitung erst ein, wenn der Assistent freigegeben und aktiv ist. Vorher erreichen Anrufe den Assistenten nicht.');
    notes.push('Ob eine Rufumleitung möglich ist, ob sie beauftragt werden muss und ob dafür Kosten anfallen, hängt von Ihrem Telefonanbieter bzw. Ihrer Telefonanlage ab. Bitte fragen Sie dort nach; Telvo kann diese Einstellung nicht für Sie vornehmen.');
    return {
      title: 'Rufumleitung zu Ihrem Telvo-Assistenten einrichten', numberKnown: Boolean(target), simulated,
      steps: [
        `Öffnen Sie bei Ihrem Telefonanbieter bzw. in Ihrer Telefonanlage die Einstellungen für Rufumleitung (auch „Anrufweiterleitung“ oder „Anrufumleitung“ genannt) für ${existingNumber ? `Ihre bestehende Nummer ${existingNumber}` : 'Ihre bestehende Nummer'}.`,
        `Tragen Sie als Ziel ${where} ein.`,
        'Wählen Sie, wann umgeleitet wird: „immer“ für vollständigen Anrufschutz, oder „bei besetzt“ bzw. „wenn nicht angenommen“, wenn Ihr Team weiterhin selbst Anrufe annehmen soll.',
        'Speichern Sie die Einstellung.',
        'Prüfen Sie sie mit einem Anruf von einem anderen Telefon auf Ihre bestehende Nummer. Der Assistent sollte sich melden.',
        'Zum Beenden schalten Sie die Rufumleitung bei Ihrem Anbieter wieder aus; Anrufe gehen dann wieder direkt an Ihre bestehende Nummer.',
      ], notes,
    };
  }
  notes.push('Ihre bestehende Telefonnummer bleibt unverändert. Wenn Anrufe dort weiterhin ankommen sollen, nutzen Sie zusätzlich eine Rufumleitung (siehe Variante „Bestehende Nummer weiterleiten“).');
  return {
    title: 'Ihre neue Telvo-Rufnummer verwenden', numberKnown: Boolean(target), simulated,
    steps: [
      target ? `Ihre neue Rufnummer lautet ${target}.` : 'Ihre neue Rufnummer wird Ihnen im Portal angezeigt, sobald sie zugeteilt ist.',
      'Tragen Sie die Nummer dort ein, wo Kunden Sie finden sollen (z. B. Website, E-Mail-Signatur, Verzeichnisse und Geschäftsunterlagen).',
      'Prüfen Sie die Nummer mit einem Anruf von einem anderen Telefon, sobald der Assistent aktiv ist.',
    ], notes,
  };
}

export function createTelephony({ config, fetchImpl = fetch, sleep }) {
  const t = config.telephony;
  const driver = t.driver;
  const live = driver === 'sipgate' || driver === 'test-live';
  const simulated = driver === 'sandbox' || driver === 'test-live';
  const blocked = (code, message) => Object.assign(new Error(message), { blocked: true, code });
  let mode = t.sandboxMode || 'ok';
  const simNumbers = new Set(); let simSeq = 0;   // simulierte Zuteilung (nur Prozessspeicher; nie eine echte Rufnummer)
  const canSim = driver === 'sandbox' || driver === 'test-live';
  const sg = config.sipgate || {};
  const sipHttp = () => (sg.apiBase && sg.token ? createProviderHttp({ baseUrl: sg.apiBase, token: sg.token, authScheme: sg.authScheme, timeoutMs: sg.timeoutMs, retries: sg.retries ?? 2, fetchImpl, ...(sleep ? { sleep } : {}) }) : null);

  const checked = (r) => ({ ...r, checkedAt: new Date().toISOString() });
  async function statusCheck() {
    if (driver === 'none') return { state: 'unknown', detail: 'Kein Telefonieanbieter konfiguriert.', simulated: false, verified: false };
    if (canSim) {
      if (mode === 'routing_unreachable') return { state: 'unreachable', detail: 'SANDBOX: Routing nicht erreichbar (simuliert).', simulated: true, verified: false };
      if (mode === 'provider_timeout') return { state: 'unreachable', detail: 'SANDBOX: Zeitüberschreitung beim Anbieter (simuliert).', simulated: true, verified: false };
      return { state: 'ok', detail: 'SANDBOX: simuliert, es wird nichts geprüft.', simulated: true, verified: false };
    }
    // sipgate: nur wenn Basis-URL, Token UND ein Prüfpfad konfiguriert sind – es gibt keinen erfundenen Standardpfad.
    const http = sipHttp();
    if (!http || !sg.healthPath) return { state: 'unknown', detail: 'Erreichbarkeitsprüfung nicht konfiguriert (SIPGATE_API_BASE, SIPGATE_TOKEN, SIPGATE_HEALTH_PATH).', simulated: false, verified: false };
    try { await http.request('GET', sg.healthPath); return { state: 'ok', detail: 'Anbieter antwortet (gegen die echte API nicht verifiziert).', simulated: false, verified: false }; }
    catch (e) {
      const c = e.providerError;
      return { state: c === 'anbieter_auth' || c === 'anbieter_limit' || c === 'anbieter_abgelehnt' ? 'degraded' : 'unreachable', detail: `Anbieterprüfung fehlgeschlagen (${c || 'unbekannt'}).`, simulated: false, verified: false };
    }
  }

  return {
    driver, live, sandbox: driver === 'sandbox',
    capabilities: () => ({
      driver, live, simulated,
      realTestCall: false,   // kostenpflichtige Testanrufe sind nicht freigegeben; es gibt nur den automatischen Selbsttest und simulierte Testgespräche
      verifiedAgainstProvider: false,   // kein Treiber wurde gegen einen echten Anbieter geprüft
      note: driver === 'none' ? 'Telefonieanbieter nicht konfiguriert.' : driver === 'sandbox' ? 'Sandbox: simuliert, es wird keine Rufnummer geschaltet und nichts aktiviert.'
        : driver === 'test-live' ? 'Testtreiber (nur Entwicklung/Test).' : 'Telefonieanbieter vorbereitet (Telvo-Rufnummern aus dem Pool); gegen die echte sipgate-API nicht verifiziert.',
      features: { prepare: driver !== 'none', release: driver !== 'none', statusCheck: true, routingHealth: true, webhooks: driver !== 'none' && Boolean(t.webhookSecret), outboundCalls: false },
    }),
    /** Stellt die Telefonie für einen Assistenten bereit. `claim` reserviert eine Pool-Nummer (Datenbankfunktion). */
    async prepare({ variant, existingNumber, claim }) {
      if (driver === 'none') throw blocked('telefonie_nicht_konfiguriert', 'Der Telefonieanbieter ist noch nicht eingerichtet. Telvo wurde informiert; Ihre Angaben bleiben gespeichert.');
      if (canSim && mode === 'provider_timeout') throw Object.assign(new Error('Zeitüberschreitung beim Telefonieanbieter'), { code: 'anbieter_zeitueberschreitung' });   // vorübergehend: Wiederholung mit Backoff
      if (canSim && mode === 'number_busy') throw blocked('nummer_belegt', 'Die vorgesehene Rufnummer ist beim Telefonieanbieter bereits belegt. Telvo wurde informiert und stellt eine andere Nummer bereit.');
      if (canSim && mode === 'routing_unreachable') throw blocked('routing_nicht_erreichbar', 'Die Telefonie-Infrastruktur ist derzeit nicht erreichbar. Die Einrichtung wird automatisch fortgesetzt, sobald sie wieder verfügbar ist.');
      if (driver === 'sandbox') {
        const simulatedNumber = `SANDBOX-${String(++simSeq).padStart(4, '0')}`; simNumbers.add(simulatedNumber);
        return { mode: 'sandbox', telephony: { provider: 'sandbox', sandbox: true, variant, existingNumber: existingNumber || null, didE164: null, forwardingTarget: null, simulatedNumber,
          note: 'SANDBOX: Es wurde keine Rufnummer bestellt oder geschaltet. Dieser Durchlauf kann nicht in den Live-Betrieb übergehen.' } };
      }
      if (driver === 'sipgate' && !t.routingConfirmed) throw blocked('routing_nicht_bestaetigt', 'Die Anbindung der Telvo-Rufnummern an die Voice-Infrastruktur ist noch nicht bestätigt (Betreiber).');
      const n = await claim();
      if (!n) throw blocked('keine_freie_rufnummer', 'Aktuell ist keine freie Telvo-Rufnummer verfügbar. Telvo wurde informiert.');
      return { mode: 'live', telephony: { provider: n.provider, sandbox: driver === 'test-live', variant, existingNumber: existingNumber || null, didE164: n.did_e164,
        forwardingTarget: variant === 'weiterleitung' ? n.did_e164 : null,
        note: variant === 'weiterleitung' ? `Leiten Sie Ihre bestehende Nummer an ${n.did_e164} weiter. Erst danach erreichen Anrufe den Assistenten.` : `Ihre neue Telvo-Rufnummer lautet ${n.did_e164}.` } };
    },
    /** Deprovisionierung beim Anbieter. Pool/Routen gibt die Datenbank frei (telephony_deprovision); eine Rückgabe beim Anbieter selbst erfolgt NIE automatisch. */
    async release({ did, reason = 'unbekannt' } = {}) {
      if (driver === 'none') return { ok: true, simulated: false, providerAction: 'none', note: 'Kein Telefonieanbieter konfiguriert; nichts freizugeben.' };
      if (canSim) { simNumbers.delete(did); return { ok: true, simulated: true, providerAction: 'simuliert', note: `SANDBOX: Freigabe simuliert (${String(reason).slice(0, 40)}).` }; }
      return { ok: true, simulated: false, providerAction: 'none', note: 'Die Nummer verbleibt beim Anbieter; Zuordnung und Route wurden in Telvo freigegeben. Eine Rückgabe beim Anbieter erfolgt manuell durch den Betreiber.' };
    },
    statusCheck,
    async routingHealth() {
      if (driver === 'sipgate' && !t.routingConfirmed) return checked({ state: 'unknown', detail: 'Routing der Pool-Nummern nicht bestätigt (Betreiber).', simulated: false, verified: false });
      return checked(await statusCheck());
    },
    verifyWebhook({ headers = {}, rawBody = '', now = Date.now() } = {}) {
      if (driver === 'none') return { ok: false, reason: 'treiber_none' };
      return verifySignature({ secret: t.webhookSecret, header: headers['x-telvo-signature'], rawBody, now });
    },
    parseEvent(p) {
      if (!p || typeof p !== 'object' || Array.isArray(p)) return null;
      const id = typeof p.id === 'string' ? p.id.trim().slice(0, 100) : '';
      if (!id || !EVENT_TYPES.includes(p.type)) return null;
      const did = typeof p.did === 'string' && E164.test(p.did) ? p.did : null;
      const callRef = typeof p.callId === 'string' && /^[\w.:-]{1,100}$/.test(p.callId) ? p.callId : null;
      return { eventId: id, type: p.type, did, callRef, detail: typeof p.detail === 'string' ? p.detail.replace(/[\u0000-\u001f]+/g, ' ').slice(0, 200) : '' };
    },
    forwardingInstructions: ({ variant, did, existingNumber } = {}) => forwardingInstructions({ variant, did, existingNumber, simulated: driver === 'sandbox' || driver === 'test-live' }),
    sandboxControl: canSim ? { MODES: SANDBOX_MODES, mode: () => mode, setMode(m) { if (!SANDBOX_MODES.includes(m)) throw new Error('Unbekannter Sandbox-Modus'); mode = m; } } : null,
  };
}
