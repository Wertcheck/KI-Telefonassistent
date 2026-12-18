/* Konfiguration ausschließlich aus Umgebungsvariablen (Server). Geheimnisse stehen nie im Repository und nie im Frontend. */
import { randomBytes } from 'node:crypto';

const int = (v, d, min = 0, max = Infinity) => {
  if (v === undefined || v === '') return d;
  const n = Number(v);
  if (!Number.isInteger(n) || n < min || n > max) throw new Error(`Ungültiger Zahlenwert: ${v}`);
  return n;
};
const list = (v, d) => (v ? String(v).split(',').map((s) => s.trim()).filter(Boolean) : d);

/** Aktuelle Fassung des Einwilligungs-/Hinweistextes. Bei Textänderung hochzählen; das Frontend sendet sie mit. */
export const CONSENT_VERSION = '2026-1';

export const SCENARIOS = ['handwerk', 'praxis', 'kanzlei', 'immobilien', 'onlineshop', 'allgemein'];

export function loadConfig(env = process.env) {
  const production = env.NODE_ENV === 'production';
  const provider = env.TELVO_PROVIDER || (production ? '' : 'mock');
  if (!['mock', 'sipgate'].includes(provider)) throw new Error('TELVO_PROVIDER muss „mock“ oder „sipgate“ sein.');
  if (production && provider === 'mock' && env.TELVO_ALLOW_MOCK_IN_PRODUCTION !== '1')
    throw new Error('Mock-Provider ist in Produktion nicht erlaubt (TELVO_ALLOW_MOCK_IN_PRODUCTION=1 nur bewusst setzen).');

  const hashSecret = env.TELVO_HASH_SECRET || '';
  if (provider !== 'mock' && hashSecret.length < 32) throw new Error('TELVO_HASH_SECRET (mind. 32 Zeichen) fehlt.');
  const webhookSecret = env.TELVO_WEBHOOK_SECRET || '';
  if (provider !== 'mock' && webhookSecret.length < 32) throw new Error('TELVO_WEBHOOK_SECRET (mind. 32 Zeichen) fehlt.');

  const origins = list(env.TELVO_ALLOWED_ORIGINS, []);
  if (production && !origins.length) throw new Error('TELVO_ALLOWED_ORIGINS fehlt (z. B. https://wertcheck.github.io).');

  const cfg = {
    port: int(env.PORT, 8787, 1, 65535),
    production,
    provider,
    mock: provider === 'mock',
    origins,
    allowedCountries: list(env.TELVO_ALLOWED_COUNTRIES, ['DE']),
    /** Schlüssel für Pseudonymisierung von Rufnummer und IP (HMAC). Ohne Angabe nur im Mock/Entwicklung: zufällig je Prozess. */
    hashSecret: hashSecret || randomBytes(32).toString('hex'),
    webhookSecret: webhookSecret || (provider === 'mock' ? randomBytes(32).toString('hex') : ''),
    trustProxyHops: int(env.TELVO_TRUST_PROXY_HOPS, 0, 0, 5),
    limits: {
      ipPerHour: int(env.TELVO_LIMIT_IP_PER_HOUR, 5, 1),
      phonePerDay: int(env.TELVO_LIMIT_PHONE_PER_DAY, 2, 1),
      phoneCooldownMin: int(env.TELVO_PHONE_COOLDOWN_MIN, 15, 0),
      dailyBudget: int(env.TELVO_DAILY_CALL_BUDGET, 100, 1),
      maxConcurrent: int(env.TELVO_MAX_CONCURRENT_CALLS, 3, 1),
      callMaxSeconds: int(env.TELVO_CALL_MAX_SECONDS, 180, 30, 900),
      bodyBytes: 4096,
      webhookBodyBytes: 16384,
    },
    /** Aufbewahrung der Anforderungs-Datensätze (ohne Rufnummer). Die Nummer wird nie gespeichert, nur ein HMAC. */
    retentionHours: int(env.TELVO_RETENTION_HOURS, 24, 1, 24 * 30),
    sipgate: {
      apiBase: env.SIPGATE_API_BASE || '',
      flowId: env.SIPGATE_FLOW_ID || '',
      token: env.SIPGATE_TOKEN || '',
      authScheme: env.SIPGATE_AUTH_SCHEME || 'Bearer',
      timeoutMs: int(env.SIPGATE_TIMEOUT_MS, 8000, 1000, 30000),
    },
  };
  if (env.TELVO_BOTCHECK) throw new Error('TELVO_BOTCHECK ist noch nicht umgesetzt (Bot-Schutz fehlt).');
  return cfg;
}
