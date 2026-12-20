/* Schnittstellenvertrag für BROWSER-/App-Sprachsitzungen von Telvo Assist (kurzlebiges Client-Secret + WebRTC), an EINER Stelle.
   *** UNVERIFIZIERT – vor dem ersten echten Aufruf mit der aktuellen OpenAI-API-Referenz abgleichen. ***
   Die Pfade und Felder unten entsprechen dem Realtime-Browser-Muster (Server fordert Client-Secret an, Browser tauscht SDP mit der Anruf-URL),
   sind für die in diesem Repo verwendete GPT-Live-Variante (server/voice/contract.mjs) aber NICHT belegt und wurden nie gegen die echte API ausgeführt.
   Es gibt keine echten Aufrufe ohne TELVO_ALLOW_REAL_ASSIST=1; Tests laufen ausschließlich gegen lokale Fake-Server.
   Abgleichspunkte: (1) Pfad/Body/Antwortfelder der Client-Secret-Erzeugung, (2) SDP-Austausch-URL, (3) Name des Datenkanals und Ereignisse,
   (4) ob Tools/Anweisungen in der Client-Secret-Sitzung vorkonfiguriert werden dürfen, (5) Modellname (OPENAI_LIVE_MODEL). */
export const VERIFIED = false;
export const CLIENT_SECRET_PATH = '/v1/realtime/client_secrets';
export const CALLS_PATH = '/v1/realtime/calls';          // Browser: POST SDP-Angebot (Content-Type application/sdp) mit dem Client-Secret als Bearer
export const DATA_CHANNEL = 'oai-events';

/** Body der Client-Secret-Anforderung. Anweisungen und Tools werden serverseitig VORBELEGT. ACHTUNG (Restrisiko, siehe docs/telvo-assist.md): Mit dem Client-Secret verbindet sich der Client direkt mit OpenAI und kann
    die Sitzung dort grundsätzlich selbst per session.update ändern oder länger offen halten als maxSeconds; ob/wie der Anbieter das für Client-Secrets sperrt, ist UNVERIFIZIERT. Die serverseitige Dauer/Abrechnung (Serveruhr) und die
    Tool-Route (Berechtigung/Allowlist beim Server) bleiben davon unberührt. `max_output_tokens` begrenzt die Ausgabe je Antwort, soweit der Anbieter das Feld in dieser Sitzungsart akzeptiert (UNVERIFIZIERT). */
export function buildClientSecretRequest({ model, instructions, tools, voice, ttlSeconds = 60, maxOutputTokens = null }) {
  return {
    expires_after: { anchor: 'created_at', seconds: ttlSeconds },
    session: { type: 'realtime', model, instructions, tools, tool_choice: 'auto', ...(maxOutputTokens ? { max_output_tokens: maxOutputTokens } : {}), ...(voice ? { audio: { output: { voice } } } : {}) },
  };
}
/** Antwort lesen: nur Wert und Ablauf werden übernommen (nie die zurückgespiegelte Sitzungskonfiguration). Ablauf in Sekunden seit 1970 oder ISO-String. */
export function parseClientSecretResponse(json) {
  const value = typeof json?.value === 'string' && json.value.length >= 8 ? json.value : null;
  if (!value) return null;
  const raw = json.expires_at; let expiresAtMs = null;
  if (typeof raw === 'number' && Number.isFinite(raw)) expiresAtMs = raw < 1e12 ? raw * 1000 : raw;
  else if (typeof raw === 'string' && !Number.isNaN(Date.parse(raw))) expiresAtMs = Date.parse(raw);
  return { value, expiresAtMs };
}
export const callsUrl = (baseUrl) => new URL(CALLS_PATH, baseUrl).href;
