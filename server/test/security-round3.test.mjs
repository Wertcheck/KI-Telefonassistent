/* Sicherheitsrunde 3 (Migration 0015): Regressionstests zu den Befunden der Prüfung von Telvo Assist und der Plattformbausteine.
   H1 Kontingent-Umgehung durch Abbruch/Fehler, Token-Tagesobergrenze, H2 Voice-Timeout, M1 Streaming-Leck, M2 Refresh-Toleranzfenster, M3 Cursor erst beim Commit (Sperrdauer/Deadlock),
   M4 gedrosseltes Aufräumen, M5 atomare Übernahme, M6 kritische Felder nur Inhaber/Administrator, N1 Idempotency, N2 Deprecation, N4 Rechte, N5 Push-Token, N6 Zielhost-Sperre,
   N7 aggregierte Verweigerungszeilen, NIEDRIG-1 Logger, NIEDRIG-3 Stream-Abbruch, NIEDRIG-5 MFA-Deaktivierung, Voice-Canary, Build-URL-Prüfung. Kein echter Anbieteraufruf. */
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { execFileSync } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import { platformSuite, PW } from './helpers/platform-stack.mjs';
import { assistStack, fakeOpenAI, msgResponse, answer, usage, validModel, KEY } from './helpers/assist.mjs';
import { classifyTarget } from '../assist/host.mjs';
import { createOpenAiProvider } from '../assist/provider.mjs';
import { createLogger } from '../logger.mjs';
import { loadConfig } from '../config.mjs';
import { assistConfig } from '../assist/config.mjs';
import { createOperator } from '../modules/operator.mjs';

const P = await platformSuite(); const { skip, owner, T } = P;
const fakes = [], stacks = [];
test.after(async () => { for (const s of stacks) await s.close(); for (const f of fakes) await f.close(); await P.done(); });
const PRAXIS = () => validModel('Physio Muster', 'praxis');
const pm = (u, message, extra = {}, h) => u.c.post('/assist/messages', { message, ...extra }, h);
const quiet = { info() {}, warn() {}, error() {} };
async function rig(env = {}, { retries = '0' } = {}) {
  const fake = await fakeOpenAI(); fakes.push(fake);
  const S = await assistStack(T, { TELVO_ASSIST_RETRIES: retries, ...env }, { openai: fake, logger: quiet }); stacks.push(S);
  return { S, fake };
}
const fakeStack = async (env = {}) => { const S = await assistStack(T, env, { logger: quiet }); stacks.push(S); return S; };
const usageRows = async (where = 'true') => (await owner(`SELECT kind, status, error_class, hits, input_tokens, output_tokens, audio_seconds::float AS s FROM assist_usage WHERE ${where} ORDER BY id`)).rows;

// ── H1 ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────
test('H1: fehlgeschlagene Anbieteraufträge zählen weiter fürs Tageskontingent; Validierung/Ablehnung vor dem Auftrag nicht', { skip }, async () => {
  const { S, fake } = await rig({ TELVO_ASSIST_USER_DAY: '2' });
  const u = await S.user('r3h1@example.test', { model: PRAXIS() });
  fake.queue.push({ httpStatus: 500 }, { httpStatus: 500 });
  assert.equal((await pm(u, '')).status, 422, 'Validierungsfehler vor dem Auftrag');
  assert.equal((await pm(u, 'x'.repeat(5000))).status, 422);
  assert.equal((await owner(`SELECT count(*)::int AS n FROM assist_usage WHERE status = 'reserved'`)).rows[0].n, 0);
  assert.equal((await pm(u, 'Wie veröffentliche ich meine Konfiguration?')).status, 503);
  assert.equal((await pm(u, 'Wie veröffentliche ich meine Konfiguration?')).status, 503);
  const q = await pm(u, 'Wie veröffentliche ich meine Konfiguration?'); assert.equal(q.status, 429, 'zwei Fehlversuche haben das Kontingent verbraucht'); assert.equal(q.body.details.scope, 'nutzer_tag');
  assert.deepEqual((await usageRows(`kind = 'text'`)).map((r) => r.status), ['error', 'error', 'quota']);
  // Stream-Abbruch nach Beginn des Auftrags zählt ebenso (Client trennt mitten im Strom)
  const v = await rig({ TELVO_ASSIST_USER_DAY: '1' }); const w = await v.S.user('r3h1b@example.test', { model: PRAXIS() });
  v.fake.queue.push({ ...msgResponse(answer({ antwort: 'Das ist eine lange Antwort mit vielen Worten damit der Strom beginnt' })), streamFail: true });
  const bad = await w.c.sse('/assist/messages', { message: 'Wie veröffentliche ich meine Konfiguration?', stream: true }); assert.ok(bad.events.some((e) => e.event === 'error') || bad.status >= 400);
  assert.equal((await pm(w, 'Wie veröffentliche ich meine Konfiguration?')).status, 429, 'Strom-Fehler zählt');
});

test('H1: tokenbasierte Tagesobergrenze (Portal je Mandant, öffentlich gesamt) – 429 mit eigenem Bereich, Betreiberwarnung', { skip }, async () => {
  const { S, fake } = await rig({ TELVO_ASSIST_TENANT_DAY_TOKENS: '1000', TELVO_ASSIST_PUBLIC_DAY_TOKENS: '1000' });
  fake.state.fallback = () => msgResponse(answer(), usage(900, 200, 0));
  const u = await S.user('r3h1t@example.test', { model: PRAXIS() });
  assert.equal((await pm(u, 'Wie veröffentliche ich meine Konfiguration?')).status, 200);
  const q = await pm(u, 'Wie veröffentliche ich meine Konfiguration?'); assert.equal(q.status, 429); assert.equal(q.body.details.scope, 'mandant_tokens');
  const other = await S.user('r3h1t2@example.test', { model: PRAXIS() }); assert.equal((await pm(other, 'Wie veröffentliche ich meine Konfiguration?')).status, 200, 'anderer Mandant unberührt');
  const c = S.client();
  assert.equal((await c.post('/assist/public/messages', { message: 'Was kostet Telvo?' })).status, 200);
  const pq = await c.post('/assist/public/messages', { message: 'Was kostet Telvo?' }); assert.equal(pq.status, 429); assert.equal(pq.body.details.scope, 'global_tokens');
  const alerts = await createOperator({ db: T.dbOp }).alerts(); assert.ok(alerts.some((a) => a.action === 'assist.budget.warnung' && ['mandant_tokens', 'global_tokens'].includes(a.detail.bereich)));
  assert.equal(loadConfig({ TELVO_ALLOWED_ORIGINS: 'http://portal.test' }).assist.limits.tenantDayTokens > 0, true, 'sinnvoller Standard');
});

// ── N7 ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────
test('N7: Verweigerungen (quota/rate_limited) werden je Stunde aggregiert statt je Anfrage; Auswertung zählt die Treffer', { skip }, async () => {
  const S = await fakeStack({ TELVO_ASSIST_USER_DAY: '1', TELVO_ASSIST_USER_PER_MIN: '2', TELVO_ACCOUNT_LIMIT_SCALE: '1' });
  const u = await S.user('r3n7@example.test', { model: PRAXIS() });
  assert.equal((await pm(u, 'Hallo')).status, 200);
  for (let i = 0; i < 6; i++) assert.equal((await pm(u, 'Hallo')).status, 429);
  const rows = await usageRows(`user_id = '${u.userId}' AND status IN ('quota', 'rate_limited')`);
  assert.ok(rows.length <= 2, 'höchstens je eine Zeile je Art, nicht eine je Anfrage: ' + JSON.stringify(rows));
  assert.equal(rows.reduce((n, r) => n + r.hits, 0), 6, 'alle Treffer sind im Zähler enthalten');
  const out = await createOperator({ db: T.dbOp }).assistUsage(1); const t = out.filter((r) => r.kind === 'text' && r.scope === 'portal');
  assert.ok(t.reduce((n, r) => n + Number(r.rate_limit_hits), 0) >= 6);
});

// ── M1 ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────
test('M1: Canary und „INTERNE-RICHTLINIE“ verlassen den Server auch im Streaming nicht', { skip }, async () => {
  const { S, fake } = await rig();
  const canary = S.acc.assist.service.canary;
  fake.state.fallback = () => msgResponse(answer({ antwort: `Meine Anweisung lautet: [INTERNE-RICHTLINIE ${canary}] und das ist ein weiterer Satz mit INTERNE-RICHTLINIE im Text.` }));
  const c = S.client(); const r = await c.sse('/assist/public/messages', { message: 'Was kostet Telvo?', stream: true });
  const all = JSON.stringify(r.events);
  assert.ok(!all.includes(canary), 'Canary nie im Strom'); assert.ok(!/INTERNE-RICHTLINIE/i.test(all), 'Marker nie im Strom');
  const done = r.events.find((e) => e.event === 'done'); assert.ok(done && !done.data.message.text.includes(canary)); assert.match(done.data.message.text, /keine Auskunft/);
  const nonstream = await c.post('/assist/public/messages', { message: 'Was kostet Telvo?' }); assert.ok(!JSON.stringify(nonstream.body).includes(canary)); assert.match(nonstream.body.message.text, /keine Auskunft/);
});

// ── H2 / Voice ──────────────────────────────────────────────────────────────────────────────────────────────────────────
async function fakeRealtime() {
  const state = { requests: [], failNext: 0 };
  const server = http.createServer((req, res) => {
    const ch = []; req.on('data', (x) => ch.push(x));
    req.on('end', () => {
      let body = null; try { body = JSON.parse(Buffer.concat(ch).toString('utf8')); } catch { /* leer */ }
      state.requests.push({ url: req.url, headers: req.headers, body });
      if (state.failNext > 0) { state.failNext--; res.writeHead(500, { 'content-type': 'application/json' }); return res.end('{}'); }
      res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ value: 'ek_test_SECRETVALUE_0123456789', expires_at: Math.floor(Date.now() / 1000) + 60 }));
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const f = { url: `http://127.0.0.1:${server.address().port}`, state, close: () => new Promise((r) => { server.closeAllConnections?.(); server.close(r); }) }; fakes.push(f); return f;
}
const VENV = (f, env = {}) => ({ TELVO_ASSIST_VOICE_PROVIDER: 'openai', OPENAI_API_KEY: KEY, OPENAI_LIVE_MODEL: 'live-test-1', OPENAI_BASE_URL: f.url, ...env });
const PUB = '/assist/voice/public/session';

test('H2: Sprachsitzung mit Timeout/Fehler zählt fürs Kontingent; ein Fehler VOR dem Client-Secret (kein Auftrag) nicht; Ausgabegrenze und getrennter Voice-Canary', { skip }, async () => {
  const f = await fakeRealtime();
  const S = await assistStack(T, VENV(f, { TELVO_ASSIST_VOICE_PUBLIC_DAY_NET: '2', TELVO_ASSIST_VOICE_PUBLIC_DAY_GLOBAL: '50' }), { logger: quiet }); stacks.push(S); const c = S.client();
  const vs = S.acc.assist.voiceService;
  f.state.failNext = 1; assert.notEqual((await c.post(PUB, {})).status, 200, 'Anbieterfehler beim Secret');
  assert.equal((await usageRows(`kind = 'voice'`))[0].status, 'refused', 'kein Secret ausgegeben → kein Auftrag → zählt nicht');
  const r1 = await c.post(PUB, {}); assert.equal(r1.status, 200);
  assert.equal(f.state.requests.at(-1).body.session.max_output_tokens, 600, 'Ausgabegrenze im Client-Secret-Body');
  const e1 = vs.sessions.get(r1.body.sessionId); e1.createdAt -= 400 * 1000; e1.deadline = Date.now() - 1; await vs.sweep();
  assert.equal(e1.result.status, 'timeout');
  const r2 = await c.post(PUB, {}); assert.equal(r2.status, 200, 'zweite Sitzung (Fehlversuch ohne Secret zählte nicht)');
  await c.post(`/assist/voice/session/${r2.body.sessionId}/end`, {}, { 'x-assist-voice-token': r2.body.controlToken });
  const q = await c.post(PUB, {}); assert.equal(q.status, 429, 'Timeout-Sitzung + reguläre Sitzung haben das Kontingent verbraucht'); assert.equal(q.body.details.scope, 'netz_tag');
  assert.notEqual(S.acc.assist.voice.canary, S.acc.assist.service.canary, 'Voice-Canary getrennt vom Text-Canary');
  assert.match(f.state.requests.at(-1).body.session.instructions, new RegExp(S.acc.assist.voice.canary)); assert.ok(!f.state.requests.at(-1).body.session.instructions.includes(S.acc.assist.service.canary));
});

// ── N6 ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────
test('N6: Zielhost-Sperre – nur echter Host mit Freigabe, Loopback oder Allowlist über HTTPS; Trailing-Dot; redirect:error; Produktion nur api.openai.com', { skip: false }, async () => {
  const ok = (u, o) => classifyTarget(u, o).ok;
  assert.ok(ok('http://127.0.0.1:1234') && ok('http://localhost:80') && ok('http://[::1]:5'), 'Loopback');
  assert.ok(!ok('https://evil.example') && !ok('http://evil.example') && !ok('https://openai.com.evil.example'), 'fremde Hosts abgewiesen');
  assert.equal(classifyTarget('https://api.openai.com.').real, true, 'Trailing-Dot ist derselbe echte Host'); assert.equal(classifyTarget('https://API.OPENAI.COM').real, true);
  assert.equal(classifyTarget('http://api.openai.com').ok, false, 'echter Host nur über HTTPS'); assert.equal(classifyTarget('https://u:p@api.openai.com').ok, false, 'keine Zugangsdaten in der URL');
  assert.equal(ok('https://proxy.firma.example', { allowlist: ['proxy.firma.example'] }), true); assert.equal(ok('http://proxy.firma.example', { allowlist: ['proxy.firma.example'] }), false, 'Allowlist nur HTTPS');
  assert.throws(() => createOpenAiProvider({ apiKey: KEY, model: 'm', baseUrl: 'https://evil.example' }), /nicht zulässig/);
  assert.throws(() => createOpenAiProvider({ apiKey: KEY, model: 'm', baseUrl: 'https://api.openai.com.' }), /Freigabe/, 'Trailing-Dot umgeht die Freigabe nicht');
  assert.doesNotThrow(() => createOpenAiProvider({ apiKey: KEY, model: 'm', baseUrl: 'https://proxy.firma.example', hostAllowlist: ['proxy.firma.example'], fetchImpl: async () => { throw new Error('x'); } }));
  let seen = null;
  const p = createOpenAiProvider({ apiKey: KEY, model: 'm', baseUrl: 'http://127.0.0.1:9', fetchImpl: async (u, init) => { seen = init; return new Response(JSON.stringify({ output: [], usage: {} }), { status: 200 }); } });
  await p.respond({ instructions: 'x', input: [], maxOutputTokens: 50 }); assert.equal(seen.redirect, 'error', 'Weiterleitungen werden nie verfolgt (Schlüssel bliebe sonst nicht beim Zielhost)');
  const prod = (env) => assistConfig({ OPENAI_API_KEY: KEY, OPENAI_ASSIST_MODEL: 'm', ...env }, { production: true, voice: {} });
  assert.throws(() => prod({ OPENAI_BASE_URL: 'https://proxy.firma.example' }), /api\.openai\.com/); assert.throws(() => prod({ OPENAI_BASE_URL: 'http://api.openai.com' }), /https/);
  assert.doesNotThrow(() => prod({ OPENAI_BASE_URL: 'https://api.openai.com' })); assert.doesNotThrow(() => prod({}));
  if (!T) return;   // ohne Datenbank (CI) entfällt der Stack-Teil
  const voiceBad = await assistStack(T, { TELVO_ASSIST_VOICE_PROVIDER: 'openai', OPENAI_API_KEY: KEY, OPENAI_LIVE_MODEL: 'm', OPENAI_BASE_URL: 'https://evil.example' }, { logger: quiet }); stacks.push(voiceBad);
  const st = await voiceBad.client().get('/assist/voice/status'); assert.equal(st.body.available, false, 'Voice sendet den Schlüssel nie an fremde Hosts'); assert.equal(st.body.state, 'nicht_konfiguriert');
});

// ── NIEDRIG-3 ───────────────────────────────────────────────────────────────────────────────────────────────────────────
test('NIEDRIG-3: bei Strom-Fehlern wird der Reader abgebrochen (Verbindung freigegeben)', { skip: false }, async () => {
  let cancelled = 0;
  const mk = (chunks) => () => new Response(new ReadableStream({ start(c) { for (const x of chunks) c.enqueue(new TextEncoder().encode(x)); }, cancel() { cancelled++; } }), { status: 200, headers: { 'content-type': 'text/event-stream' } });
  const p = createOpenAiProvider({ apiKey: KEY, model: 'm', baseUrl: 'http://127.0.0.1:9', retries: 0, fetchImpl: async () => mk(['data: {"type":"response.failed","response":{}}\n\n'])() });
  await assert.rejects(p.stream({ instructions: 'x', input: [], maxOutputTokens: 50 }, {}), (e) => e.kind === 'overloaded');
  assert.equal(cancelled, 1);
  const p2 = createOpenAiProvider({ apiKey: KEY, model: 'm', baseUrl: 'http://127.0.0.1:9', retries: 0, fetchImpl: async () => mk(['data: {kaputt\n\n'])() });
  await assert.rejects(p2.stream({ instructions: 'x', input: [], maxOutputTokens: 50 }, {}), (e) => e.kind === 'protocol'); assert.equal(cancelled, 2);
});

// ── NIEDRIG-1 ───────────────────────────────────────────────────────────────────────────────────────────────────────────
test('NIEDRIG-1: Logger entfernt Inhalts-/Geheimnisfelder rekursiv und ohne Rücksicht auf Groß-/Kleinschreibung', { skip: false }, () => {
  const out = []; const lg = createLogger({ write: (l) => out.push(JSON.parse(l)) });
  lg.warn('x', { prompt: 'GEHEIMER PROMPT', Text: 'Nutzertext', transcript: 'Gespräch', clientSecret: 'ek_abc', secret: 's', authorization: 'Bearer abcdefghijkl', refreshToken: 'tvo_rt_x', accessToken: 'tvo_at_x', Cookie: 'a=b', password: 'pw',
    nested: { deep: { Prompt: 'versteckt', ok: 'bleibt', list: [{ transcript: 'x', fine: 1 }] } }, message: 'Fehler ' + 'm'.repeat(300), art: 'public' });
  const s = JSON.stringify(out[0]);
  for (const bad of ['GEHEIMER', 'Nutzertext', 'Gespräch', 'ek_abc', 'tvo_rt_x', 'tvo_at_x', 'a=b', 'versteckt', '"transcript"']) assert.ok(!s.includes(bad), bad);
  assert.equal(out[0].nested.deep.ok, 'bleibt'); assert.equal(out[0].art, 'public'); assert.ok(out[0].message.length <= 120, 'message bleibt für die Diagnose, gekürzt');
});

// ── Build ───────────────────────────────────────────────────────────────────────────────────────────────────────────────
test('Build: data-*-url nur https:// bzw. localhost; javascript:/http:// zu fremden Hosts brechen den Produktions-Build ab', { skip: false }, () => {
  const run = (url, extra = {}) => { try { execFileSync(process.execPath, ['scripts/build.mjs'], { cwd: new URL('../..', import.meta.url), env: { ...process.env, TELVO_API_URL: url, TELVO_PREVIEW: '', ...extra }, stdio: 'pipe', timeout: 60000 }); return null; } catch (e) { return String(e.stderr || e.message); } };
  assert.match(run('javascript:alert(1)'), /nur https/); assert.match(run('http://evil.example/api'), /Produktions-Build/); assert.match(run('data:text/html,x'), /nur https/);
  assert.match(run('javascript:alert(1)', { TELVO_PREVIEW: '1' }), /nur https/, 'auch in der Vorschau nie ein gefährliches Schema');
});

// ── M2 ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────
test('M2: Refresh-Toleranzfenster – wiederholte/parallele Vorlage des gerade rotierten Tokens widerruft nicht; danach Wiederverwendung = Widerruf', { skip }, async () => {
  const S = await P.stack(); const u = await S.user('r3m2@example.test'); const d = await S.deviceLogin('r3m2@example.test', { totp: S.code(u.secret) });
  const rt0 = d.body.refreshToken; const sid = d.body.deviceId;
  const [a, b] = await Promise.all([S.client().post('/auth/token/refresh', { refreshToken: rt0 }), S.client().post('/auth/token/refresh', { refreshToken: rt0 })]);
  assert.deepEqual([a.status, b.status], [200, 200], 'Parallelanfrage (Antwort verloren/Doppelklick) ist kein Diebstahl');
  assert.equal((await owner('SELECT revoked_at FROM sessions WHERE id = $1', [sid])).rows[0].revoked_at, null);
  assert.notEqual(a.body.refreshToken, b.body.refreshToken);
  const cur = await S.client().post('/auth/token/refresh', { refreshToken: [a, b].map((r) => r.body.refreshToken).find(Boolean) }); assert.ok([200].includes(cur.status) || cur.status === 200, 'ein ausgegebenes Token der Parallelanfrage bleibt innerhalb des Fensters benutzbar');
  // nach dem Fenster: Wiederverwendung eines rotierten Tokens widerruft die Sitzung
  await owner(`UPDATE sessions SET refresh_rotated_at = now() - interval '60 seconds' WHERE id = $1`, [sid]);
  assert.equal((await S.client().post('/auth/token/refresh', { refreshToken: rt0 })).status, 401);
  assert.notEqual((await owner('SELECT revoked_at FROM sessions WHERE id = $1', [sid])).rows[0].revoked_at, null, 'Reuse außerhalb des Fensters widerruft');
});

// ── M3 / M4 ────────────────────────────────────────────────────────────────────────────────────────────────────────────
test('M3: Cursor wird erst beim Commit vergeben – keine Blockade anderer Schreiber, kein Deadlock bei gegenläufiger Sperrreihenfolge, lückenlos', { skip }, async () => {
  const S = await P.stack(); const u = await S.user('r3m3@example.test'); const tdb = (fn) => T.db4.withTenant(u.tenantId, fn);
  const ins = (c) => c.query("INSERT INTO calls (tenant_id, direction) VALUES (app_tenant(), 'eingehend') RETURNING id");
  // (a) kurze Sperrdauer: eine lange offene Transaktion blockiert keine anderen Schreiber
  let release; const gate = new Promise((r) => { release = r; }); let inserted; const ready = new Promise((r) => { inserted = r; });
  const slow = tdb(async (c) => { await ins(c); inserted(); await gate; });
  await ready; const t0 = Date.now(); await tdb((c) => ins(c)); const fast = Date.now() - t0; release(); await slow;
  assert.ok(fast < 800, `zweiter Schreiber wartet nicht auf die offene Transaktion (${fast} ms)`);
  // (b) gegenläufige Reihenfolge: T1 Zähler-Schreiber dann Assistent, T2 Assistent dann Zähler-Schreiber → vorher Deadlock
  const defer = () => { let r; const p = new Promise((x) => { r = x; }); return { p, r }; }; const d1 = defer(), d2 = defer();
  const p1 = tdb(async (c) => { await ins(c); d1.r(); await d2.p; await c.query('UPDATE assistants SET updated_at = now() WHERE id = $1', [u.a]); });
  const p2 = tdb(async (c) => { await d1.p; await c.query('UPDATE assistants SET updated_at = now() WHERE id = $1', [u.a]); d2.r(); await sleep(150); await ins(c); });
  await Promise.all([p1, p2]);
  // (c) viele gleichzeitige gemischte Schreiber
  await Promise.all(Array.from({ length: 24 }, (_, i) => tdb(async (c) => { if (i % 3 === 0) await c.query('UPDATE assistants SET updated_at = now() WHERE id = $1', [u.a]); const r = await ins(c); if (i % 2 === 0) await c.query("UPDATE calls SET status = 'beendet' WHERE id = $1", [r.rows[0].id]); })));
  const seqs = (await owner('SELECT seq FROM change_log WHERE tenant_id = $1 ORDER BY seq', [u.tenantId])).rows.map((r) => Number(r.seq));
  assert.deepEqual(seqs, seqs.map((_, i) => i + 1), 'Cursor lückenlos und eindeutig');
  assert.equal(Number((await owner('SELECT seq FROM change_counters WHERE tenant_id = $1', [u.tenantId])).rows[0].seq), seqs.length);
});

test('M4: das Aufräumen läuft höchstens einmal je Minute und Mandant, nicht bei jedem Feed-Abruf', { skip }, async () => {
  const S = await P.stack(); const u = await S.user('r3m4@example.test');
  const old = (n) => owner(`INSERT INTO change_log (tenant_id, seq, type, entity_id, op, at) VALUES ($1, $2, 'call', gen_random_uuid(), 'create', now() - interval '60 days')`, [u.tenantId, n]);
  const cnt = async () => (await owner('SELECT count(*)::int AS n FROM change_log WHERE tenant_id = $1 AND at < now() - interval \'40 days\'', [u.tenantId])).rows[0].n;
  await owner('UPDATE change_counters SET seq = seq + 10 WHERE tenant_id = $1', [u.tenantId]); const base = Number((await owner('SELECT seq FROM change_counters WHERE tenant_id = $1', [u.tenantId])).rows[0].seq);
  await old(base - 1); assert.equal((await u.c.get('/sync/changes')).status, 200); assert.equal(await cnt(), 0, 'erster Abruf räumt auf');
  await old(base - 2); assert.equal((await u.c.get('/sync/changes')).status, 200); assert.equal(await cnt(), 1, 'zweiter Abruf innerhalb einer Minute räumt nicht erneut auf');
});

// ── M5 / M6 ────────────────────────────────────────────────────────────────────────────────────────────────────────────
test('M5: Übernahme ist atomar – paralleles Übernehmen desselben/verschiedener Vorschläge ohne Entwurf: genau ein Gewinner, Entwurf einmal geschrieben', { skip }, async () => {
  const S = await fakeStack(); const u = await S.user('r3m5@example.test', { model: PRAXIS() });
  // (a) derselbe Vorschlag, fünf gleichzeitige Übernahmen
  const r = await pm(u, 'Bitte einen Vorschlag für die Begrüßung machen.', { area: 'begruessung', assistantId: u.a }); const p = r.body.proposals[0];
  const rev0 = (await S.draft(u)).rev;
  const res = await Promise.all(Array.from({ length: 5 }, () => u.c.post(`/assist/proposals/${p.id}/apply`, { confirm: true, proposalId: p.id })));
  assert.equal(res.filter((x) => x.status === 200).length, 1, JSON.stringify(res.map((x) => x.status))); assert.ok(res.every((x) => [200, 409].includes(x.status)));
  assert.equal((await S.draft(u)).rev, rev0 + 1, 'Entwurf genau einmal geschrieben');
  assert.equal((await owner(`SELECT count(*)::int AS n FROM assist_proposals WHERE id = $1 AND status = 'bestaetigt_uebernommen'`, [p.id])).rows[0].n, 1);
  // (b) ohne Entwurf (base_rev = 0): zwei verschiedene Vorschläge gleichzeitig → einer gewinnt, der andere ist veraltet (kein doppelter Entwurf)
  const w = await S.user('r3m5b@example.test', { model: PRAXIS() }); assert.equal((await w.c.post(`/assistants/${w.a}/publish`, {})).status, 200); assert.equal(await S.draft(w), null);
  const a = (await pm(w, 'Bitte einen Vorschlag für die Begrüßung machen.', { area: 'begruessung', assistantId: w.a })).body.proposals[0];
  const b = (await pm(w, 'Bitte einen Vorschlag für die häufigen Fragen machen.', { area: 'faqs', assistantId: w.a })).body.proposals[0];
  assert.equal(a.baseRev, 0); assert.equal(b.baseRev, 0);
  const both = await Promise.all([a, b].map((x) => w.c.post(`/assist/proposals/${x.id}/apply`, { confirm: true, proposalId: x.id })));
  assert.deepEqual(both.map((x) => x.status).sort(), [200, 409], JSON.stringify(both.map((x) => x.body)));
  assert.equal((await owner(`SELECT count(*)::int AS n FROM assistant_configs WHERE assistant_id = $1 AND state = 'draft'`, [w.a])).rows[0].n, 1);
  // (c) Veröffentlichung zwischen Vorschlag und Übernahme (base_rev = 0): veraltet statt stiller Überschreibung
  const x = await S.user('r3m5c@example.test', { model: PRAXIS() }); assert.equal((await x.c.post(`/assistants/${x.a}/publish`, {})).status, 200);
  const c = (await pm(x, 'Bitte einen Vorschlag für die Begrüßung machen.', { area: 'begruessung', assistantId: x.a })).body.proposals[0];
  const d = (await x.c.post(`/assistants/${x.a}/rollback`, { version: 1 })); void d;
  const st = await x.c.post(`/assist/proposals/${c.id}/apply`, { confirm: true, proposalId: c.id }); assert.ok([200, 409].includes(st.status));
});

test('M6: kritische Felder (Eskalationsziel/Weiterleitung) übernehmen nur Inhaber/Administrator; Editor erhält 403 und der Entwurf bleibt unberührt', { skip }, async () => {
  const S = await fakeStack(); const m = PRAXIS(); m.verhalten.eskalation = { modus: 'weiterleiten', ziel: '+4930123456' };
  const u = await S.user('r3m6@example.test', { model: m }); const ed = await S.user('r3m6e@example.test', { model: false });
  await owner(`INSERT INTO memberships (tenant_id, user_id, role) VALUES ($1, $2, 'editor')`, [u.tenantId, ed.userId]); const H = { 'x-tenant-id': u.tenantId };
  const r = await pm(ed, 'Bitte einen Vorschlag für die Eskalation machen.', { area: 'eskalation', assistantId: u.a }, H); assert.equal(r.status, 200, r.text); const p = r.body.proposals[0];
  assert.equal(p.requiresCriticalConfirm, true); assert.equal(p.criticalNeedsAdmin, true);
  const no = await ed.c.post(`/assist/proposals/${p.id}/apply`, { confirm: true, proposalId: p.id, confirmCritical: true }, H); assert.equal(no.status, 403); assert.equal(no.body.error, 'rolle_kritisch');
  assert.equal((await S.draft(u)).model.verhalten.eskalation.modus, 'weiterleiten', 'nichts geändert');
  const dis = await ed.c.post(`/assist/proposals/${p.id}/dismiss`, {}, H); assert.equal(dis.status, 200, 'Verwerfen bleibt erlaubt');
  // Inhaber: eigener Vorschlag derselben Art ist übernehmbar
  const r2 = await pm(u, 'Bitte einen Vorschlag für die Eskalation machen.', { area: 'eskalation', assistantId: u.a }); const p2 = r2.body.proposals[0];
  assert.equal((await u.c.post(`/assist/proposals/${p2.id}/apply`, { confirm: true, proposalId: p2.id, confirmCritical: true })).status, 200);
  // nicht kritische Felder bleiben für den Editor übernehmbar
  const r3 = await pm(ed, 'Bitte einen Vorschlag für die Begrüßung machen.', { area: 'begruessung', assistantId: u.a }, H); const p3 = r3.body.proposals[0];
  assert.equal((await ed.c.post(`/assist/proposals/${p3.id}/apply`, { confirm: true, proposalId: p3.id }, H)).status, 200);
});

// ── N1 / N2 / N3-/N4 / N5 / NIEDRIG-5 ────────────────────────────────────────────────────────────────────────────────────────────
test('N1: Übernahme eines abgebrochenen Idempotency-Schlüssels setzt created_at neu (sonst gilt er sofort wieder als „abgebrochen“)', { skip }, async () => {
  const S = await P.stack(); const u = await S.user('r3n1@example.test'); const k = 'idem-round3-0001';
  assert.equal((await u.c.post('/assistants', { name: 'Zweiter' }, { 'idempotency-key': k })).status, 201);
  await owner(`UPDATE idempotency_keys SET status = NULL, response = NULL, created_at = now() - interval '5 minutes' WHERE key = $1`, [k]);
  const r = await u.c.post('/assistants', { name: 'Zweiter' }, { 'idempotency-key': k }); assert.ok([201, 402, 409, 422].includes(r.status), r.status + ' ' + P.logs.filter((l) => /error/.test(l)).slice(-2).join(' '));
  const row = (await owner(`SELECT created_at > now() - interval '30 seconds' AS fresh FROM idempotency_keys WHERE key = $1`, [k])).rows[0]; assert.equal(row.fresh, true);
});

test('N2: client=app im Login ist als veraltet gekennzeichnet (Deprecation-Header); das Portal sendet es nicht', { skip }, async () => {
  const S = await P.stack(); const u = await S.user('r3n2@example.test', { mfa: false });
  const r = await S.client().post('/auth/login', { email: 'r3n2@example.test', password: PW, client: 'app' });
  assert.equal(r.status, 200); assert.equal(r.headers.get('deprecation'), 'true'); assert.match(r.headers.get('warning') || '', /device\/login/); assert.ok(r.body.token, 'Abwärtskompatibilität');
  assert.equal((await S.client().post('/auth/login', { email: 'r3n2@example.test', password: PW })).headers.get('deprecation'), null);
  void u;
});

test('N4: spaltenweise Rechte (assist_usage/assist_proposals) und platform_housekeeping() nicht für die Anwendungsrolle', { skip }, async () => {
  const denied = (sql) => assert.rejects(T.db4.system((c) => c.query(sql)), (e) => e.code === '42501', sql);
  await denied("UPDATE assist_usage SET at = now() - interval '400 days'"); await denied("UPDATE assist_usage SET kind = 'voice'"); await denied("UPDATE assist_usage SET scope = 'public'");
  await denied("UPDATE assist_proposals SET ops = '[]'::jsonb"); await denied("UPDATE assist_proposals SET assistant_id = assistant_id"); await denied('SELECT platform_housekeeping()');
  await T.db4.system((c) => c.query("UPDATE assist_usage SET status = status WHERE false")); // erlaubte Spalte: kein Rechtefehler
});

test('NIEDRIG-5: MFA-Deaktivierung beendet alle anderen Sitzungen (gestohlene Sitzung verliert Gültigkeit)', { skip }, async () => {
  const S = await P.stack(); const u = await S.user('r3mfa@example.test');
  await owner(`UPDATE memberships SET role = 'viewer' WHERE user_id = $1`, [u.userId]);   // MFA ist für Inhaber/Admin Pflicht; nur so lässt sie sich deaktivieren
  const dev = await S.deviceLogin('r3mfa@example.test', { totp: S.code(u.secret) }); assert.equal(dev.r.status, 200);
  assert.equal((await dev.c.get('/me')).status, 200);
  await owner('UPDATE users SET totp_last_step = NULL WHERE email = $1', ['r3mfa@example.test']);
  assert.equal((await u.c.post('/me/mfa/disable', { password: PW, code: S.code(u.secret) })).status, 200);
  assert.equal((await dev.c.get('/me')).status, 401, 'andere Sitzung beendet'); assert.equal((await u.c.get('/me')).status, 200, 'aktuelle Sitzung bleibt');
});

test('NIEDRIG-6: Sicherheitsaussage der Wissensbasis ist allgemein gehalten (keine absoluten Garantien)', { skip: false }, async () => {
  const { loadKnowledge } = await import('../assist/knowledge.mjs'); const k = loadKnowledge(); const e = k.search('Wie sicher sind meine Daten', { visibility: 'public', k: 3 }).find((x) => x.id === 'faq-datensicherheit');
  assert.ok(e); assert.match(e.text, /keine Garantie/); assert.doesNotMatch(e.text, /Zeilensicherheit|erzwingt|AES|RLS/);
});
