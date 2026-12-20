import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const doc = JSON.parse(readFileSync(new URL('../../docs/openapi.json', import.meta.url), 'utf8'));
const api = readFileSync(new URL('../api.mjs', import.meta.url), 'utf8');
test('OpenAPI-Vertrag: gültige Struktur, jede dokumentierte Route existiert im Router', () => {
  assert.equal(doc.openapi, '3.1.0');
  for (const [p, ops] of Object.entries(doc.paths)) for (const [m, o] of Object.entries(ops)) {
    assert.ok(o.summary && o.responses, `${m} ${p}`);
    const lit = p.replace(/\{[A-Za-z]+\}/g, '').replace(/\/$/, '');
    const key = lit.split('/').filter(Boolean).pop();
    assert.ok(api.includes(`'${lit}'`) || api.includes(`'/${key}'`) || api.includes(`${key}'`) || (p.includes('{') && api.includes(`${lit.split('/').slice(0, -1).join('/')}/`) && api.includes(key)), `Route ${p} im Router`);
  }
});
test('Vertrag benennt Pflicht-Sicherheitsangaben', () => {
  assert.ok(doc.components.securitySchemes.cookie && doc.components.securitySchemes.bearer);
  assert.equal(doc.paths['/auth/login'].post.security.length, 0);
  assert.ok(doc.paths['/assistants/{id}/draft'].put.parameters.some((p) => p.name === 'If-Match'));
});
