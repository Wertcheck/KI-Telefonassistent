/* Plattform: Konsistenz zwischen Clients – ETag/If-Match/If-None-Match, Idempotency-Key, Änderungsfeed (since-Cursor), Push-Registrierung, Ereignisfeed. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { platformSuite, validModel, PW } from './helpers/platform-stack.mjs';
import { sha256 } from '../core/security.mjs';

const P = await platformSuite(); const { skip } = P;
test.after(() => P.done());
const draftOf = async (c, a) => (await c.get(`/assistants/${a}/draft`));
const feed = async (c, since, extra = '') => (await c.get(`/sync/changes${since === undefined ? '' : `?since=${since}`}${extra}`));
const publish = async (u) => { await P.ready(u); assert.equal((await u.c.post(`/assistants/${u.a}/publish`, {})).status, 200); };

test('ETag/If-Match/If-None-Match: Entwurf (Revision), 304, 412 mit aktuellem Stand, 428, parallele Änderung → genau ein Gewinner', { skip }, async () => {
  const S = await P.stack(); const u = await S.user('sy1@example.test');
  const g = await draftOf(u.c, u.a); assert.equal(g.status, 200); const rev = g.body.draft.rev; assert.equal(g.headers.get('etag'), `"${rev}"`);
  assert.equal((await u.c.get(`/assistants/${u.a}/draft`, { 'if-none-match': `"${rev}"` })).status, 304);
  assert.equal((await u.c.get(`/assistants/${u.a}/draft`, { 'if-none-match': '"999"' })).status, 200);
  const p1 = await u.c.put(`/assistants/${u.a}/draft`, { model: validModel('A') }, { 'if-match': `"${rev}"` }); assert.equal(p1.status, 200); assert.equal(p1.headers.get('etag'), `"${rev + 1}"`);
  assert.equal((await u.c.get(`/assistants/${u.a}/draft`, { 'if-none-match': `"${rev}"` })).status, 200, 'alter ETag → neuer Stand');
  const stale = await u.c.put(`/assistants/${u.a}/draft`, { model: validModel('B') }, { 'if-match': `"${rev}"` });
  assert.equal(stale.status, 412); assert.equal(stale.body.error, 'konflikt'); assert.equal(stale.body.details.current.rev, rev + 1); assert.equal(stale.headers.get('etag'), `"${rev + 1}"`); assert.ok(stale.body.requestId);
  assert.equal((await u.c.put(`/assistants/${u.a}/draft`, { model: validModel('B') })).status, 428);
  assert.equal((await u.c.put(`/assistants/${u.a}/draft`, { model: validModel('B') }, { 'if-match': 'abc' })).status, 400);
  assert.equal((await u.c.put(`/assistants/${u.a}/draft`, { model: validModel('B') }, { 'if-match': `W/"${rev + 1}"` })).status, 200, 'schwacher Validator akzeptiert');
  // starker/schwacher ETag des Assistenten
  const a1 = await u.c.get(`/assistants/${u.a}`); const et = a1.headers.get('etag'); assert.match(et, /^W\/"[0-9a-f]{24}"$/);
  assert.equal((await u.c.get(`/assistants/${u.a}`, { 'if-none-match': et })).status, 304);
  const cur = (await draftOf(u.c, u.a)).body.draft.rev;
  const rs = await Promise.all([1, 2].map((i) => u.c.put(`/assistants/${u.a}/draft`, { model: validModel('P' + i) }, { 'if-match': `"${cur}"` })));
  assert.deepEqual(rs.map((r) => r.status).sort(), [200, 412], 'keine verlorene Änderung: der zweite bekommt 412 mit aktuellem Stand');
  assert.equal((await u.c.get(`/assistants/${u.a}`, { 'if-none-match': et })).status, 200);
});

test('Idempotency-Key: Wiederholung liefert die gespeicherte Antwort, anderer Inhalt → 422, ungültig → 400, Fehler werden nicht gespeichert, Nutzer getrennt', { skip }, async () => {
  const S = await P.stack(); const u = await S.user('sy2@example.test'); const v = await S.user('sy2b@example.test');
  const k = 'schluessel-0001';
  const a = await u.c.post('/assistants', { name: 'Erster' }, { 'idempotency-key': k }); assert.equal(a.status, 201); assert.equal(a.headers.get('idempotent-replay'), null);
  const b = await u.c.post('/assistants', { name: 'Erster' }, { 'idempotency-key': k }); assert.equal(b.status, 201); assert.equal(b.headers.get('idempotent-replay'), 'true'); assert.deepEqual(b.body, a.body);
  assert.equal((await u.c.get('/assistants')).body.assistants.length, 2, 'nur EIN neuer Assistent trotz Doppelsendung');
  const c = await u.c.post('/assistants', { name: 'Anderer Name' }, { 'idempotency-key': k }); assert.equal(c.status, 422); assert.equal(c.body.error, 'idempotency_key_konflikt');
  assert.equal((await u.c.post('/assistants', { name: 'x' }, { 'idempotency-key': 'kurz' })).status, 400);
  // gleicher Schlüssel eines anderen Nutzers/Mandanten kollidiert nicht
  const d = await v.c.post('/assistants', { name: 'Erster' }, { 'idempotency-key': k }); assert.equal(d.status, 201); assert.notEqual(d.body.id, a.body.id);
  // Entwurf: Wiederholung nach Erfolg liefert dieselbe 200 statt 412
  const rev = (await draftOf(u.c, u.a)).body.draft.rev; const dk = 'entwurf-key-0001';
  const p1 = await u.c.put(`/assistants/${u.a}/draft`, { model: validModel('I') }, { 'if-match': `"${rev}"`, 'idempotency-key': dk });
  const p2 = await u.c.put(`/assistants/${u.a}/draft`, { model: validModel('I') }, { 'if-match': `"${rev}"`, 'idempotency-key': dk });
  assert.equal(p1.status, 200); assert.equal(p2.status, 200); assert.equal(p2.headers.get('idempotent-replay'), 'true'); assert.equal(p2.headers.get('etag'), p1.headers.get('etag')); assert.deepEqual(p2.body.draft.rev, p1.body.draft.rev);
  // Fehler nicht gespeichert: Veröffentlichen unvollständig → 422; nach Korrektur mit demselben Schlüssel möglich
  const pk = 'publish-key-0001';
  const unv = await v.c.post(`/assistants/${v.a}/publish`, {}, { 'idempotency-key': pk }); assert.notEqual(unv.status, 200);
  await P.ready(v); const ok = await v.c.post(`/assistants/${v.a}/publish`, {}, { 'idempotency-key': pk }); assert.equal(ok.status, 200); assert.equal(ok.headers.get('idempotent-replay'), null);
  // Dokument-Upload und Einrichtung starten
  const txt = Buffer.from('Notdienst rund um die Uhr. Anfahrt 49 Euro.', 'utf8');
  const u1 = await v.c.upload(`/assistants/${v.a}/documents?name=preise.txt`, txt, { 'idempotency-key': 'upload-key-0001' }); const u2 = await v.c.upload(`/assistants/${v.a}/documents?name=preise.txt`, txt, { 'idempotency-key': 'upload-key-0001' });
  assert.equal(u1.status, 201); assert.equal(u2.status, 201); assert.equal(u2.headers.get('idempotent-replay'), 'true'); assert.equal(u2.body.id, u1.body.id);
  assert.equal((await v.c.get(`/assistants/${v.a}/documents`)).body.documents.length, 1);
  assert.equal((await v.c.upload(`/assistants/${v.a}/documents?name=preise.txt`, Buffer.from('anderer Inhalt'), { 'idempotency-key': 'upload-key-0001' })).status, 422);
  assert.equal((await v.c.post('/billing/subscription', { planId: 'starter' })).status, 200);
  const s1 = await v.c.post(`/assistants/${v.a}/onboarding/submit`, {}, { 'idempotency-key': 'submit-key-0001' }); const s2 = await v.c.post(`/assistants/${v.a}/onboarding/submit`, {}, { 'idempotency-key': 'submit-key-0001' });
  assert.equal(s1.status, 202); assert.equal(s2.status, 202); assert.equal(s2.headers.get('idempotent-replay'), 'true'); assert.equal(s2.body.job.id, s1.body.job.id);
  // Ablauf nach 24 h: Schlüssel wird beim nächsten Aufruf bereinigt
  await P.owner("UPDATE idempotency_keys SET expires_at = now() - interval '1 second'");
  const e = await u.c.post('/assistants', { name: 'Erster' }, { 'idempotency-key': k }); assert.equal(e.status, 201); assert.equal(e.headers.get('idempotent-replay'), null);
});

test('Änderungsfeed: Client A (Cookie) ändert, Client B (Bearer) sieht es per Feed + GET; Reihenfolge, Cursor, hasMore, nur Metadaten', { skip }, async () => {
  const S = await P.stack(); const u = await S.user('sy3@example.test');
  const b = await S.deviceLogin('sy3@example.test', { totp: S.code(u.secret) });
  const start = await feed(b.c); assert.equal(start.status, 200); assert.deepEqual(start.body.changes, []); const c0 = start.body.cursor; assert.match(c0, /^\d+$/);
  const rev = (await draftOf(u.c, u.a)).body.draft.rev;
  const put = await u.c.put(`/assistants/${u.a}/draft`, { model: validModel('Sync') }, { 'if-match': `"${rev}"` }); assert.equal(put.status, 200);
  const f1 = await feed(b.c, c0); assert.equal(f1.status, 200);
  const ch = f1.body.changes.find((x) => x.type === 'assistant_draft'); assert.ok(ch, 'Entwurfsänderung im Feed'); assert.equal(ch.id, u.a); assert.equal(ch.rev, rev + 1); assert.equal(ch.op, 'update');
  assert.deepEqual(Object.keys(ch).sort(), ['at', 'id', 'op', 'rev', 'type'], 'nur Typ, ID, Revision, Zeit, Operation'); assert.ok(!JSON.stringify(f1.body).includes('Sync'), 'keine Inhalte');
  assert.equal((await draftOf(b.c, u.a)).body.draft.rev, rev + 1, 'Client B sieht dieselbe Revision per GET');
  assert.ok(Number(f1.body.cursor) > Number(c0)); assert.equal((await feed(b.c, f1.body.cursor)).body.changes.length, 0, 'nichts Neues ab neuem Cursor');
  // mehrere Änderungen: Reihenfolge streng aufsteigend, hasMore bei limit
  await publish(u); await u.c.post('/billing/subscription', { planId: 'starter' });
  const all = await feed(b.c, 0); const seqOrder = all.body.changes.map((x) => x.at);
  assert.deepEqual([...seqOrder].sort(), seqOrder, 'zeitlich geordnet'); assert.ok(all.body.changes.some((x) => x.type === 'assistant_published') && all.body.changes.some((x) => x.type === 'subscription'));
  const p1 = await feed(b.c, 0, '&limit=2'); assert.equal(p1.body.changes.length, 2); assert.equal(p1.body.hasMore, true);
  const p2 = await feed(b.c, p1.body.cursor, '&limit=500'); assert.equal(p2.body.hasMore, false); assert.equal(p1.body.changes.length + p2.body.changes.length, all.body.changes.length, 'Seiten ergeben genau den Gesamtfeed (keine Lücken/Doppel)');
  assert.equal((await feed(b.c, 'abc')).status, 422); assert.equal((await feed(b.c, '99999999')).status, 422);
  // Anrufe: neu + Statuswechsel; Mitgliedschaft
  const cur = (await feed(b.c)).body.cursor;
  const tdb = (fn) => P.T.db4.withTenant(u.tenantId, fn);
  const call = (await tdb((c) => c.query("INSERT INTO calls (tenant_id, direction) VALUES (app_tenant(), 'eingehend') RETURNING id"))).rows[0].id;
  await tdb((c) => c.query("UPDATE calls SET status = 'beendet', ended_at = now() WHERE id = $1", [call]));
  await tdb((c) => c.query("UPDATE calls SET outcome = 'x' WHERE id = $1", [call]));   // kein Statuswechsel → kein Eintrag
  const cf = await feed(b.c, cur); const calls = cf.body.changes.filter((x) => x.type === 'call'); assert.deepEqual(calls.map((x) => x.op), ['create', 'update']); assert.ok(calls.every((x) => x.id === call));
});

test('Änderungsfeed: Rollenfilter, Mandantentrennung, Cursor zu alt → 410 (Vollsync), Aufbewahrung', { skip }, async () => {
  const S = await P.stack({ TELVO_PLATFORM_PRUNE_EVERY_MS: '0' }); const u = await S.user('sy4@example.test'); const other = await S.user('sy4x@example.test'); await publish(u); await u.c.post('/billing/subscription', { planId: 'starter' });
  // Mitglieder mit allen Rollen
  const roles = {};
  for (const role of ['admin', 'editor', 'viewer', 'billing']) {
    const e = `sy4-${role}@example.test`; const m = await S.user(e); await P.owner('INSERT INTO memberships (tenant_id, user_id, role) VALUES ($1, $2, $3) ON CONFLICT (tenant_id, user_id) DO UPDATE SET role = $3', [u.tenantId, m.userId, role]);
    roles[role] = (await S.deviceLogin(e, { totp: S.code(m.secret) })).c;
  }
  const types = async (c) => new Set((await feed(c, 0, '&limit=500')) .body.changes.map((x) => x.type));
  const hdr = { 'x-tenant-id': u.tenantId };
  const get = (c) => c.call('GET', '/sync/changes?since=0&limit=500', undefined, hdr).then((r) => { assert.equal(r.status, 200); return new Set(r.body.changes.map((x) => x.type)); });
  const t = { owner: await get(u.c), admin: await get(roles.admin), editor: await get(roles.editor), viewer: await get(roles.viewer), billing: await get(roles.billing) };
  assert.ok(t.owner.has('subscription') && t.owner.has('member') && t.admin.has('subscription') && t.admin.has('member'));
  assert.ok(t.billing.has('subscription') && !t.billing.has('member')); assert.ok(!t.editor.has('subscription') && !t.editor.has('member') && !t.viewer.has('subscription') && !t.viewer.has('member'));
  for (const r of ['editor', 'viewer', 'billing']) assert.ok(t[r].has('assistant_published'), `${r} sieht Assistentenänderungen`);
  void types;
  // Mandantentrennung: fremder Mandant sieht nichts von u; ungültiger Mandant per Header → 403
  const ox = await other.c.get('/sync/changes?since=0'); assert.equal(ox.status, 200); assert.ok(!ox.body.changes.some((x) => x.id === u.a));
  assert.equal((await other.c.get('/sync/changes?since=0', { 'x-tenant-id': u.tenantId })).status, 403);
  assert.equal((await S.client().get('/sync/changes')).status, 401);
  // Aufbewahrung: alte Einträge werden entfernt, ein Cursor vor der Lücke → 410 mit Hinweis auf Vollsync
  const head = Number((await u.c.get('/sync/changes')).body.cursor); assert.ok(head > 2);
  await P.owner("UPDATE change_log SET at = now() - interval '40 days' WHERE tenant_id = $1 AND seq <= 2", [u.tenantId]);
  const old = await u.c.get('/sync/changes?since=0'); assert.equal(old.status, 410); assert.equal(old.body.error, 'cursor_zu_alt'); assert.equal(old.body.details.fullSync, true); assert.equal(old.body.details.cursor, String(head));
  assert.equal((await u.c.get('/sync/changes?since=1')).status, 410); assert.equal((await u.c.get('/sync/changes?since=2')).status, 200, 'ab dem letzten gelöschten Cursor lückenlos');
  assert.equal((await u.c.get('/sync/changes')).status, 200, 'ohne since: aktueller Cursor für den Neustart');
  // Gesamt-Housekeeping (Worker): löscht Abgelaufenes aller Mandanten
  await P.owner("UPDATE change_log SET at = now() - interval '40 days' WHERE tenant_id = $1", [other.tenantId]);
  const hk = (await S.acc.provisioning.maintenanceTick(Date.now() + 1e9)); assert.ok(hk.plattform === undefined || typeof hk.plattform === 'object');
  assert.equal((await P.owner('SELECT count(*)::int AS n FROM change_log WHERE tenant_id = $1', [other.tenantId])).rows[0].n, 0);
});

test('Gleichzeitige Änderungen über zwei Clients: Cursor ohne Lücken in Commit-Reihenfolge, Konflikt statt verlorener Änderung', { skip }, async () => {
  const S = await P.stack(); const u = await S.user('sy5@example.test'); const b = await S.deviceLogin('sy5@example.test', { totp: S.code(u.secret) });
  const c0 = (await feed(b.c)).body.cursor;
  const rev = (await draftOf(u.c, u.a)).body.draft.rev;
  const rs = await Promise.all([u.c.put(`/assistants/${u.a}/draft`, { model: validModel('X1') }, { 'if-match': `"${rev}"` }), b.c.put(`/assistants/${u.a}/draft`, { model: validModel('X2') }, { 'if-match': `"${rev}"` })]);
  assert.deepEqual(rs.map((r) => r.status).sort(), [200, 412]);
  const loser = rs.find((r) => r.status === 412); assert.equal(loser.body.details.current.rev, rev + 1, 'Verlierer erhält den aktuellen Stand für die Zusammenführung');
  const seqs = (await P.owner('SELECT seq FROM change_log WHERE tenant_id = $1 ORDER BY seq', [u.tenantId])).rows.map((r) => Number(r.seq)); assert.deepEqual(seqs, seqs.map((_, i) => i + 1), 'lückenlos');
  assert.ok(Number(c0) <= seqs.length);
});

test('Push-Registrierung: nur Geräte-Sitzungen, Token verschlüsselt, Mandanten-/Nutzertrennung, Löschung bei Logout/Widerruf/Passwortänderung', { skip }, async () => {
  const S = await P.stack(); const u = await S.user('sy6@example.test'); const v = await S.user('sy6b@example.test');
  const a = await S.deviceLogin('sy6@example.test', { totp: S.code(u.secret) }); const vd = await S.deviceLogin('sy6b@example.test', { totp: S.code(v.secret) });
  const tok = 'f'.repeat(64);
  assert.equal((await u.c.put('/devices/push-token', { platform: 'apns', token: tok })).status, 409, 'Cookie-Sitzung: kein Push');
  assert.equal((await a.c.put('/devices/push-token', { platform: 'sms', token: tok })).status, 422); assert.equal((await a.c.put('/devices/push-token', { platform: 'apns', token: 'kurz' })).status, 422);
  assert.equal((await a.c.put('/devices/push-token', { platform: 'apns', token: tok, appVersion: '1.0' })).status, 200);
  const row = (await P.owner('SELECT * FROM device_push_tokens WHERE session_id = $1', [a.body.deviceId])).rows[0];
  assert.ok(row && !row.token_enc.includes(tok) && row.token_enc.startsWith('v1.') && row.token_hash === sha256(tok), 'verschlüsselt, Hash zur Dublettenprüfung');
  assert.equal((await a.c.put('/devices/push-token', { platform: 'apns', token: tok })).status, 200, 'idempotentes PUT');
  assert.equal((await P.owner('SELECT count(*)::int AS n FROM device_push_tokens WHERE session_id = $1', [a.body.deviceId])).rows[0].n, 1);
  // Token eines ANDEREN Nutzers darf nicht übernommen werden (Runde 3, N5): 409, Registrierung von A bleibt unberührt
  assert.equal((await vd.c.put('/devices/push-token', { platform: 'apns', token: tok })).status, 409);
  assert.equal((await P.owner('SELECT count(*)::int AS n FROM device_push_tokens WHERE token_hash = $1', [sha256(tok)])).rows[0].n, 1);
  assert.equal((await P.owner('SELECT count(*)::int AS n FROM device_push_tokens WHERE session_id = $1', [a.body.deviceId])).rows[0].n, 1);
  assert.equal((await P.owner('SELECT count(*)::int AS n FROM device_push_tokens WHERE session_id = $1', [vd.body.deviceId])).rows[0].n, 0);
  // fremder DELETE betrifft nur die eigene Sitzung
  await a.c.put('/devices/push-token', { platform: 'fcm', token: 'g'.repeat(40) });
  assert.equal((await vd.c.del('/devices/push-token')).status, 200);
  assert.equal((await P.owner('SELECT count(*)::int AS n FROM device_push_tokens WHERE session_id = $1', [a.body.deviceId])).rows[0].n, 1, 'Token von A unberührt');
  // Geräte-Logout löscht
  assert.equal((await a.c.post('/auth/device/logout')).status, 200);
  assert.equal((await P.owner('SELECT count(*)::int AS n FROM device_push_tokens WHERE session_id = $1', [a.body.deviceId])).rows[0].n, 0);
  // Widerruf durch anderes Gerät und Passwortänderung
  const b1 = await S.deviceLogin('sy6@example.test', { totp: S.code(u.secret) }); const b2 = await S.deviceLogin('sy6@example.test', { totp: S.code(u.secret) });
  await b1.c.put('/devices/push-token', { platform: 'fcm', token: 'h'.repeat(40) }); await b2.c.put('/devices/push-token', { platform: 'fcm', token: 'i'.repeat(40) });
  assert.equal((await b2.c.del(`/auth/devices/${b1.body.deviceId}`)).status, 200);
  assert.equal((await P.owner('SELECT count(*)::int AS n FROM device_push_tokens WHERE session_id = $1', [b1.body.deviceId])).rows[0].n, 0);
  assert.equal((await u.c.post('/me/password', { currentPassword: PW, newPassword: 'Neues-Passwort-2027!' })).status, 200);
  assert.equal((await P.owner('SELECT count(*)::int AS n FROM device_push_tokens WHERE user_id = $1', [u.userId])).rows[0].n, 0);
  // Reuse-Erkennung löscht ebenfalls
  const c = await S.deviceLogin('sy6b@example.test', { totp: S.code(v.secret) }); await c.c.put('/devices/push-token', { platform: 'fcm', token: 'j'.repeat(40) });
  const rf = await S.client().post('/auth/token/refresh', { refreshToken: c.body.refreshToken }); assert.equal(rf.status, 200);
  assert.equal((await S.client().post('/auth/token/refresh', { refreshToken: c.body.refreshToken })).status, 200, 'Toleranzfenster: sofortige Wiederholung des gerade rotierten Tokens widerruft nicht');
  await P.owner("UPDATE sessions SET refresh_rotated_at = now() - interval '60 seconds' WHERE id = $1", [c.body.deviceId]);
  assert.equal((await S.client().post('/auth/token/refresh', { refreshToken: c.body.refreshToken })).status, 401, 'außerhalb des Fensters: Wiederverwendung = Widerruf');
  assert.equal((await P.owner('SELECT count(*)::int AS n FROM device_push_tokens WHERE session_id = $1', [c.body.deviceId])).rows[0].n, 0);
});

test('Ereignisfeed: Einrichtungsstatus und Zahlungsproblem aus bestehenden Pfaden, Schnittstelle, Rollenfilter, Mandantentrennung', { skip }, async () => {
  const S = await P.stack(); const u = await S.user('sy7@example.test'); const other = await S.user('sy7x@example.test');
  await publish(u); assert.equal((await u.c.post('/billing/subscription', { planId: 'starter' })).status, 200);
  assert.equal((await u.c.post(`/assistants/${u.a}/onboarding/submit`)).status, 202);
  assert.equal((await u.c.post('/dev/operator/pool-add', { did: '+4930500777', provider: 'test' })).status, 200);
  let stage = null;
  for (let i = 0; i < 25; i++) { await S.acc.provisioning.tick(); stage = (await u.c.get(`/assistants/${u.a}/onboarding`)).body.job.stage; if (stage === 'awaiting_approval') break; if (stage === 'blocked') await u.c.post(`/assistants/${u.a}/onboarding/retry`); await P.owner('UPDATE provisioning_jobs SET next_run_at = now(), locked_until = NULL WHERE tenant_id = $1', [u.tenantId]); await new Promise((r) => setTimeout(r, 200)); }
  // Unter Last kann der Auftrag zeitweise „blocked“ bleiben (Pool/Worker-Zeitfenster): beide Stufen erzeugen über denselben Trigger ein Ereignis
  const ev = await u.c.get('/notifications/events'); assert.equal(ev.status, 200);
  const e1 = ev.body.events.find((x) => x.type === 'einrichtung_status'); assert.ok(e1, 'Ereignis bei Statuswechsel'); assert.ok(['bereit_zur_pruefung', 'blockiert'].includes(e1.code)); if (stage === 'awaiting_approval') assert.ok(ev.body.events.some((x) => x.code === 'bereit_zur_pruefung')); assert.equal(e1.status, 'offen'); assert.equal(e1.refType, 'provisioning_job');
  assert.deepEqual(Object.keys(e1).sort(), ['code', 'createdAt', 'id', 'refId', 'refType', 'status', 'type'], 'keine Inhalte');
  // Zahlungsproblem
  await P.owner("UPDATE subscriptions SET status = 'aktiv', period_start = now(), period_end = now() + interval '30 days' WHERE tenant_id = $1", [u.tenantId]); await P.owner("UPDATE subscriptions SET status = 'zahlungsproblem' WHERE tenant_id = $1", [u.tenantId]);
  assert.ok((await u.c.get('/notifications/events')).body.events.some((x) => x.type === 'zahlung' && x.code === 'zahlungsproblem'));
  // Schnittstelle + Rollenfilter: viewer sieht keine Zahlungsereignisse
  const id = await S.acc.platform.eventRecord(u.tenantId, { type: 'systemmeldung', refType: 'system', code: 'wartung' }); assert.ok(id);
  await assert.rejects(S.acc.platform.eventRecord(u.tenantId, { type: 'unbekannt', refType: 'x' }), /Unbekannter/);
  const m = await S.user('sy7v@example.test'); await P.owner('INSERT INTO memberships (tenant_id, user_id, role) VALUES ($1, $2, $3)', [u.tenantId, m.userId, 'viewer']);
  const vt = await S.deviceLogin('sy7v@example.test', { totp: S.code(m.secret) });
  const ve = await vt.c.call('GET', '/notifications/events', undefined, { 'x-tenant-id': u.tenantId }); assert.equal(ve.status, 200);
  assert.ok(ve.body.events.some((x) => x.type === 'systemmeldung') && !ve.body.events.some((x) => x.type === 'zahlung'));
  assert.equal((await other.c.get('/notifications/events')).body.events.length, 0, 'Mandantentrennung');
  assert.equal((await u.c.get('/notifications/events?before=kein-datum')).status, 422);
  // Versand-Treiber ehrlich „nicht konfiguriert“
  const sys = (await import('../integrations.mjs')).integrationReport(S.config).find((i) => i.id === 'push'); assert.equal(sys.level, 'aus');
});
