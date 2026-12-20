/* Testhilfe für die Plattform-Tests (platform-*.test.mjs): Server-Stack gegen die Test-Datenbank, Cookie-/Bearer-Clients, Benutzer mit MFA. */
import assert from 'node:assert/strict';
import { testDb } from './pg.mjs';
import { loadConfig } from '../../config.mjs';
import { createApp } from '../../app.mjs';
import { createMockProvider } from '../../providers/mock.mjs';
import { createAccounts } from '../../accounts.mjs';
import { createLogger } from '../../logger.mjs';
import { totpAt } from '../../core/security.mjs';
import { TelvoModel } from '../../core/model.mjs';

export const ORIGIN = 'http://portal.test', PW = 'Sehr-geheim-2026!';
export const validModel = (name = 'Muster GmbH') => { const m = TelvoModel.create(); m.unternehmen = { ...m.unternehmen, name, branche: 'handwerk', ansprechpartner: 'Erika Muster', email: 'e@muster.test' }; m.leistungen = 'Heizungsbau und Wartung'; m.verhalten.begruessung = `Guten Tag, ${name}, wie kann ich helfen?`; m.rufnummer = { variante: 'neu', bestehendeNummer: '' }; return JSON.parse(JSON.stringify(m)); };

export async function platformSuite(opts = {}) {
  const T = await testDb(opts);
  const skip = T ? false : 'TELVO_TEST_PG_HOST nicht gesetzt';
  const logs = []; const cap = createLogger({ write: (l) => logs.push(l), level: 'debug' });
  const stacks = [];
  const owner = async (sql, p) => { const c = await T.owner(); try { return await c.query(sql, p); } finally { await c.end(); } };
  async function stack(env = {}) {
    const config = loadConfig({ TELVO_ALLOWED_ORIGINS: ORIGIN, TELVO_ACCOUNT_LIMIT_SCALE: '1000', TELVO_ACCOUNT_MIN_MS: '0', TELVO_DEV_OPERATOR: '1', TELVO_TELEPHONY_DRIVER: 'test-live', ...env });
    if (env.__deprecations) config.platform.deprecations = env.__deprecations;
    const acc = createAccounts({ config, db: T.db4, operatorDb: T.dbOp, provisionerDb: T.dbProv, logger: cap });
    const app = createApp({ config, provider: createMockProvider(), logger: cap, api: acc.handle });
    await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
    const base = `http://127.0.0.1:${app.server.address().port}/api/v1`;
    /** mode 'cookie' (Standard, mit Origin) oder 'bearer' (kein Cookie, kein Origin; Token per setBearer). */
    const client = (ip) => {
      let cookie = '', bearer = '';
      const call = async (method, p, body, headers = {}, raw = false) => {
        const useBearer = Boolean(bearer);
        const r = await fetch(base + p, { method, headers: { ...(body !== undefined && !raw ? { 'content-type': 'application/json' } : {}), ...(useBearer ? { authorization: `Bearer ${bearer}` } : { origin: ORIGIN, ...(cookie ? { cookie } : {}) }), ...(ip ? { 'x-forwarded-for': ip } : {}), ...headers }, body: body === undefined ? undefined : raw ? body : JSON.stringify(body) });
        if (!useBearer) { const sc = r.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0].endsWith('=') ? '' : sc.split(';')[0]; }
        const text = await r.text(); let json = null; try { json = JSON.parse(text); } catch { /* kein JSON */ }
        return { status: r.status, body: json, text, headers: r.headers };
      };
      return { call, setBearer: (t) => { bearer = t; }, upload: (p, buf, h) => call('POST', p, buf, { 'content-type': 'application/octet-stream', ...h }, true), get: (p, h) => call('GET', p, undefined, h), post: (p, b = {}, h) => call('POST', p, b, h), put: (p, b, h) => call('PUT', p, b, h), patch: (p, b, h) => call('PATCH', p, b, h), del: (p, h) => call('DELETE', p, undefined, h) };
    };
    const tokenFrom = async (to, tpl) => { const m = (await acc.notify.outbox({ to, reveal: true })).find((x) => x.template === tpl); return /token=([^\s&]+)/.exec(m.body_text)[1]; };
    /** Benutzer: Cookie-Client c (angemeldet, MFA eingerichtet falls mfa), Mandant, Assistent. */
    async function user(email, { mfa = true } = {}) {
      const c = client();
      assert.equal((await c.post('/auth/register', { email, password: PW, name: 'Test', company: 'Firma ' + email.split('@')[0], acceptTerms: true })).status, 202);
      assert.equal((await client().post('/auth/verify-email', { token: await tokenFrom(email, 'verify_email') })).status, 200);
      assert.equal((await c.post('/auth/login', { email, password: PW })).status, 200);
      let secret = null;
      if (mfa) { const s = await c.post('/me/mfa/setup'); secret = s.body.secret; assert.equal((await c.post('/me/mfa/enable', { code: totpAt(secret, Math.floor(Date.now() / 30000)) })).status, 200); }
      const me = (await c.get('/me')).body; const a = mfa ? (await c.get('/assistants')).body.assistants[0].id : null;
      return { c, email, tenantId: me.memberships[0].tenantId, a, userId: me.user.id, secret };
    }
    const code = (secret, off = 0) => totpAt(secret, Math.floor(Date.now() / 30000) + off);
    /** Geräte-Login (Bearer). Gibt { c (Bearer-Client), body } zurück. */
    async function deviceLogin(email, extra = {}, device = { name: 'Test-Handy', platform: 'android', appVersion: '1.0.0', deviceId: 'geraet-kennung-0001' }) {
      const c = client();
      await owner('UPDATE users SET totp_last_step = NULL WHERE email = $1', [email]);   // Testhilfe: TOTP-Schritt je Anmeldung frei (Wiederverwendungsschutz ist anderweitig getestet)
      const r = await c.post('/auth/device/login', { email, password: PW, device, ...extra });
      if (r.status === 200) c.setBearer(r.body.accessToken);
      return { c, r, body: r.body };
    }
    const s = { acc, base, client, user, deviceLogin, code, config, close: async () => app.close() };
    stacks.push(s); return s;
  }
  const done = async () => { for (const s of stacks) await s.close(); if (T) await T.drop(); };
  return { T, skip, stack, owner, logs, done, ready: async (u) => {
    const d = (await u.c.get(`/assistants/${u.a}`)).body.draft;
    assert.equal((await u.c.put(`/assistants/${u.a}/draft`, { model: validModel() }, { 'if-match': `"${d.rev}"` })).status, 200);
  } };
}
