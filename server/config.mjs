/* Konfiguration ausschließlich aus Umgebungsvariablen (Server). Geheimnisse stehen nie im Repository und nie im Frontend. */
import { randomBytes } from 'node:crypto';
import { dataKey } from './core/security.mjs';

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
  cfg.env = ['local', 'test', 'staging', 'production'].includes(env.TELVO_ENV) ? env.TELVO_ENV : (production ? 'production' : 'local');
  if (cfg.env === 'production' && !production) throw new Error('TELVO_ENV=production verlangt NODE_ENV=production.');
  /** Datenbank (PostgreSQL, Laufzeitrolle telvo_app). Ohne Angabe läuft nur der Rückruf-Dienst im Speicher; Voice bleibt aus. */
  cfg.db = { url: env.TELVO_DATABASE_URL || '', configured: Boolean(env.TELVO_DATABASE_URL), statementTimeoutMs: int(env.TELVO_DB_STATEMENT_TIMEOUT_MS, 5000, 100, 60000), poolMax: int(env.TELVO_DB_POOL_MAX, 10, 1, 100) };
  /** GPT-Live. Der Schlüssel kommt nur aus der Umgebung/Secret-Store, wird nie geloggt und nie an das Frontend gegeben.
      Fehlt er, startet der Dienst trotzdem; Voice meldet dann „nicht konfiguriert“ mit Grund (kein Absturz). */
  const missing = [];
  if (!env.OPENAI_API_KEY) missing.push('OPENAI_API_KEY');
  if (!env.OPENAI_WEBHOOK_SECRET) missing.push('OPENAI_WEBHOOK_SECRET');
  if (!cfg.db.configured) missing.push('TELVO_DATABASE_URL');
  cfg.voice = {
    configured: missing.length === 0, missing,
    apiKey: env.OPENAI_API_KEY || '', webhookSecret: env.OPENAI_WEBHOOK_SECRET || '',
    model: env.OPENAI_LIVE_MODEL || 'gpt-live-1.1',
    baseUrl: env.OPENAI_BASE_URL || 'https://api.openai.com',
    allowReal: env.TELVO_ALLOW_REAL_LIVE === '1',        // Sperre: ohne gesonderte Freigabe kein Aufruf gegen echte OpenAI-Hosts
    voice: env.TELVO_LIVE_VOICE || 'marin',
    reconnect: { baseMs: 200, maxMs: 5000, attempts: 5 },
    limits: {
      perDidPerMinute: int(env.TELVO_VOICE_DID_PER_MIN, 6, 1), globalPerMinute: int(env.TELVO_VOICE_GLOBAL_PER_MIN, 30, 1),
      globalConcurrent: int(env.TELVO_VOICE_GLOBAL_CONCURRENT, 10, 1), tenantConcurrent: int(env.TELVO_VOICE_TENANT_CONCURRENT, 3, 1),
      callMaxSeconds: int(env.TELVO_VOICE_CALL_MAX_SECONDS, 600, 30, 7200), tenantDailySeconds: int(env.TELVO_VOICE_TENANT_DAILY_SECONDS, 7200, 60),
      toolTimeoutMs: int(env.TELVO_VOICE_TOOL_TIMEOUT_MS, 5000, 500, 30000), bodyBytes: 65536,
    },
  };
  /** Konto-/Portal-API. Zahlungstreiber: none (Standard) oder mock (nur Test, nie in Produktion). Mailtreiber: outbox (nur Datenbank-Ausgang, kein Versand). */
  cfg.paymentDriver = env.TELVO_PAYMENT_DRIVER || 'none';
  if (!['none', 'mock'].includes(cfg.paymentDriver)) throw new Error('TELVO_PAYMENT_DRIVER muss „none“ oder „mock“ sein (kein echter Zahlungsanbieter angebunden).');
  if (production && cfg.paymentDriver === 'mock') throw new Error('Zahlungstreiber „mock“ ist in Produktion nicht erlaubt.');
  cfg.mailDriver = env.TELVO_MAIL_DRIVER || 'outbox';
  if (cfg.mailDriver !== 'outbox') throw new Error('TELVO_MAIL_DRIVER: nur „outbox“ ist implementiert (kein E-Mail-Dienst angebunden).');
  cfg.portalBase = env.TELVO_PORTAL_BASE_URL || 'http://localhost:4173/portal/';
  cfg.cookieSecure = env.TELVO_COOKIE_SECURE === '1';
  cfg.dataKey = dataKey(env);
  cfg.accountLimitScale = int(env.TELVO_ACCOUNT_LIMIT_SCALE, 1, 1, 1000);
  if (cfg.accountLimitScale !== 1 && cfg.env !== 'local' && cfg.env !== 'test') throw new Error('TELVO_ACCOUNT_LIMIT_SCALE ist nur in local/test erlaubt.');   // nur für Tests erhöhen
  cfg.accountMinMs = int(env.TELVO_ACCOUNT_MIN_MS, 400, 0, 5000);   // N1: Mindestantwortzeit für Registrierung/Passwort-Reset/Erneut-senden
  if (cfg.accountMinMs !== 400 && cfg.env !== 'local' && cfg.env !== 'test') throw new Error('TELVO_ACCOUNT_MIN_MS ist nur in local/test änderbar.');
  cfg.devOperator = env.TELVO_DEV_OPERATOR === '1';   // lokal/Test: simulierter Betreiberschritt (Vertrag bestätigen, Assistent aktivieren)
  if (cfg.devOperator && !['local', 'test'].includes(cfg.env)) throw new Error('TELVO_DEV_OPERATOR ist nur in local/test erlaubt.');
  cfg.devOutbox = env.TELVO_DEV_OUTBOX === '1';
  if (cfg.devOutbox && !['local', 'test'].includes(cfg.env)) throw new Error('TELVO_DEV_OUTBOX ist nur in local/test erlaubt.');
  cfg.accounts = { enabled: cfg.db.configured };
  /** H1: Die Sitzung ist ein SameSite=Lax-Cookie. Das funktioniert (und ist CSRF-seitig sicher) nur, wenn Portal und API zur selben registrierbaren Domain
      gehören (portal.telvo.de ↔ api.telvo.de). In Produktion wird das beim Start erzwungen; TELVO_API_PUBLIC_URL ist dort Pflicht. */
  cfg.apiPublicUrl = env.TELVO_API_PUBLIC_URL || '';
  if (cfg.accounts.enabled && production) {
    if (!cfg.apiPublicUrl) throw new Error('TELVO_API_PUBLIC_URL fehlt (z. B. https://api.telvo.de).');
    const bad = sameSiteProblems(cfg.apiPublicUrl, [cfg.portalBase, ...origins]);
    if (bad.length) throw new Error('Portal/API nicht same-site oder ohne HTTPS: ' + bad.join(', '));
  }
  if (env.TELVO_BOTCHECK) throw new Error('TELVO_BOTCHECK ist noch nicht umgesetzt (Bot-Schutz fehlt).');
  return cfg;
}

const MULTI_SUFFIX = new Set(['co.uk', 'org.uk', 'com.au', 'co.at', 'or.at', 'com.br', 'co.jp', 'com.tr']);
/** Registrierbare Domain (vereinfacht, ohne vollständige Public-Suffix-Liste; gängige Mehrteil-Endungen berücksichtigt). */
export function registrableDomain(host) {
  const p = String(host).toLowerCase().split('.'); if (p.length <= 2) return p.join('.');
  const last2 = p.slice(-2).join('.'); return MULTI_SUFFIX.has(last2) ? p.slice(-3).join('.') : last2;
}
/** Liefert die Adressen, die nicht https sind oder nicht zur registrierbaren Domain der API passen. */
export function sameSiteProblems(apiUrl, others) {
  const out = []; let api; try { api = new URL(apiUrl); } catch { return [apiUrl]; }
  if (api.protocol !== 'https:') out.push(apiUrl);
  for (const o of others) { try { const u = new URL(o); if (u.protocol !== 'https:' || registrableDomain(u.hostname) !== registrableDomain(api.hostname)) out.push(o); } catch { out.push(String(o)); } }
  return out;
}
