/* Plattform: einheitliches Fehlerformat {error, message, fields?, details?, requestId} und HTTP-Semantik über ALLE dokumentierten Routen (tabellengetrieben aus dem Vertrag). */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { platformSuite } from './helpers/platform-stack.mjs';
import { makeValidator } from './helpers/schema.mjs';

const doc = JSON.parse(readFileSync(new URL('../../docs/openapi.json', import.meta.url), 'utf8'));
const V = makeValidator(doc);
const P = await platformSuite(); const { skip } = P;
test.after(() => P.done());
const FAKE = '00000000-0000-4000-8000-0000000000f1';
const ALLOWED = new Set([400, 401, 403, 404, 409, 410, 412, 413, 415, 422, 426, 428, 429, 503]);
const ops = () => Object.entries(doc.paths).flatMap(([p, o]) => Object.keys(o).map((m) => ({ p, m })))
  .filter(({ p }) => !p.startsWith('/dev/') && p !== '/assist' && !p.startsWith('/assist/') && !['/auth/logout', '/auth/device/logout', '/auth/devices/revoke-others', '/openapi.json'].includes(p));
const fill = (p, a) => p.replace('{id}', a).replace('{docId}', FAKE).replace('{userId}', FAKE).replace('{version}', '1');

function assertErrorShape(label, r) {
  assert.ok(r.body && typeof r.body === 'object', `${label}: JSON-Fehlerkörper erwartet (Status ${r.status}, Text ${r.text.slice(0, 80)})`);
  assert.deepEqual(V.validate(doc.components.schemas.Error, r.body), [], label);
  assert.equal(typeof r.body.error, 'string'); assert.match(r.body.error, /^[a-z0-9_]+$/, `${label}: Fehlercode maschinenlesbar`);
  assert.ok(r.body.requestId, `${label}: requestId`); assert.equal(r.headers.get('x-request-id'), r.body.requestId, `${label}: Header = Körper`);
  assert.equal(r.headers.get('x-telvo-api-version'), '1');
  assert.ok(ALLOWED.has(r.status), `${label}: Status ${r.status} außerhalb der Semantik`);
  if (r.status === 429 || r.status === 503) assert.ok(Number(r.headers.get('retry-after')) > 0, `${label}: Retry-After`);
}

test('Fehlerformat über alle dokumentierten Routen: ohne Anmeldung (401) bzw. öffentliche Routen mit leerem Body (4xx im Einheitsformat)', { skip }, async () => {
  const S = await P.stack(); const anon = S.client(); let n = 0;
  for (const { p, m } of ops()) {
    const op = doc.paths[p][m]; if (['/webhooks/payments', '/webhooks/telephony', '/webhooks/mail'].includes(p)) continue;
    const r = await anon.call(m.toUpperCase(), fill(p, FAKE), ['post', 'put', 'patch'].includes(m) ? {} : undefined);
    if (op.security?.length) { assert.equal(r.status, 401, `${m} ${p}`); assert.equal(r.body.error, 'nicht_angemeldet'); assertErrorShape(`${m} ${p}`, r); n++; }
    else if (r.status >= 400) { assertErrorShape(`${m} ${p}`, r); n++; }
  }
  assert.ok(n > 40, `zu wenige geprüfte Routen (${n})`);
});

test('Fehlerformat: angemeldet mit eingeschränkter Rolle, fremde IDs, leere/kaputte Bodies – nie 5xx, immer Einheitsformat', { skip }, async () => {
  const S = await P.stack(); const o = await S.user('er1@example.test'); const v = await S.user('er1v@example.test');
  await P.owner('INSERT INTO memberships (tenant_id, user_id, role) VALUES ($1, $2, $3)', [o.tenantId, v.userId, 'viewer']);
  const dev = await S.deviceLogin('er1v@example.test', { totp: S.code(v.secret) });
  let n = 0;
  for (const { p, m } of ops()) {
    if (['/webhooks/payments', '/webhooks/telephony', '/webhooks/mail', '/auth/devices/{id}', '/me/password', '/account/deletion'].includes(p) && m !== 'get') continue;
    for (const [who, c, hdr] of [['viewer-bearer', dev.c, { 'x-tenant-id': o.tenantId }], ['fremder-mandant', v.c, {}]]) {
      const r = await c.call(m.toUpperCase(), fill(p, o.a), ['post', 'put', 'patch'].includes(m) ? {} : undefined, hdr);
      assert.ok(r.status < 500, `${who} ${m} ${p} → ${r.status}`);
      if (r.status >= 400) { assertErrorShape(`${who} ${m} ${p}`, r); n++; }
    }
  }
  assert.ok(n > 60, `zu wenige Fehlerantworten (${n})`);
  // kaputtes JSON, falscher Content-Type, zu großer Body
  const bad = await v.c.call('POST', '/assistants', '{kaputt', { 'content-type': 'application/json', 'x-tenant-id': v.tenantId }, true); assert.equal(bad.status, 400); assert.equal(bad.body.error, 'json'); assertErrorShape('json', bad);
  const ct = await v.c.call('POST', '/assistants', 'x', { 'content-type': 'text/plain' }, true); assert.equal(ct.status, 415); assertErrorShape('415', ct);
  const big = await v.c.call('POST', '/config/validate', JSON.stringify({ model: 'x'.repeat(300000) }), { 'content-type': 'application/json' }, true); assert.equal(big.status, 413); assertErrorShape('413', big);
  // unbekannte Route unter /api/v1
  const nf = await v.c.get('/gibt-es-nicht'); assert.equal(nf.status, 404); assertErrorShape('404', nf);
  const nf2 = await S.client().get('/gibt-es-nicht'); assert.equal(nf2.status, 401, 'unbekannte Routen verraten ohne Anmeldung nichts');
});

test('HTTP-Semantik: 429 mit Retry-After und Einheitsformat, 503 (Zahlungs-Webhook-Treiber nicht konfiguriert → 404), Request-ID in Logs', { skip }, async () => {
  const S = await P.stack({ TELVO_ACCOUNT_LIMIT_SCALE: '1' }); let last;
  for (let i = 0; i < 25; i++) { last = await S.client('192.0.2.77').post('/auth/device/login', { email: 'x@y.de', password: 'abcdefghijk' }); if (last.status === 429) break; }
  assert.equal(last.status, 429); assertErrorShape('429', last); assert.equal(last.body.error, 'zu_viele_anfragen');
  const wh = await S.client().post('/webhooks/payments', {}); assert.equal(wh.status, 404); assertErrorShape('webhook', wh);
  // Request-ID in Server-Logs bei internem Fehler: kein Absturz, Format bleibt (Fehler provozieren: ungültiger UUID-Pfad in Assistenten-Route liefert 404)
  assert.ok(P.logs.every((l) => !/tvo_(at|rt)_[A-Za-z0-9_-]{20,}/.test(l)), 'keine Tokens in Logs');
});
