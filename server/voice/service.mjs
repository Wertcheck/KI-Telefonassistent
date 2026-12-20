/* Voice-Service: OpenAI-Webhook (eingehender SIP-Anruf) → Signatur → Dedup → Mandantenauflösung → Limits → accept/reject → Sideband.
   Mandant kommt NUR aus der Zielrufnummer (phone_routes) eines signierten Webhooks. SIP-Header gelten laut OpenAI als untrusted;
   sie dienen ausschließlich als Suchschlüssel, nie als Berechtigung. Alles Weitere (Tools, Nutzung) hängt an der Sitzung. */
import { WEBHOOK_EVENTS } from './contract.mjs';
import { verifyWebhook } from './signature.mjs';
import { createLiveSession } from './live-session.mjs';
import { createToolRunner } from './tools.mjs';
import { buildInstructions } from './instructions.mjs';
import { tenantRepo } from '../db/repos.mjs';
import { hmac } from '../store.mjs';
import { createLimiter } from '../ratelimit.mjs';

const E164 = /^\+[1-9][0-9]{6,14}$/;
const SIP_USER = /^(?:sips?|tel):(\+?[0-9]{6,15})(?:[@;>]|$)/i;

/** Zielnummer aus dem To-Header (`<sip:+4930…@host>` oder `tel:`), sonst null. */
export function didFromHeaders(headers) {
  const h = (headers || []).find((x) => String(x?.name).toLowerCase() === 'to');
  if (!h) return null;
  const v = String(h.value).replace(/^.*?</, '').replace(/>.*$/, '').trim();
  const m = v.match(SIP_USER); if (!m) return null;
  const did = m[1].startsWith('+') ? m[1] : '+' + m[1];
  return E164.test(did) ? did : null;
}
/** Maskierte Anzeigeform des Anrufers aus dem From-Header: nur die letzten drei Ziffern („…123“), sonst „unterdrückt“ (anonym/ohne Nummer). Die vollständige Rufnummer wird NIE gespeichert oder geloggt.
    Der Header ist laut OpenAI untrusted: er dient nur der Anzeige, nie einer Berechtigung. */
export function callerDisplay(headers) {
  const h = (headers || []).find((x) => String(x?.name).toLowerCase() === 'from' || String(x?.name).toLowerCase() === 'p-asserted-identity');
  const v = String(h?.value || '').replace(/^.*?</, '').replace(/>.*$/, '').trim();
  const m = v.match(SIP_USER);
  const digits = m ? m[1].replace(/\D/g, '') : '';
  return digits.length >= 6 ? '…' + digits.slice(-3) : 'unterdrückt';
}
const header = (headers, name) => (headers || []).find((x) => String(x?.name).toLowerCase() === name)?.value || '';

export function createVoiceService({ config, db, platform, client, logger, now = Date.now, wsFactory, limiter = createLimiter({ now }) }) {
  const V = config.voice;
  const active = new Map();                      // sessionId → { live, tenantId, callId }
  const inflight = new Set();
  const track = (p) => { inflight.add(p); p.finally(() => inflight.delete(p)); return p; };

  async function reject(sessionId, status, why) {
    logger.info('voice.reject', { session: sessionId, status, why });
    try { await client.reject(sessionId, status); } catch (e) { logger.warn('voice.reject.fehler', { session: sessionId, status: e.status }); }
  }

  async function processIncoming(sessionId, sipHeaders) {
    const did = didFromHeaders(sipHeaders);
    if (!did) return reject(sessionId, 404, 'keine_zielnummer');
    const route = await platform.resolveRoute(did);
    if (!route) return reject(sessionId, 404, 'unbekannte_zielnummer');
    if (route.routeStatus !== 'aktiv' || route.tenantStatus !== 'aktiv') return reject(sessionId, 603, 'mandant_oder_route_inaktiv');

    const repo = tenantRepo(db, route.tenantId);
    const rl = limiter.hit('did:' + did, V.limits.perDidPerMinute, 60000), gl = limiter.hit('global', V.limits.globalPerMinute, 60000);
    if (!rl.ok || !gl.ok) { if (rl.ok) limiter.undo('did:' + did); return reject(sessionId, 486, 'rate_limit'); }
    if (active.size >= V.limits.globalConcurrent || (await repo.calls.activeCount()) >= V.limits.tenantConcurrent) return reject(sessionId, 486, 'parallelitaet');
    if ((await repo.usage.sumSince('live_seconds', 24)) >= V.limits.tenantDailySeconds) return reject(sessionId, 603, 'tagesbudget');

    const callerHash = hmac(config.hashSecret, header(sipHeaders, 'from') || 'unbekannt');   // nie Klartext
    const callId = await repo.calls.create({ sessionId, direction: 'eingehend', callerHash, callerDisplay: callerDisplay(sipHeaders) });
    const [cfg, tenant] = await Promise.all([repo.config.latest(), repo.tenant()]);
    try {
      await client.accept(sessionId, { instructions: buildInstructions({ model: cfg?.model, tenantName: tenant?.name }), audio: { output: { voice: V.voice } } });
    } catch (e) {
      logger.warn('voice.accept.fehler', { session: sessionId, status: e.status, code: e.code });
      await repo.calls.finish(callId, { status: 'fehlgeschlagen', reason: `accept_${e.status || 'netz'}` });
      await reject(sessionId, e.status === 429 ? 486 : 480, 'accept_fehlgeschlagen');   // Anrufer nicht im Klingeln hängen lassen (OpenAI-Limit/-Ausfall → „besetzt“ bzw. „vorübergehend nicht erreichbar“)
      return;
    }
    await repo.calls.setStatus(callId, 'aktiv');

    const tools = createToolRunner({ repo, timeoutMs: V.limits.toolTimeoutMs, logger });
    const live = createLiveSession({
      client, sessionId, logger, wsFactory, maxCallMs: V.limits.callMaxSeconds * 1000, reconnect: V.reconnect,
      onDelegation: ({ target, arguments: args }) => tools.run(target, args, { callId }),
      onEvent: (ev) => {                          // nur Typ und ID, nie Inhalte (Datensparsamkeit)
        if (/^(transport\.|session\.(closed|delegation))/.test(ev.type)) track(repo.events.add(callId, { eventId: ev.event_id, type: ev.type }).catch(() => {}));
      },
      onClosed: ({ reason, seconds, confirmed }) => {
        active.delete(sessionId);
        track((async () => {
          try {
            if (seconds > 0) await repo.usage.add(callId, 'live_seconds', seconds);
            await repo.calls.finish(callId, { status: 'beendet', reason, seconds, confirmed });
          } catch (e) { logger.error('voice.abschluss.fehler', { session: sessionId, error: e.message }); }
        })());
      },
    });
    active.set(sessionId, { live, tenantId: route.tenantId, callId });
    try { await live.start(); }
    catch {
      active.delete(sessionId);
      try { await client.hangup(sessionId); } catch { /* best effort */ }
      await repo.calls.finish(callId, { status: 'fehlgeschlagen', reason: 'sideband_nicht_verbunden' });
    }
  }

  return {
    activeCount: () => active.size,
    /** Rohkörper wird für die Signatur benötigt, daher unveränderter String. Antwortet schnell; die Verarbeitung läuft entkoppelt. */
    async handleWebhook({ rawBody, headers }) {
      const sig = verifyWebhook({ secret: V.webhookSecret, headers, body: rawBody, now });
      if (!sig.ok) { logger.warn('voice.webhook.ungueltig', { reason: sig.reason }); return { status: 401, body: { error: 'signatur' } }; }
      let ev; try { ev = JSON.parse(rawBody); } catch { return { status: 400, body: { error: 'json' } }; }
      if (ev?.type !== WEBHOOK_EVENTS.incoming && ev?.type !== WEBHOOK_EVENTS.incomingLegacy) return { status: 200, body: { ignored: true } };
      const data = ev.data || {};
      const legacy = ev.type === WEBHOOK_EVENTS.incomingLegacy;
      if (!legacy && data.type !== 'sip') return { status: 200, body: { ignored: true } };
      const sessionId = data.session_id;
      if (typeof sessionId !== 'string' || !/^[\w.-]{3,128}$/.test(sessionId)) return { status: 400, body: { error: 'session_id' } };
      if (!(await platform.registerWebhook(headers['webhook-id']))) return { status: 200, body: { duplicate: true } };   // ein Handler je Anruf
      track(processIncoming(sessionId, data.sip_headers).catch((e) => {
        logger.error('voice.verarbeitung.fehler', { session: sessionId, error: e.message });
        return reject(sessionId, 480, 'interner_fehler');
      }));
      return { status: 200, body: { accepted: true } };
    },
    /** Wartet auf alle laufenden Verarbeitungen (Tests, geordnetes Beenden). */
    async idle() { while (inflight.size) await Promise.allSettled([...inflight]); },
    /** Beendet alle Anrufe geordnet (Abschaltung). */
    async shutdown() { await Promise.allSettled([...active.values()].map((a) => a.live.hangup('close_requested'))); await this.idle(); },
  };
}
