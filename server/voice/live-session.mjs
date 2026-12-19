/* Sideband-Verbindung zu einer laufenden GPT-Live-Sitzung (SIP trägt das Audio, Telvo hängt sich als WebSocket-CLIENT an).
   Eingebauter Node-WebSocket, kein `ws`. Kümmert sich um: Ereignis-Deduplizierung, Reconnect mit Backoff, Nutzungszähler,
   Client-Delegation (Antwort nur für die jeweils aktuelle Delegation), harte Dauergrenze und sauberes Schließen. */
import { randomUUID } from 'node:crypto';
import { CLIENT_EVENTS, SERVER_EVENTS } from './contract.mjs';

const defaultFactory = (url, options) => new globalThis.WebSocket(url, options);
const FALLBACK_TEXT = 'Zu dieser Frage liegt mir gerade keine Auskunft vor.';

export function createLiveSession({
  client, sessionId, logger = { info() {}, warn() {}, error() {} }, wsFactory = defaultFactory,
  onEvent = () => {}, onDelegation = async () => FALLBACK_TEXT, onClosed = () => {}, onGiveUp = () => {},
  maxCallMs = 600000, reconnect = { baseMs: 200, maxMs: 5000, attempts: 5 }, closeTimeoutMs = 5000, maxSeen = 2000,
} = {}) {
  let ws = null, attempts = 0, done = false, closing = false, startedOnce = false, lastSeconds = 0, lastDelegation = null;
  let reconnectTimer = null, durationTimer = null, closeTimer = null, firstResolve, firstReject;
  const seen = new Set();
  const first = new Promise((res, rej) => { firstResolve = res; firstReject = rej; });
  first.catch(() => {});                       // Fehler beim ersten Verbinden wird über start() gemeldet, nicht als unhandled

  const send = (obj) => { if (ws && ws.readyState === 1) { ws.send(JSON.stringify(obj)); return true; } return false; };

  function finalize({ reason, confirmed }) {
    if (done) return; done = true;
    clearTimeout(reconnectTimer); clearTimeout(durationTimer); clearTimeout(closeTimer);
    try { ws?.close(); } catch { /* bereits geschlossen */ }
    if (!startedOnce) firstReject(new Error('Sideband nie verbunden'));
    onClosed({ reason, seconds: lastSeconds, confirmed });
  }

  function connect() {
    if (done) return;
    let sock;
    try { sock = wsFactory(client.attachUrl(sessionId), { headers: client.authHeaders() }); } catch (e) { return scheduleReconnect(e.message); }
    ws = sock;
    sock.onopen = () => {
      attempts = 0;
      if (!startedOnce) { startedOnce = true; firstResolve(); }
      logger.info('live.sideband.open', { session: sessionId });
    };
    sock.onmessage = (m) => handleMessage(m.data);
    let ended = false;
    const lost = (why) => {
      if (ended) return; ended = true;
      if (done || ws !== sock) return;
      if (closing) return finalize({ reason: 'connection_lost', confirmed: false });   // Socket zu, bevor session.closed kam: Abrechnung unbestätigt
      scheduleReconnect(why);
    };
    /* Befund (Node 22, lokal belegt): Scheitert der Handshake (z. B. 503 beim Anhängen), meldet der eingebaute Client NUR `error`,
       kein `close`. Deshalb zählt ein Fehler vor dem Öffnen als Verbindungsverlust. Keine Header/Schlüssel in Logs. */
    sock.onerror = () => { if (sock.readyState !== 1) lost('handshake_fehlgeschlagen'); };
    sock.onclose = () => lost('socket_geschlossen');
  }

  function scheduleReconnect(why) {
    if (done || closing) return;
    if (attempts >= reconnect.attempts) {
      logger.error('live.sideband.giveup', { session: sessionId, why });
      onGiveUp();
      return finalize({ reason: 'connection_lost', confirmed: false });
    }
    const delay = Math.min(reconnect.maxMs, reconnect.baseMs * 2 ** attempts++);
    logger.warn('live.sideband.reconnect', { session: sessionId, attempt: attempts, delayMs: delay });
    reconnectTimer = setTimeout(connect, delay);
  }

  function handleMessage(raw) {
    let ev; try { ev = JSON.parse(typeof raw === 'string' ? raw : String(raw)); } catch { return; }
    if (!ev || typeof ev !== 'object' || typeof ev.type !== 'string') return;
    if (ev.event_id) {                          // Replay nach (Re)Connect: dieselben Ereignisse nicht doppelt verarbeiten
      if (seen.has(ev.event_id)) return;
      seen.add(ev.event_id); if (seen.size > maxSeen) seen.delete(seen.values().next().value);
    }
    switch (ev.type) {
      case SERVER_EVENTS.usage: if (Number.isFinite(ev.usage?.seconds)) lastSeconds = ev.usage.seconds; break;   // kumulativ: ersetzen, nicht addieren
      case SERVER_EVENTS.closed:
        if (Number.isFinite(ev.usage?.seconds)) lastSeconds = ev.usage.seconds;
        try { onEvent(ev); } catch (e) { logger.error('live.onEvent', { session: sessionId, error: e.message }); }
        return finalize({ reason: ev.reason || 'unbekannt', confirmed: true });
      case SERVER_EVENTS.delegation: void handleDelegation(ev); break;
      case SERVER_EVENTS.error: logger.warn('live.error', { session: sessionId, code: ev.error?.code, type: ev.error?.type }); break;
      default: break;
    }
    try { onEvent(ev); } catch (e) { logger.error('live.onEvent', { session: sessionId, error: e.message }); }
  }

  async function handleDelegation(ev) {
    const id = ev.delegation?.id; if (!id) return;
    lastDelegation = id;
    let text;
    try { text = await onDelegation({ id, target: ev.delegation?.target, arguments: ev.delegation?.arguments, event: ev }); }
    catch (e) { logger.warn('live.delegation.fehler', { session: sessionId, error: e.message }); text = FALLBACK_TEXT; }
    if (done || closing) return;
    if (lastDelegation !== id) { logger.info('live.delegation.veraltet', { session: sessionId }); return; }   // neuere Anfrage hat Vorrang
    send({ type: CLIENT_EVENTS.commentary, event_id: randomUUID(), delegation_id: id, content: String(text ?? FALLBACK_TEXT).slice(0, 1500) });
  }

  return {
    /** Verbindet; wartet bis zur ersten offenen Verbindung. Danach Dauergrenze scharf. */
    async start() {
      connect();
      durationTimer = setTimeout(() => { logger.warn('live.dauergrenze', { session: sessionId }); void this.hangup('zeitgrenze'); }, maxCallMs);
      await first;
    },
    /** Beendet das Gespräch: REST-hangup (best effort), session.close, wartet auf session.closed. */
    async hangup(reason = 'close_requested') {
      if (done || closing) return;
      closing = true;
      try { await client.hangup(sessionId); } catch (e) { logger.warn('live.hangup.fehler', { session: sessionId, status: e.status }); }
      send({ type: CLIENT_EVENTS.close, event_id: randomUUID() });
      closeTimer = setTimeout(() => finalize({ reason, confirmed: false }), closeTimeoutMs);
    },
    get seconds() { return lastSeconds; },
    get done() { return done; },
    /** Nur für Tests/Abbau. */
    abort() { closing = true; finalize({ reason: 'abgebrochen', confirmed: false }); },
  };
}
