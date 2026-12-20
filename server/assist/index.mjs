/* Telvo Assist – Verdrahtung. createAssist() liefert:
     routes   HTTP-Handler (pub/portal) für server/api.mjs
     service  state(), message()
     voice    Schnittstelle für die Sprachumsetzung (gleiche Policy/Allowlist/Quoten wie Text): instructions, tools, executeTool, reserve, recordUsage
     status() ehrlicher Betriebszustand ohne Geheimnisse (für Integrationsübersicht/Start-Log)
   Architektur und Vertrag: docs/telvo-assist.md. */
import { loadKnowledge } from './knowledge.mjs';
import { createProvider, createNoneProvider } from './provider.mjs';
import { createStore } from './store.mjs';
import { createProposals } from './proposals.mjs';
import { createTools } from './tools.mjs';
import { createService, costEstimate } from './service.mjs';
import { createRoutes } from './routes.mjs';
import { buildInstructions, portalSession, publicSession, newCanary } from './context.mjs';
import { createAssistVoice } from './voice.mjs';   // Sprachmodus (Client-Secret, Tool-Route, Abrechnung)

export function createAssist({ config, db, assistants, provisioning, billing, audit, botcheck, limiter, logger, fetchImpl = undefined, knowledge = loadKnowledge() }) {
  let provider;
  try { provider = createProvider({ config, knowledge, fetchImpl }); }
  catch (e) {   // z. B. echter Host ohne Freigabe oder fehlender Schlüssel/Modell: Assist bleibt aus, es wird nichts gesendet
    const initError = /Freigabe/.test(e.message) ? 'nicht_freigegeben' : 'nicht_konfiguriert';
    logger?.warn?.('assist.provider_nicht_bereit', { grund: initError });
    provider = { ...createNoneProvider(), initError };
  }
  const store = createStore({ db });
  const proposals = createProposals({ db, assistants, audit, config, logger });
  const tools = createTools({ knowledge, assistants, provisioning, proposals, audit, logger });
  const service = createService({ config, knowledge, getProvider: () => provider, store, tools, assistants, provisioning, billing, audit, logger });
  const textRoutes = createRoutes({ config, service, store, proposals, botcheck, limiter, voiceState: () => voiceService.state() });
  const L = config.assist.limits;

  const voiceCanary = newCanary();   // eigene Kennung für Sprachanweisungen (getrennt vom Text-Canary: ein Treffer verrät nie die jeweils andere Kennung)
  const voice = {
    /** Zustand (Kill-Switch, Konfiguration). Das Voice-Backend startet nur Sitzungen, wenn `available`. */
    state: () => service.state(),
    /** Sitzungen IMMER serverseitig bilden: portalSession({ tenantId, userId, role, ... }) bzw. publicSession({ subnetHash }). */
    portalSession, publicSession,
    instructions: ({ session, area = 'allgemein' }) => buildInstructions({ session: { ...session, area }, area, canary: voiceCanary }),
    canary: voiceCanary,
    /** Realtime-kompatible Tool-Definitionen (dieselbe Allowlist wie Text). */
    tools: (session) => tools.definitions(session).map((d) => ({ type: 'function', name: d.name, description: d.description, parameters: d.parameters })),
    /** Gleiche Berechtigungsprüfung, Schema-Validierung und Auditierung wie im Textpfad. Rückgabe { ok, output } (output = JSON-String, nicht vertrauenswürdige Daten). */
    executeTool: async (session, name, args) => { const r = await tools.execute(session, name, args); return { ok: r.ok, code: r.code, status: r.status, output: r.output, ...(r.data?.proposal ? { proposal: r.data.proposal } : {}) }; },
    /** Kontingent für eine Sprachsitzung reservieren (kind = voice, getrennt von Text). */
    reserve: (session) => store.reserve(session, { kind: 'voice', limits: L }),
    /** Nutzung einer Sprachsitzung abschließen (Audiosekunden, Tokens, Latenz, Status). Kosten nur, wenn eine Preistabelle konfiguriert ist (sonst NULL). */
    recordUsage: (session, reservationId, { model, audioSeconds = 0, inputTokens = 0, outputTokens = 0, cachedTokens = 0, latencyMs = null, status = 'ok', errorClass = null, conversationId = null }) =>
      store.finish(session, reservationId, { status, provider: 'openai-live', model, audioSeconds, inputTokens, outputTokens, cachedTokens, latencyMs, errorClass, conversationId, cost: costEstimate(config.assist.prices, { audioSeconds, kind: 'voice' }) }),
  };

  const voiceService = createAssistVoice({ config, assist: { store, voice }, assistants, botcheck, logger, fetchImpl });
  const routes = {   // Text-Routen zuerst, dann Sprach-Routen (/assist/voice/*)
    pub: async (...a) => (await textRoutes.pub(...a)) || voiceService.routes.pub(...a),
    portal: async (...a) => (await textRoutes.portal(...a)) || voiceService.routes.portal(...a),
  };

  return {
    routes, voiceService, service, store, proposals, tools, knowledge, voice,
    get provider() { return provider; },
    /** Ehrlicher Betriebszustand für die Integrationsübersicht (keine Geheimnisse). */
    status() {
      const a = config.assist;
      if (!a.enabled) return { level: 'aus', detail: 'Telvo Assist ist per TELVO_ASSIST_ENABLED=0 ausgeschaltet.' };
      if (provider.initError === 'nicht_freigegeben') return { level: 'vorbereitet', detail: 'Echter OpenAI-Host ohne Freigabe: Es werden keine echten Aufrufe gesendet.', missing: ['TELVO_ALLOW_REAL_ASSIST=1 (nur nach ausdrücklicher Freigabe)'] };
      if (provider.id === 'none') return { level: 'vorbereitet', detail: 'Telvo Assist ist nicht konfiguriert (kein Modell/Schlüssel/Treiber).', missing: ['OPENAI_ASSIST_MODEL', 'OPENAI_API_KEY', 'TELVO_ASSIST_PROVIDER=openai'] };
      if (provider.simulated) return { level: 'simuliert', detail: 'SIMULIERT: regelbasierter Treiber (kein KI-Modell), nur Entwicklung/Test.' };
      if (provider.real === false) return { level: 'simuliert', detail: 'Basis-URL ist kein echter OpenAI-Host (Test/Fake-Server): keine echten Aufrufe.' };
      return { level: 'live', detail: `Responses-API-Anbindung aktiv (Modell ${a.model}).` };
    },
  };
}
