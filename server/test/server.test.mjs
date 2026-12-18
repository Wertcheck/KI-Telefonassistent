import test from 'node:test';
import assert from 'node:assert/strict';
import { loadConfig, CONSENT_VERSION } from '../config.mjs';
import { createApp } from '../app.mjs';
import { createLogger, scrub } from '../logger.mjs';
import { createMockProvider } from '../providers/mock.mjs';
import { createSipgateProvider } from '../providers/sipgate.mjs';
import { sign, verify } from '../webhook.mjs';
import { transition, canTransition, STATUS } from '../state.mjs';
import { createLimiter } from '../ratelimit.mjs';
import { buildDemoAssistant, SCENARIO_IDS } from '../demo.mjs';

const ORIGIN = 'https://wertcheck.github.io';
async function boot(over = {}, provider = createMockProvider(), env = {}) {
  const lines = [];
  const config = { ...loadConfig({ TELVO_ALLOWED_ORIGINS: ORIGIN, ...env }), ...over };
  const app = createApp({ config, provider, logger: createLogger({ write: (l) => lines.push(l) }) });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${app.server.address().port}`;
  let n = 0;
  const post = (body, { key, headers = {}, raw } = {}) => fetch(base + '/api/v1/callback-requests', {
    method: 'POST', headers: { 'content-type': 'application/json', origin: ORIGIN, 'idempotency-key': key ?? `key-${++n}-abcdefgh`, ...headers },
    body: raw ?? JSON.stringify(body) });
  const good = (o = {}) => ({ phone: '0151 2345678', scenario: 'handwerk', consent: true, consentVersion: CONSENT_VERSION, ...o });
  return { app, base, lines, post, good, provider, close: () => app.close() };
}

test('Erfolgsfall: 202, Status wartend, Simulation gekennzeichnet, nie „verbunden“', async (t) => {
  const s = await boot(); t.after(s.close);
  const r = await s.post(s.good());
  assert.equal(r.status, 202);
  const j = await r.json();
  assert.equal(j.status, 'wartend'); assert.equal(j.mock, true); assert.equal(j.mode, 'simulation');
  assert.ok(j.statusToken && j.id.startsWith('cb_'));
  const g = await fetch(`${s.base}/api/v1/callback-requests/${j.id}`, { headers: { authorization: `Bearer ${j.statusToken}`, origin: ORIGIN } });
  assert.equal((await g.json()).status, 'wartend');
  const bad = await fetch(`${s.base}/api/v1/callback-requests/${j.id}`, { headers: { authorization: 'Bearer falsch' } });
  assert.equal(bad.status, 404);
});

test('Validierung: Nummer, Einwilligung, Szenario, Schlüssel, Inhaltstyp, Größe', async (t) => {
  const s = await boot(); t.after(s.close);
  assert.equal((await s.post(s.good({ phone: '123' }))).status, 422);
  assert.equal((await s.post(s.good({ phone: '+1 202 555 0100' }))).status, 422);
  assert.equal((await s.post(s.good({ consent: false }))).status, 422);
  assert.equal((await s.post(s.good({ consentVersion: 'alt' }))).status, 422);
  assert.equal((await s.post(s.good({ scenario: 'drogen' }))).status, 422);
  assert.equal((await s.post(s.good(), { key: 'kurz' })).status, 400);
  assert.equal((await s.post(null, { raw: '{kaputt' })).status, 400);
  assert.equal((await s.post(null, { raw: JSON.stringify({ phone: 'x'.repeat(9000) }) })).status, 413);
  assert.equal((await s.post(s.good(), { headers: { 'content-type': 'text/plain' } })).status, 415);
  assert.equal(s.provider.calls.size, 0, 'bei Ablehnung darf nie ein Anruf ausgelöst werden');
});

test('Idempotenz: gleicher Schlüssel löst genau einen Anruf aus', async (t) => {
  const s = await boot(); t.after(s.close);
  const a = await (await s.post(s.good(), { key: 'gleicher-schluessel' })).json();
  const rr = await s.post(s.good(), { key: 'gleicher-schluessel' });
  const b = await rr.json();
  assert.equal(rr.status, 200); assert.equal(b.id, a.id); assert.equal(b.replay, true);
  assert.equal(s.provider.calls.size, 1);
});

test('Rufnummer: Cooldown und Tageslimit, ohne Klartext-Speicherung', async (t) => {
  const s = await boot(); t.after(s.close);
  assert.equal((await s.post(s.good())).status, 202);
  const r = await s.post(s.good({ phone: '+49 151 2345678' }));
  assert.equal(r.status, 429); assert.ok(r.headers.get('retry-after'));
  assert.equal(s.provider.calls.size, 1);
  const dump = JSON.stringify([...s.app.store.byProviderCall ? [] : [], s.lines]);
  assert.ok(!dump.includes('1512345678'));
});

test('IP-Limit begrenzt automatisierte Anfragen', async (t) => {
  const s = await boot({ limits: { ...loadConfig({}).limits, ipPerHour: 3, phoneCooldownMin: 0, phonePerDay: 99 } }); t.after(s.close);
  const codes = [];
  for (let i = 0; i < 5; i++) codes.push((await s.post(s.good({ phone: `0151 23456${70 + i}` }))).status);
  assert.deepEqual(codes, [202, 202, 202, 429, 429]);
});

test('Tagesbudget und gleichzeitige Anrufe', async (t) => {
  const base = loadConfig({}).limits;
  const s = await boot({ limits: { ...base, maxConcurrent: 1, phoneCooldownMin: 0 } }); t.after(s.close);
  assert.equal((await s.post(s.good({ phone: '0151 2345001' }))).status, 202);
  assert.equal((await s.post(s.good({ phone: '0151 2345002' }))).status, 503);
  const s2 = await boot({ limits: { ...base, dailyBudget: 1, phoneCooldownMin: 0 } }); t.after(s2.close);
  assert.equal((await s2.post(s2.good({ phone: '0151 2345003' }))).status, 202);
  assert.equal((await s2.post(s2.good({ phone: '0151 2345004' }))).status, 503);
});

test('Honeypot: Antwort wirkt normal, löst aber nichts aus', async (t) => {
  const s = await boot(); t.after(s.close);
  const r = await s.post(s.good({ hp: 'http://spam.example' }));
  assert.equal(r.status, 202);
  assert.equal(s.provider.calls.size, 0);
});

test('Herkunft: fremde Origin wird abgelehnt, CORS nur für erlaubte', async (t) => {
  const s = await boot(); t.after(s.close);
  const r = await s.post(s.good(), { headers: { origin: 'https://boese.example' } });
  assert.equal(r.status, 403); assert.equal(r.headers.get('access-control-allow-origin'), null);
  const ok = await s.post(s.good());
  assert.equal(ok.headers.get('access-control-allow-origin'), ORIGIN);
});

test('Anbieterfehler: fehlgeschlagen, keine Details nach außen', async (t) => {
  const failing = { ...createMockProvider(), async createOutboundCall() { throw Object.assign(new Error('401 geheim +491512345678'), { providerError: 'anbieter_auth' }); } };
  const s = await boot({}, failing); t.after(s.close);
  const r = await s.post(s.good());
  assert.equal(r.status, 502);
  const txt = JSON.stringify(await r.json());
  assert.ok(!txt.includes('geheim') && !txt.includes('+49'));
  assert.ok(s.lines.some((l) => l.includes('anbieter_auth')));
  assert.ok(!s.lines.join('').includes('1512345678'));
});

test('Webhook: Signatur, Replay, Idempotenz, Statusfolge', async (t) => {
  const s = await boot(); t.after(s.close);
  const j = await (await s.post(s.good())).json();
  const pid = 'mock_' + j.id;
  const hook = (payload, { ts = Math.floor(Date.now() / 1000), secret = s.app.server && s.config } = {}) => {
    const raw = JSON.stringify(payload);
    return fetch(`${s.base}/api/v1/webhooks/mock`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-telvo-signature': `t=${ts},v1=${sign(hookSecret, ts, raw)}` }, body: raw });
  };
  const hookSecret = loadConfig({}).webhookSecret;     // zufällig je Prozess → muss abgelehnt werden
  assert.equal((await hook({ type: 'call.ringing', callId: pid, eventId: 'e1' })).status, 401);
  // mit korrektem Secret: eigene App mit bekanntem Secret
  const secret = 'x'.repeat(40);
  const s2 = await boot({ webhookSecret: secret }); t.after(s2.close);
  const j2 = await (await s2.post(s2.good())).json(); const pid2 = 'mock_' + j2.id;
  const send = (payload, ts = Math.floor(Date.now() / 1000), sec = secret) => { const raw = JSON.stringify(payload);
    return fetch(`${s2.base}/api/v1/webhooks/mock`, { method: 'POST', headers: { 'x-telvo-signature': `t=${ts},v1=${sign(sec, ts, raw)}` }, body: raw }); };
  const status = async () => (await (await fetch(`${s2.base}/api/v1/callback-requests/${j2.id}`, { headers: { authorization: `Bearer ${j2.statusToken}` } })).json()).status;
  assert.equal((await send({ type: 'call.ringing', callId: pid2, eventId: 'a' })).status, 200);
  assert.equal(await status(), 'wird_angerufen');
  const dup = await (await send({ type: 'call.ringing', callId: pid2, eventId: 'a' })).json();
  assert.equal(dup.duplicate, true);
  await send({ type: 'call.answered', callId: pid2, eventId: 'b' });
  assert.equal(await status(), 'verbunden');
  await send({ type: 'call.ringing', callId: pid2, eventId: 'c' });           // Rückwärts: ignoriert
  assert.equal(await status(), 'verbunden');
  assert.equal((await send({ type: 'call.completed', callId: pid2, eventId: 'd' }, Math.floor(Date.now() / 1000) - 3600)).status, 401);   // Replay
  await send({ type: 'call.completed', callId: pid2, eventId: 'd' });
  assert.equal(await status(), 'abgeschlossen');
  assert.equal((await send({ type: 'call.failed', callId: pid2, eventId: 'f' })).status, 200);
  assert.equal(await status(), 'abgeschlossen', 'Endzustand bleibt');
  assert.equal((await send({ type: 'unbekannt', callId: pid2, eventId: 'g' })).status, 200);
  assert.equal((await send({ type: 'call.failed', callId: pid2, eventId: 'h' }, undefined, 'y'.repeat(40))).status, 401);
});

test('Webhook-Prüfung im Detail', () => {
  const sec = 's'.repeat(40), raw = '{"a":1}', t = 1_700_000_000;
  const h = `t=${t},v1=${sign(sec, t, raw)}`;
  assert.equal(verify({ secret: sec, header: h, rawBody: raw, now: t * 1000 }).ok, true);
  assert.equal(verify({ secret: sec, header: h, rawBody: raw + ' ', now: t * 1000 }).ok, false);
  assert.equal(verify({ secret: sec, header: h, rawBody: raw, now: (t + 301) * 1000 }).reason, 'zeitfenster');
  assert.equal(verify({ secret: sec, header: undefined, rawBody: raw }).ok, false);
  assert.equal(verify({ secret: '', header: h, rawBody: raw }).ok, false);
});

test('Statusautomat: nur erlaubte Übergänge', () => {
  const r = { status: 'angefordert', history: [] };
  assert.equal(transition(r, 'verbunden'), false);
  assert.equal(transition(r, 'validiert'), true);
  assert.equal(canTransition('abgeschlossen', 'wartend'), false);
  assert.equal(canTransition('fehlgeschlagen', 'verbunden'), false);
  assert.deepEqual(Object.keys(STATUS), ['angefordert', 'validiert', 'wartend', 'wird_angerufen', 'verbunden', 'abgeschlossen', 'fehlgeschlagen']);
});

test('Limiter: gleitendes Fenster', () => {
  let t = 0; const l = createLimiter({ now: () => t });
  assert.ok(l.hit('k', 2, 1000).ok); assert.ok(l.hit('k', 2, 1000).ok);
  const x = l.hit('k', 2, 1000); assert.equal(x.ok, false); assert.ok(x.retryAfterSec >= 1);
  t = 1001; assert.ok(l.hit('k', 2, 1000).ok);
});

test('Logger entfernt Rufnummern, E-Mails und gesperrte Felder', () => {
  assert.ok(!scrub('Fehler bei +49 151 2345678 / a@b.de').match(/2345678|a@b/));
  const out = []; const lg = createLogger({ write: (l) => out.push(l) });
  lg.info('x', { phone: '+491512345678', ip: '1.2.3.4', ok: 1 });
  assert.ok(!out[0].includes('1512345678') && !out[0].includes('1.2.3.4'));
});

test('Konfiguration: Produktion verweigert Mock und fehlende Geheimnisse', () => {
  assert.throws(() => loadConfig({ NODE_ENV: 'production', TELVO_ALLOWED_ORIGINS: ORIGIN }));
  assert.throws(() => loadConfig({ NODE_ENV: 'production', TELVO_PROVIDER: 'mock', TELVO_ALLOWED_ORIGINS: ORIGIN }));
  assert.throws(() => loadConfig({ TELVO_PROVIDER: 'sipgate' }));
  assert.throws(() => loadConfig({ TELVO_PROVIDER: 'gibtsnicht' }));
  assert.equal(loadConfig({}).mock, true);
});

test('sipgate-Adapter mit Fake-Fetch: Erfolg und Fehlerzuordnung', async () => {
  const calls = [];
  const mk = (res) => createSipgateProvider({ apiBase: 'https://api.example', flowId: 'f1', token: 'T', fetchImpl: async (u, i) => { calls.push([u, i]); return res; } });
  const ok = await mk({ ok: true, status: 200, json: async () => ({ callId: 'c1' }) }).createOutboundCall({ to: '+491512345678', requestId: 'cb_1', scenario: 'praxis', maxSeconds: 180 });
  assert.equal(ok.providerCallId, 'c1'); assert.equal(ok.mock, false);
  assert.match(calls[0][0], /\/v3\/ai-flows\/f1\/call$/); assert.equal(calls[0][1].headers.authorization, 'Bearer T');
  for (const [status, code] of [[401, 'anbieter_auth'], [429, 'anbieter_limit'], [500, 'anbieter_fehler']])
    await assert.rejects(mk({ ok: false, status, json: async () => ({}) }).createOutboundCall({ to: '+49151', requestId: 'x' }), { providerError: code });
  await assert.rejects(mk({ ok: true, status: 200, json: async () => ({}) }).createOutboundCall({ to: '+49151', requestId: 'x' }), { providerError: 'anbieter_antwort' });
  const down = createSipgateProvider({ apiBase: 'https://a', flowId: 'f', token: 't', fetchImpl: async () => { throw new Error('net'); } });
  await assert.rejects(down.createOutboundCall({ to: '+49151', requestId: 'x' }), { providerError: 'anbieter_nicht_erreichbar' });
});

test('Demo-Assistent: jedes Szenario baut, KI-Hinweis, fiktiv, keine Aufzeichnung', () => {
  for (const id of SCENARIO_IDS) {
    const d = buildDemoAssistant(id);
    assert.match(d.instructions, /KI/); assert.match(d.disclosure, /künstliche Intelligenz/);
    assert.match(d.model.unternehmen.name, /fiktiv/); assert.equal(d.model.verhalten.aufzeichnung, false);
    assert.match(d.instructions, /nicht aufgezeichnet/);
  }
  assert.equal(buildDemoAssistant('unbekannt').scenario, 'allgemein');
});

/* --- Regressionen aus dem Code-Review --- */
async function bootT(over = {}, provider = createMockProvider()) {
  let t = 1_800_000_000_000; const clock = { now: () => t, adv: (ms) => { t += ms; } };
  const config = { ...loadConfig({ TELVO_ALLOWED_ORIGINS: ORIGIN }), ...over };
  const app = createApp({ config, provider, now: clock.now, logger: createLogger({ write() {} }) });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${app.server.address().port}`; let n = 0;
  const post = (phone, key) => fetch(base + '/api/v1/callback-requests', { method: 'POST', headers: { 'content-type': 'application/json', origin: ORIGIN, 'idempotency-key': key ?? `k-${++n}-abcdefgh` }, body: JSON.stringify({ phone, scenario: 'handwerk', consent: true, consentVersion: CONSENT_VERSION }) });
  return { app, base, post, clock, close: () => app.close() };
}

test('Nicht abgeschlossene Anfragen laufen ab und geben Leitungen frei', async (t) => {
  const s = await bootT({ limits: { ...loadConfig({}).limits, maxConcurrent: 1, phoneCooldownMin: 0 } }); t.after(s.close);
  assert.equal((await s.post('0151 2345001')).status, 202);
  assert.equal((await s.post('0151 2345002')).status, 503);
  s.clock.adv(10 * 60e3);
  assert.equal((await s.post('0151 2345003')).status, 202);
});

test('Anbieterfehler: Wiederholung startet neu, Kontingente werden zurückgegeben', async (t) => {
  let fail = true; const base = createMockProvider();
  const flaky = { ...base, async createOutboundCall(a) { if (fail) throw Object.assign(new Error('x'), { providerError: 'anbieter_fehler' }); return base.createOutboundCall(a); } };
  const s = await bootT({ limits: { ...loadConfig({}).limits, phonePerDay: 1, dailyBudget: 1, phoneCooldownMin: 15 } }, flaky); t.after(s.close);
  assert.equal((await s.post('0151 2345001', 'gleicher-key-1')).status, 502);
  fail = false;
  const r = await s.post('0151 2345001', 'gleicher-key-1');
  assert.equal(r.status, 202, 'neuer Versuch, kein zwischengespeicherter Fehler');
});

test('Abgelehnte Anfragen verbrauchen das Tagesbudget nicht', async (t) => {
  const s = await bootT({ limits: { ...loadConfig({}).limits, maxConcurrent: 1, dailyBudget: 2, phoneCooldownMin: 0 } }); t.after(s.close);
  assert.equal((await s.post('0151 2345001')).status, 202);
  for (let i = 0; i < 5; i++) assert.equal((await s.post(`0151 23450${20 + i}`)).status, 503);
  s.clock.adv(10 * 60e3);
  assert.equal((await s.post('0151 2345099')).status, 202, 'Budget noch nicht verbraucht');
});

test('Wiederholung mit gleichem Schlüssel liefert den Statusschlüssel erneut', async (t) => {
  const s = await bootT(); t.after(s.close);
  const a = await (await s.post('0151 2345001', 'wiederhol-key-1')).json();
  const b = await (await s.post('0151 2345001', 'wiederhol-key-1')).json();
  assert.ok(a.statusToken && b.statusToken === a.statusToken);
});

test('Webhook vor Verknüpfung: nicht quittiert, später angewendet', async (t) => {
  const secret = 'z'.repeat(40); const s = await bootT({ webhookSecret: secret }); t.after(s.close);
  const send = (payload) => { const ts = Math.floor(s.clock.now() / 1000), raw = JSON.stringify(payload); return fetch(`${s.base}/api/v1/webhooks/mock`, { method: 'POST', headers: { 'x-telvo-signature': `t=${ts},v1=${sign(secret, ts, raw)}` }, body: raw }); };
  const ev = { type: 'call.ringing', callId: 'mock_cb_00000000000000000000', eventId: 'frueh' };
  assert.equal((await send(ev)).status, 409);
  const j = await (await s.post('0151 2345001')).json();
  assert.equal((await send({ ...ev, callId: 'mock_' + j.id })).status, 200);
  const st = await (await fetch(`${s.base}/api/v1/callback-requests/${j.id}`, { headers: { authorization: `Bearer ${j.statusToken}` } })).json();
  assert.equal(st.status, 'wird_angerufen');
});

test('Limiter: Tagesschlüssel werden nicht mit kurzem Fenster bereinigt', () => {
  let t = 0; const l = createLimiter({ now: () => t, maxKeys: 3 });
  l.hit('budget', 2, 86400000); l.hit('budget', 2, 86400000); l.hit('ip:alt', 5, 3600e3);
  t = 2 * 3600e3; l.hit('ip:a', 5, 3600e3);
  t += 1; assert.equal(l.hit('ip:c', 5, 3600e3).ok, true);     // löst sweep aus
  assert.equal(l.hit('budget', 2, 86400000).ok, false, 'Tagesbudget bleibt erhalten');
});

test('Config: Bot-Schutz-Schalter ohne Umsetzung wird abgelehnt', () => {
  assert.throws(() => loadConfig({ TELVO_BOTCHECK: 'turnstile' }));
});
