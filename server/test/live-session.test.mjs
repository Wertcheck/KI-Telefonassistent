import test from 'node:test';
import assert from 'node:assert/strict';
import { startFakeLive } from './helpers/fake-live.mjs';
import { createLiveClient, LiveApiError } from '../voice/openai-live.mjs';
import { createLiveSession } from '../voice/live-session.mjs';
import { signWebhook, verifyWebhook } from '../voice/signature.mjs';

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 3000) { const t = Date.now(); while (Date.now() - t < ms) { if (await fn()) return true; await wait(15); } return false; }
const mkClient = (fake) => createLiveClient({ apiKey: fake.apiKey, baseUrl: fake.baseUrl });

test('Sicherheitssperre: echter OpenAI-Host ohne Freigabe wird nie angesprochen', () => {
  let called = 0;
  const f = async () => { called++; return new Response('{}'); };
  for (const base of ['https://api.openai.com', 'https://eu.api.openai.com', 'https://sip-eu.api.openai.com']) {
    assert.throws(() => createLiveClient({ apiKey: 'k', baseUrl: base, fetchImpl: f }), /ohne Freigabe/);
  }
  assert.equal(called, 0);
  assert.equal(createLiveClient({ apiKey: 'k', baseUrl: 'https://eu.api.openai.com', allowReal: true, fetchImpl: f }).real, true);
  assert.throws(() => createLiveClient({ baseUrl: 'http://127.0.0.1:1' }), /OPENAI_API_KEY/);
});

test('REST: accept/reject/hangup/refer/create gegen Fake, Bearer-Schlüssel, Fehlercodes', async () => {
  const fake = await startFakeLive(); const c = mkClient(fake);
  try {
    await c.accept('live_1', { instructions: 'Hallo', audio: { output: { voice: 'marin' } } });
    await c.reject('live_2', 486); await c.hangup('live_1'); await c.refer('live_1', 'tel:+4930123');
    const out = await c.createOutbound({ session: {}, transport: { type: 'sip' } });
    assert.equal(out.session.id, 'live_out_1');
    const acc = fake.rest[0];
    assert.equal(acc.auth, 'Bearer test-key'); assert.equal(acc.url, '/v1/live/sessions/live_1/accept');
    assert.deepEqual(acc.body.session, { type: 'live', model: 'gpt-live-1.1', delegation: { type: 'client' }, instructions: 'Hallo', audio: { output: { voice: 'marin' } } });
    assert.deepEqual(fake.rest[1].body, { status_code: 486 }); assert.equal(fake.rest[2].body, null);
    assert.deepEqual(fake.rest[3].body, { target_uri: 'tel:+4930123' });
    const bad = createLiveClient({ apiKey: 'falsch', baseUrl: fake.baseUrl });
    await assert.rejects(bad.hangup('x'), (e) => e instanceof LiveApiError && e.status === 401);
  } finally { await fake.close(); }
});

test('Sideband: Header wird gesendet, Ereignisse, Nutzung kumulativ, session.closed bestätigt', async () => {
  const fake = await startFakeLive(); const events = []; let closed;
  const s = createLiveSession({ client: mkClient(fake), sessionId: 'live_a', onEvent: (e) => events.push(e.type), onClosed: (c) => { closed = c; } });
  try {
    await s.start();
    assert.equal(fake.attachAuth[0], 'Bearer test-key');
    fake.emit('live_a', { type: 'transport.answered', event_id: 'e1' });
    fake.emit('live_a', { type: 'session.usage.updated', event_id: 'e2', usage: { seconds: 12 } });
    fake.emit('live_a', { type: 'session.usage.updated', event_id: 'e3', usage: { seconds: 15 } });
    await until(() => s.seconds === 15);
    fake.emit('live_a', { type: 'session.closed', event_id: 'e4', reason: 'remote_hangup', usage: { seconds: 21 } });
    assert.ok(await until(() => closed));
    assert.deepEqual(closed, { reason: 'remote_hangup', seconds: 21, confirmed: true });
    assert.deepEqual(events.slice(0, 2), ['transport.answered', 'session.usage.updated']);
  } finally { s.abort(); await fake.close(); }
});

test('Reconnect: Verbindungsabbruch, Replay wird per event_id dedupliziert', async () => {
  const fake = await startFakeLive(); const seen = []; let closed;
  const s = createLiveSession({ client: mkClient(fake), sessionId: 'live_b', reconnect: { baseMs: 20, maxMs: 80, attempts: 5 },
    onEvent: (e) => seen.push(e.event_id), onClosed: (c) => { closed = c; } });
  try {
    await s.start();
    fake.emit('live_b', { type: 'transport.answered', event_id: 'x1' }, { keep: true });       // wird beim erneuten Anhängen wiederholt
    await until(() => seen.includes('x1'));
    fake.dropConnections('live_b');
    assert.ok(await until(() => fake.attaches >= 2 && fake.connections('live_b') === 1), 'kein Reconnect');
    await wait(100);
    assert.equal(seen.filter((x) => x === 'x1').length, 1, 'Replay doppelt verarbeitet');
    fake.emit('live_b', { type: 'session.closed', event_id: 'x2', reason: 'close_requested', usage: { seconds: 3 } });
    assert.ok(await until(() => closed)); assert.equal(closed.confirmed, true);
  } finally { s.abort(); await fake.close(); }
});

test('Reconnect nach 503 beim Anhängen (Backoff), dann Erfolg', async () => {
  const fake = await startFakeLive({ failAttach: 2 });
  const s = createLiveSession({ client: mkClient(fake), sessionId: 'live_c', reconnect: { baseMs: 10, maxMs: 40, attempts: 5 } });
  try { await s.start(); assert.ok(fake.attaches >= 3); } finally { s.abort(); await fake.close(); }
});

test('Aufgeben nach Obergrenze: Nutzung unbestätigt, onGiveUp wird gerufen', async () => {
  const fake = await startFakeLive(); let gaveUp = 0, closed;
  const s = createLiveSession({ client: mkClient(fake), sessionId: 'live_d', reconnect: { baseMs: 5, maxMs: 10, attempts: 2 }, onGiveUp: () => gaveUp++, onClosed: (c) => { closed = c; } });
  await s.start(); fake.emit('live_d', { type: 'session.usage.updated', event_id: 'u1', usage: { seconds: 9 } }); await until(() => s.seconds === 9);
  fake.failNextAttaches(99); fake.dropConnections('live_d');
  try { assert.ok(await until(() => closed, 4000)); assert.deepEqual(closed, { reason: 'connection_lost', seconds: 9, confirmed: false }); assert.equal(gaveUp, 1); }
  finally { await fake.close(); }
});

test('Erstverbindung scheitert endgültig: start() wirft', async () => {
  const fake = await startFakeLive({ failAttach: 99 });
  const s = createLiveSession({ client: mkClient(fake), sessionId: 'live_e', reconnect: { baseMs: 5, maxMs: 10, attempts: 2 } });
  try { await assert.rejects(s.start(), /nie verbunden/); } finally { await fake.close(); }
});

test('Delegation: Antwort nur für die aktuelle Anfrage, Fehler → neutrale Rückmeldung, nichts erfunden', async () => {
  const fake = await startFakeLive(); const calls = [];
  const s = createLiveSession({ client: mkClient(fake), sessionId: 'live_f', onDelegation: async ({ id, target }) => {
    calls.push(id); if (id === 'd1') { await wait(120); return 'alt'; } if (id === 'd2') return 'neu'; throw new Error('boom'); } });
  try {
    await s.start();
    fake.emit('live_f', { type: 'session.delegation.created', event_id: 'g1', delegation: { id: 'd1', target: 'wissen_suchen' } });
    fake.emit('live_f', { type: 'session.delegation.created', event_id: 'g2', delegation: { id: 'd2', target: 'wissen_suchen' } });
    assert.ok(await until(() => fake.received.some((r) => r.delegation_id === 'd2')));
    await wait(200);
    assert.equal(fake.received.filter((r) => r.delegation_id === 'd1').length, 0, 'veraltete Antwort gesendet');
    fake.emit('live_f', { type: 'session.delegation.created', event_id: 'g3', delegation: { id: 'd3', target: 'x' } });
    assert.ok(await until(() => fake.received.some((r) => r.delegation_id === 'd3')));
    const r3 = fake.received.find((r) => r.delegation_id === 'd3');
    assert.equal(r3.type, 'session.commentary.append'); assert.match(r3.content, /keine Auskunft/);
  } finally { s.abort(); await fake.close(); }
});

test('Dauergrenze: hangup per REST, session.close gesendet, ohne session.closed → unbestätigt', async () => {
  const fake = await startFakeLive(); let closed;
  const s = createLiveSession({ client: mkClient(fake), sessionId: 'live_g', maxCallMs: 80, closeTimeoutMs: 150, onClosed: (c) => { closed = c; } });
  try {
    await s.start();
    assert.ok(await until(() => closed, 3000));
    assert.equal(closed.reason, 'zeitgrenze'); assert.equal(closed.confirmed, false);
    assert.ok(fake.rest.some((r) => r.action === 'hangup' && r.session === 'live_g'));
    assert.ok(fake.received.some((r) => r.type === 'session.close'));
  } finally { await fake.close(); }
});

test('Webhook-Signatur: gültig, falsch, Zeitfenster, fehlende Header, mehrere Signaturen', () => {
  const secret = 'whsec_' + Buffer.from('geheimes-test-geheimnis').toString('base64');
  const body = '{"type":"live.transport.incoming"}', id = 'wh_1', ts = String(Math.floor(Date.now() / 1000));
  const good = signWebhook(secret, id, ts, body);
  const h = (over = {}) => ({ 'webhook-id': id, 'webhook-timestamp': ts, 'webhook-signature': good, ...over });
  assert.deepEqual(verifyWebhook({ secret, headers: h(), body }), { ok: true });
  assert.equal(verifyWebhook({ secret, headers: h(), body: body + ' ' }).reason, 'signatur');
  assert.equal(verifyWebhook({ secret: 'anderes', headers: h(), body }).reason, 'signatur');
  assert.equal(verifyWebhook({ secret, headers: h({ 'webhook-timestamp': String(Number(ts) - 600) }), body }).reason, 'zeitfenster');
  assert.equal(verifyWebhook({ secret, headers: h({ 'webhook-id': undefined }), body }).reason, 'header_fehlt');
  assert.equal(verifyWebhook({ secret: '', headers: h(), body }).reason, 'kein_geheimnis');
  assert.deepEqual(verifyWebhook({ secret, headers: h({ 'webhook-signature': 'v1,AAAA ' + good }), body }), { ok: true });
});
