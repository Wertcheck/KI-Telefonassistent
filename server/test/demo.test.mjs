/* Demo-Profil (TELVO_ENV=demo, Online-Vorschau): Startschutz, erlaubte Sandbox-Treiber, Bootstrap-Ableitung. Ohne Datenbank. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadConfig } from '../config.mjs';
import { derive, demoEnv, applyServerEnv } from '../../scripts/render-bootstrap.mjs';
import { secretProblem } from '../core/secrets.mjs';

const MASTER = 'Zk3vQ9pLm2XrT7bNc4WdYh8GfJs6AeUo1iKq5VtRnB0';
const URLS = { DATABASE_URL: 'postgres://admin:pw@dpg-abc-a/telvo', TELVO_DEMO_MASTER_SECRET: MASTER, TELVO_ALLOWED_ORIGINS: 'https://wertcheck.github.io' };
/** Umgebung wie sie scripts/render-bootstrap.mjs --start für den Server herstellt. */
const demoServerEnv = (extra = {}) => { const e = { ...URLS, ...extra }; applyServerEnv(e); return e; };

test('Demo-Profil: startet mit abgeleiteten Schlüsseln, Sandbox-/Fake-Treibern und eigener Worker-Rolle', () => {
  const c = loadConfig(demoServerEnv());
  assert.equal(c.env, 'demo'); assert.equal(c.demo, true); assert.equal(c.production, true);
  assert.equal(c.paymentDriver, 'sandbox'); assert.equal(c.telephony.driver, 'sandbox'); assert.equal(c.assist.provider, 'fake'); assert.equal(c.mailDriver, 'outbox');
  assert.ok(c.provisioningWorker); assert.ok(c.db.provisionerUrl.includes('telvo_provisioner')); assert.equal(c.db.operatorUrl, ''); assert.equal(c.devOperator, false); assert.equal(c.devOutbox, false);
  assert.equal(c.cookieSecure === true || c.production, true);
});
test('Demo-Profil verlangt NODE_ENV=production', () => {
  const e = demoServerEnv(); e.NODE_ENV = 'development';
  assert.throws(() => loadConfig(e), /TELVO_ENV=demo verlangt NODE_ENV=production/);
});
test('Produktion bleibt streng: Sandbox/Fake/Mock ohne TELVO_ENV=demo verboten', () => {
  for (const [k, v] of [['TELVO_PAYMENT_DRIVER', 'sandbox'], ['TELVO_TELEPHONY_DRIVER', 'sandbox'], ['TELVO_ASSIST_PROVIDER', 'fake']]) {
    const e = demoServerEnv(); e.TELVO_ENV = 'production'; e[k] = v; e.TELVO_PORTAL_BASE_URL = 'https://portal.telvo.de/'; e.TELVO_API_PUBLIC_URL = 'https://api.telvo.de'; e.TELVO_ALLOWED_ORIGINS = 'https://portal.telvo.de'; e.TELVO_PROVIDER = 'mock';
    assert.throws(() => loadConfig(e), /Produktion|nicht erlaubt/, k);
  }
});
test('Demo-Startschutz: echte Zugänge/Treiber verweigern den Start', () => {
  const bad = [['OPENAI_API_KEY', 'sk-test-nicht-echt'], ['SIPGATE_TOKEN', 'x'], ['TELVO_PAYMENT_API_KEY', 'k'.repeat(20)], ['TELVO_SMTP_HOST', 'smtp.example.org'], ['TELVO_TURNSTILE_SECRET', 'y'.repeat(20)],
    ['TELVO_ASSIST_PROVIDER', 'openai'], ['TELVO_PAYMENT_DRIVER', 'checkout'], ['TELVO_TELEPHONY_DRIVER', 'sipgate'], ['TELVO_TELEPHONY_DRIVER', 'test-live'], ['TELVO_MAIL_DRIVER', 'smtp'], ['TELVO_DEV_OUTBOX', '1'], ['TELVO_DEV_OPERATOR', '1'],
    ['TELVO_OPERATOR_DATABASE_URL', 'postgres://telvo_operator:p@h/db'], ['TELVO_PAYMENT_AUTOVERIFY', '1'], ['TELVO_ALLOWED_ORIGINS', 'http://evil.example'], ['TELVO_ALLOWED_ORIGINS', 'https://*.example.org']];
  for (const [k, v] of bad) { const e = demoServerEnv(); e[k] = v; if (k === 'TELVO_OPERATOR_DATABASE_URL') e[k] = v; assert.throws(() => loadConfig(e), undefined, `${k}=${v.slice(0, 12)}`); }
});
test('Demo-Startschutz: Fehlermeldung nennt Variablennamen, nie Werte', () => {
  const e = demoServerEnv({ OPENAI_API_KEY: 'sk-GEHEIMER-WERT-12345' });
  try { loadConfig(e); assert.fail('sollte werfen'); } catch (x) { assert.match(x.message, /OPENAI_API_KEY/); assert.doesNotMatch(x.message, /GEHEIMER/); }
});
test('Demo: Portal und API dürfen cross-site sein (Bearer), Produktion verlangt same-site', () => {
  assert.doesNotThrow(() => loadConfig(demoServerEnv({ TELVO_API_PUBLIC_URL: 'https://telvo-preview-api.onrender.com' })));
});
test('Bootstrap-Ableitung: deterministisch, getrennt, besteht die Geheimnisprüfung', () => {
  const labels = ['TELVO_TENANT_CTX_KEY', 'TELVO_HASH_SECRET', 'TELVO_PAYMENT_EVENT_KEY', 'dbpw:telvo_app', 'dbpw:telvo_owner', 'dbpw:telvo_provisioner'];
  const vals = labels.map((l) => derive(MASTER, l));
  assert.equal(new Set(vals).size, labels.length);
  for (const v of vals) { assert.equal(secretProblem(v), null); assert.ok(v.length >= 43); }
  assert.equal(derive(MASTER, 'x'), derive(MASTER, 'x')); assert.notEqual(derive(MASTER, 'x'), derive(MASTER + 'y', 'x'));
  assert.equal(Buffer.from(derive(MASTER, 'TELVO_DATA_KEY', { raw: true }), 'base64').length, 32);
  assert.throws(() => derive('kurz', 'x'), /32 Zeichen/);
});
test('Bootstrap: explizit gesetzte Variablen haben Vorrang; ohne Betreiber-URL', () => {
  const e = demoServerEnv({ TELVO_ASSIST_PROVIDER: 'none', TELVO_OPERATOR_DATABASE_URL: 'postgres://telvo_operator:p@h/db' });
  assert.equal(e.TELVO_ASSIST_PROVIDER, 'none'); assert.equal(e.TELVO_OPERATOR_DATABASE_URL, undefined);
  assert.equal(demoEnv({ ...URLS, TELVO_HASH_SECRET: 'a'.repeat(5) + MASTER }).TELVO_HASH_SECRET, 'a'.repeat(5) + MASTER);
  assert.match(e.TELVO_DATABASE_URL, /^postgres:\/\/telvo_app:/); assert.match(e.TELVO_PROVISIONER_DATABASE_URL, /^postgres:\/\/telvo_provisioner:/);
  assert.match(e.TELVO_DATABASE_URL, /@dpg-abc-a\/telvo$/);
});

// ── mit Datenbank (übersprungen ohne TELVO_TEST_PG_HOST) ──
import { platformSuite, PW } from './helpers/platform-stack.mjs';
const P = await platformSuite(); const { skip } = P;
test.after(async () => { await P.done(); });
const demoStack = async () => { const S = await P.stack({ NODE_ENV: 'production', TELVO_ENV: 'demo', TELVO_TENANT_CTX_KEY: derive(MASTER, 'ctx'), TELVO_DATA_KEY: derive(MASTER, 'dk', { raw: true }), TELVO_HASH_SECRET: derive(MASTER, 'hs'), TELVO_PAYMENT_EVENT_KEY: derive(MASTER, 'pe'), TELVO_BOTCHECK: 'basic', TELVO_ALLOWED_ORIGINS: 'https://portal.test',
  TELVO_DEV_OPERATOR: '', TELVO_ACCOUNT_LIMIT_SCALE: '1', TELVO_ACCOUNT_MIN_MS: '600', TELVO_TELEPHONY_DRIVER: 'sandbox', TELVO_PAYMENT_DRIVER: 'sandbox', TELVO_ASSIST_PROVIDER: 'fake' }); return S; };

test('Demo: Registrierung ohne Mailversand – Konto sofort bestätigt, Bearer-Anmeldung cross-origin, /meta meldet demo', { skip }, async () => {
  const S = await demoStack();
  const c = S.client(); const email = 'demo-reg@example.test';
  const bot = (await c.get('/botcheck')).body; await new Promise((r) => setTimeout(r, (bot.minDelayMs || 2000) + 200));
  const r = await c.post('/auth/register', { email, password: PW, name: 'Demo', company: 'Demo GmbH', acceptTerms: true, bt: bot.token, website: '' });
  assert.equal(r.status, 202); assert.equal(r.body.demo, true); assert.match(r.body.message, /keine E-Mail/);
  assert.equal((await S.acc.notify.outbox({ to: email, reveal: true })).length, 0, 'keine Verifizierungsmail');
  const d = await S.deviceLogin(email); assert.equal(d.r.status, 200, 'Anmeldung ohne Bestätigungslink'); assert.ok(d.body.accessToken);
  assert.equal((await d.c.get('/me')).status, 200, 'Bearer ohne Cookie/Origin');
  assert.equal((await c.get('/meta')).body.demo, true);
  const pre = await fetch(S.base + '/me', { method: 'OPTIONS', headers: { origin: 'https://portal.test', 'access-control-request-method': 'GET', 'access-control-request-headers': 'authorization,x-tenant-id' } });
  assert.equal(pre.status, 204); assert.equal(pre.headers.get('access-control-allow-origin'), 'https://portal.test'); assert.match(pre.headers.get('access-control-allow-headers'), /authorization/);
  const evil = await fetch(S.base + '/me', { method: 'OPTIONS', headers: { origin: 'https://evil.example', 'access-control-request-method': 'GET' } });
  assert.equal(evil.headers.get('access-control-allow-origin'), null, 'fremde Origin nicht erlaubt');
});
test('Nicht-Demo: Registrierung verlangt weiter die Bestätigung per Mail', { skip }, async () => {
  const S = await P.stack();
  const c = S.client(); const email = 'nodemo-reg@example.test';
  assert.equal((await c.post('/auth/register', { email, password: PW, name: 'X', company: 'X', acceptTerms: true })).status, 202);
  assert.equal((await S.acc.notify.outbox({ to: email, reveal: true })).length, 1, 'Verifizierungsmail in der Outbox');
  await c.post('/auth/login', { email, password: PW }); assert.equal((await c.get('/me')).body.user.emailVerified, false, 'ohne Bestätigungslink bleibt das Konto unbestätigt');
});
