/* Testhilfen für Telvo Assist: lokaler Fake-OpenAI-Server (Responses API inkl. SSE, Tool-Calls, 429/5xx/Timeout) und ein vollständiger API-Stack mit echter Datenbank.
   Es findet NIE ein Aufruf gegen einen echten OpenAI-Host statt: Basis-URL ist immer 127.0.0.1. */
import http from 'node:http';
import assert from 'node:assert/strict';
import { loadConfig } from '../../config.mjs';
import { createApp } from '../../app.mjs';
import { createMockProvider } from '../../providers/mock.mjs';
import { createAccounts } from '../../accounts.mjs';
import { totpAt } from '../../core/security.mjs';
import { TelvoModel } from '../../core/model.mjs';

export const ORIGIN = 'http://portal.test', PW = 'Sehr-geheim-2026!';
export const KEY = 'sk-test-ABCDEFGHIJKLMNOP1234567890';

export const answer = (o = {}) => ({ antwort: 'Das ist eine Testantwort.', unsicher: false, folgefragen: [], quellen: [], ...o });
export const usage = (i = 100, o = 20, c = 10) => ({ input_tokens: i, output_tokens: o, input_tokens_details: { cached_tokens: c } });
export const msgResponse = (ans, u = usage()) => ({ id: 'resp_1', model: 'test-model-1', status: 'completed', output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: typeof ans === 'string' ? ans : JSON.stringify(ans) }] }], usage: u });
export const toolResponse = (name, args, callId = 'call_1', u = usage()) => ({ id: 'resp_t', model: 'test-model-1', status: 'completed', output: [{ type: 'function_call', call_id: callId, name, arguments: typeof args === 'string' ? args : JSON.stringify(args) }], usage: u });

/** Fake-OpenAI. `queue`: Einträge = Antwort-Objekt | { status, headers? } | { hang: true } | Funktion(body) → eines davon. Ohne Eintrag: Standardantwort aus `fallback`. */
export async function fakeOpenAI() {
  const state = { requests: [], queue: [], fallback: () => msgResponse(answer()) };
  const server = http.createServer((req, res) => {
    const chunks = []; req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      let body = null; try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { /* leer */ }
      state.requests.push({ method: req.method, url: req.url, headers: req.headers, body });
      let item = state.queue.length ? state.queue.shift() : state.fallback;
      if (typeof item === 'function') item = item(body);
      if (item?.hang) return; // antwortet nie → Timeout
      if (item?.httpStatus) { res.writeHead(item.httpStatus, { 'content-type': 'application/json', ...(item.headers || {}) }); return res.end(JSON.stringify({ error: { message: 'x', code: 'x' } })); }
      if (req.url !== '/v1/responses' || req.method !== 'POST') { res.writeHead(404); return res.end('{}'); }
      if (!body?.stream) { res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify(item)); }
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      const ev = (o) => res.write(`event: ${o.type}\ndata: ${JSON.stringify(o)}\n\n`);
      ev({ type: 'response.created', response: { id: item.id } });
      if (item.streamFail) { ev({ type: 'response.output_text.delta', delta: '{"antwort":"Teil' }); ev({ type: 'response.failed', response: { error: { message: 'x' } } }); return res.end(); }
      for (const it of item.output) {
        if (it.type === 'message') { const t = it.content[0].text; for (let i = 0; i < t.length; i += 7) ev({ type: 'response.output_text.delta', delta: t.slice(i, i + 7) }); }
        ev({ type: 'response.output_item.done', item: it });
      }
      ev({ type: 'response.completed', response: item });
      res.end();
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { url: `http://127.0.0.1:${server.address().port}`, state, queue: state.queue, requests: state.requests, close: () => new Promise((r) => { server.closeAllConnections?.(); server.close(r); }) };
}

export const validModel = (name = 'Muster Praxis', branche = 'praxis') => {
  const m = TelvoModel.create(); m.unternehmen = { ...m.unternehmen, name, branche, ansprechpartner: 'Erika Muster', email: 'e@muster.test' };
  m.leistungen = 'Physiotherapie'; m.verhalten.begruessung = 'Guten Tag'; m.rufnummer = { variante: 'neu', bestehendeNummer: '' }; return m;
};

/** Vollständiger Stack (HTTP-API + Datenbank). env überschreibt die Konfiguration (z. B. Assist-Provider, Limits). */
export async function assistStack(T, env = {}, { openai = null, logger = null } = {}) {
  const silent = logger || { info() {}, warn() {}, error() {} };
  const config = loadConfig({ TELVO_ALLOWED_ORIGINS: ORIGIN, TELVO_ACCOUNT_LIMIT_SCALE: '1000', TELVO_ACCOUNT_MIN_MS: '0', TELVO_DEV_OPERATOR: '1',
    ...(openai ? { TELVO_ASSIST_PROVIDER: 'openai', OPENAI_API_KEY: KEY, OPENAI_ASSIST_MODEL: 'test-model-1', OPENAI_BASE_URL: openai.url } : { TELVO_ASSIST_PROVIDER: 'fake' }), ...env });
  const acc = createAccounts({ config, db: T.db4, operatorDb: T.dbOp, provisionerDb: T.dbProv, logger: silent });
  const app = createApp({ config, provider: createMockProvider(), logger: silent, api: acc.handle });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${app.server.address().port}/api/v1`;
  const client = () => {
    let cookie = '';
    const call = async (method, path, body, headers = {}) => {
      const r = await fetch(base + path, { method, headers: { ...(body !== undefined ? { 'content-type': 'application/json' } : {}), origin: ORIGIN, ...(cookie ? { cookie } : {}), ...headers }, body: body !== undefined ? JSON.stringify(body) : undefined });
      const sc = r.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0].endsWith('=') ? '' : sc.split(';')[0];
      const text = await r.text(); let json = null; try { json = JSON.parse(text); } catch { /* kein JSON */ }
      return { status: r.status, body: json, text, headers: r.headers };
    };
    /** SSE lesen: liefert { status, events:[{event,data}] } (bei JSON-Fehlern: body). */
    const sse = async (path, body, headers = {}) => {
      const r = await fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'text/event-stream', origin: ORIGIN, ...(cookie ? { cookie } : {}), ...headers }, body: JSON.stringify(body) });
      const text = await r.text(); const ct = r.headers.get('content-type') || '';
      if (!ct.startsWith('text/event-stream')) { let j = null; try { j = JSON.parse(text); } catch { /* */ } return { status: r.status, body: j, events: [] }; }
      const events = text.split('\n\n').filter(Boolean).map((blk) => ({ event: /^event: (.*)$/m.exec(blk)[1], data: JSON.parse(/^data: (.*)$/m.exec(blk)[1]) }));
      return { status: r.status, events, ct };
    };
    return { call, sse, get: (p, h) => call('GET', p, undefined, h), post: (p, b = {}, h) => call('POST', p, b, h), put: (p, b, h) => call('PUT', p, b, h), del: (p, h) => call('DELETE', p, undefined, h), setCookie: (c) => { cookie = c; } };
  };
  const tokenFrom = async (to, tpl) => { const m = (await acc.notify.outbox({ to, reveal: true })).find((x) => x.template === tpl); return /token=([^\s&]+)/.exec(m.body_text)[1]; };
  async function user(email, { model } = {}) {
    const c = client();
    assert.equal((await c.post('/auth/register', { email, password: PW, name: 'Test', company: 'Firma ' + email.split('@')[0], acceptTerms: true })).status, 202);
    assert.equal((await client().post('/auth/verify-email', { token: await tokenFrom(email, 'verify_email') })).status, 200);
    assert.equal((await c.post('/auth/login', { email, password: PW })).status, 200);
    const s = await c.post('/me/mfa/setup'); assert.equal((await c.post('/me/mfa/enable', { code: totpAt(s.body.secret, Math.floor(Date.now() / 30000)) })).status, 200);
    const me = (await c.get('/me')).body; const a = (await c.get('/assistants')).body.assistants[0].id;
    if (model !== false) { const d = (await c.get(`/assistants/${a}`)).body.draft; assert.equal((await c.put(`/assistants/${a}/draft`, { model: model || validModel() }, { 'if-match': `"${d.rev}"` })).status, 200); }
    return { c, email, tenantId: me.memberships[0].tenantId, a, userId: me.user.id };
  }
  const draft = async (u) => (await u.c.get(`/assistants/${u.a}`)).body.draft;
  const s = { acc, base, client, user, draft, config, close: async () => { app.close(); } };
  return s;
}
