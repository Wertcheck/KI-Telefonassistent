/* sipgate-Flow-Adapter (AI Flow). STATUS: implementiert und mit Fake-Fetch getestet, NICHT gegen den echten Anbieter getestet.
   Die Endpunktform (POST /v3/ai-flows/:id/call) stammt aus Sekundärquellen und muss gegen die offizielle Doku (flow.sipgate.io)
   verifiziert werden; die Outbound-Freischaltung erfolgt durch sipgate-Support. Ereignisnamen sind über `normalize` anpassbar. */
import { normalizeEvent } from './mock.mjs';

export function createSipgateProvider({ apiBase, flowId, token, authScheme = 'Bearer', timeoutMs = 8000, fetchImpl = fetch, normalize = normalizeEvent }) {
  const headers = () => ({ 'content-type': 'application/json', authorization: `${authScheme} ${token}` });
  const call = async (path, init) => {
    const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), timeoutMs);
    try { return await fetchImpl(`${apiBase}${path}`, { ...init, headers: headers(), signal: ctl.signal }); } finally { clearTimeout(t); }
  };
  const fail = (code) => Object.assign(new Error(code), { providerError: code });
  return {
    name: 'sipgate', mock: false,
    async createOutboundCall({ to, requestId, scenario, maxSeconds }) {
      let res;
      try { res = await call(`/v3/ai-flows/${encodeURIComponent(flowId)}/call`, { method: 'POST', body: JSON.stringify({ to, metadata: { requestId, scenario, maxSeconds } }) }); }
      catch { throw fail('anbieter_nicht_erreichbar'); }
      if (res.status === 401 || res.status === 403) throw fail('anbieter_auth');
      if (res.status === 429) throw fail('anbieter_limit');
      if (!res.ok) throw fail('anbieter_fehler');
      const data = await res.json().catch(() => ({}));
      const id = data.callId || data.id || data.sessionId;
      if (typeof id !== 'string') throw fail('anbieter_antwort');
      return { providerCallId: id, status: 'wartend', mock: false };
    },
    async getCallStatus(providerCallId) {
      let res; try { res = await call(`/v3/ai-flows/${encodeURIComponent(flowId)}/calls/${encodeURIComponent(providerCallId)}`, { method: 'GET' }); } catch { throw fail('anbieter_nicht_erreichbar'); }
      if (!res.ok) throw fail('anbieter_fehler');
      return normalize(await res.json().catch(() => null)) || { status: 'wartend' };
    },
    handleProviderWebhook: (payload) => normalize(payload),
    async terminateCall(providerCallId) {
      let res; try { res = await call(`/v3/ai-flows/${encodeURIComponent(flowId)}/calls/${encodeURIComponent(providerCallId)}`, { method: 'DELETE' }); } catch { throw fail('anbieter_nicht_erreichbar'); }
      return { ok: res.ok };
    },
  };
}
