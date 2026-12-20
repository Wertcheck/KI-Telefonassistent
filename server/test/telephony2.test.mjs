/* Telefonie: Adapter-Konformität (alle Treiber), HTTP-Client des Anbieteradapters (lokaler Fake-Server, keine Netzaufrufe nach außen), sandbox-Fehlermodi,
   Rufnummern-Pool (Quarantäne, Sperre, Rückgabe, Warnung), Deprovisionierung, Provider-Webhook (Signatur, Replay, Retry, Dead-Letter) und Voice-Fehlerpfade.
   ALLES hier läuft gegen Simulatoren/Fakes: kein echter Anbieter, keine echte Rufnummer, kein OpenAI-Aufruf. */
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { testDb } from './helpers/pg.mjs';
import { startFakeLive } from './helpers/fake-live.mjs';
import { loadConfig } from '../config.mjs';
import { createApp } from '../app.mjs';
import { createMockProvider } from '../providers/mock.mjs';
import { createAccounts } from '../accounts.mjs';
import { createTelephony, TELEPHONY_DRIVERS, SANDBOX_MODES, EVENT_TYPES, forwardingInstructions } from '../providers/telephony.mjs';
import { createProviderHttp } from '../providers/http.mjs';
import { createSipgateProvider } from '../providers/sipgate.mjs';
import { createTelephonyOps } from '../modules/telephony-ops.mjs';
import { createOperator } from '../modules/operator.mjs';
import { sign } from '../webhook.mjs';
import { totpAt } from '../core/security.mjs';
import { TelvoModel } from '../core/model.mjs';
import { platformRepo, tenantRepo } from '../db/repos.mjs';
import { createLogger } from '../logger.mjs';
import { createLiveClient } from '../voice/openai-live.mjs';
import { createVoiceService } from '../voice/service.mjs';
import { signWebhook } from '../voice/signature.mjs';

const T = await testDb();
const skip = T ? false : 'TELVO_TEST_PG_HOST nicht gesetzt';
const silent = { info() {}, warn() {}, error() {} };
const ORIGIN = 'http://portal.test', PW = 'Sehr-geheim-2026!', WH = 'telefonie-webhook-geheimnis-fuer-tests-0123456789';
const BASE_ENV = { TELVO_ALLOWED_ORIGINS: ORIGIN, TELVO_ACCOUNT_LIMIT_SCALE: '1000', TELVO_ACCOUNT_MIN_MS: '0', TELVO_DEV_OPERATOR: '1', TELVO_TELEPHONY_WEBHOOK_SECRET: WH };
const stacks = [];
test.after(async () => { for (const s of stacks) await s.close(); if (T) await T.drop(); });

/** Lokaler Fake-HTTP-Server: antwortet nach Skript; zählt Aufrufe. */
function fakeHttp(handler) {
  const hits = [];
  const server = http.createServer((req, res) => {
    const chunks = []; req.on('data', (c) => chunks.push(c)); req.on('end', () => { const h = { method: req.method, url: req.url, auth: req.headers.authorization, body: Buffer.concat(chunks).toString() }; hits.push(h); handler(h, res, hits.length); });
  });
  return new Promise((r) => server.listen(0, '127.0.0.1', () => r({ url: `http://127.0.0.1:${server.address().port}`, hits, close: () => new Promise((x) => { server.closeAllConnections?.(); server.close(x); }) })));
}
const json = (res, code, obj, headers = {}) => res.writeHead(code, { 'content-type': 'application/json', ...headers }).end(JSON.stringify(obj));
const noSleep = () => Promise.resolve();
const sigHeader = (secret, body, ts = Math.floor(Date.now() / 1000)) => `t=${ts},v1=${sign(secret, ts, body)}`;
const cfgFor = (driver, extra = {}) => loadConfig({ TELVO_ALLOWED_ORIGINS: ORIGIN, TELVO_TELEPHONY_DRIVER: driver, TELVO_TELEPHONY_WEBHOOK_SECRET: WH, ...extra });

// ───────────────────────── Adapter-Konformität ─────────────────────────
test('Konformität: jeder Treiber (none, sandbox, test-live, sipgate) erfüllt das Adapter-Interface', async () => {
  assert.deepEqual(TELEPHONY_DRIVERS, ['none', 'sandbox', 'sipgate', 'test-live']);
  const srv = await fakeHttp((h, res) => json(res, 200, { ok: true }));
  try {
    for (const driver of TELEPHONY_DRIVERS) {
      const extra = driver === 'sipgate' ? { TELVO_TELEPHONY_ROUTING_CONFIRMED: '1', SIPGATE_API_BASE: srv.url, SIPGATE_TOKEN: 'tok', SIPGATE_HEALTH_PATH: '/health' } : {};
      const tel = createTelephony({ config: cfgFor(driver, extra), sleep: noSleep });
      for (const fn of ['capabilities', 'prepare', 'release', 'statusCheck', 'routingHealth', 'verifyWebhook', 'parseEvent', 'forwardingInstructions']) assert.equal(typeof tel[fn], 'function', `${driver}.${fn}`);
      assert.equal(tel.driver, driver);
      const caps = tel.capabilities();
      assert.equal(caps.realTestCall, false, 'kein echter Testanruf freigegeben'); assert.equal(caps.verifiedAgainstProvider, false, 'kein Treiber ist gegen einen echten Anbieter verifiziert');
      assert.equal(caps.simulated, driver === 'sandbox' || driver === 'test-live'); assert.equal(typeof caps.note, 'string');
      for (const k of ['prepare', 'release', 'statusCheck', 'routingHealth', 'webhooks', 'outboundCalls']) assert.equal(typeof caps.features[k], 'boolean', `${driver} features.${k}`);
      // prepare
      const claim = async () => ({ did_e164: '+4930999001', provider: 'test' });
      if (driver === 'none') await assert.rejects(tel.prepare({ variant: 'neu', claim }), (e) => e.blocked === true && e.code === 'telefonie_nicht_konfiguriert');
      else {
        const p = await tel.prepare({ variant: 'weiterleitung', existingNumber: '+4930111', claim });
        assert.equal(p.mode, driver === 'sandbox' ? 'sandbox' : 'live'); assert.equal(typeof p.telephony.note, 'string'); assert.equal(p.telephony.variant, 'weiterleitung');
        if (driver === 'sandbox') { assert.equal(p.telephony.didE164, null); assert.match(p.telephony.simulatedNumber, /^SANDBOX-/); assert.match(p.telephony.note, /SANDBOX/); }
        else { assert.equal(p.telephony.didE164, '+4930999001'); assert.equal(p.telephony.forwardingTarget, '+4930999001'); assert.equal(p.telephony.sandbox, driver === 'test-live'); }
        if (driver !== 'sandbox') await assert.rejects(tel.prepare({ variant: 'neu', claim: async () => null }), (e) => e.blocked === true && e.code === 'keine_freie_rufnummer');
      }
      // release
      const rel = await tel.release({ did: '+4930999001', reason: 'test' });
      assert.equal(rel.ok, true); assert.equal(typeof rel.note, 'string'); assert.ok(['none', 'simuliert'].includes(rel.providerAction)); assert.equal(rel.simulated, driver === 'sandbox' || driver === 'test-live');
      // Status/Routing
      for (const r of [await tel.statusCheck({ did: '+4930999001' }), await tel.routingHealth()]) {
        assert.ok(['ok', 'degraded', 'unreachable', 'unknown'].includes(r.state), `${driver}: ${r.state}`); assert.equal(typeof r.detail, 'string'); assert.equal(r.verified, false);
      }
      assert.ok((await tel.routingHealth()).checkedAt);
      // Webhook-Verifikation
      const body = JSON.stringify({ id: 'e1', type: 'routing.restored' });
      const good = tel.verifyWebhook({ headers: { 'x-telvo-signature': sigHeader(WH, body) }, rawBody: body });
      assert.equal(good.ok, driver !== 'none', `${driver} gültige Signatur`);
      assert.equal(tel.verifyWebhook({ headers: { 'x-telvo-signature': sigHeader('anderes-geheimnis-anderes-geheimnis-123', body) }, rawBody: body }).ok, false);
      assert.equal(tel.verifyWebhook({ headers: {}, rawBody: body }).ok, false);
      assert.equal(tel.verifyWebhook({ headers: { 'x-telvo-signature': sigHeader(WH, body, Math.floor(Date.now() / 1000) - 3600) }, rawBody: body }).ok, false, 'Replay außerhalb des Zeitfensters');
      // Ereignisformat
      for (const type of EVENT_TYPES) assert.equal(tel.parseEvent({ id: 'x1', type, did: '+4930111222', callId: 'c-1' }).type, type);
      assert.equal(tel.parseEvent({ id: 'x1', type: 'unbekannt' }), null); assert.equal(tel.parseEvent({ type: 'call.ended' }), null); assert.equal(tel.parseEvent(null), null);
      assert.equal(tel.parseEvent({ id: 'x1', type: 'call.ended', did: 'kein-did' }).did, null);
      // Anleitung
      for (const variant of ['weiterleitung', 'neu']) {
        const f = tel.forwardingInstructions({ variant, did: '+4930999001', existingNumber: '+4930111' });
        assert.ok(f.steps.length >= 3 && f.title && Array.isArray(f.notes)); assert.equal(f.numberKnown, true); assert.equal(f.simulated, driver === 'sandbox' || driver === 'test-live');
        assert.ok(f.steps.join(' ').includes('+4930999001'));
      }
      assert.equal(Boolean(tel.sandboxControl), driver === 'sandbox' || driver === 'test-live');
    }
  } finally { await srv.close(); }
});

test('Weiterleitungsanleitung: providerneutral (keine Anbieternamen, keine erfundenen Menüpfade), Platzhalter ohne Nummer, Sandbox gekennzeichnet', () => {
  const a = forwardingInstructions({ variant: 'weiterleitung', did: null, existingNumber: '+4930111' }), b = forwardingInstructions({ variant: 'weiterleitung', did: '+4930555', simulated: true });
  const text = JSON.stringify([a, b, forwardingInstructions({ variant: 'neu', did: '+4930555' })]);
  assert.doesNotMatch(text, /sipgate|telekom|vodafone|fritz|o2|1&1|\*\d{2}|#\d{2}/i, 'keine Anbieter, keine Kurzwahlcodes');
  assert.equal(a.numberKnown, false); assert.match(a.steps[1], /im Portal angezeigt/); assert.match(a.steps[0], /\+4930111/);
  assert.match(b.notes[0], /^SANDBOX/); assert.ok(a.notes.some((n) => /Kosten/.test(n)) && a.steps.some((s) => /beenden|ausschalten/i.test(s)));
  assert.equal(forwardingInstructions({ variant: 'neu', did: '+4930555' }).steps[0], 'Ihre neue Rufnummer lautet +4930555.');
});

test('Sandbox-Modi: provider_timeout (wiederholbar), number_busy und routing_unreachable (blockiert); ok nach Behebung; ungültiger Modus abgelehnt', async () => {
  const tel = createTelephony({ config: cfgFor('sandbox') }); const c = tel.sandboxControl; assert.deepEqual(c.MODES, SANDBOX_MODES); assert.equal(c.mode(), 'ok');
  c.setMode('provider_timeout'); await assert.rejects(tel.prepare({ variant: 'neu' }), (e) => !e.blocked && e.code === 'anbieter_zeitueberschreitung');
  c.setMode('number_busy'); await assert.rejects(tel.prepare({ variant: 'neu' }), (e) => e.blocked && e.code === 'nummer_belegt');
  c.setMode('routing_unreachable'); await assert.rejects(tel.prepare({ variant: 'neu' }), (e) => e.blocked && e.code === 'routing_nicht_erreichbar');
  assert.equal((await tel.routingHealth()).state, 'unreachable'); assert.match((await tel.routingHealth()).detail, /SANDBOX/);
  assert.throws(() => c.setMode('boese'), /Unbekannter/); c.setMode('ok'); assert.equal((await tel.prepare({ variant: 'neu' })).mode, 'sandbox');
  assert.throws(() => loadConfig({ TELVO_ALLOWED_ORIGINS: ORIGIN, TELVO_TELEPHONY_SANDBOX_MODE: 'kaputt' }), /SANDBOX_MODE/);
  assert.throws(() => loadConfig({ NODE_ENV: 'production', TELVO_ENV: 'production', TELVO_TELEPHONY_SANDBOX_MODE: 'number_busy' }), /SANDBOX_MODE|Produktion|TELVO_/);
  assert.equal(createTelephony({ config: cfgFor('none') }).sandboxControl, null); assert.equal(createTelephony({ config: cfgFor('sipgate') }).sandboxControl, null);
});

// ───────────────────────── HTTP-Client / sipgate gegen lokalen Fake-Server ─────────────────────────
test('HTTP-Client: Retries nur bei idempotenten Aufrufen, Fehlerklassifikation, Retry-After, Zeitlimit, keine Zugangsdaten in Fehlern', async () => {
  let n = 0;
  const srv = await fakeHttp((h, res) => {
    n++;
    if (h.url === '/flaky') return n % 3 === 0 ? json(res, 200, { ok: true }) : json(res, 503, {});
    if (h.url === '/post503') return json(res, 503, {});
    if (h.url === '/auth') return json(res, 401, {});
    if (h.url === '/bad') return json(res, 422, {});
    if (h.url === '/limit') return h.method === 'GET' && n > 0 && srv.hits.filter((x) => x.url === '/limit').length < 2 ? json(res, 429, {}, { 'retry-after': '2' }) : json(res, 200, { ok: 1 });
    if (h.url === '/slow') return; // antwortet nie
    if (h.url === '/garbage') return res.writeHead(200).end('<html>');
    json(res, 200, {});
  });
  const sleeps = [];
  try {
    const mk = (o = {}) => createProviderHttp({ baseUrl: srv.url, token: 'GEHEIM-TOKEN', timeoutMs: 300, retries: 2, backoffMs: 10, sleep: async (ms) => { sleeps.push(ms); }, ...o });
    n = 0; assert.equal((await mk().request('GET', '/flaky')).json.ok, true); assert.equal(srv.hits.filter((x) => x.url === '/flaky').length, 3, '2 Wiederholungen, dann Erfolg');
    assert.equal(srv.hits.at(-1).auth, 'Bearer GEHEIM-TOKEN');
    await assert.rejects(mk().request('POST', '/post503', { a: 1 }), (e) => e.providerError === 'anbieter_fehler' && e.retryable); assert.equal(srv.hits.filter((x) => x.url === '/post503').length, 1, 'POST wird nie blind wiederholt');
    await assert.rejects(mk().request('GET', '/auth'), (e) => e.providerError === 'anbieter_auth' && !e.retryable); assert.equal(srv.hits.filter((x) => x.url === '/auth').length, 1, 'Auth-Fehler: keine Wiederholung');
    await assert.rejects(mk().request('GET', '/bad'), { providerError: 'anbieter_abgelehnt' });
    sleeps.length = 0; assert.equal((await mk().request('GET', '/limit')).json.ok, 1); assert.ok(sleeps[0] >= 2000, 'Retry-After beachtet: ' + sleeps[0]);
    await assert.rejects(mk({ retries: 0 }).request('GET', '/slow'), { providerError: 'anbieter_zeitueberschreitung' });
    assert.equal((await mk().request('GET', '/garbage')).json, null, 'unlesbare Antwort ist kein Absturz');
    const dead = createProviderHttp({ baseUrl: 'http://127.0.0.1:1', token: 'GEHEIM-TOKEN', timeoutMs: 300, retries: 1, backoffMs: 1, sleep: noSleep });
    await assert.rejects(dead.request('GET', '/x'), (e) => e.providerError === 'anbieter_nicht_erreichbar' && !/GEHEIM|127\.0\.0\.1/.test(e.message + JSON.stringify(e)));
    assert.throws(() => createProviderHttp({ baseUrl: '' }), /Basis-URL/);
  } finally { await srv.close(); }
});

test('sipgate-Adapter gegen lokalen Fake (NICHT gegen die echte API): Anruf auslösen ohne Wiederholung, Status mit Wiederholung, Fehlerklassen', async () => {
  let statusCalls = 0;
  const srv = await fakeHttp((h, res) => {
    if (h.method === 'POST' && h.url === '/v3/ai-flows/f1/call') return json(res, JSON.parse(h.body).to === '+49500' ? 503 : 200, { callId: 'sg_1' });
    if (h.method === 'GET' && h.url === '/v3/ai-flows/f1/calls/sg_1') return ++statusCalls < 2 ? json(res, 502, {}) : json(res, 200, { type: 'call.answered', eventId: 'e1', callId: 'sg_1' });
    if (h.method === 'DELETE') return json(res, 404, {});
    json(res, 404, {});
  });
  try {
    const p = createSipgateProvider({ apiBase: srv.url, flowId: 'f1', token: 'T', timeoutMs: 500, backoffMs: 1, sleep: noSleep });
    assert.equal(p.verified, false); assert.equal(p.mock, false);
    assert.equal((await p.createOutboundCall({ to: '+49151', requestId: 'r1', scenario: 's', maxSeconds: 60 })).providerCallId, 'sg_1');
    const before = srv.hits.length; await assert.rejects(p.createOutboundCall({ to: '+49500', requestId: 'r2' }), { providerError: 'anbieter_fehler' }); assert.equal(srv.hits.length, before + 1, 'kein automatischer zweiter Anruf');
    assert.equal((await p.getCallStatus('sg_1')).status, 'verbunden'); assert.equal(statusCalls, 2);
    assert.deepEqual(await p.terminateCall('sg_1'), { ok: false });
  } finally { await srv.close(); }
});

test('sipgate-Telefonieadapter: Erreichbarkeitsprüfung nur mit konfiguriertem Pfad; Zustände ok / degraded / unreachable / unknown', async () => {
  let mode = 'ok';
  const srv = await fakeHttp((h, res) => (mode === 'ok' ? json(res, 200, {}) : mode === 'auth' ? json(res, 401, {}) : json(res, 500, {})));
  try {
    const base = { TELVO_TELEPHONY_ROUTING_CONFIRMED: '1', SIPGATE_API_BASE: srv.url, SIPGATE_TOKEN: 'tok', SIPGATE_RETRIES: '1' };
    const mk = (extra = {}) => createTelephony({ config: cfgFor('sipgate', { ...base, ...extra }), sleep: noSleep });
    const none = await mk().statusCheck(); assert.equal(none.state, 'unknown'); assert.match(none.detail, /SIPGATE_HEALTH_PATH/); assert.equal(srv.hits.length, 0, 'ohne Pfad kein Aufruf (keine erfundene API)');
    const t = mk({ SIPGATE_HEALTH_PATH: '/status' });
    assert.equal((await t.statusCheck()).state, 'ok'); assert.match((await t.statusCheck()).detail, /nicht verifiziert/);
    mode = 'auth'; assert.equal((await t.statusCheck()).state, 'degraded');
    mode = 'down'; const h0 = srv.hits.length; assert.equal((await t.statusCheck()).state, 'unreachable'); assert.equal(srv.hits.length - h0, 2, 'ein Wiederholungsversuch');
    assert.equal((await createTelephony({ config: cfgFor('sipgate', { SIPGATE_HEALTH_PATH: '/status' }) }).routingHealth()).state, 'unknown', 'Routing unbestätigt');
  } finally { await srv.close(); }
});

// ───────────────────────── Integration mit der Datenbank ─────────────────────────
async function stack(env = {}) {
  const config = loadConfig({ ...BASE_ENV, ...env });
  const acc = createAccounts({ config, db: T.db4, operatorDb: T.dbOp, logger: silent });
  const app = createApp({ config, provider: createMockProvider(), logger: silent, api: acc.handle });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${app.server.address().port}/api/v1`;
  const client = () => {
    let cookie = '';
    const call = async (method, path, body, headers = {}) => {
      const r = await fetch(base + path, { method, headers: { ...(body !== undefined ? { 'content-type': 'application/json' } : {}), origin: ORIGIN, ...(cookie ? { cookie } : {}), ...headers }, body: body !== undefined ? (typeof body === 'string' ? body : JSON.stringify(body)) : undefined });
      const sc = r.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0].endsWith('=') ? '' : sc.split(';')[0];
      const text = await r.text(); let j = null; try { j = JSON.parse(text); } catch { /* leer */ } return { status: r.status, body: j };
    };
    return { call, get: (p) => call('GET', p), post: (p, b = {}, h) => call('POST', p, b, h), put: (p, b, h) => call('PUT', p, b, h), del: (p) => call('DELETE', p) };
  };
  const tokenFrom = async (to, tpl) => /token=([^\s&]+)/.exec((await acc.notify.outbox({ to, reveal: true })).find((x) => x.template === tpl).body_text)[1];
  async function user(email) {
    const c = client();
    assert.equal((await c.post('/auth/register', { email, password: PW, name: 'Test', company: 'Firma ' + email.split('@')[0], acceptTerms: true })).status, 202);
    assert.equal((await client().post('/auth/verify-email', { token: await tokenFrom(email, 'verify_email') })).status, 200);
    assert.equal((await c.post('/auth/login', { email, password: PW })).status, 200);
    const s = await c.post('/me/mfa/setup'); assert.equal((await c.post('/me/mfa/enable', { code: totpAt(s.body.secret, Math.floor(Date.now() / 30000)) })).status, 200);
    const me = (await c.get('/me')).body; const a = (await c.get('/assistants')).body.assistants[0].id;
    return { c, email, tenantId: me.memberships[0].tenantId, a, userId: me.user.id };
  }
  const model = (name) => { const m = TelvoModel.create(); m.unternehmen = { ...m.unternehmen, name, branche: 'handwerk', ansprechpartner: 'Erika Muster', email: 'e@muster.test' }; m.leistungen = 'Heizungsbau und Wartung'; m.verhalten.begruessung = `Guten Tag, ${name}, wie kann ich helfen?`; m.rufnummer = { variante: 'neu', bestehendeNummer: '' }; return JSON.parse(JSON.stringify(m)); };
  async function ready(u) {
    const d = (await u.c.get(`/assistants/${u.a}`)).body.draft;
    assert.equal((await u.c.put(`/assistants/${u.a}/draft`, { model: model('Muster ' + u.email.split('@')[0]) }, { 'if-match': `"${d.rev}"` })).status, 200);
    assert.equal((await u.c.post(`/assistants/${u.a}/publish`, {})).status, 200);
    assert.equal((await u.c.post('/billing/subscription', { planId: 'starter' })).status, 200);
  }
  const s = { acc, base, client, user, ready, config, close: async () => app.close() };
  stacks.push(s); return s;
}
const owner = async (sql, p) => { const c = await T.owner(); try { return await c.query(sql, p); } finally { await c.end(); } };
const asApp = (tid, sql, p) => T.db4.withTenant(tid, (c) => c.query(sql, p));
let seq = 0; const nextDid = () => `+4930${String(700000 + ++seq)}`;
const onb = async (u) => (await u.c.get(`/assistants/${u.a}/onboarding`)).body;
const addPool = (S, n = 1) => Promise.all(Array.from({ length: n }, () => { const d = nextDid(); return S.acc.operator.poolAdd(d, 'test', 'test').then(() => d); }));
/** Vollständige Live-Schaltung mit dem Testtreiber: gibt den Benutzer mit aktivem Assistenten und zugewiesener Nummer zurück. */
async function goLive(S, email) {
  const u = await S.user(email); await S.ready(u); await addPool(S);
  assert.equal((await u.c.post(`/assistants/${u.a}/onboarding/submit`)).status, 202); await S.acc.provisioning.tick();
  assert.equal((await u.c.post(`/assistants/${u.a}/onboarding/approve`, { confirm: true, password: PW })).status, 200);
  assert.equal((await u.c.post('/dev/operator/confirm-subscription')).status, 200);
  await owner('UPDATE provisioning_jobs SET next_run_at = now(), locked_until = NULL WHERE tenant_id = $1', [u.tenantId]); await S.acc.provisioning.activationTick();
  const st = await onb(u); assert.equal(st.job.stage, 'active'); u.did = st.job.telephony.didE164; return u;
}

test('Sandbox-Fehlermodi im Onboarding: Zeitüberschreitung → Wiederholung; Nummer belegt / Routing nicht erreichbar → blockiert, danach automatisch weiter', { skip }, async () => {
  const S = await stack({ TELVO_TELEPHONY_DRIVER: 'sandbox' }); const c = S.acc.telephony.sandboxControl;
  // 1) Zeitüberschreitung des Anbieters: kein „blocked“, sondern Fehlerzähler mit Backoff; nach Behebung läuft derselbe Auftrag durch
  const u1 = await S.user('sbx-timeout@example.test'); await S.ready(u1); c.setMode('provider_timeout');
  assert.equal((await u1.c.post(`/assistants/${u1.a}/onboarding/submit`)).status, 202); await S.acc.provisioning.tick();
  let st = await onb(u1); assert.notEqual(st.job.stage, 'blocked'); assert.notEqual(st.job.stage, 'awaiting_approval'); assert.ok(st.job.attempts >= 1); assert.equal(st.job.error.code, 'anbieter_zeitueberschreitung');
  c.setMode('ok'); await owner('UPDATE provisioning_jobs SET next_run_at = now(), locked_until = NULL WHERE tenant_id = $1', [u1.tenantId]); await S.acc.provisioning.tick();
  st = await onb(u1); assert.equal(st.job.stage, 'awaiting_approval'); assert.equal(st.job.simulated, true);
  // 2) Nummer belegt → blockiert mit verständlicher Meldung
  const u2 = await S.user('sbx-busy@example.test'); await S.ready(u2); c.setMode('number_busy');
  await u2.c.post(`/assistants/${u2.a}/onboarding/submit`); await S.acc.provisioning.tick();
  st = await onb(u2); assert.equal(st.job.stage, 'blocked'); assert.equal(st.job.error.code, 'nummer_belegt'); assert.match(st.job.error.message, /belegt/);
  // 3) Routing nicht erreichbar → bleibt blockiert; nach Behebung (Betreiber stößt an) läuft es weiter
  c.setMode('routing_unreachable'); await owner("UPDATE provisioning_jobs SET next_run_at = now(), locked_until = NULL WHERE tenant_id = $1", [u2.tenantId]); await S.acc.provisioning.tick();
  st = await onb(u2); assert.equal(st.job.stage, 'blocked'); assert.equal(st.job.error.code, 'routing_nicht_erreichbar');
  c.setMode('ok'); const j = (await S.acc.operator.jobs()).find((x) => x.tenant_id === u2.tenantId); await S.acc.operator.retryJob(j.job_id, 'test'); await S.acc.provisioning.tick();
  assert.equal((await onb(u2)).job.stage, 'awaiting_approval');
  // Blockiert-Mail: höchstens eine je Auftrag und Ursache (Idempotenz), ohne Rufnummer/Token im Text
  const blocked = (await S.acc.notify.outbox({ to: 'sbx-busy@example.test' })).filter((m) => m.template === 'onboarding_blocked');
  assert.ok(blocked.length >= 1 && blocked.length <= 2, 'blocked-Mails: ' + blocked.length); assert.doesNotMatch(blocked[0].body_text, /token=|\+49/);
  assert.equal(new Set(blocked.map((m) => m.body_text)).size, blocked.length, 'keine doppelte Mail für dieselbe Ursache');
});

test('Telefonie-Status im Portal: Sandbox gekennzeichnet, Anleitung, Routing; Betriebsart der Integrationen sichtbar; Dev-Endpunkte nur mit Sandbox/Test-Treiber', { skip }, async () => {
  const S = await stack({ TELVO_TELEPHONY_DRIVER: 'sandbox' }); const u = await S.user('status1@example.test');
  let st = (await u.c.get('/telephony/status')).body; assert.equal(st.state, 'nicht_eingerichtet'); assert.equal(st.simulated, true); assert.equal(st.live, false); assert.equal(st.number, null); assert.equal(st.routing.state, 'unknown');
  await S.ready(u); await u.c.post(`/assistants/${u.a}/onboarding/submit`); await S.acc.provisioning.tick();
  st = (await u.c.get('/telephony/status')).body; assert.equal(st.state, 'in_einrichtung'); assert.match(st.simulatedNumber, /^SANDBOX-/); assert.equal(st.number, null); assert.match(st.instructions.notes[0], /^SANDBOX/); assert.match(st.capabilities.note, /Sandbox/);
  const sys = (await u.c.get('/system/status')).body; assert.equal(sys.mail.mode, 'outbox'); assert.equal(sys.mail.live, false); assert.match(sys.mail.note, /PLATZHALTER/);
  assert.equal(sys.integrations.find((i) => i.id === 'telefonie').level, 'simuliert'); assert.ok(!JSON.stringify(sys).includes('TELVO_'), 'keine Variablennamen/Geheimnisse an Kunden');
  assert.equal((await u.c.post('/dev/telephony/sandbox-mode', { mode: 'number_busy' })).body.mode, 'number_busy'); assert.equal((await u.c.post('/dev/telephony/sandbox-mode', { mode: 'x' })).status, 422); await u.c.post('/dev/telephony/sandbox-mode', { mode: 'ok' });
  const N = await stack({}); const un = await N.user('status2@example.test');
  assert.equal((await un.c.post('/dev/telephony/sandbox-mode', { mode: 'ok' })).status, 404, 'ohne Sandbox/Test-Treiber keine Steuerung');
  assert.equal((await un.c.get('/telephony/status')).body.state, 'nicht_eingerichtet'); assert.equal((await un.c.get('/telephony/status')).body.simulated, false);
  const anon = await fetch(S.base + '/telephony/status'); assert.equal(anon.status, 401);
});

test('Rufnummern-Pool: Zuordnung, Rückgabe mit Quarantäne, Sperre, Freigabe, Konfiguration, Bestandswarnung per Mail', { skip }, async () => {
  const S = await stack({ TELVO_TELEPHONY_DRIVER: 'test-live', TELVO_OPERATOR_EMAIL: 'betrieb@telvo.test' }); const op = S.acc.operator;
  const u = await goLive(S, 'pool1@example.test'); const spare = (await addPool(S, 2));
  let stats = await op.poolStats(); assert.equal(stats.zugewiesen, 1); assert.equal(stats.frei, 2); assert.equal(stats.low, true, 'Standard-Warnschwelle 3 > 2 freie Nummern');
  const ass = (await op.poolAssignments()).find((x) => x.did_e164 === u.did); assert.equal(ass.status, 'zugewiesen'); assert.equal(ass.route_status, 'aktiv'); assert.equal(ass.tenant_id, u.tenantId); assert.ok(ass.tenant_name);
  // Status im Portal: aktiv mit Nummer
  const ps = (await u.c.get('/telephony/status')).body; assert.equal(ps.state, 'aktiv'); assert.equal(ps.number, u.did); assert.equal(ps.route.status, 'aktiv'); assert.equal(ps.simulated, true, 'test-live bleibt als Testtreiber gekennzeichnet');
  // Zugeordnete Nummer lässt sich nicht sperren, die Anwendungsrolle kann keine Betreiberfunktion aufrufen
  await assert.rejects(op.poolBlock(u.did, 5, 'x', 't'), (e) => e.status === 409);
  await assert.rejects(T.db4.system((c) => c.query("SELECT operator_pool_return($1, 1, 'x', 'x')", [u.did])), /permission denied/);
  await assert.rejects(T.db4.system((c) => c.query('SELECT * FROM telephony_events')), /permission denied/);
  // Rückgabe: Route weg, Assistent pausiert, Nummer ruht 7 Tage
  assert.equal((await op.poolReturn(u.did, 7, 'Test-Rückgabe', 't')).status, 'quarantaene');
  assert.equal((await asApp(u.tenantId, 'SELECT count(*)::int AS n FROM phone_routes')).rows[0].n, 0); assert.equal((await asApp(u.tenantId, 'SELECT status FROM assistants')).rows[0].status, 'pausiert');
  const q = (await owner('SELECT status, tenant_id, available_after, released_count FROM number_pool WHERE did_e164 = $1', [u.did])).rows[0]; assert.equal(q.status, 'quarantaene'); assert.equal(q.tenant_id, null); assert.equal(q.released_count, 1);
  const days = (new Date(q.available_after) - Date.now()) / 86400e3; assert.ok(days > 6.9 && days < 7.1, 'Ruhezeit 7 Tage: ' + days);
  assert.equal((await u.c.get('/telephony/status')).body.state, 'keine_nummer');
  assert.ok((await asApp(u.tenantId, 'SELECT action FROM audit_log')).rows.some((r) => r.action === 'telefonie.freigegeben'));
  // Eine ruhende Nummer wird nicht vergeben: ein neuer Kunde bekommt nur eine der beiden anderen
  const u2 = await S.user('pool2@example.test'); await S.ready(u2); await u2.c.post(`/assistants/${u2.a}/onboarding/submit`); await S.acc.provisioning.tick();
  const d2 = (await onb(u2)).job.telephony.didE164; assert.ok(spare.includes(d2) && d2 !== u.did, 'nicht die ruhende Nummer');
  // Sperren/Freigeben
  const free = spare.find((d) => d !== d2); assert.equal((await op.poolBlock(free, 1, 'Anbieter-Störung', 't')).status, 'gesperrt');
  assert.equal((await owner('SELECT status FROM number_pool WHERE did_e164 = $1', [free])).rows[0].status, 'gesperrt'); await assert.rejects(op.poolBlock('kaputt', 1, 'x', 't'), (e) => e.status === 422);
  assert.equal((await op.poolUnblock(free, 't')).status, 'frei'); await assert.rejects(op.poolUnblock(free, 't'), (e) => e.status === 409);
  // Ruhezeit abgelaufen → die Pflege gibt frei (Zeitreise per Betreiber-SQL)
  assert.equal((await S.acc.telephonyOps.maintenance()).released, 0); await owner("UPDATE number_pool SET available_after = now() - interval '1 minute' WHERE did_e164 = $1", [u.did]);
  assert.equal((await S.acc.telephonyOps.maintenance()).released, 1); assert.equal((await owner('SELECT status FROM number_pool WHERE did_e164 = $1', [u.did])).rows[0].status, 'frei');
  // Konfiguration und Warnung bei niedrigem Bestand (Mail an den Betreiber, höchstens einmal je 24 h)
  assert.deepEqual({ ...(await op.poolConfig({ quarantineDays: 3, lowThreshold: 50 }, 't')) }, { quarantine_days: 3, low_stock_threshold: 50 }); await assert.rejects(op.poolConfig({ quarantineDays: 9999 }, 't'), (e) => e.status === 422);
  assert.equal((await op.poolStats()).low, true);
  const m1 = await S.acc.telephonyOps.maintenance(); assert.equal(m1.alerted, true); const mails = (await S.acc.notify.outbox({ to: 'betrieb@telvo.test' })).filter((m) => m.template === 'pool_low'); assert.equal(mails.length, 2, 'erste Warnung beim ersten Lauf (Schwelle 3), zweite nach Schwellenänderung'); assert.match(mails[0].body_text, /freie Rufnummern/);
  assert.equal((await S.acc.telephonyOps.maintenance()).alerted, false, 'keine zweite Warnung innerhalb von 24 h');
  assert.equal((await op.poolSweep('t')).released, 0);
});

test('Deprovisionierung: Vertragsende gibt Nummer frei (Quarantäne nach Konfiguration), Löschantrag hält die Route an, Widerruf stellt sie wieder her, Löschung schickt die Nummer in Quarantäne', { skip }, async () => {
  const S = await stack({ TELVO_TELEPHONY_DRIVER: 'test-live' }); const op = S.acc.operator; await op.poolConfig({ quarantineDays: 30 }, 't');
  // a) Vertrag beendet
  const a = await goLive(S, 'dep-a@example.test');
  await owner("UPDATE subscriptions SET status = 'beendet' WHERE tenant_id = $1", [a.tenantId]);
  let n = (await owner('SELECT status, tenant_id, available_after FROM number_pool WHERE did_e164 = $1', [a.did])).rows[0]; assert.equal(n.status, 'quarantaene'); assert.equal(n.tenant_id, null); assert.ok((new Date(n.available_after) - Date.now()) / 86400e3 > 29.9);
  assert.equal((await asApp(a.tenantId, 'SELECT count(*)::int AS n FROM phone_routes')).rows[0].n, 0); assert.equal((await asApp(a.tenantId, 'SELECT status FROM assistants')).rows[0].status, 'pausiert');
  assert.equal((await a.c.get('/telephony/status')).body.state, 'keine_nummer');
  // b) Löschantrag: Route pausiert (Anrufe werden abgewiesen), Nummer bleibt zugeordnet; Widerruf: Route wieder aktiv
  const b = await goLive(S, 'dep-b@example.test'); const plat = platformRepo(T.db4);
  assert.equal((await plat.resolveRoute(b.did)).routeStatus, 'aktiv');
  assert.equal((await b.c.post('/account/deletion', { password: PW })).status, 202);
  assert.equal((await plat.resolveRoute(b.did)).routeStatus, 'pausiert'); assert.equal((await owner('SELECT status FROM number_pool WHERE did_e164 = $1', [b.did])).rows[0].status, 'zugewiesen');
  assert.equal((await b.c.get('/telephony/status')).body.state, 'angehalten'); assert.ok((await S.acc.notify.outbox({ to: 'dep-b@example.test' })).some((m) => m.template === 'deletion_requested'), 'Bestätigungsmail');
  assert.equal((await b.c.call('DELETE', '/account/deletion')).status, 200); assert.equal((await plat.resolveRoute(b.did)).routeStatus, 'aktiv');
  // c) Löschung nach Karenz: Nummer wird nicht sofort wieder vergeben
  assert.equal((await b.c.post('/account/deletion', { password: PW })).status, 202); await owner("UPDATE tenants SET deletion_requested_at = now() - interval '15 days' WHERE id = $1", [b.tenantId]);
  assert.ok((await op.dueErasures()).some((x) => x.tenant_id === b.tenantId)); await op.erase(b.tenantId, 't');
  n = (await owner('SELECT status, tenant_id, released_count FROM number_pool WHERE did_e164 = $1', [b.did])).rows[0]; assert.equal(n.status, 'quarantaene'); assert.equal(n.tenant_id, null); assert.equal(n.released_count, 1);
  assert.equal(await plat.resolveRoute(b.did), null);
  // d) Nur reservierte, nie geschaltete Nummer: Abbruch gibt sie sofort wieder frei (keine Quarantäne nötig)
  const c = await S.user('dep-c@example.test'); await S.ready(c); await addPool(S); await c.c.post(`/assistants/${c.a}/onboarding/submit`); await S.acc.provisioning.tick();
  const held = (await owner("SELECT did_e164, status FROM number_pool WHERE tenant_id = $1", [c.tenantId])).rows; assert.equal(held.length, 1); assert.equal(held[0].status, 'reserviert'); assert.equal((await c.c.post(`/assistants/${c.a}/onboarding/cancel`)).status, 200);
  const back = (await owner('SELECT status, tenant_id, released_count FROM number_pool WHERE did_e164 = $1', [held[0].did_e164])).rows[0]; assert.equal(back.status, 'frei'); assert.equal(back.tenant_id, null); assert.equal(back.released_count, 0, 'nie genutzt: keine Quarantäne');
});

test('Sandbox-Anrufsimulation: Route/Mandant/Modus bestimmen den Ausgang; nichts wird als echter Anruf gespeichert', { skip }, async () => {
  const S = await stack({ TELVO_TELEPHONY_DRIVER: 'test-live' }); const u = await goLive(S, 'sim1@example.test'); const before = (await asApp(u.tenantId, 'SELECT count(*)::int AS n FROM calls')).rows[0].n;
  let r = (await u.c.post('/dev/telephony/simulate-call')).body; assert.equal(r.simulated, true); assert.equal(r.outcome, 'beendet'); assert.equal(r.did, u.did); assert.ok(r.trace.some((t) => /simuliert/.test(t.detail)) && r.trace.every((t) => t.ok));
  for (const [mode, outcome, reason] of [['provider_timeout', 'abgewiesen', 'provider_timeout'], ['number_busy', 'besetzt', 'number_busy'], ['routing_unreachable', 'abgewiesen', 'routing_unreachable']]) {
    await u.c.post('/dev/telephony/sandbox-mode', { mode }); r = (await u.c.post('/dev/telephony/simulate-call')).body; assert.equal(r.outcome, outcome, mode); assert.equal(r.reason, reason); assert.equal(r.trace.at(-1).ok, false);
  }
  await u.c.post('/dev/telephony/sandbox-mode', { mode: 'ok' });
  await u.c.post('/account/deletion', { password: PW }); r = (await u.c.post('/dev/telephony/simulate-call')).body; assert.equal(r.outcome, 'abgewiesen'); assert.equal(r.reason, 'route_oder_mandant_inaktiv'); await u.c.call('DELETE', '/account/deletion');
  assert.equal((await asApp(u.tenantId, 'SELECT count(*)::int AS n FROM calls')).rows[0].n, before, 'keine Anrufdatensätze durch die Simulation');
  const nr = await S.user('sim2@example.test'); assert.equal((await nr.c.post('/dev/telephony/simulate-call')).body.reason, 'keine_route');
});

test('Provider-Webhook: Signatur, Zeitfenster, Replay, Routing-Zustand; ohne Geheimnis/Treiber 404', { skip }, async () => {
  const S = await stack({ TELVO_TELEPHONY_DRIVER: 'sandbox' }); const u = await S.user('wh1@example.test');
  const post = (body, { sig, ts, secret = WH } = {}) => { const raw = typeof body === 'string' ? body : JSON.stringify(body); return fetch(S.base + '/webhooks/telephony', { method: 'POST', headers: { 'content-type': 'application/json', ...(sig === null ? {} : { 'x-telvo-signature': sig || sigHeader(secret, raw, ts) }) }, body: raw }).then(async (r) => ({ status: r.status, body: await r.json() })); };
  const ev = (o = {}) => ({ id: 'evt-' + Math.random().toString(36).slice(2), type: 'routing.degraded', detail: 'Störung beim Anbieter', ...o });
  assert.equal((await post(ev(), { sig: null })).status, 400, 'ohne Signatur'); assert.equal((await post(ev(), { secret: 'falsch-falsch-falsch-falsch-falsch-1234' })).status, 400, 'falsches Geheimnis');
  assert.equal((await post(ev(), { ts: Math.floor(Date.now() / 1000) - 1000 })).status, 400, 'Zeitfenster'); assert.equal((await post('kein json')).status, 400);
  assert.equal((await post({ id: 'x', type: 'unbekannt' })).status, 422); assert.equal((await post({ type: 'call.ended' })).status, 422, 'ohne Ereignis-ID');
  const e1 = ev(); let r = await post(e1); assert.equal(r.status, 200); assert.equal(r.body.status, 'processed');
  assert.deepEqual((await post(e1)).body, { ok: true, duplicate: true }, 'Replay mit gleicher ID wird nicht erneut verarbeitet');
  const st = (await u.c.get('/telephony/status')).body.routing; assert.equal(st.state, 'degraded'); assert.equal(st.label, 'Eingeschränkt'); assert.match(st.detail, /Störung/);
  assert.equal((await post(ev({ type: 'routing.unreachable', detail: 'x\ny' }))).status, 200); assert.equal((await u.c.get('/telephony/status')).body.routing.state, 'unreachable');
  assert.equal((await post(ev({ type: 'routing.restored' }))).status, 200); assert.equal((await u.c.get('/telephony/status')).body.routing.state, 'ok');
  assert.equal((await post(ev({ type: 'call.incoming', did: '+4930123456', callId: 'c1' }))).body.status, 'processed', 'Anrufereignisse werden nur protokolliert');
  assert.equal((await asApp(u.tenantId, 'SELECT count(*)::int AS n FROM calls')).rows[0].n, 0, 'aus dem Provider-Ereignis entsteht kein Anruf');
  assert.equal((await post(ev({ type: 'number.released', did: '+4930123456' }))).status, 200); assert.equal((await S.acc.telephonyOps.routing()).state, 'degraded');
  assert.equal((await post('x'.repeat(20000), { sig: 'x' })).status, 413);
  const N = await stack({ TELVO_TELEPHONY_DRIVER: 'sandbox', TELVO_TELEPHONY_WEBHOOK_SECRET: '' }); assert.equal((await fetch(N.base + '/webhooks/telephony', { method: 'POST', body: '{}', headers: { 'content-type': 'application/json' } })).status, 404);
  const D = await stack({ TELVO_TELEPHONY_DRIVER: 'none' }); assert.equal((await fetch(D.base + '/webhooks/telephony', { method: 'POST', body: '{}', headers: { 'content-type': 'application/json' } })).status, 404);
});

test('Ereignis-Wiederholung und Dead-Letter: Backoff, nach 5 Versuchen dead, Betreibersicht, erneute Verarbeitung nach Behebung', { skip }, async () => {
  const S = await stack({ TELVO_TELEPHONY_DRIVER: 'sandbox' }); let broken = true;
  const flaky = { system: (fn) => T.db4.system(async (c) => { const q = c.query.bind(c); return fn({ query: (sql, p) => { if (broken && /telephony_routing_set/.test(sql)) return Promise.reject(new Error('Datenbank vorübergehend nicht verfügbar')); return q(sql, p); } }); }), withTenant: (t, fn) => T.db4.withTenant(t, fn) };
  const ops = createTelephonyOps({ db: flaky, config: S.config, telephony: S.acc.telephony, notify: S.acc.notify, logger: silent });
  const body = JSON.stringify({ id: 'dl-1', type: 'routing.restored', detail: 'wieder da' });
  const r = await ops.ingest({ rawBody: body, headers: { 'x-telvo-signature': sigHeader(WH, body) } }); assert.equal(r.status, 200); assert.equal(r.body.status, 'failed', 'Fehler → intern wiederholt, Anbieter bekommt 200');
  const list = async (s) => S.acc.operator.telephonyEvents(s); let ev = (await list('failed')).find((e) => e.event_id === 'dl-1'); assert.equal(ev.attempts, 1); assert.match(ev.error, /vorübergehend/);
  assert.equal((await ops.processDue()).failed + (await ops.processDue()).dead, 0, 'noch nicht fällig (Backoff)');
  for (let i = 0; i < 4; i++) { await owner("UPDATE telephony_events SET next_attempt_at = now() WHERE event_id = 'dl-1'"); await ops.processDue(); }
  ev = (await list('dead')).find((e) => e.event_id === 'dl-1'); assert.ok(ev, 'Dead-Letter nach 5 Versuchen'); assert.equal(ev.attempts, 5);
  assert.ok((await S.acc.operator.telephonyState()).events_dead >= 1);
  await owner("UPDATE telephony_events SET next_attempt_at = now() WHERE event_id = 'dl-1'"); assert.equal((await ops.processDue()).processed, 0, 'tote Ereignisse werden nicht automatisch wiederholt');
  broken = false; assert.equal((await S.acc.operator.telephonyEventRetry(ev.id, 't')).status, 'received'); assert.equal((await ops.processDue()).processed, 1);
  assert.equal((await list('processed')).find((e) => e.event_id === 'dl-1').status, 'processed'); assert.equal((await ops.routing()).state, 'ok');
  await assert.rejects(S.acc.operator.telephonyEventRetry(ev.id, 't'), (e) => e.status === 409); await assert.rejects(S.acc.operator.telephonyEventRetry('abc', 't'), (e) => e.status === 422);
  await owner("UPDATE telephony_events SET received_at = now() - interval '31 days' WHERE event_id = 'dl-1'"); assert.ok((await S.acc.telephonyOps.maintenance()).purged >= 1);
});

test('Betreiberrolle: Telefonie- und Mail-Funktionen nur über telvo_operator; Betreiber-CLI-Befehle sind dokumentiert', { skip }, async () => {
  const op = createOperator({ db: T.dbOp }); assert.ok(await op.poolStats()); assert.ok(await op.mailStats());
  for (const fn of ['operator_pool_assignments()', 'operator_mail_dead(10)', "operator_telephony_events(NULL, 5)"]) await assert.rejects(T.db4.system((c) => c.query(`SELECT * FROM ${fn}`)), /permission denied/, fn);
  const { readFileSync } = await import('node:fs'); const cli = readFileSync(new URL('../../scripts/operator.mjs', import.meta.url), 'utf8');
  for (const c of ['pool-assignments', 'pool-stats', 'pool-config', 'pool-block', 'pool-unblock', 'pool-return', 'pool-sweep', 'tel-events', 'tel-retry', 'mail-dead', 'mail-requeue', 'mail-suppress', 'mail-preview']) assert.ok(cli.includes(`node scripts/operator.mjs ${c}`), c);
});

// ───────────────────────── Voice-Fehlerpfade (Fake-OpenAI, keine Live-Aufrufe) ─────────────────────────
const SECRET = 'whsec_' + Buffer.from('test-webhook-geheimnis-fuer-tests').toString('base64');
async function voiceBoot(fake, { failAttach = 0 } = {}) {
  const config = loadConfig({ TELVO_ALLOWED_ORIGINS: 'https://x.test', OPENAI_API_KEY: fake.apiKey, OPENAI_WEBHOOK_SECRET: SECRET, TELVO_DATABASE_URL: 'postgres://x', OPENAI_BASE_URL: fake.baseUrl });
  config.voice.reconnect = { baseMs: 5, maxMs: 10, attempts: 2 };
  const client = createLiveClient({ apiKey: fake.apiKey, baseUrl: fake.baseUrl });
  const voice = createVoiceService({ config, db: T.db4, platform: platformRepo(T.db4), client, logger: createLogger({ write() {} }) });
  const app = createApp({ config, provider: createMockProvider(), logger: silent, voice }); await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  return { voice, app, base: `http://127.0.0.1:${app.server.address().port}`, failAttach };
}
let vn = 0;
const vpost = (b, session, did) => { const body = JSON.stringify({ object: 'event', id: 'evt_' + session, type: 'live.transport.incoming', created_at: 1, data: { type: 'sip', session_id: session, sip_headers: [{ name: 'From', value: 'sip:+4915112345678@carrier.example' }, { name: 'To', value: `sip:${did}@carrier.example` }] } }); const id = 'wh_t2_' + ++vn, ts = String(Math.floor(Date.now() / 1000)); return fetch(b.base + '/api/v1/voice/webhooks/openai', { method: 'POST', body, headers: { 'content-type': 'application/json', 'webhook-id': id, 'webhook-timestamp': ts, 'webhook-signature': signWebhook(SECRET, id, ts, body) } }); };
async function voiceTenant() { const id = await platformRepo(T.db4).createTenant('Voice Fehler GmbH'); const r = tenantRepo(T.db4, id); await r.setStatus('aktiv'); const did = nextDid(); await r.routes.add({ did, provider: 'test' }); return { id, did }; }
const callRow = (tid, s) => T.db4.withTenant(tid, async (c) => (await c.query('SELECT status, close_reason FROM calls WHERE openai_session_id = $1', [s])).rows[0]);

test('Voice-Fehlerpfade: OpenAI-Limit (429) und Ausfall (503) beim Annehmen → Anrufer wird abgewiesen statt im Klingeln gelassen; Sideband nie verbunden → aufgelegt', { skip }, async () => {
  const v = await voiceTenant();
  for (const [status, sipStatus, reason] of [[429, 486, 'accept_429'], [503, 480, 'accept_503']]) {
    const fake = await startFakeLive({ acceptStatus: status }); const b = await voiceBoot(fake);
    try {
      assert.equal((await vpost(b, `live_t2_${status}`, v.did)).status, 200); await b.voice.idle();
      assert.deepEqual(await callRow(v.id, `live_t2_${status}`), { status: 'fehlgeschlagen', close_reason: reason });
      const rej = fake.rest.find((x) => x.action === 'reject' && x.session === `live_t2_${status}`); assert.ok(rej, 'reject gesendet'); assert.equal(rej.body.status_code ?? rej.body.status, sipStatus);
      assert.equal(fake.attaches, 0); assert.equal(b.voice.activeCount(), 0);
    } finally { b.app.close(); await fake.close(); }
  }
  const fake = await startFakeLive({ failAttach: 50 }); const b = await voiceBoot(fake);
  try {
    await vpost(b, 'live_t2_noattach', v.did); await b.voice.idle();
    assert.deepEqual(await callRow(v.id, 'live_t2_noattach'), { status: 'fehlgeschlagen', close_reason: 'sideband_nicht_verbunden' });
    assert.ok(fake.rest.some((x) => x.action === 'hangup' && x.session === 'live_t2_noattach'), 'Anruf wird beendet'); assert.equal(b.voice.activeCount(), 0);
  } finally { b.app.close(); await fake.close(); }
});

test('Voice-Fehlerpfade: Sitzungsabbruch mitten im Gespräch (Verbindung bleibt weg) → Anruf als beendet mit unbestätigter Nutzung; pausierte Route → reject 603', { skip }, async () => {
  const v = await voiceTenant(); const fake = await startFakeLive(); const b = await voiceBoot(fake);
  try {
    await vpost(b, 'live_t2_drop', v.did);
    const t0 = Date.now(); while (fake.connections('live_t2_drop') < 1 && Date.now() - t0 < 4000) await new Promise((r) => setTimeout(r, 20));
    assert.ok(fake.connections('live_t2_drop') >= 1); fake.failNextAttaches(99); fake.dropConnections('live_t2_drop'); await b.voice.idle();
    const t1 = Date.now(); let row; while (Date.now() - t1 < 4000) { row = await callRow(v.id, 'live_t2_drop'); if (row?.status === 'beendet') break; await new Promise((r) => setTimeout(r, 30)); }
    assert.equal(row.status, 'beendet'); assert.equal(row.close_reason, 'connection_lost'); assert.equal(b.voice.activeCount(), 0);
    await tenantRepo(T.db4, v.id).routes.setStatus(v.did, 'pausiert'); await vpost(b, 'live_t2_paused', v.did); await b.voice.idle();
    const rej = fake.rest.find((x) => x.action === 'reject' && x.session === 'live_t2_paused'); assert.equal(rej.body.status_code ?? rej.body.status, 603);
  } finally { b.app.close(); await fake.close(); }
});
