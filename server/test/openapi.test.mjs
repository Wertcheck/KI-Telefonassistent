/* OpenAPI-Vertrag (docs/openapi.json): (i) Router ↔ Dokumentation vollständig in beide Richtungen, (ii) Beispiele/Schemas gültig und echte Antworten entsprechen den Schemas,
   (iii) Fehlerantworten entsprechen dem Error-Schema. /dev/* ist ausgenommen; /assist* gehört dem Assist-Teil und wird nur geprüft, wenn der Router sie kennt. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { makeValidator } from './helpers/schema.mjs';
import { platformSuite, validModel, PW } from './helpers/platform-stack.mjs';

const doc = JSON.parse(readFileSync(new URL('../../docs/openapi.json', import.meta.url), 'utf8'));
const apiSrc = readFileSync(new URL('../api.mjs', import.meta.url), 'utf8');
const V = makeValidator(doc);
const norm = (p) => p.replace(/\{[^}]+\}/g, '{}');
const METHODS = ['get', 'put', 'post', 'patch', 'delete'];

/** Liest Routen aus api.mjs: Literale `r === '/x'` (mit Methode derselben Zeile), Regex-Vorlagen `new RegExp(`^/x/${ID}…`)` und `sub === '/y'`-Untersegmente der Assistenten-Route. */
function routerRoutes() {
  const paths = new Map();   // normalisierter Pfad → Set(Methoden) (leer = Methode unbekannt)
  const addP = (p, m) => { const k = norm(p); if (!paths.has(k)) paths.set(k, new Set()); if (m) paths.get(k).add(m); };
  const lines = apiSrc.split('\n');
  for (const line of lines) {
    const methods = [...line.matchAll(/method === '([A-Z]+)'/g)].map((m) => m[1].toLowerCase());
    for (const m of line.matchAll(/\br === '(\/[^']*)'/g)) { for (const me of (methods.length ? methods : [null])) addP(m[1], me); }
    for (const m of line.matchAll(/new RegExp\(`\^([^`]+)`\)/g)) {
      let t = m[1].replace(/\$$/, '');
      if (t.startsWith('/assistants/${ID}(/[a-z-]+)?')) {   // generische Assistenten-Route: Untersegmente stehen als sub-Literale im Code
        addP('/assistants/{id}'); continue;
      }
      const variants = [t];
      const optAlt = /\(\?:\/\(([a-z|]+)\)\)\?/.exec(t); if (optAlt) { variants.length = 0; variants.push(t.replace(optAlt[0], '')); for (const a of optAlt[1].split('|')) variants.push(t.replace(optAlt[0], '/' + a)); }
      const optId = '(?:/${ID})?'; if (t.includes(optId)) { variants.length = 0; variants.push(t.replace(optId, ''), t.replace(optId, '/${ID}')); }
      const optSeg = /\((\/[a-z-]+)\)\?/.exec(t); if (optSeg) { variants.length = 0; variants.push(t.replace(optSeg[0], ''), t.replace(optSeg[0], optSeg[1])); }
      for (const v of variants) addP(v.replace(/\$\{ID\}/g, '{id}'), methods.length === 1 ? methods[0] : null);
    }
    for (const m of line.matchAll(/sub === '(\/[a-z-]+)'(?: && num)?/g)) { const me = methods[0] || null; addP(`/assistants/{id}${m[1]}${/&& num/.test(line) ? '/{version}' : ''}`, me); }
    for (const m of line.matchAll(/\(sub === '\/pause' \|\| sub === '\/resume'\)/g)) { addP('/assistants/{id}/pause', 'post'); addP('/assistants/{id}/resume', 'post'); }
  }
  for (const k of [...paths.keys()]) if (k.startsWith('/dev/')) paths.delete(k);
  return paths;
}
const ownedByAssist = (p) => p === '/assist' || p.startsWith('/assist/');

test('OpenAPI: gültige Struktur, Sicherheitsschemata, Rollen je Operation', () => {
  assert.equal(doc.openapi, '3.1.0');
  assert.ok(doc.components.securitySchemes.cookie && doc.components.securitySchemes.bearer);
  assert.equal(doc.paths['/auth/login'].post.security.length, 0);
  assert.ok(doc.paths['/assistants/{id}/draft'].put.parameters.some((p) => p.name === 'If-Match' || p.$ref?.endsWith('/IfMatch')));
  for (const [p, ops] of Object.entries(doc.paths)) for (const [m, o] of Object.entries(ops)) {
    assert.ok(METHODS.includes(m), `${m} ${p}`); assert.ok(o.summary && o.responses, `${m} ${p}`);
    if (ownedByAssist(p)) continue;
    assert.ok(Array.isArray(o['x-roles']), `x-roles fehlt: ${m} ${p}`);
    if (o.security?.length === 0) assert.deepEqual(o['x-roles'], [], `öffentliche Operation ohne Rollen: ${m} ${p}`);
    const needsErr = o.security?.length ? [401] : [];
    for (const c of needsErr) assert.ok(o.responses[c], `${m} ${p}: Antwort ${c} fehlt`);
  }
  for (const n of ['Error', 'User', 'Device', 'Assistant', 'AssistantConfig', 'Call', 'PhoneRoute', 'Plan', 'Subscription', 'Invoice', 'ProvisioningJob', 'Document', 'AuditEntry', 'Change']) assert.ok(doc.components.schemas[n], `Schema ${n}`);
});

test('OpenAPI ↔ Router: jede Router-Route ist dokumentiert und umgekehrt', () => {
  const routes = routerRoutes();
  const docPaths = new Map(); for (const [p, ops] of Object.entries(doc.paths)) docPaths.set(norm(p), new Set(Object.keys(ops)));
  assert.ok(routes.size > 40, `Router-Parser findet zu wenige Routen (${routes.size})`);
  const missing = [], wrongMethod = [];
  for (const [p, ms] of routes) {
    if (ownedByAssist(p)) continue;
    if (!docPaths.has(p)) { missing.push(p); continue; }
    for (const m of ms) if (!docPaths.get(p).has(m)) wrongMethod.push(`${m} ${p}`);
  }
  assert.deepEqual(missing, [], 'Router-Pfade ohne Dokumentation: ' + missing.join(', '));
  assert.deepEqual(wrongMethod, [], 'Router-Methoden ohne Dokumentation: ' + wrongMethod.join(', '));
  const extra = [...docPaths.keys()].filter((p) => !routes.has(p) && !p.startsWith('/dev/') && !ownedByAssist(p));
  assert.deepEqual(extra, [], 'dokumentiert, aber nicht im Router: ' + extra.join(', '));
});

test('OpenAPI: Beispiele und Schemas sind in sich gültig (Beispiel gegen eigenes Schema, $ref auflösbar)', () => {
  for (const [n, s] of Object.entries(doc.components.schemas)) { if (s.example !== undefined) assert.deepEqual(V.validate(s, s.example), [], `Beispiel von ${n}`); }
  const walk = (o, path) => { if (Array.isArray(o)) o.forEach((x, i) => walk(x, `${path}[${i}]`)); else if (o && typeof o === 'object') { if (typeof o.$ref === 'string') assert.doesNotThrow(() => V.deref(o), `$ref ${o.$ref} bei ${path}`); for (const [k, v] of Object.entries(o)) walk(v, `${path}.${k}`); } };
  walk(doc, '$');
  assert.ok(V.validate(doc.components.schemas.Error, { error: 'x', message: 'y', requestId: 'z' }).length === 0 && V.validate(doc.components.schemas.Error, { error: 'x' }).length > 0, 'Validator erkennt Verstöße');
  assert.ok(V.validate({ type: 'object', properties: { a: { type: ['integer', 'null'] } }, required: ['a'] }, { a: 'x' }).length > 0);
});

const P = await platformSuite(); const { skip } = P;
test.after(() => P.done());

test('OpenAPI: jede dokumentierte Operation wird vom Router bedient (Probe mit angemeldetem Inhaber)', { skip }, async () => {
  const S = await P.stack(); const u = await S.user('oa1@example.test');
  const FAKE = '00000000-0000-4000-8000-0000000000f1';
  const SKIP = new Set(['/auth/logout', '/auth/device/logout', '/auth/devices/revoke-others']);
  const COND = new Set(['/webhooks/payments', '/webhooks/telephony', '/webhooks/mail']);   // 404 bei nicht konfiguriertem Treiber/Geheimnis ist dort die dokumentierte Antwort
  const dead = [];
  for (const [p, ops] of Object.entries(doc.paths)) {
    if (p.startsWith('/dev/') || ownedByAssist(p) || SKIP.has(p) || COND.has(p)) continue;
    for (const m of Object.keys(ops)) {
      const path = p.replace('{id}', u.a).replace('{docId}', FAKE).replace('{userId}', FAKE).replace('{version}', '1');
      if (p === '/auth/devices/{id}') continue;
      const r = await u.c.call(m.toUpperCase(), path, ['post', 'put', 'patch'].includes(m) ? {} : undefined);
      if (r.status === 404 && r.body?.error === 'nicht_gefunden' && r.body?.message === 'Nicht gefunden.') dead.push(`${m} ${p}`);
      if (r.status >= 500) dead.push(`${m} ${p} → ${r.status}`);
    }
  }
  assert.deepEqual(dead, [], 'dokumentiert, aber vom Router nicht bedient: ' + dead.join(', '));
});

test('OpenAPI: echte Antworten entsprechen den Schemas (Kernendpunkte) und alle Fehlerantworten dem Error-Schema', { skip }, async () => {
  const S = await P.stack(); const u = await S.user('oa2@example.test'); const other = await S.user('oa2b@example.test');
  const problems = [];
  const errorsSeen = [];
  const find = (method, path) => { const key = Object.keys(doc.paths).find((k) => norm(k).split('/').length === path.split('/').length && new RegExp('^' + norm(k).replace(/\{\}/g, '[^/]+') + '$').test(path)); return key ? doc.paths[key][method.toLowerCase()] : null; };
  const chk = (label, method, specPath, r) => {
    const op = find(method, specPath.split('?')[0]); if (!op) { problems.push(`${label}: Operation nicht im Vertrag`); return; }
    const spec = op.responses[r.status] || op.responses[`${String(r.status)[0]}XX`];
    if (!spec) { problems.push(`${label}: Status ${r.status} nicht dokumentiert`); return; }
    const resp = V.deref(spec); const ct = resp.content?.['application/json']; if (r.status >= 400 && r.body) errorsSeen.push([label, r.body]);
    if (r.status === 304 || !ct || !r.body) return;
    for (const e of V.validate(ct.schema, r.body)) problems.push(`${label}: ${e}`);
  };
  const g = async (label, c, method, p, body, h) => { const r = await c.call(method, p, body, h); chk(label, method, p, r); return r; };
  await P.ready(u); await u.c.post(`/assistants/${u.a}/publish`, {}); await u.c.post('/billing/subscription', { planId: 'starter' });
  await u.c.put(`/assistants/${u.a}/draft`, { model: validModel('Neu') });   // nach dem Veröffentlichen existiert kein Entwurf: neu anlegen
  const dev = await S.deviceLogin('oa2@example.test', { totp: S.code(u.secret) }); chk('device/login', 'POST', '/auth/device/login', dev.r);
  const rf = await g('token/refresh', S.client(), 'POST', '/auth/token/refresh', { refreshToken: dev.body.refreshToken });
  dev.c.setBearer(rf.body.accessToken);
  await g('meta', S.client(), 'GET', '/meta'); await g('plans', S.client(), 'GET', '/plans'); await g('openapi', S.client(), 'GET', '/openapi.json');
  for (const c of [u.c, dev.c]) {
    await g('me', c, 'GET', '/me'); await g('me/sessions', c, 'GET', '/me/sessions'); await g('devices', c, 'GET', '/auth/devices');
    await g('assistants', c, 'GET', '/assistants'); await g('assistant', c, 'GET', `/assistants/${u.a}`); await g('draft', c, 'GET', `/assistants/${u.a}/draft`);
    await g('subscription', c, 'GET', '/billing/subscription'); await g('invoices', c, 'GET', '/billing/invoices'); await g('audit', c, 'GET', '/audit'); await g('team', c, 'GET', '/team/members');
    await g('documents', c, 'GET', `/assistants/${u.a}/documents`); await g('onboarding', c, 'GET', `/assistants/${u.a}/onboarding`);
    await g('sync', c, 'GET', '/sync/changes'); await g('sync0', c, 'GET', '/sync/changes?since=0'); await g('events', c, 'GET', '/notifications/events');
  }
  const d = (await u.c.get(`/assistants/${u.a}/draft`)); const put = await g('draft put', u.c, 'PUT', `/assistants/${u.a}/draft`, { model: validModel('Schema') }, { 'if-match': `"${d.body.draft.rev}"` });
  assert.equal(put.status, 200);
  await g('assistants post', u.c, 'POST', '/assistants', { name: 'Zweiter' });
  // Fehlerfälle (jede Antwort muss dem Error-Schema genügen)
  await g('401', S.client(), 'GET', '/me'); await g('401 bearer', (() => { const c = S.client(); c.setBearer('tvo_at_unbekannt'); return c; })(), 'GET', '/me');
  await g('403 rolle', other.c, 'GET', `/audit`, undefined, { 'x-tenant-id': u.tenantId }); await g('403 origin', u.c, 'POST', `/assistants/${u.a}/pause`, {}, { origin: 'http://boese.test' });
  await g('404', u.c, 'GET', '/assistants/00000000-0000-4000-8000-0000000000f1'); await g('404 fremd', other.c, 'GET', `/assistants/${u.a}`);
  await g('412', u.c, 'PUT', `/assistants/${u.a}/draft`, { model: validModel('X') }, { 'if-match': '"1"' }); await g('428', u.c, 'PUT', `/assistants/${u.a}/draft`, { model: validModel('X') });
  await g('422', S.client(), 'POST', '/auth/register', { email: 'kaputt', password: 'x' }); await g('422 feed', u.c, 'GET', '/sync/changes?since=abc');
  await g('400 key', u.c, 'POST', '/assistants', { name: 'x' }, { 'idempotency-key': 'k' });
  await g('409 kein_geraet', u.c, 'PUT', '/devices/push-token', { platform: 'apns', token: 'a'.repeat(40) });
  await g('401 refresh', S.client(), 'POST', '/auth/token/refresh', { refreshToken: 'tvo_rt_unbekannt' });
  assert.deepEqual(problems, [], problems.join('\n'));
  // (iii) JEDE gesehene Fehlerantwort: Error-Schema + requestId
  assert.ok(errorsSeen.length >= 10);
  for (const [label, b] of errorsSeen) { assert.deepEqual(V.validate(doc.components.schemas.Error, b), [], label); assert.ok(b.requestId, `requestId fehlt: ${label}`); }
  void PW;
});
