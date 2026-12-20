/* Konfiguration ausschließlich aus Umgebungsvariablen (Server). Geheimnisse stehen nie im Repository und nie im Frontend. */
import { randomBytes, createHmac } from 'node:crypto';
import { dataKey, dataKeys } from './core/security.mjs';
import { validateSecrets } from './core/secrets.mjs';
import { resolveTenantCtxKey } from './core/tenantctx.mjs';
import { assistConfig } from './assist/config.mjs';
import { assistVoiceConfig } from './assist/voice-config.mjs';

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
  // N2: Nur eindeutige Werte. Abweichende Schreibweisen (Production, prod, …) würden sonst stillschweigend wie „nicht Produktion“ behandelt und Schutzschalter aushebeln.
  if (env.NODE_ENV !== undefined && env.NODE_ENV !== '' && !['production', 'development', 'test'].includes(env.NODE_ENV)) throw new Error('NODE_ENV muss „production“, „development“ oder „test“ sein (oder leer).');
  const production = env.NODE_ENV === 'production';
  /** Demo-Profil (TELVO_ENV=demo): öffentlich erreichbare Vorschau mit simulierten Anbietern. Läuft als gehärtetes Produktionsprofil (NODE_ENV=production: Secure-Cookies, HSTS, starke Geheimnisse, Origin-Pflicht, Bot-Schutz),
      erlaubt aber ausschließlich Sandbox/Fake-Treiber und verweigert den Start, sobald ein echter Anbieter-Zugang konfiguriert ist (demoGuard am Dateiende). */
  const demo = env.TELVO_ENV === 'demo';
  if (demo && !production) throw new Error('TELVO_ENV=demo verlangt NODE_ENV=production (gehärtetes Profil).');
  const provider = env.TELVO_PROVIDER || (production && !demo ? '' : 'mock');
  if (!['mock', 'sipgate'].includes(provider)) throw new Error('TELVO_PROVIDER muss „mock“ oder „sipgate“ sein.');
  if (production && !demo && provider === 'mock' && env.TELVO_ALLOW_MOCK_IN_PRODUCTION !== '1')
    throw new Error('Mock-Provider ist in Produktion nicht erlaubt (TELVO_ALLOW_MOCK_IN_PRODUCTION=1 nur bewusst setzen).');

  const hashSecret = env.TELVO_HASH_SECRET || '';
  if (provider !== 'mock' && hashSecret.length < 32) throw new Error('TELVO_HASH_SECRET (mind. 32 Zeichen) fehlt.');
  const webhookSecret = env.TELVO_WEBHOOK_SECRET || '';
  if (provider !== 'mock' && webhookSecret.length < 32) throw new Error('TELVO_WEBHOOK_SECRET (mind. 32 Zeichen) fehlt.');

  const origins = list(env.TELVO_ALLOWED_ORIGINS, []);
  if (production && !origins.length) throw new Error('TELVO_ALLOWED_ORIGINS fehlt (z. B. https://wertcheck.github.io).');

  const cfg = {
    port: int(env.PORT, 8787, 1, 65535),
    production, demo,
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
      retries: int(env.SIPGATE_RETRIES, 2, 0, 5),
      healthPath: env.SIPGATE_HEALTH_PATH || '',   // Pfad der Erreichbarkeitsprüfung; bewusst ohne Vorgabe (keine erfundene API)
    },
  };
  cfg.env = ['local', 'test', 'staging', 'production', 'demo'].includes(env.TELVO_ENV) ? env.TELVO_ENV : (production ? 'production' : 'local');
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
  /** Telvo Assist (Produkt-/Einrichtungsassistent, Text). Eigene Freigabe/Modellvariable; gemeinsamer OPENAI_API_KEY (docs/telvo-assist.md). */
  cfg.assist = assistConfig(env, { production: production && !demo, voice: cfg.voice });   // Demo: fake erlaubt (Echt-Zugänge verbietet demoGuard)
  cfg.assist.voice = assistVoiceConfig(env, { production: production && !demo, assist: cfg.assist, voice: cfg.voice });   // Sprachmodus von Assist (eigene Grenzen)
  /** Konto-/Portal-API. Zahlungstreiber: none (Standard) oder mock (nur Test, nie in Produktion). Mailtreiber: outbox (nur Datenbank-Ausgang, kein Versand). */
  cfg.paymentDriver = env.TELVO_PAYMENT_DRIVER || 'none';
  if (!['none', 'mock', 'sandbox', 'checkout'].includes(cfg.paymentDriver)) throw new Error('TELVO_PAYMENT_DRIVER muss „none“, „mock“, „sandbox“ oder „checkout“ sein.');
  cfg.payment = { checkoutUrl: env.TELVO_PAYMENT_CHECKOUT_URL || '', apiKey: env.TELVO_PAYMENT_API_KEY || '', webhookSecret: env.TELVO_PAYMENT_WEBHOOK_SECRET || '', returnBase: env.TELVO_PAYMENT_RETURN_BASE || '',
    toleranceSec: int(env.TELVO_PAYMENT_WEBHOOK_TOLERANCE_SEC, 300, 30, 3600),   // Zeitfenster der Webhook-Signatur (Replay-Schutz)
    graceDays: int(env.TELVO_PAYMENT_GRACE_DAYS, 7, 0, 60),                       // Karenzfrist bei fehlgeschlagener Zahlung (Anzeige/Mahnstatus)
    selfInvoice: env.TELVO_PAYMENT_SELF_INVOICE === '1',                          // eigene fortlaufende Belege auch bei echtem Anbieter (Standard: der Anbieter stellt Rechnungen)
    autoVerify: env.TELVO_PAYMENT_AUTOVERIFY === '1',
    eventKey: env.TELVO_PAYMENT_EVENT_KEY || '' };                                // M1: Schlüssel für den HMAC der Zahlungsereignisse (nur Webhook-Verarbeitung und Betreiber-Worker)
  if (cfg.payment.eventKey && cfg.payment.eventKey.length < 32) throw new Error('TELVO_PAYMENT_EVENT_KEY braucht mindestens 32 Zeichen.');
  if (cfg.payment.autoVerify && cfg.paymentDriver !== 'checkout' && production) throw new Error('TELVO_PAYMENT_AUTOVERIFY=1 ist in Produktion nur mit dem echten Treiber „checkout“ erlaubt.');
  if (cfg.paymentDriver === 'checkout') {   // vorbereitet: nur mit Anbieter-Zugang; in Produktion zusätzlich ausdrückliche Freigabe
    if (!/^https:\/\//.test(cfg.payment.checkoutUrl) || !cfg.payment.apiKey || cfg.payment.webhookSecret.length < 32 || !/^https?:\/\//.test(cfg.payment.returnBase)) throw new Error('TELVO_PAYMENT_DRIVER=checkout verlangt TELVO_PAYMENT_CHECKOUT_URL (https), TELVO_PAYMENT_API_KEY, TELVO_PAYMENT_WEBHOOK_SECRET (mind. 32 Zeichen) und TELVO_PAYMENT_RETURN_BASE.');
    if (production && env.TELVO_PAYMENT_LIVE_APPROVED !== '1') throw new Error('Echter Zahlungsanbieter in Produktion nur mit TELVO_PAYMENT_LIVE_APPROVED=1 (ausdrückliche Freigabe).');
  }
  if (production && cfg.paymentDriver === 'mock') throw new Error('Zahlungstreiber „mock“ ist in Produktion nicht erlaubt.');
  if (!cfg.payment.eventKey) {   // Entwicklung/Test/Sandbox: abgeleitet bzw. zufällig je Prozess; Produktion mit echtem Anbieter oder Autoverify verlangt einen eigenen Schlüssel
    if (production && (cfg.paymentDriver === 'checkout' || cfg.payment.autoVerify)) throw new Error('TELVO_PAYMENT_EVENT_KEY (mind. 32 Zeichen) fehlt: Zahlungsereignisse werden kryptografisch gebunden.');
    cfg.payment.eventKey = cfg.payment.webhookSecret.length >= 32 ? createHmac('sha256', cfg.payment.webhookSecret).update('telvo-payment-event-key-v1').digest('hex') : randomBytes(32).toString('hex');   // nur außerhalb der Produktion
  }                           // Betreiber-Worker setzt den Betreibernachweis automatisch (Standard AUS)
  if (cfg.paymentDriver === 'sandbox') {   // Sandbox: nie Produktion; eigenes, nur im Prozess bekanntes Geheimnis, wenn keines gesetzt ist
    if (production && !demo) throw new Error('Zahlungstreiber „sandbox“ ist in Produktion nicht erlaubt.');
    if (cfg.payment.webhookSecret.length < 32) cfg.payment.webhookSecret = randomBytes(32).toString('hex');
  }
  cfg.mailDriver = env.TELVO_MAIL_DRIVER || 'outbox';
  if (!['outbox', 'smtp'].includes(cfg.mailDriver)) throw new Error('TELVO_MAIL_DRIVER muss „outbox“ (kein Versand) oder „smtp“ sein.');
  /** Absender konfigurierbar (z. B. info@telvo.de / kundenservice@telvo.de). Versand nur mit Dienst-Zugang UND bestätigter Absenderdomain (SPF/DKIM/DMARC). */
  cfg.mail = { host: env.TELVO_SMTP_HOST || '', port: int(env.TELVO_SMTP_PORT, 587, 1, 65535), secure: env.TELVO_SMTP_SECURE === '1', user: env.TELVO_SMTP_USER || '', pass: env.TELVO_SMTP_PASS || '',
    fromInfo: env.TELVO_MAIL_FROM_INFO || '', fromSupport: env.TELVO_MAIL_FROM_SUPPORT || '', replyTo: env.TELVO_MAIL_REPLY_TO || '', domainVerified: env.TELVO_MAIL_DOMAIN_VERIFIED === '1',
    webhookSecret: env.TELVO_MAIL_WEBHOOK_SECRET || '', ratePerRecipientHour: int(env.TELVO_MAIL_RATE_PER_RECIPIENT_HOUR, 10, 1, 1000), marketingWindow: env.TELVO_MAIL_MARKETING_WINDOW || '8-20' };
  if (cfg.mail.webhookSecret && cfg.mail.webhookSecret.length < 32) throw new Error('TELVO_MAIL_WEBHOOK_SECRET braucht mindestens 32 Zeichen.');
  if (!/^([0-9]|1[0-9]|2[0-3])-([0-9]|1[0-9]|2[0-4])$/.test(cfg.mail.marketingWindow)) throw new Error('TELVO_MAIL_MARKETING_WINDOW erwartet „von-bis“ in Stunden, z. B. 8-20.');
  if (cfg.mailDriver === 'smtp') {
    const need = ['host', 'fromInfo'].filter((k) => !cfg.mail[k]); if (need.length) throw new Error('TELVO_MAIL_DRIVER=smtp verlangt ' + need.map((k) => ({ host: 'TELVO_SMTP_HOST', fromInfo: 'TELVO_MAIL_FROM_INFO' })[k]).join(', '));
    if (!cfg.mail.domainVerified) throw new Error('TELVO_MAIL_DRIVER=smtp verlangt TELVO_MAIL_DOMAIN_VERIFIED=1 (Absenderdomain mit SPF/DKIM/DMARC bestätigt).');
    for (const a of [cfg.mail.fromInfo, cfg.mail.fromSupport, cfg.mail.replyTo]) if (a && !/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]{2,}$/.test(a)) throw new Error('Ungültige Absenderadresse in der Mail-Konfiguration.');
  }
  /** Aktueller Betreiber (Einzelunternehmen → später UG). Zentral; nichts davon ist in der Geschäftslogik fest verdrahtet. `ref` wird an Verträgen/AGB-Zustimmungen gespeichert. */
  cfg.operator = { ref: env.TELVO_OPERATOR_REF || 'unbestimmt', legalForm: env.TELVO_OPERATOR_FORM || '', name: env.TELVO_OPERATOR_NAME || '', address: env.TELVO_OPERATOR_ADDRESS || '', email: env.TELVO_OPERATOR_EMAIL || '' };
  if (cfg.operator.legalForm && !['einzelunternehmen', 'ug'].includes(cfg.operator.legalForm)) throw new Error('TELVO_OPERATOR_FORM muss „einzelunternehmen“ oder „ug“ sein.');
  cfg.portalBase = env.TELVO_PORTAL_BASE_URL || 'http://localhost:4173/portal/';
  cfg.cookieSecure = env.TELVO_COOKIE_SECURE === '1';
  cfg.tenantCtxKey = resolveTenantCtxKey(env);   // Pflicht in Produktion (wirft ohne Wert); sonst Entwicklungsschlüssel (Migration 0011)
  cfg.dataKey = dataKey(env);          // aktueller Schlüssel (Verschlüsselung)
  cfg.dataKeys = dataKeys(env);        // aktuell + vorherige (Entschlüsselung während einer Rotation)
  cfg.hashSecretPrev = (env.TELVO_HASH_SECRET_PREV || '').split(',').map((s) => s.trim()).filter((s) => s.length >= 32);   // frühere Geheimnisse: alte Abmeldelinks bleiben gültig
  cfg.accountLimitScale = int(env.TELVO_ACCOUNT_LIMIT_SCALE, 1, 1, 1000);
  if (cfg.accountLimitScale !== 1 && !['local', 'test', 'demo'].includes(cfg.env)) throw new Error('TELVO_ACCOUNT_LIMIT_SCALE ist nur in local/test/demo erlaubt.');   // nur für Tests erhöhen
  cfg.accountMinMs = int(env.TELVO_ACCOUNT_MIN_MS, 600, 0, 5000);   // N1: Mindestantwortzeit für Registrierung/Passwort-Reset/Erneut-senden
  if (cfg.accountMinMs !== 600 && cfg.env !== 'local' && cfg.env !== 'test') throw new Error('TELVO_ACCOUNT_MIN_MS ist nur in local/test änderbar.');
  cfg.db.operatorUrl = env.TELVO_OPERATOR_DATABASE_URL || '';   // Rolle telvo_operator, nur für scripts/operator.mjs bzw. lokale Dev-Endpunkte
  cfg.devOperator = env.TELVO_DEV_OPERATOR === '1';   // lokal/Test: simulierter Betreiberschritt (Vertrag bestätigen, Assistent aktivieren)
  if (cfg.devOperator && !['local', 'test'].includes(cfg.env)) throw new Error('TELVO_DEV_OPERATOR ist nur in local/test erlaubt.');
  cfg.devOutbox = env.TELVO_DEV_OUTBOX === '1';
  if (cfg.devOutbox && !['local', 'test'].includes(cfg.env)) throw new Error('TELVO_DEV_OUTBOX ist nur in local/test erlaubt.');
  // Plattform für native Clients (docs/api-clients.md): Mindest-App-Version je Plattform (leer = keine Mindestversion), Push-Treiber (nur „none“: kein Versand).
  const ver = (k) => { const v = (env[k] || '').trim(); if (v && !/^\d+(\.\d+){0,3}$/.test(v)) throw new Error(`${k} erwartet eine Versionsnummer wie 1.2.3.`); return v; };
  cfg.platform = { minClientVersion: { ios: ver('TELVO_MIN_CLIENT_VERSION_IOS'), android: ver('TELVO_MIN_CLIENT_VERSION_ANDROID') }, pushDriver: env.TELVO_PUSH_DRIVER || 'none', deprecations: [], pruneEveryMs: Math.max(0, Math.min(3600000, Number(env.TELVO_PLATFORM_PRUNE_EVERY_MS ?? 60000) || 0)) };
  if (cfg.platform.pushDriver !== 'none') throw new Error('TELVO_PUSH_DRIVER: nur „none“ ist implementiert (kein Push-Versand).');
  cfg.accounts = { enabled: cfg.db.configured };
  /** H1: Die Sitzung ist ein SameSite=Lax-Cookie. Das funktioniert (und ist CSRF-seitig sicher) nur, wenn Portal und API zur selben registrierbaren Domain
      gehören (portal.telvo.de ↔ api.telvo.de). In Produktion wird das beim Start erzwungen; TELVO_API_PUBLIC_URL ist dort Pflicht. */
  cfg.apiPublicUrl = env.TELVO_API_PUBLIC_URL || '';
  if (cfg.accounts.enabled && production && !demo) {   // Demo: Pages-Origin und Render-API sind bewusst cross-site → Bearer-Geräte-Sitzung statt Cookie (docs/online-vorschau.md)
    if (!cfg.apiPublicUrl) throw new Error('TELVO_API_PUBLIC_URL fehlt (z. B. https://api.telvo.de).');
    const bad = sameSiteProblems(cfg.apiPublicUrl, [cfg.portalBase, ...origins]);
    if (bad.length) throw new Error('Portal/API nicht same-site oder ohne HTTPS: ' + bad.join(', '));
  }
  // Telefonie (Einrichtung): none | sandbox | sipgate (vorbereitet) | test-live (nur Test)
  const telDriver = env.TELVO_TELEPHONY_DRIVER || 'none';
  if (!['none', 'sandbox', 'sipgate', 'test-live'].includes(telDriver)) throw new Error('TELVO_TELEPHONY_DRIVER muss none, sandbox oder sipgate sein.');
  if (production && !demo && telDriver === 'sandbox' && env.TELVO_ALLOW_TELEPHONY_SANDBOX_IN_PRODUCTION !== '1') throw new Error('Der Telefonie-Sandbox-Treiber ist in Produktion nicht erlaubt (Ausnahme nur bewusst mit TELVO_ALLOW_TELEPHONY_SANDBOX_IN_PRODUCTION=1).');
  if (production && telDriver === 'test-live') throw new Error('Der Telefonie-Testtreiber ist in Produktion nicht erlaubt.');
  if (production && telDriver === 'sipgate' && env.TELVO_TELEPHONY_LIVE_APPROVED !== '1') throw new Error('Echter Telefonieanbieter in Produktion nur mit TELVO_TELEPHONY_LIVE_APPROVED=1 (ausdrückliche Freigabe).');
  const SANDBOX_MODES = ['ok', 'provider_timeout', 'number_busy', 'routing_unreachable'];
  const sandboxMode = env.TELVO_TELEPHONY_SANDBOX_MODE || 'ok';
  if (!SANDBOX_MODES.includes(sandboxMode)) throw new Error('TELVO_TELEPHONY_SANDBOX_MODE muss ' + SANDBOX_MODES.join(', ') + ' sein.');
  if (production && !demo && sandboxMode !== 'ok') throw new Error('TELVO_TELEPHONY_SANDBOX_MODE ist nur außerhalb der Produktion erlaubt.');
  const telWebhookSecret = env.TELVO_TELEPHONY_WEBHOOK_SECRET || '';
  if (telWebhookSecret && telWebhookSecret.length < 32) throw new Error('TELVO_TELEPHONY_WEBHOOK_SECRET braucht mindestens 32 Zeichen.');
  cfg.telephony = { driver: telDriver, routingConfirmed: env.TELVO_TELEPHONY_ROUTING_CONFIRMED === '1', sandboxMode, webhookSecret: telWebhookSecret };
  // Hintergrund-Worker für Provisionierung (Kunden-Schritte) – in Produktion standardmäßig an, sonst nur mit TELVO_PROVISIONING_WORKER=1
  cfg.provisioningWorker = env.TELVO_PROVISIONING_WORKER === '1' || (production && env.TELVO_PROVISIONING_WORKER !== '0');
  /** Eigene Datenbankrolle für den Worker (Migration 0006). Produktion: getrennte Rolle ODER ausdrückliche, dokumentierte Ausnahme (sichtbar in der Integrationsübersicht). */
  cfg.db.provisionerUrl = env.TELVO_PROVISIONER_DATABASE_URL || '';
  cfg.allowSharedWorkerRole = env.TELVO_ALLOW_SHARED_WORKER_ROLE === '1';
  if (production && cfg.accounts.enabled && cfg.provisioningWorker && !cfg.db.provisionerUrl && !cfg.allowSharedWorkerRole)
    throw new Error('Der Provisionierungs-Worker braucht in Produktion eine eigene Datenbankrolle (TELVO_PROVISIONER_DATABASE_URL, Rolle telvo_provisioner) oder die ausdrückliche Ausnahme TELVO_ALLOW_SHARED_WORKER_ROLE=1.');
  cfg.botcheck = { mode: env.TELVO_BOTCHECK || '', secret: env.TELVO_TURNSTILE_SECRET || '', siteKey: env.TELVO_TURNSTILE_SITEKEY || '', verifyUrl: env.TELVO_TURNSTILE_VERIFY_URL || 'https://challenges.cloudflare.com/turnstile/v0/siteverify' };
  if (cfg.botcheck.mode && !['basic', 'turnstile'].includes(cfg.botcheck.mode)) throw new Error('TELVO_BOTCHECK muss „basic“ oder „turnstile“ sein.');
  if (cfg.botcheck.mode === 'turnstile' && (!cfg.botcheck.secret || !cfg.botcheck.siteKey)) throw new Error('TELVO_BOTCHECK=turnstile verlangt TELVO_TURNSTILE_SECRET und TELVO_TURNSTILE_SITEKEY.');
  if (production && cfg.accounts.enabled && !cfg.botcheck.mode) throw new Error('In Produktion ist TELVO_BOTCHECK (basic oder turnstile) Pflicht.');
  /** N8: Entwicklungs-Endpunkte (Dev-Outbox, simulierter Betreiber) nur mit TELVO_ENV=local/test, nie mit NODE_ENV=production und nur an localhost gebunden. Sonst Startabbruch. */
  const devOn = cfg.devOperator || cfg.devOutbox;
  if (devOn && production) throw new Error('Dev-Endpunkte (TELVO_DEV_OUTBOX/TELVO_DEV_OPERATOR) sind mit NODE_ENV=production nicht erlaubt.');
  cfg.host = env.TELVO_HOST || (devOn ? '127.0.0.1' : '');
  if (devOn && !['127.0.0.1', '::1', 'localhost'].includes(cfg.host)) throw new Error('Dev-Endpunkte verlangen die Bindung an localhost (TELVO_HOST=127.0.0.1).');
  if (demo) demoGuard(cfg, env);
  cfg.demoRetentionDays = demo ? int(env.TELVO_DEMO_RETENTION_DAYS, 7, 1, 60) : 0;   // Demo-Mandanten älter als N Tage entfernt scripts/render-bootstrap.mjs (cleanup)
  validateSecrets(cfg, env);   // Produktion: schwache/fehlende/wiederverwendete Geheimnisse verweigern den Start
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

/** Demo-Startschutz: kein echter Anbieter, kein Mailversand, keine Betreiber-/Dev-Funktionen, keine Echt-Schlüssel. Meldungen nennen nur Variablennamen, nie Werte. */
export function demoGuard(cfg, env) {
  const bad = [];
  for (const k of ['OPENAI_API_KEY', 'OPENAI_WEBHOOK_SECRET', 'OPENAI_BASE_URL', 'OPENAI_ASSIST_MODEL', 'SIPGATE_TOKEN', 'SIPGATE_API_BASE', 'SIPGATE_FLOW_ID', 'TELVO_PAYMENT_API_KEY', 'TELVO_PAYMENT_CHECKOUT_URL', 'TELVO_SMTP_HOST', 'TELVO_SMTP_PASS', 'TELVO_TURNSTILE_SECRET'])
    if (env[k]) bad.push(k + ' darf im Demo-Profil nicht gesetzt sein');
  if (cfg.provider !== 'mock') bad.push('TELVO_PROVIDER muss mock sein');
  if (cfg.assist.provider === 'openai') bad.push('TELVO_ASSIST_PROVIDER darf nicht openai sein (fake oder none)');
  if (cfg.assist.voice?.provider === 'openai') bad.push('Assist-Sprachtreiber darf nicht openai sein');
  if (!['none', 'sandbox'].includes(cfg.paymentDriver)) bad.push('TELVO_PAYMENT_DRIVER nur sandbox (oder none)');
  if (cfg.payment.autoVerify) bad.push('TELVO_PAYMENT_AUTOVERIFY ist im Demo-Profil nicht erlaubt');
  if (!['none', 'sandbox'].includes(cfg.telephony.driver)) bad.push('TELVO_TELEPHONY_DRIVER nur sandbox (oder none)');
  if (cfg.mailDriver !== 'outbox') bad.push('TELVO_MAIL_DRIVER nur outbox (kein Mailversand)');
  if (cfg.devOperator || cfg.devOutbox) bad.push('Dev-Endpunkte sind im Demo-Profil nicht erlaubt');
  if (cfg.db.operatorUrl) bad.push('TELVO_OPERATOR_DATABASE_URL darf im Demo-Profil nicht gesetzt sein (keine Betreiberfunktionen)');
  if (!cfg.origins.length || cfg.origins.some((o) => !/^(https:\/\/[^/*:]+|http:\/\/(localhost|127\.0\.0\.1)(:\d+)?)$/.test(o))) bad.push('TELVO_ALLOWED_ORIGINS: nur konkrete https-Origins');
  if (bad.length) throw new Error('Demo-Startschutz: ' + bad.join('; '));
}
