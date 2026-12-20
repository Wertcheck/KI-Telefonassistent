// Reiner Node-Test für den Telvo-Assist-Kern (SSE-Parser, Transport, Zustandsmaschine) – kein DOM, keine Abhängigkeiten: node scripts/test-assist-widget.mjs
import assert from 'node:assert/strict';
import '../src/assist/assist-core.js';
const C = globalThis.TelvoAssist.core;
let n = 0; const t = async (name, fn) => { await fn(); n++; console.log('ok', name); };
const enc = new TextEncoder();
const sse = (ev, d) => `event: ${ev}\ndata: ${JSON.stringify(d)}\n\n`;
const body = (chunks, { failAfter } = {}) => { let i = 0; return { getReader: () => ({ read: async () => { if (failAfter != null && i >= failAfter) throw new TypeError('network'); return i < chunks.length ? { done: false, value: enc.encode(chunks[i++]) } : { done: true }; }, cancel: async () => {} }) }; };
const res = (status, ct, payload, headers = {}) => ({ ok: status < 400, status, headers: { get: (k) => ({ 'content-type': ct, ...headers })[k.toLowerCase()] ?? null }, body: typeof payload === 'object' && payload?.getReader ? payload : null, text: async () => (typeof payload === 'string' ? payload : JSON.stringify(payload)) });
const events = (s) => { const out = []; const p = C.createSseParser((e, d) => out.push([e, d])); p.push(s); p.end(); return out; };

await t('SSE: Grundformat, Kommentare, mehrzeilige data, CRLF', () => {
  assert.deepEqual(events('event: a\ndata: {"x":1}\n\n: kommentar\nevent: b\ndata: l1\ndata: l2\n\n'), [['a', '{"x":1}'], ['b', 'l1\nl2']]);
  assert.deepEqual(events('event: a\r\ndata: 1\r\n\r\nevent: b\r\ndata: 2\r\n\r\n'), [['a', '1'], ['b', '2']]);
  assert.deepEqual(events('data: ohne event\n\n'), [['message', 'ohne event']]);
});
await t('SSE: jede Chunk-Teilung liefert dasselbe Ergebnis (auch Umlaute, \\r\\n an Chunkgrenze)', () => {
  const full = sse('start', { conversationId: 'c1' }) + sse('delta', { text: 'Grüße ä ö ü €' }) + sse('done', { message: { text: 'ok' } });
  const ref = events(full);
  for (let i = 1; i < full.length; i++) { const out = []; const p = C.createSseParser((e, d) => out.push([e, d])); p.push(full.slice(0, i)); p.push(full.slice(i)); p.end(); assert.deepEqual(out, ref, 'Split bei ' + i); }
  const crlf = full.replaceAll('\n', '\r\n'); const ref2 = events(crlf); assert.deepEqual(ref2, ref);
  for (let i = 1; i < crlf.length; i++) { const out = []; const p = C.createSseParser((e, d) => out.push([e, d])); p.push(crlf.slice(0, i)); p.push(crlf.slice(i)); p.end(); assert.deepEqual(out, ref, 'CRLF-Split bei ' + i); }
});
await t('SSE: unvollständiges Schlussereignis wird verworfen', () => { assert.deepEqual(events('event: a\ndata: 1\n\nevent: b\ndata: 2'), [['a', '1']]); });

await t('readStream: Deltas, tool, proposal, done ersetzt Deltatext', async () => {
  const got = { d: '', tool: null, prop: null };
  const r = res(200, 'text/event-stream', body([sse('start', { conversationId: 'c', simulated: true }).slice(0, 20), sse('start', { conversationId: 'c', simulated: true }).slice(20) + sse('delta', { text: 'Hal' }), sse('delta', { text: 'lo' }) + sse('tool', { name: 'knowledge', status: 'ok' }), sse('proposal', { id: 'p1', ops: [] }) + sse('done', { message: { id: 1, text: 'Hallo Welt', sources: [] }, proposals: [], quota: { remainingToday: 3 }, simulated: true })]));
  const out = await C.readStream(r, { delta: (d) => { got.d += d.text; }, tool: (d) => { got.tool = d; }, proposal: (p) => { got.prop = p; } }, null);
  assert.equal(got.d, 'Hallo'); assert.equal(out.message.text, 'Hallo Welt'); assert.equal(got.tool.status, 'ok'); assert.equal(got.prop.id, 'p1'); assert.equal(out.quota.remainingToday, 3);
});
await t('readStream: error-Ereignis → Fehlerinfo mit partial', async () => {
  const r = res(200, 'text/event-stream', body([sse('start', {}), sse('delta', { text: 'Teil' }), sse('error', { error: 'anbieter_ausgelastet', message: 'x', retryAfterSec: 7 })]));
  await assert.rejects(() => C.readStream(r, {}, null), (e) => e.info.kind === 'busy' && e.partial === 'Teil' && e.info.retryAfterSec === 7);
});
await t('readStream: Verbindungsabbruch ohne done → interrupted, Teiltext bleibt', async () => {
  const r = res(200, 'text/event-stream', body([sse('delta', { text: 'A' })]));
  await assert.rejects(() => C.readStream(r, {}, null), (e) => e.interrupted && e.partial === 'A' && e.info.kind === 'offline');
  const r2 = res(200, 'text/event-stream', body([sse('delta', { text: 'B' })], { failAfter: 1 }));
  await assert.rejects(() => C.readStream(r2, {}, null), (e) => e.interrupted && e.partial === 'B');
});
await t('readStream: Abbruch per AbortSignal → aborted', async () => {
  const ac = new AbortController();
  const r = { body: { getReader: () => ({ read: async () => { ac.abort(); const e = new Error('x'); e.name = 'AbortError'; throw e; }, cancel: async () => {} }) } };
  await assert.rejects(() => C.readStream(r, {}, ac.signal), (e) => e.aborted === true);
});
await t('readStream: ungültiges JSON in Ereignissen wird übersprungen', async () => {
  const r = res(200, 'text/event-stream', body(['event: delta\ndata: {kaputt\n\n' + sse('done', { message: { text: 'fertig' } })]));
  assert.equal((await C.readStream(r, {}, null)).message.text, 'fertig');
});

await t('classifyError: Codes → Art, deutsche Texte, keine Rohcodes', () => {
  const k = (s, c, m, d, ra) => C.classifyError(s, c, m, d, ra);
  assert.equal(k(503, 'assist_deaktiviert').kind, 'unavailable'); assert.ok(k(503, 'assist_deaktiviert').blocking);
  assert.equal(k(503, 'assist_nicht_konfiguriert').state, 'nicht_konfiguriert');
  assert.match(k(429, 'kontingent_erschoepft', '', { scope: 'nutzer_tag' }).text, /persönliche/); assert.equal(k(429, 'kontingent_erschoepft').kind, 'quota');
  assert.match(k(429, 'zu_viele_anfragen', '', null, 5).text, /5 Sekunden/);
  assert.equal(k(502, 'anbieter_fehler').retryable, true); assert.equal(k(504, 'anbieter_zeitueberschreitung').kind, 'busy');
  assert.equal(k(409, 'veraltet').kind, 'stale'); assert.match(k(409, 'veraltet').text, /Entwurf wurde zwischenzeitlich geändert/);
  assert.equal(k(410, 'abgelaufen').kind, 'expired'); assert.equal(k(422, 'bestaetigung_kritisch').kind, 'critical');
  assert.equal(k(401, 'nicht_angemeldet').kind, 'auth'); assert.equal(k(0, 'netzwerk').kind, 'offline');
  assert.equal(k(500, 'komisch').kind, 'busy'); assert.doesNotMatch(k(500, 'komisch').text, /500|komisch/);
  assert.equal(k(418, 'x', 'Servertext').text, 'Servertext');
});

/* --- Client / Controller gegen Fake-fetch --- */
const mkFetch = (handler) => { const calls = []; const f = async (url, init) => { calls.push({ url, init, body: init.body ? JSON.parse(init.body) : null }); return handler(url, init, calls); }; f.calls = calls; return f; };
const okStatus = (extra = {}) => ({ available: true, state: 'aktiv', simulated: false, limits: { maxInputChars: 50 }, voice: { available: false }, ...extra });
const doneRes = (text = 'Antwort', extra = {}) => res(200, 'text/event-stream', body([sse('start', { conversationId: 'c1', sessionToken: 'tok', simulated: false }) + sse('delta', { text }) + sse('done', { message: { id: 1, text, sources: [{ id: 'a', title: 'Tarife', status: 'vorläufig' }], followUps: ['Mehr?'], unknown: false }, proposals: extra.proposals || [], quota: { remainingToday: 29, limitToday: 30 }, simulated: false })]));
const mkCtl = (mode, handler, extra = {}) => { const f = mkFetch(handler); const c = C.createController({ mode, apiBase: 'http://x/api/v1/', fetch: f, getContext: () => ({ area: 'konfliktregeln', tenantId: 'T1' }), botFields: async () => ({ bt: 'BT', website: '' }), ...extra }); return { c, f }; };

await t('Controller: Zustände init → ready; nicht verfügbar; offline; Kill-Switch', async () => {
  let { c } = mkCtl('public', () => res(200, 'application/json', okStatus())); assert.equal(c.state.phase, 'init'); await c.refreshStatus(); assert.equal(c.state.phase, 'ready');
  ({ c } = mkCtl('public', () => res(200, 'application/json', okStatus({ available: false, state: 'deaktiviert', message: 'Aus.' })))); await c.refreshStatus(); assert.equal(c.state.phase, 'unavailable'); assert.equal(c.state.unavailable.text, 'Aus.'); assert.equal(await c.send('Hallo'), false);
  ({ c } = mkCtl('public', () => res(200, 'application/json', okStatus({ available: false, state: 'nicht_konfiguriert', message: null })))); await c.refreshStatus(); assert.match(c.state.unavailable.text, /noch nicht eingerichtet/);
  ({ c } = mkCtl('public', () => { throw new TypeError('offline'); })); await c.refreshStatus(); assert.equal(c.state.phase, 'offline');
  ({ c } = mkCtl('public', () => res(200, 'application/json', okStatus({ voice: { available: true } })))); await c.refreshStatus(); assert.equal(c.state.voice.available, true);
  ({ c } = mkCtl('public', () => res(200, 'application/json', okStatus({ simulated: true, state: 'simuliert' })))); await c.refreshStatus(); assert.equal(c.state.simulated, true);
});
await t('Controller öffentlich: Request-Form (credentials omit, bt, area allgemein, kein X-Tenant-Id), Session-Token für Folgenachricht', async () => {
  const { c, f } = mkCtl('public', (u) => (u.endsWith('/assist/status') ? res(200, 'application/json', okStatus()) : doneRes('Hallo')));
  await c.refreshStatus(); await c.send('Was kostet Telvo?');
  const r = f.calls.at(-1); assert.equal(r.url, 'http://x/api/v1/assist/public/messages'); assert.equal(r.init.credentials, 'omit'); assert.equal(r.body.bt, 'BT'); assert.equal(r.body.website, ''); assert.equal(r.body.area, 'allgemein'); assert.equal(r.body.stream, true); assert.equal(r.init.headers['x-tenant-id'], undefined); assert.equal(r.body.assistantId, undefined);
  assert.equal(c.state.conversationId, 'c1'); assert.equal(c.state.sessionToken, 'tok'); assert.equal(c.state.phase, 'ready'); assert.equal(c.state.messages.at(-1).text, 'Hallo'); assert.equal(c.state.messages.at(-1).followUps[0], 'Mehr?'); assert.equal(c.state.quota.remainingToday, 29);
  await c.send('Und weiter?'); const r2 = f.calls.at(-1); assert.equal(r2.body.conversationId, 'c1'); assert.equal(r2.body.sessionToken, 'tok'); assert.equal(r2.body.bt, undefined);
});
await t('Controller Portal: Cookie (include), X-Tenant-Id, Bereich aus Kontext, kein sessionToken', async () => {
  const { c, f } = mkCtl('portal', (u) => (u.endsWith('/assist/status') ? res(200, 'application/json', okStatus({ portal: { canPropose: true } })) : doneRes('Hi')));
  await c.refreshStatus(); await c.send('Welche Konfliktregeln?');
  const r = f.calls.at(-1); assert.equal(r.url, 'http://x/api/v1/assist/messages'); assert.equal(r.init.credentials, 'include'); assert.equal(r.init.headers['x-tenant-id'], 'T1'); assert.equal(r.body.area, 'konfliktregeln'); assert.equal(r.body.sessionToken, undefined); assert.equal(r.body.bt, undefined);
});
await t('Controller: Eingabelänge, Doppelsenden gesperrt, Abbruch behält Teiltext', async () => {
  const { c } = mkCtl('public', (u) => (u.endsWith('/assist/status') ? res(200, 'application/json', okStatus()) : doneRes()));
  await c.refreshStatus(); assert.equal(await c.send('x'.repeat(51)), false); assert.equal(c.state.lastError.kind, 'input');
  const hang = mkCtl('public', (u, init) => (u.endsWith('/assist/status') ? res(200, 'application/json', okStatus()) : res(200, 'text/event-stream', { getReader: () => { let k = 0; return { read: () => new Promise((resolve, reject) => { if (k++ === 0) resolve({ done: false, value: enc.encode(sse('delta', { text: 'Teil' })) }); else init.signal.addEventListener('abort', () => reject(Object.assign(new Error('a'), { name: 'AbortError' }))); }), cancel: async () => {} }; } })));
  await hang.c.refreshStatus(); const p = hang.c.send('Frage'); await new Promise((r) => setTimeout(r, 20)); assert.equal(hang.c.state.phase, 'streaming'); assert.equal(await hang.c.send('zweite'), false);
  hang.c.abort(); await p; assert.equal(hang.c.state.phase, 'ready'); const m = hang.c.state.messages.at(-1); assert.equal(m.state, 'aborted'); assert.equal(m.text, 'Teil');
});
await t('Controller: Fehler vor Stream (Kontingent, Provider, Kill-Switch) und Fehler im Stream', async () => {
  const mk = (r) => mkCtl('public', (u) => (u.endsWith('/assist/status') ? res(200, 'application/json', okStatus()) : r()));
  let { c } = mk(() => res(429, 'application/json', { error: 'kontingent_erschoepft', message: 'x', details: { scope: 'netz_tag' } })); await c.refreshStatus(); await c.send('Hi'); assert.equal(c.state.lastError.kind, 'quota'); assert.equal(c.state.messages.length, 1);
  ({ c } = mk(() => res(502, 'application/json', { error: 'anbieter_fehler', message: 'x' }))); await c.refreshStatus(); await c.send('Hi'); assert.equal(c.state.phase, 'ready'); assert.ok(c.state.lastError.retryable);
  ({ c } = mk(() => res(503, 'application/json', { error: 'assist_deaktiviert', message: 'Aus.' }))); await c.refreshStatus(); await c.send('Hi'); assert.equal(c.state.phase, 'unavailable');
  ({ c } = mk(() => res(200, 'text/event-stream', body([sse('start', {}) + sse('delta', { text: 'Anf' }) + sse('error', { error: 'anbieter_fehler', message: 'x' })])))); await c.refreshStatus(); await c.send('Hi'); assert.equal(c.state.lastError.kind, 'busy'); assert.equal(c.state.messages.at(-1).text, 'Anf'); assert.equal(c.state.messages.at(-1).state, 'error');
  ({ c } = mkCtl('public', (u) => { if (u.endsWith('/assist/status')) return res(200, 'application/json', okStatus()); throw new TypeError('x'); })); await c.refreshStatus(); await c.send('Hi'); assert.equal(c.state.lastError.kind, 'offline'); assert.equal(c.state.phase, 'ready');
});
await t('Controller: JSON-Fallback ohne Streaming', async () => {
  const { c } = mkCtl('public', (u) => (u.endsWith('/assist/status') ? res(200, 'application/json', okStatus()) : res(200, 'application/json', { conversationId: 'c9', sessionToken: 's', message: { id: 2, text: 'JSON-Antwort', sources: [], followUps: [] }, proposals: [], simulated: false, quota: { remainingToday: 1, limitToday: 30 } })));
  await c.refreshStatus(); await c.send('Hi'); assert.equal(c.state.messages.at(-1).text, 'JSON-Antwort'); assert.equal(c.state.conversationId, 'c9');
});
await t('Controller: XSS-Payloads bleiben reiner Text (blocks/valueLines liefern nur Strings)', () => {
  const x = '<img src=x onerror=alert(1)>\n- <script>alert(1)</script>\n1. javascript:alert(1)';
  const b = C.blocks(x); assert.equal(b[0].type, 'p'); assert.equal(b[0].items[0], '<img src=x onerror=alert(1)>'); assert.equal(b[1].items[0], '<script>alert(1)</script>'); assert.equal(b[2].type, 'ol');
  assert.ok(C.valueLines({ a: '<b>x</b>', l: [{ frage: '<i>', antwort: 'a' }] }).every((l) => typeof l === 'string'));
  assert.deepEqual(C.valueLines(''), ['(leer)']);
});

const prop = (o = {}) => ({ id: 'p1', status: 'vorgeschlagen', area: 'konfliktregeln', assistantId: 'A1', reason: 'Weil', ops: [{ path: 'faqs', label: 'FAQs', alt: [], wert: [{ frage: 'F', antwort: 'A' }], critical: false }], requiresCriticalConfirm: false, baseRev: 1, ...o });
await t('Vorschläge: Vorschau → Bestätigung nötig → apply-Body → onApplied-Ereignis', async () => {
  const applied = [];
  const { c, f } = mkCtl('portal', (u) => { if (u.endsWith('/assist/status')) return res(200, 'application/json', okStatus()); if (u.endsWith('/apply')) return res(200, 'application/json', { proposal: { id: 'p1', status: 'bestaetigt_uebernommen' }, draft: { rev: 5, version: 2 } }); return doneRes('Vorschlag', { proposals: [prop()] }); }, { onApplied: (d) => applied.push(d) });
  await c.refreshStatus(); await c.send('Welche Konfliktregeln?');
  assert.equal(c.state.proposals.length, 1); assert.equal(c.state.proposals[0].ui, 'offen'); assert.equal(f.calls.filter((x) => x.url.endsWith('/apply')).length, 0, 'ohne Klick keine Übernahme');
  assert.equal(await c.applyProposal('p1', {}), true);
  const a = f.calls.find((x) => x.url.endsWith('/apply')); assert.deepEqual(a.body, { confirm: true, proposalId: 'p1', confirmCritical: false }); assert.equal(a.init.credentials, 'include');
  assert.deepEqual(applied, [{ proposalId: 'p1', assistantId: 'A1', area: 'konfliktregeln', rev: 5, version: 2 }]); assert.equal(c.state.proposals[0].ui, 'uebernommen');
  assert.equal(await c.applyProposal('p1', {}), false);   // kein zweites Mal
});
await t('Vorschläge: kritische Bestätigung wird nur mit ausdrücklichem Flag gesendet', async () => {
  const { c, f } = mkCtl('portal', (u) => (u.endsWith('/apply') ? res(200, 'application/json', { draft: { rev: 2 } }) : u.endsWith('/status') ? res(200, 'application/json', okStatus()) : doneRes('x', { proposals: [prop({ requiresCriticalConfirm: true })] })));
  await c.refreshStatus(); await c.send('Eskalation'); await c.applyProposal('p1', {}); assert.equal(f.calls.find((x) => x.url.endsWith('/apply')).body.confirmCritical, false);
  const { c: c2, f: f2 } = mkCtl('portal', (u) => (u.endsWith('/apply') ? res(200, 'application/json', { draft: { rev: 2 } }) : u.endsWith('/status') ? res(200, 'application/json', okStatus()) : doneRes('x', { proposals: [prop({ requiresCriticalConfirm: true })] })));
  await c2.refreshStatus(); await c2.send('Eskalation'); await c2.applyProposal('p1', { confirmCritical: true }); assert.equal(f2.calls.find((x) => x.url.endsWith('/apply')).body.confirmCritical, true);
});
await t('Vorschläge: 409 veraltet / 410 / 409 entschieden / 403 / Verwerfen / Neu anfordern', async () => {
  const mk = (applyRes) => mkCtl('portal', (u) => (u.endsWith('/apply') ? applyRes() : u.endsWith('/dismiss') ? res(200, 'application/json', { proposal: { id: 'p1', status: 'verworfen' } }) : u.endsWith('/status') ? res(200, 'application/json', okStatus()) : doneRes('x', { proposals: [prop()] })));
  let { c } = mk(() => res(409, 'application/json', { error: 'veraltet', message: 'x', details: { currentRev: 9 } })); await c.refreshStatus(); await c.send('Q'); assert.equal(await c.applyProposal('p1'), false);
  assert.equal(c.state.proposals[0].ui, 'veraltet'); assert.match(c.state.proposals[0].error, /Entwurf wurde zwischenzeitlich geändert/);
  const before = c.state.messages.length; await c.reRequest('p1'); assert.ok(c.state.messages.length > before); assert.equal(c.state.proposals[0].ui, 'ersetzt');
  ({ c } = mk(() => res(410, 'application/json', { error: 'abgelaufen', message: 'x' }))); await c.refreshStatus(); await c.send('Q'); await c.applyProposal('p1'); assert.equal(c.state.proposals[0].ui, 'abgelaufen');
  ({ c } = mk(() => res(409, 'application/json', { error: 'bereits_entschieden', message: 'x' }))); await c.refreshStatus(); await c.send('Q'); await c.applyProposal('p1'); assert.equal(c.state.proposals[0].ui, 'entschieden');
  ({ c } = mk(() => res(403, 'application/json', { error: 'rolle', message: 'x' }))); await c.refreshStatus(); await c.send('Q'); await c.applyProposal('p1'); assert.equal(c.state.proposals[0].ui, 'fehler'); assert.match(c.state.proposals[0].error, /Berechtigung/);
  ({ c } = mk(() => res(200, 'application/json', {}))); await c.refreshStatus(); await c.send('Q'); assert.equal(await c.dismissProposal('p1'), true); assert.equal(c.state.proposals[0].ui, 'verworfen');
});
await t('Neues Gespräch: lokaler Zustand weg, DELETE mit Session-Header (öffentlich)', async () => {
  const { c, f } = mkCtl('public', (u, init) => (u.endsWith('/assist/status') ? res(200, 'application/json', okStatus()) : init.method === 'DELETE' ? res(200, 'application/json', { ok: true }) : doneRes()));
  await c.refreshStatus(); await c.send('Hi'); await c.newConversation();
  assert.equal(c.state.messages.length, 0); assert.equal(c.state.conversationId, null); const d = f.calls.find((x) => x.init.method === 'DELETE'); assert.ok(d.url.endsWith('/assist/conversations/c1')); assert.equal(d.init.headers['x-assist-session'], 'tok');
});
await t('Bereiche und Schnellfragen', () => {
  assert.equal(C.areaFor('assistant', 'konflikt'), 'konfliktregeln'); assert.equal(C.areaFor('assistant', 'rufnummer'), 'weiterleitung'); assert.equal(C.areaFor('calls', ''), 'anrufe'); assert.equal(C.areaFor('unbekannt', ''), 'allgemein'); assert.equal(C.areaFor('assistant', 'evil'), 'allgemein');
  for (const a of [...Object.values(C.SECTION_AREA), ...Object.values(C.ROUTE_AREA)]) assert.ok(C.AREAS.includes(a), a);
  assert.ok(C.quickQuestions('portal', 'konfliktregeln').includes('Welche Konfliktregeln sollte ich hinterlegen?')); assert.ok(C.quickQuestions('public', 'x').length >= 3);
});
await t('Build: Website- und Portal-Kopie sind byteidentisch zum Quelltext (nur wenn dist/ gebaut ist)', async () => {
  const { readFile } = await import('node:fs/promises'); const { existsSync } = await import('node:fs');
  for (const f of ['assist-core.js', 'assist-widget.js', 'assist-widget.css']) {
    const src = await readFile(new URL(`../src/assist/${f}`, import.meta.url));
    for (const d of ['dist', 'dist/portal']) { const u = new URL(`../${d}/${f}`, import.meta.url); if (existsSync(u)) assert.ok(src.equals(await readFile(u)), `${d}/${f} weicht ab`); }
  }
});
await t('Runde 3: kritische Felder im Klartext + „von der KI vorgeschlagen“, Voice-Start mit tenantId, Fehlerabbildung rolle_kritisch, Portal setzt dirty nie zurück', async () => {
  const { readFile } = await import('node:fs/promises');
  const w = await readFile(new URL('../src/assist/assist-widget.js', import.meta.url), 'utf8'); const m = await readFile(new URL('../portal/js/main.js', import.meta.url), 'utf8');
  assert.match(w, /Neuer Zielwert, von der KI vorgeschlagen/); assert.match(w, /\(von der KI vorgeschlagen\)/); assert.match(w, /tenantId: portal \? c\.tenantId : undefined/, 'Voice-Start trägt den Mandanten');
  const handler = /addEventListener\('telvo:assist-applied'[\s\S]*?\n\}\);/.exec(m)[0]; assert.ok(!/state\.dirty\s*=\s*false/.test(handler), 'dirty bleibt erhalten'); assert.match(handler, /if \(state\.dirty\)/);
  const e = C.classifyError(403, 'rolle_kritisch'); assert.equal(e.kind, 'forbidden'); assert.match(e.text, /Inhaber oder Administratoren/);
});
console.log(`\n${n} Tests bestanden`);
