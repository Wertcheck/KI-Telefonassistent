import test from 'node:test';
import assert from 'node:assert/strict';
import { testDb } from './helpers/pg.mjs';
import { startFakeLive } from './helpers/fake-live.mjs';
import { platformRepo, tenantRepo } from '../db/repos.mjs';
import { loadConfig } from '../config.mjs';
import { createApp } from '../app.mjs';
import { createLogger } from '../logger.mjs';
import { createMockProvider } from '../providers/mock.mjs';
import { createLiveClient } from '../voice/openai-live.mjs';
import { createVoiceService, didFromHeaders } from '../voice/service.mjs';
import { signWebhook } from '../voice/signature.mjs';
import { NO_ANSWER } from '../voice/tools.mjs';

const T = await testDb();
const skip = T ? false : 'TELVO_TEST_PG_HOST nicht gesetzt (lokaler Testcluster: scripts/test-pg.sh start)';
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 4000) { const t = Date.now(); while (Date.now() - t < ms) { if (await fn()) return true; await wait(20); } return false; }
const SECRET = 'whsec_' + Buffer.from('test-webhook-geheimnis-fuer-tests').toString('base64');
const DID_A = '+4930111111', DID_B = '+4930222222', DID_P = '+4930333333', CALLER = '+4915112345678';
let n = 0;

let fake, ctx = {};
async function boot(over = {}) {
  fake = await startFakeLive();
  const lines = [];
  const config = loadConfig({ TELVO_ALLOWED_ORIGINS: 'https://x.test', OPENAI_API_KEY: fake.apiKey, OPENAI_WEBHOOK_SECRET: SECRET, TELVO_DATABASE_URL: 'postgres://x', OPENAI_BASE_URL: fake.baseUrl });
  config.voice.reconnect = { baseMs: 10, maxMs: 40, attempts: 3 };
  Object.assign(config.voice.limits, over);
  const logger = createLogger({ write: (l) => lines.push(l) });
  const client = createLiveClient({ apiKey: fake.apiKey, baseUrl: fake.baseUrl });
  const platform = platformRepo(T.db4);
  const voice = createVoiceService({ config, db: T.db4, platform, client, logger });
  const app = createApp({ config, provider: createMockProvider(), logger, voice });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  return { config, lines, voice, app, platform, base: `http://127.0.0.1:${app.server.address().port}` };
}
const sipBody = (session, did = DID_A, extra = {}) => JSON.stringify({ object: 'event', id: 'evt_' + session, type: 'live.transport.incoming', created_at: 1, data: { type: 'sip', session_id: session,
  sip_headers: [{ name: 'From', value: `sip:${CALLER}@carrier.example` }, { name: 'To', value: `sip:${did}@carrier.example` }, { name: 'Call-ID', value: 'c-' + session }], ...extra } });
async function post(b, body, { id = 'wh_' + ++n, ts = String(Math.floor(Date.now() / 1000)), secret = SECRET } = {}) {
  return fetch(b.base + '/api/v1/voice/webhooks/openai', { method: 'POST', body, headers: { 'content-type': 'application/json', 'webhook-id': id, 'webhook-timestamp': ts, 'webhook-signature': signWebhook(secret, id, ts, body) } });
}
const actions = (s) => fake.rest.filter((r) => r.session === s).map((r) => r.action);

test.after(async () => { if (T) await T.drop(); });

test('Vorbereitung: Mandanten A (aktiv, Wissen), B (aktiv, Wissen), P (pausierte Route)', { skip }, async () => {
  const plat = platformRepo(T.db4);
  ctx.A = await plat.createTenant('Praxis Alpha'); ctx.B = await plat.createTenant('Kanzlei Beta'); ctx.P = await plat.createTenant('Pausiert GmbH');
  for (const [id, did] of [[ctx.A, DID_A], [ctx.B, DID_B], [ctx.P, DID_P]]) {
    const r = tenantRepo(T.db4, id); await r.setStatus('aktiv'); await r.routes.add({ did, provider: 'test' });
  }
  await tenantRepo(T.db4, ctx.P).routes.setStatus(DID_P, 'pausiert');
  await tenantRepo(T.db4, ctx.A).knowledge.add({ title: 'Öffnungszeiten', body: 'Alpha ist Montag bis Freitag von 8 bis 16 Uhr geöffnet.' });
  await tenantRepo(T.db4, ctx.B).knowledge.add({ title: 'Mandatsannahme', body: 'Beta nimmt Erstgespräche nur nach Terminvereinbarung an.' });
  await tenantRepo(T.db4, ctx.A).config.publish({ unternehmen: { name: 'Praxis Alpha' }, verhalten: { begruessung: 'Guten Tag, hier ist der KI-Assistent der Praxis Alpha.' } });
});

test('didFromHeaders: sip, tel, Spitzklammern, Fremdformate', () => {
  const h = (v) => [{ name: 'to', value: v }];
  assert.equal(didFromHeaders(h('<sip:+4930123456@x.de;user=phone>')), '+4930123456');
  assert.equal(didFromHeaders(h('"Telvo" <sip:4930123456@x.de>;tag=1')), '+4930123456');
  assert.equal(didFromHeaders(h('tel:+4930123456')), '+4930123456');
  for (const bad of ['sip:agent@example.com', 'sip:+49;x', 'http://x', '', 'sip:+0301234@x']) assert.equal(didFromHeaders(h(bad)), null, bad);
  assert.equal(didFromHeaders([]), null);
  assert.equal(didFromHeaders(undefined), null);
});

test('Ende-zu-Ende (Fake): Webhook → accept → Sideband → Tool aus Wissen → Ende mit bestätigter Nutzung', { skip }, async () => {
  const b = await boot();
  try {
    const res = await post(b, sipBody('live_e2e'));
    assert.equal(res.status, 200); assert.deepEqual(await res.json(), { accepted: true });
    assert.ok(await until(() => fake.attaches >= 1), 'Sideband nicht angehängt');
    const acc = fake.rest.find((r) => r.action === 'accept');
    assert.equal(acc.session, 'live_e2e'); assert.equal(acc.auth, 'Bearer test-key');
    assert.equal(acc.body.session.model, 'gpt-live-1.1'); assert.deepEqual(acc.body.session.delegation, { type: 'client' });
    assert.match(acc.body.session.instructions, /Praxis Alpha/); assert.match(acc.body.session.instructions, /KI/); assert.equal(acc.body.session.audio.output.voice, 'marin');
    assert.equal(acc.body.session.audio.format, undefined, 'SIP: kein audio.format');
    assert.equal(acc.body.session.store, undefined, 'keine Aufzeichnung: store wird nicht gesetzt (Default false)');

    const a = tenantRepo(T.db4, ctx.A);
    assert.ok(await until(async () => fake.connections('live_e2e') === 1));
    fake.emit('live_e2e', { type: 'transport.answered', event_id: 'ea' });
    fake.emit('live_e2e', { type: 'session.delegation.created', event_id: 'eb', delegation: { id: 'dg1', target: 'wissen_suchen', arguments: { frage: 'Öffnungszeiten' } } });
    assert.ok(await until(() => fake.received.some((r) => r.delegation_id === 'dg1')));
    assert.match(fake.received.find((r) => r.delegation_id === 'dg1').content, /Montag bis Freitag/);
    // zweites Tool: Frage, deren Antwort nur bei Mandant B steht, bleibt unbeantwortet
    fake.emit('live_e2e', { type: 'session.delegation.created', event_id: 'ec', delegation: { id: 'dg2', target: 'wissen_suchen', arguments: { frage: 'Mandatsannahme Erstgespräche' } } });
    assert.ok(await until(() => fake.received.some((r) => r.delegation_id === 'dg2')));
    assert.equal(fake.received.find((r) => r.delegation_id === 'dg2').content, NO_ANSWER);
    // nicht erlaubtes Tool
    fake.emit('live_e2e', { type: 'session.delegation.created', event_id: 'ed', delegation: { id: 'dg3', target: 'konto_loeschen', arguments: {} } });
    assert.ok(await until(() => fake.received.some((r) => r.delegation_id === 'dg3')));
    assert.equal(fake.received.find((r) => r.delegation_id === 'dg3').content, NO_ANSWER);

    fake.emit('live_e2e', { type: 'session.usage.updated', event_id: 'ee', usage: { seconds: 40 } });
    fake.emit('live_e2e', { type: 'session.closed', event_id: 'ef', reason: 'remote_hangup', usage: { seconds: 42 } });
    assert.ok(await until(async () => { await b.voice.idle(); return b.voice.activeCount() === 0; }));
    await b.voice.idle();
    const row = await T.db4.withTenant(ctx.A, async (c) => (await c.query("SELECT * FROM calls WHERE openai_session_id = 'live_e2e'")).rows[0]);
    assert.equal(row.status, 'beendet'); assert.equal(row.close_reason, 'remote_hangup'); assert.equal(row.billed_seconds, 42); assert.equal(row.usage_confirmed, true);
    assert.match(row.caller_hash, /^[0-9a-f]{64}$/); assert.ok(!row.caller_hash.includes('1511234'));
    assert.equal(row.caller_display, '…678', 'nur maskierte Anzeige (letzte drei Ziffern), nie die Rufnummer'); assert.ok(!JSON.stringify(row).includes('15112345678') && row.summary_text === null && row.callback_status === 'none' && row.transcript_available === false, 'keine Klartext-Nummer, keine erfundene Zusammenfassung');
    assert.equal(await a.usage.total('live_seconds'), 42); assert.equal(await a.usage.total('tool_call'), 2);      // zwei erlaubte Tool-Läufe; das nicht erlaubte Tool wird nicht gezählt
    const events = await T.db4.withTenant(ctx.A, async (c) => (await c.query('SELECT type FROM call_events WHERE call_id = $1', [row.id])).rows.map((r) => r.type));
    assert.ok(events.includes('transport.answered') && events.includes('session.closed'));
    // Mandant B sieht nichts von diesem Anruf
    assert.equal(await T.db4.withTenant(ctx.B, async (c) => Number((await c.query('SELECT count(*) AS n FROM calls')).rows[0].n)), 0);
    // Logs: weder Rufnummern noch Schlüssel noch Geheimnis
    const log = b.lines.join('\n');
    assert.ok(!log.includes('1511234') && !log.includes('4930111111') && !log.includes('test-key') && !log.includes('whsec_'));
  } finally { b.app.close(); await fake.close(); }
});

test('Ungültige Signatur, falscher Zeitstempel und kaputtes JSON: nie accept', { skip }, async () => {
  const b = await boot();
  try {
    const body = sipBody('live_sig');
    assert.equal((await post(b, body, { secret: 'whsec_' + Buffer.from('falsch').toString('base64') })).status, 401);
    assert.equal((await post(b, body, { ts: String(Math.floor(Date.now() / 1000) - 3600) })).status, 401);
    const raw = await fetch(b.base + '/api/v1/voice/webhooks/openai', { method: 'POST', body, headers: { 'content-type': 'application/json' } });
    assert.equal(raw.status, 401);
    assert.equal((await post(b, '{kaputt')).status, 400);
    await b.voice.idle(); assert.equal(fake.rest.length, 0);
  } finally { b.app.close(); await fake.close(); }
});

test('Doppelte Zustellung: nur ein accept (ein Handler je Anruf)', { skip }, async () => {
  const b = await boot();
  try {
    const body = sipBody('live_dup');
    const r1 = await post(b, body, { id: 'wh_dup_1' }), r2 = await post(b, body, { id: 'wh_dup_1' });
    assert.deepEqual([await r1.json(), await r2.json()], [{ accepted: true }, { duplicate: true }]);
    await b.voice.idle(); assert.equal(fake.rest.filter((r) => r.action === 'accept').length, 1);
    fake.emit('live_dup', { type: 'session.closed', event_id: 'x', reason: 'remote_hangup', usage: { seconds: 1 } }); await until(() => b.voice.activeCount() === 0); await b.voice.idle();
  } finally { b.app.close(); await fake.close(); }
});

test('Unbekannte Nummer, pausierte Route, fehlender To-Header, fremdes Ereignis, Legacy-Typ', { skip }, async () => {
  const b = await boot();
  try {
    await post(b, sipBody('live_unk', '+4930999999')); await post(b, sipBody('live_pause', DID_P));
    await post(b, JSON.stringify({ type: 'live.transport.incoming', data: { type: 'sip', session_id: 'live_noto', sip_headers: [{ name: 'From', value: 'sip:x@y' }] } }));
    const other = await post(b, JSON.stringify({ type: 'live.transport.connected', data: { session_id: 'live_other' } }));
    assert.deepEqual(await other.json(), { ignored: true });
    await b.voice.idle();
    const rej = (s) => fake.rest.find((r) => r.action === 'reject' && r.session === s)?.body.status_code;
    assert.equal(rej('live_unk'), 404); assert.equal(rej('live_pause'), 603); assert.equal(rej('live_noto'), 404);
    assert.equal(fake.rest.filter((r) => r.action === 'accept').length, 0);
    assert.equal(fake.attaches, 0);
    // veraltete Bezeichnung wird wie live.transport.incoming behandelt
    const legacy = JSON.stringify({ type: 'live.call.incoming', data: { session_id: 'live_legacy', sip_headers: [{ name: 'To', value: `sip:${DID_B}@x` }, { name: 'From', value: 'sip:a@b' }] } });
    await post(b, legacy); await b.voice.idle();
    assert.equal(actions('live_legacy')[0], 'accept');
    fake.emit('live_legacy', { type: 'session.closed', event_id: 'z', reason: 'remote_hangup', usage: { seconds: 0 } }); await until(() => b.voice.activeCount() === 0); await b.voice.idle();
  } finally { b.app.close(); await fake.close(); }
});

test('Parallelitätsgrenze je Mandant und Rate-Limit je Nummer → reject 486, kein accept', { skip }, async () => {
  const b = await boot({ tenantConcurrent: 1, perDidPerMinute: 3 });
  try {
    await post(b, sipBody('live_c1', DID_B)); await b.voice.idle();
    assert.ok(await until(() => fake.connections('live_c1') === 1));
    await post(b, sipBody('live_c2', DID_B)); await b.voice.idle();
    assert.equal(actions('live_c2')[0], 'reject'); assert.equal(fake.rest.find((r) => r.session === 'live_c2').body.status_code, 486);
    await post(b, sipBody('live_c3', DID_B)); await b.voice.idle();                       // 3. Treffer innerhalb der Minute
    await post(b, sipBody('live_c4', DID_B)); await b.voice.idle();                       // 4.: Rate-Limit
    assert.equal(fake.rest.find((r) => r.session === 'live_c4').body.status_code, 486);
    fake.emit('live_c1', { type: 'session.closed', event_id: 'q', reason: 'remote_hangup', usage: { seconds: 2 } });
    await until(() => b.voice.activeCount() === 0); await b.voice.idle();
  } finally { b.app.close(); await fake.close(); }
});

test('Tagesbudget des Mandanten ausgeschöpft → reject 603', { skip }, async () => {
  const b = await boot({ tenantDailySeconds: 100 });
  try {
    await tenantRepo(T.db4, ctx.P).usage.add(null, 'live_seconds', 0);       // Mandant P hat pausierte Route; Budget wird für B geprüft
    await tenantRepo(T.db4, ctx.B).usage.add(null, 'live_seconds', 500);
    await post(b, sipBody('live_bud', DID_B)); await b.voice.idle();
    assert.equal(fake.rest.find((r) => r.session === 'live_bud').body.status_code, 603);
    await T.db4.withTenant(ctx.B, (c) => c.query("DELETE FROM usage_events WHERE kind = 'live_seconds' AND call_id IS NULL"));
  } finally { b.app.close(); await fake.close(); }
});

test('accept scheitert (decision_already_made): Anruf als fehlgeschlagen, kein Sideband', { skip }, async () => {
  fake = await startFakeLive({ acceptStatus: 409 });
  const b = await bootWith(fake);
  try {
    await post(b, sipBody('live_acc409', DID_A)); await b.voice.idle();
    const row = await T.db4.withTenant(ctx.A, async (c) => (await c.query("SELECT status, close_reason FROM calls WHERE openai_session_id = 'live_acc409'")).rows[0]);
    assert.deepEqual(row, { status: 'fehlgeschlagen', close_reason: 'accept_409' });
    assert.equal(fake.attaches, 0);
  } finally { b.app.close(); await fake.close(); }
});
async function bootWith(f) {
  const lines = [];
  const config = loadConfig({ TELVO_ALLOWED_ORIGINS: 'https://x.test', OPENAI_API_KEY: f.apiKey, OPENAI_WEBHOOK_SECRET: SECRET, TELVO_DATABASE_URL: 'postgres://x', OPENAI_BASE_URL: f.baseUrl });
  const logger = createLogger({ write: (l) => lines.push(l) });
  const client = createLiveClient({ apiKey: f.apiKey, baseUrl: f.baseUrl }); const platform = platformRepo(T.db4);
  const voice = createVoiceService({ config, db: T.db4, platform, client, logger });
  const app = createApp({ config, provider: createMockProvider(), logger, voice });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  return { config, lines, voice, app, base: `http://127.0.0.1:${app.server.address().port}` };
}

test('Ohne Voice-Konfiguration: Dienst startet, /healthz nennt fehlende Variablen, Webhook-Route antwortet 503', async () => {
  const config = loadConfig({ TELVO_ALLOWED_ORIGINS: 'https://x.test' });
  assert.equal(config.voice.configured, false); assert.deepEqual(config.voice.missing, ['OPENAI_API_KEY', 'OPENAI_WEBHOOK_SECRET', 'TELVO_DATABASE_URL']);
  const app = createApp({ config, provider: createMockProvider(), logger: createLogger({ write() {} }) });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${app.server.address().port}`;
  try {
    const h = await (await fetch(base + '/healthz')).json();
    assert.equal(h.voice, 'nicht konfiguriert'); assert.deepEqual(h.voiceMissing, config.voice.missing);
    assert.equal(JSON.stringify(h).includes('sk-'), false);
    assert.equal((await fetch(base + '/api/v1/voice/webhooks/openai', { method: 'POST', body: '{}' })).status, 503);
  } finally { app.close(); }
});
