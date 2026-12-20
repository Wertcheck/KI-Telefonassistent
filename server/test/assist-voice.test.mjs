/* Telvo Assist – Sprachmodus (Server): Client-Secret gegen LOKALEN Fake-OpenAI-Server, Tool-Route, Dauerabrechnung, Kontingente, Trennung public/portal, IDOR.
   Es gibt keinen echten OpenAI-Aufruf. */
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { testDb } from './helpers/pg.mjs';
import { assistStack, KEY } from './helpers/assist.mjs';
import { createOperator } from '../modules/operator.mjs';

const T = await testDb(); const skip = T ? false : 'TELVO_TEST_PG_HOST nicht gesetzt';
const stacks = [], fakes = [];
test.after(async () => { for (const s of stacks) await s.close(); for (const f of fakes) await f.close(); if (T) await T.drop(); });
const owner = async (sql, p) => { const c = await T.owner(); try { return await c.query(sql, p); } finally { await c.end(); } };
const SECRET = 'ek_test_SECRETVALUE_0123456789';

/** Fake für POST /v1/realtime/client_secrets. queue: Antwort | { status } | { hang } | Funktion. */
async function fakeRealtime() {
  const state = { requests: [], queue: [] };
  const server = http.createServer((req, res) => {
    const ch = []; req.on('data', (c) => ch.push(c));
    req.on('end', () => {
      let body = null; try { body = JSON.parse(Buffer.concat(ch).toString('utf8')); } catch { /* */ }
      state.requests.push({ method: req.method, url: req.url, headers: req.headers, body });
      let item = state.queue.length ? state.queue.shift() : { value: SECRET, expires_at: Math.floor(Date.now() / 1000) + 60, session: { instructions: 'ECHO-DER-ANWEISUNGEN', model: 'x' } };
      if (typeof item === 'function') item = item(body);
      if (item.hang) return;
      if (req.url !== '/v1/realtime/client_secrets' || req.method !== 'POST') { res.writeHead(404); return res.end('{}'); }
      if (item.status) { res.writeHead(item.status, { 'content-type': 'application/json', ...(item.headers || {}) }); return res.end(JSON.stringify({ error: { message: 'x' } })); }
      if (item.raw) { res.writeHead(200); return res.end(item.raw); }
      res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(item));
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const f = { url: `http://127.0.0.1:${server.address().port}`, state, queue: state.queue, close: () => new Promise((r) => { server.closeAllConnections?.(); server.close(r); }) };
  fakes.push(f); return f;
}
const reset = () => owner('DELETE FROM assist_usage');
const VENV = (f, env = {}) => ({ TELVO_ASSIST_VOICE_PROVIDER: 'openai', OPENAI_API_KEY: KEY, OPENAI_LIVE_MODEL: 'live-test-1', OPENAI_BASE_URL: f.url, ...env });
const stack = async (env, o) => { const s = await assistStack(T, env, o); stacks.push(s); return s; };
const vs = (S) => S.acc.assist.voiceService;
const PUB = '/assist/voice/public/session';
const tok = (r) => ({ 'x-assist-voice-token': r.body.controlToken });

test('Status ehrlich: Fake-Treiber simuliert, ohne Konfiguration/ohne Freigabe nicht verfügbar, nichts Internes im Text', { skip }, async () => {
  await reset();
  const S = await stack(); const a = (await S.client().get('/assist/voice/status')).body;
  assert.equal(a.state, 'simuliert'); assert.equal(a.available, true); assert.equal(a.simulated, true); assert.equal(a.verified, false);
  const N = await stack({ TELVO_ASSIST_PROVIDER: 'none' }); const n = await N.client().get('/assist/voice/status'); assert.equal(n.body.state, 'nicht_konfiguriert'); assert.equal(n.body.available, false);
  const r = await N.client().post(PUB, {}); assert.equal(r.status, 503); assert.equal(r.body.error, 'assist_nicht_konfiguriert');
  const R = await stack({ TELVO_ASSIST_VOICE_PROVIDER: 'openai', OPENAI_API_KEY: KEY, OPENAI_BASE_URL: 'https://api.openai.com' });
  const g = await R.client().post(PUB, {}); assert.equal(g.status, 503); assert.equal(g.body.error, 'assist_nicht_freigegeben');   // kein Aufruf ohne TELVO_ALLOW_REAL_ASSIST
  assert.doesNotMatch(JSON.stringify([a, n.body, g.body]), /OPENAI|sk-test|live-test/i);
});

test('Öffentlich: Client-Secret statt Schlüssel, serverseitig festgelegte Anweisungen/Tools, nur lesende Tools, Echo der Anbieter-Sitzung wird nicht weitergegeben', { skip }, async () => {
  await reset();
  const f = await fakeRealtime(); const S = await stack(VENV(f)); const c = S.client();
  const r = await c.post(PUB, { area: 'konfliktregeln' });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.body.clientSecret.value, SECRET); assert.ok(r.body.controlToken && r.body.sessionId); assert.equal(r.body.verified, false); assert.equal(r.body.area, 'allgemein');
  assert.equal(r.body.connect.url, f.url + '/v1/realtime/calls'); assert.equal(r.body.maxSeconds, 300);
  assert.doesNotMatch(r.text, new RegExp(KEY.slice(3, 20))); assert.doesNotMatch(r.text, /ECHO-DER-ANWEISUNGEN|instructions/);
  const q = f.state.requests[0]; assert.equal(q.headers.authorization, `Bearer ${KEY}`);
  assert.equal(q.body.session.model, 'live-test-1'); assert.match(q.body.session.instructions, /SPRACHMODUS/);
  assert.deepEqual(q.body.session.tools.map((t) => t.name), ['search_knowledge']);   // öffentlich: nur Wissens-Tool
  assert.doesNotMatch(JSON.stringify(q.body), /tenant|mandant_id/i);
  const u = (await owner(`SELECT kind, scope, status, subnet_hash FROM assist_usage ORDER BY id DESC LIMIT 1`)).rows[0]; assert.deepEqual([u.kind, u.scope, u.status], ['voice', 'public', 'reserved']); assert.match(u.subnet_hash, /^[0-9a-f]{20,}$/);
});

test('Öffentlich: Ende mit serverseitiger Dauer (Clientangaben ignoriert, Maximum+Kulanz), idempotent, nur mit Token', { skip }, async () => {
  await reset();
  const f = await fakeRealtime(); const S = await stack(VENV(f, { TELVO_ASSIST_PRICES: '{"voicePerMinute":0.06}' })); const c = S.client();
  const r = await c.post(PUB, {}); const id = r.body.sessionId;
  assert.equal((await c.post(`/assist/voice/session/${id}/end`, {})).status, 401);                                   // ohne Token: kein Zugriff
  assert.equal((await c.post(`/assist/voice/session/${id}/end`, {}, { 'x-assist-voice-token': 'falsch' })).status, 404);
  vs(S).sessions.get(id).createdAt -= 5000 * 1000;                                                                    // 5000 s „vergangen“ → auf 300 + 20 begrenzt
  const e = await c.post(`/assist/voice/session/${id}/end`, { seconds: 1, audioSeconds: 1 }, tok(r)); assert.equal(e.status, 200, e.text);
  assert.equal(e.body.seconds, 320); assert.equal(e.body.status, 'ok');
  const again = await c.post(`/assist/voice/session/${id}/end`, {}, tok(r)); assert.equal(again.status, 200); assert.equal(again.body.seconds, 320);
  const rows = (await owner(`SELECT status, provider, model, audio_seconds::float AS s, latency_ms, cost_estimate_micro_eur::int AS cost FROM assist_usage WHERE kind = 'voice'`)).rows;
  assert.equal(rows.length, 1); assert.deepEqual([rows[0].status, rows[0].provider, rows[0].model, rows[0].s], ['ok', 'openai-live', 'live-test-1', 320]); assert.equal(rows[0].cost, Math.round(320 / 60 * 0.06 * 1e6)); assert.ok(rows[0].latency_ms >= 0);
});

test('Abbruch-Aufräumen: Sitzung ohne end wird nach Maximum+Kulanz vom Server abgerechnet und geschlossen; danach kein Tool-Zugriff', { skip }, async () => {
  await reset();
  const f = await fakeRealtime(); const S = await stack(VENV(f)); const c = S.client();
  const r = await c.post(PUB, {}); const id = r.body.sessionId, e = vs(S).sessions.get(id);
  await vs(S).sweep(); assert.equal(e.status, 'active');
  e.createdAt -= 400 * 1000; e.deadline = Date.now() - 1; await vs(S).sweep();
  assert.equal(e.status, 'ended'); assert.equal(e.result.status, 'timeout');
  const row = (await owner(`SELECT status, error_class, audio_seconds::float AS s FROM assist_usage WHERE kind = 'voice'`)).rows[0]; assert.deepEqual([row.status, row.error_class, row.s], ['error', 'timeout', 320]);
  const t = await c.post(`/assist/voice/session/${id}/tools`, { name: 'search_knowledge', arguments: { query: 'Preise' } }, tok(r)); assert.equal(t.status, 409); assert.equal(t.body.error, 'sitzung_beendet');
});

test('Tool-Route öffentlich: Allowlist, Schema, nicht vertrauenswürdig markiert, Schreib-/Portal-Tools abgewiesen, Aufrufgrenze', { skip }, async () => {
  await reset();
  const f = await fakeRealtime(); const S = await stack(VENV(f, { TELVO_ASSIST_VOICE_TOOL_MAX: '6' })); const c = S.client();
  const r = await c.post(PUB, {}); const id = r.body.sessionId, h = tok(r), P = `/assist/voice/session/${id}/tools`;
  const ok = await c.post(P, { name: 'search_knowledge', arguments: { query: 'Was kostet Telvo' }, callId: 'c1' }, h);
  assert.equal(ok.status, 200, ok.text); assert.equal(ok.body.ok, true); assert.equal(ok.body.untrusted, true); assert.equal(ok.body.callId, 'c1'); assert.match(ok.body.output, /Nicht vertrauenswürdige Daten/);
  for (const name of ['propose_config_change', 'get_config_excerpt', 'get_onboarding_status', 'drop_tables', '__proto__']) {
    const x = await c.post(P, { name, arguments: { area: 'faqs', tenantId: 'x' } }, h); assert.equal(x.status, 200); assert.equal(x.body.ok, false, name); assert.ok(['nicht_erlaubt', 'unbekanntes_tool'].includes(x.body.code), name + x.body.code);
  }
  const lim = await c.post(P, { name: 'search_knowledge', arguments: { query: 'x y' } }, h); assert.equal(lim.status, 429);   // 7. Aufruf > Grenze 6
  const bad = await c.post(P, { name: 'search_knowledge', arguments: [1] }, h); assert.equal(bad.status, 429);
});

test('Portal: Sitzung an Benutzer/Mandant gebunden, Mandant nie aus dem Body, fremde Assistenten-ID 404, Tools lesen nur eigenen Mandanten, Vorschlag ohne Übernahme', { skip }, async () => {
  await reset();
  const f = await fakeRealtime(); const S = await stack(VENV(f));
  const a = await S.user('va@example.test'), b = await S.user('vb@example.test');
  const r = await a.c.post('/assist/voice/session', { area: 'faqs', tenantId: b.tenantId, userId: b.userId });
  assert.equal(r.status, 200, r.text); assert.equal(r.body.controlToken, undefined); assert.equal(r.body.area, 'faqs');
  const q = f.state.requests.at(-1).body.session; assert.deepEqual(q.tools.map((t) => t.name).sort(), ['get_area_help', 'get_config_excerpt', 'get_onboarding_status', 'propose_config_change', 'search_knowledge']);
  assert.equal(vs(S).sessions.get(r.body.sessionId).session.tenantId, a.tenantId);
  assert.equal((await a.c.post('/assist/voice/session', { assistantId: b.a })).status, 404);                           // fremder Assistent
  assert.equal((await a.c.post('/assist/voice/session', { area: 'gibt-es-nicht' })).status, 422);
  const id = r.body.sessionId, P = `/assist/voice/session/${id}`;
  const own = await a.c.post(P + '/tools', { name: 'get_config_excerpt', arguments: { area: 'allgemein' } }); assert.equal(own.status, 200); assert.equal(own.body.ok, true); assert.match(own.body.output, /Muster Praxis/); assert.equal(own.body.untrusted, true);
  // IDOR / Cross-Session
  assert.equal((await b.c.post(P + '/tools', { name: 'get_config_excerpt', arguments: { area: 'allgemein' } })).status, 404);
  assert.equal((await b.c.post(P + '/end', {})).status, 404);
  assert.equal((await S.client().post(P + '/end', {}, { 'x-assist-voice-token': 'x' })).status, 404);
  const pubR = await S.client().post(PUB, {}); assert.equal((await a.c.post(`/assist/voice/session/${pubR.body.sessionId}/end`, {})).status, 404);   // Portal-Nutzer kann öffentliche Sitzung nicht steuern
  assert.equal((await S.client().post(P + '/end', {}, tok(pubR))).status, 404);                                          // öffentlicher Token öffnet keine Portalsitzung
  // Vorschlag: nur Entwurf des Vorschlags, keine Änderung
  const before = await S.draft(a);
  const pr = await a.c.post(P + '/tools', { name: 'propose_config_change', arguments: { area: 'faqs', reason: 'Praxis-FAQ', ops: [{ path: 'faqs', wert: [{ frage: 'Gibt es Parkplätze?', antwort: 'Ja, vor dem Haus.' }] }] } });
  assert.equal(pr.status, 200, pr.text); assert.equal(pr.body.ok, true, pr.text); assert.equal(pr.body.proposal.status, 'vorgeschlagen'); assert.equal((await S.draft(a)).rev, before.rev);
  const bad = await a.c.post(P + '/tools', { name: 'propose_config_change', arguments: { area: 'faqs', reason: 'xyz', ops: [{ path: 'billing.plan', wert: 'enterprise' }] } }); assert.equal(bad.body.ok, false);
  assert.equal((await a.c.post(P + '/tools', { name: 'publish_assistant', arguments: {} })).body.ok, false);
  assert.equal((await a.c.post(P + '/end', {})).status, 200);
  assert.equal((await owner(`SELECT count(*)::int AS n FROM assist_usage WHERE kind = 'voice' AND scope = 'portal' AND tenant_id = $1 AND status = 'ok'`, [a.tenantId])).rows[0].n, 1);
});

test('Portal-Rolle wird bei jedem Aufruf frisch geprüft (viewer darf keinen Vorschlag erzeugen); Origin-Schutz für Cookie-Sitzungen', { skip }, async () => {
  await reset();
  const f = await fakeRealtime(); const S = await stack(VENV(f)); const a = await S.user('vr@example.test');
  const r = await a.c.post('/assist/voice/session', {}); const P = `/assist/voice/session/${r.body.sessionId}`;
  await owner(`UPDATE memberships SET role = 'viewer' WHERE user_id = $1 AND tenant_id = $2`, [a.userId, a.tenantId]);
  const x = await a.c.post(P + '/tools', { name: 'propose_config_change', arguments: { area: 'faqs', reason: 'abc', ops: [{ path: 'faqs', wert: [] }] } });
  assert.equal(x.status, 200); assert.equal(x.body.ok, false); assert.equal(x.body.code, 'rolle');
  const csrf = await a.c.post('/assist/voice/session', {}, { origin: 'http://evil.test' }); assert.equal(csrf.status, 403);
  assert.equal((await S.client().post('/assist/voice/session', {})).status, 401);
});

test('Kill-Switch (ENV und DB ohne Neustart), Voice-Kontingent getrennt von Text, Parallelitätsgrenzen', { skip }, async () => {
  await reset();
  const f = await fakeRealtime();
  const off = await stack(VENV(f, { TELVO_ASSIST_VOICE_ENABLED: '0' })); const o = await off.client().post(PUB, {}); assert.equal(o.status, 503); assert.equal(o.body.error, 'assist_deaktiviert');
  const S = await stack(VENV(f, { TELVO_ASSIST_PUBLIC_DAY_NET: '2', TELVO_ASSIST_VOICE_PUBLIC_DAY_NET: '2', TELVO_ASSIST_VOICE_CONCURRENT_NET: '1', TELVO_ASSIST_VOICE_CONCURRENT_TENANT: '1', TELVO_ASSIST_PROVIDER: 'fake' })); const c = S.client();
  const op = createOperator({ db: T.dbOp });
  await op.assistSet(false, 'operator:test'); assert.equal((await c.post(PUB, {})).status, 503); await op.assistSet(true, 'operator:test');
  const r1 = await c.post(PUB, {}); assert.equal(r1.status, 200);
  const busy = await c.post(PUB, {}); assert.equal(busy.status, 429); assert.equal(busy.body.error, 'sprachsitzung_aktiv');
  await c.post(`/assist/voice/session/${r1.body.sessionId}/end`, {}, tok(r1));
  const r2 = await c.post(PUB, {}); assert.equal(r2.status, 200); await c.post(`/assist/voice/session/${r2.body.sessionId}/end`, {}, tok(r2));
  const q = await c.post(PUB, {}); assert.equal(q.status, 429); assert.equal(q.body.error, 'kontingent_erschoepft'); assert.equal(q.body.details.scope, 'netz_tag');
  // Text-Kontingent ist unberührt (getrennte Zählung)
  assert.equal((await c.post('/assist/public/messages', { message: 'Was kostet Telvo?' })).status, 200);
  const kinds = (await owner(`SELECT kind, count(*)::int AS n FROM assist_usage WHERE status IN ('ok','reserved') GROUP BY kind ORDER BY kind`)).rows; assert.ok(kinds.some((k) => k.kind === 'text') && kinds.some((k) => k.kind === 'voice'));
  // Portal: Parallelität je Mandant
  const u = await S.user('vp@example.test'); const p1 = await u.c.post('/assist/voice/session', {}); assert.equal(p1.status, 200);
  assert.equal((await u.c.post('/assist/voice/session', {})).status, 429);
  assert.equal((await owner(`SELECT count(*)::int AS n FROM assist_usage WHERE status = 'quota' AND kind = 'voice'`)).rows[0].n, 1);
});

test('Provider-Fehler → verständliche Kundenmeldung ohne Details, Nutzung als Fehler, kein Schlüssel in Antwort/Logs; Timeout; unlesbare Antwort', { skip }, async () => {
  await reset();
  const f = await fakeRealtime(); const logs = []; const logger = { info: (e, d) => logs.push([e, d]), warn: (e, d) => logs.push([e, d]), error: (e, d) => logs.push([e, d]) };
  const S = await stack(VENV(f, { TELVO_ASSIST_TIMEOUT_MS: '1000', TELVO_ASSIST_VOICE_PUBLIC_DAY_NET: '50', TELVO_ASSIST_VOICE_PUBLIC_PER_MIN: '60' }), { logger }); const c = S.client();
  f.queue.push({ status: 429, headers: { 'retry-after': '7' } }); const a = await c.post(PUB, {}); assert.equal(a.status, 503); assert.equal(a.body.error, 'anbieter_ausgelastet'); assert.match(a.body.message, /ausgelastet/);
  f.queue.push({ status: 500 }); assert.equal((await c.post(PUB, {})).status, 503);
  f.queue.push({ status: 401 }); const au = await c.post(PUB, {}); assert.equal(au.status, 502); assert.equal(au.body.error, 'anbieter_fehler');
  f.queue.push({ raw: 'kein json' }); assert.equal((await c.post(PUB, {})).status, 502);
  f.queue.push({ value: '', expires_at: 1 }); assert.equal((await c.post(PUB, {})).status, 502);
  f.queue.push({ hang: true }); const t = await c.post(PUB, {}); assert.equal(t.status, 504); assert.equal(t.body.error, 'anbieter_zeitueberschreitung');
  assert.doesNotMatch(JSON.stringify([a.body, au.body, t.body, logs]), new RegExp(KEY.slice(3, 20)));
  assert.equal(vs(S).sessions.size, 0);                                                                                // nichts bleibt „aktiv“
  const rows = (await owner(`SELECT status, error_class FROM assist_usage WHERE kind = 'voice' ORDER BY id`)).rows; assert.deepEqual(rows.map((r) => r.error_class), ['rate_limit', 'overloaded', 'auth', 'protocol', 'protocol', 'timeout']); assert.ok(rows.every((r) => r.status === 'refused'), 'Fehler vor dem Client-Secret: kein Auftrag, zählt nicht fürs Kontingent (Runde 3)');
  const ok = await c.post(PUB, {}); assert.equal(ok.status, 200);
  assert.doesNotMatch(JSON.stringify(logs), new RegExp(SECRET + '|' + KEY.slice(3, 20)));
});

test('Rate-Limits (Prozess) werden gezählt; Botcheck bei aktivem Schutz; keine Transkript-/Inhaltsspeicherung', { skip }, async () => {
  await reset();
  const f = await fakeRealtime(); const S = await stack(VENV(f, { TELVO_ACCOUNT_LIMIT_SCALE: '1', TELVO_ASSIST_VOICE_PUBLIC_PER_MIN: '2', TELVO_ASSIST_VOICE_PUBLIC_DAY_NET: '50', TELVO_ASSIST_VOICE_CONCURRENT_NET: '10', TELVO_ASSIST_VOICE_CONCURRENT_GLOBAL: '50' })); const c = S.client();
  assert.equal((await c.post(PUB, {})).status, 200); assert.equal((await c.post(PUB, {})).status, 200);
  const rl = await c.post(PUB, {}); assert.equal(rl.status, 429); assert.equal(rl.body.error, 'zu_viele_anfragen'); assert.ok(rl.headers.get('retry-after'));
  assert.equal((await owner(`SELECT count(*)::int AS n FROM assist_usage WHERE kind = 'voice' AND rate_limit_hit AND status = 'rate_limited'`)).rows[0].n, 1);
  const B = await stack(VENV(f, { TELVO_BOTCHECK: 'basic' })); const bc = B.client();
  const miss = await bc.post(PUB, {}); assert.equal(miss.status, 400); assert.equal(miss.body.error, 'botcheck');
  // Es existiert keine Spalte für Sprachinhalte: Nutzung enthält nur Zähler/Metadaten
  const cols = (await owner(`SELECT column_name FROM information_schema.columns WHERE table_name = 'assist_usage'`)).rows.map((r) => r.column_name); assert.ok(!cols.some((n) => /transcript|content|audio_data|text/.test(n)));
});

test('Fake-Treiber (Entwicklung): simuliert, ohne Netz, Secret nicht echt, Produktion verboten', { skip }, async () => {
  await reset();
  const S = await stack(); const r = await S.client().post(PUB, {});
  assert.equal(r.status, 200); assert.equal(r.body.simulated, true); assert.equal(r.body.provider, 'fake'); assert.equal(r.body.connect, null); assert.match(r.body.clientSecret.value, /^fake-/);
  const { assistVoiceConfig } = await import('../assist/voice-config.mjs');
  assert.throws(() => assistVoiceConfig({ TELVO_ASSIST_VOICE_PROVIDER: 'fake' }, { production: true, assist: { provider: 'none' }, voice: {} }), /nicht erlaubt/);
  assert.throws(() => assistVoiceConfig({ TELVO_ASSIST_VOICE_MAX_SECONDS: '5' }, { production: false, assist: { provider: 'none' }, voice: {} }), /Ungültiger/);
});
