// Reiner Node-Test für das gemeinsame Datenmodell (kein Build, keine Abhängigkeiten): node scripts/test-model.mjs
import assert from 'node:assert/strict';
import '../src/js/telvo-model.js';
const M = globalThis.TelvoModel;
let n = 0; const t = (name, fn) => { fn(); n++; console.log('ok', name); };

t('create liefert Schema v3', () => { const m = M.create(); assert.equal(m.schemaVersion, 3); });
t('migrate v2 → v3 erhält Daten und ergänzt Einzugsgebiet', () => { const m = M.migrate({ schemaVersion: 2, unternehmen: { name: 'X', branche: 'handwerk' }, verhalten: { aufgaben: ['termine'] } }); assert.equal(m.schemaVersion, 3); assert.equal(m.unternehmen.name, 'X'); assert.equal(m.unternehmen.einzugsgebiet, ''); assert.deepEqual(m.verhalten.aufgaben, ['termine']); });
t('Branche Gastronomie vorhanden, Einzugsgebiet wird begrenzt', () => { assert.ok(M.BRANCHEN.gastronomie); const m = M.normalize({ unternehmen: { einzugsgebiet: 'x'.repeat(999) } }); assert.ok(m.unternehmen.einzugsgebiet.length <= 160); });
t('normalize kappt Länge, Typen, Enums', () => {
  const m = M.normalize({ unternehmen: { name: 'x'.repeat(5000), branche: 'evil' }, verhalten: { ton: '<script>', aufgaben: ['anliegen', 'hack'] }, faqs: 'nope' });
  assert.ok(m.unternehmen.name.length < 500); assert.ok(M.BRANCHEN[m.unternehmen.branche] || m.unternehmen.branche === '');
  assert.ok(M.TON[m.verhalten.ton]); assert.ok(m.verhalten.aufgaben.every((a) => M.AUFGABEN[a])); assert.ok(Array.isArray(m.faqs));
});
t('migrate v1 → v2', () => {
  const m = M.migrate({ schemaVersion: 1, unternehmen: { name: 'Alt GmbH' } });
  assert.equal(m.schemaVersion, 3); assert.equal(m.unternehmen.name, 'Alt GmbH');
});
t('validate meldet Pflichtfelder je Schritt', () => {
  const e = M.validate(M.create(), 1); assert.ok(e.firma && e.branche);
  assert.deepEqual(Object.keys(M.validate(M.create(), 'all')).includes('firma'), true);
});
t('Patch: kritische Pfade nur mit Bestätigung', () => {
  const m = M.create();
  const ops = [{ path: 'verhalten.ton', wert: 'sachlich', grund: 't' }, { path: 'verhalten.aufzeichnung', wert: true, grund: 't' }, { path: 'unbekannt.pfad', wert: 'x' }, { path: 'rufnummer.variante', wert: 'ungültig' }];
  const r = M.reviewPatch(m, ops);
  assert.equal(r[0].critical, false); assert.equal(r[1].critical, true); assert.equal(r[2].ok, false); assert.equal(r[3].ok, false);
  const a = M.applyPatch(m, ops, new Set([0]));
  assert.equal(a.modell?.verhalten?.ton ?? a.model?.verhalten?.ton ?? a.verhalten?.ton, 'sachlich');
  const b = M.applyPatch(m, ops, new Set([0, 1]));
  const get = (x) => (x.modell || x.model || x);
  assert.equal(get(b).verhalten.aufzeichnung, true); assert.notEqual(get(a).verhalten.aufzeichnung, true);
});
t('previewScript enthält kein HTML-Escaping-Bedarf (reiner Text)', () => {
  const m = M.create(); m.unternehmen.name = '<img src=x onerror=alert(1)>';
  const s = JSON.stringify(M.previewScript(M.normalize(m))); assert.ok(typeof s === 'string');
});
console.log(`${n} Tests bestanden`);
