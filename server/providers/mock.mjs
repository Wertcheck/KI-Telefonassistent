/* Mock-Anbieter: löst NIEMALS einen echten Anruf aus und meldet nie „verbunden“. Nur für Entwicklung/Tests. */
export function createMockProvider() {
  const calls = new Map();
  return {
    name: 'mock', mock: true,
    async createOutboundCall({ requestId }) {
      const providerCallId = 'mock_' + requestId;
      calls.set(providerCallId, { status: 'wartend', requestId });
      return { providerCallId, status: 'wartend', mock: true };
    },
    async getCallStatus(providerCallId) { const c = calls.get(providerCallId); return c ? { status: c.status } : { status: 'fehlgeschlagen', reason: 'unbekannt' }; },
    handleProviderWebhook(payload) { return normalizeEvent(payload); },
    async terminateCall(providerCallId) { const c = calls.get(providerCallId); if (c) c.status = 'abgeschlossen'; return { ok: true }; },
    calls,
  };
}

/** Gemeinsames Eventformat der Adapter: { eventId, providerCallId, status, reason? } oder null. */
export function normalizeEvent(p) {
  if (!p || typeof p !== 'object') return null;
  const MAP = { 'call.ringing': 'wird_angerufen', 'call.answered': 'verbunden', 'call.completed': 'abgeschlossen', 'call.failed': 'fehlgeschlagen', 'call.busy': 'fehlgeschlagen', 'call.no_answer': 'fehlgeschlagen' };
  const status = MAP[p.type];
  if (!status || typeof p.callId !== 'string' || typeof p.eventId !== 'string') return null;
  return { eventId: p.eventId.slice(0, 100), providerCallId: p.callId.slice(0, 100), status, reason: p.type === 'call.busy' ? 'besetzt' : p.type === 'call.no_answer' ? 'keine_antwort' : undefined };
}
