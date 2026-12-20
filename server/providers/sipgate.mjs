/* sipgate-Flow-Adapter (AI Flow, ausgehende Rückrufe). STATUS: implementiert und gegen Fake-Fetch/lokalen Fake-HTTP-Server getestet –
   GEGEN DIE ECHTE sipgate-API NICHT VERIFIZIERT. Die Endpunktform (POST /v3/ai-flows/:id/call) stammt aus Sekundärquellen und muss gegen die offizielle Doku
   (flow.sipgate.io) geprüft werden; die Outbound-Freischaltung erfolgt durch sipgate-Support. Ereignisnamen sind über `normalize` anpassbar.
   Was belastbar ist: Basis-URL/Token/Zeitlimit kommen aus der Konfiguration (SIPGATE_*), Fehler werden einheitlich klassifiziert (providers/http.mjs),
   ein POST (Anruf auslösen) wird NIE automatisch wiederholt (sonst drohen doppelte Anrufe), Statusabfragen werden bei vorübergehenden Fehlern wiederholt. */
import { normalizeEvent } from './mock.mjs';
import { createProviderHttp, providerError } from './http.mjs';

export function createSipgateProvider({ apiBase, flowId, token, authScheme = 'Bearer', timeoutMs = 8000, retries = 2, backoffMs = 250, fetchImpl = fetch, sleep, normalize = normalizeEvent }) {
  const http = createProviderHttp({ baseUrl: apiBase, token, authScheme, timeoutMs, retries, backoffMs, fetchImpl, ...(sleep ? { sleep } : {}) });
  const f = encodeURIComponent(flowId);
  return {
    name: 'sipgate', mock: false, verified: false,   // verified=false: nicht gegen die echte API geprüft
    async createOutboundCall({ to, requestId, scenario, maxSeconds }) {
      const { json } = await http.request('POST', `/v3/ai-flows/${f}/call`, { to, metadata: { requestId, scenario, maxSeconds } });
      const id = json?.callId || json?.id || json?.sessionId;
      if (typeof id !== 'string') throw providerError('anbieter_antwort');
      return { providerCallId: id, status: 'wartend', mock: false };
    },
    async getCallStatus(providerCallId) {
      const { json } = await http.request('GET', `/v3/ai-flows/${f}/calls/${encodeURIComponent(providerCallId)}`);
      return normalize(json) || { status: 'wartend' };
    },
    handleProviderWebhook: (payload) => normalize(payload),
    async terminateCall(providerCallId) {
      try { await http.request('DELETE', `/v3/ai-flows/${f}/calls/${encodeURIComponent(providerCallId)}`); return { ok: true }; }
      catch (e) { if (e.status) return { ok: false }; throw e; }
    },
    http,   // für den Telefonie-Adapter (Erreichbarkeitsprüfung)
  };
}
