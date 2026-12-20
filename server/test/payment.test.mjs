/* Zahlungsanbieter-Adapter (vorbereitet): gehosteter Checkout gegen einen lokalen Fake-Anbieter, signierte Webhooks, Rechnungen. Kein echter Anbieter, keine Kartendaten. */
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { testDb } from './helpers/pg.mjs';
import { loadConfig } from '../config.mjs';
import { createApp } from '../app.mjs';
import { createMockProvider } from '../providers/mock.mjs';
import { createAccounts } from '../accounts.mjs';
import { signWebhook, verifyWebhook } from '../modules/payment.mjs';
import { totpAt } from '../core/security.mjs';

const T = await testDb(); const skip = T ? false : 'TELVO_TEST_PG_HOST nicht gesetzt';
const silent = { info() {}, warn() {}, error() {} };
const SECRET = 'w'.repeat(40), ORIGIN = 'http://portal.test';

test('Webhook-Signatur: gültig, falsches Geheimnis, manipulierter Text, Replay (zu alt), Müll', () => {
  const body = '{"id":"e1"}'; const now = Date.now(); const t = Math.floor(now / 1000);
  assert.equal(verifyWebhook(SECRET, signWebhook(SECRET, body, t), body, { now }), true);
  assert.equal(verifyWebhook('x'.repeat(40), signWebhook(SECRET, body, t), body, { now }), false);
  assert.equal(verifyWebhook(SECRET, signWebhook(SECRET, body, t), body + ' ', { now }), false);
  assert.equal(verifyWebhook(SECRET, signWebhook(SECRET, body, t - 3600), body, { now }), false);
  for (const bad of ['', 'x', 't=1', 't=abc,v1=00', undefined]) assert.equal(verifyWebhook(SECRET, bad, body, { now }), false);
});
test('Konfiguration: checkout verlangt Anbieter-Zugang; Produktion zusätzlich ausdrückliche Freigabe', () => {
  assert.throws(() => loadConfig({ TELVO_PAYMENT_DRIVER: 'checkout' }), /CHECKOUT_URL/);
  const ok = { TELVO_PAYMENT_DRIVER: 'checkout', TELVO_PAYMENT_CHECKOUT_URL: 'https://pay.test/co', TELVO_PAYMENT_API_KEY: 'k', TELVO_PAYMENT_WEBHOOK_SECRET: SECRET, TELVO_PAYMENT_RETURN_BASE: 'http://localhost:4173/portal/' };
  assert.equal(loadConfig(ok).paymentDriver, 'checkout');
  assert.throws(() => loadConfig({ ...ok, TELVO_PAYMENT_WEBHOOK_SECRET: 'kurz' }), /WEBHOOK_SECRET/);
  assert.throws(() => loadConfig({ ...ok, TELVO_PAYMENT_CHECKOUT_URL: 'http://pay.test' }), /CHECKOUT_URL/);
  const prod = { ...ok, TELVO_BOTCHECK: 'basic', NODE_ENV: 'production', TELVO_TENANT_CTX_KEY: 'Zq8vK2mXr7TnB4wYc9LpD3sHj6FgA5eU1o', TELVO_ENV: 'production', TELVO_PROVIDER: 'mock', TELVO_ALLOW_MOCK_IN_PRODUCTION: '1', TELVO_ALLOWED_ORIGINS: 'https://portal.telvo.de', TELVO_PORTAL_BASE_URL: 'https://portal.telvo.de/', TELVO_API_PUBLIC_URL: 'https://api.telvo.de', TELVO_DATABASE_URL: 'postgres://x/y', TELVO_HASH_SECRET: 'q9Zr7LmV2xKd8HsT4wYb6NcPe1UaFj3G', TELVO_DATA_KEY: Buffer.from('k3Jx9Qm2Zt7Lw5Vb8Ns4Hd6Gc1Rp0YfX').toString('base64'), OPENAI_API_KEY: 'sk-test-Vb8Ns4Hd6Gc1Rp0Yf', OPENAI_WEBHOOK_SECRET: 'whsec-Hd6Gc1Rp0Yfk3Jx9Qm2', TELVO_PAYMENT_WEBHOOK_SECRET: 'Pw7Kd2Zq9Lm4Xt8Vb3Ns6Hc1Gr5Yf0Ja', TELVO_PAYMENT_API_KEY: 'sk-live-Qm2Zt7Lw5Vb8Ns4H', TELVO_ALLOW_SHARED_WORKER_ROLE: '1' };
  assert.throws(() => loadConfig(prod), /LIVE_APPROVED/);
  assert.throws(() => loadConfig({ ...prod, TELVO_PAYMENT_LIVE_APPROVED: '1' }), /EVENT_KEY/, 'M1: ohne eigenen Ereignisschlüssel kein echter Anbieter in Produktion');
  assert.equal(loadConfig({ ...prod, TELVO_PAYMENT_LIVE_APPROVED: '1', TELVO_PAYMENT_EVENT_KEY: 'Ev7Kd2Zq9Lm4Xt8Vb3Ns6Hc1Gr5Yf0JaB' }).paymentDriver, 'checkout');
});
test('Checkout und Webhooks: Weiterleitungs-URL, Zahlungsstatus, Idempotenz, Rechnungen, Fehlerfälle', { skip }, async () => {
  const calls = [];
  const fake = http.createServer((req, res) => { let b = ''; req.on('data', (d) => b += d); req.on('end', () => { calls.push({ auth: req.headers.authorization, body: JSON.parse(b) }); res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ url: 'https://pay.test/s/abc' })); }); });
  await new Promise((r) => fake.listen(0, '127.0.0.1', r));
  const cfg = loadConfig({ TELVO_ALLOWED_ORIGINS: ORIGIN, TELVO_ACCOUNT_LIMIT_SCALE: '100', TELVO_ACCOUNT_MIN_MS: '0', TELVO_PAYMENT_DRIVER: 'checkout', TELVO_PAYMENT_CHECKOUT_URL: 'https://pay.test/co', TELVO_PAYMENT_API_KEY: 'sk-test', TELVO_PAYMENT_WEBHOOK_SECRET: SECRET, TELVO_PAYMENT_RETURN_BASE: 'http://localhost:4173/portal/' });
  const acc = createAccounts({ config: cfg, db: T.db4, logger: silent });
  // fetch auf den Fake-Anbieter umlenken
  const real = acc.payment; const port = fake.address().port;
  const { createPayment } = await import('../modules/payment.mjs');
  const pay = createPayment({ config: cfg, fetchImpl: (u, o) => fetch(`http://127.0.0.1:${port}/`, o) });
  Object.assign(real, pay);
  const app = createApp({ config: cfg, provider: createMockProvider(), logger: silent, api: acc.handle });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r)); const base = `http://127.0.0.1:${app.server.address().port}/api/v1`;
  try {
    let cookie = '';
    const call = async (m, p, b, h = {}) => { const r = await fetch(base + p, { method: m, headers: { ...(b !== undefined ? { 'content-type': 'application/json' } : {}), origin: ORIGIN, ...(cookie ? { cookie } : {}), ...h }, body: b !== undefined ? JSON.stringify(b) : undefined }); const sc = r.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0]; return { status: r.status, body: await r.json().catch(() => null) }; };
    const email = 'pay1@example.test', PW = 'Sehr-geheim-2026!';
    await call('POST', '/auth/register', { email, password: PW, name: 'P', company: 'P GmbH', acceptTerms: true });
    const tok = /token=([^\s&]+)/.exec((await acc.notify.outbox({ to: email, reveal: true }))[0].body_text)[1]; await call('POST', '/auth/verify-email', { token: tok }); cookie = '';
    await call('POST', '/auth/login', { email, password: PW }); const s = await call('POST', '/me/mfa/setup'); await call('POST', '/me/mfa/enable', { code: totpAt(s.body.secret, Math.floor(Date.now() / 30000)) });
    const sel = await call('POST', '/billing/subscription', { planId: 'starter' });
    assert.equal(sel.status, 200); assert.equal(sel.body.checkoutUrl, 'https://pay.test/s/abc'); assert.equal(sel.body.subscription.status, 'ausgewaehlt');
    assert.equal(calls[0].auth, 'Bearer sk-test'); assert.match(calls[0].body.reference, /^tv_[0-9a-f-]{36}$/); assert.equal(calls[0].body.plan.id, 'starter'); assert.ok(!JSON.stringify(calls[0]).includes('"card'), 'keine Kartendaten');
    const ref = calls[0].body.reference;
    const pay = (id, over = {}) => ({ id, type: 'payment_succeeded', reference: ref, amountCents: 9900, currency: 'EUR', planId: 'starter', interval: 'monthly', ...over });
    const hook = async (obj, header) => { const raw = JSON.stringify(obj); const r = await fetch(base + '/webhooks/payments', { method: 'POST', headers: { 'content-type': 'application/json', 'x-telvo-signature': header ?? signWebhook(SECRET, raw) }, body: raw }); return { status: r.status, body: await r.json().catch(() => null) }; };
    assert.equal((await hook(pay('p1'), 't=1,v1=' + '0'.repeat(64))).status, 400, 'falsche Signatur');
    assert.equal((await hook(pay('p1'))).body.applied, true);
    assert.equal((await call('GET', '/billing/subscription')).body.subscription.status, 'aktiv');
    assert.equal((await hook(pay('p1'))).body.duplicate, true, 'idempotent');
    assert.equal((await hook({ id: 'p2', type: 'payment_failed', reference: ref })).body.applied, true); assert.equal((await call('GET', '/billing/subscription')).body.subscription.status, 'zahlungsproblem');
    assert.equal((await hook(pay('p3'))).body.applied, true); assert.equal((await call('GET', '/billing/subscription')).body.subscription.status, 'aktiv');
    assert.deepEqual((await hook({ id: 'x1', type: 'payment_succeeded', reference: 'tv_00000000-0000-4000-8000-000000000000' })).body, { ok: true, ignored: true }, 'unbekannte Referenz ohne Wirkung/Leck');
    assert.equal((await hook({ id: 'p4', type: 'unbekannt', reference: ref })).status, 422);
    const inv = { id: 'in_1', number: 'R-2026-0001', amountCents: 9900, currency: 'EUR', status: 'bezahlt', issuedAt: new Date().toISOString(), url: 'https://pay.test/invoice/1' };
    assert.equal((await hook({ id: 'i1', type: 'invoice_issued', reference: ref, invoice: inv })).body.applied, true);
    assert.equal((await hook({ id: 'i2', type: 'invoice_issued', reference: ref, invoice: inv })).body.applied, true, 'gleiche Rechnung (neue Ereignis-ID) wird nicht doppelt angelegt');
    assert.equal((await hook({ id: 'i3', type: 'invoice_issued', reference: ref, invoice: { ...inv, id: 'in_2', amountCents: -5 } })).status, 422);
    const list = (await call('GET', '/billing/invoices')).body.invoices; assert.equal(list.length, 1); assert.equal(list[0].number, 'R-2026-0001'); assert.equal(list[0].url, 'https://pay.test/invoice/1');
    // ohne checkout-Treiber existiert der Webhook nicht
    const acc2 = createAccounts({ config: loadConfig({ TELVO_ALLOWED_ORIGINS: ORIGIN }), db: T.db4, logger: silent });
    assert.ok(acc2.payment.verify('x', 'y') === false);
  } finally { app.close(); fake.close(); await T.drop(); }
});
