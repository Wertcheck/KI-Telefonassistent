/* REST-Client für GPT-Live (accept, reject, hangup, refer, create). Schlüssel nur aus der Server-Konfiguration, nie geloggt.
   SICHERHEITSSPERRE: Gegen echte OpenAI-Hosts wird nur gesendet, wenn allowReal=true (Konfiguration TELVO_ALLOW_REAL_LIVE=1,
   nur nach gesonderter Freigabe). Ohne Freigabe sind nur lokale/Fake-Basisadressen zulässig. */
import { ENDPOINTS, MODEL_DEFAULT } from './contract.mjs';

const REAL_HOSTS = /(^|\.)api\.openai\.com$/i;
export class LiveApiError extends Error { constructor(status, code) { super(`Live-API ${status}${code ? ' ' + code : ''}`); this.status = status; this.code = code; } }

export function createLiveClient({ apiKey, baseUrl = 'https://api.openai.com', allowReal = false, fetchImpl = globalThis.fetch, timeoutMs = 8000, model = MODEL_DEFAULT } = {}) {
  const u = new URL(baseUrl);
  const real = REAL_HOSTS.test(u.hostname);
  if (real && !allowReal) throw new Error('Echter OpenAI-Host ohne Freigabe: TELVO_ALLOW_REAL_LIVE=1 fehlt. Es wurde nichts gesendet.');
  if (!apiKey) throw new Error('OPENAI_API_KEY fehlt.');
  const call = async (path, body) => {
    const res = await fetchImpl(new URL(path, u).href, {
      method: 'POST', headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(timeoutMs),
    });
    const text = await res.text();
    if (!res.ok) { let code; try { code = JSON.parse(text)?.error?.code; } catch { /* kein JSON */ } throw new LiveApiError(res.status, code); }
    return text ? JSON.parse(text) : {};
  };
  return {
    real, model, baseUrl: u.origin,
    accept: (sessionId, session) => call(ENDPOINTS.accept(sessionId), { session: { type: 'live', model, delegation: { type: 'client' }, ...session } }),
    reject: (sessionId, statusCode) => call(ENDPOINTS.reject(sessionId), { status_code: statusCode }),
    hangup: (sessionId) => call(ENDPOINTS.hangup(sessionId)),
    refer: (sessionId, targetUri) => call(ENDPOINTS.refer(sessionId), { target_uri: targetUri }),
    /** Ausgehender Anruf. NIE automatisch wiederholen: eine Wiederholung kann einen zweiten Anruf auslösen. */
    createOutbound: (body) => call(ENDPOINTS.create(), body),
    attachUrl: (sessionId) => `${u.protocol === 'https:' ? 'wss:' : 'ws:'}//${u.host}${ENDPOINTS.attach(sessionId)}`,
    authHeaders: () => ({ Authorization: `Bearer ${apiKey}` }),
  };
}
