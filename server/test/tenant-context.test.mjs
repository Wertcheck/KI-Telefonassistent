/* Signierter Mandantenkontext (Migration 0011, Befund M2): Angriffe mit reinem SQL-Zugriff als telvo_app UND telvo_provisioner.
   Der Angreifer kennt den Schlüssel nicht (er liegt im Node-Prozess); er kann GUCs frei setzen, aber keine gültige Signatur für einen fremden Mandanten bilden. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { testDb } from './helpers/pg.mjs';
import { createDb } from '../db/index.mjs';
import { migrate } from '../db/migrate.mjs';
import { createContextSigner, resolveTenantCtxKey, DEV_TENANT_CTX_KEY } from '../core/tenantctx.mjs';
import { loadConfig } from '../config.mjs';
import { validateSecrets } from '../core/secrets.mjs';

const T = await testDb({ isolated: true }); const skip = T ? false : 'TELVO_TEST_PG_HOST nicht gesetzt';
test.after(async () => { if (T) await T.drop(); });
const owner = async (sql, p) => { const c = await T.owner(); try { return await c.query(sql, p); } finally { await c.end(); } };
const WRONG = createContextSigner('Y'.repeat(20) + 'Zq8vK2mXr7TnB4wYc9L');            // anderer Schlüssel (Angreifer)
const REAL = createContextSigner(DEV_TENANT_CTX_KEY);                                // nur zur Erzeugung abgelaufener/zukünftiger Signaturen (Test kennt den Dev-Schlüssel)
const A = {}, B = {};
const FWD = (t) => ({ id: t.id, exp: t.exp, sig: t.sig });

/** SQL, das ein Angreifer in einer Kunden-Transaktion hätte: setzt die Kontext-GUCs frei und liest dann Daten. */
const forge = async (db, { id, exp, sig }, sql = 'SELECT title FROM knowledge_items ORDER BY title') => db.system(async (c) => {
  await c.query("SELECT set_config('app.tenant_id', $1, true), set_config('app.tenant_exp', $2, true), set_config('app.tenant_sig', $3, true)", [id, exp, sig]);
  return (await c.query(sql)).rows;
});
const asRole = { app: () => T.db4, prov: () => T.dbProv };
const future = (s) => String(Math.floor(Date.now() / 1000) + s);

test('Vorbereitung: zwei Mandanten mit Konten und Daten', { skip }, async () => {
  for (const [X, name] of [[A, 'A'], [B, 'B']]) {
    X.id = await T.db.system(async (c) => (await c.query('SELECT create_tenant($1) AS id', ['Mandant ' + name])).rows[0].id);
    X.user = (await owner("INSERT INTO users (email, pw_hash, display_name) VALUES ($1, 'scrypt$ORIGINAL' , $2) RETURNING id", [`${name.toLowerCase()}@test.invalid`, 'Person ' + name])).rows[0].id;
    await owner("INSERT INTO memberships (tenant_id, user_id, role) VALUES ($1, $2, 'owner')", [X.id, X.user]);
    await owner("INSERT INTO knowledge_items (tenant_id, kind, title, body) VALUES ($1, 'dokument:test', $2, 'x')", [X.id, 'Geheim ' + name]);
    await owner("INSERT INTO sessions (user_id, token_hash, expires_at) VALUES ($1, $2, now() + interval '1 day')", [X.user, 'h'.repeat(63) + name]);
    await owner("INSERT INTO email_outbox (template, to_email, subject, body_text, user_id) VALUES ('t', $1, 'Betreff', 'Text', $2)", [`${name.toLowerCase()}@test.invalid`, X.user]);
  }
  assert.deepEqual((await T.db4.withTenant(A.id, (c) => c.query('SELECT title FROM knowledge_items'))).rows.map((r) => r.title), ['Geheim A']);
  assert.equal(await T.db.contextKeyOk(), true);
});

for (const [rolle, get] of Object.entries(asRole)) {
  test(`${rolle}: fremde Mandanten-ID per set_config ohne Signatur → keine Zeilen`, { skip }, async () => {
    assert.deepEqual(await forge(get(), { id: B.id, exp: '', sig: '' }), []);
    assert.deepEqual(await forge(get(), { id: B.id, exp: future(300), sig: '0'.repeat(64) }), []);
    assert.deepEqual(await forge(get(), { id: B.id, exp: future(300), sig: 'zz' }), []);
    assert.deepEqual(await forge(get(), { id: "x' OR '1'='1", exp: future(300), sig: '0'.repeat(64) }), []);
    const none = await get().system(async (c) => (await c.query('SELECT app_tenant() AS t')).rows[0].t); assert.equal(none, null);
  });
  test(`${rolle}: Signatur des eigenen Mandanten auf einen anderen Mandanten umgebogen → keine Zeilen`, { skip }, async () => {
    const mine = await get().withTenant(A.id, async (c) => (await c.query("SELECT current_setting('app.tenant_exp') AS exp, current_setting('app.tenant_sig') AS sig")).rows[0]);
    assert.match(mine.sig, /^[0-9a-f]{64}$/);      // der Angreifer SIEHT seine eigene Signatur …
    assert.deepEqual(await forge(get(), { id: B.id, ...mine }), []);   // … sie gilt aber nur für den Mandanten A
    assert.deepEqual((await forge(get(), { id: A.id, ...mine })).map((r) => r.title), ['Geheim A']);
  });
  test(`${rolle}: mit falschem Schlüssel signiert, abgelaufen oder zu weit in der Zukunft → abgewiesen`, { skip }, async () => {
    const w = WRONG.sign('T', B.id); assert.deepEqual(await forge(get(), w), []);
    const old = createContextSigner(DEV_TENANT_CTX_KEY, { now: () => Date.now() - 3 * 3600 * 1000 }).sign('T', B.id);   // exp liegt in der Vergangenheit
    assert.deepEqual(await forge(get(), old), []);
    const far = createContextSigner(DEV_TENANT_CTX_KEY, { now: () => Date.now() + 5 * 3600 * 1000 }).sign('T', B.id);   // exp weiter als 1 h in der Zukunft
    assert.deepEqual(await forge(get(), far), []);
    assert.deepEqual((await forge(get(), REAL.sign('T', A.id))).map((r) => r.title), ['Geheim A']);   // Kontrolle: gültig signiert funktioniert
    const user = REAL.sign('U', B.id); assert.deepEqual(await forge(get(), { id: B.id, exp: user.exp, sig: user.sig }), []);   // Benutzer-MAC ist kein Mandanten-MAC (Domänentrennung)
  });
  test(`${rolle}: kein Zugriff auf Schlüsselmaterial und interne Funktionen`, { skip }, async () => {
    const q = (sql, p) => get().system((c) => c.query(sql, p));
    await assert.rejects(q('SELECT * FROM secret_material'), (e) => ['42501'].includes(e.code));
    await assert.rejects(q("SELECT tenant_bind_internal($1)", [B.id]), (e) => e.code === '42501');
    await assert.rejects(q("SELECT install_tenant_ctx_key($1)", ['K'.repeat(40)]), (e) => e.code === '42501');
    await assert.rejects(q('SELECT retire_tenant_ctx_prev_key()'), (e) => e.code === '42501');
    await assert.rejects(q('SELECT tenant_ctx_pads($1)', ['\\x00']), (e) => e.code === '42501');
    await assert.rejects(q('INSERT INTO secret_material (key, value) VALUES ($1, $2)', ['tenant_ctx_cur', '\\x00']), (e) => e.code === '42501');
  });
}

test('Verbindung wiederverwenden: Kontext (auch Sitzungswerte) sickert nicht in die nächste Transaktion', { skip }, async () => {
  // Angreifer setzt Kontext SITZUNGSWEIT (is_local = false) in einer Mandant-A-Transaktion; die Verbindung (Pool max 1) bleibt erhalten
  const pid1 = await T.db.withTenant(A.id, async (c) => {
    await c.query("SELECT set_config('app.tenant_id', $1, false), set_config('app.tenant_exp', current_setting('app.tenant_exp'), false), set_config('app.tenant_sig', current_setting('app.tenant_sig'), false), set_config('app.sys_sig', 'x', false)", [A.id]);
    return (await c.query('SELECT pg_backend_pid() AS p')).rows[0].p;
  });
  const after = await T.db.system(async (c) => (await c.query('SELECT pg_backend_pid() AS p, app_tenant() AS t, (SELECT count(*) FROM knowledge_items)::int AS k')).rows[0]);
  assert.equal(after.p, pid1, 'dieselbe Verbindung'); assert.equal(after.t, null); assert.equal(after.k, 0);
  const b = await T.db.withTenant(B.id, async (c) => (await c.query('SELECT title FROM knowledge_items')).rows.map((r) => r.title));
  assert.deepEqual(b, ['Geheim B']);
  const u = await T.db.withUser(A.user, async (c) => (await c.query('SELECT app_tenant() AS t, app_user() AS u')).rows[0]);
  assert.equal(u.t, null); assert.equal(u.u, A.user);
});

test('Benutzerkontext: fremde Benutzer-ID per set_config → keine fremden Mitgliedschaften', { skip }, async () => {
  const rows = await T.db4.system(async (c) => {
    await c.query("SELECT set_config('app.user_id', $1, true)", [B.user]);
    return (await c.query('SELECT tenant_id FROM memberships')).rows;
  });
  assert.deepEqual(rows, []);
  const own = await T.db4.withUser(A.user, async (c) => (await c.query('SELECT tenant_id FROM memberships')).rows.map((r) => r.tenant_id));
  assert.deepEqual(own, [A.id]);
  const spoof = await T.db4.withUser(A.user, async (c) => { await c.query("SELECT set_config('app.user_id', $1, true)", [B.user]); return (await c.query('SELECT tenant_id FROM memberships')).rows; });
  assert.deepEqual(spoof, []);
});

test('Identitäts-/Mail-Tabellen: in Mandanten- und Benutzer-Transaktionen unsichtbar und unveränderbar', { skip }, async () => {
  for (const db of [T.db4, T.db]) for (const ctx of [(f) => db.withTenant(A.id, f), (f) => db.withUser(A.user, f, A.id)]) {
    await ctx(async (c) => {
      for (const t of ['users', 'sessions', 'email_tokens', 'email_outbox', 'marketing_consents', 'email_suppressions', 'mail_events'])
        assert.equal((await c.query(`SELECT count(*)::int AS n FROM ${t}`)).rows[0].n, 0, `${t} sichtbar`);
      assert.equal((await c.query("UPDATE users SET pw_hash = 'scrypt$GEKAPERT'")).rowCount, 0);                    // kontoübergreifendes Passwort-Überschreiben
      assert.equal((await c.query('UPDATE sessions SET revoked_at = now()')).rowCount, 0);
      assert.equal((await c.query("UPDATE email_outbox SET status = 'sent'")).rowCount, 0);
      assert.equal((await c.query('DELETE FROM sessions')).rowCount, 0);
    });
    await assert.rejects(ctx((c) => c.query("INSERT INTO email_outbox (template, to_email, subject, body_text) VALUES ('t', 'x@y.invalid', 's', 'b')")), (e) => e.code === '42501');
    await assert.rejects(ctx((c) => c.query("INSERT INTO email_suppressions (email, reason) VALUES ('x@y.invalid', 'bounce')")), (e) => e.code === '42501');
  }
  // Siegel selbst bilden geht nicht (falscher Schlüssel / fremde Art)
  const s = WRONG.sign('S', 'system'), forged = await T.db4.withTenant(A.id, async (c) => {
    await c.query("SELECT set_config('app.sys_exp', $1, true), set_config('app.sys_sig', $2, true)", [s.exp, s.sig]); return (await c.query('SELECT count(*)::int AS n FROM users')).rows[0].n; });
  assert.equal(forged, 0);
  const t = REAL.sign('T', A.id), kind = await T.db4.withTenant(A.id, async (c) => {
    await c.query("SELECT set_config('app.sys_exp', $1, true), set_config('app.sys_sig', $2, true)", [t.exp, t.sig]); return (await c.query('SELECT count(*)::int AS n FROM users')).rows[0].n; });
  assert.equal(kind, 0, 'Mandanten-MAC gilt nicht als Systemsiegel');
  // Das Passwort ist unverändert; der Systemkontext (Node-Prozess) sieht alles wie bisher
  assert.equal((await owner("SELECT count(*)::int AS n FROM users WHERE pw_hash = 'scrypt$ORIGINAL'")).rows[0].n, 2);
  const sys = await T.db4.system(async (c) => (await c.query('SELECT (SELECT count(*) FROM users)::int AS u, (SELECT count(*) FROM sessions)::int AS s, (SELECT count(*) FROM email_outbox)::int AS o')).rows[0]);
  assert.deepEqual(sys, { u: 2, s: 2, o: 2 });
});

test('Teamliste: schmale DEFINER-Funktionen liefern nur den signierten Mandanten', { skip }, async () => {
  const m = await T.db4.withTenant(A.id, async (c) => (await c.query('SELECT email FROM tenant_members()')).rows.map((r) => r.email)); assert.deepEqual(m, ['a@test.invalid']);
  assert.equal((await T.db4.withTenant(A.id, async (c) => (await c.query('SELECT tenant_has_member_email($1) AS d', ['b@test.invalid'])).rows[0].d)), false);
  assert.equal((await T.db4.withTenant(A.id, async (c) => (await c.query('SELECT tenant_has_member_email($1) AS d', ['a@test.invalid'])).rows[0].d)), true);
  assert.deepEqual(await forge(T.db4, { id: B.id, exp: future(300), sig: '0'.repeat(64) }, 'SELECT email FROM tenant_members()'), []);
});

test('SECURITY-DEFINER-Funktionen binden den Mandanten selbst (keine ungebundenen set_config-Aufrufe mehr); Rechte unverändert', { skip }, async () => {
  assert.equal((await owner("SELECT count(*)::int AS n FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'public' AND p.proname <> 'tenant_bind_internal' AND p.prosrc ~ 'set_config\\(''app\\.tenant_id'''")).rows[0].n, 0);
  assert.ok((await owner("SELECT count(*)::int AS n FROM pg_proc WHERE prosrc LIKE '%tenant_bind_internal(%'")).rows[0].n >= 10);
  // Betreiberfunktion läuft weiter: Mandant ohne Löschantrag → fachlicher Fehler (nicht „Kontext fehlt“)
  await assert.rejects(T.dbOp.system((c) => c.query('SELECT operator_erase_tenant($1, $2)', [A.id, 'test'])), (e) => e.code === 'TV001');
  // Ein vom Aufrufer vor einer DEFINER-Funktion gesetzter Kontext ersetzt den internen nicht
  assert.equal((await owner("SELECT count(*)::int AS n FROM pg_policies WHERE schemaname = 'public' AND (qual ~ 'app_tenant\\(\\)' AND qual !~ 'SELECT app_tenant')")).rows[0].n, 0);
});

test('Schlüsselwechsel mit Übergangsfenster: alter Schlüssel gilt bis retire, danach nicht mehr', { skip }, async () => {
  const K2 = 'Nn5tR8vB3xQ7yL2mC9wD4kF6hJ1gS0aEzP';
  const db2 = createDb({ ...T.base, user: 'telvo_app', max: 1, tenantCtxKey: K2 });
  try {
    assert.equal(await db2.contextKeyOk(), false, 'neuer Schlüssel ist noch nicht installiert (fail-closed)');
    assert.deepEqual((await db2.withTenant(A.id, (c) => c.query('SELECT title FROM knowledge_items'))).rows, []);
    assert.equal((await owner('SELECT install_tenant_ctx_key($1) AS s', [K2])).rows[0].s, 'gewechselt');
    assert.equal(await db2.contextKeyOk(), true); assert.equal(await T.db.contextKeyOk(), true, 'alter Schlüssel gilt im Übergangsfenster weiter');
    assert.equal((await owner('SELECT install_tenant_ctx_key($1) AS s', [K2])).rows[0].s, 'unveraendert');
    assert.equal((await owner('SELECT retire_tenant_ctx_prev_key() AS r')).rows[0].r, true);
    assert.equal(await T.db.contextKeyOk(), false, 'alter Schlüssel nach retire ungültig'); assert.equal(await db2.contextKeyOk(), true);
    assert.deepEqual((await T.db4.withTenant(A.id, (c) => c.query('SELECT title FROM knowledge_items'))).rows, []);
    assert.deepEqual((await db2.withTenant(A.id, (c) => c.query('SELECT title FROM knowledge_items'))).rows.map((r) => r.title), ['Geheim A']);
  } finally {
    await owner('SELECT install_tenant_ctx_key($1)', [DEV_TENANT_CTX_KEY]); await owner('SELECT retire_tenant_ctx_prev_key()'); await db2.close();   // Testschlüssel wiederherstellen
  }
  assert.equal(await T.db.contextKeyOk(), true);
  await assert.rejects(owner('SELECT install_tenant_ctx_key($1)', ['kurz']), /zu kurz/);
});

test('Konfiguration: Produktion verlangt den Schlüssel (Länge, Stärke, keine Wiederverwendung); Entwicklung bekommt den Dev-Schlüssel', { skip: false }, async () => {
  assert.equal(resolveTenantCtxKey({}), DEV_TENANT_CTX_KEY);
  assert.throws(() => resolveTenantCtxKey({ NODE_ENV: 'production' }), /TELVO_TENANT_CTX_KEY/);
  assert.throws(() => createContextSigner('zu-kurz'), /32 Zeichen/);
  const PROD = { NODE_ENV: 'production', TELVO_ENV: 'production', TELVO_PROVIDER: 'mock', TELVO_ALLOW_MOCK_IN_PRODUCTION: '1', TELVO_ALLOWED_ORIGINS: 'https://portal.telvo.de', TELVO_HASH_SECRET: 'Kq7!mZ2#vP9xR4$wL8nB5&tY3@cF6^hJ1', TELVO_ALLOW_SHARED_WORKER_ROLE: '1', TELVO_DATA_KEY: Buffer.from('0123456789abcdef0123456789ABCDEF').toString('base64'), TELVO_PORTAL_BASE_URL: 'https://portal.telvo.de/', TELVO_API_PUBLIC_URL: 'https://api.telvo.de', TELVO_DATABASE_URL: 'postgres://x/y', OPENAI_API_KEY: 'k', OPENAI_WEBHOOK_SECRET: 'whsec_Zk3Qm8Vx2Lp7Rt4Yb9Nc6Hd1', TELVO_BOTCHECK: 'basic' };
  assert.throws(() => loadConfig(PROD), /TELVO_TENANT_CTX_KEY/);
  assert.doesNotThrow(() => loadConfig({ ...PROD, TELVO_TENANT_CTX_KEY: 'Zq8vK2mXr7TnB4wYc9LpD3sHj6FgA5eU1o' }));
  assert.throws(() => loadConfig({ ...PROD, TELVO_TENANT_CTX_KEY: 'zu-kurz' }), /32 Zeichen|TELVO_TENANT_CTX_KEY/);
  const weak = { production: true }; const base = { TELVO_HASH_SECRET: 'Qm4zL8vXc2Wt6Rn9Bk3Yp7Hd5Fs1JgAe0U' };
  assert.throws(() => validateSecrets(weak, { ...base }), /TELVO_TENANT_CTX_KEY: fehlt/);
  assert.throws(() => validateSecrets(weak, { ...base, TELVO_TENANT_CTX_KEY: 'passwort-passwort-passwort-passwort-1' }), /TELVO_TENANT_CTX_KEY/);
  assert.throws(() => validateSecrets(weak, { ...base, TELVO_TENANT_CTX_KEY: base.TELVO_HASH_SECRET }), /gleicher Wert/);
  assert.doesNotThrow(() => validateSecrets(weak, { ...base, TELVO_TENANT_CTX_KEY: 'Zq8vK2mXr7TnB4wYc9LpD3sHj6FgA5eU1o' }));
  let msg = ''; try { validateSecrets(weak, { ...base, TELVO_TENANT_CTX_KEY: 'passwort-geheim-passwort-passwort-12' }); } catch (e) { msg = e.message; }
  assert.ok(!msg.includes('passwort-geheim-passwort'), 'Meldung enthält den Wert nie');
  const saved = { n: process.env.NODE_ENV, k: process.env.TELVO_TENANT_CTX_KEY }; process.env.NODE_ENV = 'production'; delete process.env.TELVO_TENANT_CTX_KEY;
  try { await assert.rejects(migrate({ host: '127.0.0.1', port: 1, user: 'x' }), /TELVO_TENANT_CTX_KEY/); assert.throws(() => createDb({ host: '127.0.0.1' }), /TELVO_TENANT_CTX_KEY/); }
  finally { process.env.NODE_ENV = saved.n; if (saved.n === undefined) delete process.env.NODE_ENV; if (saved.k !== undefined) process.env.TELVO_TENANT_CTX_KEY = saved.k; }
});
