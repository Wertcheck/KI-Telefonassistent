import test from 'node:test';
import assert from 'node:assert/strict';
import '../../src/js/telvo-phone.js';
const P = globalThis.TelvoPhone;

test('deutsche Schreibweisen ergeben dieselbe E.164-Nummer', () => {
  for (const n of ['0151 2345678', '+49 151 2345678', '0049 151 2345678', '+49 (0)151 2345678', '0151/2345678', '(0151) 23-45-678'])
    assert.equal(P.normalize(n).e164, '+491512345678', n);
});
test('Ablehnungen mit verständlichem Grund', () => {
  const r = (n, o) => P.normalize(n, o).reason;
  assert.equal(r(''), 'leer');
  assert.equal(r('abc'), 'zeichen');
  assert.equal(r('4915123456789'), 'format');
  assert.equal(r('0900 1234567'), 'sondernummer');
  assert.equal(r('0180 1234567'), 'sondernummer');
  assert.equal(r('+1 202 555 0100'), 'land');
  assert.equal(r('+41 79 123 45 67'), 'nicht_erlaubt');
  assert.equal(r('+49 151 1'), 'laenge');
  assert.equal(r('+49 1111111111'), 'format');
  assert.equal(r('+49 1512345678901234'), 'laenge');
});
test('weitere Länder nur bei Freigabe', () => {
  assert.equal(P.normalize('+41 79 123 45 67', { allowed: ['DE', 'CH'] }).e164, '+41791234567');
  assert.equal(P.normalize('+43 664 1234567', { allowed: ['DE', 'AT'] }).country, 'AT');
});
test('Maskierung zeigt keine vollständige Nummer', () => {
  const m = P.mask('+491512345678');
  assert.ok(!m.includes('1512345') && m.endsWith('78'));
});
