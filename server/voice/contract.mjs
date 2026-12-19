/* Schnittstellenvertrag zu GPT-Live (Live-API), an EINER Stelle. Quelle: offizielle OpenAI-Doku, Prüfdatum 2026-12-19
   (docs/plattform-architektur.md, Abschnitt 9: Q4, Q5, Q6, Q8, Q11). Felder, die in der Doku nicht vollständig belegt sind, sind markiert.
   Vor dem ersten echten Aufruf gegen die API-Referenz abgleichen. */
export const MODEL_DEFAULT = 'gpt-live-1.1';
export const ENDPOINTS = {
  accept: (id) => `/v1/live/sessions/${encodeURIComponent(id)}/accept`,
  reject: (id) => `/v1/live/sessions/${encodeURIComponent(id)}/reject`,
  hangup: (id) => `/v1/live/sessions/${encodeURIComponent(id)}/hangup`,
  refer: (id) => `/v1/live/sessions/${encodeURIComponent(id)}/refer`,
  create: () => '/v1/live/sessions',
  attach: (id) => `/v1/live/sessions/${encodeURIComponent(id)}/attach`,
};
/** Webhook-Ereignisse. `live.call.incoming` ist die veraltete Bezeichnung (Doku: beide während der Migration behandeln). */
export const WEBHOOK_EVENTS = { incoming: 'live.transport.incoming', incomingLegacy: 'live.call.incoming' };
/** Ereignisse der Sideband-Verbindung (Server → Telvo). */
export const SERVER_EVENTS = {
  usage: 'session.usage.updated', closed: 'session.closed', delegation: 'session.delegation.created', error: 'error',
  ringing: 'transport.ringing', answered: 'transport.answered', failed: 'transport.failed', dtmf: 'transport.dtmf.received',
};
/** Befehle (Telvo → Server). `commentary.append` mit delegation_id gehört zur Client-Delegation [Doku Q6]. */
export const CLIENT_EVENTS = { close: 'session.close', commentary: 'session.commentary.append', thinking: 'session.thinking.append' };
export const CLOSE_REASONS = ['close_requested', 'expired', 'content', 'remote_hangup', 'connection_lost'];
/** Grenzen laut Doku: Klingeln 3 min, Gespräch 2 h (nicht konfigurierbar); Replay beim Anhängen: 3 s. */
export const LIMITS = { ringingMs: 180000, callMs: 7200000, replayMs: 3000 };
