// Reiner Node-Test für den Sprach-Client von Telvo Assist (Mock-Adapter für Mikrofon, WebRTC, fetch; kein Browser, kein Netz): node scripts/test-assist-voice.mjs
import assert from 'node:assert/strict';
import '../src/assist/assist-voice.js';
const V = globalThis.TelvoAssistVoice;
let n = 0; const t = async (name, fn) => { await fn(); n++; console.log('ok', name); };
const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));

const jres = (status, body, headers = {}) => ({ ok: status < 400, status, headers: { get: (k) => headers[k.toLowerCase()] ?? null }, text: async () => (typeof body === 'string' ? body : JSON.stringify(body)) });
/** Gemeinsame Test-Umgebung: zeichnet Aufrufe auf; Antworten per routes-Funktion. */
function env({ session = null, mic = 'ok', routes = {}, peerFail = false } = {}) {
  const calls = [], trackStops = [], peers = [];
  const S = session || { sessionId: 's-1', simulated: false, maxSeconds: 300, clientSecret: { value: 'ek_geheim_123456', expiresAt: 'x' }, connect: { url: 'https://rt.test/v1/realtime/calls', dataChannel: 'oai-events' }, controlToken: 'ctok' };
  const fetch = async (url, init = {}) => {
    calls.push({ url, method: init.method, headers: init.headers || {}, body: init.body, credentials: init.credentials });
    for (const k of Object.keys(routes)) if (url.endsWith(k)) return routes[k](init, calls);
    if (url.endsWith('/botcheck')) return jres(200, { mode: '' });
    if (url.endsWith('/session') || url.endsWith('/public/session')) return jres(200, S);
    if (url === S.connect?.url) return jres(200, 'v=0 answer');
    if (url.endsWith('/end')) return jres(200, { ended: true });
    if (url.endsWith('/tools')) return jres(200, { ok: true, output: '{"ok":true}', untrusted: true });
    return jres(404, {});
  };
  const track = { stop: () => trackStops.push(1) };
  const getUserMedia = async () => { if (mic === 'ok') return { getTracks: () => [track] }; const e = new Error('x'); e.name = mic; throw e; };
  const createPeer = () => {
    const sent = []; const dc = { readyState: 'open', send: (m) => sent.push(JSON.parse(m)), close() { this.closed = true; }, sent };
    const pc = { connectionState: 'new', addTrack() {}, createDataChannel: () => dc, createOffer: async () => ({ type: 'offer', sdp: 'v=0 offer' }), setLocalDescription: async () => { if (peerFail) throw new Error('x'); }, setRemoteDescription: async function (d) { this.remote = d; }, close() { this.closed = true; }, dc };
    peers.push(pc); return pc;
  };
  const audio = { srcObject: null, play: async () => {}, remove() {} };
  const mk = () => V.createVoiceClient({ fetch, getUserMedia, createPeer, createAudio: () => audio, secure: true, maxReconnects: 2, setTimeout: (f, ms) => (ms >= 100000 ? 0 : setTimeout(f, Math.min(ms, 5))), clearTimeout: (x) => x && clearTimeout(x) });
  return { calls, trackStops, peers, fetch, mk, S };
}
const host = (extra = {}) => { const st = [], tr = [], er = [], pr = []; return { mode: 'public', apiBase: 'https://api.test/api/v1', area: 'allgemein', onStatus: (s, d) => st.push([s, d]), onTranscript: (x) => tr.push(x), onError: (e) => er.push(e), onProposal: (p) => pr.push(p), st, tr, er, pr, ...extra }; };

await t('Öffentlicher Start: Mikrofon → eigener öffentlicher Pfad → SDP mit Client-Secret (nicht der Server-Schlüssel) → listening', async () => {
  const E = env(); const c = E.mk(); const h = host();
  await c.start(h);
  const s = E.calls.find((x) => x.url.endsWith('/assist/voice/public/session')); assert.ok(s); assert.equal(s.credentials, 'omit');
  const sdp = E.calls.find((x) => x.url === E.S.connect.url); assert.equal(sdp.headers.authorization, 'Bearer ek_geheim_123456'); assert.equal(sdp.headers['content-type'], 'application/sdp'); assert.equal(sdp.body, 'v=0 offer'); assert.equal(sdp.credentials, 'omit');
  assert.equal(E.peers[0].remote.sdp, 'v=0 answer');
  assert.deepEqual(h.st.map((x) => x[0]), ['requesting-mic', 'connecting']);
  E.peers[0].dc.onopen(); assert.equal(h.st.at(-1)[0], 'listening');
  await c.stop(); assert.equal(h.st.at(-1)[0], 'ended');
  const end = E.calls.find((x) => x.url.endsWith('/assist/voice/session/s-1/end')); assert.ok(end); assert.equal(end.headers['x-assist-voice-token'], 'ctok');
  assert.ok(E.trackStops.length >= 1); assert.ok(E.peers[0].closed); assert.equal(c.active, false);
  assert.ok(!E.calls.some((x) => /sk-/.test(JSON.stringify(x))));
});

await t('Portal: Cookie-Sitzung (credentials include), eigener Pfad, Bereich/assistantId, kein Mandant im Body', async () => {
  const E = env({ session: { sessionId: 'p-1', simulated: false, maxSeconds: 300, clientSecret: { value: 'ek_portal_123456' }, connect: { url: 'https://rt.test/c', dataChannel: 'oai-events' } } });
  const c = E.mk(); const h = host({ mode: 'portal', area: 'faqs', assistantId: 'a-1' }); await c.start(h);
  const s = E.calls.find((x) => x.url.endsWith('/assist/voice/session')); assert.equal(s.credentials, 'include'); assert.deepEqual(JSON.parse(s.body), { area: 'faqs', assistantId: 'a-1' });
  assert.ok(!E.calls.some((x) => x.url.endsWith('/botcheck')));
  await c.stop(); assert.ok(!E.calls.find((x) => x.url.endsWith('/end')).headers['x-assist-voice-token']);
});

await t('Mikrofonfehler: verweigert, kein Gerät, sonstiger Fehler → verständliche Meldung, kein Serveraufruf, Zustand sauber', async () => {
  for (const [name, code, re] of [['NotAllowedError', 'mikrofon_verweigert', /verweigert/], ['NotFoundError', 'kein_geraet', /kein Mikrofon/], ['AbortError', 'mikrofon_fehler', /nicht gestartet/]]) {
    const E = env({ mic: name }); const c = E.mk(); const h = host(); await c.start(h);
    assert.equal(h.er.length, 1); assert.equal(h.er[0].code, code); assert.match(h.er[0].message, re); assert.equal(h.st.at(-1)[0], 'error'); assert.equal(E.calls.length, 0); assert.equal(c.active, false);
  }
});

await t('Nicht unterstützt / unsicherer Kontext', async () => {
  const c1 = V.createVoiceClient({ fetch: async () => jres(200, {}), getUserMedia: null, createPeer: null, secure: true }); assert.equal(c1.supported(), false);
  await assert.rejects(c1.start(host()), /unterstützt/);
  const c2 = V.createVoiceClient({ getUserMedia: async () => ({}), createPeer: () => ({}), secure: false }); await assert.rejects(c2.start(host()), /HTTPS/);
});

await t('Serverfehler (Kontingent, Kill-Switch, Parallelität, Netz) → Servertext bzw. Netztext, Mikrofon wird freigegeben', async () => {
  const cases = [[429, { error: 'kontingent_erschoepft', message: 'Das Tageskontingent ist erreicht.' }, /Tageskontingent/], [503, { error: 'assist_deaktiviert', message: 'Der Sprachmodus ist derzeit nicht verfügbar.' }, /nicht verfügbar/], [429, { error: 'sprachsitzung_aktiv', message: 'Es läuft bereits eine Sprachsitzung.' }, /bereits/]];
  for (const [status, body, re] of cases) {
    const E = env({ routes: { '/public/session': () => jres(status, body) } }); const c = E.mk(); const h = host(); await c.start(h);
    assert.match(h.er[0].message, re); assert.equal(h.er[0].code, body.error); assert.ok(E.trackStops.length >= 1); assert.equal(c.active, false);
  }
  const E = env({ routes: { '/public/session': () => { throw new TypeError('fetch failed'); } } }); const h = host(); await E.mk().start(h); assert.equal(h.er[0].code, 'netzwerk'); assert.match(h.er[0].message, /Internetverbindung/);
});

await t('SDP-Austausch scheitert → Fehlermeldung, Serversitzung wird beendet (Abrechnung), Ressourcen frei', async () => {
  const E = env(); E.fetch.__x = 1; const E2 = env({ routes: { '/v1/realtime/calls': () => jres(401, {}) } }); const h = host(); const c = E2.mk(); await c.start(h);
  assert.equal(h.er[0].code, 'verbindung'); assert.ok(E2.calls.some((x) => x.url.endsWith('/s-1/end'))); assert.ok(E2.trackStops.length >= 1); assert.equal(c.active, false);
});

await t('Transkript: Nutzer final, Assistent partiell → final, beta- und GA-Ereignisnamen, Status speaking/listening', async () => {
  const E = env(); const c = E.mk(); const h = host(); await c.start(h); const dc = E.peers[0].dc; const ev = (o) => dc.onmessage({ data: JSON.stringify(o) });
  ev({ type: 'input_audio_buffer.speech_started' }); ev({ type: 'conversation.item.input_audio_transcription.completed', item_id: 'i1', transcript: ' Was kostet Telvo? ' });
  ev({ type: 'response.created' }); ev({ type: 'response.output_audio_transcript.delta', item_id: 'i2', delta: 'Die Prei' }); ev({ type: 'response.audio_transcript.delta', item_id: 'i2', delta: 'se …' });
  assert.equal(h.st.at(-1)[0], 'speaking'); ev({ type: 'response.output_audio_transcript.done', item_id: 'i2', transcript: 'Die Preise sind vorläufig.' }); ev({ type: 'response.done' }); ev('kaputt'); dc.onmessage({ data: '{kein json' }); dc.onmessage({ data: 5 });
  assert.deepEqual(h.tr.map((x) => [x.role, x.text, x.final]), [['user', 'Was kostet Telvo?', true], ['assistant', 'Die Prei', false], ['assistant', 'Die Preise …', false], ['assistant', 'Die Preise sind vorläufig.', true]]);
  assert.equal(h.st.at(-1)[0], 'listening'); await c.stop();
});

await t('Tool-Aufruf: nur über die Server-Route (Sitzungs-Token), Ergebnis als function_call_output + response.create, Proposal an Widget; Serverfehler → ok:false', async () => {
  const E = env({ routes: { '/tools': (init) => (JSON.parse(init.body).name === 'propose_config_change' ? jres(200, { ok: true, output: '{"ok":true,"daten":1}', proposal: { id: 'p1' }, untrusted: true }) : jres(403, { error: 'rolle' })) } });
  const c = E.mk(); const h = host(); await c.start(h); const dc = E.peers[0].dc;
  dc.onmessage({ data: JSON.stringify({ type: 'response.function_call_arguments.done', call_id: 'call_1', name: 'propose_config_change', arguments: '{"area":"faqs"}' }) }); await tick(10);
  const tc = E.calls.find((x) => x.url.endsWith('/s-1/tools')); assert.equal(tc.headers['x-assist-voice-token'], 'ctok'); assert.deepEqual(JSON.parse(tc.body), { name: 'propose_config_change', arguments: '{"area":"faqs"}', callId: 'call_1' });
  assert.deepEqual(dc.sent[0], { type: 'conversation.item.create', item: { type: 'function_call_output', call_id: 'call_1', output: '{"ok":true,"daten":1}' } }); assert.deepEqual(dc.sent[1], { type: 'response.create' }); assert.deepEqual(h.pr, [{ id: 'p1' }]);
  dc.onmessage({ data: JSON.stringify({ type: 'response.function_call_arguments.done', call_id: 'call_2', name: 'drop_tables', arguments: '{}' }) }); await tick(10);
  assert.match(dc.sent[2].item.output, /"ok":false/); assert.equal(dc.sent.length, 4); await c.stop();
});

await t('Reconnect: Verbindungsabbruch → alte Sitzung beenden, neue anfordern, begrenzt (2 Versuche), dann Fehler', async () => {
  let k = 0; const E = env({ routes: { '/public/session': () => jres(200, { sessionId: 's-' + (++k), simulated: false, maxSeconds: 300, clientSecret: { value: 'ek_geheim_' + k + '23456' }, connect: { url: 'https://rt.test/v1/realtime/calls', dataChannel: 'oai-events' }, controlToken: 'tk' + k }) } });
  const c = E.mk(); const h = host(); await c.start(h);
  E.peers[0].connectionState = 'disconnected'; E.peers[0].onconnectionstatechange(); await tick(80);
  assert.ok(h.st.some((x) => x[0] === 'reconnecting')); assert.equal(E.peers.length, 2); assert.ok(E.calls.some((x) => x.url.endsWith('/s-1/end')));
  E.peers[1].connectionState = 'failed'; E.peers[1].onconnectionstatechange(); await tick(80); assert.equal(E.peers.length, 3);
  E.peers[2].connectionState = 'failed'; E.peers[2].onconnectionstatechange(); await tick(80);
  assert.equal(h.st.at(-1)[0], 'error'); assert.equal(h.er.at(-1).code, 'verbindung_verloren'); assert.equal(c.active, false); assert.equal(E.peers.length, 3);
  assert.ok(E.calls.some((x) => x.url.endsWith('/s-3/end')));
});

await t('Abbruch per AbortSignal während des Starts und danach; Doppelstart abgelehnt', async () => {
  const ac = new AbortController(); const E = env(); const c = E.mk(); const h = host({ signal: ac.signal }); await c.start(h);
  await assert.rejects(c.start(host()), /bereits/); ac.abort(); await tick(20); assert.equal(c.active, false); assert.equal(h.st.at(-1)[0], 'ended'); assert.ok(E.calls.some((x) => x.url.endsWith('/end')));
  const ac2 = new AbortController(); ac2.abort(); const c2 = env().mk(); await c2.start(host({ signal: ac2.signal })); assert.equal(c2.active, false);
});

await t('Zeitlimit des Servers wird auch clientseitig durchgesetzt (maxSeconds), mit verständlicher Meldung', async () => {
  const E = env({ session: { sessionId: 's-9', simulated: false, maxSeconds: 1, clientSecret: { value: 'ek_geheim_123456' }, connect: { url: 'https://rt.test/c', dataChannel: 'oai-events' } } });
  const c = V.createVoiceClient({ fetch: E.fetch, getUserMedia: async () => ({ getTracks: () => [] }), createPeer: () => { const p = { connectionState: 'new', addTrack() {}, createDataChannel: () => ({ send() {}, close() {} }), createOffer: async () => ({ sdp: 'o' }), setLocalDescription: async () => {}, setRemoteDescription: async () => {}, close() {} }; return p; }, createAudio: () => ({ remove() {} }), secure: true, setTimeout: (f, ms) => setTimeout(f, ms > 500 ? 5 : ms) });
  const h = host(); await c.start(h); await tick(60); assert.equal(c.active, false); assert.equal(h.er.at(-1).code, 'dauer'); assert.match(h.er.at(-1).message, /Gesprächsdauer/);
});

await t('Simulation (Fake-Treiber): ehrlich markiert, Mikrofon sofort freigegeben, keine WebRTC-Verbindung', async () => {
  const E = env({ session: { sessionId: 'f-1', simulated: true, provider: 'fake', maxSeconds: 300, clientSecret: { value: 'fake-abcdef123456' }, connect: null } });
  const c = E.mk(); const h = host(); await c.start(h);
  assert.equal(E.peers.length, 0); assert.ok(E.trackStops.length >= 1); assert.match(h.tr[0].text, /Simulation/); assert.match(h.st.at(-1)[1].label, /Simulation/); await c.stop();
});

await t('Botcheck (öffentlich): Token wird mitgesendet', async () => {
  const E = env({ routes: { '/botcheck': () => jres(200, { mode: 'basic', token: 'BT1', minDelayMs: 1 }) } }); const c = E.mk(); await c.start(host());
  const s = E.calls.find((x) => x.url.endsWith('/public/session')); assert.deepEqual(JSON.parse(s.body), { bt: 'BT1', website: '' }); await c.stop();
});

await t('Registrierung im Widget-Hook (falls vorhanden) und Mikrofonfehler-Abbildung exportiert', () => {
  assert.equal(V.micError({ name: 'NotAllowedError' }).code, 'mikrofon_verweigert'); assert.equal(typeof V.createVoiceClient, 'function');
});
await t('Runde 3: Portal-Start sendet den Mandanten als x-tenant-id-Header (öffentlich nie)', async () => {
  const E = env(); const c = E.mk(); await c.start(host({ mode: 'portal', tenantId: 'mandant-123' }));
  const s = E.calls.find((x) => x.url.endsWith('/assist/voice/session')); assert.ok(s); assert.equal(s.headers['x-tenant-id'], 'mandant-123'); assert.equal(s.credentials, 'include');
  const E2 = env(); await E2.mk().start(host({ tenantId: 'mandant-123' })); assert.equal(E2.calls.find((x) => x.url.endsWith('/assist/voice/public/session')).headers['x-tenant-id'], undefined);
});
console.log(`\n${n} Tests bestanden`);
