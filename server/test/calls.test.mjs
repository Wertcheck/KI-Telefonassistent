/* Anrufhistorie (Migration 0014, server/modules/calls.mjs): Mandantentrennung/IDOR, Rollen, Cursor-Paginierung, Maskierung (keine Klartext-Rufnummer), Transkript-Zugriffsregeln,
   Aggregate, PATCH-Validierung + Audit, Änderungsfeed, Maskierung im Voice-Service. Testdaten ausschließlich synthetisch. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { platformSuite } from './helpers/platform-stack.mjs';
import { encrypt } from '../core/security.mjs';
import { callerDisplay } from '../voice/service.mjs';
import { tenantRepo } from '../db/repos.mjs';

const P = await platformSuite(); const { skip, owner, T } = P;
test.after(() => P.done());
const NUMBER = '+4915199887766', DIGITS = '4915199887766';
const asApp = (tid, sql, p) => T.db4.withTenant(tid, (c) => c.query(sql, p));
const S0 = skip ? null : null;

/** Synthetische Anrufe direkt als Eigentümer anlegen (kein Anbieter, keine echten Nummern). */
async function seed(tenantId, rows) {
  const ids = [];
  for (const r of rows) {
    const res = await asApp(tenantId, `INSERT INTO calls (tenant_id, direction, status, caller_hash, caller_display, started_at, ended_at, billed_seconds, summary_text, callback_status)
      VALUES (app_tenant(), 'eingehend', $1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
    [r.status || 'beendet', 'h'.repeat(64), r.display === undefined ? '…766' : r.display, r.at, r.end ?? null, r.secs ?? null, r.summary ?? null, r.cb || 'none']);
    ids.push(res.rows[0].id);
  }
  return ids;
}
const minutesAgo = (m) => new Date(Date.now() - m * 60e3).toISOString();

test('Maskierung im Voice-Service: nur letzte drei Ziffern oder „unterdrückt“, nie die Nummer', { skip: false }, () => {
  const h = (v, name = 'From') => [{ name, value: v }];
  assert.equal(callerDisplay(h(`<sip:${'+' + DIGITS}@carrier.example>;tag=1`)), '…766');
  assert.equal(callerDisplay(h(`"Max Muster" <sip:${NUMBER}@carrier.example>`)), '…766');
  assert.equal(callerDisplay(h('sip:anonymous@anonymous.invalid')), 'unterdrückt');
  assert.equal(callerDisplay(h('<sip:+49123@x>')), 'unterdrückt', 'zu kurz');
  assert.equal(callerDisplay(h('<sip:evil"><b>1234567</b>@x>')), 'unterdrückt');
  assert.equal(callerDisplay([]), 'unterdrückt'); assert.equal(callerDisplay(undefined), 'unterdrückt');
  for (const v of [NUMBER, DIGITS, 'anonymous', '+49 1']) assert.ok(!callerDisplay(h(`<sip:${v}@x>`)).includes('4915'), 'keine Klartext-Rufnummer');
});

test('Datenbank: Klartext-Rufnummer in caller_display wird abgewiesen; Transkripte verschlüsselt, RLS, Flag folgt der Tabelle', { skip }, async () => {
  const S = await P.stack(); const u = await S.user('c-db@example.test'); const v = await S.user('c-db2@example.test');
  const [id] = await seed(u.tenantId, [{ at: minutesAgo(5) }]);
  for (const bad of [NUMBER, '…12', '…1234', '0151 99887766', '…12a', 'anonymous'])
    await assert.rejects(asApp(u.tenantId, "INSERT INTO calls (tenant_id, direction, caller_display) VALUES (app_tenant(), 'eingehend', $1)", [bad]), (e) => e.code === '23514', bad);
  // Repo: ungültige Anzeige wird verworfen (null), gültige gespeichert; Nummer landet nirgends im Klartext
  const repo = tenantRepo(T.db4, u.tenantId);
  const a = await repo.calls.create({ sessionId: 'sess-a-1', direction: 'eingehend', callerHash: 'x', callerDisplay: '…766' });
  const b = await repo.calls.create({ sessionId: 'sess-b-1', direction: 'eingehend', callerHash: 'x', callerDisplay: NUMBER });
  assert.equal((await repo.calls.get(a)).caller_display, '…766'); assert.equal((await repo.calls.get(b)).caller_display, null);
  // Transkript-Tabelle: Insert nur im eigenen Mandanten, Flag folgt dem Datensatz
  assert.equal((await asApp(u.tenantId, 'SELECT transcript_available FROM calls WHERE id = $1', [id])).rows[0].transcript_available, false);
  await asApp(u.tenantId, "INSERT INTO call_transcripts (tenant_id, call_id, content_enc, basis) VALUES (app_tenant(), $1, $2, 'mandant_freigabe')", [id, encrypt('Hallo Testwelt', S.config.dataKey)]);
  assert.equal((await asApp(u.tenantId, 'SELECT transcript_available FROM calls WHERE id = $1', [id])).rows[0].transcript_available, true);
  assert.ok(!(await asApp(u.tenantId, 'SELECT content_enc FROM call_transcripts WHERE call_id = $1', [id])).rows[0].content_enc.includes('Hallo'), 'nur verschlüsselt gespeichert');
  assert.equal((await asApp(v.tenantId, 'SELECT * FROM call_transcripts')).rowCount, 0, 'fremder Mandant sieht nichts (RLS)');
  await assert.rejects(asApp(v.tenantId, "INSERT INTO call_transcripts (tenant_id, call_id, content_enc, basis) VALUES (app_tenant(), $1, 'x', 'mandant_freigabe')", [id]), (e) => e.code === '23503' || e.code === '42501' || e.code === '23505', 'Transkript zu fremdem Anruf nicht anlegbar');
  await assert.rejects(asApp(u.tenantId, "INSERT INTO call_transcripts (tenant_id, call_id, content_enc, basis) VALUES (app_tenant(), $1, 'x', 'beliebig')", [a]), (e) => e.code === '23514');
  await assert.rejects(asApp(u.tenantId, "UPDATE call_transcripts SET content_enc = 'y'"), (e) => e.code === '42501', 'unveränderlich: kein UPDATE');
  await asApp(u.tenantId, 'DELETE FROM call_transcripts WHERE call_id = $1', [id]);
  assert.equal((await asApp(u.tenantId, 'SELECT transcript_available FROM calls WHERE id = $1', [id])).rows[0].transcript_available, false);
  // Aufbewahrungs-Platzhalter vorhanden und als Platzhalter markiert
  const pol = (await owner("SELECT key, is_placeholder FROM retention_policies WHERE key IN ('call_details','call_transcripts') ORDER BY key")).rows;
  assert.deepEqual(pol.map((x) => [x.key, x.is_placeholder]), [['call_details', true], ['call_transcripts', true]]);
});

test('Liste: Cursor-Paginierung ohne Lücken/Dubletten, Filter, Grenzen, Fehlerwerte', { skip }, async () => {
  const S = await P.stack(); const u = await S.user('c-list@example.test');
  const empty = await u.c.get('/calls'); assert.equal(empty.status, 200); assert.deepEqual(empty.body, { calls: [], nextCursor: null }, 'leere Menge ehrlich leer');
  const same = minutesAgo(30);   // gleicher Zeitstempel: der Gleichstand wird über die ID aufgelöst
  const ids = await seed(u.tenantId, [{ at: minutesAgo(1), status: 'aktiv' }, { at: minutesAgo(2) }, { at: same }, { at: same }, { at: same, status: 'abgewiesen' }, { at: minutesAgo(40), status: 'fehlgeschlagen' }, { at: minutesAgo(50), cb: 'offen' }]);
  const seen = []; let cursor = null, pages = 0;
  do { const r = await u.c.get(`/calls?limit=3${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`); assert.equal(r.status, 200); assert.ok(r.body.calls.length <= 3); seen.push(...r.body.calls.map((c) => c.id)); cursor = r.body.nextCursor; pages++; assert.ok(pages < 10); } while (cursor);
  assert.equal(pages, 3); assert.equal(new Set(seen).size, 7); assert.deepEqual([...seen].sort(), [...ids].sort());
  const all = (await u.c.get('/calls?limit=100')).body.calls; assert.deepEqual(all.map((c) => c.id), seen, 'stabile Reihenfolge');
  assert.ok(all.every((c, i) => i === 0 || all[i - 1].startedAt >= c.startedAt), 'neueste zuerst');
  assert.deepEqual((await u.c.get('/calls?status=aktiv')).body.calls.map((c) => c.id), [ids[0]]);
  assert.deepEqual((await u.c.get('/calls?callback=offen')).body.calls.map((c) => c.id), [ids[6]]);
  assert.equal((await u.c.get('/calls?limit=1000')).body.calls.length, 7, 'limit wird begrenzt, nicht abgelehnt');
  assert.equal((await u.c.get('/calls?limit=0')).body.calls.length, 7, 'ungültiges Limit → Standard');
  for (const q of ['status=geloescht', 'callback=x', 'cursor=!!!', 'cursor=' + 'A'.repeat(40), `cursor=${Buffer.from(JSON.stringify(["2020-01-01'; DROP TABLE calls;--", ids[0]])).toString('base64url')}`])
    { const r = await u.c.get('/calls?' + q); assert.equal(r.status, 422, q); assert.equal(r.body.error, 'validierung'); }
  assert.equal((await asApp(u.tenantId, 'SELECT count(*)::int AS n FROM calls')).rows[0].n, 7, 'Tabelle unversehrt');
});

test('Maskierung/Datenschutz: Antworten und Logs enthalten weder Rufnummer noch Hash; Darstellung kennt nur „…123“, „unterdrückt“, „unbekannt“', { skip }, async () => {
  const S = await P.stack(); const u = await S.user('c-mask@example.test');
  const [a, b, c] = await seed(u.tenantId, [{ at: minutesAgo(1), display: '…766' }, { at: minutesAgo(2), display: 'unterdrückt' }, { at: minutesAgo(3), display: null }]);
  const list = await u.c.get('/calls'); const txt = list.text + (await u.c.get(`/calls/${a}`)).text + (await u.c.get('/calls/summary')).text;
  assert.deepEqual(list.body.calls.map((x) => x.callerDisplay), ['…766', 'unterdrückt', 'unbekannt']);
  for (const bad of [NUMBER, DIGITS, 'hhhhhhhh', 'caller_hash', 'callerHash', 'openai_session', 'sessionId']) assert.ok(!txt.includes(bad), `Antwort enthält ${bad}`);
  for (const k of Object.keys(list.body.calls[0])) assert.ok(!/hash|session|raw|phone|number|rufnummer/i.test(k), `Feld ${k}`);
  assert.ok(!JSON.stringify(P.logs).includes(DIGITS), 'keine Rufnummer in Logs'); void b; void c;
});

test('Mandantentrennung/IDOR: fremde Anrufe nie sichtbar, weder lesbar noch änderbar, auch nicht per Header, ID-Raten oder Manipulation', { skip }, async () => {
  const S = await P.stack(); const A = await S.user('c-idor-a@example.test'); const B = await S.user('c-idor-b@example.test');
  const [a1] = await seed(A.tenantId, [{ at: minutesAgo(1), secs: 60 }]); const [b1] = await seed(B.tenantId, [{ at: minutesAgo(1), secs: 99 }]);
  assert.deepEqual((await A.c.get('/calls')).body.calls.map((c) => c.id), [a1]); assert.deepEqual((await B.c.get('/calls')).body.calls.map((c) => c.id), [b1]);
  for (const [m, p, body] of [['GET', `/calls/${b1}`], ['PATCH', `/calls/${b1}`, { callbackStatus: 'erledigt' }], ['GET', `/calls/${b1}/transcript`]]) {
    const r = await A.c.call(m, p, body); assert.equal(r.status, 404, `${m} ${p}`); assert.equal(r.body.error, 'nicht_gefunden');
    const viaHeader = await A.c.call(m, p, body, { 'x-tenant-id': B.tenantId }); assert.equal(viaHeader.status, 403, 'fremder Mandant per Header'); assert.equal(viaHeader.body.error, 'kein_zugriff');
  }
  assert.equal((await A.c.get('/calls', { 'x-tenant-id': B.tenantId })).status, 403); assert.equal((await A.c.get('/calls/summary', { 'x-tenant-id': B.tenantId })).status, 403);
  assert.equal((await asApp(B.tenantId, 'SELECT callback_status FROM calls WHERE id = $1', [b1])).rows[0].callback_status, 'none', 'fremder Anruf unverändert');
  assert.equal((await A.c.get('/calls/summary')).body.total, 1); assert.equal((await A.c.get('/calls/summary')).body.totalDurationSeconds, 60);
  for (const bad of ['abc', '00000000-0000-0000-0000-000000000000', "' OR 1=1 --", '../audit']) { const r = await A.c.get(`/calls/${encodeURIComponent(bad)}`); assert.ok([404].includes(r.status), `${bad} → ${r.status}`); }
  assert.equal((await S.client().get('/calls')).status, 401, 'ohne Anmeldung');
  // Mandant im Body/Query wird ignoriert
  assert.deepEqual((await A.c.get(`/calls?tenantId=${B.tenantId}&tenant_id=${B.tenantId}`)).body.calls.map((c) => c.id), [a1]);
  // Datenbankebene: ohne Mandantenkontext keine Zeilen (RLS), fremder Kontext sieht nichts
  assert.equal((await T.db4.system((c) => c.query('SELECT * FROM calls'))).rowCount, 0);
  assert.equal((await asApp(A.tenantId, 'SELECT * FROM calls WHERE id = $1', [b1])).rowCount, 0);
});

test('Rollen: lesen alle, Rückrufstatus nur owner/admin/editor, Transkript nur owner/admin', { skip }, async () => {
  const S = await P.stack(); const o = await S.user('c-role-owner@example.test'); const H = { 'x-tenant-id': o.tenantId };
  const [id] = await seed(o.tenantId, [{ at: minutesAgo(1) }]);
  const clients = { owner: o.c };
  for (const role of ['admin', 'editor', 'viewer', 'billing']) {
    const p = await S.user(`c-role-${role}@example.test`); await owner('INSERT INTO memberships (tenant_id, user_id, role) VALUES ($1, $2, $3)', [o.tenantId, p.userId, role]); clients[role] = p.c;
  }
  const expect = (role, status, r) => assert.equal(r.status, status, `${role}: ${r.status} ${r.text}`);
  for (const role of Object.keys(clients)) {
    const c = clients[role];
    expect(role, 200, await c.get('/calls', H)); expect(role, 200, await c.get(`/calls/${id}`, H)); expect(role, 200, await c.get('/calls/summary?days=7', H));
    const patch = await c.patch(`/calls/${id}`, { callbackStatus: 'offen' }, H);
    if (['owner', 'admin', 'editor'].includes(role)) expect(role, 200, patch); else { expect(role, 403, patch); assert.equal(patch.body.error, 'rolle'); }
    const tr = await c.get(`/calls/${id}/transcript`, H);
    if (['owner', 'admin'].includes(role)) { expect(role, 404, tr); assert.equal(tr.body.error, 'kein_transkript'); } else { expect(role, 403, tr); assert.equal(tr.body.error, 'rolle'); }
  }
});

test('Zusammenfassung: echte Aggregate, Zeitraum, leere Menge, Grenzen', { skip }, async () => {
  const S = await P.stack(); const u = await S.user('c-sum@example.test');
  const zero = (await u.c.get('/calls/summary')).body;
  assert.deepEqual({ ...zero, since: undefined }, { days: 30, since: undefined, total: 0, byStatus: { klingelt: 0, aktiv: 0, beendet: 0, fehlgeschlagen: 0, abgewiesen: 0 }, totalDurationSeconds: 0, averageDurationSeconds: null, openCallbacks: 0 }, 'leer = Nullen, kein Durchschnitt erfunden');
  await seed(u.tenantId, [{ at: minutesAgo(10), secs: 120 }, { at: minutesAgo(20), secs: 60 }, { at: minutesAgo(30), status: 'fehlgeschlagen' }, { at: minutesAgo(40), status: 'abgewiesen' }, { at: new Date(Date.now() - 10 * 86400e3).toISOString(), secs: 600 }, { at: new Date(Date.now() - 60 * 86400e3).toISOString(), secs: 1000 }, { at: minutesAgo(50), cb: 'offen' }]);
  const d30 = (await u.c.get('/calls/summary')).body; assert.equal(d30.total, 6); assert.equal(d30.byStatus.beendet, 4); assert.equal(d30.byStatus.fehlgeschlagen, 1); assert.equal(d30.byStatus.abgewiesen, 1); assert.equal(d30.totalDurationSeconds, 780); assert.equal(d30.averageDurationSeconds, 195); assert.equal(d30.openCallbacks, 1);
  const d7 = (await u.c.get('/calls/summary?days=7')).body; assert.equal(d7.total, 5); assert.equal(d7.totalDurationSeconds, 180);
  const d90 = (await u.c.get('/calls/summary?days=90')).body; assert.equal(d90.total, 7); assert.equal(d90.totalDurationSeconds, 1780);
  for (const q of ['days=0', 'days=91', 'days=abc', 'days=1.5', 'days=-3']) assert.equal((await u.c.get('/calls/summary?' + q)).status, 422, q);
});

test('Rückrufstatus: nur dieses Feld änderbar, Werte validiert, Audit-Eintrag, idempotent, Änderungsfeed', { skip }, async () => {
  const S = await P.stack(); const u = await S.user('c-patch@example.test');
  const [id, other] = await seed(u.tenantId, [{ at: minutesAgo(1) }, { at: minutesAgo(2) }]);
  assert.equal((await u.c.get(`/calls/${id}`)).body.callbackStatus, 'none');
  const cursor0 = (await u.c.get('/sync/changes')).body;
  const ok = await u.c.patch(`/calls/${id}`, { callbackStatus: 'offen' }); assert.equal(ok.status, 200); assert.equal(ok.body.callbackStatus, 'offen'); assert.equal(ok.body.id, id);
  assert.equal((await u.c.patch(`/calls/${id}`, { callback_status: 'erledigt' })).body.callbackStatus, 'erledigt', 'Alias callback_status');
  assert.equal((await u.c.get(`/calls/${id}`)).body.callbackStatus, 'erledigt'); assert.equal((await u.c.get(`/calls/${other}`)).body.callbackStatus, 'none');
  for (const body of [{ callbackStatus: 'sonstwas' }, { callbackStatus: 5 }, { callbackStatus: null }, {}, { callbackStatus: 'offen', status: 'beendet' }, { status: 'beendet' }, { summary: 'x' }, { callerDisplay: NUMBER }, { transcriptAvailable: true }]) {
    const r = await u.c.patch(`/calls/${id}`, body); assert.equal(r.status, 422, JSON.stringify(body)); assert.equal(r.body.error, 'validierung');
  }
  const row = (await asApp(u.tenantId, 'SELECT status, caller_display, summary_text, transcript_available, callback_status FROM calls WHERE id = $1', [id])).rows[0];
  assert.deepEqual(row, { status: 'beendet', caller_display: '…766', summary_text: null, transcript_available: false, callback_status: 'erledigt' }, 'andere Felder unverändert');
  const audit = (await asApp(u.tenantId, "SELECT actor, detail FROM audit_log WHERE action = 'anruf.rueckruf_status' ORDER BY id")).rows;
  assert.equal(audit.length, 2); assert.equal(audit[0].actor, `user:${u.userId}`); assert.deepEqual(audit[1].detail, { anruf: id, von: 'offen', nach: 'erledigt' });
  assert.ok(!JSON.stringify(audit).includes(DIGITS));
  await u.c.patch(`/calls/${id}`, { callbackStatus: 'erledigt' }); assert.equal((await asApp(u.tenantId, "SELECT count(*)::int AS n FROM audit_log WHERE action = 'anruf.rueckruf_status'")).rows[0].n, 2, 'unveränderter Wert erzeugt keinen Eintrag');
  // Änderungsfeed: Ereignis „call“ (nur Typ/ID, keine Inhalte)
  const feed = await u.c.get(`/sync/changes?since=${encodeURIComponent(cursor0.cursor ?? cursor0.next ?? '')}`); assert.equal(feed.status, 200);
  assert.ok(feed.text.includes(id) && /"call"/.test(feed.text), 'call-Änderung im Feed'); assert.ok(!feed.text.includes('erledigt'), 'keine Inhalte im Feed');
});

test('Transkript: 404 ohne Datensatz, 403 ohne Freigabe in der Konfiguration, 200 nur mit Freigabe; entschlüsselt, no-store, nie in Liste/Detail', { skip }, async () => {
  const S = await P.stack(); const u = await S.user('c-tr@example.test');
  const [id] = await seed(u.tenantId, [{ at: minutesAgo(1) }]);
  const none = await u.c.get(`/calls/${id}/transcript`); assert.equal(none.status, 404); assert.equal(none.body.error, 'kein_transkript');
  const SECRET_TEXT = 'Synthetisches Testgespraech Anrufer sagt Hallo';
  await asApp(u.tenantId, "INSERT INTO call_transcripts (tenant_id, call_id, content_enc, basis) VALUES (app_tenant(), $1, $2, 'mandant_freigabe')", [id, encrypt(SECRET_TEXT, S.config.dataKey)]);
  const det = (await u.c.get(`/calls/${id}`)).body; assert.equal(det.transcriptAvailable, true); assert.ok(!JSON.stringify(det).includes('Testgespraech'));
  assert.ok(!(await u.c.get('/calls')).text.includes('Testgespraech'));
  // Mandantenkonfiguration ohne Aufzeichnung (Standard) → nicht freigegeben
  const denied = await u.c.get(`/calls/${id}/transcript`); assert.equal(denied.status, 403); assert.equal(denied.body.error, 'transkript_nicht_freigegeben'); assert.ok(!denied.text.includes('Testgespraech'));
  await asApp(u.tenantId, "INSERT INTO tenant_config (tenant_id, version, model) VALUES (app_tenant(), 1, $1::jsonb)", [JSON.stringify({ verhalten: { aufzeichnung: false } })]);
  assert.equal((await u.c.get(`/calls/${id}/transcript`)).status, 403);
  await asApp(u.tenantId, "INSERT INTO tenant_config (tenant_id, version, model) VALUES (app_tenant(), 2, $1::jsonb)", [JSON.stringify({ verhalten: { aufzeichnung: true } })]);
  const ok = await u.c.get(`/calls/${id}/transcript`); assert.equal(ok.status, 200); assert.equal(ok.body.text, SECRET_TEXT); assert.equal(ok.body.callId, id); assert.equal(ok.headers.get('cache-control'), 'no-store');
  { const au = (await asApp(u.tenantId, "SELECT actor, detail FROM audit_log WHERE action = 'anruf.transkript_gelesen'")).rows; assert.equal(au.length, 1, 'Lesezugriff auf das Transkript wird auditiert (Runde 3, N3)'); assert.deepEqual(au[0].detail, { anruf: id }); assert.ok(!JSON.stringify(au).includes('Testgespraech'), 'nur die Anruf-ID, nie der Inhalt'); }
  // Neuere Konfiguration ohne Aufzeichnung widerruft den Zugriff sofort
  await asApp(u.tenantId, "INSERT INTO tenant_config (tenant_id, version, model) VALUES (app_tenant(), 3, $1::jsonb)", [JSON.stringify({ verhalten: { aufzeichnung: false } })]);
  assert.equal((await u.c.get(`/calls/${id}/transcript`)).status, 403);
  void S0;
});
