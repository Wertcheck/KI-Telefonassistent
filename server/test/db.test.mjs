import test from 'node:test';
import assert from 'node:assert/strict';
import { testDb } from './helpers/pg.mjs';
import { platformRepo, tenantRepo } from '../db/repos.mjs';
import { migrate } from '../db/migrate.mjs';
import { isUuid } from '../db/index.mjs';

const T = await testDb();
const skip = T ? false : 'TELVO_TEST_PG_HOST nicht gesetzt (lokaler Testcluster: scripts/test-pg.sh start)';
test.after(async () => { if (T) await T.drop(); });

let A, B, plat, a, b;
test('Vorbereitung: zwei Mandanten', { skip }, async () => {
  plat = platformRepo(T.db);
  A = await plat.createTenant('Mandant A'); B = await plat.createTenant('Mandant B');
  assert.ok(isUuid(A) && isUuid(B) && A !== B);
  a = tenantRepo(T.db, A); b = tenantRepo(T.db, B);
  await a.knowledge.add({ title: 'Öffnungszeiten', body: 'Montag bis Freitag 8 bis 16 Uhr.' });
  await b.knowledge.add({ title: 'Geheim B', body: 'Interne Notiz von Mandant B.' });
  await a.routes.add({ did: '+4930111111', provider: 'test' });
  await b.routes.add({ did: '+4930222222', provider: 'test' });
});

/** Bewusst mandantenlose Tabellen (Konten, Sitzungen, Tokens, Mail-Ausgang, Marketing-Einwilligung, Tarifkatalog). Neue Tabellen gehören NICHT hierher, ohne dass dies begründet und geprüft wurde. */
const GLOBAL_TABLES = ['number_pool', 'onboarding_handovers', 'operator_log', 'users', 'sessions', 'email_tokens', 'email_outbox', 'marketing_consents', 'plans', 'plan_versions', 'email_suppressions', 'mail_events', 'device_push_tokens'];

test('Migration ist idempotent und prüft die Prüfsumme', { skip }, async () => {
  assert.deepEqual(await migrate({ ...T.base, user: 'telvo_owner' }), []);
  const o = await T.owner();
  const v = (await o.query('SELECT version FROM schema_migrations')).rows.map((r) => r.version); await o.end();
  assert.deepEqual(v, ['0001_core.sql', '0002_identity_config_billing.sql', '0003_hardening_billing_invites.sql', '0004_operator_role_erasure.sql', '0005_provisioning_onboarding.sql', '0006_security_retention.sql', '0007_billing_config.sql', '0008_telephony_mail.sql', '0009_document_extraction.sql', '0010_security_fixes.sql', '0011_signed_tenant_context.sql', '0012_assist.sql', '0013_platform_clients.sql', '0014_calls_history.sql', '0015_security_round3.sql']);
});

test('Laufzeitrolle: kein Superuser, kein BYPASSRLS, kein Eigentümer; FORCE RLS aktiv', { skip }, async () => {
  const o = await T.owner();
  const r = (await o.query("SELECT rolsuper, rolbypassrls, rolcreatedb, rolcreaterole FROM pg_roles WHERE rolname = 'telvo_app'")).rows[0];
  assert.deepEqual(r, { rolsuper: false, rolbypassrls: false, rolcreatedb: false, rolcreaterole: false });
  const own = (await o.query("SELECT count(*)::int AS n FROM pg_tables WHERE schemaname = 'public' AND tableowner = 'telvo_app'")).rows[0].n;
  assert.equal(own, 0);
  const rls = (await o.query("SELECT relname FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relkind = 'r' AND relname <> 'schema_migrations' AND relname <> ALL($1) AND NOT (relrowsecurity AND relforcerowsecurity)", [GLOBAL_TABLES])).rows;
  await o.end();
  assert.deepEqual(rls, [], 'Tabellen ohne ENABLE+FORCE ROW LEVEL SECURITY');
});

test('1) Lesen/Ändern/Löschen fremder Zeilen betrifft nichts', { skip }, async () => {
  const mine = await a.knowledge.list();
  assert.equal(mine.length, 1); assert.equal(mine[0].title, 'Öffnungszeiten');
  const upd = await T.db.withTenant(A, (c) => c.query("UPDATE knowledge_items SET body = 'x' WHERE title = 'Geheim B'"));
  assert.equal(upd.rowCount, 0);
  const del = await T.db.withTenant(A, (c) => c.query("DELETE FROM knowledge_items WHERE title = 'Geheim B'"));
  assert.equal(del.rowCount, 0);
  assert.equal((await b.knowledge.list()).length, 1);
  assert.equal((await a.tenant()).name, 'Mandant A');
});

test('2) INSERT mit fremder tenant_id wird abgelehnt (WITH CHECK)', { skip }, async () => {
  await assert.rejects(T.db.withTenant(A, (c) => c.query("INSERT INTO knowledge_items (tenant_id, title, body) VALUES ($1, 'x', 'y')", [B])), /row-level security/);
  await assert.rejects(T.db.withTenant(A, (c) => c.query("INSERT INTO calls (tenant_id, direction) VALUES ($1, 'eingehend')", [B])), /row-level security/);
});

test('3) Ohne Kontext: null Zeilen, auch bei direkter Abfrage', { skip }, async () => {
  const r = await T.db.system((c) => c.query('SELECT (SELECT count(*) FROM knowledge_items) AS k, (SELECT count(*) FROM phone_routes) AS p, (SELECT count(*) FROM tenants) AS t, (SELECT count(*) FROM calls) AS c'));
  assert.deepEqual(Object.values(r.rows[0]).map(Number), [0, 0, 0, 0]);
  await assert.rejects(T.db.system((c) => c.query('SELECT * FROM webhook_deliveries')), /permission denied|row-level/);
});

test('4) Pool mit einer Verbindung: Kontext sickert nicht in die nächste Nutzung durch', { skip }, async () => {
  const pid = (r) => T.db.withTenant(r, async (c) => (await c.query('SELECT pg_backend_pid() AS p, current_setting($1, true) AS t', ['app.tenant_id'])).rows[0]);
  const x = await pid(A), y = await pid(B);
  assert.equal(x.p, y.p, 'dieselbe Verbindung erwartet');
  assert.equal(x.t, A); assert.equal(y.t, B);
  const after = await T.db.system(async (c) => (await c.query('SELECT pg_backend_pid() AS p, nullif(current_setting($1, true), \'\') AS t', ['app.tenant_id'])).rows[0]);
  assert.equal(after.p, x.p); assert.equal(after.t, null, 'Kontext nach COMMIT noch gesetzt');
});

test('5) Abgebrochene Transaktion: Kontext ist weg, nichts bleibt hängen', { skip }, async () => {
  await assert.rejects(T.db.withTenant(A, async (c) => { await c.query("INSERT INTO knowledge_items (tenant_id, title, body) VALUES (app_tenant(), 'rollback', 'x')"); throw new Error('boom'); }), /boom/);
  assert.equal((await a.knowledge.list()).length, 1);
  const t = await T.db.system(async (c) => (await c.query("SELECT nullif(current_setting('app.tenant_id', true), '') AS t")).rows[0].t);
  assert.equal(t, null);
});

test('6) Parallele Anfragen A/B über denselben Pool vermischen sich nicht', { skip }, async () => {
  const ra = tenantRepo(T.db4, A), rb = tenantRepo(T.db4, B);
  const jobs = [];
  for (let i = 0; i < 40; i++) jobs.push((i % 2 ? rb : ra).knowledge.list().then((rows) => [i % 2 ? 'B' : 'A', rows.map((r) => r.title)]));
  for (const [who, titles] of await Promise.all(jobs)) assert.deepEqual(titles, [who === 'A' ? 'Öffnungszeiten' : 'Geheim B']);
});

test('7) Ungültige Mandanten-IDs werden abgelehnt, Injektionsversuch wirkt nicht', { skip }, async () => {
  for (const bad of [undefined, null, '', "1' OR '1'='1", 'nicht-uuid', `${A}; DROP TABLE tenants`]) {
    await assert.rejects(T.db.withTenant(bad, async () => 1), /Ungültige Mandanten-ID/);
    assert.throws(() => tenantRepo(T.db, bad), /Ungültige Mandanten-ID/);
  }
  const r = await T.db.system((c) => c.query("SELECT set_config('app.tenant_id', 'kein-uuid', true); SELECT * FROM knowledge_items"));   // fail-closed seit 0011: ungültiger/ungesignierter Kontext → keine Zeilen
  assert.equal(r[1].rows.length, 0);
});

test('8) Routenauflösung: eindeutig, global eindeutige Nummer, minimale Rückgabe', { skip }, async () => {
  assert.deepEqual(await plat.resolveRoute('+4930111111'), { tenantId: A, routeStatus: 'aktiv', tenantStatus: 'entwurf' });
  assert.equal(await plat.resolveRoute('+4930999999'), null);
  await assert.rejects(b.routes.add({ did: '+4930111111' }), /duplicate key|unique/);          // Nummer von A kann B nicht belegen
  await assert.rejects(a.routes.add({ did: '0301234' }), /check constraint|violates/);          // nur E.164
});

test('Webhook-Dedup: erste Zustellung true, Duplikat false', { skip }, async () => {
  assert.equal(await plat.registerWebhook('wh_1'), true);
  assert.equal(await plat.registerWebhook('wh_1'), false);
  assert.equal(await plat.registerWebhook('wh_2'), true);
});

test('Audit-Log ist append-only; Call-Events deduplizieren nach event_id', { skip }, async () => {
  await a.audit.add('system', 'test');
  await assert.rejects(T.db.withTenant(A, (c) => c.query('UPDATE audit_log SET action = $1', ['x'])), /permission denied/);
  await assert.rejects(T.db.withTenant(A, (c) => c.query('DELETE FROM audit_log')), /permission denied/);
  const id = await a.calls.create({ sessionId: 'live_x', direction: 'eingehend', callerHash: 'h' });
  assert.equal(await a.events.add(id, { eventId: 'e1', type: 't' }), true);
  assert.equal(await a.events.add(id, { eventId: 'e1', type: 't' }), false);
  assert.equal(await a.events.add(id, { type: 'ohne_id' }), true);
});

test('Wissenssuche (deutsch, Volltext) bleibt im Mandanten', { skip }, async () => {
  const hit = await a.knowledge.search('Öffnungszeiten');
  assert.equal(hit.length, 1);
  assert.equal((await a.knowledge.search('Geheim')).length, 0);
  assert.equal((await b.knowledge.search('Geheim')).length, 1);
});

test('Mandantenlöschung kaskadiert, ohne B zu berühren', { skip }, async () => {
  const C = await plat.createTenant('Mandant C'); const c = tenantRepo(T.db, C);
  await c.knowledge.add({ title: 'weg', body: 'bald' });
  await assert.rejects(T.db.withTenant(C, (x) => x.query('DELETE FROM tenants')), (e) => e.code === '42501', 'Laufzeitrolle darf nicht löschen');
  await T.db.withTenant(C, (x) => x.query('UPDATE tenants SET deletion_requested_at = now()'));
  await assert.rejects(T.dbOp.system((x) => x.query('SELECT operator_erase_tenant($1, $2)', [C, 'test'])), (e) => e.code === 'TV001', 'Karenzfrist');
  const ow = await T.owner(); await ow.query("UPDATE tenants SET deletion_requested_at = now() - interval '15 days' WHERE id = $1", [C]); await ow.end();
  await T.dbOp.system((x) => x.query('SELECT operator_erase_tenant($1, $2)', [C, 'test']));
  assert.equal(await c.tenant(), null); assert.equal((await c.knowledge.list()).length, 0);
  assert.equal((await b.knowledge.list()).length, 1);
});
