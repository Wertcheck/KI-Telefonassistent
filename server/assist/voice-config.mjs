/* Konfiguration des Sprachmodus von Telvo Assist (docs/telvo-assist.md, Abschnitt „Sprachmodus“). Eigene Grenzen, getrennt von Text und von der Telefonie.
   Wird von server/config.mjs als `cfg.assist.voice` eingebunden. Schlüssel/Modell kommen aus den bestehenden Variablen (OPENAI_API_KEY, OPENAI_LIVE_MODEL). */
const int = (env, k, d, min, max) => {
  const v = env[k]; if (v === undefined || v === '') return d;
  const n = Number(v); if (!Number.isInteger(n) || n < min || n > max) throw new Error(`Ungültiger Zahlenwert für ${k}: ${v}`);
  return n;
};
export function assistVoiceConfig(env, { production, assist, voice }) {
  const flag = env.TELVO_ASSIST_VOICE_ENABLED;
  if (flag !== undefined && flag !== '' && !['0', '1'].includes(flag)) throw new Error('TELVO_ASSIST_VOICE_ENABLED muss 0 oder 1 sein.');
  const provider = env.TELVO_ASSIST_VOICE_PROVIDER || (assist.provider === 'fake' ? 'fake' : (assist.apiKey && voice?.model ? 'openai' : 'none'));
  if (!['openai', 'fake', 'none'].includes(provider)) throw new Error('TELVO_ASSIST_VOICE_PROVIDER muss openai, fake oder none sein.');
  if (production && provider === 'fake') throw new Error('Der Assist-Sprachtreiber „fake“ (simuliert) ist in Produktion nicht erlaubt.');
  return {
    enabled: flag !== '0', provider,
    model: voice?.model || '', voice: voice?.voice || 'marin',
    maxSeconds: int(env, 'TELVO_ASSIST_VOICE_MAX_SECONDS', 300, 30, 1800),          // harte Sitzungsdauer (serverseitig gemessen)
    graceSeconds: int(env, 'TELVO_ASSIST_VOICE_GRACE_SECONDS', 20, 0, 120),         // Kulanz, danach beendet der Server NUR seine Buchung/Tool-Route (die WebRTC-Verbindung läuft Client↔OpenAI; der Server kann sie nicht trennen)
    maxOutputTokens: int(env, 'TELVO_ASSIST_VOICE_MAX_OUTPUT_TOKENS', 600, 50, 4000),   // Ausgabegrenze je Antwort im Client-Secret (UNVERIFIZIERT, ob der Anbieter sie hier durchsetzt)
    secretTtlSeconds: int(env, 'TELVO_ASSIST_VOICE_SECRET_TTL', 60, 10, 600),       // Gültigkeit des Client-Secrets (zum Verbinden)
    toolMax: int(env, 'TELVO_ASSIST_VOICE_TOOL_MAX', 30, 1, 200),                   // Tool-Aufrufe je Sitzung
    perMinuteNet: int(env, 'TELVO_ASSIST_VOICE_PUBLIC_PER_MIN', 3, 1, 60),
    perMinuteUser: int(env, 'TELVO_ASSIST_VOICE_USER_PER_MIN', 5, 1, 60),
    concurrent: { global: int(env, 'TELVO_ASSIST_VOICE_CONCURRENT_GLOBAL', 5, 1, 1000), tenant: int(env, 'TELVO_ASSIST_VOICE_CONCURRENT_TENANT', 2, 1, 100), net: int(env, 'TELVO_ASSIST_VOICE_CONCURRENT_NET', 1, 1, 20) },
    limits: {   // Sitzungen je Tag (Zählung getrennt von Text: kind = voice)
      publicDayNet: int(env, 'TELVO_ASSIST_VOICE_PUBLIC_DAY_NET', 3, 1, 10000),
      publicDayGlobal: int(env, 'TELVO_ASSIST_VOICE_PUBLIC_DAY_GLOBAL', 100, 1, 1000000),
      tenantDay: int(env, 'TELVO_ASSIST_VOICE_TENANT_DAY', 20, 1, 100000),
      userDay: int(env, 'TELVO_ASSIST_VOICE_USER_DAY', 10, 1, 100000),
    },
  };
}
