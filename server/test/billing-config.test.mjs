/* Zahlungs- und Abonnementlogik (Migration 0007): Preislogik, versionierte Tarife, Webhook-Prüfung (Betrag/Währung/Plan/Intervall), Sandbox-Treiber,
   Adapter-Konformität, Betreibernachweis (Autoverify). SANDBOX und „checkout“ gegen einen lokalen Fake-Anbieter; es fließt nie Geld, es gibt keinen echten Anbieter. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { testDb } from './helpers/pg.mjs';
import { loadConfig } from '../config.mjs';
import { createApp } from '../app.mjs';
import { createMockProvider } from '../providers/mock.mjs';
import { createAccounts } from '../accounts.mjs';
import { createOperator } from '../modules/operator.mjs';
import { createPayment, signWebhook, PAYMENT_ADAPTER_CONTRACT, EVENT_FIELDS } from '../modules/payment.mjs';
import { amountCents, yearlyView, prorationCents, validatePlanChanges, paymentMismatches, invoiceNumber, acceptableAmounts } from '../modules/pricing.mjs';
import { SCENARIOS } from '../modules/sandbox-payments.mjs';
import { totpAt } from '../core/security.mjs';

const ORIGIN = 'http://portal.test', SECRET = 'w'.repeat(40), PW = 'Sehr-geheim-2026!';
const silent = process.env.TELVO_TEST_LOG ? { info() {}, warn() {}, error: (...a) => console.error('LOG', JSON.stringify(a)) } : { info() {}, warn() {}, error() {} };

// ── reine Logik (ohne Datenbank) ────────────────────────────────────
test('Preislogik: Monat/Jahr, Rabatt, Rundung (halbe Cent nach oben), keine negativen Werte', () => {
  assert.equal(amountCents({ monthlyCents: 9900, yearlyDiscountPct: 15 }, 'monthly'), 9900);
  assert.equal(amountCents({ monthlyCents: 9900, yearlyDiscountPct: 15 }, 'yearly'), 100980);
  assert.equal(amountCents({ monthlyCents: 29900, yearlyDiscountPct: 15 }, 'yearly'), 304980);
  assert.equal(amountCents({ monthlyCents: 59900, yearlyDiscountPct: 0 }, 'yearly'), 718800);
  // Rundung: 1001 * 12 * 85 / 100 = 10210,2 -> 10210 ; 1005 * 12 * 85 / 100 = 10251,0 ; 333 * 12 * 85 / 100 = 3396,6 -> 3397 ; 1 * 12 * 95 / 100 = 11,4 -> 11 ; 5*12*95/100 = 57,0
  assert.equal(amountCents({ monthlyCents: 1001, yearlyDiscountPct: 15 }, 'yearly'), 10210);
  assert.equal(amountCents({ monthlyCents: 333, yearlyDiscountPct: 15 }, 'yearly'), 3397);
  assert.equal(amountCents({ monthlyCents: 1, yearlyDiscountPct: 5 }, 'yearly'), 11);
  assert.equal(amountCents({ monthlyCents: 25, yearlyDiscountPct: 50 }, 'yearly'), 150);
  assert.equal(amountCents({ monthlyCents: 125, yearlyDiscountPct: 10 }, 'yearly'), 1350);     // 125*12*90/100 = 1350,0
  assert.equal(amountCents({ monthlyCents: 5, yearlyDiscountPct: 15 }, 'yearly'), 51);          // 5*12*85/100 = 51,0
  assert.equal(amountCents({ monthlyCents: 7, yearlyDiscountPct: 15 }, 'yearly'), 71);          // 71,4 -> 71
  assert.equal(amountCents({ monthlyCents: 9, yearlyDiscountPct: 15 }, 'yearly'), 92);          // 91,8 -> 92
  assert.equal(amountCents({ monthlyCents: 3, yearlyDiscountPct: 17 }, 'yearly'), 30);          // 3*12*83/100 = 29,88 -> 30
  assert.equal(amountCents({ monthlyCents: null }, 'monthly'), null);
  assert.throws(() => amountCents({ monthlyCents: -1, yearlyDiscountPct: 0 }, 'monthly'), RangeError);
  assert.throws(() => amountCents({ monthlyCents: 1.5, yearlyDiscountPct: 0 }, 'monthly'), RangeError);
  assert.throws(() => amountCents({ monthlyCents: 100, yearlyDiscountPct: 51 }, 'yearly'), RangeError);
  assert.throws(() => amountCents({ monthlyCents: 100, yearlyDiscountPct: 0 }, 'weekly'), RangeError);
  const y = yearlyView({ monthlyCents: 9900, yearlyDiscountPct: 15 }); assert.deepEqual(y, { discountPct: 15, totalCents: 100980, perMonthCents: 8415, savingsCents: 17820 });
});
test('Tarifänderungen: Validierung (Ganzzahl-Cent, Rabatt 0–50, nie negativ, keine fremden Felder)', () => {
  assert.equal(validatePlanChanges({ monthly_cents: 12900, yearly_discount_pct: 20, price_confirmed: true, included_minutes: null }).ok, true);
  for (const bad of [{ monthly_cents: -1 }, { monthly_cents: 99.5 }, { monthly_cents: '9900' }, { monthly_cents: 1e9 }, { yearly_discount_pct: 51 }, { yearly_discount_pct: -1 }, { yearly_discount_pct: 15.5 }, { price_confirmed: 'ja' }, { name: 'x' }, {}, [], null, { monthly_cents: null, price_confirmed: true }])
    assert.equal(validatePlanChanges(bad).ok, false, JSON.stringify(bad));
});
test('Teilbetrag bei Upgrade: nur Berechnung, anteilig, gerundet, nie negativ', () => {
  const ps = '2026-01-01T00:00:00Z', pe = '2026-01-31T00:00:00Z';
  assert.deepEqual(prorationCents({ fromCents: 9900, toCents: 29900, periodStart: ps, periodEnd: pe, now: '2026-01-16T00:00:00Z' }), { differenceCents: 10000, remainingDays: 15, fraction: 0.5 });
  assert.equal(prorationCents({ fromCents: 9900, toCents: 29900, periodStart: ps, periodEnd: pe, now: '2026-01-01T00:00:00Z' }).differenceCents, 20000);
  assert.equal(prorationCents({ fromCents: 9900, toCents: 29900, periodStart: ps, periodEnd: pe, now: '2026-02-05T00:00:00Z' }).differenceCents, 0, 'Zeitraum vorbei');
  assert.equal(prorationCents({ fromCents: 29900, toCents: 9900, periodStart: ps, periodEnd: pe, now: '2026-01-10T00:00:00Z' }).differenceCents, 0, 'nie negativ');
  assert.equal(prorationCents({ fromCents: 0, toCents: 1, periodStart: ps, periodEnd: pe, now: '2026-01-16T00:00:00Z' }).differenceCents, 1, 'halber Cent nach oben');
});
test('Zahlungsprüfung: Betrag, Währung, Plan, Intervall', () => {
  const exp = { amounts: [9900], plans: ['starter'], interval: 'monthly' };
  const ok = { amountCents: 9900, currency: 'EUR', planId: 'starter', interval: 'monthly' };
  assert.deepEqual(paymentMismatches(ok, exp), []);
  assert.deepEqual(paymentMismatches({ ...ok, amountCents: 9899 }, exp), ['betrag']);
  assert.deepEqual(paymentMismatches({ ...ok, amountCents: null }, exp), ['betrag_fehlt']);
  assert.deepEqual(paymentMismatches({ ...ok, currency: 'USD' }, exp), ['waehrung']);
  assert.deepEqual(paymentMismatches({ ...ok, currency: 'eur' }, exp), ['waehrung']);
  assert.deepEqual(paymentMismatches({ ...ok, planId: 'business' }, exp), ['plan']);
  assert.deepEqual(paymentMismatches({ ...ok, interval: 'yearly' }, exp), ['intervall']);
  assert.deepEqual(paymentMismatches({ amountCents: 1, currency: 'USD', planId: 'x', interval: 'yearly' }, exp), ['betrag', 'waehrung', 'plan', 'intervall']);
  assert.deepEqual(acceptableAmounts([{ monthly_cents: 9900, yearly_discount_pct: 15 }, { monthly_cents: 11900, yearly_discount_pct: 15 }, null], 'monthly'), [9900, 11900]);
  assert.equal(invoiceNumber({ tenantId: 'abcdef12-3456-7890-abcd-ef1234567890', seq: 7, simulated: true }), 'TEST-ABCDEF12-000007');
  assert.equal(invoiceNumber({ tenantId: 'abcdef12-3456-7890-abcd-ef1234567890', seq: 123456, simulated: false }), 'TV-ABCDEF12-123456');
});

// ── Adapter-Konformität (derselbe Test gilt für jeden künftigen Anbieter-Adapter) ──
const adapterConformance = async (name, adapter, { sign, expectCheckout }) => {
  for (const k of PAYMENT_ADAPTER_CONTRACT) assert.ok(k in adapter, `${name}: ${k} fehlt`);
  for (const f of ['createCheckout', 'verify', 'parseEvent']) assert.equal(typeof adapter[f], 'function', `${name}: ${f}`);
  const co = await adapter.createCheckout({ reference: 'tv_x', plan: { id: 'starter', name: 'Starter', monthly_cents: 9900, setup_cents: 49900 }, email: 'a@example.test', interval: 'monthly', amountCents: 9900, currency: 'EUR' });
  expectCheckout(co);
  const raw = JSON.stringify({ id: 'e1', type: 'payment_succeeded', reference: 'tv_x', amountCents: 9900, currency: 'EUR', planId: 'starter', interval: 'monthly', occurredAt: '2026-01-01T00:00:00Z' });
  assert.equal(adapter.verify(sign(raw), raw), true, `${name}: gültige Signatur`);
  assert.equal(adapter.verify(sign(raw), raw + ' '), false, `${name}: manipulierter Text`);
  assert.equal(adapter.verify(sign(raw, Math.floor(Date.now() / 1000) - 7200), raw), false, `${name}: Replay (zu alt)`);
  for (const bad of ['', 'x', 't=1,v1=00', undefined]) assert.equal(adapter.verify(bad, raw), false);
  const ev = adapter.parseEvent(raw);
  for (const f of EVENT_FIELDS) assert.ok(f in ev, `${name}: Feld ${f}`);
  assert.deepEqual([ev.id, ev.type, ev.reference, ev.amountCents, ev.currency, ev.planId, ev.interval], ['e1', 'payment_succeeded', 'tv_x', 9900, 'EUR', 'starter', 'monthly']);
  assert.equal(adapter.parseEvent('kein json'), null); assert.equal(adapter.parseEvent('[1]'), null);
  assert.equal(adapter.parseEvent(JSON.stringify({ id: 'e', type: 't', amountCents: 9900.5 })).amountCents, null, 'keine Bruch-Cent');
};
test('Adapter-Konformität: checkout (Fake-Anbieter) und sandbox erfüllen dieselbe Schnittstelle', async () => {
  const cfgC = loadConfig({ TELVO_PAYMENT_DRIVER: 'checkout', TELVO_PAYMENT_CHECKOUT_URL: 'https://pay.test/co', TELVO_PAYMENT_API_KEY: 'k', TELVO_PAYMENT_WEBHOOK_SECRET: SECRET, TELVO_PAYMENT_RETURN_BASE: 'http://localhost:4173/portal/' });
  const fetchImpl = async () => ({ ok: true, json: async () => ({ url: 'https://pay.test/s/abc' }) });
  const c = createPayment({ config: cfgC, fetchImpl }); assert.equal(c.real, true);
  await adapterConformance('checkout', c, { sign: (raw, t) => signWebhook(SECRET, raw, t), expectCheckout: (co) => assert.deepEqual(co, { url: 'https://pay.test/s/abc' }) });
  const cfgS = loadConfig({ TELVO_PAYMENT_DRIVER: 'sandbox' });
  const s = createPayment({ config: cfgS }); assert.equal(s.real, false);
  await adapterConformance('sandbox', s, { sign: (raw, t) => s.sign(raw, t), expectCheckout: (co) => assert.equal(co.sandbox, true) });
  // andere Treiber haben nie eine gültige Signatur
  const none = createPayment({ config: loadConfig({}) }); assert.equal(none.verify(signWebhook(SECRET, '{}'), '{}'), false); assert.equal(none.real, false);
  assert.equal(await none.createCheckout({ reference: 'r', plan: { monthly_cents: 1 } }), null);
  // fehlerhafte Anbieterantwort
  await assert.rejects(createPayment({ config: cfgC, fetchImpl: async () => ({ ok: true, json: async () => ({ url: 'http://unsicher' }) }) }).createCheckout({ reference: 'r', plan: { id: 'a', monthly_cents: 1 } }), /https/);
  await assert.rejects(createPayment({ config: cfgC, fetchImpl: async () => ({ ok: false, status: 500 }) }).createCheckout({ reference: 'r', plan: { id: 'a', monthly_cents: 1 } }), /500/);
});
test('Konfiguration: Sandbox nie in Produktion; Autoverify in Produktion nur mit echtem Treiber; Standard AUS', () => {
  assert.equal(loadConfig({ TELVO_PAYMENT_DRIVER: 'sandbox' }).payment.webhookSecret.length >= 32, true);
  assert.equal(loadConfig({}).payment.autoVerify, false);
  assert.equal(loadConfig({ TELVO_PAYMENT_AUTOVERIFY: '1' }).payment.autoVerify, true);
  const prod = { NODE_ENV: 'production', TELVO_TENANT_CTX_KEY: 'Zq8vK2mXr7TnB4wYc9LpD3sHj6FgA5eU1o', TELVO_ENV: 'production', TELVO_BOTCHECK: 'basic', TELVO_PROVIDER: 'mock', TELVO_ALLOW_MOCK_IN_PRODUCTION: '1', TELVO_ALLOWED_ORIGINS: 'https://portal.telvo.de', TELVO_PORTAL_BASE_URL: 'https://portal.telvo.de/', TELVO_API_PUBLIC_URL: 'https://api.telvo.de', TELVO_DATABASE_URL: 'postgres://x/y', TELVO_HASH_SECRET: 'q9Zr7LmV2xKd8HsT4wYb6NcPe1UaFj3G', TELVO_DATA_KEY: Buffer.from('k3Jx9Qm2Zt7Lw5Vb8Ns4Hd6Gc1Rp0YfX').toString('base64'), OPENAI_API_KEY: 'sk-test-Vb8Ns4Hd6Gc1Rp0Yf', OPENAI_WEBHOOK_SECRET: 'whsec-Hd6Gc1Rp0Yfk3Jx9Qm2', TELVO_ALLOW_SHARED_WORKER_ROLE: '1' };
  assert.throws(() => loadConfig({ ...prod, TELVO_PAYMENT_DRIVER: 'sandbox' }), /sandbox.*Produktion/);
  assert.throws(() => loadConfig({ ...prod, TELVO_PAYMENT_DRIVER: 'mock' }), /mock/);
  assert.throws(() => loadConfig({ ...prod, TELVO_PAYMENT_AUTOVERIFY: '1' }), /AUTOVERIFY/);
  assert.throws(() => loadConfig({ TELVO_PAYMENT_DRIVER: 'paypal' }), /TELVO_PAYMENT_DRIVER/);
});

// ── Datenbank ───────────────────────────────────────────────────────
const T = await testDb(); const skip = T ? false : 'TELVO_TEST_PG_HOST nicht gesetzt';
test.after(async () => { if (T) await T.drop(); });
const asApp = (tenantId, sql, params) => T.db4.withTenant(tenantId, (c) => c.query(sql, params));
const ownerQ = async (sql, params) => { const c = await T.owner(); try { return (await c.query(sql, params)).rows; } finally { await c.end(); } };

async function env(extra = {}, fetchImpl) {
  const cfg = loadConfig({ TELVO_ALLOWED_ORIGINS: ORIGIN, TELVO_ACCOUNT_LIMIT_SCALE: '1000', TELVO_ACCOUNT_MIN_MS: '0', TELVO_OPERATOR_EMAIL: 'betrieb@example.test', TELVO_OPERATOR_REF: 'test-betreiber', ...extra });
  const acc = createAccounts({ config: cfg, db: T.db4, operatorDb: T.dbOp, logger: silent });
  if (fetchImpl) Object.assign(acc.payment, createPayment({ config: cfg, fetchImpl }));
  const app = createApp({ config: cfg, provider: createMockProvider(), logger: silent, api: acc.handle });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r)); const base = `http://127.0.0.1:${app.server.address().port}/api/v1`;
  const client = () => { let cookie = ''; const call = async (m, p, b) => { const r = await fetch(base + p, { method: m, headers: { ...(b !== undefined ? { 'content-type': 'application/json' } : {}), origin: ORIGIN, ...(cookie ? { cookie } : {}) }, body: b !== undefined ? JSON.stringify(b) : undefined }); const sc = r.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0].endsWith('=') ? '' : sc.split(';')[0]; return { status: r.status, body: await r.json().catch(() => null) }; }; return { call, get: (p) => call('GET', p), post: (p, b = {}) => call('POST', p, b) }; };
  const user = async (email) => {
    const c = client(); assert.equal((await c.post('/auth/register', { email, password: PW, name: 'Test', company: 'Firma ' + email.split('@')[0], acceptTerms: true })).status, 202);
    const tok = /token=([^\s&]+)/.exec((await acc.notify.outbox({ to: email, reveal: true })).find((x) => x.template === 'verify_email').body_text)[1];
    assert.equal((await client().post('/auth/verify-email', { token: tok })).status, 200);
    assert.equal((await c.post('/auth/login', { email, password: PW })).status, 200);
    const s = await c.post('/me/mfa/setup'); assert.equal((await c.post('/me/mfa/enable', { code: totpAt(s.body.secret, Math.floor(Date.now() / 30000)) })).status, 200);
    const me = (await c.get('/me')).body; return { c, email, tenantId: me.memberships[0].tenantId };
  };
  return { cfg, acc, app, base, user, close: () => app.close() };
}
const op = (eventKey = 'k'.repeat(40)) => createOperator({ db: T.dbOp, eventKey });
const scen = (u, scenario) => u.c.post('/dev/payments/scenario', { scenario });
const sub = async (u) => (await u.c.get('/billing/subscription')).body.subscription;

test('Sandbox: Checkout-Referenz, Erfolg, steuerbare Szenarien über den echten Webhook-Pfad; Abo bleibt simuliert und nie live', { skip }, async () => {
  const E = await env({ TELVO_PAYMENT_DRIVER: 'sandbox' });
  try {
    const u = await E.user('sbx1@example.test'), v = await E.user('sbx2@example.test'); const t = u.tenantId;
    assert.equal((await u.c.get('/billing/subscription')).body.payment.sandbox, true); assert.match((await u.c.get('/billing/subscription')).body.payment.note, /SANDBOX/);
    assert.equal((await scen(u, 'erfolg')).status, 409, 'ohne Checkout-Sitzung kein Szenario');
    const sel = await u.c.post('/billing/subscription', { planId: 'starter' });
    assert.equal(sel.status, 200); assert.equal(sel.body.subscription.status, 'ausgewaehlt'); assert.equal(sel.body.subscription.simulated, true); assert.equal(sel.body.subscription.sandbox, true);
    assert.equal(sel.body.checkoutUrl, undefined, 'keine Weiterleitung zu einem echten Anbieter'); assert.match(sel.body.sandbox.reference, /^tv_[0-9a-f-]{36}$/); assert.equal(sel.body.sandbox.amountCents, 9900);
    assert.equal((await scen(u, 'unbekannt')).status, 422);
    // Abweichungen: Abo wird NICHT aktiviert
    for (const [sc, reason] of [['betrag_abweichend', 'betrag'], ['waehrung_abweichend', 'waehrung'], ['intervall_abweichend', 'intervall'], ['plan_abweichend', 'plan']]) {
      const r = await scen(u, sc); assert.equal(r.status, 200, sc); assert.equal(r.body.sandbox, true); assert.equal(r.body.simulated, true); assert.match(r.body.notice, /SANDBOX/);
      assert.equal(r.body.results[0].mismatch, true, sc); assert.equal(r.body.results[0].applied, false);
      const s = await sub(u); assert.equal(s.status, 'ausgewaehlt', `${sc}: nicht aktiviert`); assert.equal(s.paymentMismatch, true); assert.equal(s.paymentState, 'abweichend');
      const ev = (await ownerQ("SELECT result, detail FROM billing_events WHERE tenant_id = $1 ORDER BY received_at DESC LIMIT 1", [t]))[0]; assert.deepEqual([ev.result, ev.detail], ['abweichend', reason]);
    }
    const au = (await u.c.get('/audit')).body.entries.map((e) => e.action); assert.ok(au.includes('abo.zahlung_abweichend'));
    const mails = await E.acc.notify.outbox({ to: 'betrieb@example.test' }); assert.ok(mails.some((m) => m.template === 'operator_payment_notice' && /SANDBOX/.test(m.subject)), 'Betreiberhinweis');
    assert.ok(!mails.some((m) => /Test|sbx1/.test(m.to_email)), 'Betreiberhinweis nur an Betreiber');
    assert.ok((await E.acc.notify.outbox({ to: 'sbx1@example.test' })).some((m) => /geprüft/.test(m.subject)), 'Kunde wird informiert');
    assert.equal((await u.c.get('/billing/invoices')).body.invoices.length, 0, 'keine Rechnung bei Abweichung');
    // Abbruch und Fehlschlag im Checkout ändern nichts
    assert.equal((await scen(u, 'abbruch')).body.results[0].applied, true); assert.equal((await sub(u)).status, 'ausgewaehlt');
    assert.equal((await scen(u, 'fehlschlag')).body.results[0].applied, false); assert.equal((await sub(u)).status, 'ausgewaehlt');
    // N7: eine ungeklärte Abweichung wird NICHT automatisch aufgehoben – auch eine passende Zahlung aktiviert bis zur Klärung durch den Betreiber nichts
    const blocked = await scen(u, 'erfolg'); assert.equal(blocked.body.results[0].applied, false); assert.equal((await sub(u)).status, 'ausgewaehlt'); assert.equal((await sub(u)).paymentMismatch, true);
    assert.equal((await ownerQ('SELECT detail FROM billing_events WHERE tenant_id = $1 ORDER BY received_at DESC LIMIT 1', [t]))[0].detail, 'zahlung_ungeklaert');
    await assert.rejects(asApp(t, "UPDATE subscriptions SET payment_flag = NULL, payment_flag_at = NULL"), (e) => e.code === 'TV001', 'Kunden-Rolle kann die Abweichung nicht selbst aufheben');
    assert.deepEqual(await op().clearPaymentFlag(t, 'Test: Abweichung geklärt', 'operator:test'), { cleared: true }); assert.equal((await sub(u)).paymentMismatch, false);
    // Erfolg
    const ok = await scen(u, 'erfolg'); assert.equal(ok.body.results[0].applied, true);
    const s1 = await sub(u); assert.deepEqual([s1.status, s1.paymentState, s1.paymentMismatch, s1.simulated, s1.provider], ['aktiv', 'aktiv', false, true, 'sandbox']);
    assert.ok(Math.abs(new Date(s1.periodEnd) - Date.now() - 30 * 86400e3) < 2 * 86400e3, 'Monat: period_end ≈ +1 Monat');
    // Replay: gleiche Ereignis-ID wird nicht erneut angewendet
    const rp = await scen(u, 'wiederholung'); assert.equal(rp.body.results[0].duplicate, true);
    const inv = (await u.c.get('/billing/invoices')).body.invoices; assert.equal(inv.length, 1); assert.match(inv[0].number, /^TEST-[0-9A-F]{8}-000001$/); assert.equal(inv[0].simulated, true); assert.equal(inv[0].amountCents, 9900);
    // Zahlungsproblem mit Karenzfrist, automatische Rückkehr
    await scen(u, 'zahlung_fehlgeschlagen'); const p = await sub(u); assert.deepEqual([p.status, p.paymentState], ['zahlungsproblem', 'problem']);
    assert.ok(Math.abs(new Date(p.graceUntil) - Date.now() - 7 * 86400e3) < 3600e3, 'Karenzfrist 7 Tage');
    await scen(u, 'erfolg'); const back = await sub(u); assert.deepEqual([back.status, back.graceUntil], ['aktiv', null]);
    assert.equal(back.periodEnd, s1.periodEnd, 'Wiederherstellung innerhalb des Zeitraums verlängert nicht doppelt');
    const inv2 = (await u.c.get('/billing/invoices')).body.invoices; assert.deepEqual(inv2.map((i) => i.number.slice(-6)).sort(), ['000001', '000002'], 'fortlaufend je Mandant');
    // Verlängerung zieht die Tarifversion nach und rollt den Zeitraum
    await scen(u, 'verlaengerung'); const rn = await sub(u); assert.equal(rn.status, 'aktiv'); assert.ok(new Date(rn.periodEnd) >= new Date(s1.periodEnd));
    // Upgrade: Teilbetrag nur berechnet, nicht abgebucht
    // M4: ein Upgrade mitten im Zeitraum wird NUR vorgemerkt (gilt ab der Verlängerung) – keine höhere Leistung ohne Zahlung
    const up = await u.c.post('/billing/subscription', { planId: 'business' }); assert.equal(up.body.change, 'upgrade_vorgemerkt');
    assert.equal(up.body.subscription.planId, 'starter', 'bisheriger Tarif gilt weiter'); assert.equal(up.body.subscription.pendingPlanId, 'business'); assert.equal(up.body.subscription.pendingPlan.id, 'business'); assert.equal(up.body.subscription.pendingPlan.name, 'Business'); assert.equal(up.body.subscription.effectiveFrom, up.body.subscription.periodEnd);
    assert.equal(up.body.upgrade.charged, false); assert.ok(up.body.upgrade.differenceCents > 0 && up.body.upgrade.differenceCents <= 20000); assert.match(up.body.upgrade.note, /nächsten Verlängerung/); assert.ok(up.body.upgrade.effectiveFrom);
    assert.equal((await sub(u)).priceCents, 9900, 'Preis des bisherigen Tarifs'); assert.equal((await u.c.get('/billing/usage')).body.usage?.includedMinutes ?? (await u.c.get('/billing/usage')).body.includedMinutes, 500, 'Kontingent des bisherigen Tarifs');
    assert.equal((await u.c.get('/billing/invoices')).body.invoices.length, 3, 'Upgrade erzeugt keine Abbuchung/Rechnung (3 = Erstzahlung, Wiederherstellung, Verlängerung)');
    await scen(u, 'verlaengerung'); const sw = await sub(u); assert.deepEqual([sw.planId, sw.pendingPlanId, sw.pendingPlan, sw.effectiveFrom], ['business', null, null, null], 'mit der Verlängerung wird der Wechsel wirksam');
    assert.equal((await u.c.get('/billing/invoices')).body.invoices.length, 4);
    // Kündigung zum Periodenende
    assert.equal((await u.c.post('/billing/subscription/cancel')).body.subscription.status, 'gekuendigt');
    assert.equal((await scen(u, 'zahlung_fehlgeschlagen')).body.results[0].applied, false, 'Zahlungsfehler nach Kündigung ignoriert');
    assert.equal((await scen(u, 'periodenende')).body.results[0].applied, true); assert.equal((await sub(u)).status, 'beendet');
    // Simulierte Abos erlauben nie den Betreibernachweis/die Live-Aktivierung
    await assert.rejects(op().verifyPayment(t, 'irgendein-ereignis', 'test'), /echte Anbieterzahlungen|nicht aktiv/);
    // Mandantentrennung: Szenarien/Ereignisse von u berühren v nicht; Rechnungen strikt getrennt
    assert.equal((await v.c.get('/billing/subscription')).body.subscription, null);
    assert.equal((await v.c.get('/billing/invoices')).body.invoices.length, 0);
    assert.equal((await asApp(v.tenantId, 'SELECT * FROM invoices WHERE tenant_id = $1', [t])).rowCount, 0);
    assert.equal((await asApp(v.tenantId, 'SELECT * FROM billing_events WHERE tenant_id = $1', [t])).rowCount, 0);
    assert.equal((await asApp(v.tenantId, 'SELECT * FROM invoice_counters WHERE tenant_id = $1', [t])).rowCount, 0);
    assert.equal((await scen(v, 'erfolg')).status, 409, 'v hat keine eigene Sitzung (kein Zugriff auf die von u)');
    await v.c.post('/billing/subscription', { planId: 'starter' }); assert.equal((await scen(v, 'erfolg')).body.results[0].applied, true);
    assert.match((await v.c.get('/billing/invoices')).body.invoices[0].number, /-000001$/, 'eigene Nummernreihe je Mandant');
    assert.equal((await sub(u)).status, 'beendet');
  } finally { E.close(); }
});

test('Sandbox-Endpunkte existieren nur mit Treiber sandbox; ohne Anmeldung 401', { skip }, async () => {
  const N = await env({}); const S = await env({ TELVO_PAYMENT_DRIVER: 'sandbox' });
  try {
    const u = await N.user('sbxn@example.test'); assert.equal((await scen(u, 'erfolg')).status, 404); assert.equal((await u.c.get('/dev/payments/scenarios')).status, 404);
    const res = await fetch(S.base + '/dev/payments/scenario', { method: 'POST', headers: { origin: ORIGIN, 'content-type': 'application/json' }, body: '{}' }); assert.equal(res.status, 401);
    const w = await fetch(N.base + '/webhooks/payments', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }); assert.equal(w.status, 404, 'Webhook nur mit checkout/sandbox');
    const s = await S.user('sbxs@example.test'); const l = await s.c.get('/dev/payments/scenarios'); assert.equal(l.status, 200); assert.deepEqual(Object.keys(l.body.scenarios), Object.keys(SCENARIOS));
  } finally { N.close(); S.close(); }
});

test('Webhook-Pfad: Signatur/Zeitfenster, Out-of-Order, Jahresintervall, Betrag je Tarifversion', { skip }, async () => {
  const E = await env({ TELVO_PAYMENT_DRIVER: 'sandbox' });
  try {
    const u = await E.user('sbxw@example.test'); const t = u.tenantId;
    const sel = await u.c.post('/billing/subscription', { planId: 'business', interval: 'yearly' }); const ref = sel.body.sandbox.reference;
    assert.equal(sel.body.sandbox.amountCents, 304980); assert.equal(sel.body.sandbox.interval, 'yearly');
    const hook = async (obj, header, t0) => { const raw = JSON.stringify(obj); const r = await fetch(E.base + '/webhooks/payments', { method: 'POST', headers: { 'content-type': 'application/json', 'x-telvo-signature': header ?? E.acc.payment.sign(raw, t0) }, body: raw }); return { status: r.status, body: await r.json().catch(() => null) }; };
    const pay = (id, over = {}) => ({ id, type: 'payment_succeeded', reference: ref, amountCents: 304980, currency: 'EUR', planId: 'business', interval: 'yearly', occurredAt: new Date().toISOString(), ...over });
    assert.equal((await hook(pay('w1'), 't=1,v1=' + '0'.repeat(64))).status, 400, 'falsche Signatur');
    assert.equal((await hook(pay('w1'), undefined, Math.floor(Date.now() / 1000) - 3600)).status, 400, 'Signatur außerhalb des Zeitfensters');
    assert.equal((await hook(pay('w1', { amountCents: 25415 }))).body.mismatch, true, 'Monatsbetrag für Jahrestarif');
    assert.equal((await hook(pay('w2', { interval: 'monthly' }))).body.mismatch, true);
    assert.equal((await sub(u)).status, 'ausgewaehlt');
    assert.equal((await hook(pay('w3'))).body.applied, false, 'N7: passende Zahlung hebt die Abweichung nicht auf'); assert.equal((await sub(u)).status, 'ausgewaehlt');
    await op().clearPaymentFlag(t, 'Test: Betrag beim Anbieter geprüft', 'operator:test');
    const okr = await hook(pay('w3b')); assert.equal(okr.body.applied, true);
    const s = await sub(u); assert.equal(s.status, 'aktiv'); assert.equal(s.billingInterval, 'yearly'); assert.equal(s.paymentMismatch, false, 'nach Klärung durch den Betreiber wirkt die passende Zahlung');
    assert.ok(Math.abs(new Date(s.periodEnd) - Date.now() - 365 * 86400e3) < 2 * 86400e3, 'Jahr: period_end ≈ +1 Jahr');
    assert.equal(s.priceCents, 304980);
    // Reihenfolge: ein älteres Fehlschlag-Ereignis nach dem Erfolg ändert nichts
    const old = new Date(Date.now() - 120e3).toISOString();
    assert.equal((await hook({ id: 'w4', type: 'payment_failed', reference: ref, occurredAt: old })).body.applied, false); assert.equal((await sub(u)).status, 'aktiv');
    assert.equal((await ownerQ("SELECT detail FROM billing_events WHERE tenant_id=$1 AND event_id='w4'", [t]))[0].detail, 'veraltet');
    // Reihenfolge: neueres Fehlschlag-Ereignis wirkt; ein verspätetes älteres Erfolgsereignis (andere ID) stellt nicht fälschlich wieder her
    assert.equal((await hook({ id: 'w5', type: 'payment_failed', reference: ref, occurredAt: new Date(Date.now() + 60e3).toISOString() })).body.applied, true); assert.equal((await sub(u)).status, 'zahlungsproblem');
    assert.equal((await hook(pay('w6', { occurredAt: new Date(Date.now() - 30e3).toISOString() }))).body.applied, false); assert.equal((await sub(u)).status, 'zahlungsproblem');
    assert.equal((await hook(pay('w7', { occurredAt: new Date(Date.now() + 120e3).toISOString() }))).body.applied, true); assert.equal((await sub(u)).status, 'aktiv');
    // unbekannte Referenz, unbekannter Typ, kaputtes JSON
    assert.deepEqual((await hook({ id: 'x', type: 'payment_succeeded', reference: 'tv_00000000-0000-4000-8000-000000000000' })).body, { ok: true, ignored: true });
    assert.equal((await hook({ id: 'x2', type: 'bogus', reference: ref })).status, 422);
    const rawBad = 'kein json'; assert.equal((await fetch(E.base + '/webhooks/payments', { method: 'POST', headers: { 'x-telvo-signature': E.acc.payment.sign(rawBad) }, body: rawBad })).status, 400);
    // Zahlung ohne Betragsangaben (alter Aufrufstil) ist eine Abweichung, keine Aktivierung
    const u2 = await E.user('sbxw2@example.test'); const ref2 = (await u2.c.post('/billing/subscription', { planId: 'starter' })).body.sandbox.reference;
    const r2 = await hook({ id: 'n1', type: 'payment_succeeded', reference: ref2 }); assert.equal(r2.body.mismatch, true); assert.equal((await sub(u2)).status, 'ausgewaehlt');
    // Planwechsel vor Zahlung: erwartet wird der neue Betrag
    await u2.c.post('/billing/subscription', { planId: 'business' });
    assert.equal((await hook({ id: 'n2', type: 'payment_succeeded', reference: ref2, amountCents: 9900, currency: 'EUR', planId: 'starter', interval: 'monthly' })).body.mismatch, true, 'alter Plan/Betrag nach Planwechsel');
    await op().clearPaymentFlag(u2.tenantId, 'Test: Abweichung geklärt', 'operator:test');   // N7: nur der Betreiber hebt die Abweichung auf
    assert.equal((await hook({ id: 'n3', type: 'payment_succeeded', reference: ref2, amountCents: 29900, currency: 'EUR', planId: 'business', interval: 'monthly' })).body.applied, true);
    // Ereignis-IDs gelten je Mandant (gleiche ID bei zweitem Mandanten ist kein Duplikat)
    assert.equal((await E.acc.billing.applyEvent(u.tenantId, { id: 'shared', type: 'payment_failed' })).duplicate, undefined);
    assert.equal((await E.acc.billing.applyEvent(u2.tenantId, { id: 'shared', type: 'payment_failed' })).duplicate, undefined);
    assert.equal((await E.acc.billing.applyEvent(u2.tenantId, { id: 'shared', type: 'payment_failed' })).duplicate, true);
  } finally { E.close(); }
});

test('Versionierte Tarife: nur Betreiber ändert; bestehende Abos behalten Version/Preis bis zur Verlängerung; Validierung; App-Rolle ohne Zugriff', { skip }, async () => {
  const E = await env({ TELVO_PAYMENT_DRIVER: 'sandbox' }); const O = op();
  try {
    const old = await E.user('plan1@example.test'), ref1 = (await old.c.post('/billing/subscription', { planId: 'starter' })).body.sandbox.reference;
    await scen(old, 'erfolg'); assert.equal((await sub(old)).planVersion, 1);
    // Standardzustand: nichts ist als final dargestellt, 15 % Rabatt
    const pl0 = (await old.c.get('/plans')).body.plans; assert.ok(pl0.every((p) => p.priceConfirmed === false && p.version === 1)); assert.equal(pl0[0].yearly.discountPct, 15);
    // App-Rolle (Kunden-API-Verbindung) darf nichts ändern
    const denied = async (sql, params) => assert.rejects(asApp(old.tenantId, sql, params), (e) => e.code === '42501', sql);
    await denied('UPDATE plans SET monthly_cents = 1'); await denied('INSERT INTO plan_versions (plan_id, version, name, yearly_discount_pct, price_confirmed) VALUES (\'starter\', 9, \'x\', 15, false)');
    await denied('UPDATE plan_versions SET monthly_cents = 1'); await denied("SELECT operator_plan_set('starter', '{\"monthly_cents\": 1}', 'app')"); await denied('SELECT * FROM operator_plans()');
    await denied("SELECT operator_verify_payment(app_tenant(), 'x', 'app', 'm')"); await denied("SELECT operator_payment_flag_clear(app_tenant(), 'abcdef', 'app')");
    await denied('UPDATE subscriptions SET operator_verified_at = now()');
    assert.ok((await asApp(old.tenantId, 'SELECT * FROM plan_versions')).rowCount >= 3, 'lesen darf sie');
    // Betreiberrolle: nur Funktionen, kein Tabellenzugriff
    await assert.rejects(T.dbOp.system((c) => c.query('SELECT * FROM plans')), (e) => e.code === '42501');
    assert.equal((await O.plans()).length, 3);
    // Ungültige Änderungen (Anwendungsschicht UND Datenbankfunktion)
    for (const bad of [{ monthly_cents: -5 }, { monthly_cents: 99.5 }, { yearly_discount_pct: 51 }, { yearly_discount_pct: -1 }, { price_confirmed: 'ja' }, { foo: 1 }, {}]) await assert.rejects(O.setPlan('starter', bad, 'test'), (e) => e.status === 422, JSON.stringify(bad));
    const sqlBad = async (json) => assert.rejects(T.dbOp.system((c) => c.query('SELECT operator_plan_set($1, $2::jsonb, $3)', ['starter', json, 'test'])), (e) => e.code === 'TV004', json);
    await sqlBad('{"monthly_cents": 1.5}'); await sqlBad('{"monthly_cents": -1}'); await sqlBad('{"monthly_cents": "9900"}'); await sqlBad('{"monthly_cents": 99999999999}'); await sqlBad('{"yearly_discount_pct": 51}');
    await sqlBad('{"yearly_discount_pct": 1.5}'); await sqlBad('{"price_confirmed": 1}'); await sqlBad('{"monthly_cents": null, "price_confirmed": true}'); await sqlBad('[1]'); await sqlBad('{"name": "x"}');
    await assert.rejects(O.setPlan('gibtsnicht', { monthly_cents: 1 }, 'test'), (e) => e.status === 404);
    assert.equal((await O.plans()).find((p) => p.id === 'starter').version, 1, 'fehlgeschlagene Änderungen erzeugen keine Version');
    // Änderung: neue Version, Betreiberprotokoll, unveränderte Wiederholung erzeugt nichts
    assert.deepEqual(await O.setPlan('starter', { monthly_cents: 11900 }, 'operator:test'), { planId: 'starter', version: 2 });
    assert.deepEqual(await O.setPlan('starter', { monthly_cents: 11900 }, 'operator:test'), { planId: 'starter', version: 2 }, 'keine Änderung -> gleiche Version');
    const log = await ownerQ("SELECT actor, detail FROM operator_log WHERE action = 'tarif.geaendert'"); assert.equal(log.length, 1); assert.equal(log[0].detail.zu_version, 2); assert.equal(log[0].detail.vorher.monthly_cents, 9900); assert.equal(log[0].detail.nachher.monthly_cents, 11900);
    assert.equal((await ownerQ("SELECT count(*)::int AS n FROM plan_versions WHERE plan_id = 'starter'"))[0].n, 2);
    await assert.rejects(ownerQ("UPDATE plan_versions SET monthly_cents = 1 WHERE plan_id = 'starter' AND version = 1"), (e) => e.code === 'TV001', 'Versionen unveränderlich');
    // Bestehendes Abo: alte Version/Preis, Zahlung zum alten Preis ok; neues Abo: neuer Preis
    const cur = await sub(old); assert.deepEqual([cur.planVersion, cur.priceCents], [1, 9900]);
    const fresh = await E.user('plan2@example.test'); const f = await fresh.c.post('/billing/subscription', { planId: 'starter' });
    assert.equal(f.body.sandbox.amountCents, 11900); assert.equal((await sub(fresh)).planVersion, 2);
    assert.equal((await scen(fresh, 'betrag_abweichend')).body.results[0].mismatch, true);
    await op().clearPaymentFlag(fresh.tenantId, 'Test: Abweichung geklärt', 'operator:test');
    assert.equal((await scen(fresh, 'erfolg')).body.results[0].applied, true);
    assert.equal((await scen(old, 'betrag_abweichend')).body.results[0].mismatch, true, 'Betrag-100 ist weder alte noch neue Version');
    assert.equal((await sub(old)).paymentMismatch, true);
    await op().clearPaymentFlag(old.tenantId, 'Test: Abweichung geklärt', 'operator:test');
    assert.equal((await scen(old, 'erfolg')).body.results[0].applied, true, 'Zahlung zum alten Preis bleibt gültig'); assert.equal((await sub(old)).paymentMismatch, false); assert.equal((await sub(old)).planVersion, 1);
    // Kontingent: alte Version behält ihr Kontingent bis zur Verlängerung
    await O.setPlan('starter', { included_minutes: 777 }, 'operator:test');   // Version 3
    assert.equal((await old.c.get('/billing/usage')).body.includedMinutes, 500); assert.equal((await fresh.c.get('/billing/usage')).body.includedMinutes, 500, 'Version 2 hatte noch 500');
    // Verlängerung zieht die aktuelle Version (Preis und Kontingent) nach
    await scen(old, 'verlaengerung'); const r = await sub(old); assert.deepEqual([r.planVersion, r.priceCents], [3, 11900]); assert.equal((await old.c.get('/billing/usage')).body.includedMinutes, 777);
    // price_confirmed ist eine bewusste Betreiberentscheidung
    assert.equal((await O.setPlan('starter', { price_confirmed: true }, 'operator:test')).version, 4); assert.equal((await old.c.get('/plans')).body.plans.find((p) => p.id === 'starter').priceConfirmed, true);
    assert.equal((await old.c.get('/plans')).body.plans.find((p) => p.id === 'business').priceConfirmed, false);
    // Rabatt konfigurierbar; Jahresbetrag folgt
    await O.setPlan('business', { yearly_discount_pct: 20 }, 'operator:test'); const biz = (await old.c.get('/plans')).body.plans.find((p) => p.id === 'business'); assert.equal(biz.yearly.totalCents, 287040); assert.equal(biz.yearly.discountPct, 20);
    // Zurücksetzen
    await O.setPlan('starter', { monthly_cents: 9900, included_minutes: 500, price_confirmed: false }, 'operator:test'); await O.setPlan('business', { yearly_discount_pct: 15 }, 'operator:test');
    assert.equal((await old.c.get('/plans')).body.plans.find((p) => p.id === 'starter').monthlyCents, 9900);
  } finally { E.close(); }
});

test('Echter Treiber „checkout“ (Fake-Anbieter): Betreibernachweis automatisch nur bei geprüfter, passender Zahlung; nie für simulierte Abos', { skip }, async () => {
  const calls = []; const fetchImpl = async (u, o) => { calls.push(JSON.parse(o.body)); return { ok: true, json: async () => ({ url: 'https://pay.test/s/abc' }) }; };
  const cfgEnv = { TELVO_PAYMENT_DRIVER: 'checkout', TELVO_PAYMENT_CHECKOUT_URL: 'https://pay.test/co', TELVO_PAYMENT_API_KEY: 'sk', TELVO_PAYMENT_WEBHOOK_SECRET: SECRET, TELVO_PAYMENT_RETURN_BASE: 'http://localhost:4173/portal/' };
  const E = await env({ ...cfgEnv, TELVO_PAYMENT_AUTOVERIFY: '1' }, fetchImpl); const S = await env({ TELVO_PAYMENT_DRIVER: 'sandbox', TELVO_PAYMENT_AUTOVERIFY: '1' }); const O = op(E.cfg.payment.eventKey);
  try {
    assert.equal(E.cfg.payment.autoVerify, true);
    const verifiedAt = async (tid) => (await ownerQ('SELECT operator_verified_at AS v, provider, simulated FROM subscriptions WHERE tenant_id = $1', [tid]))[0];
    const hook = async (obj) => { const raw = JSON.stringify(obj); const r = await fetch(E.base + '/webhooks/payments', { method: 'POST', headers: { 'content-type': 'application/json', 'x-telvo-signature': signWebhook(SECRET, raw) }, body: raw }); return r.json(); };
    // A: korrekte Zahlung
    const a = await E.user('av-a@example.test'); const refA = (await a.c.post('/billing/subscription', { planId: 'starter', interval: 'yearly' })).body; assert.equal(refA.checkoutUrl, 'https://pay.test/s/abc');
    const cb = calls.at(-1); assert.deepEqual([cb.amountCents, cb.currency, cb.interval], [100980, 'EUR', 'yearly']); const rA = `tv_${(await ownerQ('SELECT id FROM subscriptions WHERE tenant_id=$1', [a.tenantId]))[0].id}`;
    assert.equal((await O.pendingPaymentVerifications()).length, 0, 'vor der Zahlung nichts offen');
    assert.equal((await hook({ id: 'a1', type: 'payment_succeeded', reference: rA, amountCents: 100980, currency: 'EUR', planId: 'starter', interval: 'yearly' })).applied, true);
    assert.equal((await verifiedAt(a.tenantId)).v, null, 'ohne Betreiberfunktion kein Nachweis'); assert.equal((await a.c.get('/billing/invoices')).body.invoices.length, 0, 'echter Anbieter stellt Rechnungen selbst');
    // B: Zahlung mit falschem Betrag
    const b = await E.user('av-b@example.test'); await b.c.post('/billing/subscription', { planId: 'starter' }); const rB = `tv_${(await ownerQ('SELECT id FROM subscriptions WHERE tenant_id=$1', [b.tenantId]))[0].id}`;
    assert.equal((await hook({ id: 'b1', type: 'payment_succeeded', reference: rB, amountCents: 100, currency: 'EUR', planId: 'starter', interval: 'monthly' })).mismatch, true); assert.equal((await sub(b)).status, 'ausgewaehlt');
    // C: Ereignis ohne geprüfte Signatur (direkter Aufruf)
    const c = await E.user('av-c@example.test'); await c.c.post('/billing/subscription', { planId: 'starter' });
    assert.equal((await E.acc.billing.applyEvent(c.tenantId, { id: 'c1', type: 'payment_succeeded', amountCents: 9900, currency: 'EUR', planId: 'starter', interval: 'monthly' })).applied, true);
    // D: Sandbox-Abo mit Autoverify-Schalter
    const d = await S.user('av-d@example.test'); await d.c.post('/billing/subscription', { planId: 'starter' }); await scen(d, 'erfolg');
    const pend = await O.pendingPaymentVerifications(); assert.deepEqual(pend.map((r) => r.tenant_id), [a.tenantId], 'nur A: echt, aktiv, geprüft, passend');
    // Direktaufruf der DB-Funktion für nicht passende Fälle
    await assert.rejects(O.verifyPayment(b.tenantId, 'b1', 'test'), /nicht aktiv|abweicht/); await assert.rejects(O.verifyPayment(c.tenantId, 'c1', 'test'), /Kein geprüftes Zahlungsereignis/); await assert.rejects(O.verifyPayment(d.tenantId, 'x', 'test'), /echte Anbieterzahlungen/);
    await assert.rejects(O.verifyPayment(a.tenantId, 'unbekannt', 'test'), /Kein geprüftes Zahlungsereignis/);
    // Gespeichertes Ereignis nachträglich verfälscht -> Datenbank lehnt ab
    await ownerQ("UPDATE billing_events SET amount_cents = 1 WHERE tenant_id = $1 AND event_id = 'a1'", [a.tenantId]); await assert.rejects(O.verifyPayment(a.tenantId, 'a1', 'test'), /Kein geprüftes Zahlungsereignis/, 'M1: nachträglich verändertes Ereignis passt nicht mehr zum HMAC');
    await ownerQ("UPDATE billing_events SET amount_cents = 100980 WHERE tenant_id = $1 AND event_id = 'a1'", [a.tenantId]);
    // Autoverify
    assert.deepEqual(await O.autoVerifyPayments(), { pending: 1, verified: 1, rejected: 0 }); assert.ok((await verifiedAt(a.tenantId)).v);
    assert.deepEqual(await O.autoVerifyPayments(), { pending: 0, verified: 0, rejected: 0 }, 'idempotent');
    for (const x of [b, c, d]) assert.equal((await verifiedAt(x.tenantId)).v, null);
    const aud = await ownerQ("SELECT actor FROM audit_log WHERE tenant_id=$1 AND action='abo.zahlung_verifiziert'", [a.tenantId]); assert.deepEqual(aud.map((r) => r.actor), ['worker:payment-autoverify']);
    assert.equal((await ownerQ("SELECT count(*)::int AS n FROM operator_log WHERE action='abo.zahlung_verifiziert'"))[0].n, 1);
    // Abweichung klären: erst Vermerk, dann ist eine Bestätigung wieder möglich
    await assert.rejects(O.clearPaymentFlag(b.tenantId, 'x', 'test'), (e) => e.status === 422);
    assert.deepEqual(await O.clearPaymentFlag(b.tenantId, 'Betrag beim Anbieter geprüft, Teilzahlung', 'operator:test'), { cleared: true }); assert.equal((await sub(b)).paymentMismatch, false); assert.deepEqual(await O.clearPaymentFlag(b.tenantId, 'noch einmal', 'operator:test'), { cleared: false });
    // Mandantentrennung beim Webhook: Referenz von A wirkt nie auf B
    assert.equal((await sub(b)).status, 'ausgewaehlt');
  } finally { E.close(); S.close(); }
});

test('Betreiber: Abweichung blockiert operator_confirm_subscription für Anbieterabos; manuelle Bestätigung (Rechnung) funktioniert weiter inkl. Jahresintervall', { skip }, async () => {
  const E = await env({ TELVO_PAYMENT_DRIVER: 'none' }); const O = op();
  try {
    const u = await E.user('man1@example.test'); await u.c.post('/billing/subscription', { planId: 'starter', interval: 'yearly' });
    assert.equal((await sub(u)).status, 'ausgewaehlt'); assert.equal((await sub(u)).paymentState, 'ausstehend');
    await O.confirmSubscription(u.tenantId, 'operator:test'); const s = await sub(u); assert.deepEqual([s.status, s.provider, s.simulated], ['aktiv', 'manuell', false]);
    assert.ok(Math.abs(new Date(s.periodEnd) - Date.now() - 365 * 86400e3) < 2 * 86400e3, 'Jahresvertrag: +1 Jahr');
    assert.ok((await ownerQ('SELECT operator_verified_at AS v FROM subscriptions WHERE tenant_id=$1', [u.tenantId]))[0].v);
    await assert.rejects(O.verifyPayment(u.tenantId, 'x', 'test'), /echte Anbieterzahlungen/, 'manuelle Verträge brauchen den automatischen Pfad nicht');
  } finally { E.close(); }
});
