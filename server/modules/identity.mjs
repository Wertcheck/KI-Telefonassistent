/* Identität: Registrierung, Anmeldung, E-Mail-Bestätigung, Passwort-Reset, MFA (TOTP), Sitzungen.
   Entscheidung D-2: Es ist KEIN externer OIDC-Anbieter freigegeben/angebunden; dieses Modul ist die dokumentierte Alternative und bewusst
   hinter einer schmalen Schnittstelle gekapselt (register, login, sessionFromToken, …), sodass später ein OIDC-Anbieter eingesetzt werden kann.
   Rollenregel D-15: Konten mit Rolle owner/admin/billing MÜSSEN MFA einrichten; bis dahin ist die Sitzung eingeschränkt (mfaRestricted). */
import { hashPassword, verifyPassword, needsRehash, dummyVerify, passwordProblems, randomToken, sha256, newTotpSecret, verifyTotp, otpauthUri,
  newRecoveryCodes, hashRecovery, encrypt, decrypt, isEmail, normEmail } from '../core/security.mjs';
import { initialModel } from '../core/model.mjs';

export class ApiError extends Error {
  constructor(status, code, message, extra) { super(message || code); this.status = status; this.code = code; this.extra = extra; }
}
const PRIVILEGED = new Set(['owner', 'admin', 'billing']);
const SESSION_ABSOLUTE_H = 24 * 14, SESSION_IDLE_H = 24;
/** Geräte-Sitzungen (native Clients): kurzlebiges Zugriffs-Token, rotierendes Refresh-Token (docs/api-clients.md). */
export const DEVICE = { accessMin: 15, refreshDays: 30, maxDays: 180, refreshGraceSec: 20, atPrefix: 'tvo_at_', rtPrefix: 'tvo_rt_', platforms: ['ios', 'android', 'web', 'other'] };
export const TERMS_VERSION = '2026-1';

export function createIdentity({ db, config, notify, audit, logger }) {
  const key = config.dataKeys;   // verschlüsselt wird in encrypt() mit config.dataKey
  /** Fehlversuch (Passwort ODER zweiter Faktor): Zähler mit 15-Minuten-Fenster; ab 5 Fehlversuchen 15 Minuten Sperre. Atomar in einer Anweisung. */
  const recordFailure = async (u, kind = 'passwort') => {
    const n = await db.system(async (c) => (await c.query(
      `UPDATE users SET failed_logins = CASE WHEN last_failed_at IS NULL OR last_failed_at < now() - interval '15 minutes' THEN 1 ELSE failed_logins + 1 END, last_failed_at = now(),
         locked_until = CASE WHEN (CASE WHEN last_failed_at IS NULL OR last_failed_at < now() - interval '15 minutes' THEN 1 ELSE failed_logins + 1 END) >= 5 THEN now() + interval '15 minutes' ELSE locked_until END
       WHERE id = $1 RETURNING failed_logins`, [u.id])).rows[0].failed_logins);
    if (n === 5) await notify.send({ template: 'login_locked', to: u.email, userId: u.id });
    void auditUser(u.id, n >= 5 ? 'anmeldung.gesperrt' : 'anmeldung.fehlgeschlagen', { faktor: kind, versuche: n }).catch(() => {});   // Audit ohne Wartezeit (kein Zeitunterschied für die Antwort)
  };
  const auditUser = async (userId, action, detail = {}) => { for (const m of await memberships(userId)) await audit.log({ tenantId: m.tenantId, actor: `user:${userId}`, action, detail }); };
  const cleanName = (n) => String(n || '').replace(/[\u0000-\u001f\u007f<>]/g, ' ').replace(/https?:\/\/\S+|www\.\S+/gi, '').replace(/\s+/g, ' ').trim().slice(0, 100);

  const userView = (u) => ({ id: u.id, email: u.email, name: u.display_name, emailVerified: Boolean(u.email_verified_at), mfaEnabled: Boolean(u.totp_enabled_at) });
  const getUser = (id) => db.system(async (c) => (await c.query('SELECT * FROM users WHERE id = $1 AND status = \'aktiv\'', [id])).rows[0] || null);
  const memberships = (userId) => db.withUser(userId, async (c) => (await c.query(
    `SELECT m.tenant_id, m.role, t.name, t.status FROM memberships m JOIN tenants t ON t.id = m.tenant_id WHERE m.user_id = app_user() ORDER BY m.created_at`)).rows
    .map((r) => ({ tenantId: r.tenant_id, role: r.role, name: r.name, status: r.status })));
  const mfaRequired = (ms) => ms.some((m) => PRIVILEGED.has(m.role));

  async function createSession(user, { mfaOk, ip, ua }) {
    const token = randomToken(32);
    const s = await db.system(async (c) => (await c.query(
      `INSERT INTO sessions (user_id, token_hash, mfa_ok, expires_at, user_agent, ip_hash) VALUES ($1,$2,$3, now() + ($4 || ' hours')::interval, $5, $6) RETURNING id, expires_at`,
      [user.id, sha256(token), mfaOk, String(SESSION_ABSOLUTE_H), String(ua || '').slice(0, 200), ip ? sha256(config.hashSecret + ip).slice(0, 32) : null])).rows[0]);
    return { token, id: s.id, expiresAt: s.expires_at };
  }

  /** Geräteangaben bereinigen (Anzeigename, Plattform, App-Version, optionale Gerätekennung → nur gehasht gespeichert). */
  function cleanDevice(d = {}) {
    const platform = DEVICE.platforms.includes(d.platform) ? d.platform : 'other';
    const appVersion = typeof d.appVersion === 'string' && /^[0-9A-Za-z.+_-]{1,32}$/.test(d.appVersion) ? d.appVersion : null;
    const name = cleanName(typeof d.name === 'string' ? d.name : '').slice(0, 80) || (platform === 'ios' ? 'iPhone/iPad' : platform === 'android' ? 'Android-Gerät' : 'Gerät');
    const deviceHash = typeof d.deviceId === 'string' && d.deviceId.length >= 8 && d.deviceId.length <= 200 ? sha256(config.hashSecret + 'dev:' + d.deviceId).slice(0, 64) : null;
    return { platform, appVersion, name, deviceHash };
  }
  async function createDeviceSession(user, { mfaOk, ip, ua, device }) {
    const d = cleanDevice(device), at = DEVICE.atPrefix + randomToken(32), rt = DEVICE.rtPrefix + randomToken(32);
    const s = await db.system(async (c) => (await c.query(
      `INSERT INTO sessions (user_id, token_hash, kind, mfa_ok, expires_at, access_expires_at, refresh_hash, user_agent, ip_hash, device_name, platform, app_version, device_hash)
       VALUES ($1,$2,'device',$3, now() + ($4 || ' days')::interval, now() + ($5 || ' minutes')::interval, $6, $7, $8, $9, $10, $11, $12) RETURNING id, expires_at, access_expires_at`,
      [user.id, sha256(at), mfaOk, String(DEVICE.refreshDays), String(DEVICE.accessMin), sha256(rt), String(ua || '').slice(0, 200), ip ? sha256(config.hashSecret + ip).slice(0, 32) : null, d.name, d.platform, d.appVersion, d.deviceHash])).rows[0]);
    return { token: at, refreshToken: rt, id: s.id, expiresAt: s.access_expires_at, refreshExpiresAt: s.expires_at, device: d };
  }

  async function issueEmailToken(userId, purpose, hours) {
    const token = randomToken(32);
    await db.system((c) => c.query(`UPDATE email_tokens SET used_at = now() WHERE user_id = $1 AND purpose = $2 AND used_at IS NULL`, [userId, purpose]));   // ältere offene Token ungültig
    await db.system((c) => c.query(`INSERT INTO email_tokens (user_id, purpose, token_hash, expires_at) VALUES ($1,$2,$3, now() + ($4 || ' hours')::interval)`, [userId, purpose, sha256(token), String(hours)]));
    return token;
  }
  async function consumeEmailToken(token, purpose) {
    return db.system(async (c) => (await c.query(
      `UPDATE email_tokens SET used_at = now() WHERE token_hash = $1 AND purpose = $2 AND used_at IS NULL AND expires_at > now() RETURNING user_id`, [sha256(String(token || '')), purpose])).rows[0]?.user_id || null);
  }
  /** Widerruft Sitzungen und entfernt zugehörige Push-Registrierungen in einer Anweisung. Gibt die Anzahl zurück. */
  async function revokeSessions(userId, exceptId = null) {
    return db.system(async (c) => (await c.query(
      `WITH r AS (UPDATE sessions SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL AND ($2::uuid IS NULL OR id <> $2) RETURNING id),
            d AS (DELETE FROM device_push_tokens WHERE session_id IN (SELECT id FROM r))
       SELECT count(*)::int AS n FROM r`, [userId, exceptId])).rows[0].n);
  }

  /** N1: Antwortzeit unabhängig davon, ob die Adresse bekannt ist (kein Mailversand-/Insert-Zeitunterschied): Mindestdauer je Aufruf. */
  const padded = async (fn) => { const t0 = Date.now(); try { return await fn(); } finally { const w = (config.accountMinMs || 0) - (Date.now() - t0); if (w > 0) await new Promise((r) => setTimeout(r, w)); } };

  const api = {
    userView, memberships, mfaRequired,
    /** Ergebnis: 'ok' | 'subnet_limit' | 'full' (Kontingent je Teilnetz in der Datenbank; subnet = HMAC des Teilnetzes, nie die IP). */
    async createHandover(hash, model, subnet, limit = 20) { return db.system(async (c) => (await c.query('SELECT create_handover($1, $2, $3, $4) AS r', [hash, JSON.stringify(model), subnet || null, limit])).rows[0].r); },

    async register({ email, password, name = '', company = '', acceptTerms, marketingConsent = false, draft = null, handover = null, ip, ua }) {
      email = normEmail(email);
      if (!isEmail(email)) throw new ApiError(422, 'validierung', 'Bitte geben Sie eine gültige E-Mail-Adresse an.', { fields: { email: 'ungueltig' } });
      const pw = passwordProblems(password, email);
      if (pw.length) throw new ApiError(422, 'validierung', 'Das Passwort erfüllt die Anforderungen nicht (mindestens 10 Zeichen, nicht zu einfach).', { fields: { password: pw } });
      if (acceptTerms !== true) throw new ApiError(422, 'validierung', 'Bitte stimmen Sie den AGB und der Datenschutzerklärung zu.', { fields: { acceptTerms: 'erforderlich' } });
      const existing = await db.system(async (c) => (await c.query('SELECT id FROM users WHERE email = $1', [email])).rows[0]);
      if (existing) { await dummyVerify(password); await notify.send({ template: 'already_registered', to: email, userId: existing.id }); return { ok: true }; }   // gleiche Antwort: keine Konto-Erkennung
      if (handover && typeof handover === 'string' && handover.length <= 200) {   // Einrichtungsangaben aus dem Website-Assistenten (einmalig einlösbar)
        const m = await db.system(async (c) => (await c.query('SELECT consume_handover($1) AS m', [sha256(handover)])).rows[0].m);
        if (m && typeof m === 'object') draft = m;
      }
      const pwHash = await hashPassword(password);
      let user;
      try {
        user = await db.system(async (c) => (await c.query(
          `INSERT INTO users (email, display_name, pw_hash, terms_version, terms_accepted_at, terms_operator_ref) VALUES ($1,$2,$3,$4, now(), $5) RETURNING id`, [email, cleanName(name), pwHash, TERMS_VERSION, config.operator.ref])).rows[0]);
      } catch (e) { if (e.code === '23505') return { ok: true }; throw e; }   // paralleler Doppelversand
      const model = initialModel(draft, { email, name: cleanName(name), company: cleanName(company).slice(0, 200) || '' });
      const ids = await db.withUser(user.id, async (c) => (await c.query('SELECT * FROM register_account($1,$2,$3)', [user.id, model.unternehmen.name || company || email, JSON.stringify(model)])).rows[0]);
      await audit.log({ tenantId: ids.tenant_id, actor: `user:${user.id}`, action: 'konto.registriert', detail: { termsVersion: TERMS_VERSION } });
      if (config.demo) {   // Demo (TELVO_ENV=demo): kein Postfach, kein Mailversand → Konto sofort bestätigt (nur Testdaten; docs/online-vorschau.md)
        await db.system((c) => c.query('UPDATE users SET email_verified_at = now() WHERE id = $1', [user.id]));
        return { ok: true, autoVerified: true };
      }
      const token = await issueEmailToken(user.id, 'verify', 24);
      await notify.send({ template: 'verify_email', to: email, userId: user.id, tenantId: ids.tenant_id, data: { name: cleanName(name), link: notify.links.verify(token) } });
      if (marketingConsent === true) await notify.requestMarketingConsent(email, { source: 'registrierung', textVersion: TERMS_VERSION });
      return { ok: true };
    },

    async verifyEmail(token) {
      const uid = await consumeEmailToken(token, 'verify');
      if (!uid) throw new ApiError(400, 'token_ungueltig', 'Der Bestätigungslink ist ungültig oder abgelaufen.');
      await db.system((c) => c.query('UPDATE users SET email_verified_at = coalesce(email_verified_at, now()) WHERE id = $1', [uid]));
      return { ok: true };
    },
    async resendVerification(email) {
      email = normEmail(email);
      const u = await db.system(async (c) => (await c.query('SELECT id, email_verified_at, display_name FROM users WHERE email = $1 AND status = \'aktiv\'', [email])).rows[0]);
      if (u && !u.email_verified_at) { const token = await issueEmailToken(u.id, 'verify', 24); await notify.send({ template: 'verify_email', to: email, userId: u.id, data: { name: cleanName(u.display_name), link: notify.links.verify(token) } }); }
      return { ok: true };
    },

    async login({ email, password, totp, recovery, ip, ua, device = null }) {
      email = normEmail(email);
      const u = await db.system(async (c) => (await c.query('SELECT * FROM users WHERE email = $1', [email])).rows[0]);
      const fail = () => new ApiError(401, 'anmeldung_fehlgeschlagen', 'E-Mail-Adresse oder Passwort stimmen nicht.');
      if (!u || u.status !== 'aktiv') { await dummyVerify(String(password || '')); throw fail(); }
      if (u.locked_until && new Date(u.locked_until) > new Date()) { await dummyVerify(String(password || '')); throw fail(); }   // gleiche Antwort wie bei falschem Passwort (keine Konto-Erkennung)
      const ok = await verifyPassword(String(password || ''), u.pw_hash);
      if (!ok) { await recordFailure(u); throw fail(); }
      let mfaOk = false;
      if (u.totp_enabled_at) {
        if (!totp && !recovery) throw new ApiError(401, 'mfa_erforderlich', 'Bitte geben Sie den Code Ihrer Authenticator-App ein.');
        if (recovery) {
          const h = hashRecovery(recovery);
          const used = await db.system(async (c) => (await c.query(`UPDATE users SET recovery_hashes = array_remove(recovery_hashes, $2) WHERE id = $1 AND $2 = ANY(recovery_hashes) RETURNING id`, [u.id, h])).rowCount === 1);
          if (!used) { await recordFailure(u, 'mfa'); throw fail(); }
        } else {
          const step = verifyTotp(decrypt(u.totp_secret_enc, key), totp, { lastStep: u.totp_last_step === null ? null : Number(u.totp_last_step) });
          if (step === null) { await recordFailure(u, 'mfa'); throw fail(); }
          const adv = await db.system(async (c) => (await c.query('UPDATE users SET totp_last_step = $2 WHERE id = $1 AND (totp_last_step IS NULL OR totp_last_step < $2)', [u.id, step])).rowCount);
          if (adv !== 1) { await recordFailure(u, 'mfa'); throw fail(); }   // atomar: derselbe Code gilt nur einmal, auch bei parallelen Anfragen
        }
        mfaOk = true;
      }
      const ms = await memberships(u.id);
      const restricted = !mfaOk && mfaRequired(ms);
      if (!mfaOk && !restricted) mfaOk = true;   // Rollen ohne MFA-Pflicht
      if (needsRehash(u.pw_hash)) { const nh = await hashPassword(password); await db.system((c) => c.query('UPDATE users SET pw_hash = $2 WHERE id = $1', [u.id, nh])); }
      await db.system((c) => c.query('UPDATE users SET failed_logins = 0, last_failed_at = NULL, locked_until = NULL, last_login_at = now() WHERE id = $1', [u.id]));
      const s = device ? await createDeviceSession(u, { mfaOk, ip, ua, device }) : await createSession(u, { mfaOk, ip, ua });
      for (const m of ms) await audit.log({ tenantId: m.tenantId, actor: `user:${u.id}`, action: device ? 'anmeldung.geraet' : 'anmeldung', detail: { mfa: mfaOk, ...(device ? { plattform: s.device.platform } : {}) } });
      return { session: s, user: userView(u), memberships: ms, mfaRestricted: restricted };
    },

    /** Token → { user, session, memberships, mfaRestricted }; prüft Ablauf (absolut/Leerlauf) und Widerruf. */
    async sessionFromToken(token) {
      if (!token || typeof token !== 'string' || token.length > 200) return null;
      const row = await db.system(async (c) => (await c.query(
        `UPDATE sessions SET last_seen_at = CASE WHEN last_seen_at < now() - interval '1 minute' THEN now() ELSE last_seen_at END
         WHERE token_hash = $1 AND revoked_at IS NULL AND expires_at > now() AND (access_expires_at IS NULL OR access_expires_at > now()) AND last_seen_at > now() - ($2 || ' hours')::interval RETURNING id, user_id, mfa_ok, kind, expires_at`, [sha256(token), String(SESSION_IDLE_H)])).rows[0]);
      if (!row) return null;
      const u = await getUser(row.user_id); if (!u) return null;
      const ms = await memberships(u.id);
      return { session: { id: row.id, kind: row.kind, mfaOk: row.mfa_ok, expiresAt: row.expires_at }, user: userView(u), memberships: ms, mfaRestricted: !row.mfa_ok && mfaRequired(ms) };
    },
    async logout(sessionId) { await db.system((c) => c.query('WITH r AS (UPDATE sessions SET revoked_at = now() WHERE id = $1 RETURNING id) DELETE FROM device_push_tokens WHERE session_id IN (SELECT id FROM r)', [sessionId])); },
    async listSessions(userId, currentId) {
      return db.system(async (c) => (await c.query(`SELECT id, kind, created_at, last_seen_at, user_agent FROM sessions WHERE user_id = $1 AND revoked_at IS NULL AND expires_at > now() ORDER BY last_seen_at DESC`, [userId])).rows
        .map((r) => ({ id: r.id, kind: r.kind, createdAt: r.created_at, lastSeenAt: r.last_seen_at, userAgent: r.user_agent, current: r.id === currentId })));
    },
    async revokeSession(userId, sessionId) {
      const ok = await db.system(async (c) => (await c.query('WITH r AS (UPDATE sessions SET revoked_at = now() WHERE id = $1 AND user_id = $2 AND revoked_at IS NULL RETURNING id), d AS (DELETE FROM device_push_tokens WHERE session_id IN (SELECT id FROM r)) SELECT count(*)::int AS n FROM r', [sessionId, userId])).rows[0].n === 1);
      if (ok) await auditUser(userId, 'sitzung.beendet'); return ok;
    },
    /** Eigene Geräte-/Web-Sitzungen (ohne IP-Hash, ohne Tokens). */
    async listDevices(userId, currentId) {
      return db.system(async (c) => (await c.query(`SELECT id, kind, device_name, platform, app_version, created_at, last_seen_at, expires_at FROM sessions WHERE user_id = $1 AND revoked_at IS NULL AND expires_at > now() ORDER BY last_seen_at DESC`, [userId])).rows
        .map((r) => ({ id: r.id, kind: r.kind, name: r.device_name || (r.kind === 'web' ? 'Browser' : 'Gerät'), platform: r.platform || (r.kind === 'web' ? 'web' : 'other'), appVersion: r.app_version || null,
          createdAt: r.created_at, lastSeenAt: r.last_seen_at, expiresAt: r.expires_at, current: r.id === currentId })));
    },
    async revokeOthers(userId, currentId) { const n = await revokeSessions(userId, currentId); if (n) await auditUser(userId, 'sitzung.alle_anderen_beendet', { anzahl: n }); return n; },

    /** Refresh-Token einlösen und rotieren. Wiederverwendung eines bereits rotierten Tokens widerruft die Geräte-Sitzung (Diebstahlverdacht). */
    async refresh(refreshToken, { ip } = {}) {
      const bad = () => new ApiError(401, 'refresh_ungueltig', 'Das Refresh-Token ist ungültig oder abgelaufen. Bitte melden Sie sich erneut an.');
      if (typeof refreshToken !== 'string' || !refreshToken.startsWith(DEVICE.rtPrefix) || refreshToken.length > 200) throw bad();
      const old = sha256(refreshToken), at = DEVICE.atPrefix + randomToken(32), rt = DEVICE.rtPrefix + randomToken(32);
      const row = await db.system(async (c) => (await c.query(
        `UPDATE sessions SET token_hash = $2, refresh_hash = $3, refresh_used = (array_append(refresh_used, refresh_hash))[greatest(1, cardinality(refresh_used) + 1 - 19):],
           refresh_prev = refresh_hash, refresh_rotated_at = now(), access_expires_at = now() + ($4 || ' minutes')::interval, expires_at = least(now() + ($5 || ' days')::interval, created_at + ($6 || ' days')::interval), last_seen_at = now(),
           ip_hash = coalesce($7, ip_hash)
         WHERE (refresh_hash = $1 OR (refresh_prev = $1 AND refresh_rotated_at > now() - ($8 || ' seconds')::interval))   -- Toleranzfenster: wiederholte Vorlage des GERADE rotierten Tokens (Antwort verloren/Parallelanfrage) ist kein Diebstahl; es entsteht ein neues Paar, ohne Widerruf
           AND kind = 'device' AND revoked_at IS NULL AND expires_at > now() RETURNING id, user_id, access_expires_at, expires_at`,
        [old, sha256(at), sha256(rt), String(DEVICE.accessMin), String(DEVICE.refreshDays), String(DEVICE.maxDays), ip ? sha256(config.hashSecret + ip).slice(0, 32) : null, String(DEVICE.refreshGraceSec)])).rows[0]);
      if (!row) {
        const reused = await db.system(async (c) => (await c.query(
          `WITH r AS (UPDATE sessions SET revoked_at = now() WHERE $1 = ANY(refresh_used) AND revoked_at IS NULL RETURNING id, user_id), d AS (DELETE FROM device_push_tokens WHERE session_id IN (SELECT id FROM r)) SELECT id, user_id FROM r`, [old])).rows[0]);
        if (reused) {
          await auditUser(reused.user_id, 'sitzung.token_wiederverwendung', { sitzung: reused.id });
          const u = await getUser(reused.user_id);
          if (u) await notify.send({ template: 'device_session_revoked', to: u.email, userId: u.id }).catch(() => {});
          logger?.warn?.('auth.refresh_reuse', { sessionId: reused.id });
        }
        throw bad();
      }
      const u = await getUser(row.user_id);
      if (!u || (u.locked_until && new Date(u.locked_until) > new Date())) { await db.system((c) => c.query('UPDATE sessions SET revoked_at = now() WHERE id = $1', [row.id])); throw bad(); }
      return { token: at, refreshToken: rt, expiresAt: row.access_expires_at, refreshExpiresAt: row.expires_at, sessionId: row.id };
    },

    async forgotPassword(email) {
      email = normEmail(email);
      const u = await db.system(async (c) => (await c.query('SELECT id FROM users WHERE email = $1 AND status = \'aktiv\'', [email])).rows[0]);
      if (u) { const t = await issueEmailToken(u.id, 'reset', 1); await notify.send({ template: 'password_reset', to: email, userId: u.id, data: { link: notify.links.reset(t) } }); }
      return { ok: true };   // immer gleiche Antwort
    },
    async resetPassword(token, newPassword) {
      const uid = await consumeEmailToken(token, 'reset');
      if (!uid) throw new ApiError(400, 'token_ungueltig', 'Der Link ist ungültig oder abgelaufen.');
      const u = await getUser(uid);
      if (!u) throw new ApiError(400, 'token_ungueltig', 'Der Link ist ungültig oder abgelaufen.');
      const pw = passwordProblems(newPassword, u.email);
      if (pw.length) { await db.system((c) => c.query('UPDATE email_tokens SET used_at = NULL WHERE token_hash = $1', [sha256(String(token))])); throw new ApiError(422, 'validierung', 'Das Passwort erfüllt die Anforderungen nicht.', { fields: { password: pw } }); }
      const h = await hashPassword(newPassword);
      await db.system((c) => c.query('UPDATE users SET pw_hash = $2, failed_logins = 0, locked_until = NULL, email_verified_at = coalesce(email_verified_at, now()) WHERE id = $1', [uid, h]));
      // War die Adresse nie bestätigt, könnte ein Dritter das Konto samt MFA angelegt haben: der Besitz des Postfachs (Reset-Link) setzt MFA zurück.
      if (!u.email_verified_at) await db.system((c) => c.query("UPDATE users SET totp_enabled_at = NULL, totp_secret_enc = NULL, recovery_hashes = '{}' WHERE id = $1", [uid]));
      await revokeSessions(uid);
      await auditUser(uid, 'passwort.zurueckgesetzt');
      await notify.send({ template: 'password_changed', to: u.email, userId: uid });
      return { ok: true };
    },
    /** Erneute Passwortbestätigung für sensible Aktionen (z. B. Löschantrag). Zählt als Fehlversuch bei falschem Passwort. */
    async confirmPassword(userId, password) {
      const u = await getUser(userId); if (!u) throw new ApiError(401, 'nicht_angemeldet', 'Bitte melden Sie sich an.');
      if (!(await verifyPassword(String(password || ''), u.pw_hash))) { await recordFailure(u); throw new ApiError(403, 'passwort', 'Das Passwort ist nicht korrekt.'); }
    },
    async changePassword(userId, sessionId, current, next) {
      const u = await getUser(userId);
      if (!(await verifyPassword(String(current || ''), u.pw_hash))) throw new ApiError(403, 'passwort_falsch', 'Das aktuelle Passwort stimmt nicht.');
      const pw = passwordProblems(next, u.email); if (pw.length) throw new ApiError(422, 'validierung', 'Das neue Passwort erfüllt die Anforderungen nicht.', { fields: { password: pw } });
      const h = await hashPassword(next);
      await db.system((c) => c.query('UPDATE users SET pw_hash = $2 WHERE id = $1', [userId, h]));
      await revokeSessions(userId, sessionId);
      await auditUser(userId, 'passwort.geaendert');
      await notify.send({ template: 'password_changed', to: u.email, userId });
      return { ok: true };
    },

    // ── MFA ──
    async mfaSetup(userId) {
      const u = await getUser(userId); if (u.totp_enabled_at) throw new ApiError(409, 'mfa_bereits_aktiv', 'Die Zwei-Faktor-Anmeldung ist bereits aktiv.');
      const secret = newTotpSecret();
      await db.system((c) => c.query('UPDATE users SET totp_secret_enc = $2, totp_last_step = NULL WHERE id = $1', [userId, encrypt(secret, config.dataKey)]));
      return { secret, otpauthUri: otpauthUri(secret, u.email) };
    },
    async mfaEnable(userId, sessionId, code) {
      const u = await getUser(userId); if (!u.totp_secret_enc) throw new ApiError(409, 'mfa_nicht_vorbereitet', 'Bitte starten Sie die Einrichtung neu.');
      if (u.totp_enabled_at) throw new ApiError(409, 'mfa_bereits_aktiv', 'Die Zwei-Faktor-Anmeldung ist bereits aktiv.');
      const step = verifyTotp(decrypt(u.totp_secret_enc, key), code);
      if (step === null) throw new ApiError(422, 'code_falsch', 'Der Code stimmt nicht. Bitte prüfen Sie die Uhrzeit Ihres Geräts.');
      const codes = newRecoveryCodes();
      await db.system((c) => c.query('UPDATE users SET totp_enabled_at = now(), totp_last_step = $2, recovery_hashes = $3 WHERE id = $1', [userId, step, codes.map(hashRecovery)]));
      await db.system((c) => c.query('UPDATE sessions SET mfa_ok = true WHERE id = $1', [sessionId]));
      await notify.send({ template: 'mfa_enabled', to: u.email, userId });
      for (const m of await memberships(userId)) await audit.log({ tenantId: m.tenantId, actor: `user:${userId}`, action: 'mfa.aktiviert' });
      return { recoveryCodes: codes };    // werden genau einmal angezeigt
    },
    async mfaDisable(userId, password, code, currentSessionId = null) {
      const u = await getUser(userId), ms = await memberships(userId);
      if (mfaRequired(ms)) throw new ApiError(403, 'mfa_pflicht', 'Für Ihre Rolle ist die Zwei-Faktor-Anmeldung verpflichtend und kann nicht deaktiviert werden.');
      if (!(await verifyPassword(String(password || ''), u.pw_hash))) throw new ApiError(403, 'passwort_falsch', 'Das Passwort stimmt nicht.');
      if (u.totp_enabled_at && verifyTotp(decrypt(u.totp_secret_enc, key), code) === null) throw new ApiError(422, 'code_falsch', 'Der Code stimmt nicht.');
      await db.system((c) => c.query('UPDATE users SET totp_enabled_at = NULL, totp_secret_enc = NULL, recovery_hashes = \'{}\' WHERE id = $1', [userId]));
      if (currentSessionId) { const n = await revokeSessions(userId, currentSessionId); if (n) await auditUser(userId, 'sitzung.alle_anderen_beendet', { anzahl: n, grund: 'mfa_deaktiviert' }); }   // andere (ggf. gestohlene) Sitzungen verlieren mit dem zweiten Faktor ihre Gültigkeit
      await auditUser(userId, 'mfa.deaktiviert');
      await notify.send({ template: 'mfa_disabled', to: u.email, userId });
      return { ok: true };
    },
    async updateProfile(userId, { name }) {
      await db.system((c) => c.query('UPDATE users SET display_name = $2 WHERE id = $1', [userId, String(name || '').slice(0, 200)])); return { ok: true };
    },
  };
  for (const k of ['register', 'forgotPassword', 'resendVerification']) { const orig = api[k]; api[k] = (...a) => padded(() => orig.apply(api, a)); }
  return api;
}
