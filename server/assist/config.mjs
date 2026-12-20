/* Konfiguration von Telvo Assist aus Umgebungsvariablen (siehe docs/telvo-assist.md, Abschnitt 8). Wird von server/config.mjs als `cfg.assist` eingebunden.
   Kein erfundener Modellname als Standard: ohne OPENAI_ASSIST_MODEL bleibt der Provider „none“ (Assist = „nicht konfiguriert“).
   Der gemeinsame OPENAI_API_KEY wird wie bei Voice nur aus der Umgebung gelesen und nie ausgegeben. */
const int = (env, k, d, min = 0, max = Infinity) => {
  const v = env[k]; if (v === undefined || v === '') return d;
  const n = Number(v); if (!Number.isInteger(n) || n < min || n > max) throw new Error(`Ungültiger Zahlenwert für ${k}: ${v}`);
  return n;
};
export const PROVIDERS = ['openai', 'fake', 'none'];

/** Preistabelle (PLATZHALTER, EUR). Nie erfundene Preise als Fakt: ohne TELVO_ASSIST_PRICES bleibt die Kostenschätzung NULL.
    Erwartet JSON: { "textInputPerMTok": 0, "textOutputPerMTok": 0, "textCachedInputPerMTok": 0, "voicePerMinute": 0 } (EUR; fehlende Schlüssel = unbekannt). */
function parsePrices(raw) {
  if (!raw) return null;
  let o; try { o = JSON.parse(raw); } catch { throw new Error('TELVO_ASSIST_PRICES ist kein gültiges JSON.'); }
  if (!o || typeof o !== 'object' || Array.isArray(o)) throw new Error('TELVO_ASSIST_PRICES erwartet ein JSON-Objekt.');
  const out = {};
  for (const k of ['textInputPerMTok', 'textOutputPerMTok', 'textCachedInputPerMTok', 'voicePerMinute']) {
    if (o[k] === undefined) continue;
    if (typeof o[k] !== 'number' || !(o[k] >= 0) || o[k] > 100000) throw new Error(`TELVO_ASSIST_PRICES.${k} muss eine Zahl ≥ 0 sein.`);
    out[k] = o[k];
  }
  return out;
}

export function assistConfig(env, { production, voice }) {
  const flag = env.TELVO_ASSIST_ENABLED;
  if (flag !== undefined && flag !== '' && !['0', '1'].includes(flag)) throw new Error('TELVO_ASSIST_ENABLED muss 0 oder 1 sein.');
  const enabled = flag !== '0';
  const model = (env.OPENAI_ASSIST_MODEL || '').trim();
  const provider = env.TELVO_ASSIST_PROVIDER || (model ? 'openai' : 'none');
  if (!PROVIDERS.includes(provider)) throw new Error('TELVO_ASSIST_PROVIDER muss openai, fake oder none sein.');
  if (production && provider === 'fake') throw new Error('Der Assist-Treiber „fake“ (simuliert) ist in Produktion nicht erlaubt.');
  const apiKey = env.OPENAI_API_KEY || '';
  if (production && enabled && provider === 'openai' && (!model || !apiKey)) throw new Error('TELVO_ASSIST_PROVIDER=openai verlangt in Produktion OPENAI_ASSIST_MODEL und OPENAI_API_KEY.');
  const baseUrl = env.OPENAI_BASE_URL || voice?.baseUrl || 'https://api.openai.com';
  let bu; try { bu = new URL(baseUrl); } catch { throw new Error('OPENAI_BASE_URL ist keine gültige URL.'); }
  if (production && apiKey && bu.hostname.toLowerCase().replace(/\.+$/, '') !== 'api.openai.com') throw new Error('In Produktion muss OPENAI_BASE_URL leer bleiben oder https://api.openai.com sein (der Schlüssel geht nur an den echten Anbieter).');
  if (production && apiKey && bu.protocol !== 'https:') throw new Error('In Produktion muss OPENAI_BASE_URL https:// verwenden.');
  const hostAllowlist = String(env.TELVO_ASSIST_HOST_ALLOWLIST || '').split(',').map((x) => x.trim().toLowerCase()).filter(Boolean);
  return {
    enabled, provider, model, apiKey, baseUrl, hostAllowlist,
    allowReal: env.TELVO_ALLOW_REAL_ASSIST === '1',                 // Sperre: ohne gesonderte Freigabe kein Aufruf gegen den echten OpenAI-Host
    timeoutMs: int(env, 'TELVO_ASSIST_TIMEOUT_MS', 20000, 1000, 120000),
    retries: int(env, 'TELVO_ASSIST_RETRIES', 1, 0, 3),
    limits: {
      publicPerMin: int(env, 'TELVO_ASSIST_PUBLIC_PER_MIN', 6, 1, 600),
      publicDayNet: int(env, 'TELVO_ASSIST_PUBLIC_DAY_NET', 30, 1, 100000),
      publicDayGlobal: int(env, 'TELVO_ASSIST_PUBLIC_DAY_GLOBAL', 1000, 1, 10000000),
      publicDayTokens: int(env, 'TELVO_ASSIST_PUBLIC_DAY_TOKENS', 1500000, 1000, 2000000000),   // Tokens (Ein-+Ausgabe) je Tag, öffentlich gesamt (weiche Grenze)
      tenantDayTokens: int(env, 'TELVO_ASSIST_TENANT_DAY_TOKENS', 600000, 1000, 2000000000),   // Tokens je Tag und Mandant (weiche Grenze)
      tenantDay: int(env, 'TELVO_ASSIST_TENANT_DAY', 200, 1, 1000000),
      userDay: int(env, 'TELVO_ASSIST_USER_DAY', 100, 1, 1000000),
      userPerMin: int(env, 'TELVO_ASSIST_USER_PER_MIN', 30, 1, 600),
      maxInputChars: int(env, 'TELVO_ASSIST_MAX_INPUT_CHARS', 1000, 50, 8000),
      maxHistory: int(env, 'TELVO_ASSIST_MAX_HISTORY', 12, 0, 40),
      maxOutputTokens: int(env, 'TELVO_ASSIST_MAX_OUTPUT_TOKENS', 700, 50, 4000),
      toolLoops: int(env, 'TELVO_ASSIST_TOOL_LOOPS', 4, 1, 8),
      convMessages: int(env, 'TELVO_ASSIST_CONV_MESSAGES', 40, 2, 200),
      proposalTtlHours: int(env, 'TELVO_ASSIST_PROPOSAL_TTL_HOURS', 24, 1, 168),
    },
    prices: parsePrices(env.TELVO_ASSIST_PRICES || ''),            // PLATZHALTER (siehe oben)
  };
}
