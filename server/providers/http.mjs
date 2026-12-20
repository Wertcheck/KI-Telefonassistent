/* Gemeinsamer HTTP-Client für Anbieter-Adapter: konfigurierbare Basis-URL und Token, Zeitlimit, Wiederholungen mit Backoff und eine feste Fehlerklassifikation.
   Er kennt KEINE anbieterspezifischen Pfade. Fehlerklassen (error.providerError):
     anbieter_zeitueberschreitung  wiederholbar   Zeitlimit überschritten
     anbieter_nicht_erreichbar     wiederholbar   Netzwerkfehler
     anbieter_limit                wiederholbar   HTTP 429 (Retry-After wird beachtet, maximal `maxRetryAfterMs`)
     anbieter_fehler               wiederholbar   HTTP 5xx
     anbieter_auth                 endgültig      HTTP 401/403 (Zugangsdaten falsch/Freigabe fehlt)
     anbieter_abgelehnt            endgültig      übrige HTTP 4xx
     anbieter_antwort              endgültig      Antwort nicht lesbar/unerwartet
   Wiederholt wird nur bei idempotenten Aufrufen (GET/DELETE oder `idempotent: true`); ein POST wird nie blind wiederholt. */
export const RETRYABLE = new Set(['anbieter_zeitueberschreitung', 'anbieter_nicht_erreichbar', 'anbieter_limit', 'anbieter_fehler']);
export const providerError = (code, extra = {}) => Object.assign(new Error(code), { providerError: code, retryable: RETRYABLE.has(code), ...extra });

export function classifyStatus(status) {
  if (status === 401 || status === 403) return 'anbieter_auth';
  if (status === 429) return 'anbieter_limit';
  if (status >= 500) return 'anbieter_fehler';
  if (status >= 400) return 'anbieter_abgelehnt';
  return null;
}

export function createProviderHttp({ baseUrl, token = '', authScheme = 'Bearer', timeoutMs = 8000, retries = 2, backoffMs = 250, maxRetryAfterMs = 5000, fetchImpl = fetch, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) }) {
  if (!/^https?:\/\//i.test(String(baseUrl || ''))) throw new Error('Basis-URL des Anbieters fehlt oder ist ungültig.');
  const base = String(baseUrl).replace(/\/+$/, '');
  async function once(method, path, body) {
    const ctl = new AbortController(); let timedOut = false;
    const t = setTimeout(() => { timedOut = true; ctl.abort(); }, timeoutMs);
    try {
      const res = await fetchImpl(`${base}${path}`, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `${authScheme} ${token}` } : {}) }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}), signal: ctl.signal });
      const code = classifyStatus(res.status);
      if (code) throw providerError(code, { status: res.status, retryAfterMs: res.status === 429 ? Math.min(maxRetryAfterMs, Math.max(0, Number(res.headers?.get?.('retry-after')) * 1000 || 0)) : 0 });
      let json = null; try { json = await res.json(); } catch { /* leerer Körper ist erlaubt */ }
      return { status: res.status, json };
    } catch (e) {
      if (e.providerError) throw e;
      throw providerError(timedOut || e?.name === 'AbortError' ? 'anbieter_zeitueberschreitung' : 'anbieter_nicht_erreichbar');   // keine Details (könnten Zugangsdaten/URLs enthalten)
    } finally { clearTimeout(t); }
  }
  return {
    async request(method, path, body, { idempotent = method === 'GET' || method === 'DELETE' || method === 'HEAD' } = {}) {
      let last;
      for (let i = 0; i <= (idempotent ? retries : 0); i++) {
        try { return await once(method, path, body); }
        catch (e) { last = e; if (!e.retryable || i >= retries || !idempotent) break; await sleep(Math.max(e.retryAfterMs || 0, backoffMs * 2 ** i)); }
      }
      throw last;
    },
  };
}
