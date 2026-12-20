import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { testDb } from './helpers/pg.mjs';
import { loadConfig } from '../config.mjs';
import { createApp } from '../app.mjs';
import { createMockProvider } from '../providers/mock.mjs';
import { createAccounts } from '../accounts.mjs';
import { totpAt, base32Decode, hashPassword, verifyPassword, passwordProblems, encrypt, decrypt, dataKey, verifyTotp, newTotpSecret } from '../core/security.mjs';
import { validateModel, TelvoModel } from '../core/model.mjs';

const ORIGIN = 'http://portal.test';
const T = await testDb();
const skip = T ? false : 'TELVO_TEST_PG_HOST nicht gesetzt';
let app, acc, base, server;
const silent = { info() {}, warn() {}, error() {} };

if (T) {
  const config = loadConfig({ TELVO_ALLOWED_ORIGINS: ORIGIN, TELVO_ACCOUNT_LIMIT_SCALE: '100', TELVO_ACCOUNT_MIN_MS: '0', TELVO_DEV_OPERATOR: '1' });
  acc = createAccounts({ config, db: T.db4, logger: silent });
  app = createApp({ config, provider: createMockProvider(), logger: silent, api: acc.handle });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${app.server.address().port}/api/v1`;
}
test.after(async () => { if (app) app.close(); if (T) await T.drop(); });

/** Mini-Client mit Cookie-Speicher. */
const client = () => {
  let cookie = '';
  const call = async (method, path, body, headers = {}) => {
    const r = await fetch(base + path, { method, headers: { ...(body !== undefined ? { 'content-type': 'application/json' } : {}), origin: ORIGIN, ...(cookie ? { cookie } : {}), ...headers }, body: body !== undefined ? JSON.stringify(body) : undefined });
    const sc = r.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0].endsWith('=') ? '' : sc.split(';')[0];
    const text = await r.text(); let json = null; try { json = JSON.parse(text); } catch { /* leer */ }
    return { status: r.status, body: json, headers: r.headers };
  };
  return { call, get: (p, h) => call('GET', p, undefined, h), post: (p, b = {}, h) => call('POST', p, b, h), put: (p, b, h) => call('PUT', p, b, h), clearCookie: () => { cookie = ''; }, hasCookie: () => Boolean(cookie), rawCookie: () => cookie };
};
const mails = (to) => acc.notify.outbox({ to });
const tokenFrom = async (to, tpl) => { const m = (await acc.notify.outbox({ to, reveal: true })).find((x) => x.template === tpl); return /token=([^\s&]+)/.exec(m.body_text)[1]; };
const PW = 'Sehr-geheim-2026!';
async function signup(email, extra = {}) {
  const c = client();
  const r = await c.post('/auth/register', { email, password: PW, name: 'Erika Muster', company: 'Muster GmbH', acceptTerms: true, ...extra });
  assert.equal(r.status, 202);
  return c;
}
async function fullUser(email) {      // registriert, bestätigt, MFA aktiv, angemeldet
  const c = await signup(email);
  await client().post('/auth/verify-email', { token: await tokenFrom(email, 'verify_email') });
  const l = await c.post('/auth/login', { email, password: PW }); assert.equal(l.status, 200);
  const s = await c.post('/me/mfa/setup'); assert.equal(s.status, 200);
  const e = await c.post('/me/mfa/enable', { code: totpAt(s.body.secret, Math.floor(Date.now() / 30000)) }); assert.equal(e.status, 200);
  return { c, secret: s.body.secret, recovery: e.body.recoveryCodes };
}
const validModel = (name = 'Muster GmbH') => { const m = TelvoModel.create(); m.unternehmen = { ...m.unternehmen, name, branche: 'handwerk', ansprechpartner: 'Erika Muster', email: 'e@muster.test' }; m.leistungen = 'Heizungsbau und Wartung'; m.verhalten.begruessung = 'Guten Tag, Muster GmbH, wie kann ich helfen?'; m.rufnummer = { variante: 'neu', bestehendeNummer: '' }; return JSON.parse(JSON.stringify(m)); };

test('Sicherheitsbausteine: scrypt, Passwortregeln, TOTP (RFC-6238-Vektor), AES-GCM', async () => {
  const h = await hashPassword('Ein-gutes-Passwort'); assert.ok(h.startsWith('scrypt$'));
  assert.equal(await verifyPassword('Ein-gutes-Passwort', h), true); assert.equal(await verifyPassword('falsch', h), false); assert.equal(await verifyPassword('x', 'kaputt'), false);
  assert.ok(passwordProblems('kurz').includes('zu_kurz')); assert.ok(passwordProblems('passwort123').includes('zu_einfach')); assert.deepEqual(passwordProblems('Sehr-geheim-2026!', 'a@b.de'), []);
  // RFC 6238 Anhang B (SHA-1, Secret "12345678901234567890", T=59 s → 94287082 → 6 Stellen 287082)
  const b32 = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ'; assert.equal(totpAt(b32, Math.floor(59 / 30)), '287082');
  const sec = newTotpSecret(); const step = Math.floor(Date.now() / 30000);
  assert.equal(verifyTotp(sec, totpAt(sec, step)), step); assert.equal(verifyTotp(sec, totpAt(sec, step), { lastStep: step }), null, 'Wiederverwendung abgelehnt');
  assert.equal(verifyTotp(sec, totpAt(sec, step + 5)), null, 'außerhalb des Fensters');
  const k = dataKey({}); assert.equal(decrypt(encrypt('geheim', k), k), 'geheim'); { const e = encrypt('x', k).split('.'); e[3] = Buffer.from([e[3] === 'AA==' ? 1 : 0]).toString('base64'); assert.throws(() => decrypt(e.join('.'), k)); }
  assert.throws(() => dataKey({ NODE_ENV: 'production' }));
});

test('Registrierung: Konto, Mandant, Entwurf, Bestätigungsmail; keine Konto-Erkennung', { skip }, async () => {
  const c = await signup('reg1@example.test', { draft: { unternehmen: { name: 'Aus Wizard GmbH', branche: 'praxis' } } });
  const out = await mails('reg1@example.test'); assert.equal(out.length, 1); assert.equal(out[0].template, 'verify_email'); assert.equal(out[0].status, 'queued');
  assert.match(out[0].body_text, /\{\{LINK\}\}/); assert.doesNotMatch(out[0].body_text, /token=/, 'N12: kein Token im Klartext'); assert.match((await acc.notify.outbox({ to: 'reg1@example.test', reveal: true }))[0].body_text, /portal\/#\/verify\?token=/);
  const dup = await client().post('/auth/register', { email: 'reg1@example.test', password: PW, acceptTerms: true });
  assert.equal(dup.status, 202); assert.equal((await mails('reg1@example.test')).filter((m) => m.template === 'already_registered').length, 1);
  const l = await c.post('/auth/login', { email: 'reg1@example.test', password: PW });
  assert.equal(l.status, 200); assert.equal(l.body.memberships[0].role, 'owner'); assert.equal(l.body.mfaRestricted, true);
  assert.ok(!('token' in l.body), 'Web: Token nur im Cookie');
  assert.match(l.headers.get('set-cookie'), /HttpOnly/); assert.match(l.headers.get('set-cookie'), /SameSite=Lax/);
  assert.ok(!JSON.stringify(l.body).includes('pw_hash'));
  // Passwort/Token nie im Klartext in der DB
  const o = await T.owner(); const u = (await o.query("SELECT pw_hash FROM users WHERE email='reg1@example.test'")).rows[0]; assert.ok(u.pw_hash.startsWith('scrypt$') && !u.pw_hash.includes(PW));
  const tk = await tokenFrom('reg1@example.test', 'verify_email'); assert.equal((await o.query('SELECT 1 FROM email_tokens WHERE token_hash = $1', [tk])).rowCount, 0, 'nur Hash gespeichert');
  const ss = (await o.query('SELECT token_hash FROM sessions')).rows; assert.ok(ss.every((r) => r.token_hash.length === 64)); await o.end();
});

test('Validierung: schwaches Passwort, fehlende AGB-Zustimmung, ungültige E-Mail', { skip }, async () => {
  const c = client();
  assert.equal((await c.post('/auth/register', { email: 'x@example.test', password: 'kurz', acceptTerms: true })).status, 422);
  assert.equal((await c.post('/auth/register', { email: 'x@example.test', password: PW })).status, 422);
  assert.equal((await c.post('/auth/register', { email: 'kein-email', password: PW, acceptTerms: true })).status, 422);
  assert.equal((await c.call('POST', '/auth/register', undefined)).status, 415);
});

test('Login: Fehlermeldung einheitlich, Sperre nach 5 Fehlversuchen, E-Mail-Bestätigung', { skip }, async () => {
  await signup('lock@example.test');
  const c = client();
  const unknown = await c.post('/auth/login', { email: 'nobody@example.test', password: PW });
  const wrong = await c.post('/auth/login', { email: 'lock@example.test', password: 'falsch-falsch-1' });
  assert.equal(unknown.status, 401); assert.deepEqual({ ...unknown.body, requestId: undefined }, { ...wrong.body, requestId: undefined }, 'keine Benutzer-Erkennung');   // requestId ist je Anfrage verschieden
  for (let i = 0; i < 4; i++) await c.post('/auth/login', { email: 'lock@example.test', password: 'falsch-falsch-1' });
  const locked = await c.post('/auth/login', { email: 'lock@example.test', password: PW });
  assert.equal(locked.status, 401); assert.deepEqual({ ...locked.body, requestId: undefined }, { ...unknown.body, requestId: undefined }, 'Sperre ist von falschem Passwort nicht unterscheidbar');
  assert.ok((await mails('lock@example.test')).some((m) => m.template === 'login_locked'));
});

test('Sitzung: ohne Anmeldung 401; Abmeldung beendet Sitzung; CSRF-Origin-Prüfung', { skip }, async () => {
  assert.equal((await client().get('/assistants')).status, 401);
  const { c } = await fullUser('sess@example.test');
  assert.equal((await c.get('/me')).status, 200);
  const evil = await c.call('POST', '/assistants', { name: 'x' }, { origin: 'http://evil.test' }); assert.equal(evil.status, 403); assert.equal(evil.body.error, 'origin');
  const cookie = c.rawCookie();
  const out = await c.post('/auth/logout'); assert.equal(out.status, 200);
  const replay = await fetch(base + '/me', { headers: { cookie } }); assert.equal(replay.status, 401, 'abgemeldeter Token ist ungültig');
});

test('MFA-Pflicht (D-15): Owner ohne MFA eingeschränkt; nach Einrichtung voller Zugriff; Login verlangt Code; Recovery-Code einmalig', { skip }, async () => {
  const c = await signup('mfa@example.test'); await c.post('/auth/login', { email: 'mfa@example.test', password: PW });
  const blocked = await c.get('/assistants'); assert.equal(blocked.status, 403); assert.equal(blocked.body.error, 'mfa_einrichtung_erforderlich');
  assert.equal((await c.get('/me')).status, 200);
  const s = await c.post('/me/mfa/setup'); assert.match(s.body.otpauthUri, /^otpauth:\/\/totp\//);
  assert.equal((await c.post('/me/mfa/enable', { code: '000000' })).status, 422);
  const e = await c.post('/me/mfa/enable', { code: totpAt(s.body.secret, Math.floor(Date.now() / 30000)) }); assert.equal(e.body.recoveryCodes.length, 8);
  assert.equal((await c.get('/assistants')).status, 200);
  assert.equal((await c.post('/me/mfa/disable', { password: PW, code: '123456' })).status, 403, 'Pflichtrolle darf MFA nicht abschalten');
  const o = await T.owner(); assert.ok(!(await o.query("SELECT totp_secret_enc FROM users WHERE email='mfa@example.test'")).rows[0].totp_secret_enc.includes(s.body.secret), 'TOTP-Secret verschlüsselt'); await o.end();
  const c2 = client();
  const need = await c2.post('/auth/login', { email: 'mfa@example.test', password: PW }); assert.equal(need.status, 401); assert.equal(need.body.error, 'mfa_erforderlich'); assert.ok(!c2.hasCookie());
  const rc = e.body.recoveryCodes[0];
  assert.equal((await c2.post('/auth/login', { email: 'mfa@example.test', password: PW, recoveryCode: rc })).status, 200);
  assert.equal((await client().post('/auth/login', { email: 'mfa@example.test', password: PW, recoveryCode: rc })).status, 401, 'Recovery-Code nur einmal');
  assert.equal((await c2.get('/assistants')).status, 200);
});

test('Passwort-Reset: Link einmalig, beendet alle Sitzungen, Bestätigungsmail', { skip }, async () => {
  const { c } = await fullUser('reset@example.test');
  assert.equal((await client().post('/auth/forgot-password', { email: 'unbekannt@example.test' })).status, 202);
  assert.equal((await mails('unbekannt@example.test')).length, 0);
  await client().post('/auth/forgot-password', { email: 'reset@example.test' });
  const t = await tokenFrom('reset@example.test', 'password_reset');
  assert.equal((await client().post('/auth/reset-password', { token: t, password: 'kurz' })).status, 422);
  assert.equal((await client().post('/auth/reset-password', { token: t, password: 'Neues-Passwort-2027!' })).status, 200);
  assert.equal((await client().post('/auth/reset-password', { token: t, password: 'Noch-ein-Passwort-1!' })).status, 400, 'einmalig');
  assert.equal((await c.get('/me')).status, 401, 'alte Sitzung beendet');
  assert.equal((await client().post('/auth/login', { email: 'reset@example.test', password: PW })).status, 401);
  assert.ok((await mails('reset@example.test')).some((m) => m.template === 'password_changed'));
});

test('Konfiguration: Entwurf, optimistisches Sperren (If-Match), Validierung, Veröffentlichung, Rollback', { skip }, async () => {
  const { c } = await fullUser('cfg@example.test');
  const list = await c.get('/assistants'); assert.equal(list.body.assistants.length, 1); const id = list.body.assistants[0].id;
  const a = await c.get(`/assistants/${id}`); assert.equal(a.body.draft.version, 1); assert.equal(a.body.active, null);
  assert.equal((await c.post(`/assistants/${id}/publish`, {})).status, 422, 'unvollständig: nicht veröffentlichbar');
  const noMatch = await c.put(`/assistants/${id}/draft`, { model: validModel() }); assert.equal(noMatch.status, 428);
  const s1 = await c.put(`/assistants/${id}/draft`, { model: validModel() }, { 'if-match': '"1"' }); assert.equal(s1.status, 200); assert.equal(s1.headers.get('etag'), '"2"'); assert.deepEqual(s1.body.validation, {});
  const stale = await c.put(`/assistants/${id}/draft`, { model: validModel('Andere') }, { 'if-match': '"1"' }); assert.equal(stale.status, 412);
  const pub = await c.post(`/assistants/${id}/publish`, { note: 'Erste Fassung' }); assert.equal(pub.status, 200); assert.equal(pub.body.version, 1);
  assert.equal((await c.post(`/assistants/${id}/publish`, {})).status, 409, 'kein offener Entwurf');
  // Neuer Entwurf aus Änderung → Version 2
  const s2 = await c.put(`/assistants/${id}/draft`, { model: validModel('Muster Zwei GmbH') }); assert.equal(s2.status, 200); assert.equal(s2.body.draft.version, 2);
  assert.equal((await c.post(`/assistants/${id}/publish`, {})).body.version, 2);
  const rb = await c.post(`/assistants/${id}/rollback`, { version: 1 }); assert.equal(rb.status, 200); assert.equal(rb.body.version, 3, 'Rollback = neue Version');
  const vs = await c.get(`/assistants/${id}/versions`); assert.equal(vs.body.versions[0].version, 3); assert.equal(vs.body.versions[0].active, true);
  assert.equal((await c.get(`/assistants/${id}/versions/3`)).body.model.unternehmen.name, 'Muster GmbH');
  assert.equal((await c.post(`/assistants/${id}/rollback`, { version: 99 })).status, 404);
  assert.ok((await c.get(`/assistants/${id}/preview`)).body.script);
  assert.equal((await c.post('/config/validate', { model: { unternehmen: { name: '' } } })).body.ok, false);
  // Brücke zur Voice-Schicht und Audit
  const t = (await c.get('/me')).body.memberships[0].tenantId;
  const rows = await T.db.withTenant(t, async (cl) => ({ cfg: (await cl.query('SELECT count(*)::int n FROM tenant_config')).rows[0].n, au: (await cl.query("SELECT action FROM audit_log WHERE action LIKE 'konfiguration.%'")).rows }));
  assert.equal(rows.cfg, 0, 'vor der Aktivierung keine Wirkung auf die Voice-Schicht'); assert.ok(rows.au.some((r) => r.action === 'konfiguration.rollback'));
  assert.equal((await c.get('/audit')).body.entries.length > 0, true);
});

test('Mandantentrennung: fremde Assistenten/Konfigurationen sind unsichtbar, fremder X-Tenant-Id verboten', { skip }, async () => {
  const A = await fullUser('tenant-a@example.test'), B = await fullUser('tenant-b@example.test');
  const idA = (await A.c.get('/assistants')).body.assistants[0].id, tA = (await A.c.get('/me')).body.memberships[0].tenantId, idB = (await B.c.get('/assistants')).body.assistants[0].id;
  assert.notEqual(idA, idB);
  for (const [m, p, body] of [['GET', `/assistants/${idA}`], ['PUT', `/assistants/${idA}/draft`, { model: validModel('Eingeschleust') }], ['POST', `/assistants/${idA}/publish`, {}], ['GET', `/assistants/${idA}/versions`], ['GET', `/assistants/${idA}/preview`], ['POST', `/assistants/${idA}/rollback`, { version: 1 }], ['POST', `/assistants/${idA}/activation`, {}]]) {
    const r = await B.c.call(m, p, body, m === 'PUT' ? { 'if-match': '"1"' } : {}); assert.equal(r.status, 404, `${m} ${p}`);
  }
  const forced = await B.c.get('/assistants', { 'x-tenant-id': tA }); assert.equal(forced.status, 403);
  assert.equal((await B.c.get('/assistants')).body.assistants.length, 1);
  assert.equal((await B.c.get(`/assistants/${idB}`)).body.draft.model.unternehmen.name, 'Muster GmbH');
  assert.equal((await A.c.get(`/assistants/${idA}`)).body.draft.model.unternehmen.name, 'Muster GmbH');
  // Datenbankebene: Laufzeitrolle ohne Kontext sieht nichts; Mandant A sieht nur eigene Zeilen
  const none = await T.db.system(async (c) => (await c.query('SELECT (SELECT count(*) FROM assistants)::int a, (SELECT count(*) FROM assistant_configs)::int c, (SELECT count(*) FROM subscriptions)::int s, (SELECT count(*) FROM memberships)::int m')).rows[0]);
  assert.deepEqual(none, { a: 0, c: 0, s: 0, m: 0 });
  const own = await T.db.withTenant(tA, async (c) => (await c.query('SELECT count(*)::int n FROM assistants')).rows[0].n); assert.equal(own, 1);
  const tB = (await B.c.get('/me')).body.memberships[0].tenantId;
  await assert.rejects(T.db.withTenant(tA, (c) => c.query('INSERT INTO assistants (tenant_id, name) VALUES ($1, $2)', [tB, 'fremd'])), /row-level security/, 'Schreiben in fremden Mandanten verboten');
  await assert.rejects(T.db.withTenant(tA, (c) => c.query('INSERT INTO memberships (tenant_id, user_id, role) VALUES ($1, gen_random_uuid(), $2)', [tB, 'owner'])), /row-level security|foreign key/);
  assert.equal(await T.db.withTenant(tA, async (c) => (await c.query('UPDATE assistants SET name = $1 WHERE id = $2', ['gekapert', idB])).rowCount), 0, 'fremde Zeile nicht änderbar');
});

test('Rollen: viewer darf lesen, nicht schreiben; billing nur Abo', { skip }, async () => {
  const O = await fullUser('role-owner@example.test'); const V = await fullUser('role-viewer@example.test');
  const tO = (await O.c.get('/me')).body.memberships[0].tenantId, idO = (await O.c.get('/assistants')).body.assistants[0].id;
  const o = await T.owner(); const uid = (await o.query("SELECT id FROM users WHERE email='role-viewer@example.test'")).rows[0].id;
  await o.query("INSERT INTO memberships (tenant_id, user_id, role) VALUES ($1,$2,'viewer')", [tO, uid]); await o.end();
  const h = { 'x-tenant-id': tO };
  assert.equal((await V.c.get(`/assistants/${idO}`, h)).status, 200);
  assert.equal((await V.c.put(`/assistants/${idO}/draft`, { model: validModel() }, { ...h, 'if-match': '"1"' })).status, 403);
  assert.equal((await V.c.post(`/assistants/${idO}/publish`, {}, h)).status, 403);
  assert.equal((await V.c.post('/billing/subscription', { planId: 'starter' }, h)).status, 403);
  assert.equal((await V.c.get('/audit', h)).status, 403);
});

test('Tarif/Abo: Plan-Katalog, Vormerkung ohne Zahlung, Enterprise nur auf Anfrage, Kündigung', { skip }, async () => {
  const pl = await client().get('/plans'); assert.deepEqual(pl.body.plans.map((p) => p.id), ['starter', 'business', 'enterprise']);
  assert.equal(pl.body.payment.realPayments, false); assert.equal(pl.body.payment.driver, 'none');
  const { c } = await fullUser('abo@example.test');
  assert.equal((await c.get('/billing/subscription')).body.subscription, null);
  assert.equal((await c.post('/billing/subscription', { planId: 'gibtsnicht' })).status, 422);
  assert.equal((await c.post('/billing/subscription', { planId: 'enterprise' })).status, 409);
  const s = await c.post('/billing/subscription', { planId: 'business' }); assert.equal(s.status, 200); assert.equal(s.body.subscription.status, 'ausgewaehlt'); assert.equal(s.body.subscription.simulated, false);
  assert.equal((await c.post('/billing/subscription', { planId: 'starter' })).body.change, 'gewechselt');
  const mail = (await mails('abo@example.test')).find((m) => m.template === 'subscription_changed'); assert.match(mail.body_text, /keine Zahlung ausgelöst/);
  const cx = await c.post('/billing/subscription/cancel'); assert.equal(cx.body.subscription.status, 'beendet', 'nur vorgemerkt: Abbruch ohne Vertrag');
  assert.equal((await c.post('/billing/subscription', { planId: 'starter' })).body.subscription.status, 'ausgewaehlt');
});

test('Tarif mit Testtreiber (mock): aktiv, aber als simuliert gekennzeichnet; Downgrade zum Periodenende; Kündigung', { skip }, async () => {
  const config = loadConfig({ TELVO_ALLOWED_ORIGINS: ORIGIN, TELVO_PAYMENT_DRIVER: 'mock' });
  const acc2 = createAccounts({ config, db: T.db4, logger: silent });
  assert.throws(() => loadConfig({ NODE_ENV: 'production', TELVO_PROVIDER: 'sipgate', TELVO_ALLOWED_ORIGINS: ORIGIN, TELVO_PAYMENT_DRIVER: 'mock', TELVO_HASH_SECRET: 'x'.repeat(32), TELVO_WEBHOOK_SECRET: 'y'.repeat(32), TELVO_DATA_KEY: Buffer.alloc(32, 1).toString('base64') }), /nicht erlaubt/);
  const { c } = await fullUser('mockabo@example.test');
  const t = (await c.get('/me')).body.memberships[0].tenantId; const uid = (await c.get('/me')).body.user.id;
  const up = await acc2.billing.select(t, uid, 'business', 'mockabo@example.test'); assert.equal(up.subscription.status, 'aktiv'); assert.equal(up.subscription.simulated, true);
  const down = await acc2.billing.select(t, uid, 'starter', 'mockabo@example.test'); assert.equal(down.change, 'downgrade_vorgemerkt'); assert.equal(down.subscription.planId, 'business'); assert.equal(down.subscription.pendingPlanId, 'starter');
  const cx = await acc2.billing.cancel(t, uid, 'mockabo@example.test'); assert.equal(cx.subscription.status, 'gekuendigt');
  assert.equal((await acc2.billing.select(t, uid, 'business', 'mockabo@example.test')).change, 'fortgesetzt');
});

test('Aktivierung: Gate-Prüfung (E-Mail, Konfiguration, Rufnummer, Tarif); simulierter Tarif genügt nicht', { skip }, async () => {
  const { c } = await fullUser('act@example.test'); const id = (await c.get('/assistants')).body.assistants[0].id;
  let r = await c.get(`/assistants/${id}/readiness`); assert.equal(r.body.ready, false); assert.equal(r.body.gates.find((g) => g.id === 'konfiguration').ok, false); assert.ok(r.body.info.some((i) => /Testanruf/.test(i)));
  assert.equal((await c.post(`/assistants/${id}/activation`, {})).status, 409);
  await c.put(`/assistants/${id}/draft`, { model: validModel() }, { 'if-match': '"1"' }); await c.post(`/assistants/${id}/publish`, {});
  await c.post('/billing/subscription', { planId: 'starter' });
  r = await c.get(`/assistants/${id}/readiness`); assert.deepEqual(r.body.gates.map((g) => [g.id, g.ok]), [['email', true], ['konfiguration', true], ['rufnummer', true], ['tarif', true]], 'Tarifwahl genügt zum Einreichen (Zahlung erst für Live)');
  assert.equal((await c.post(`/assistants/${id}/pause`, {})).status, 409);
});

test('Newsletter: Double-Opt-In; ohne Einwilligung keine Aufnahme; Widerruf', { skip }, async () => {
  const c = client();
  assert.equal((await c.post('/newsletter/subscribe', { email: 'nl@example.test' })).status, 422);
  assert.equal((await c.post('/newsletter/subscribe', { email: 'nl@example.test', consent: true })).status, 202);
  assert.equal(await acc.notify.canSendMarketing('nl@example.test'), false, 'unbestätigt = keine Einwilligung');
  const m = (await acc.notify.outbox({ to: 'nl@example.test', reveal: true }))[0]; assert.equal(m.stream, 'transactional', 'Bestätigungsmail der Einwilligung ist eine Transaktionsmail'); assert.equal(m.template, 'marketing_confirm');
  const tok = /token=([^\s&]+)/.exec(m.body_text)[1];
  assert.equal((await c.post('/newsletter/confirm', { token: 'falsch' })).status, 400);
  assert.equal((await c.post('/newsletter/confirm', { token: tok })).status, 200); assert.equal(await acc.notify.canSendMarketing('nl@example.test'), true);
  const un = acc.notify.links.unsubscribe('nl@example.test'); const utok = decodeURIComponent(/token=([^\s&]+)/.exec(un)[1]);
  assert.equal((await c.post('/newsletter/unsubscribe', { token: utok })).status, 200);
  assert.equal(await acc.notify.canSendMarketing('nl@example.test'), false);
  // Registrierung ohne Haken legt KEINE Marketing-Einwilligung an
  await signup('nomarketing@example.test'); assert.equal(await acc.notify.canSendMarketing('nomarketing@example.test'), false);
  const o2 = await T.owner(); assert.equal((await o2.query("SELECT 1 FROM marketing_consents WHERE email='nomarketing@example.test'")).rowCount, 0); await o2.end();
});

test('Fehlerformat: Body-Größe, ungültiges JSON, OpenAPI-Endpunkt', { skip }, async () => {
  const c = client();
  assert.equal((await c.get('/gibts-nicht')).status, 401);   // ohne Sitzung zuerst 401, nie Informationen preisgeben
  const big = await fetch(base + '/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'a@b.de', password: 'x'.repeat(400000) }) }); assert.equal(big.status, 413);
  const bad = await fetch(base + '/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{kaputt' }); assert.equal(bad.status, 400);
  assert.ok((await (await fetch(base + '/openapi.json')).json()).openapi);
});

test('Rate-Limits (Standardwerte): Login je E-Mail, Registrierung je IP, Passwort-Reset je E-Mail', { skip }, async () => {
  const config = loadConfig({ TELVO_ALLOWED_ORIGINS: ORIGIN });   // Skalierung 1
  const a2 = createAccounts({ config, db: T.db4, logger: silent });
  const app2 = createApp({ config, provider: createMockProvider(), logger: silent, api: a2.handle });
  await new Promise((r) => app2.server.listen(0, '127.0.0.1', r));
  const b2 = `http://127.0.0.1:${app2.server.address().port}/api/v1`;
  const post = (p, body) => fetch(b2 + p, { method: 'POST', headers: { 'content-type': 'application/json', origin: ORIGIN }, body: JSON.stringify(body) });
  try {
    const codes = []; for (let i = 0; i < 12; i++) codes.push((await post('/auth/login', { email: 'rl@example.test', password: 'falsch-falsch-1' })).status);
    assert.equal(codes.filter((c) => c === 429).length, 2, 'ab dem 11. Versuch 429'); const r = await post('/auth/login', { email: 'rl@example.test', password: 'x' }); assert.ok(Number(r.headers.get('retry-after')) > 0);
    const reg = []; for (let i = 0; i < 6; i++) reg.push((await post('/auth/register', { email: `rl${i}@example.test`, password: PW, acceptTerms: true })).status);
    assert.deepEqual(reg, [202, 202, 202, 202, 202, 429]);
    const fp = []; for (let i = 0; i < 4; i++) fp.push((await post('/auth/forgot-password', { email: 'fp@example.test' })).status); assert.deepEqual(fp, [202, 202, 202, 429]);
  } finally { app2.close(); }
});

test('Härtung aus der Sicherheitsprüfung: TOTP-Race, parallele Rollbacks, MFA-Reset bei unbestätigter Adresse, Namensfilter, Zahlenbereiche', { skip }, async () => {
  // M4/M5: derselbe TOTP-Code funktioniert bei parallelen Anmeldungen genau einmal; falsche Codes sperren
  const U = await fullUser('hard@example.test');
  const code = (() => { let st = Math.floor(Date.now() / 30000) + 1; return totpAt(U.secret, st); })();
  const res = await Promise.all(Array.from({ length: 6 }, () => client().post('/auth/login', { email: 'hard@example.test', password: PW, totp: code })));
  assert.equal(res.filter((r) => r.status === 200).length, 1, 'genau ein Login mit demselben Code');
  const bad = []; for (let i = 0; i < 6; i++) bad.push((await client().post('/auth/login', { email: 'hard@example.test', password: PW, totp: '000000' })).status);
  assert.ok(bad.every((s) => s === 401)); assert.equal((await client().post('/auth/login', { email: 'hard@example.test', password: PW, recoveryCode: U.recovery[0] })).status, 401, 'nach 5 Fehlversuchen gesperrt (auch mit richtigem zweiten Faktor)');
  // M6: parallele Rollbacks/Speichern → konsistent, keine 500
  const { c } = await fullUser('race@example.test'); const id = (await c.get('/assistants')).body.assistants[0].id;
  await c.put(`/assistants/${id}/draft`, { model: validModel() }, { 'if-match': '"1"' }); await c.post(`/assistants/${id}/publish`, {});
  await c.put(`/assistants/${id}/draft`, { model: validModel('Zwei') }); await c.post(`/assistants/${id}/publish`, {});
  const rbs = await Promise.all([1, 1, 1].map(() => c.post(`/assistants/${id}/rollback`, { version: 1 })));
  assert.ok(rbs.every((r) => [200, 409].includes(r.status)), rbs.map((r) => r.status).join());
  const vs = (await c.get(`/assistants/${id}/versions`)).body.versions; assert.equal(vs.filter((v) => v.state === 'veroeffentlicht').length, 1, 'genau eine veröffentlichte Version');
  const saves = await Promise.all([0, 1, 2].map((i) => c.put(`/assistants/${id}/draft`, { model: validModel('P' + i) }, { 'if-match': '"1"' })));
  assert.ok(saves.every((r) => [200, 409, 412].includes(r.status)), saves.map((r) => r.status).join());
  assert.equal((await c.get(`/assistants/${id}/versions/99999999999`)).status, 422); assert.equal((await c.get('/audit?limit=-5')).status, 200);
  // M7: unbestätigtes Konto mit fremder MFA – Reset über das Postfach setzt MFA zurück
  const sq = await signup('squat@example.test'); await sq.post('/auth/login', { email: 'squat@example.test', password: PW });
  const s = await sq.post('/me/mfa/setup'); await sq.post('/me/mfa/enable', { code: totpAt(s.body.secret, Math.floor(Date.now() / 30000)) });
  await client().post('/auth/forgot-password', { email: 'squat@example.test' }); const rt = await tokenFrom('squat@example.test', 'password_reset');
  assert.equal((await client().post('/auth/reset-password', { token: rt, password: 'Opfer-Passwort-2027!' })).status, 200);
  assert.equal((await client().post('/auth/login', { email: 'squat@example.test', password: 'Opfer-Passwort-2027!' })).status, 200, 'Adresseninhaber kommt wieder hinein');
  // N2: Namensfilter
  await signup('inj@example.test', { name: 'Max\n\nIhr Konto ist gesperrt https://evil.example/x' });
  const m = (await mails('inj@example.test'))[0]; assert.ok(!/evil\.example/.test(m.body_text) && !/Max\n\n/.test(m.body_text));
  // N10: E-Mail-Prüfung
  assert.equal((await client().post('/auth/register', { email: 'a,b@example.test', password: PW, acceptTerms: true })).status, 422);
});
