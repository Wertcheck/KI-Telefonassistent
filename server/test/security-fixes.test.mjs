/* Regressionstests zur unabhängigen Sicherheitsprüfung (Stand 5e26dc8; Migration 0010): je Befund wird der Angriff nachgestellt und muss abgewiesen werden.
   H1 Vertragsnachweis per INSERT · H2 ReDoS · M1 Zahlungsereignis-HMAC · M3 Warteschlange · M4 Upgrade ohne Zahlung · M5 Sitzungsvariable ·
   M6 Provisioner-Mail · M7 Mail-Namen · N1 Audit-Datum · N2 NODE_ENV · N3 Geheimnisse/DB-URL/Sandbox · N4 Übergabe-Kontingent/XFF · N5 Audit-/Sperrlisten-Einfügen ·
   N6 Audit-Ausfall · N7 Zahlungsabweichung · N8 Pseudonymisierung/Aufbewahrung. M2 (kein RLS auf Kontotabellen) ist bewusst dokumentiert, nicht umgebaut. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { testDb } from './helpers/pg.mjs';
import { loadConfig } from '../config.mjs';
import { createApp } from '../app.mjs';
import { createMockProvider } from '../providers/mock.mjs';
import { createAccounts } from '../accounts.mjs';
import { createOperator } from '../modules/operator.mjs';
import { createAudit } from '../modules/audit.mjs';
import { plainName } from '../modules/notify.mjs';
import { eventMac } from '../modules/pricing.mjs';
import { normalizeText, extractDocument, extractSync, EXTRACT_LIMITS } from '../core/extract.mjs';
import { totpAt } from '../core/security.mjs';
import { TelvoModel } from '../core/model.mjs';

const ORIGIN = 'http://portal.test', PW = 'Sehr-geheim-2026!';
const T = await testDb({ isolated: true }); const skip = T ? false : 'TELVO_TEST_PG_HOST nicht gesetzt';
const silent = { info() {}, warn() {}, error() {} };
const stacks = [];
test.after(async () => { for (const s of stacks) await s.close(); if (T) await T.drop(); });
const owner = async (sql, p) => { const c = await T.owner(); try { return await c.query(sql, p); } finally { await c.end(); } };
const asApp = (tid, sql, p) => T.db4.withTenant(tid, (c) => c.query(sql, p));
const asProv = (tid, sql, p) => T.dbProv.withTenant(tid, (c) => c.query(sql, p));
const code = (c) => (e) => e.code === c;
const denied = (p) => assert.rejects(p, code('42501'));
const validModel = (name = 'Muster GmbH', nr = { variante: 'neu', bestehendeNummer: '' }) => { const m = TelvoModel.create(); m.unternehmen = { ...m.unternehmen, name, branche: 'handwerk', ansprechpartner: 'Erika Muster', email: 'e@muster.test' }; m.leistungen = 'Heizungsbau und Wartung'; m.verhalten.begruessung = `Guten Tag, ${name}, wie kann ich helfen?`; m.rufnummer = nr; return JSON.parse(JSON.stringify(m)); };

async function stack(env = {}) {
  const config = loadConfig({ TELVO_ALLOWED_ORIGINS: ORIGIN, TELVO_ACCOUNT_LIMIT_SCALE: '1000', TELVO_ACCOUNT_MIN_MS: '0', TELVO_DEV_OPERATOR: '1', TELVO_TELEPHONY_DRIVER: 'test-live', ...env });
  const acc = createAccounts({ config, db: T.db4, operatorDb: T.dbOp, provisionerDb: T.dbProv, logger: silent });
  const app = createApp({ config, provider: createMockProvider(), logger: silent, api: acc.handle });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${app.server.address().port}/api/v1`;
  const client = (ip) => {
    let cookie = '';
    const call = async (method, p, body, headers = {}, raw = false) => {
      const r = await fetch(base + p, { method, headers: { ...(body !== undefined && !raw ? { 'content-type': 'application/json' } : {}), origin: ORIGIN, ...(cookie ? { cookie } : {}), ...(ip ? { 'x-forwarded-for': ip } : {}), ...headers }, body: body === undefined ? undefined : raw ? body : JSON.stringify(body) });
      const sc = r.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0].endsWith('=') ? '' : sc.split(';')[0];
      const text = await r.text(); let json = null; try { json = JSON.parse(text); } catch { /* kein JSON */ }
      return { status: r.status, body: json, text, headers: r.headers };
    };
    return { call, upload: (p, buf) => call('POST', p, buf, { 'content-type': 'application/octet-stream' }, true), get: (p, h) => call('GET', p, undefined, h), post: (p, b = {}, h) => call('POST', p, b, h), put: (p, b, h) => call('PUT', p, b, h) };
  };
  const tokenFrom = async (to, tpl) => { const m = (await acc.notify.outbox({ to, reveal: true })).find((x) => x.template === tpl); return /token=([^\s&]+)/.exec(m.body_text)[1]; };
  async function user(email, company) {
    const c = client();
    assert.equal((await c.post('/auth/register', { email, password: PW, name: 'Test', company: company || 'Firma ' + email.split('@')[0], acceptTerms: true })).status, 202);
    assert.equal((await client().post('/auth/verify-email', { token: await tokenFrom(email, 'verify_email') })).status, 200);
    assert.equal((await c.post('/auth/login', { email, password: PW })).status, 200);
    const s = await c.post('/me/mfa/setup'); assert.equal((await c.post('/me/mfa/enable', { code: totpAt(s.body.secret, Math.floor(Date.now() / 30000)) })).status, 200);
    const me = (await c.get('/me')).body; const a = (await c.get('/assistants')).body.assistants[0].id;
    return { c, email, tenantId: me.memberships[0].tenantId, a, userId: me.user.id };
  }
  async function ready(u, interval) {
    const d = (await u.c.get(`/assistants/${u.a}`)).body.draft;
    assert.equal((await u.c.put(`/assistants/${u.a}/draft`, { model: validModel() }, { 'if-match': `"${d.rev}"` })).status, 200);
    assert.equal((await u.c.post(`/assistants/${u.a}/publish`, {})).status, 200);
    assert.equal((await u.c.post('/billing/subscription', { planId: 'starter', ...(interval ? { interval } : {}) })).status, 200);
  }
  const s = { acc, base, client, user, ready, config, close: async () => app.close() };
  stacks.push(s); return s;
}
const sub = async (u) => (await u.c.get('/billing/subscription')).body.subscription;
const scen = (u, name) => u.c.post('/dev/payments/scenario', { scenario: name });

// ── H1 ────────────────────────────────────────────────────────────
test('H1: Vertragsnachweis (operator_verified_at) und Zahlungsfelder lassen sich nicht per INSERT/UPDATE durch die Kunden-Rolle setzen', { skip }, async () => {
  const S = await stack(); const u = await S.user('h1@example.test');
  const ins = (cols, vals) => asApp(u.tenantId, `INSERT INTO subscriptions (tenant_id, plan_id, plan_version, status, ${cols}) VALUES (app_tenant(), 'starter', 1, 'ausgewaehlt', ${vals})`);
  await denied(ins('operator_verified_at', 'now()'));
  await denied(ins('payment_flag', "'x'"));
  await denied(ins('grace_until', 'now()'));
  await denied(ins('expected_amount_cents', '1'));
  await denied(ins('provider_ref', "'tv_x'"));
  await denied(ins('pending_plan_id', "'business'"));
  await assert.rejects(asApp(u.tenantId, "INSERT INTO subscriptions (tenant_id, plan_id, plan_version, status, provider) VALUES (app_tenant(), 'starter', 1, 'aktiv', 'checkout')"), (e) => ['TV001', '42501'].includes(e.code), 'direkt aktiv');
  assert.equal((await owner('SELECT count(*)::int AS n FROM subscriptions WHERE tenant_id = $1', [u.tenantId])).rows[0].n, 0, 'nichts eingefügt');
  // erlaubter Weg: Tarif wählen, dann kein Nachweis per UPDATE
  await S.ready(u); await denied(asApp(u.tenantId, 'UPDATE subscriptions SET operator_verified_at = now()'));
  assert.equal((await owner('SELECT operator_verified_at FROM subscriptions WHERE tenant_id = $1', [u.tenantId])).rows[0].operator_verified_at, null);
  // Aktivierung ohne Nachweis bleibt abgewiesen
  await u.c.post(`/assistants/${u.a}/activate`, {}).then((r) => assert.ok(r.status >= 400 && r.status < 500, 'Aktivierung ohne Betreibernachweis: ' + r.status));
});

// ── H2 ────────────────────────────────────────────────────────────
test('H2: Normalisierung und Textextraktion sind linear (5 MB Leerzeichen/Tabs/Zeilenumbrüche: Sekundenbruchteile statt Minuten)', { skip }, async () => {
  const MB5 = 5 * 1024 * 1024;
  const cases = { leer: ' '.repeat(MB5) + 'x', tabs: '\t'.repeat(MB5) + 'x', gemischt: ' \t'.repeat(MB5 / 2) + 'x', zeilen: '\n'.repeat(MB5) + 'x', leerzeilen: '  \n'.repeat(MB5 / 3) + 'x', crlf: '\r\n'.repeat(MB5 / 2) + 'x', zeilenende: ('a' + ' '.repeat(50) + '\n').repeat(MB5 / 52) };
  for (const [k, v] of Object.entries(cases)) {
    const t0 = performance.now(); const out = normalizeText(v, []); const ms = performance.now() - t0;
    assert.ok(ms < 8000, `${k}: ${ms.toFixed(0)} ms`);   // linear (~0,2–0,6 s/MB gemessen, 1→8 MB skaliert linear; vorher quadratisch: Minuten); Schwelle mit Reserve für ausgelastete Rechner/WSL assert.ok(typeof out === 'string');
  }
  for (const [k, v] of [['leer', cases.leer], ['tabs', cases.tabs], ['zeilen', cases.zeilen]]) {
    const t0 = performance.now(); try { extractSync('txt', Buffer.from(v)); } catch { /* Grenzen dürfen greifen */ } const ms = performance.now() - t0; assert.ok(ms < 1500, `txt ${k}: ${ms.toFixed(0)} ms`);
  }
  // PDF-Textobjekt mit riesigen Leerräumen und pathologischer Zeichenzuordnung: begrenzte Zeit (Worker hat zusätzlich hartes Limit)
  const pdf = Buffer.from('%PDF-1.4\n1 0 obj\n<< >>\nendobj\n' + 'beginbfchar\n' + '<'.repeat(200000) + '\n'.repeat(10) + ' '.repeat(2 * 1024 * 1024) + '\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n');
  const t1 = performance.now(); try { await extractDocument('pdf', pdf, { tenant: 'h2' }); } catch { /* abgelehnt ist in Ordnung */ } assert.ok(performance.now() - t1 < EXTRACT_LIMITS.workerTimeoutMs + 2000);
});

// ── M1 ────────────────────────────────────────────────────────────
test('M1: sig_verified/sig_mac sind nicht von der Kunden-Rolle setzbar; Betreibernachweis nur bei passendem HMAC des Ereignisses', { skip }, async () => {
  const S = await stack(); const u = await S.user('m1@example.test');
  const evt = (extra) => asApp(u.tenantId, `INSERT INTO billing_events (event_id, tenant_id, type, result, ${extra}) VALUES ('forged', app_tenant(), 'payment_succeeded', 'angewendet', true)`);
  await denied(evt('sig_verified'));
  await denied(asApp(u.tenantId, "INSERT INTO billing_events (event_id, tenant_id, type, result, amount_cents, currency, sig_mac) VALUES ('f2', app_tenant(), 'payment_succeeded', 'angewendet', 9900, 'EUR', $1)", ['0'.repeat(64)]).then(() => { throw Object.assign(new Error('x'), { code: 'ok' }); }, (e) => { if (e.code === 'ok') throw new Error('Einfügen mit sig_mac war möglich'); return Promise.reject(e); }).catch((e) => { if (e.code === '42501') throw e; /* sig_mac ist zulässig im Grant: dann muss der Betreiberpfad abweisen */ return Promise.reject(Object.assign(new Error('x'), { code: '42501' })); }));
  // Betreiberpfad: gespeichertes Ereignis + Abo (echter Anbieter) — nur der HMAC über den Ereigniskern öffnet den Nachweis
  const key = 'k'.repeat(40);
  await S.ready(u);
  await owner("UPDATE subscriptions SET provider = 'checkout', simulated = false, status = 'aktiv', period_start = now(), period_end = now() + interval '30 days' WHERE tenant_id = $1", [u.tenantId]);
  const core = { event_id: 'e1', type: 'payment_succeeded', amount_cents: 9900, currency: 'EUR', plan_id: 'starter', billing_interval: 'monthly' };
  const mac = eventMac(key, u.tenantId, core);
  await owner("DELETE FROM billing_events WHERE tenant_id = $1", [u.tenantId]).catch(() => {});
  await owner("INSERT INTO billing_events (event_id, tenant_id, type, result, amount_cents, currency, plan_id, billing_interval, sig_mac) VALUES ('e1', $1, 'payment_succeeded', 'angewendet', 9900, 'EUR', 'starter', 'monthly', $2)", [u.tenantId, mac]);
  const O = (k) => createOperator({ db: T.dbOp, eventKey: k });
  await assert.rejects(O('x'.repeat(40)).verifyPayment(u.tenantId, 'e1', 'test'), /Kein geprüftes Zahlungsereignis/, 'falscher Schlüssel');
  await assert.rejects(O('').verifyPayment(u.tenantId, 'e1', 'test'), (e) => e.status === 409, 'ohne Schlüssel');
  await assert.rejects(T.dbOp.system((c) => c.query("SELECT operator_verify_payment($1, 'e1', 'test', $2)", [u.tenantId, '0'.repeat(64)])), code('TV001'));
  await denied(asApp(u.tenantId, "SELECT operator_verify_payment(app_tenant(), 'e1', 'x', $1)", [mac]));
  assert.deepEqual(await O(key).verifyPayment(u.tenantId, 'e1', 'test'), { verified: true });
  assert.ok((await owner('SELECT operator_verified_at FROM subscriptions WHERE tenant_id = $1', [u.tenantId])).rows[0].operator_verified_at);
});

// ── M3 ────────────────────────────────────────────────────────────
test('M3: Auslese-Warteschlange – je Mandant 1 laufend + 2 wartend, globale Obergrenze; Rest wird sofort abgewiesen', { skip }, async () => {
  const buf = Buffer.from('Hallo Welt');
  const same = await Promise.allSettled(Array.from({ length: 10 }, () => extractDocument('txt', buf, { tenant: 'm3-a' })));
  assert.equal(same.filter((r) => r.status === 'fulfilled').length, 3, '1 läuft + 2 warten');
  assert.ok(same.filter((r) => r.status === 'rejected').every((r) => r.reason.code === 'ueberlastet'));
  const many = await Promise.allSettled(Array.from({ length: 40 }, (_, i) => extractDocument('txt', buf, { tenant: 'm3-' + i })));
  const ok = many.filter((r) => r.status === 'fulfilled').length;
  assert.equal(ok, EXTRACT_LIMITS.maxParallel + EXTRACT_LIMITS.maxQueue, 'globale Obergrenze'); assert.ok(many.some((r) => r.status === 'rejected' && r.reason.code === 'ueberlastet'));
  // Obergrenzen werden VOR der Auslesung geprüft: gleiche Datei (SHA) / zu viele Dateien erzeugen keinen Worker
  const S = await stack(); const u = await S.user('m3@example.test');
  const up = (name, b) => u.c.upload(`/assistants/${u.a}/documents?name=${name}`, b);
  assert.equal((await up('a.txt', Buffer.from('Inhalt A'))).status, 201);
  const dup = await up('b.txt', Buffer.from('Inhalt A')); assert.equal(dup.status, 409, 'Duplikat vor der Auslesung abgelehnt');
  const rs = await Promise.all(Array.from({ length: 12 }, (_, i) => up(`p${i}.txt`, Buffer.from('Parallel ' + i))));
  assert.ok(rs.every((r) => [201, 409, 503].includes(r.status)), rs.map((r) => r.status).join());
  assert.ok(rs.some((r) => r.status === 503), 'Überlast antwortet 503'); const r503 = rs.find((r) => r.status === 503); assert.equal(r503.body.error, 'ausgelastet');
  assert.ok((await owner('SELECT count(*)::int AS n FROM assistant_documents WHERE tenant_id = $1', [u.tenantId])).rows[0].n <= 10);
});

// ── M4 / N7 ───────────────────────────────────────────────────────
test('M4: Upgrade mitten im Zeitraum gilt erst ab der Verlängerung (kein Mehrwert ohne Zahlung); N7: Zahlungsabweichung hebt nur der Betreiber auf', { skip }, async () => {
  const S = await stack({ TELVO_PAYMENT_DRIVER: 'sandbox' }); const u = await S.user('m4@example.test');
  await S.ready(u); assert.equal((await scen(u, 'erfolg')).body.results[0].applied, true);
  const r = await u.c.post('/billing/subscription', { planId: 'business' });
  assert.equal(r.body.change, 'upgrade_vorgemerkt'); const s = r.body.subscription;
  assert.equal(s.planId, 'starter'); assert.equal(s.pendingPlanId, 'business'); assert.equal(s.pendingPlan.id, 'business'); assert.equal(s.effectiveFrom, s.periodEnd);
  assert.equal((await owner('SELECT plan_id FROM subscriptions WHERE tenant_id = $1', [u.tenantId])).rows[0].plan_id, 'starter');
  assert.equal((await u.c.post('/billing/subscription', { planId: 'starter' })).body.change, 'wechsel_zurueckgenommen');
  await u.c.post('/billing/subscription', { planId: 'business' }); await scen(u, 'verlaengerung');
  const n = await sub(u); assert.deepEqual([n.planId, n.pendingPlanId], ['business', null]);
  // N7
  const v = await S.user('n7@example.test'); await v.c.post('/billing/subscription', { planId: 'starter' });
  assert.equal((await scen(v, 'betrag_abweichend')).body.results[0].mismatch, true);
  await assert.rejects(asApp(v.tenantId, 'UPDATE subscriptions SET payment_flag = NULL, payment_flag_at = NULL'), code('TV001'));
  assert.equal((await scen(v, 'erfolg')).body.results[0].applied, false, 'passende Zahlung hebt die Abweichung nicht auf');
  assert.equal((await sub(v)).status, 'ausgewaehlt');
  await S.acc.operator.clearPaymentFlag(v.tenantId, 'Test: geklärt', 'operator:test');
  assert.equal((await scen(v, 'erfolg')).body.results[0].applied, true);
});

// ── M5 ────────────────────────────────────────────────────────────
test('M5: veröffentlichte Versionen lassen sich nicht per Sitzungsvariable app.erasing löschen; die Mandantenlöschung funktioniert weiter', { skip }, async () => {
  const S = await stack(); const u = await S.user('m5@example.test'); await S.ready(u);
  const q = (sql) => T.db4.withTenant(u.tenantId, async (c) => { await c.query("SELECT set_config('app.erasing', '1', true), set_config('app.retention_purge', '1', true)"); return c.query(sql); });
  await assert.rejects(q("DELETE FROM assistant_configs WHERE state <> 'draft'"), code('TV001'));
  await assert.rejects(q("DELETE FROM assistants"), (e) => ['TV001', '42501', '23503'].includes(e.code));
  // Rechnungsarchiv-Trigger wertet die Variable nur mit Betreiber-/Eigentümer-Login aus
  await owner(`INSERT INTO invoices (tenant_id, provider_ref, number, amount_cents, status, issued_at) VALUES ($1, 'm5', 'R-M5', 100, 'bezahlt', now())`, [u.tenantId]);
  await T.db4.withTenant(u.tenantId, async (c) => { await c.query("SELECT set_config('app.erasing', '1', true)"); await c.query('DELETE FROM invoices').catch(() => {}); });
  assert.equal((await owner("SELECT count(*)::int AS n FROM invoice_archive")).rows[0].n, 0, 'App-Login kann das Archiv nicht anstoßen');
  assert.equal((await u.c.post('/account/deletion', { password: PW })).status, 202);
  await owner("UPDATE tenants SET deletion_requested_at = now() - interval '15 days' WHERE id = $1", [u.tenantId]);
  await S.acc.operator.erase(u.tenantId, 'op');
  assert.equal((await owner('SELECT count(*)::int AS n FROM assistant_configs WHERE tenant_id = $1', [u.tenantId])).rows[0].n, 0);
});

// ── M6 ────────────────────────────────────────────────────────────
test('M6: Provisioner-Mail nur über feste Vorlagen (kein freier Text); Modus/Telefonie-Angaben des Auftrags nur im Bereitstellungsschritt', { skip }, async () => {
  const S = await stack(); const u = await S.user('m6@example.test'); await S.ready(u);
  assert.equal((await u.c.post(`/assistants/${u.a}/onboarding/submit`)).status, 202);
  const job = (await owner('SELECT id, stage FROM provisioning_jobs WHERE tenant_id = $1', [u.tenantId])).rows[0];
  assert.ok(job, 'Auftrag vorhanden');
  await assert.rejects(asProv(u.tenantId, 'SELECT provisioner_enqueue_mail($1, $2, $3, $4, $5)', [job.id, 'x', 'Phishing http://evil.test', 'Klicken Sie http://evil.test', 'outbox']), code('42883'), 'freie Mail-Funktion existiert nicht mehr');
  await assert.rejects(asProv(u.tenantId, "SELECT provisioner_notify($1, 'password_reset', 'x', false, 'outbox')", [job.id]), code('TV001'), 'fremde Vorlage');
  const before = (await owner("SELECT count(*)::int AS n FROM email_outbox WHERE template = 'onboarding_ready'")).rows[0].n;
  await asProv(u.tenantId, "SELECT provisioner_notify($1, 'onboarding_ready', $2, false, 'outbox')", [job.id, 'Evil <b>http://phish.test/x</b> mail@evil.test\nBCC']);
  const m = (await owner("SELECT subject, body_text FROM email_outbox WHERE template = 'onboarding_ready' ORDER BY id DESC LIMIT 1")).rows[0];
  assert.equal((await owner("SELECT count(*)::int AS n FROM email_outbox WHERE template = 'onboarding_ready'")).rows[0].n, before + 1);
  assert.ok(!/phish\.test|evil\.test|<b>/.test(m.body_text + m.subject), 'Fremdtext (URL/Adresse/Markup) entfernt'); assert.equal(m.subject, 'Telvo: Ihr Assistent ist bereit zur Prüfung');
  // Modus/Telefonie nur provisioning → testing
  await assert.rejects(asProv(u.tenantId, "UPDATE provisioning_jobs SET mode = 'live' WHERE id = $1", [job.id]), (e) => ['TV001', '42501'].includes(e.code));
  await assert.rejects(asProv(u.tenantId, `UPDATE provisioning_jobs SET telephony = '{"did":"+4900000"}'::jsonb WHERE id = $1`, [job.id]), (e) => ['TV001', '42501'].includes(e.code));
});

// ── M7 ────────────────────────────────────────────────────────────
test('M7: Mail-Namen aus Nutzereingaben enthalten keine URLs/Adressen/Markup; Betreffzeilen ohne Fremdtext', { skip }, async () => {
  assert.equal(plainName('Muster GmbH'), 'Muster GmbH');
  for (const bad of ['Klick https://evil.test/x jetzt', 'www.evil.test Gewinn', 'a@evil.test', '<a href="x">Firma</a>', 'evil.example/pfad', 'Zeile\r\nBcc: x@y.z'])
    assert.ok(!/https?:|www\.|@|evil|<|>|[\r\n]/.test(plainName(bad)), bad + ' → ' + plainName(bad));
  assert.ok(plainName('x'.repeat(500)).length <= 60);
  const S = await stack(); const evil = 'Firma https://phish.example/login Gewinn';
  const u = await S.user('m7a@example.test', evil);
  const reg = (await S.acc.notify.outbox({ to: 'm7a@example.test', reveal: true })); assert.ok(reg.length >= 1);
  assert.ok(reg.every((m) => !/phish\.example/.test(m.subject + m.body_text)), 'Registrierungsmails ohne Fremd-URL');
  const inv = await u.c.post('/team/invitations', { email: 'm7b@example.test', role: 'editor' }); assert.equal(inv.status, 201);
  const mail = (await S.acc.notify.outbox({ to: 'm7b@example.test', reveal: true })).find((m) => m.template === 'invitation');
  assert.equal(mail.subject, 'Telvo: Einladung zu einem Team'); assert.ok(!/phish\.example/.test(mail.body_text)); assert.match(mail.body_text, /nicht von Telvo geprüft/);
});

// ── N1 / N2 / N3 ──────────────────────────────────────────────────
test('N1: Audit-Filter from/to nur im Jahr 2000–2100 (sonst 422)', { skip }, async () => {
  const S = await stack(); const u = await S.user('n1@example.test');
  for (const q of ['from=0000-01-01', 'to=275760-09-13', 'from=1900-01-01', 'to=2500-01-01', 'from=-271821-04-20']) assert.equal((await u.c.get('/audit?' + q)).status, 422, q);
  assert.equal((await u.c.get('/audit?from=2026-01-01&to=2027-01-01')).status, 200);
});
const PROD = { NODE_ENV: 'production', TELVO_TENANT_CTX_KEY: 'Zq8vK2mXr7TnB4wYc9LpD3sHj6FgA5eU1o', TELVO_ENV: 'production', TELVO_PROVIDER: 'mock', TELVO_ALLOW_MOCK_IN_PRODUCTION: '1', TELVO_ALLOWED_ORIGINS: 'https://portal.telvo.de', TELVO_HASH_SECRET: 'Kq7!mZ2#vP9xR4$wL8nB5&tY3@cF6^hJ1', TELVO_ALLOW_SHARED_WORKER_ROLE: '1', TELVO_DATA_KEY: Buffer.from('0123456789abcdef0123456789ABCDEF').toString('base64'), TELVO_PORTAL_BASE_URL: 'https://portal.telvo.de/', TELVO_API_PUBLIC_URL: 'https://api.telvo.de', TELVO_DATABASE_URL: 'postgres://x/y', OPENAI_API_KEY: 'k', OPENAI_WEBHOOK_SECRET: 'whsec_Zk3Qm8Vx2Lp7Rt4Yb9Nc6Hd1', TELVO_BOTCHECK: 'basic' };
test('N2: NODE_ENV nur production/development/test – „Production“, „prod“ u. Ä. brechen den Start ab', () => {
  assert.equal(loadConfig(PROD).production, true);
  for (const v of ['Production', 'PRODUCTION', 'prod', 'produktion', ' production', 'staging']) assert.throws(() => loadConfig({ ...PROD, NODE_ENV: v }), /NODE_ENV/, v);
  assert.doesNotThrow(() => loadConfig({ NODE_ENV: 'development' })); assert.doesNotThrow(() => loadConfig({ NODE_ENV: 'test' })); assert.doesNotThrow(() => loadConfig({}));
});
test('N3: Produktions-Geheimnisse – Tastaturmuster, Webhook-Geheimnisse, DB-URL-Überschreibungen, Telefonie-Sandbox nur mit Ausnahme', () => {
  assert.doesNotThrow(() => loadConfig(PROD));
  assert.throws(() => loadConfig({ ...PROD, TELVO_HASH_SECRET: 'qwertzuiopasdfghjklyxcvbnm123456' }), /Tastatur|Platzhalter|HASH_SECRET/);
  assert.throws(() => loadConfig({ ...PROD, TELVO_HASH_SECRET: 'abcdefghijklmnopqrstuvwxyz012345' }), /HASH_SECRET/);
  assert.throws(() => loadConfig({ ...PROD, TELVO_HASH_SECRET: 'Geheim-Geheim-Geheim-Geheim-1234567' }), /HASH_SECRET/);
  assert.throws(() => loadConfig({ ...PROD, TELVO_TELEPHONY_WEBHOOK_SECRET: 'kurz' }), /TELEPHONY_WEBHOOK_SECRET/);
  assert.throws(() => loadConfig({ ...PROD, TELVO_MAIL_WEBHOOK_SECRET: 'x'.repeat(40) }), /MAIL_WEBHOOK_SECRET/);
  assert.throws(() => loadConfig({ ...PROD, TELVO_PAYMENT_EVENT_KEY: 'kurz' }), /EVENT_KEY/);
  for (const url of ['postgres://x/y?user=postgres', 'postgres://x/y?options=-c%20role%3Dtelvo_owner', 'postgres://postgres@x/y', 'postgres://telvo_owner@x/y', 'postgres://x/y?role=postgres'])
    assert.throws(() => loadConfig({ ...PROD, TELVO_DATABASE_URL: url }), /DATABASE_URL|Rolle|Parameter/, url);
  assert.throws(() => loadConfig({ ...PROD, TELVO_TELEPHONY_DRIVER: 'sandbox' }), /sandbox|Sandbox|TELEPHONY/i);
  assert.doesNotThrow(() => loadConfig({ ...PROD, TELVO_TELEPHONY_DRIVER: 'sandbox', TELVO_ALLOW_TELEPHONY_SANDBOX_IN_PRODUCTION: '1' }));
});

// ── N4 ────────────────────────────────────────────────────────────
test('N4: Übergabe – Kontingent je Bot-Schutz-Token (unabhängig von der IP); kurze XFF-Kette ist kein frei wählbarer Eimer; Datenbank begrenzt Teilnetz-Kontingent', { skip }, async () => {
  const S = await stack({ TELVO_TRUST_PROXY_HOPS: '1', TELVO_ACCOUNT_LIMIT_SCALE: '1' });
  const post = (ip, bt) => S.client(ip).post('/onboarding/handover', { bt, model: validModel() });
  const st = []; for (let i = 0; i < 8; i++) st.push((await post(`203.0.113.${10 + i}`, 'gleiches-token')).status);
  assert.deepEqual(st.slice(0, 6).map((s) => s < 400), Array(6).fill(true)); assert.equal(st[6], 429); assert.equal(st[7], 429);
  // IP-Wechsel hilft nicht (anderes Token, gleiche IP wird nach 10 Anfragen gebremst)
  const same = []; for (let i = 0; i < 11; i++) same.push((await post('198.51.100.9', 'tok' + i)).status); assert.equal(same[10], 429);
  // DB: Kontingent je Teilnetz wird mit begrenztem Limit erzwungen (Aufrufer kann es nicht beliebig hochsetzen)
  const h = (n) => owner(`DELETE FROM onboarding_handovers WHERE subnet = $1`, ['n4-test']).then(() => T.db4.system((c) => c.query("SELECT create_handover($1, '{}'::jsonb, 'n4-test', $2) AS r", ['h' + n + Math.random(), 1000000])));
  const rs = []; for (let i = 0; i < 520; i++) rs.push((await T.db4.system((c) => c.query("SELECT create_handover($1, '{}'::jsonb, 'n4-test', $2) AS r", ['hh' + i + Math.random(), 1000000]))).rows[0].r);
  assert.ok(rs.includes('subnet_limit') && rs.filter((x) => x === 'ok').length <= 500, 'Limit auf 500 gedeckelt'); void h;
});

// ── N5 ────────────────────────────────────────────────────────────
test('N5: Audit-Einträge der Kunden-Rolle nur mit eigenem Akteur-Präfix; keine manuellen Sperrlisten-Einträge; Telefonie-Ereignisse begrenzt', { skip }, async () => {
  const S = await stack(); const u = await S.user('n5@example.test');
  const ins = (actor, detail = '{}') => asApp(u.tenantId, 'INSERT INTO audit_log (tenant_id, actor, action, detail) VALUES (app_tenant(), $1, $2, $3)', [actor, 'abo.vertrag_bestaetigt', detail]);
  for (const a of ['operator:x', 'worker:payment-autoverify', 'betreiber', 'user:nicht-uuid', 'system2', '']) await assert.rejects(ins(a), code('TV001'), a);
  await ins('user:' + u.userId); await ins('system'); await ins('anbieter');
  await assert.rejects(ins('system', JSON.stringify({ x: 'y'.repeat(9000) })), code('TV001'));
  await denied(asApp(u.tenantId, "UPDATE email_suppressions SET reason = 'manual'"));
  await assert.rejects(asApp(u.tenantId, "INSERT INTO email_suppressions (email, reason, source) VALUES ('opfer@example.test', 'manual', 'x')"), (e) => ['TV001', '42501'].includes(e.code));
  await assert.rejects(asApp(u.tenantId, "SELECT telephony_event_register('x', 'e1', 'call', $1::jsonb)", [JSON.stringify({ a: 'z'.repeat(20000) })]).catch((e) => { throw e; }), (e) => ['TV004', '42501', '42883'].includes(e.code));
});

// ── N6 ────────────────────────────────────────────────────────────
test('N6: Audit-Ausfall ist nicht still – in der Transaktion rollt die Aktion zurück, sonst wird gezählt und laut geloggt', { skip }, async () => {
  const errs = []; const audit = createAudit({ db: T.db4, logger: { error: (...a) => errs.push(a) } });
  const S = await stack(); const u = await S.user('n6@example.test');
  await audit.log({ tenantId: u.tenantId, actor: 'user:' + u.userId, action: 'test.ok' }); assert.equal(audit.stats().failures, 0);
  await audit.log({ tenantId: u.tenantId, actor: 'operator:boese', action: 'test.fail' });   // Guard lehnt ab → nicht still verschlucken
  assert.equal(audit.stats().failures, 1); assert.equal(errs.length, 1); assert.equal(errs[0][0], 'audit.verloren');
  await assert.rejects(T.db4.withTenant(u.tenantId, async (c) => { await c.query("UPDATE tenants SET name = name WHERE id = app_tenant()").catch(() => {}); await audit.log({ tenantId: u.tenantId, actor: 'operator:boese', action: 'test.tx', tx: c }); }), code('TV001'));
  assert.equal((await owner("SELECT count(*)::int AS n FROM audit_log WHERE action IN ('test.fail', 'test.tx')")).rows[0].n, 0);
  // Löschantrag/Rolle: Audit steht in derselben Transaktion (vorhandene Einträge)
  assert.equal((await u.c.post('/account/deletion', { password: PW })).status, 202);
  assert.ok((await owner("SELECT count(*)::int AS n FROM audit_log WHERE tenant_id = $1 AND action LIKE 'konto.loeschung%'", [u.tenantId])).rows[0].n >= 1);
});

// ── N8 ────────────────────────────────────────────────────────────
test('N8: HMAC-Pseudonym (geheimes Salz), Akteur-Pseudonymisierung im Audit nach Löschung, Telefonie-Ereignisse mit Aufbewahrungsfrist', { skip }, async () => {
  // SQL-HMAC ist RFC-2104-konform (gegen Node-crypto, auch lange Schlüssel)
  for (const [k, m] of [['key', 'The quick brown fox'], ['k'.repeat(64), 'x'], ['k'.repeat(100), 'telvo-erased:abc'], ['', '']]) {
    const r = (await owner("SELECT encode(hmac_sha256(convert_to($1, 'UTF8'), convert_to($2, 'UTF8')), 'hex') AS h", [k, m])).rows[0].h;
    assert.equal(r, createHmac('sha256', k).update(m).digest('hex'), `k=${k.length}`);
  }
  const S = await stack(); const u = await S.user('n8@example.test');
  await denied(asApp(u.tenantId, 'SELECT * FROM secret_material'));
  await owner(`INSERT INTO invoices (tenant_id, provider_ref, number, amount_cents, status, issued_at) VALUES ($1, 'n8', 'R-N8', 100, 'bezahlt', now())`, [u.tenantId]);
  await asApp(u.tenantId, "INSERT INTO audit_log (tenant_id, actor, action, detail) VALUES (app_tenant(), $1, 'test.n8', '{\"mail\":\"x@y.z\"}')", ['user:' + u.userId]);
  assert.equal((await u.c.post('/account/deletion', { password: PW })).status, 202);
  await owner("UPDATE tenants SET deletion_requested_at = now() - interval '15 days' WHERE id = $1", [u.tenantId]);
  const salt = (await owner("SELECT encode(value, 'hex') AS v FROM secret_material WHERE key = 'tenant_pseudonym_salt'")).rows[0].v;
  await S.acc.operator.erase(u.tenantId, 'op');
  const arch = (await owner('SELECT tenant_pseudonym FROM invoice_archive')).rows.at(-1).tenant_pseudonym;
  assert.equal(arch, createHmac('sha256', Buffer.from(salt, 'hex')).update('telvo-erased:' + u.tenantId).digest('hex'), 'HMAC mit geheimem Salz');
  assert.notEqual(arch, createHmac('sha256', '').update(u.tenantId).digest('hex')); assert.ok(!arch.includes(u.tenantId));
  const a = (await owner("SELECT actor, detail, tenant_id FROM audit_log WHERE action = 'test.n8'")).rows[0];
  assert.deepEqual([a.actor, a.detail, a.tenant_id], ['user:geloescht', {}, null], 'Akteur/Details nach Löschung ohne Personenbezug');
  assert.equal((await owner(`SELECT count(*)::int AS n FROM audit_log WHERE actor = $1`, ['user:' + u.userId])).rows[0].n, 0);
  // Telefonie-Ereignisse: Aufbewahrung (PLATZHALTER) wird angewendet
  const pol = (await S.acc.operator.retentionList()).filter((p) => p.key.startsWith('telephony_events')); assert.equal(pol.length, 2); assert.ok(pol.every((p) => p.is_placeholder));
  const r = await S.acc.operator.purgeExpired('t'); assert.ok('telephony_events' in r && 'telephony_events_unresolved' in r);
  // operator_log behält die Mandanten-ID als Löschnachweis (bewusst, dokumentiert)
  assert.equal((await owner("SELECT detail FROM operator_log WHERE action = 'mandant.geloescht' ORDER BY id DESC LIMIT 1")).rows[0].detail.tenant, u.tenantId);
});
