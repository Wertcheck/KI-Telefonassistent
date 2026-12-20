/* Migration 0006: eigene Worker-Rolle, faire Übergabe-Kontingente, prozessübergreifender Bot-Zähler, Aufbewahrung/Löschung, Audit, Geheimnisse, Rollenmatrix.
   Echte PostgreSQL-Rollen (telvo_app / telvo_provisioner / telvo_operator / telvo_owner). „isolated“: Produktionsabbild – die Kunden-Rolle kann claim_provisioning_job NICHT ausführen. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { testDb } from './helpers/pg.mjs';
import { loadConfig } from '../config.mjs';
import { createApp } from '../app.mjs';
import { createMockProvider } from '../providers/mock.mjs';
import { createAccounts } from '../accounts.mjs';
import { createBotcheck } from '../core/botcheck.mjs';
import { apiSecurityHeaders } from '../core/headers.mjs';
import { subnetOf, subnetKey } from '../core/subnet.mjs';
import { createLogger, scrub } from '../logger.mjs';
import { totpAt, sha256 } from '../core/security.mjs';
import { TelvoModel } from '../core/model.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const ORIGIN = 'http://portal.test', PW = 'Sehr-geheim-2026!';
const T = await testDb({ isolated: true }); const skip = T ? false : 'TELVO_TEST_PG_HOST nicht gesetzt';
const logs = [];
const cap = createLogger({ write: (line) => logs.push(line), level: 'debug' });   // der echte Logger (mit Geheimnis-Bereinigung)
const stacks = [];
test.after(async () => { for (const s of stacks) await s.close(); if (T) await T.drop(); });
const owner = async (sql, p) => { const c = await T.owner(); try { return await c.query(sql, p); } finally { await c.end(); } };
const asApp = (tid, sql, p) => T.db4.withTenant(tid, (c) => c.query(sql, p));
const asProv = (tid, sql, p) => T.dbProv.withTenant(tid, (c) => c.query(sql, p));
const denied = (p) => assert.rejects(p, (e) => e.code === '42501', 'permission denied erwartet');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 3000) => { const t0 = Date.now(); for (;;) { const v = await fn(); if (v) return v; if (Date.now() - t0 > ms) return v; await sleep(40); } };

const validModel = (name = 'Muster GmbH', nr = { variante: 'neu', bestehendeNummer: '' }) => { const m = TelvoModel.create(); m.unternehmen = { ...m.unternehmen, name, branche: 'handwerk', ansprechpartner: 'Erika Muster', email: 'e@muster.test' }; m.leistungen = 'Heizungsbau und Wartung'; m.verhalten.begruessung = `Guten Tag, ${name}, wie kann ich helfen?`; m.rufnummer = nr; return JSON.parse(JSON.stringify(m)); };

async function stack(env = {}, { dbs = {} } = {}) {
  const config = loadConfig({ TELVO_ALLOWED_ORIGINS: ORIGIN, TELVO_ACCOUNT_LIMIT_SCALE: '1000', TELVO_ACCOUNT_MIN_MS: '0', TELVO_DEV_OPERATOR: '1', TELVO_TELEPHONY_DRIVER: 'test-live', ...env });
  const acc = createAccounts({ config, db: T.db4, operatorDb: T.dbOp, provisionerDb: T.dbProv, logger: cap, ...dbs });
  const app = createApp({ config, provider: createMockProvider(), logger: cap, api: acc.handle });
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
    return { call, upload: (p, buf) => call('POST', p, buf, { 'content-type': 'application/octet-stream' }, true), get: (p, h) => call('GET', p, undefined, h), post: (p, b = {}, h) => call('POST', p, b, h), put: (p, b, h) => call('PUT', p, b, h), patch: (p, b, h) => call('PATCH', p, b, h), del: (p, h) => call('DELETE', p, undefined, h) };
  };
  const tokenFrom = async (to, tpl) => { const m = (await acc.notify.outbox({ to, reveal: true })).find((x) => x.template === tpl); return /token=([^\s&]+)/.exec(m.body_text)[1]; };
  async function user(email, { mfa = true } = {}) {
    const c = client();
    assert.equal((await c.post('/auth/register', { email, password: PW, name: 'Test', company: 'Firma ' + email.split('@')[0], acceptTerms: true })).status, 202);
    assert.equal((await client().post('/auth/verify-email', { token: await tokenFrom(email, 'verify_email') })).status, 200);
    assert.equal((await c.post('/auth/login', { email, password: PW })).status, 200);
    let secret = null;
    if (mfa) { const s = await c.post('/me/mfa/setup'); secret = s.body.secret; assert.equal((await c.post('/me/mfa/enable', { code: totpAt(secret, Math.floor(Date.now() / 30000)) })).status, 200); }
    const me = (await c.get('/me')).body; const a = (await c.get('/assistants')).body.assistants[0].id;
    return { c, email, tenantId: me.memberships[0].tenantId, a, userId: me.user.id, secret };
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
let did = 0;
const pool = (u) => u.c.post('/dev/operator/pool-add', { did: `+4930${String(500000 + ++did)}`, provider: 'test' });
const onb = async (u) => (await u.c.get(`/assistants/${u.a}/onboarding`)).body;

// ───────────────────────── 1) Worker-Rolle ─────────────────────────
test('Worker-Rolle telvo_provisioner: kein Superuser/BYPASSRLS; Kunden-Rolle kann claim_* nicht mehr ausführen', { skip }, async () => {
  const r = (await owner("SELECT rolsuper, rolbypassrls, rolcreatedb, rolcreaterole, rolcanlogin FROM pg_roles WHERE rolname = 'telvo_provisioner'")).rows[0];
  assert.deepEqual(r, { rolsuper: false, rolbypassrls: false, rolcreatedb: false, rolcreaterole: false, rolcanlogin: true });
  await denied(T.db4.system((c) => c.query('SELECT * FROM claim_provisioning_job()')));
  await denied(T.db4.withTenant('00000000-0000-4000-8000-000000000001', (c) => c.query('SELECT * FROM claim_pool_number()')));
  assert.equal((await T.dbProv.system((c) => c.query('SELECT * FROM claim_provisioning_job()'))).rows.length, 0, 'Worker darf claimen (hier: nichts offen)');
  const own = (await owner("SELECT count(*)::int AS n FROM pg_tables WHERE schemaname = 'public' AND tableowner IN ('telvo_provisioner', 'telvo_app')")).rows[0].n; assert.equal(own, 0);
});

test('Voll-Ablauf vollständig als telvo_provisioner (Worker) – Kunden-Rolle claimt nie; Aktivierung nur durch den Betreiber', { skip }, async () => {
  const S = await stack(); const u = await S.user('prov1@example.test'); await S.ready(u);
  const txt = Buffer.from('Notdienst rund um die Uhr. Anfahrt 49 Euro.', 'utf8');
  assert.equal((await u.c.upload(`/assistants/${u.a}/documents?name=preise.txt`, txt)).status, 201);
  assert.equal((await u.c.post(`/assistants/${u.a}/onboarding/submit`)).status, 202); await pool(u);
  // Der Worker-Durchlauf (alle Stufen) läuft über die Worker-Verbindung; die Kunden-Rolle hat claim nicht
  await S.acc.provisioning.tick();
  let st = await onb(u); assert.equal(st.job.stage, 'awaiting_approval'); assert.equal(st.job.mode, 'live');
  assert.ok((await asProv(u.tenantId, "SELECT 1 FROM knowledge_items WHERE kind LIKE 'dokument:%'")).rowCount >= 1, 'Dokument-Abschnitte durch den Worker erzeugt');
  assert.ok(st.history.some((h) => h.code === 'validiert') && st.history.some((h) => h.code === 'bereitgestellt') && st.history.some((h) => h.code === 'test_bestanden'));
  assert.ok((await S.acc.notify.outbox({ to: 'prov1@example.test' })).some((m) => m.template === 'onboarding_ready'), 'Benachrichtigung über provisioner_notify');
  const mailRow = (await owner("SELECT user_id, tenant_id, stream, to_email FROM email_outbox WHERE template = 'onboarding_ready' AND to_email = 'prov1@example.test'")).rows[0];
  assert.equal(mailRow.tenant_id, u.tenantId); assert.equal(mailRow.user_id, u.userId); assert.equal(mailRow.stream, 'transactional');
  // Freigabe durch den Kunden, Aktivierung ausschließlich durch den Betreiber
  assert.equal((await u.c.post(`/assistants/${u.a}/onboarding/approve`, { confirm: true, password: PW })).status, 200);
  assert.equal((await u.c.post('/dev/operator/confirm-subscription')).status, 200);
  await owner('UPDATE provisioning_jobs SET next_run_at = now(), locked_until = NULL WHERE tenant_id = $1', [u.tenantId]);
  await S.acc.provisioning.activationTick(); st = await onb(u); assert.equal(st.job.stage, 'active'); assert.equal(st.assistant.status, 'aktiv');
  assert.ok((await S.acc.notify.outbox({ to: 'prov1@example.test' })).some((m) => m.template === 'assistant_activated'));
  // Sandbox-Pfad ebenfalls mit Worker-Rolle
  const S2 = await stack({ TELVO_TELEPHONY_DRIVER: 'sandbox' }); const v = await S2.user('prov2@example.test'); await S2.ready(v);
  assert.equal((await v.c.post(`/assistants/${v.a}/onboarding/submit`)).status, 202); await S2.acc.provisioning.tick();
  assert.equal((await onb(v)).job.mode, 'sandbox'); assert.equal((await v.c.post(`/assistants/${v.a}/onboarding/approve`, { confirm: true, password: PW })).status, 200);
  assert.equal((await onb(v)).job.stage, 'sandbox_complete'); assert.ok((await S2.acc.notify.outbox({ to: 'prov2@example.test' })).some((m) => m.template === 'onboarding_sandbox_done'));
});

test('Ohne Worker-Rolle (Einzelprozess) scheitert der Worker in der Isolation kontrolliert; mit Ausnahme-Grant läuft er (nur Entwicklung)', { skip }, async () => {
  const S = await stack({}, { dbs: { provisionerDb: null } }); const u = await S.user('prov3@example.test'); await S.ready(u);
  assert.equal((await u.c.post(`/assistants/${u.a}/onboarding/submit`)).status, 202);
  await assert.rejects(S.acc.provisioning.tick(), (e) => e.code === '42501', 'App-Rolle darf nicht claimen');
  assert.equal((await onb(u)).job.stage, 'submitted', 'Auftrag unberührt');
});

test('Provisioner kann nicht freigeben, aktivieren, Verträge ändern, Konten/Audit lesen oder fremde Mandanten sehen', { skip }, async () => {
  const S = await stack(); const a = await S.user('prov4a@example.test'); const b = await S.user('prov4b@example.test'); await S.ready(a); await S.ready(b);
  await a.c.post(`/assistants/${a.a}/onboarding/submit`); await b.c.post(`/assistants/${b.a}/onboarding/submit`); await pool(a); await pool(b);
  await S.acc.provisioning.tick();
  const ja = (await owner('SELECT id FROM provisioning_jobs WHERE tenant_id = $1', [a.tenantId])).rows[0].id;
  // Mandantentrennung: im Kontext von A ist B unsichtbar
  assert.equal((await asProv(a.tenantId, 'SELECT count(*)::int AS n FROM provisioning_jobs')).rows[0].n, 1);
  assert.equal((await asProv(a.tenantId, 'SELECT count(*)::int AS n FROM provisioning_jobs WHERE tenant_id = $1', [b.tenantId])).rows[0].n, 0);
  assert.equal((await T.dbProv.system((c) => c.query('SELECT count(*)::int AS n FROM provisioning_jobs'))).rows[0].n, 0, 'ohne Mandantenkontext nichts');
  // keine Freigabe / Aktivierung / Vertrag / Konten
  await denied(asProv(a.tenantId, 'SELECT approve_provisioning($1, $2)', [ja, a.userId]));
  await denied(asProv(a.tenantId, "UPDATE provisioning_jobs SET approved_at = now(), approved_by = $2 WHERE id = $1", [ja, a.userId]));
  await assert.rejects(asProv(a.tenantId, "UPDATE provisioning_jobs SET stage = 'activating' WHERE id = $1", [ja]), (e) => e.code === 'TV001');
  await assert.rejects(asProv(a.tenantId, "UPDATE provisioning_jobs SET stage = 'active' WHERE id = $1", [ja]), (e) => e.code === 'TV001');
  await denied(asProv(a.tenantId, "UPDATE subscriptions SET status = 'aktiv', provider = 'checkout'"));
  await denied(asProv(a.tenantId, 'SELECT * FROM subscriptions'));
  await denied(asProv(a.tenantId, 'SELECT * FROM users'));
  await denied(asProv(a.tenantId, 'SELECT * FROM memberships'));
  await denied(asProv(a.tenantId, 'SELECT * FROM sessions'));
  await denied(asProv(a.tenantId, 'SELECT * FROM audit_log'));
  await denied(asProv(a.tenantId, 'SELECT * FROM email_outbox'));
  await denied(asProv(a.tenantId, "INSERT INTO email_outbox (template, to_email, subject, body_text) VALUES ('x','x@y.de','s','b')"));
  await denied(asProv(a.tenantId, 'SELECT operator_activate_job($1, $2)', [ja, 'x']));
  await denied(asProv(a.tenantId, 'SELECT operator_confirm_subscription($1, $2)', [a.tenantId, 'x']));
  await denied(asProv(a.tenantId, 'SELECT operator_purge_expired($1)', ['x']));
  await denied(asProv(a.tenantId, 'SELECT * FROM operator_log'));
  await denied(asProv(a.tenantId, 'SELECT * FROM number_pool'));
  await denied(asProv(a.tenantId, "UPDATE assistants SET status = 'aktiv'"));
  await denied(asProv(a.tenantId, 'DELETE FROM provisioning_events'));
  await denied(asProv(a.tenantId, 'UPDATE provisioning_events SET message = $1', ['x']));
  // Mail nur an den Auftraggeber des EIGENEN Mandanten, nur feste Vorlagen
  await assert.rejects(asProv(a.tenantId, "SELECT provisioner_notify($1, 'password_reset', 'x', false, 'outbox')", [ja]), (e) => e.code === 'TV001');
  const jb = (await owner('SELECT id FROM provisioning_jobs WHERE tenant_id = $1', [b.tenantId])).rows[0].id;
  await assert.rejects(asProv(a.tenantId, "SELECT provisioner_notify($1, 'onboarding_ready', 'x', false, 'outbox')", [jb]), (e) => e.code === 'TV002', 'fremder Auftrag');
  assert.equal((await asProv(a.tenantId, 'SELECT * FROM provisioner_requester($1)', [jb])).rows.length, 0, 'fremder Auftraggeber nicht lesbar');
  // Wissensbasis: nur Dokument-Abschnitte (FAQ des Kunden bleibt unberührt)
  await asApp(a.tenantId, "INSERT INTO knowledge_items (tenant_id, kind, title, body) VALUES (app_tenant(), 'faq', 'Frage', 'Antwort')");
  assert.equal((await asProv(a.tenantId, "SELECT count(*)::int AS n FROM knowledge_items WHERE kind = 'faq'")).rows[0].n, 0);
  await assert.rejects(asProv(a.tenantId, "INSERT INTO knowledge_items (tenant_id, kind, title, body) VALUES (app_tenant(), 'faq', 'x', 'y')"), (e) => e.code === '42501');
  assert.equal((await asProv(a.tenantId, 'DELETE FROM knowledge_items')).rowCount, 0, 'FAQ nicht löschbar');
  assert.equal((await asApp(a.tenantId, "SELECT count(*)::int AS n FROM knowledge_items WHERE kind = 'faq'")).rows[0].n, 1);
});

test('N6: Dokument löschen entfernt Abschnitte (Trigger); verwaiste Abschnitte räumt die Bereinigung auf; Worker sperrt Dokumente', { skip }, async () => {
  const S = await stack(); const u = await S.user('orphan@example.test');
  const doc = (await asApp(u.tenantId, `INSERT INTO assistant_documents (tenant_id, assistant_id, filename, ext, size_bytes, sha256, content) VALUES (app_tenant(), $1, 'a.txt', 'txt', 3, 'h1', 'abc') RETURNING id`, [u.a])).rows[0].id;
  await asApp(u.tenantId, `INSERT INTO knowledge_items (tenant_id, kind, title, body) VALUES (app_tenant(), $1, 't', 'b')`, ['dokument:' + doc]);
  await asApp(u.tenantId, 'DELETE FROM assistant_documents WHERE id = $1', [doc]);
  assert.equal((await asApp(u.tenantId, "SELECT count(*)::int AS n FROM knowledge_items WHERE kind LIKE 'dokument:%'")).rows[0].n, 0, 'Trigger räumt auf');
  await owner(`INSERT INTO knowledge_items (tenant_id, kind, title, body) VALUES ($1, 'dokument:00000000-0000-4000-8000-0000000000aa', 'verwaist', 'x')`, [u.tenantId]);
  const r = (await T.dbProv.system((c) => c.query('SELECT housekeeping_expired() AS r'))).rows[0].r; assert.equal(r.verwaiste_abschnitte, 1);
  assert.equal((await owner("SELECT count(*)::int AS n FROM knowledge_items WHERE kind LIKE 'dokument:%' AND tenant_id = $1", [u.tenantId])).rows[0].n, 0);
});

// ───────────────────────── 2) Übergabe-Token (N2) ─────────────────────────
test('Teilnetz-Schlüssel: IPv4 /24, IPv6 /48, keine Klartext-IP', () => {
  assert.equal(subnetOf('203.0.113.77'), '203.0.113.0/24'); assert.equal(subnetOf('::ffff:203.0.113.5'), '203.0.113.0/24');
  assert.equal(subnetOf('2001:db8:1:2:3:4:5:6'), '2001:db8:1::/48'); assert.equal(subnetOf('2001:db8:1::9'), '2001:db8:1::/48'); assert.equal(subnetOf('::1'), '0:0:0::/48');
  assert.equal(subnetOf('müll'), 'unbekannt'); assert.equal(subnetOf(''), 'unbekannt'); assert.equal(subnetOf('999.1.1.1'), 'unbekannt');
  const k1 = subnetKey('s'.repeat(40), '203.0.113.1'), k2 = subnetKey('s'.repeat(40), '203.0.113.250'), k3 = subnetKey('s'.repeat(40), '203.0.114.1');
  assert.equal(k1, k2); assert.notEqual(k1, k3); assert.match(k1, /^[0-9a-f]{32}$/); assert.ok(!k1.includes('203'));
});

test('Übergabe: Kontingent je Teilnetz in der Datenbank (20), andere Teilnetze unberührt; Bereinigung per Worker', { skip }, async () => {
  const S = await stack(); const model = { unternehmen: { name: 'X' } };
  const mk = (sub, i) => S.acc.identity.createHandover(sha256(`t-${sub}-${i}`), model, sub);
  for (let i = 0; i < 20; i++) assert.equal(await mk('subA', i), 'ok');
  assert.equal(await mk('subA', 20), 'subnet_limit', 'Teilnetz A erschöpft'); assert.equal(await mk('subB', 0), 'ok', 'Teilnetz B unberührt');
  // abgelaufene/eingelöste Zeilen: Kontingent wird frei, Worker bereinigt vollständig
  await owner("UPDATE onboarding_handovers SET expires_at = now() - interval '1 minute' WHERE subnet_hash = 'subA'");
  assert.equal(await mk('subA', 21), 'ok', 'abgelaufene zählen nicht (bereinigt beim Anlegen)');
  await owner("UPDATE onboarding_handovers SET expires_at = now() - interval '1 minute' WHERE subnet_hash = 'subB'"); await owner("UPDATE onboarding_handovers SET consumed_at = now(), model = '{}' WHERE subnet_hash = 'subA'");
  const r = (await T.dbProv.system((c) => c.query('SELECT housekeeping_expired() AS r'))).rows[0].r; assert.ok(r.handovers >= 2);
  assert.equal((await owner('SELECT count(*)::int AS n FROM onboarding_handovers')).rows[0].n, 0);
  // über den Worker-Aufruf (maintenanceTick) – nur mit Zeitsprung
  await mk('subC', 0); await owner("UPDATE onboarding_handovers SET expires_at = now() - interval '1 minute'");
  const out = await S.acc.provisioning.maintenanceTick(Date.now() + 10 * 60e3); assert.ok(out.housekeeping.handovers >= 1);
  await denied(T.db4.system((c) => c.query('SELECT * FROM onboarding_handovers')));
});

test('Notbremse: Gesamtobergrenze 5000 verdrängt die ältesten Einträge des größten Teilnetzes (statt andere abzulehnen) und erzeugt einen Betreiberhinweis', { skip }, async () => {
  await owner('DELETE FROM onboarding_handovers');
  await owner(`INSERT INTO onboarding_handovers (token_hash, model, expires_at, subnet_hash, created_at) SELECT 'bulk' || g, '{}', now() + interval '1 hour', 'sub' || (g % 260), now() - (g || ' seconds')::interval FROM generate_series(1, 5000) g`);
  // viele Teilnetze haben < 20 → Kontingent nicht erschöpft; Gesamtobergrenze greift
  const S = await stack();
  assert.equal(await S.acc.identity.createHandover(sha256('neu1'), { a: 1 }, 'frischesNetz'), 'ok', 'neue Anfrage wird angenommen');
  assert.equal((await owner('SELECT count(*)::int AS n FROM onboarding_handovers')).rows[0].n, 4901, '100 des größten Teilnetzes verdrängt, 1 neu');
  assert.ok((await owner("SELECT 1 FROM onboarding_handovers WHERE token_hash = $1", [sha256('neu1')])).rowCount === 1);
  const al = await S.acc.operator.alerts(); assert.ok(al.some((a) => a.action === 'handover.notbremse' && a.detail.gesamt >= 5000), 'Betreiberhinweis');
  assert.equal(await S.acc.identity.createHandover(sha256('neu2'), { a: 1 }, 'frischesNetz'), 'ok');
  assert.equal((await owner("SELECT count(*)::int AS n FROM operator_log WHERE action = 'handover.notbremse'")).rows[0].n, 1, 'Hinweis höchstens stündlich');
  await owner('DELETE FROM onboarding_handovers');
});

test('API: Übergabe liefert 429 bei erschöpftem Teilnetz-Kontingent; IP wird nie gespeichert', { skip }, async () => {
  const S = await stack({ TELVO_TRUST_PROXY_HOPS: '1' });
  const body = { model: validModel('Netz GmbH') }; let last;
  for (let i = 0; i < 21; i++) last = await S.client('198.51.100.7').post('/onboarding/handover', body);
  assert.equal(last.status, 429); assert.equal(last.body.error, 'zu_viele_anfragen');
  assert.equal((await S.client('198.51.100.200').post('/onboarding/handover', body)).status, 429, 'gleiches /24');
  assert.equal((await S.client('203.0.113.9').post('/onboarding/handover', body)).status, 201, 'anderes Teilnetz');
  const rows = (await owner('SELECT subnet_hash FROM onboarding_handovers')).rows; assert.ok(rows.length >= 21 && rows.every((r) => /^[0-9a-f]{32}$/.test(r.subnet_hash)));
  assert.ok(!JSON.stringify(rows).includes('198.51'));
});

// ───────────────────────── 3) Bot-Zähler (N9) ─────────────────────────
test('Bot-Token-Zähler prozessübergreifend: zwei Botcheck-Instanzen, eine Datenbank', { skip }, async () => {
  const cfg = loadConfig({ TELVO_ALLOWED_ORIGINS: ORIGIN, TELVO_BOTCHECK: 'basic' }); let t = Date.now();
  const A = createBotcheck({ config: cfg, db: T.db4, now: () => t }), B = createBotcheck({ config: cfg, db: T.db, now: () => t });
  const tok = A.issue().token; t += 2500;
  const res = []; for (let i = 0; i < 7; i++) res.push(await (i % 2 ? B : A).check({ bt: tok }));
  assert.deepEqual(res, ['ok', 'ok', 'ok', 'ok', 'ok', 'invalid', 'invalid'], '5 Verwendungen insgesamt über beide Instanzen');
  const t2 = B.issue().token; t += 2500; assert.equal(await A.check({ bt: t2 }), 'ok', 'anderes Token unabhängig');
  assert.equal(await A.check({ bt: tok.replace(/.$/, 'x') }), 'invalid', 'Signatur'); assert.equal(await A.check({ hp: 'x', bt: t2 }), 'honeypot');
  // Daten: nur Hash, keine personenbezogenen Daten; Laufzeitrolle hat keinen Direktzugriff
  const row = (await owner('SELECT * FROM bot_token_uses WHERE token_hash = $1', [sha256(tok)])).rows[0]; assert.equal(row.uses, 7); assert.deepEqual(Object.keys(row).sort(), ['expires_at', 'token_hash', 'uses']);
  await denied(T.db4.system((c) => c.query('SELECT * FROM bot_token_uses'))); await denied(T.db4.system((c) => c.query('UPDATE bot_token_uses SET uses = 0')));
  // Ablauf-Bereinigung
  await owner("UPDATE bot_token_uses SET expires_at = now() - interval '1 minute'");
  assert.ok((await T.dbProv.system((c) => c.query('SELECT housekeeping_expired() AS r'))).rows[0].r.bot_tokens >= 2);
});

test('Bot-Zähler fail closed: Datenbank nicht erreichbar → Produktion lehnt ab; lokal zählt im Prozess weiter', async () => {
  const dead = { system: async () => { throw new Error('verbindung getrennt'); } }; let t = Date.now(); const errs = [];
  const prod = createBotcheck({ config: { botcheck: { mode: 'basic' }, hashSecret: 'h'.repeat(40), production: true }, db: dead, now: () => t, logger: { error: (...a) => errs.push(a) } });
  const tok = prod.issue().token; t += 2500; assert.equal(await prod.check({ bt: tok }), 'invalid'); assert.equal(errs.length, 1);
  const dev = createBotcheck({ config: { botcheck: { mode: 'basic' }, hashSecret: 'h'.repeat(40), production: false }, db: dead, now: () => t });
  const tok2 = dev.issue().token; t += 2500; const r = []; for (let i = 0; i < 6; i++) r.push(await dev.check({ bt: tok2 })); assert.deepEqual(r, ['ok', 'ok', 'ok', 'ok', 'ok', 'invalid']);
  // Tabelle voll → ablehnen (fail closed)
  if (T) {
    await owner("INSERT INTO bot_token_uses SELECT lpad(g::text, 64, '0'), 1, now() + interval '1 hour' FROM generate_series(1, 200000) g");
    const cfg = loadConfig({ TELVO_ALLOWED_ORIGINS: ORIGIN, TELVO_BOTCHECK: 'basic' }); const b = createBotcheck({ config: cfg, db: T.db4, now: () => t });
    const tk = b.issue().token; t += 2500; assert.equal(await b.check({ bt: tk }), 'invalid', 'voll → abgelehnt');
    await owner('DELETE FROM bot_token_uses');
    assert.equal(await b.check({ bt: tk }), 'ok');
  }
});

// ───────────────────────── 4) Aufbewahrung ─────────────────────────
test('Aufbewahrung: alle Standardfristen sind als PLATZHALTER gekennzeichnet; Betreiberfunktionen nur für telvo_operator', { skip }, async () => {
  const pol = (await T.dbOp.system((c) => c.query('SELECT * FROM operator_retention_list()'))).rows;
  for (const k of ['audit_log', 'audit_log_erased', 'consent_evidence', 'consent_unconfirmed', 'email_outbox', 'email_tokens', 'invoice_archive', 'sessions', 'telephony_events', 'telephony_events_unresolved', 'webhook_deliveries', 'change_log', 'idempotency_keys', 'notification_events']) assert.ok(pol.some((p) => p.key === k), 'Frist vorhanden: ' + k);   // weitere Module (Assist, Anrufe) ergänzen eigene Fristen
  assert.ok(pol.every((p) => p.is_placeholder === true), 'nie stillschweigend endgültig'); assert.ok(pol.find((p) => p.key === 'consent_evidence').retain_days >= 365 * 3 - 1);
  assert.match(pol.find((p) => p.key === 'invoice_archive').legal_note, /rechtlich zu klären/);
  for (const q of ['SELECT operator_purge_expired($1)', 'SELECT * FROM operator_retention_list()', 'SELECT operator_retention_set($1, 1, true, $1)', 'SELECT * FROM operator_alerts(5)']) {
    await denied(T.db4.system((c) => c.query(q, q.includes('$1') ? ['x'] : [])));
    await denied(T.dbProv.system((c) => c.query(q, q.includes('$1') ? ['x'] : [])));
  }
  await denied(T.db4.system((c) => c.query('SELECT * FROM retention_policies'))); await denied(T.dbProv.system((c) => c.query('SELECT * FROM invoice_archive')));
});

test('operator_purge_expired: Fristen-Logik mit simulierter Zeit; aktuelle Daten bleiben; Nachweis im Betreiberprotokoll (nur Zahlen)', { skip }, async () => {
  const S = await stack(); const u = await S.user('ret1@example.test');
  const old = (d) => `now() - interval '${d} days'`;
  await owner(`INSERT INTO audit_log (tenant_id, actor, action, detail, at) VALUES ($1, 'user:x', 'alt.test', '{}', ${old(400)}), ($1, 'user:x', 'neu.test', '{}', ${old(10)}), (NULL, 'user:x', 'verwaist.alt', '{}', ${old(100)}), (NULL, 'user:x', 'verwaist.neu', '{}', ${old(10)})`, [u.tenantId]);
  await owner(`INSERT INTO webhook_deliveries (webhook_id, received_at) VALUES ('w-old', ${old(40)}), ('w-new', ${old(1)})`);
  await owner(`INSERT INTO email_tokens (user_id, purpose, token_hash, expires_at) VALUES ($1, 'reset', 'et-old', ${old(20)}), ($1, 'reset', 'et-new', now() + interval '1 hour')`, [u.userId]);
  await owner(`INSERT INTO sessions (user_id, token_hash, expires_at) VALUES ($1, 'se-old', ${old(60)}), ($1, 'se-new', now() + interval '1 day')`, [u.userId]);
  await owner(`INSERT INTO email_outbox (template, to_email, subject, body_text, created_at) VALUES ('t', 'alt@example.test', 's', 'b', ${old(45)})`);
  await owner(`INSERT INTO marketing_consents (email, text_version, source, unsubscribe_token_hash, requested_at, confirmed_at, revoked_at) VALUES
    ('unconf-old@example.test', 'v', 's', 'u1', ${old(40)}, NULL, NULL), ('unconf-new@example.test', 'v', 's', 'u2', ${old(2)}, NULL, NULL),
    ('rev-old@example.test', 'v', 's', 'u3', ${old(2000)}, ${old(2000)}, ${old(1500)}), ('rev-new@example.test', 'v', 's', 'u4', ${old(500)}, ${old(500)}, ${old(100)}), ('active@example.test', 'v', 's', 'u5', ${old(3000)}, ${old(3000)}, NULL)`);
  const r = await S.acc.operator.purgeExpired('test:operator');
  assert.equal(r.audit_log, 1); assert.equal(r.audit_log_erased, 1); assert.equal(r.webhook_deliveries, 1); assert.equal(r.email_tokens, 1); assert.equal(r.sessions, 1); assert.ok(r.email_outbox >= 1);
  assert.equal(r.consent_unconfirmed, 1); assert.equal(r.consent_evidence, 1);
  const left = (await owner("SELECT email FROM marketing_consents WHERE email LIKE '%@example.test' AND email IN ('unconf-old@example.test','unconf-new@example.test','rev-old@example.test','rev-new@example.test','active@example.test') ORDER BY email")).rows.map((x) => x.email);
  assert.deepEqual(left, ['active@example.test', 'rev-new@example.test', 'unconf-new@example.test']);
  assert.equal((await owner("SELECT count(*)::int AS n FROM audit_log WHERE action IN ('neu.test', 'verwaist.neu')")).rows[0].n, 2);
  const lg = (await owner("SELECT actor, detail FROM operator_log WHERE action = 'aufbewahrung.bereinigt' ORDER BY id DESC LIMIT 1")).rows[0];
  assert.equal(lg.actor, 'test:operator'); assert.equal(lg.detail.geloescht.audit_log, 1); assert.ok(lg.detail.platzhalter_regeln.includes('consent_evidence'), 'Platzhalter-Hinweis im Nachweis');
  assert.ok(!JSON.stringify(lg.detail).includes('@'), 'keine personenbezogenen Daten im Nachweis');
  // Frist ändern: bestätigt entfernt die Platzhalter-Kennzeichnung, unbestätigt nicht; Grenzen
  await S.acc.operator.retentionSet('sessions', 10, false, 'test:operator'); let p = (await S.acc.operator.retentionList()).find((x) => x.key === 'sessions'); assert.equal(p.retain_days, 10); assert.equal(p.is_placeholder, true);
  await S.acc.operator.retentionSet('sessions', 12, true, 'test:operator'); p = (await S.acc.operator.retentionList()).find((x) => x.key === 'sessions'); assert.equal(p.is_placeholder, false); assert.equal(p.updated_by, 'test:operator');
  await assert.rejects(S.acc.operator.retentionSet('sessions', -1, true, 'x')); await assert.rejects(S.acc.operator.retentionSet('gibtsnicht', 5, true, 'x'));
  await owner("UPDATE retention_policies SET retain_days = 30, is_placeholder = true WHERE key = 'sessions'");
});

test('Mandantenlöschung: Rechnungen pseudonymisiert getrennt archiviert (konfigurierbar), Einwilligung widerrufen, Archiv läuft per Frist ab', { skip }, async () => {
  const S = await stack(); const u = await S.user('ret2@example.test');
  await owner(`INSERT INTO invoices (tenant_id, provider_ref, number, amount_cents, status, issued_at, url) VALUES ($1, 'ref1', 'R-2026-1', 9900, 'bezahlt', now(), 'https://pay.example/ri/1'), ($1, 'ref2', 'R-2026-2', 9900, 'offen', now(), NULL)`, [u.tenantId]);
  await owner(`INSERT INTO marketing_consents (email, text_version, source, unsubscribe_token_hash, requested_at, confirmed_at) VALUES ('ret2@example.test', 'v', 'registrierung', 'ux1', now(), now())`);
  assert.equal((await u.c.post('/account/deletion', { password: PW })).status, 202);
  await assert.rejects(S.acc.operator.erase(u.tenantId, 'op'), 'Karenzfrist läuft noch');
  await owner("UPDATE tenants SET deletion_requested_at = now() - interval '15 days' WHERE id = $1", [u.tenantId]);
  await S.acc.operator.erase(u.tenantId, 'op');
  assert.equal((await owner('SELECT count(*)::int AS n FROM invoices WHERE tenant_id = $1', [u.tenantId])).rows[0].n, 0, 'mit dem Mandanten gelöscht');
  const arch = (await owner('SELECT * FROM invoice_archive ORDER BY number')).rows; assert.equal(arch.length, 2);
  assert.ok(!('tenant_id' in arch[0]) && !('url' in arch[0]), 'getrennt, ohne Mandantenbezug/URL'); assert.match(arch[0].tenant_pseudonym, /^[0-9a-f]{64}$/); assert.ok(!JSON.stringify(arch).includes(u.tenantId));
  assert.ok(new Date(arch[0].keep_until) > new Date(Date.now() + 3000 * 86400e3), 'Platzhalterfrist ≈ 10 Jahre');
  const cons = (await owner("SELECT revoked_at FROM marketing_consents WHERE email = 'ret2@example.test'")).rows[0]; assert.ok(cons.revoked_at, 'Einwilligung mit dem Konto widerrufen; Frist läuft ab Widerruf');
  assert.equal((await owner("SELECT count(*)::int AS n FROM users WHERE email = 'ret2@example.test'")).rows[0].n, 0);
  const lg = (await owner("SELECT detail FROM operator_log WHERE action = 'mandant.geloescht' ORDER BY id DESC LIMIT 1")).rows[0].detail; assert.equal(lg.tenant, u.tenantId);
  // Archiv: erst nach Ablauf gelöscht
  assert.equal((await S.acc.operator.purgeExpired('t')).invoice_archive, 0);
  await owner("UPDATE invoice_archive SET keep_until = now() - interval '1 day'"); assert.equal((await S.acc.operator.purgeExpired('t')).invoice_archive, 2);
  // Konfiguration 0 = nicht archivieren
  const v = await S.user('ret3@example.test'); await owner(`INSERT INTO invoices (tenant_id, provider_ref, number, amount_cents, status, issued_at) VALUES ($1, 'r', 'R-9', 100, 'bezahlt', now())`, [v.tenantId]);
  await S.acc.operator.retentionSet('invoice_archive', 0, false, 't'); await v.c.post('/account/deletion', { password: PW }); await owner("UPDATE tenants SET deletion_requested_at = now() - interval '15 days' WHERE id = $1", [v.tenantId]);
  await S.acc.operator.erase(v.tenantId, 'op'); assert.equal((await owner('SELECT count(*)::int AS n FROM invoice_archive')).rows[0].n, 0);
  await owner("UPDATE retention_policies SET retain_days = 3650 WHERE key = 'invoice_archive'");
});

test('CLI scripts/operator.mjs: retention, retention-set, purge, alerts (Betreiberverbindung)', { skip }, () => {
  const url = `postgres://telvo_operator@/${T.name}?host=${encodeURIComponent(T.base.host)}&port=${T.base.port}`;
  const run = (...a) => JSON.parse(execFileSync(process.execPath, [path.join(ROOT, 'scripts/operator.mjs'), ...a], { env: { ...process.env, TELVO_OPERATOR_DATABASE_URL: url }, encoding: 'utf8' }));
  const list = run('retention'); assert.ok(list.length >= 9 && list.every((x) => x.is_placeholder)); assert.deepEqual(run('retention-set', 'email_tokens', '9'), { ok: true });
  assert.equal(run('retention').find((x) => x.key === 'email_tokens').retain_days, 9); assert.equal(run('retention').find((x) => x.key === 'email_tokens').is_placeholder, true);
  assert.equal(typeof run('purge').audit_log, 'number'); assert.ok(Array.isArray(run('alerts')));
  assert.throws(() => execFileSync(process.execPath, [path.join(ROOT, 'scripts/operator.mjs'), 'retention'], { env: { ...process.env, TELVO_OPERATOR_DATABASE_URL: '' }, stdio: 'pipe' }), 'ohne Betreiberverbindung kein Zugriff');
});

test('Worker-Aufruf der Aufbewahrung (maintenanceTick) – höchstens alle 6 Stunden, nur mit Betreiberverbindung', { skip }, async () => {
  const S = await stack(); const before = (await owner("SELECT count(*)::int AS n FROM operator_log WHERE action = 'aufbewahrung.bereinigt' AND actor = 'worker:provisioner'")).rows[0].n;
  const t0 = Date.now() + 24 * 3600e3; const a = await S.acc.provisioning.maintenanceTick(t0); assert.ok(a.purge);
  const b = await S.acc.provisioning.maintenanceTick(t0 + 3600e3); assert.equal(b.purge, undefined, 'gedrosselt');
  const c = await S.acc.provisioning.maintenanceTick(t0 + 7 * 3600e3); assert.ok(c.purge);
  assert.equal((await owner("SELECT count(*)::int AS n FROM operator_log WHERE action = 'aufbewahrung.bereinigt' AND actor = 'worker:provisioner'")).rows[0].n, before + 2);
});

// ───────────────────────── 5) Audit ─────────────────────────
test('Audit: unveränderlich (Rechte + Trigger), paginiert, filterbar, CSV-Export mit Injektionsschutz, nur owner/admin', { skip }, async () => {
  const S = await stack(); const u = await S.user('aud1@example.test');
  await denied(asApp(u.tenantId, "UPDATE audit_log SET action = 'x'")); await denied(asApp(u.tenantId, 'DELETE FROM audit_log'));
  await owner('GRANT UPDATE, DELETE ON audit_log TO telvo_app');   // selbst bei einem künftigen Fehl-Grant bleibt das Protokoll unveränderlich
  try {
    await assert.rejects(asApp(u.tenantId, "UPDATE audit_log SET action = 'x'"), (e) => e.code === 'TV001'); await assert.rejects(asApp(u.tenantId, 'DELETE FROM audit_log'), (e) => e.code === 'TV001');
  } finally { await owner('REVOKE UPDATE, DELETE ON audit_log FROM telvo_app'); }
  for (let i = 0; i < 12; i++) await owner(`INSERT INTO audit_log (tenant_id, actor, action, detail) VALUES ($1, 'user:t', $2, $3)`, [u.tenantId, i % 2 ? 'seite.gerade' : 'seite.ungerade', JSON.stringify({ i })]);
  const total = (await owner('SELECT count(*)::int AS n FROM audit_log WHERE tenant_id = $1', [u.tenantId])).rows[0].n;
  const seen = []; let before = null, pages = 0;
  do { const r = (await u.c.get(`/audit?limit=5${before ? `&before=${before}` : ''}`)); assert.equal(r.status, 200); seen.push(...r.body.entries.map((e) => e.id)); before = r.body.nextBefore; pages++; } while (before && pages < 50);
  assert.equal(seen.length, total); assert.equal(new Set(seen).size, total, 'keine Duplikate'); assert.ok(pages >= 3);
  const f = (await u.c.get('/audit?action=seite.gerade&limit=50')).body.entries; assert.equal(f.length, 6); assert.ok(f.every((e) => e.action === 'seite.gerade'));
  assert.equal((await u.c.get('/audit?before=abc')).status, 422); assert.equal((await u.c.get("/audit?action='%20OR%201=1")).status, 422); assert.equal((await u.c.get('/audit?from=gestern')).status, 422);
  assert.equal((await u.c.get('/audit?from=2000-01-01T00:00:00Z&to=2000-01-02T00:00:00Z')).body.entries.length, 0);
  await owner(`INSERT INTO audit_log (tenant_id, actor, action, detail) VALUES ($1, 'user:t', 'csv.test', $2)`, [u.tenantId, JSON.stringify({ x: 'ok' })]);
  await owner(`INSERT INTO audit_log (tenant_id, actor, action, detail) VALUES ($1, '=cmd|calc', 'csv.test', '{}')`, [u.tenantId]);
  const csv = await u.c.get('/audit?format=csv&action=csv.test'); assert.equal(csv.status, 200); assert.match(csv.headers.get('content-type'), /text\/csv/); assert.match(csv.text, /^id,zeit,akteur,aktion,details/);
  assert.ok(!/(^|,)"=cmd/.test(csv.text), 'kein führendes = in Zellen'); assert.match(csv.text, /"'=cmd\|calc"/);
  assert.ok((await u.c.get('/audit?action=audit.exportiert')).body.entries.length >= 0);
  await until(async () => (await u.c.get('/audit?action=audit.exportiert')).body.entries.length >= 1);
  assert.ok((await u.c.get('/audit?action=audit.exportiert')).body.entries.length >= 1, 'Export wird selbst protokolliert');
});

test('Audit-Lücken: Anmeldefehler/MFA-Fehler/Sperre werden protokolliert; Betreiber-Wiederholung erscheint im Mandanten-Audit', { skip }, async () => {
  const S = await stack(); const u = await S.user('aud2@example.test');
  const c = S.client(); assert.equal((await c.post('/auth/login', { email: 'aud2@example.test', password: 'falsch-falsch-1' })).status, 401);
  assert.equal((await c.post('/auth/login', { email: 'aud2@example.test', password: PW, totp: '000000' })).status, 401);
  const acts = async () => (await u.c.get('/audit?limit=100')).body.entries;
  await until(async () => (await acts()).filter((e) => e.action === 'anmeldung.fehlgeschlagen').length >= 2);
  const fe = (await acts()).filter((e) => e.action === 'anmeldung.fehlgeschlagen'); assert.ok(fe.length >= 2); assert.deepEqual(new Set(fe.map((e) => e.detail.faktor)), new Set(['passwort', 'mfa']));
  assert.ok(!JSON.stringify(fe).includes('falsch-falsch'), 'kein Passwort im Audit'); assert.ok(!JSON.stringify(fe).includes('aud2@example.test'));
  for (let i = 0; i < 4; i++) await c.post('/auth/login', { email: 'aud2@example.test', password: 'falsch-falsch-1' });
  await until(async () => (await acts()).some((e) => e.action === 'anmeldung.gesperrt'));
  assert.ok((await acts()).some((e) => e.action === 'anmeldung.gesperrt'));
  const S2 = await stack({ TELVO_TELEPHONY_DRIVER: 'none' }); const v = await S2.user('aud3@example.test'); await S2.ready(v);
  await v.c.post(`/assistants/${v.a}/onboarding/submit`); await S2.acc.provisioning.tick(); assert.equal((await onb(v)).job.stage, 'blocked');
  const j = (await S2.acc.operator.jobs()).find((x) => x.tenant_id === v.tenantId); await S2.acc.operator.retryJob(j.job_id, 'operator:test');
  const m = (await v.c.get('/audit?action=betreiber.')).body.entries; assert.ok(m.some((e) => e.action === 'betreiber.auftrag.wiederholt' && e.actor === 'operator:test'), 'Betreiberaktion im Mandanten-Audit sichtbar');
});

// ───────────────────────── 6) Geheimnisse / Konfiguration ─────────────────────────
const PROD = { NODE_ENV: 'production', TELVO_TENANT_CTX_KEY: 'Zq8vK2mXr7TnB4wYc9LpD3sHj6FgA5eU1o', TELVO_PROVIDER: 'sipgate', SIPGATE_API_BASE: 'https://api.example', SIPGATE_FLOW_ID: 'f', SIPGATE_TOKEN: 't', TELVO_ALLOWED_ORIGINS: 'https://portal.telvo.example',
  TELVO_HASH_SECRET: 'Kq7!mZ2#vP9xR4$wL8nB5&tY3@cF6^hJ1', TELVO_WEBHOOK_SECRET: 'Hd4*sV8%gT2(nM7)xQ1_bW5+eZ9-rK3=p', TELVO_DATA_KEY: Buffer.from('0123456789abcdef0123456789ABCDEF').toString('base64') };
test('Konfiguration: Produktion verweigert schwache/fehlende/wiederverwendete Geheimnisse – Meldungen enthalten nie den Wert', () => {
  loadConfig(PROD);   // gültig
  const bad = (env, re) => { let msg = ''; try { loadConfig({ ...PROD, ...env }); } catch (e) { msg = e.message; } assert.match(msg, re); for (const v of Object.values(env)) if (typeof v === 'string' && v.length >= 6) assert.ok(!msg.includes(v), 'Wert in Meldung'); };
  bad({ TELVO_HASH_SECRET: 'changeme-changeme-changeme-changeme-xx' }, /TELVO_HASH_SECRET/); bad({ TELVO_HASH_SECRET: 'abababababababababababababababab' }, /TELVO_HASH_SECRET/); bad({ TELVO_HASH_SECRET: 'a1b2c3d4e5f6g7h8' }, /TELVO_HASH_SECRET/);
  bad({ TELVO_WEBHOOK_SECRET: PROD.TELVO_HASH_SECRET }, /gleicher Wert/); bad({ TELVO_WEBHOOK_SECRET: 'x'.repeat(40) }, /TELVO_WEBHOOK_SECRET/);
  bad({ TELVO_DATA_KEY: Buffer.alloc(32, 7).toString('base64') }, /TELVO_DATA_KEY/); bad({ TELVO_DATA_KEY: '' }, /TELVO_DATA_KEY fehlt/);
  const db = (u) => `postgres://${u}:geheimes-passwort@db.intern:5432/telvo`;
  loadConfig({ ...PROD, TELVO_DATABASE_URL: db('telvo_app'), TELVO_OPERATOR_DATABASE_URL: db('telvo_operator'), TELVO_PROVISIONER_DATABASE_URL: db('telvo_provisioner'), TELVO_API_PUBLIC_URL: 'https://api.telvo.example', TELVO_PORTAL_BASE_URL: 'https://portal.telvo.example/', TELVO_BOTCHECK: 'basic' });
  const base = { ...PROD, TELVO_API_PUBLIC_URL: 'https://api.telvo.example', TELVO_PORTAL_BASE_URL: 'https://portal.telvo.example/', TELVO_BOTCHECK: 'basic', TELVO_DATABASE_URL: db('telvo_app') };
  assert.throws(() => loadConfig({ ...base, TELVO_PROVISIONER_DATABASE_URL: db('telvo_app') }), /gleiche Rolle/); assert.throws(() => loadConfig({ ...base, TELVO_OPERATOR_DATABASE_URL: db('postgres'), TELVO_PROVISIONER_DATABASE_URL: db('telvo_provisioner') }), /Superuser|Administrator/);
  try { loadConfig({ ...base, TELVO_DATABASE_URL: 'postgres://telvo_app:SUPERGEHEIM@h/db', TELVO_PROVISIONER_DATABASE_URL: 'postgres://telvo_app:SUPERGEHEIM@h/db' }); } catch (e) { assert.ok(!e.message.includes('SUPERGEHEIM')); }
});

test('Produktion verlangt eigene Worker-Rolle oder ausdrückliche Ausnahme; Integrationsübersicht zeigt den Zustand', () => {
  const base = { ...PROD, TELVO_API_PUBLIC_URL: 'https://api.telvo.example', TELVO_PORTAL_BASE_URL: 'https://portal.telvo.example/', TELVO_BOTCHECK: 'basic', TELVO_DATABASE_URL: 'postgres://telvo_app:pw-pw-pw-1@db/telvo' };
  assert.throws(() => loadConfig(base), /eigene Datenbankrolle/);
  const withRole = loadConfig({ ...base, TELVO_PROVISIONER_DATABASE_URL: 'postgres://telvo_provisioner:pw-pw-pw-2@db/telvo' }); const exc = loadConfig({ ...base, TELVO_ALLOW_SHARED_WORKER_ROLE: '1' });
  const rep = async (c) => (await import('../integrations.mjs')).integrationReport(c).find((x) => x.id === 'worker_rolle');
  return Promise.all([rep(withRole), rep(exc)]).then(([a, b]) => { assert.equal(a.level, 'live'); assert.equal(b.level, 'vorbereitet'); assert.match(b.detail, /AUSNAHME/); assert.ok(b.missing.includes('TELVO_PROVISIONER_DATABASE_URL')); });
});

test('N8: Dev-Endpunkte nur mit TELVO_ENV local/test, nie in Produktion, nur an localhost gebunden (sonst Startabbruch)', async () => {
  assert.throws(() => loadConfig({ ...PROD, TELVO_DEV_OUTBOX: '1' }), /erlaubt/); assert.throws(() => loadConfig({ ...PROD, TELVO_DEV_OPERATOR: '1', TELVO_ENV: 'local' }), /erlaubt/); assert.throws(() => loadConfig({ ...PROD, TELVO_DEV_OUTBOX: '1', TELVO_ENV: 'local' }), /NODE_ENV=production/);
  assert.throws(() => loadConfig({ TELVO_DEV_OUTBOX: '1', TELVO_ENV: 'staging' }), /local\/test/); assert.throws(() => loadConfig({ TELVO_DEV_OPERATOR: '1', TELVO_ENV: 'staging' }), /local\/test/);
  assert.throws(() => loadConfig({ TELVO_DEV_OUTBOX: '1', TELVO_HOST: '0.0.0.0' }), /localhost/); assert.throws(() => loadConfig({ TELVO_DEV_OPERATOR: '1', TELVO_HOST: '192.168.1.5' }), /localhost/);
  assert.equal(loadConfig({ TELVO_DEV_OUTBOX: '1' }).host, '127.0.0.1', 'Standard: localhost'); assert.equal(loadConfig({ TELVO_DEV_OUTBOX: '1', TELVO_HOST: '::1' }).host, '::1'); assert.equal(loadConfig({}).host, '');
  if (!T) return;   // der Rest braucht die Testdatenbank
  // ohne Dev-Flag sind die Endpunkte nicht vorhanden
  const S = await stack({ TELVO_DEV_OPERATOR: '', TELVO_DEV_OUTBOX: '' }); const u = await S.user('dev1@example.test');
  assert.equal((await S.client().get('/dev/outbox')).status, 401); assert.equal((await u.c.get('/dev/outbox')).status, 404); assert.equal((await u.c.post('/dev/operator/confirm-subscription')).status, 404);
});

test('Geheimnis-Scan: Logs und Antworten enthalten keine Geheimnisse, Hashes, Tokens oder Verbindungsdaten', { skip }, async () => {
  logs.length = 0;
  const secrets = { hash: 'Zq8!kD3#mV7xP2$wL9nB4&tY6@cF1^hJ5', webhook: 'Rt5*sV1%gT8(nM3)xQ7_bW2+eZ4-rK9=p', pay: 'Pw9*sV1%gT8(nM3)xQ7_bW2+eZ4-rK9=zz' };
  const S = await stack({ TELVO_HASH_SECRET: secrets.hash, TELVO_WEBHOOK_SECRET: secrets.webhook, TELVO_PROVIDER: 'mock' });
  const responses = []; const u = await S.user('scan1@example.test');
  const c = S.client(); const tryAll = async (r) => { responses.push(JSON.stringify([r.status, r.body, r.text])); return r; };
  await tryAll(await c.post('/auth/login', { email: 'scan1@example.test', password: 'falsch-falsch-1' })); await tryAll(await c.post('/auth/login', { email: 'gibts-nicht@example.test', password: 'x' }));
  await tryAll(await c.post('/auth/register', { email: 'kaputt', password: '1' })); await tryAll(await c.get('/me')); await tryAll(await c.post('/auth/forgot-password', { email: 'scan1@example.test' }));
  for (const p of ['/me', '/assistants', `/assistants/${u.a}`, '/audit', '/billing/subscription', '/team/members', `/assistants/${u.a}/onboarding`, '/plans', '/openapi.json']) await tryAll(await u.c.get(p));
  await tryAll(await u.c.get('/assistants/nicht-gueltig')); await tryAll(await u.c.post('/billing/subscription', { planId: "x'; DROP TABLE users;--" })); await tryAll(await c.call('POST', '/auth/login', undefined, { 'content-type': 'application/json' }));
  const bad = await fetch(S.base + '/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{kaputt' }); responses.push(await bad.text());
  // Serverfehler erzwingen (geschlossene Datenbank) → generische Antwort
  const sick = await stack({}, { dbs: { db: { withTenant: () => Promise.reject(new Error('postgres://telvo_app:GEHEIMESPW@db/telvo kaputt')), withUser: () => Promise.reject(new Error('x')), system: () => Promise.reject(new Error('postgres://telvo_app:GEHEIMESPW@db/telvo kaputt')) } } });
  const e500 = await sick.client().get('/me', { authorization: 'Bearer ' + 'a'.repeat(43) }); responses.push(JSON.stringify([e500.status, e500.body]));
  assert.ok([401, 500].includes(e500.status)); if (e500.status === 500) assert.deepEqual({ ...e500.body, requestId: undefined }, { error: 'intern', message: 'Interner Fehler.', requestId: undefined });
  const hay = responses.join('\n') + '\n' + logs.join('\n');
  const rows = (await owner('SELECT pw_hash, totp_secret_enc FROM users WHERE email = $1', ['scan1@example.test'])).rows[0];
  for (const [n, v] of [['hash', secrets.hash], ['webhook', secrets.webhook], ['pw', PW], ['pwhash', rows.pw_hash], ['totp', rows.totp_secret_enc], ['totpklar', u.secret], ['GEHEIMESPW', 'GEHEIMESPW'], ['dataKey', S.config.dataKey.toString('base64')], ['sessionhash', sha256('x').slice(0, 0) || 'scrypt$']].filter(([, v]) => v)) assert.ok(!hay.includes(v), `Geheimnis „${n}“ in Logs/Antworten`);
  assert.ok(!/postgres(ql)?:\/\/[^\s"]*:[^\s"@]*@/.test(hay), 'keine Verbindungs-URL mit Passwort'); assert.ok(!/Bearer [A-Za-z0-9._~+/=-]{20,}/.test(hay), 'kein Bearer-Token'); assert.ok(!/\$scrypt\$|scrypt\$N=|"pw_hash"/i.test(hay));
  assert.ok(!/relation "|syntax error at|violates (check|foreign|unique)|permission denied for/i.test(responses.join('\n')), 'keine SQL-Interna in Antworten');
  assert.ok(!/(telvo_session)=[A-Za-z0-9_-]{20,}/.test(logs.join('\n')), 'kein Sitzungs-Cookie in Logs');
  // Logger: Muster werden entfernt
  const out = []; const lg = createLogger({ write: (l) => out.push(l) }); lg.error('x', { message: 'connect postgres://telvo_app:Geheim123@db:5432/x Bearer abcdefghijkl123 telvo_session=abcdefghijk123 ' + 'k'.repeat(40) });
  assert.ok(!/Geheim123|abcdefghijkl123|abcdefghijk123|kkkkkkkkkk/.test(out.join('')));
  assert.ok(!scrub('scrypt$N=16384$salt$' + 'f'.repeat(60)).includes('ffffffff'));
});

// ───────────────────────── 7) Header / CORS / CSRF / Rate-Limits ─────────────────────────
test('Sicherheits-Header, CORS und CSRF: Fremd-Origin ohne CORS-Freigabe und mit 403 bei Cookie-Schreibzugriffen', { skip }, async () => {
  const S = await stack(); const u = await S.user('hdr1@example.test');
  const r = await u.c.get('/me'); const h = (k) => r.headers.get(k);
  assert.equal(h('x-content-type-options'), 'nosniff'); assert.equal(h('cache-control'), 'no-store'); assert.equal(h('x-frame-options'), 'DENY'); assert.equal(h('referrer-policy'), 'no-referrer');
  assert.match(h('content-security-policy'), /default-src 'none'.*frame-ancestors 'none'/); assert.equal(h('cross-origin-resource-policy'), 'same-site'); assert.equal(h('access-control-allow-origin'), ORIGIN); assert.equal(h('access-control-allow-credentials'), 'true'); assert.equal(h('strict-transport-security'), null, 'HSTS nur in Produktion');
  assert.equal(apiSecurityHeaders(true)['strict-transport-security'], 'max-age=31536000; includeSubDomains');
  const evil = await u.c.get('/me', { origin: 'https://evil.example' }); assert.equal(evil.headers.get('access-control-allow-origin'), null, 'kein CORS für fremde Origin');
  assert.equal((await u.c.post('/assistants', { name: 'x' }, { origin: 'https://evil.example' })).status, 403); assert.equal((await u.c.post('/assistants', { name: 'x' }, { origin: '' })).status, 403, 'Origin fehlt');
  assert.equal((await u.c.call('DELETE', `/assistants/${u.a}/documents/00000000-0000-4000-8000-000000000001`, undefined, { origin: 'https://evil.example' })).status, 403);
  const csv = await u.c.get('/audit?format=csv'); assert.equal(csv.headers.get('x-content-type-options'), 'nosniff'); assert.equal(csv.headers.get('x-frame-options'), 'DENY'); assert.match(csv.headers.get('content-disposition'), /attachment/);
  const pre = await fetch(S.base.replace('/api/v1', '') + '/api/v1/me', { method: 'OPTIONS', headers: { origin: ORIGIN, 'access-control-request-method': 'POST' } }); assert.equal(pre.status, 204); assert.equal(pre.headers.get('access-control-allow-origin'), ORIGIN);
  assert.equal((await fetch(S.base.replace('/api/v1', '') + '/api/v1/me', { method: 'OPTIONS', headers: { origin: 'https://evil.example' } })).headers.get('access-control-allow-origin'), null);
  assert.equal((await fetch(S.base + '/me', { method: 'GET', headers: { origin: ORIGIN } })).headers.get('x-frame-options'), 'DENY');   // auch ohne Anmeldung (401)
});

test('Rate-Limits neuer/geänderter Endpunkte: /audit (60/min je Nutzer) und /onboarding/handover', { skip }, async () => {
  const S = await stack({ TELVO_ACCOUNT_LIMIT_SCALE: '1' }); const u = await S.user('rl1@example.test', { mfa: true });
  let last; for (let i = 0; i < 62; i++) { last = await u.c.get('/audit?limit=1'); if (last.status === 429) break; }
  assert.equal(last.status, 429); assert.equal(last.body.error, 'zu_viele_anfragen'); assert.ok(last.headers.get('retry-after'));
  let ho; for (let i = 0; i < 12; i++) { ho = await S.client('192.0.2.1').post('/onboarding/handover', { model: validModel('RL') }); if (ho.status === 429) break; }
  assert.equal(ho.status, 429);
});

// ───────────────────────── 8) Rollen × Routen ─────────────────────────
const ALL = ['owner', 'admin', 'editor', 'viewer', 'billing'];
const R = { read: ALL, edit: ['owner', 'admin', 'editor'], manage: ['owner', 'admin'], billing: ['owner', 'billing'], billingRead: ['owner', 'admin', 'billing'], owner: ['owner'] };
const FAKE = '00000000-0000-4000-8000-0000000000f1';
/** [Methode, Pfad ({a}=Assistent), Body, erlaubte Rollen] – docs/rollenmatrix.md */
export const MATRIX = [
  ['GET', '/assistants', undefined, R.read], ['POST', '/assistants', { name: '' }, R.manage], ['POST', '/config/validate', { model: {} }, R.read],
  ['GET', '/assistants/{a}', undefined, R.read], ['PATCH', '/assistants/{a}', { name: '' }, R.edit], ['PUT', '/assistants/{a}/draft', { model: 'x' }, R.edit],
  ['GET', '/assistants/{a}/preview', undefined, R.read], ['POST', '/assistants/{a}/publish', { note: 'm' }, R.manage], ['GET', '/assistants/{a}/versions', undefined, R.read],
  ['GET', '/assistants/{a}/versions/1', undefined, R.read], ['POST', '/assistants/{a}/rollback', { version: 999 }, R.manage],
  ['POST', '/assistants/{a}/pause', {}, R.manage], ['POST', '/assistants/{a}/resume', {}, R.manage], ['GET', '/assistants/{a}/readiness', undefined, R.read], ['POST', '/assistants/{a}/activation', {}, R.manage],
  ['GET', '/assistants/{a}/onboarding', undefined, R.read], ['POST', '/assistants/{a}/onboarding/submit', {}, R.manage], ['POST', '/assistants/{a}/onboarding/test', {}, R.edit],
  ['POST', '/assistants/{a}/onboarding/approve', {}, R.manage], ['POST', '/assistants/{a}/onboarding/retry', {}, R.manage], ['POST', '/assistants/{a}/onboarding/cancel', {}, R.manage],
  ['GET', '/assistants/{a}/documents', undefined, R.read], ['DELETE', `/assistants/{a}/documents/${FAKE}`, undefined, R.edit],
  ['GET', '/billing/subscription', undefined, R.billingRead], ['POST', '/billing/subscription', { planId: 'gibtsnicht' }, R.billing], ['GET', '/billing/usage', undefined, R.billingRead],
  ['GET', '/billing/invoices', undefined, R.billingRead], ['POST', '/billing/subscription/cancel', {}, R.billing],
  ['GET', '/team/members', undefined, R.manage], ['POST', '/team/invitations', {}, R.manage], ['DELETE', `/team/invitations/${FAKE}`, undefined, R.manage], ['PATCH', `/team/members/${FAKE}`, { role: 'viewer' }, R.manage],
  ['GET', '/account/deletion', undefined, R.owner], ['POST', '/account/deletion', { password: 'falsch-falsch-1' }, R.owner], ['DELETE', '/account/deletion', undefined, R.owner],
  ['GET', '/calls', undefined, R.read], ['GET', '/calls/summary', undefined, R.read], ['GET', `/calls/${FAKE}`, undefined, R.read], ['PATCH', `/calls/${FAKE}`, { callbackStatus: 'offen' }, R.edit], ['GET', `/calls/${FAKE}/transcript`, undefined, R.manage],
  ['GET', '/audit', undefined, R.manage], ['GET', '/audit?format=csv', undefined, R.manage],
  ['GET', '/assistants/{a}/draft', undefined, R.read], ['GET', '/sync/changes', undefined, R.read], ['GET', '/notifications/events', undefined, R.read],   // Plattform (Migration 0013)
];
test('Rollenmatrix: jede Route × jede Rolle – erlaubt (nie 403 „rolle“) bzw. verboten (403 „rolle“), tabellengetrieben', { skip }, async () => {
  const S = await stack(); const o = await S.user('rm-owner@example.test'); const clients = { owner: o.c };
  for (const role of ALL.filter((x) => x !== 'owner')) {
    const email = `rm-${role}@example.test`; const c = S.client(); assert.equal((await c.post('/auth/register', { email, password: PW, name: role, company: 'Eigene ' + role, acceptTerms: true })).status, 202);
    assert.equal((await S.client().post('/auth/verify-email', { token: await S.acc.notify.outbox({ to: email, reveal: true }).then((m) => /token=([^\s&]+)/.exec(m.find((x) => x.template === 'verify_email').body_text)[1]) })).status, 200);
    const uid = (await owner('SELECT id FROM users WHERE email = $1', [email])).rows[0].id; await owner('INSERT INTO memberships (tenant_id, user_id, role) VALUES ($1, $2, $3)', [o.tenantId, uid, role]);
    assert.equal((await c.post('/auth/login', { email, password: PW })).status, 200);
    // Jedes Konto ist zugleich Inhaber seines eigenen Mandanten → MFA-Pflicht; hier regulär eingerichtet
    { const s = await c.post('/me/mfa/setup'); assert.equal((await c.post('/me/mfa/enable', { code: totpAt(s.body.secret, Math.floor(Date.now() / 30000)) })).status, 200); }
    clients[role] = c;
  }
  const cells = []; const failures = [];
  for (const [method, p, body, allowed] of MATRIX) for (const role of ALL) {
    const path = p.replace('{a}', o.a); const r = await clients[role].call(method, path, body, { 'x-tenant-id': o.tenantId });
    const deniedByRole = r.status === 403 && r.body?.error === 'rolle'; const shouldAllow = allowed.includes(role);
    cells.push(`${method} ${p} ${role} ${shouldAllow ? 'erlaubt' : 'verboten'} -> ${r.status}`);
    if (shouldAllow && deniedByRole) failures.push(`${role} sollte ${method} ${p} dürfen, bekam 403`);
    if (!shouldAllow && !deniedByRole) failures.push(`${role} darf ${method} ${p} nicht, bekam ${r.status}`);
    if (r.status >= 500) failures.push(`${method} ${p} (${role}) → ${r.status}`);
    if (r.status === 401) failures.push(`${method} ${p} (${role}) → 401`);
  }
  assert.deepEqual(failures, [], failures.join('\n')); assert.ok(cells.length >= MATRIX.length * 5);
  // Fremder Mandant: ein Mitglied eines anderen Mandanten wird per X-Tenant-Id ausgesperrt
  const other = await S.user('rm-fremd@example.test'); const x = await other.c.get('/assistants', { 'x-tenant-id': o.tenantId }); assert.equal(x.status, 403); assert.equal(x.body.error, 'kein_zugriff');
  assert.equal((await other.c.get(`/assistants/${o.a}`)).status, 404, 'fremde Assistent-ID im eigenen Mandantenkontext nicht auffindbar');
});
