/* REST-API /api/v1 (Konto, Sitzung, Assistenten, Konfiguration, Tarif). Vertrag: docs/openapi.json.
   Authentifizierung: Cookie `telvo_session` (Web, HttpOnly, SameSite=Lax, CSRF-Schutz über Origin-Prüfung) oder `Authorization: Bearer` (App/Clients, kein CSRF).
   Der Mandant wird NIE aus dem Body bestimmt, sondern aus den Mitgliedschaften der Sitzung (optional Header X-Tenant-Id, der gegen die Mitgliedschaften geprüft wird). */
import { ApiError } from './modules/identity.mjs';
import { integrationReport } from './integrations.mjs';
import { randomBytes } from 'node:crypto';
import { normEmail, isEmail, sha256, BusyError } from './core/security.mjs';
import { normalizeModel } from './core/model.mjs';
import { subnetKey, subnetOf } from './core/subnet.mjs';
import { apiSecurityHeaders } from './core/headers.mjs';
import { buildScenario, rememberLast, SCENARIOS } from './modules/sandbox-payments.mjs';
import { API_VERSION, requestIdOf, deprecationHeaders, matchDeprecation, compareVersions, parseClientHeader } from './core/api-meta.mjs';
import { IDEM_KEY } from './modules/platform.mjs';
import { DEVICE } from './modules/identity.mjs';
import { createHash } from 'node:crypto';

const COOKIE = 'telvo_session';
const ROLES = {
  read: ['owner', 'admin', 'editor', 'viewer', 'billing'],
  edit: ['owner', 'admin', 'editor'],
  manage: ['owner', 'admin'],
  billing: ['owner', 'billing'],
  billingRead: ['owner', 'admin', 'billing'],   // Tarif-/Vertragsdaten sehen editor/viewer nicht
};
const ID = '([0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})';

export function createApi({ config, identity, assistants, billing, payment, botcheck, provisioning, documents, team, operator, notify, audit, limiter, logger, openapi, telephonyOps = null, mailer = null, platform = null, calls = null, assist = null }) {
  const secureCookie = config.production || config.cookieSecure;
  const cookieHeader = (token, maxAgeSec) => `${COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSec}${secureCookie ? '; Secure' : ''}`;
  const parseCookies = (h) => Object.fromEntries(String(h || '').split(';').map((s) => s.trim().split(/=(.*)/s).slice(0, 2)).filter((a) => a[0]));
  const clientIp = (req) => {
    const hops = config.trustProxyHops;
    // N4: X-Forwarded-For wird nur mit TELVO_TRUST_PROXY_HOPS ausgewertet und nur, wenn die Kette mindestens so viele Einträge hat wie vertrauenswürdige Proxys (sonst wäre der Wert vom Aufrufer frei wählbar → gemeinsamer Eimer „unknown“).
    // Der Origin-Server darf nur hinter dem Proxy erreichbar sein (Firewall/Security-Group), sonst kann jeder Client den Header setzen – siehe docs/sicherheit-pentest-und-oidc.md.
    if (hops > 0) { const xs = String(req.headers['x-forwarded-for'] || '').split(',').map((s) => s.trim()).filter(Boolean); if (xs.length) return xs.length >= hops ? xs[xs.length - hops] : 'unknown'; }
    return req.socket.remoteAddress || 'unknown';
  };
  const EXPOSE = 'ETag, X-Request-Id, X-Telvo-API-Version, Retry-After, Idempotent-Replay, Deprecation, Sunset';
  /** Gemeinsame Antwort-Header: API-Version, Request-ID, ggf. Deprecation/Sunset der Route (Policy: docs/api-clients.md). */
  const metaHeaders = (req) => {
    const dep = matchDeprecation(config.platform?.deprecations, req.method, req.telvoRoute);
    return { 'x-telvo-api-version': API_VERSION, 'x-request-id': requestIdOf(req), 'access-control-expose-headers': EXPOSE, ...(dep ? deprecationHeaders(dep) : {}) };
  };
  const send = (req, res, code, body, extra = {}) => {
    const o = req.headers.origin, allowed = o && config.origins.includes(o);
    if (code >= 400 && body && typeof body === 'object' && body.error && !body.requestId) body = { ...body, requestId: requestIdOf(req) };   // einheitliches Fehlerformat {error, message, fields?, details?, requestId}
    res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', ...apiSecurityHeaders(config.production), ...metaHeaders(req),
      vary: 'Origin', ...(allowed ? { 'access-control-allow-origin': o, 'access-control-allow-credentials': 'true' } : {}), ...extra });
    res.end(body === undefined ? '' : JSON.stringify(body));
  };
  const readJson = (req, max = 262144) => new Promise((resolve, reject) => {
    if (!/^application\/json\b/i.test(req.headers['content-type'] || '')) return reject(new ApiError(415, 'content_type', 'Nur JSON erlaubt.'));
    const chunks = []; let n = 0, dead = false;
    req.on('data', (c) => { n += c.length; if (n > max) { if (!dead) { dead = true; reject(new ApiError(413, 'zu_gross', 'Anfrage zu groß.')); } req.resume(); } else if (!dead) chunks.push(c); });
    req.on('end', () => { if (dead) return; try { const t = Buffer.concat(chunks).toString('utf8'); const v = t ? JSON.parse(t) : {}; if (!v || typeof v !== 'object' || Array.isArray(v)) throw 0; resolve(v); } catch { reject(new ApiError(400, 'json', 'Ungültiges JSON.')); } });
    req.on('error', reject);
  });
  const scale = config.accountLimitScale || 1;
  const rate = (key, limit, windowMs) => { const r = limiter.hit(String(key).slice(0, 160), limit * scale, windowMs); if (!r.ok) throw new ApiError(429, 'zu_viele_anfragen', 'Zu viele Anfragen. Bitte versuchen Sie es später erneut.', { retryAfterSec: r.retryAfterSec }); };
  const readRaw = (req, max) => new Promise((resolve, reject) => { const ch = []; let n = 0; req.on('data', (c) => { n += c.length; if (n > max) { reject(new ApiError(413, 'zu_gross', 'Anfrage zu groß.')); req.resume(); } else ch.push(c); }); req.on('end', () => resolve(Buffer.concat(ch).toString('utf8'))); req.on('error', reject); });
  /** Gemeinsamer Webhook-Pfad (echter Anbieter UND Sandbox): Signatur/Zeitfenster → Normalisierung → Referenz → billing.applyEvent (Betrag/Währung/Plan/Intervall-Prüfung dort). */
  const processPaymentWebhook = async (raw, header) => {
    if (!payment.verify(header, raw)) throw new ApiError(400, 'signatur', 'Signatur ungültig.');
    const ev = payment.parseEvent(raw); if (!ev) throw new ApiError(400, 'json', 'Ungültiges JSON.');
    const tenantId = await billing.tenantByRef(ev.reference);
    if (!tenantId) return { ok: true, ignored: true };
    const out = await billing.applyEvent(tenantId, ev, { verified: true });
    return { ok: true, applied: Boolean(out.applied), duplicate: Boolean(out.duplicate), ...(out.mismatch ? { mismatch: true } : {}) };
  };
  /** Bot-Schutz: Honeypot → stille Scheinantwort (der Bot erfährt nichts); fehlendes/ungültiges Token → 400. */
  const bot = async (b, ip) => { const v = await botcheck.check({ hp: b.website, bt: b.bt, captcha: b.captcha, ip }); if (v === 'invalid') throw new ApiError(400, 'botcheck', 'Bitte laden Sie das Formular neu und versuchen Sie es erneut.'); return v === 'honeypot'; };
  const readBuf = (req, max) => new Promise((resolve, reject) => { const ch = []; let n = 0, dead = false; req.on('data', (c) => { n += c.length; if (n > max) { if (!dead) { dead = true; reject(new ApiError(413, 'zu_gross', 'Die Datei ist zu groß.')); } req.resume(); } else if (!dead) ch.push(c); }); req.on('end', () => { if (!dead) resolve(Buffer.concat(ch)); }); req.on('error', reject); });
  const str = (v, max) => (typeof v === 'string' ? v.slice(0, max) : '');
  const FEATURE_IDS = ['email', 'telefonie', 'zahlung', 'voice', 'push', 'assist'];
  /** Mindest-Client-Version (TELVO_MIN_CLIENT_VERSION_*): Header X-Telvo-Client "<plattform>/<version>" (oder explizit übergeben) darunter → 426. */
  const checkClient = (platformName, version) => {
    const min = config.platform?.minClientVersion?.[platformName]; if (!min || !version) return;
    const c = compareVersions(version, min);
    if (c !== null && c < 0) throw new ApiError(426, 'client_veraltet', 'Diese App-Version wird nicht mehr unterstützt. Bitte aktualisieren Sie die App.', { minVersion: min, platform: platformName });
  };
  /** Bedingter GET: ETag + If-None-Match → 304 ohne Körper. */
  const sendConditional = (req, res, body, etag, extra = {}) => {
    const norm = (x) => String(x).trim().replace(/^W\//, '');
    const inm = req.headers['if-none-match'];
    if (inm && String(inm).split(',').some((x) => norm(x) === '*' || norm(x) === norm(etag))) { send(req, res, 304, undefined, { etag, ...extra }); return; }
    send(req, res, 200, body, { etag, ...extra });
  };
  const weakEtag = (body) => `W/"${createHash('sha256').update(JSON.stringify(body)).digest('hex').slice(0, 24)}"`;
  /** Idempotency-Key für Anfragen mit Nebenwirkung (24 h): Wiederholung → gespeicherte Antwort (Header Idempotent-Replay), anderer Inhalt → 422, laufend → 409.
      exec liefert { code, body, extra }. Ohne Header: normale Ausführung. */
  async function idem(req, res, s, t, scope, payload, exec) {
    const key = req.headers['idempotency-key'];
    if (key === undefined) { const o = await exec(); send(req, res, o.code, o.body, o.extra); return; }
    if (typeof key !== 'string' || !IDEM_KEY.test(key)) throw new ApiError(400, 'idempotency_key', 'Idempotency-Key ist ungültig (8–64 Zeichen: A–Z, a–z, 0–9, _ und -).');
    const st = await platform.idemBegin(t.tenantId, s.user.id, key, scope, payload);
    if (st.state === 'replay') { send(req, res, st.response.code ?? st.status, st.response.body, { ...(st.response.headers || {}), 'idempotent-replay': 'true' }); return; }
    let o;
    try { o = await exec(); } catch (e) { await platform.idemRelease(t.tenantId, s.user.id, key).catch(() => {}); throw e; }   // Fehler werden nicht gespeichert: der Client darf nach Korrektur erneut senden
    await platform.idemComplete(t.tenantId, s.user.id, key, o.code, { code: o.code, body: o.body, headers: o.extra?.etag ? { etag: o.extra.etag } : {} }).catch((e) => logger.error('idempotency.speichern', { message: e.message }));
    send(req, res, o.code, o.body, o.extra);
  }
  const parseIfMatch = (v) => { if (v === undefined) return undefined; const n = Number(String(v).trim().replace(/^W\//, '').replace(/"/g, '')); if (!Number.isInteger(n)) throw new ApiError(400, 'if_match', 'If-Match muss die Revisionsnummer enthalten.'); return n; };

  async function authenticate(req) {
    const h = req.headers.authorization || '';
    const bearer = /^Bearer\s+(\S+)$/i.exec(h)?.[1];
    const token = bearer || parseCookies(req.headers.cookie)[COOKIE];
    if (!token) throw new ApiError(401, 'nicht_angemeldet', 'Bitte melden Sie sich an.');
    const s = await identity.sessionFromToken(token);
    if (!s) throw new ApiError(401, 'nicht_angemeldet', 'Die Sitzung ist abgelaufen. Bitte melden Sie sich erneut an.');
    s.viaCookie = !bearer;
    return s;
  }
  /** CSRF: Bei Cookie-Sitzungen müssen zustandsändernde Anfragen eine erlaubte Origin tragen. */
  function csrf(req, s) {
    if (!s.viaCookie || ['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return;
    const o = req.headers.origin;
    if (!o || !config.origins.includes(o)) throw new ApiError(403, 'origin', 'Anfrage von dieser Herkunft nicht erlaubt.');
  }
  function tenantOf(req, s, roles) {
    const wanted = req.headers['x-tenant-id'];
    const m = wanted ? s.memberships.find((x) => x.tenantId === wanted) : s.memberships[0];
    if (!m) throw new ApiError(wanted ? 403 : 409, wanted ? 'kein_zugriff' : 'kein_mandant', wanted ? 'Kein Zugriff auf diesen Mandanten.' : 'Kein Mandant vorhanden.');
    if (!roles.includes(m.role)) throw new ApiError(403, 'rolle', 'Dafür fehlt Ihnen die Berechtigung.');
    return m;
  }
  /** Werkzeuge für server/assist/routes.mjs (Telvo Assist): gleiche Sitzungs-/Mandanten-/Rollenlogik wie alle Portal-Routen. */
  const assistKit = { send, readJson, rate, tenantOf, ROLES, optionalAuth: async (req) => { try { return await authenticate(req); } catch { return null; } } };
  const setSession = (res, login) => cookieHeader(login.session.token, 14 * 86400);

  /** Gibt true zurück, wenn die Anfrage behandelt wurde. */
  return async function handle(req, res, url) {
    const p = url.pathname, method = req.method;
    if (!p.startsWith('/api/v1/')) return false;
    const r = p.slice('/api/v1'.length);
    req.telvoRoute = r; requestIdOf(req);
    try {
      if (r !== '/meta' && r !== '/openapi.json') { const c = parseClientHeader(req.headers['x-telvo-client']); if (c) checkClient(c.platform, c.version); }
      // ── öffentlich ──
      if (r === '/openapi.json' && method === 'GET') { send(req, res, 200, openapi); return true; }
      if (r === '/meta' && method === 'GET') {   // ohne Anmeldung: Version, Mindest-App-Version, Funktionsstand, Server-Zeit (Uhr-Abgleich)
        send(req, res, 200, { demo: Boolean(config.demo), apiVersion: API_VERSION, serverTime: new Date().toISOString(),
          minClientVersion: { ios: config.platform?.minClientVersion?.ios || null, android: config.platform?.minClientVersion?.android || null },
          auth: { accessTokenMinutes: DEVICE.accessMin, refreshTokenDays: DEVICE.refreshDays, tokenPrefixes: { access: DEVICE.atPrefix, refresh: DEVICE.rtPrefix } },
          capabilities: ['device_sessions', 'etag', 'sync_changes', 'idempotency_key', 'push_registration'],
          features: integrationReport(config).filter((i) => FEATURE_IDS.includes(i.id)).map((i) => ({ id: i.id, level: i.level })),
          deprecations: (config.platform?.deprecations || []).map((d) => ({ method: d.method, path: d.path, deprecatedAt: d.deprecatedAt, sunset: d.sunset || null })) }, { 'cache-control': 'no-store' }); return true;
      }
      if (r === '/plans' && method === 'GET') { send(req, res, 200, { plans: await billing.plans(), payment: billing.capabilities() }); return true; }
      const ip = clientIp(req);
      // Nur lokale Entwicklung (TELVO_DEV_OUTBOX=1, env local/test): Mail-Ausgang einsehen, da kein Mailversand angebunden ist. In Produktion nicht verfügbar.
      if (r === '/dev/outbox' && method === 'GET' && config.devOutbox) { const to = url.searchParams.get('to'); send(req, res, 200, { mails: await notify.outbox({ to: to || undefined, limit: 20, reveal: true }) }); return true; }
      if (r === '/botcheck' && method === 'GET') { rate('bc:' + ip, 60, 60e3); send(req, res, 200, botcheck.issue()); return true; }
      if (r === '/onboarding/handover' && method === 'POST') {   // Website-Assistent → Portal: Angaben kurz zwischenspeichern (anonym, einmalig einlösbar, 2 h)
        const known = subnetOf(ip) !== 'unbekannt';
        if (known) rate('ho:' + ip, 10, 3600e3); else rate('ho:unbekannt', 200, 3600e3);   // gemeinsamer Eimer für nicht zuordenbare Adressen: großzügiger, damit eine Fehlkonfiguration nicht alle Nutzer sperrt
        const b = await readJson(req, 200000);
        if (typeof b.bt === 'string' && b.bt) rate('hobt:' + sha256(b.bt).slice(0, 24), 6, 3600e3);   // zusätzlich je Bot-Schutz-Token (unabhängig von der Adresse)
        if (await bot(b, ip)) { send(req, res, 202, { token: randomBytes(24).toString('base64url'), expiresInSec: 7200 }); return true; }
        if (!b.model || typeof b.model !== 'object' || Array.isArray(b.model)) throw new ApiError(422, 'validierung', 'Angaben fehlen.');
        const model = normalizeModel(b.model);
        const token = randomBytes(24).toString('base64url');
        const res1 = await identity.createHandover(sha256(token), model, subnetKey(config.hashSecret, ip), known ? 20 : 200);   // Kontingent je Teilnetz in der Datenbank (N2); „unbekannt“ getrennt und großzügiger (N4)
        if (res1 === 'subnet_limit') throw new ApiError(429, 'zu_viele_anfragen', 'Aus Ihrem Netzwerk sind zu viele Übergaben offen. Bitte registrieren Sie sich mit den vorhandenen oder versuchen Sie es später erneut.', { retryAfterSec: 600 });
        if (res1 !== 'ok') throw new ApiError(503, 'ausgelastet', 'Die Übergabe ist gerade nicht möglich. Bitte versuchen Sie es später erneut.');
        send(req, res, 201, { token, expiresInSec: 7200 }); return true;
      }
      if (r === '/auth/register' && method === 'POST') {
        rate('reg:' + ip, 5, 3600e3); const b = await readJson(req);
        if (await bot(b, ip)) { send(req, res, 202, { ok: true, message: 'Wir haben Ihnen eine E-Mail zur Bestätigung gesendet, sofern die Adresse noch nicht registriert ist.' }); return true; }
        rate('regmail:' + normEmail(b.email), 3, 3600e3);
        const reg = await identity.register({ email: str(b.email, 254), password: str(b.password, 300), name: str(b.name, 200), company: str(b.company, 200), acceptTerms: b.acceptTerms, marketingConsent: b.marketingConsent === true, handover: typeof b.handover === 'string' ? b.handover.slice(0, 200) : null, draft: b.draft && typeof b.draft === 'object' ? b.draft : null, ip, ua: req.headers['user-agent'] });
        if (config.demo) { send(req, res, 202, { ok: true, demo: true, message: 'Demo: Es wird keine E-Mail versendet. Falls die Adresse neu ist, ist das Konto sofort aktiv – Sie können sich jetzt anmelden.' }); return true; }
        send(req, res, 202, { ok: true, message: 'Wir haben Ihnen eine E-Mail zur Bestätigung gesendet, sofern die Adresse noch nicht registriert ist.' }); return true;
      }
      if (r === '/auth/login' && method === 'POST') {
        rate('login:' + ip, 20, 15 * 60e3); const b = await readJson(req); rate('loginmail:' + normEmail(b.email) + '|' + ip, 10, 15 * 60e3);
        const out = await identity.login({ email: str(b.email, 254), password: str(b.password, 300), totp: str(b.totp, 8), recovery: str(b.recoveryCode, 40), ip, ua: req.headers['user-agent'] });
        const body = { user: out.user, memberships: out.memberships, mfaRestricted: out.mfaRestricted, expiresAt: out.session.expiresAt };
        const extra = { 'set-cookie': setSession(res, out) };
        if (b.client === 'app') { body.token = out.session.token; extra.deprecation = 'true'; extra.warning = '299 - "client=app ist veraltet: native Apps nutzen POST /auth/device/login (kurzlebiges Zugriffs-Token + Refresh-Rotation)"'; }   // Abwärtskompatibilität; das Portal nutzt es nicht
        send(req, res, 200, body, extra); return true;
      }
      if (r === '/auth/device/login' && method === 'POST') {   // native Clients: kurzlebiges Zugriffs-Token + rotierendes Refresh-Token (kein Cookie, kein CSRF)
        rate('login:' + ip, 20, 15 * 60e3); const b = await readJson(req); rate('loginmail:' + normEmail(b.email) + '|' + ip, 10, 15 * 60e3);
        const d = b.device && typeof b.device === 'object' && !Array.isArray(b.device) ? b.device : {};
        const dp = DEVICE.platforms.includes(d.platform) ? d.platform : 'other'; checkClient(dp, typeof d.appVersion === 'string' ? d.appVersion : '');
        const out = await identity.login({ email: str(b.email, 254), password: str(b.password, 300), totp: str(b.totp, 8), recovery: str(b.recoveryCode, 40), ip, ua: req.headers['user-agent'],
          device: { name: str(d.name, 120), platform: dp, appVersion: str(d.appVersion, 40), deviceId: str(d.deviceId, 200) } });
        send(req, res, 200, { user: out.user, memberships: out.memberships, mfaRestricted: out.mfaRestricted, tokenType: 'Bearer', accessToken: out.session.token, expiresAt: out.session.expiresAt,
          refreshToken: out.session.refreshToken, refreshExpiresAt: out.session.refreshExpiresAt, deviceId: out.session.id }, { 'cache-control': 'no-store' }); return true;
      }
      if (r === '/auth/token/refresh' && method === 'POST') {   // Rotation; Wiederverwendung eines alten Refresh-Tokens widerruft die Geräte-Sitzung
        rate('rtip:' + ip, 120, 15 * 60e3); const b = await readJson(req); const rt = str(b.refreshToken, 200); rate('rt:' + sha256(rt).slice(0, 24), 30, 15 * 60e3);
        const out = await identity.refresh(rt, { ip });
        send(req, res, 200, { tokenType: 'Bearer', accessToken: out.token, expiresAt: out.expiresAt, refreshToken: out.refreshToken, refreshExpiresAt: out.refreshExpiresAt, deviceId: out.sessionId }, { 'cache-control': 'no-store' }); return true;
      }
      if (r === '/auth/verify-email' && method === 'POST') { rate('vf:' + ip, 20, 3600e3); const b = await readJson(req); await identity.verifyEmail(str(b.token, 200)); send(req, res, 200, { ok: true }); return true; }
      if (r === '/auth/resend-verification' && method === 'POST') { rate('rs:' + ip, 5, 3600e3); const b = await readJson(req); if (await bot(b, ip)) { send(req, res, 202, { ok: true }); return true; } rate('rsmail:' + normEmail(b.email), 3, 3600e3); await identity.resendVerification(str(b.email, 254)); send(req, res, 202, { ok: true }); return true; }
      if (r === '/auth/forgot-password' && method === 'POST') { rate('fp:' + ip, 5, 3600e3); const b = await readJson(req); if (await bot(b, ip)) { send(req, res, 202, { ok: true, message: 'Wenn die Adresse bekannt ist, haben wir eine E-Mail gesendet.' }); return true; } rate('fpmail:' + normEmail(b.email), 3, 3600e3); await identity.forgotPassword(str(b.email, 254)); send(req, res, 202, { ok: true, message: 'Wenn die Adresse bekannt ist, haben wir eine E-Mail gesendet.' }); return true; }
      if (r === '/auth/reset-password' && method === 'POST') { rate('rp:' + ip, 10, 3600e3); const b = await readJson(req); await identity.resetPassword(str(b.token, 200), str(b.password, 300)); send(req, res, 200, { ok: true }); return true; }
      if (r === '/newsletter/subscribe' && method === 'POST') {
        rate('nl:' + ip, 5, 3600e3); const b = await readJson(req); if (typeof b.email === 'string' && !isEmail(b.email.trim())) throw new ApiError(422, 'validierung', 'Bitte geben Sie eine gültige E-Mail-Adresse an.', { fields: { email: 'ungültig' } }); if (await bot(b, ip)) { send(req, res, 202, { ok: true, message: 'Bitte bestätigen Sie Ihre Anmeldung über den Link in der E-Mail.' }); return true; }
        if (b.consent !== true) throw new ApiError(422, 'validierung', 'Bitte stimmen Sie dem Erhalt von Produktinformationen ausdrücklich zu.', { fields: { consent: 'erforderlich' } });
        const email = normEmail(b.email); if (!/^[^@\s]+@[^@\s]+\.[^@\s]{2,}$/.test(email)) throw new ApiError(422, 'validierung', 'Bitte geben Sie eine gültige E-Mail-Adresse an.');
        rate('nlmail:' + email, 3, 3600e3); await notify.requestMarketingConsent(email, { source: 'newsletter', textVersion: '2026-1' });
        send(req, res, 202, { ok: true, message: 'Bitte bestätigen Sie Ihre Anmeldung über den Link in der E-Mail.' }); return true;
      }
      if (r === '/newsletter/confirm' && method === 'POST') { rate('nlc:' + ip, 20, 3600e3); const b = await readJson(req); if (!(await notify.confirmMarketing(str(b.token, 200)))) throw new ApiError(400, 'token_ungueltig', 'Der Link ist ungültig oder abgelaufen.'); send(req, res, 200, { ok: true }); return true; }
      if (r === '/newsletter/unsubscribe' && method === 'POST') { rate('nlu:' + ip, 20, 3600e3); const b = await readJson(req); if (!(await notify.unsubscribe(str(b.token, 500)))) throw new ApiError(400, 'token_ungueltig', 'Der Abmeldelink ist ungültig.'); send(req, res, 200, { ok: true }); return true; }

      // Zahlungsanbieter-Webhook (signiert; nur mit Treiber „checkout“ oder – simuliert – „sandbox“). Rohtext wird vor dem Parsen geprüft; unbekannte Referenzen → 200 ohne Wirkung.
      if (r === '/webhooks/payments' && method === 'POST') {
        if (!['checkout', 'sandbox'].includes(config.paymentDriver)) throw new ApiError(404, 'nicht_gefunden', 'Nicht gefunden.');
        rate('wh:' + ip, 300, 60e3);
        send(req, res, 200, await processPaymentWebhook(await readRaw(req, 65536), req.headers['x-telvo-signature'])); return true;
      }
      // Telefonie-Anbieter-Webhook (generisch, signiert mit TELVO_TELEPHONY_WEBHOOK_SECRET; Replay-Schutz über Zeitfenster und Ereignis-ID; Wiederholung/Dead-Letter intern).
      // Ohne Treiber/Geheimnis: 404. Nur gegen die Sandbox getestet – gegen einen echten Anbieter NICHT verifiziert.
      if (r === '/webhooks/telephony' && method === 'POST') {
        if (!telephonyOps || config.telephony.driver === 'none' || !config.telephony.webhookSecret) throw new ApiError(404, 'nicht_gefunden', 'Nicht gefunden.');
        rate('whtel:' + ip, 300, 60e3);
        const out = await telephonyOps.ingest({ rawBody: await readRaw(req, 16384), headers: req.headers });
        send(req, res, out.status, out.body); return true;
      }
      // E-Mail-Rückläufer-Webhook (Bounce/Beschwerde, generisch, signiert mit TELVO_MAIL_WEBHOOK_SECRET). Ohne Geheimnis: 404.
      if (r === '/webhooks/mail' && method === 'POST') {
        if (!mailer || !config.mail.webhookSecret) throw new ApiError(404, 'nicht_gefunden', 'Nicht gefunden.');
        rate('whmail:' + ip, 300, 60e3);
        const out = await mailer.handleWebhook({ rawBody: await readRaw(req, 16384), headers: req.headers });
        send(req, res, out.status, out.body); return true;
      }
      // Telvo Assist (docs/telvo-assist.md): öffentliche Routen. Vertrag: '/assist/status' '/assist/public/messages' '/assist/conversations/{id}' (öffentlich mit X-Assist-Session)
      if (assist && r.startsWith('/assist/') && await assist.routes.pub(r, method, req, res, assistKit, ip, url)) return true;
      // ── angemeldet ──
      const s = await authenticate(req);
      csrf(req, s);
      rate('u:' + s.user.id, 600, 60e3);
      const restrictedOk = r === '/me' || r.startsWith('/me/mfa') || r === '/auth/logout' || r === '/auth/device/logout';
      if (s.mfaRestricted && !restrictedOk) throw new ApiError(403, 'mfa_einrichtung_erforderlich', 'Für Ihre Rolle ist die Zwei-Faktor-Anmeldung verpflichtend. Bitte richten Sie sie zuerst ein.');
      // Telvo Assist (Portal): '/assist/messages' '/assist/conversations' '/assist/conversations/{id}' '/assist/proposals/{id}/apply' '/assist/proposals/{id}/dismiss' '/assist/usage'
      if (assist && r.startsWith('/assist/') && await assist.routes.portal(r, method, req, res, assistKit, s)) return true;

      if (r === '/auth/logout' && method === 'POST') { await identity.logout(s.session.id); send(req, res, 200, { ok: true }, { 'set-cookie': cookieHeader('', 0) }); return true; }
      let m;
      if (r === '/auth/device/logout' && method === 'POST') { await identity.logout(s.session.id); send(req, res, 200, { ok: true }, { 'set-cookie': cookieHeader('', 0) }); return true; }   // beendet die aktuelle (Geräte-)Sitzung, entfernt die Push-Registrierung
      if (r === '/auth/devices' && method === 'GET') { send(req, res, 200, { devices: await identity.listDevices(s.user.id, s.session.id) }); return true; }
      if (r === '/auth/devices/revoke-others' && method === 'POST') { send(req, res, 200, { ok: true, revoked: await identity.revokeOthers(s.user.id, s.session.id) }); return true; }
      m = r.match(new RegExp(`^/auth/devices/${ID}$`));
      if (m && method === 'DELETE') { if (!(await identity.revokeSession(s.user.id, m[1]))) throw new ApiError(404, 'nicht_gefunden', 'Gerät nicht gefunden.'); send(req, res, 200, { ok: true }); return true; }
      if (r === '/devices/push-token' && method === 'PUT') {   // nur Registrierung (Versand-Treiber „none“); nur für Geräte-Sitzungen
        if (s.session.kind !== 'device') throw new ApiError(409, 'kein_geraet', 'Push-Registrierung ist nur für Geräte-Sitzungen möglich.');
        rate('push:' + s.session.id, 30, 3600e3); const b = await readJson(req);
        send(req, res, 200, await platform.pushPut(s.user.id, s.session.id, { platform: str(b.platform, 10), token: str(b.token, 4200), appVersion: str(b.appVersion, 40) })); return true;
      }
      if (r === '/devices/push-token' && method === 'DELETE') { await platform.pushDelete(s.session.id); send(req, res, 200, { ok: true }); return true; }
      if (r === '/sync/changes' && method === 'GET') {   // Änderungsfeed des Mandanten (Typ, ID, Revision, Zeit – keine Inhalte), rollengefiltert
        const t = tenantOf(req, s, ROLES.read); rate('sync:' + s.session.id, 120, 60e3);
        const q = url.searchParams; send(req, res, 200, await platform.changes(t.tenantId, t.role, { since: q.get('since'), limit: q.get('limit') }), { 'cache-control': 'no-store' }); return true;
      }
      if (r === '/notifications/events' && method === 'GET') { const t = tenantOf(req, s, ROLES.read); const q = url.searchParams; send(req, res, 200, await platform.eventList(t.tenantId, t.role, { limit: q.get('limit'), before: q.get('before') })); return true; }
      if (r === '/me' && method === 'GET') { send(req, res, 200, { user: s.user, memberships: s.memberships, mfaRestricted: s.mfaRestricted, session: { kind: s.session.kind, expiresAt: s.session.expiresAt } }); return true; }
      if (r === '/me' && method === 'PATCH') { const b = await readJson(req); await identity.updateProfile(s.user.id, { name: str(b.name, 200) }); send(req, res, 200, { ok: true }); return true; }
      if (r === '/me/password' && method === 'POST') { rate('pw:' + s.user.id, 10, 3600e3); const b = await readJson(req); await identity.changePassword(s.user.id, s.session.id, str(b.currentPassword, 300), str(b.newPassword, 300)); send(req, res, 200, { ok: true }); return true; }
      if (r === '/me/mfa/setup' && method === 'POST') { send(req, res, 200, await identity.mfaSetup(s.user.id)); return true; }
      if (r === '/me/mfa/enable' && method === 'POST') { rate('mfa:' + s.user.id, 10, 900e3); const b = await readJson(req); send(req, res, 200, await identity.mfaEnable(s.user.id, s.session.id, str(b.code, 8))); return true; }
      if (r === '/me/mfa/disable' && method === 'POST') { rate('mfa:' + s.user.id, 10, 900e3); const b = await readJson(req); send(req, res, 200, await identity.mfaDisable(s.user.id, str(b.password, 300), str(b.code, 8), s.session?.id ?? null)); return true; }
      if (r === '/me/sessions' && method === 'GET') { send(req, res, 200, { sessions: await identity.listSessions(s.user.id, s.session.id) }); return true; }
      m = r.match(new RegExp(`^/me/sessions/${ID}$`));
      if (m && method === 'DELETE') { if (!(await identity.revokeSession(s.user.id, m[1]))) throw new ApiError(404, 'nicht_gefunden', 'Sitzung nicht gefunden.'); send(req, res, 200, { ok: true }); return true; }

      // Mandantenbezogen
      if (r === '/assistants' && method === 'GET') { const t = tenantOf(req, s, ROLES.read); const body = { assistants: await assistants.list(t.tenantId) }; sendConditional(req, res, body, weakEtag(body)); return true; }
      if (r === '/assistants' && method === 'POST') { const t = tenantOf(req, s, ROLES.manage); const b = await readJson(req); await idem(req, res, s, t, 'POST /assistants', JSON.stringify(b), async () => ({ code: 201, body: await assistants.create(t.tenantId, s.user.id, { name: str(b.name, 120) }) })); return true; }
      if (r === '/config/validate' && method === 'POST') { tenantOf(req, s, ROLES.read); const b = await readJson(req); send(req, res, 200, assistants.validate(b.model)); return true; }
      m = r.match(new RegExp(`^/assistants/${ID}(/[a-z-]+)?(?:/(\\d+))?$`));
      if (m) {
        const id = m[1], sub = m[2] || '', num = m[3];
        if (num && !(Number(num) >= 1 && Number(num) <= 2147483647)) throw new ApiError(422, 'validierung', 'Ungültige Version.');
        const t = (roles) => tenantOf(req, s, roles).tenantId;
        if (!sub && method === 'GET') { const body = await assistants.get(t(ROLES.read), id); sendConditional(req, res, body, weakEtag(body)); return true; }
        if (sub === '/draft' && method === 'GET') {   // Entwurf einzeln: ETag = Revision (gleicher Wert wie If-Match beim Speichern)
          const a = await assistants.get(t(ROLES.read), id); if (!a.draft) throw new ApiError(404, 'kein_entwurf', 'Es gibt keinen Entwurf.');
          sendConditional(req, res, { assistantId: id, draft: a.draft }, `"${a.draft.rev}"`); return true;
        }
        if (!sub && method === 'PATCH') { const b = await readJson(req); send(req, res, 200, await assistants.rename(t(ROLES.edit), id, str(b.name, 120))); return true; }
        if (sub === '/draft' && method === 'PUT') {
          const b = await readJson(req); const rev = parseIfMatch(req.headers['if-match']); const tid = t(ROLES.edit);
          await idem(req, res, s, { tenantId: tid }, `PUT /assistants/${id}/draft`, JSON.stringify([b, rev ?? null]), async () => { const out = await assistants.saveDraft(tid, id, s.user.id, b.model, rev); return { code: 200, body: out, extra: { etag: `"${out.draft.rev}"` } }; }); return true;
        }
        if (sub === '/preview' && method === 'GET') { send(req, res, 200, await assistants.preview(t(ROLES.read), id)); return true; }
        if (sub === '/publish' && method === 'POST') { const b = await readJson(req); const tid = t(ROLES.manage); await idem(req, res, s, { tenantId: tid }, `POST /assistants/${id}/publish`, JSON.stringify(b), async () => ({ code: 200, body: await assistants.publish(tid, id, s.user.id, { note: str(b.note, 300) }) })); return true; }
        if (sub === '/versions' && !num && method === 'GET') { send(req, res, 200, { versions: await assistants.versions(t(ROLES.read), id) }); return true; }
        if (sub === '/versions' && num && method === 'GET') { send(req, res, 200, { version: Number(num), model: await assistants.versionModel(t(ROLES.read), id, num) }); return true; }
        if (sub === '/rollback' && method === 'POST') { const b = await readJson(req); const v = Number(b.version); if (!Number.isInteger(v) || v < 1 || v > 2147483647) throw new ApiError(422, 'validierung', 'Version fehlt.'); send(req, res, 200, await assistants.rollback(t(ROLES.manage), id, s.user.id, v)); return true; }
        if ((sub === '/pause' || sub === '/resume') && method === 'POST') { send(req, res, 200, await assistants.setPaused(t(ROLES.manage), id, s.user.id, sub === '/pause')); return true; }
        if (sub === '/readiness' && method === 'GET') { send(req, res, 200, await assistants.readiness(t(ROLES.read), id, { emailVerified: s.user.emailVerified })); return true; }
        if (sub === '/activation' && method === 'POST') {   // Altpfad: entspricht „Einrichtung starten“
          const out = await provisioning.submit(t(ROLES.manage), id, s.user.id, { emailVerified: s.user.emailVerified });
          if (out.existing) throw new ApiError(409, 'bereits', 'Die Einrichtung wurde bereits gestartet.');
          await notify.send({ template: 'activation_requested', to: s.user.email, userId: s.user.id, tenantId: t(ROLES.read), data: { assistant: out.assistantName } });
          send(req, res, 202, { status: 'aktivierung_angefragt', job: out.job }); return true;
        }
      }
      // Routen (Vertrag docs/openapi.json): '/onboarding' '/submit' '/test' '/approve' '/retry' '/cancel' '/documents' '/usage'
      // Einrichtung (Onboarding): Status, Einreichen, Testgespräch, Freigabe, Wiederholen, Abbrechen; Dokumente
      m = r.match(new RegExp(`^/assistants/${ID}/onboarding(?:/(submit|test|approve|retry|cancel))?$`));
      if (m) {
        const id = m[1], act = m[2] || '';
        if (!act && method === 'GET') { const t = tenantOf(req, s, ROLES.read); send(req, res, 200, await provisioning.status(t.tenantId, id, { emailVerified: s.user.emailVerified })); return true; }
        if (act && method === 'POST') {
          if (act === 'submit') {
            const t = tenantOf(req, s, ROLES.manage); rate('submit:' + t.tenantId, 20, 3600e3);
            await idem(req, res, s, t, `POST /assistants/${id}/onboarding/submit`, '{}', async () => {
              const out = await provisioning.submit(t.tenantId, id, s.user.id, { emailVerified: s.user.emailVerified });
              if (!out.existing) await notify.send({ template: 'activation_requested', to: s.user.email, userId: s.user.id, tenantId: t.tenantId, data: { assistant: out.assistantName } });
              return { code: out.existing ? 200 : 202, body: { job: out.job, existing: out.existing } };
            }); return true;
          }
          if (act === 'test') { const t = tenantOf(req, s, ROLES.edit); rate('otest:' + t.tenantId, 30, 3600e3); send(req, res, 200, await provisioning.simulatedTest(t.tenantId, id)); return true; }
          if (act === 'approve') {   // ausdrückliche Freigabe: Passwort-Bestätigung und Zustimmung zum Wortlaut
            const t = tenantOf(req, s, ROLES.manage); rate('approve:' + s.user.id, 10, 3600e3); const b = await readJson(req);
            if (b.confirm !== true) throw new ApiError(422, 'validierung', 'Bitte bestätigen Sie die Freigabe ausdrücklich.', { fields: { confirm: 'erforderlich' } });
            await identity.confirmPassword(s.user.id, str(b.password, 300));
            send(req, res, 200, await provisioning.approve(t.tenantId, id, s.user.id)); return true;
          }
          if (act === 'retry') { const t = tenantOf(req, s, ROLES.manage); rate('retry:' + t.tenantId, 20, 3600e3); send(req, res, 200, await provisioning.retry(t.tenantId, id, s.user.id)); return true; }
          if (act === 'cancel') { const t = tenantOf(req, s, ROLES.manage); send(req, res, 200, await provisioning.cancel(t.tenantId, id, s.user.id)); return true; }
        }
      }
      m = r.match(new RegExp(`^/assistants/${ID}/documents(?:/${ID})?$`));
      if (m) {
        const id = m[1], docId = m[2];
        if (!docId && method === 'GET') { const t = tenantOf(req, s, ROLES.read); send(req, res, 200, { documents: await documents.list(t.tenantId, id), limits: documents.limits }); return true; }
        if (!docId && method === 'POST') {
          const t = tenantOf(req, s, ROLES.edit); rate('doc:' + t.tenantId, 60, 3600e3);
          const name = new URL(req.url, 'http://x').searchParams.get('name') || '';
          const buffer = await readBuf(req, documents.limits.maxFileBytes);
          await idem(req, res, s, t, `POST /assistants/${id}/documents`, name + '\n' + createHash('sha256').update(buffer).digest('hex'), async () => ({ code: 201, body: await documents.add(t.tenantId, id, s.user.id, { filename: name, buffer }) })); return true;
        }
        if (docId && method === 'DELETE') { const t = tenantOf(req, s, ROLES.edit); send(req, res, 200, await documents.remove(t.tenantId, id, s.user.id, docId)); return true; }
      }
      if (r === '/billing/subscription' && method === 'GET') { const t = tenantOf(req, s, ROLES.billingRead); send(req, res, 200, { subscription: await billing.current(t.tenantId), payment: billing.capabilities() }); return true; }
      if (r === '/billing/subscription' && method === 'POST') { const t = tenantOf(req, s, ROLES.billing); const b = await readJson(req); send(req, res, 200, await billing.select(t.tenantId, s.user.id, str(b.planId, 40), s.user.email, b.interval === undefined ? 'monthly' : str(b.interval, 10))); return true; }
      if (r === '/billing/usage' && method === 'GET') { const t = tenantOf(req, s, ROLES.billingRead); send(req, res, 200, await billing.usage(t.tenantId)); return true; }
      if (r === '/billing/invoices' && method === 'GET') { const t = tenantOf(req, s, ROLES.billingRead); send(req, res, 200, { invoices: await billing.invoices(t.tenantId) }); return true; }
      if (r === '/billing/subscription/cancel' && method === 'POST') { const t = tenantOf(req, s, ROLES.billing); send(req, res, 200, await billing.cancel(t.tenantId, s.user.id, s.user.email)); return true; }
      // Team (Mitglieder, Einladungen)
      const actorOf = (m) => ({ userId: s.user.id, role: m.role, name: s.user.name, emailVerified: s.user.emailVerified });
      if (r === '/me/invitations/accept' && method === 'POST') { rate('inv:' + s.user.id, 10, 3600e3); const b = await readJson(req); send(req, res, 200, await team.accept(s.user.id, str(b.token, 200))); return true; }
      if (r === '/team/members' && method === 'GET') { const t = tenantOf(req, s, ROLES.manage); send(req, res, 200, { members: await team.members(t.tenantId), invitations: await team.invitations(t.tenantId), you: { userId: s.user.id, role: t.role } }); return true; }
      if (r === '/team/invitations' && method === 'POST') { const t = tenantOf(req, s, ROLES.manage); rate('invite:' + t.tenantId, 20, 3600e3); const b = await readJson(req); rate('invitemail:' + normEmail(b.email), 3, 24 * 3600e3); send(req, res, 201, await team.invite(t.tenantId, actorOf(t), { email: str(b.email, 254), role: str(b.role, 20) })); return true; }
      m = r.match(new RegExp(`^/team/invitations/${ID}$`));
      if (m && method === 'DELETE') { const t = tenantOf(req, s, ROLES.manage); await team.revokeInvitation(t.tenantId, actorOf(t), m[1]); send(req, res, 200, { ok: true }); return true; }
      m = r.match(new RegExp(`^/team/members/${ID}$`));
      if (m && method === 'PATCH') { const t = tenantOf(req, s, ROLES.manage); const b = await readJson(req); send(req, res, 200, await team.setRole(t.tenantId, actorOf(t), m[1], str(b.role, 20))); return true; }
      if (m && method === 'DELETE') { const t = tenantOf(req, s, m[1] === s.user.id ? ROLES.read : ROLES.manage); send(req, res, 200, await team.remove(t.tenantId, actorOf(t), m[1])); return true; }
      // Löschkonzept: nur der Inhaber; Antrag mit Passwortbestätigung, Löschung erst nach 14 Tagen Karenz durch den Betreiber
      if (r === '/account/deletion' && method === 'GET') { const t = tenantOf(req, s, ["owner"]); send(req, res, 200, await team.deletionStatus(t.tenantId)); return true; }
      if (r === '/account/deletion' && method === 'POST') { const t = tenantOf(req, s, ["owner"]); rate('del:' + s.user.id, 5, 3600e3); const b = await readJson(req); await identity.confirmPassword(s.user.id, str(b.password, 300)); send(req, res, 202, await team.requestDeletion(t.tenantId, actorOf(t))); return true; }
      if (r === '/account/deletion' && method === 'DELETE') { const t = tenantOf(req, s, ["owner"]); send(req, res, 200, await team.cancelDeletion(t.tenantId, actorOf(t))); return true; }
      // Zahlungs-SANDBOX (nur Treiber „sandbox“, nie Produktion): steuerbare Szenarien über den echten Webhook-Pfad. Es wird nichts bezahlt.
      if (r === '/dev/payments/scenario' && method === 'POST') {
        if (config.paymentDriver !== 'sandbox') throw new ApiError(404, 'nicht_gefunden', 'Nicht gefunden.');
        const t = tenantOf(req, s, ROLES.billing); rate('sbx:' + t.tenantId, 60, 60e3); const b = await readJson(req);
        let events; try { events = buildScenario(str(b.scenario, 40), await billing.checkoutInfo(t.tenantId), t.tenantId); } catch (e) { if (e.code) throw new ApiError(e.code === 'szenario' ? 422 : 409, e.code, e.message); throw e; }
        const results = [];
        for (const ev of events) { rememberLast(t.tenantId, ev.raw); results.push(await processPaymentWebhook(ev.raw, payment.sign(ev.raw))); }
        send(req, res, 200, { sandbox: true, simulated: true, notice: 'SANDBOX: simuliertes Ereignis, keine echte Zahlung.', scenario: str(b.scenario, 40), results, subscription: await billing.current(t.tenantId) }); return true;
      }
      if (r === '/dev/payments/scenarios' && method === 'GET') { if (config.paymentDriver !== 'sandbox') throw new ApiError(404, 'nicht_gefunden', 'Nicht gefunden.'); tenantOf(req, s, ROLES.billing); send(req, res, 200, { sandbox: true, scenarios: SCENARIOS }); return true; }
      // Telefonie-Status des eigenen Mandanten (Nummer, Weiterleitungsanleitung, Routing, Sandbox-Kennzeichnung) und Betriebsarten der Integrationen (ohne Geheimnisse/Variablennamen).
      if (r === '/telephony/status' && method === 'GET') { const t = tenantOf(req, s, ROLES.read); if (!telephonyOps) throw new ApiError(404, 'nicht_gefunden', 'Nicht gefunden.'); send(req, res, 200, await telephonyOps.status(t.tenantId)); return true; }
      if (r === '/system/status' && method === 'GET') {
        tenantOf(req, s, ROLES.read);
        const pick = integrationReport(config).filter((i) => ['email', 'telefonie', 'zahlung', 'voice'].includes(i.id)).map((i) => ({ id: i.id, level: i.level, detail: i.detail }));
        send(req, res, 200, { integrations: pick, mail: mailer ? mailer.mode() : { mode: 'outbox', live: false, note: 'PLATZHALTER: E-Mails werden nicht versendet.' } }); return true;
      }
      // Nur lokal/Test (TELVO_DEV_OPERATOR=1, nie Produktion): Telefonie-Sandbox steuern und Anrufe simulieren (eigener Mandant). Nichts davon ist echt.
      if (config.devOperator && r === '/dev/telephony/sandbox-mode' && method === 'POST') {
        tenantOf(req, s, ROLES.manage); const c = telephonyOps?.sandboxControl?.(); if (!c) throw new ApiError(404, 'nicht_gefunden', 'Nur mit Telefonie-Treiber sandbox/test-live.');
        const b = await readJson(req); try { c.setMode(str(b.mode, 30)); } catch { throw new ApiError(422, 'validierung', 'Unbekannter Sandbox-Modus.', { allowed: c.MODES }); }
        send(req, res, 200, { sandbox: true, mode: c.mode() }); return true;
      }
      if (config.devOperator && r === '/dev/telephony/simulate-call' && method === 'POST') { const t = tenantOf(req, s, ROLES.manage); rate('simcall:' + t.tenantId, 60, 60e3); send(req, res, 200, await telephonyOps.simulateCall(t.tenantId)); return true; }
      // Lokal/Test (TELVO_DEV_OPERATOR=1): simulierter Betreiberschritt für den EIGENEN Mandanten. In Produktion nicht vorhanden; dort erledigt Telvo das über scripts/operator.mjs.
      if (config.devOperator && r.startsWith('/dev/operator/')) {
        const t = tenantOf(req, s, ROLES.manage);
        if (!operator) throw new ApiError(503, 'betreiber', 'Betreiberverbindung (TELVO_OPERATOR_DATABASE_URL) nicht konfiguriert.');
        if (r === '/dev/operator/confirm-subscription' && method === 'POST') { send(req, res, 200, await operator.confirmSubscription(t.tenantId, 'dev-operator')); return true; }
        if (r === '/dev/operator/pool-add' && method === 'POST') { const b = await readJson(req); send(req, res, 200, await operator.poolAdd(str(b.did, 20), str(b.provider, 60), 'dev-operator')); return true; }
      }
      // Anrufhistorie (docs/openapi.json „Anrufe“): lesen alle Rollen, Rückrufstatus ändern edit-Rollen, Transkript nur Inhaber/Administratoren (und nur mit Freigabe)
      if (calls && (r === '/calls' || r === '/calls/summary' || r.startsWith('/calls/'))) {
        const q = url.searchParams;
        if (r === '/calls' && method === 'GET') { const t = tenantOf(req, s, ROLES.read); send(req, res, 200, await calls.list(t.tenantId, { cursor: q.get('cursor') || null, limit: q.get('limit') ?? 20, status: q.get('status') || null, callback: q.get('callback') || null })); return true; }
        if (r === '/calls/summary' && method === 'GET') { const t = tenantOf(req, s, ROLES.read); send(req, res, 200, await calls.summary(t.tenantId, q.get('days') ?? 30)); return true; }
        const cm = r.match(new RegExp(`^/calls/${ID}(/transcript)?$`));
        if (cm && !cm[2] && method === 'GET') { const t = tenantOf(req, s, ROLES.read); send(req, res, 200, await calls.get(t.tenantId, cm[1])); return true; }
        if (cm && !cm[2] && method === 'PATCH') {
          const t = tenantOf(req, s, ROLES.edit); const b = await readJson(req);
          const keys = Object.keys(b); if (keys.length !== 1 || !['callback_status', 'callbackStatus'].includes(keys[0])) throw new ApiError(422, 'validierung', 'Es kann nur der Rückrufstatus geändert werden.', { allowed: ['callbackStatus'] });
          send(req, res, 200, await calls.setCallbackStatus(t.tenantId, s.user.id, cm[1], typeof b[keys[0]] === 'string' ? b[keys[0]] : '')); return true;
        }
        if (cm && cm[2] && method === 'GET') { const t = tenantOf(req, s, ROLES.manage); rate('trans:' + s.user.id, 30, 60e3); send(req, res, 200, await calls.transcript(t.tenantId, cm[1], s.user.id), { 'cache-control': 'no-store' }); return true; }
      }
      if (r === '/audit' && method === 'GET') {   // Ansicht/Export für Inhaber und Admins: paginiert (before = letzte ID), Filter action/from/to, format=csv
        const t = tenantOf(req, s, ROLES.manage); rate('audit:' + s.user.id, 60, 60e3);
        const q = url.searchParams, csv = q.get('format') === 'csv';
        const num = (k) => { const v = q.get(k); if (v === null || v === '') return null; if (!/^\d{1,15}$/.test(v)) throw new ApiError(422, 'validierung', `Ungültiger Parameter ${k}.`); return Number(v); };
        const dt = (k) => { const v = q.get(k); if (!v) return null; const d = new Date(v); const y = d.getUTCFullYear(); if (Number.isNaN(d.getTime()) || y < 2000 || y > 2100) throw new ApiError(422, 'validierung', `Ungültiger Parameter ${k} (Jahr 2000–2100 erwartet).`); return d.toISOString(); };
        const act = q.get('action'); if (act && !/^[a-z0-9_.]{1,60}$/.test(act)) throw new ApiError(422, 'validierung', 'Ungültiger Filter action.');
        const limit = Math.min(csv ? 1000 : 200, Math.max(1, Math.trunc(Number(q.get('limit'))) || 50));   // wie bisher nachsichtig (ungültig → Standard, begrenzt)
        const out = await audit.page(t.tenantId, { limit, before: num('before'), action: act, from: dt('from'), to: dt('to') });
        if (csv) {
          const cell = (v) => { let x = typeof v === 'string' ? v : JSON.stringify(v ?? ''); if (/^[=+\-@\t\r]/.test(x)) x = "'" + x; return '"' + x.replace(/"/g, '""') + '"'; };   // CSV-Injection-Schutz
          const body = ['id,zeit,akteur,aktion,details', ...out.entries.map((e) => [e.id, new Date(e.at).toISOString(), e.actor, e.action, e.detail].map(cell).join(','))].join('\r\n');
          audit.log({ tenantId: t.tenantId, actor: `user:${s.user.id}`, action: 'audit.exportiert', detail: { zeilen: out.entries.length } });
          res.writeHead(200, { ...apiSecurityHeaders(config.production), ...metaHeaders(req), 'content-type': 'text/csv; charset=utf-8', 'content-disposition': 'attachment; filename="audit.csv"', vary: 'Origin', ...(req.headers.origin && config.origins.includes(req.headers.origin) ? { 'access-control-allow-origin': req.headers.origin, 'access-control-allow-credentials': 'true' } : {}) }); res.end(body); return true;
        }
        send(req, res, 200, out); return true;
      }
      throw new ApiError(404, 'nicht_gefunden', 'Nicht gefunden.');
    } catch (e) {
      if (e instanceof BusyError) { send(req, res, 503, { error: 'ausgelastet', message: 'Der Dienst ist gerade ausgelastet. Bitte versuchen Sie es in einem Moment erneut.' }, { 'retry-after': '5' }); return true; }
      if (e?.code === 'TV005') { send(req, res, 503, { error: 'ausgelastet', message: 'Der Dienst ist gerade ausgelastet. Bitte versuchen Sie es später erneut.' }, { 'retry-after': '60' }); return true; }
      if (e?.code === 'TV001') { send(req, res, 409, { error: 'zustand', message: 'Dieser Zustandswechsel ist nicht zulässig.' }); return true; }
      if (e?.code === '23505') { send(req, res, 409, { error: 'konflikt', message: 'Die Anfrage kollidierte mit einer gleichzeitigen Änderung. Bitte erneut versuchen.' }); return true; }
      if (e?.code === '22003' || e?.code === '2201W') { send(req, res, 422, { error: 'validierung', message: 'Ungültiger Zahlenwert.' }); return true; }
      if (e instanceof ApiError) {
        const extra = e.extra?.retryAfterSec ? { 'retry-after': String(e.extra.retryAfterSec) } : {};
        if (e.status === 412 && e.extra?.current?.rev !== undefined) extra.etag = `"${e.extra.current.rev}"`;   // Konflikt: aktueller Stand + ETag für die Zusammenführung im Client
        send(req, res, e.status, { error: e.code, message: e.message, ...(e.extra?.fields ? { fields: e.extra.fields } : {}), ...(e.extra ? { details: e.extra } : {}) }, extra); return true;
      }
      logger.error('api.unhandled', { message: e.message, path: r, requestId: requestIdOf(req) });
      if (!res.headersSent) send(req, res, 500, { error: 'intern', message: 'Interner Fehler.' });
      return true;
    }
  };
}
