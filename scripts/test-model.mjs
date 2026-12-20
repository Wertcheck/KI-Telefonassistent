// Reiner Node-Test für das gemeinsame Datenmodell (kein Build, keine Abhängigkeiten): node scripts/test-model.mjs
import assert from 'node:assert/strict';
import '../src/js/telvo-model.js';
const M = globalThis.TelvoModel;
let n = 0; const t = (name, fn) => { fn(); n++; console.log('ok', name); };

t('create liefert Schema v4', () => { const m = M.create(); assert.equal(m.schemaVersion, 4); });
t('migrate v2 → v4 erhält Daten und ergänzt Einzugsgebiet', () => { const m = M.migrate({ schemaVersion: 2, unternehmen: { name: 'X', branche: 'handwerk' }, verhalten: { aufgaben: ['termine'] } }); assert.equal(m.schemaVersion, 4); assert.equal(m.unternehmen.name, 'X'); assert.equal(m.unternehmen.einzugsgebiet, ''); assert.deepEqual(m.verhalten.aufgaben, ['termine']); });
t('Branche Gastronomie vorhanden, Einzugsgebiet wird begrenzt', () => { assert.ok(M.BRANCHEN.gastronomie); const m = M.normalize({ unternehmen: { einzugsgebiet: 'x'.repeat(999) } }); assert.ok(m.unternehmen.einzugsgebiet.length <= 160); });
t('normalize kappt Länge, Typen, Enums', () => {
  const m = M.normalize({ unternehmen: { name: 'x'.repeat(5000), branche: 'evil' }, verhalten: { ton: '<script>', aufgaben: ['anliegen', 'hack'] }, faqs: 'nope' });
  assert.ok(m.unternehmen.name.length < 500); assert.ok(M.BRANCHEN[m.unternehmen.branche] || m.unternehmen.branche === '');
  assert.ok(M.TON[m.verhalten.ton]); assert.ok(m.verhalten.aufgaben.every((a) => M.AUFGABEN[a])); assert.ok(Array.isArray(m.faqs));
});
t('migrate v1 → v2', () => {
  const m = M.migrate({ schemaVersion: 1, unternehmen: { name: 'Alt GmbH' } });
  assert.equal(m.schemaVersion, 4); assert.equal(m.unternehmen.name, 'Alt GmbH');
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
/* ---------- Schema v4 ---------- */
const v3 = () => ({ schemaVersion: 3, unternehmen: { name: 'Alt GmbH', branche: 'handwerk', ansprechpartner: 'A', email: 'a@b.de' }, leistungen: 'Heizung', faqs: [{ frage: 'F?', antwort: 'A.' }], verhalten: { begruessung: 'Hallo', ton: 'sachlich', anrede: 'du', aufgaben: ['termine'], eskalation: { modus: 'mail', ziel: 'x@y.de' }, aufzeichnung: true }, rufnummer: { variante: 'neu', bestehendeNummer: '' } });
t('v4: v3-Daten laden unverändert, neue Felder erhalten Standardwerte', () => {
  const m = M.migrate(v3()); assert.equal(m.schemaVersion, 4); assert.equal(m.verhalten.begruessung, 'Hallo'); assert.equal(m.verhalten.ton, 'sachlich'); assert.equal(m.verhalten.anrede, 'du'); assert.deepEqual(m.verhalten.eskalation, { modus: 'mail', ziel: 'x@y.de' }); assert.equal(m.verhalten.aufzeichnung, true);
  assert.equal(m.verhalten.verabschiedung, ''); assert.deepEqual(m.verhalten.regeln, { konflikt: [], rueckruf: { modus: 'auf_wunsch', fenster: '', hinweis: '' }, ablaeufe: [] });
  assert.deepEqual(M.validate(m, 'all'), {}, 'ein vollständiges v3-Modell bleibt gültig');
  assert.deepEqual(M.normalize(M.normalize(m)), m, 'idempotent');
});
t('v4: Felder werden validiert, begrenzt und von Steuerzeichen befreit', () => {
  const m = M.normalize({ verhalten: { verabschiedung: 'Tschüss\u0000\u0007\nZeile2' + 'x'.repeat(900), regeln: {
    konflikt: [{ situation: 'Aggressiver Anrufer\n\u202e', reaktion: 'ruhig bleiben', eskalieren: 'ja' }, { situation: '', reaktion: 'x' }, ...Array.from({ length: 30 }, (_, i) => ({ situation: 's' + i, reaktion: 'r', eskalieren: true }))],
    rueckruf: { modus: 'evil', fenster: 'f'.repeat(999), hinweis: 'h'.repeat(999) },
    ablaeufe: [{ name: 'Terminvergabe', schritte: ['Name', '', 'Wunschzeit', ...Array.from({ length: 30 }, (_, i) => 's' + i)] }, { name: '', schritte: ['x'] }, 'kaputt', ...Array.from({ length: 20 }, (_, i) => ({ name: 'A' + i, schritte: ['x'] }))] } } });
  const v = m.verhalten; assert.ok(v.verabschiedung.length <= 400); assert.ok(!/[\u0000-\u001f]/.test(v.verabschiedung)); assert.ok(v.verabschiedung.startsWith('Tschüss Zeile2'));
  assert.equal(v.regeln.konflikt.length, M.LIMITS.konflikt); assert.equal(v.regeln.konflikt[0].eskalieren, false, 'nur echtes true zählt'); assert.equal(v.regeln.konflikt[0].situation, 'Aggressiver Anrufer'); assert.ok(v.regeln.konflikt.every((k) => k.situation));
  assert.equal(v.regeln.rueckruf.modus, 'auf_wunsch'); assert.ok(v.regeln.rueckruf.fenster.length <= 160); assert.ok(v.regeln.rueckruf.hinweis.length <= 400);
  assert.equal(v.regeln.ablaeufe.length, M.LIMITS.ablaeufe); assert.deepEqual(v.regeln.ablaeufe[0].schritte.slice(0, 2), ['Name', 'Wunschzeit']); assert.ok(v.regeln.ablaeufe[0].schritte.length <= M.LIMITS.schritte); assert.ok(v.regeln.ablaeufe.every((a) => a.name));
  assert.doesNotThrow(() => M.normalize({ verhalten: { regeln: 'x' } })); assert.doesNotThrow(() => M.normalize({ verhalten: { regeln: { konflikt: 'x', rueckruf: 5, ablaeufe: { a: 1 } } } }));
});
t('v4: validate verlangt Reaktion bzw. Eskalation und mindestens einen Schritt je Eintrag', () => {
  const base = M.migrate(v3()); base.verhalten.regeln.konflikt = [{ situation: 'Beschwerde', reaktion: '', eskalieren: false }, { situation: 'Notfall', reaktion: '', eskalieren: true }]; base.verhalten.regeln.ablaeufe = [{ name: 'Termin', schritte: [] }];
  const e = M.validate(base, 'all'); assert.ok(e.konflikt_0 && !e.konflikt_1 && e.ablauf_0);
  base.verhalten.regeln.konflikt[0].reaktion = 'Entschuldigen'; base.verhalten.regeln.ablaeufe[0].schritte = ['Name erfragen']; assert.deepEqual(M.validate(base, 'all'), {});
});
t('v4: Patch-Pfade – kritische Pfade (Rückrufmodus, Konflikt mit Eskalation) brauchen Bestätigung, Rest nicht', () => {
  const m = M.migrate(v3());
  const ops = [{ path: 'verhalten.verabschiedung', wert: 'Schönen Tag!' }, { path: 'verhalten.regeln.konflikt', wert: [{ situation: 'Beschwerde', reaktion: 'Ruhig bleiben', eskalieren: false }] }, { path: 'verhalten.regeln.konflikt', wert: [{ situation: 'Drohung', reaktion: '', eskalieren: true }] },
    { path: 'verhalten.regeln.rueckruf.modus', wert: 'immer' }, { path: 'verhalten.regeln.rueckruf.fenster', wert: 'werktags 9–12 Uhr' }, { path: 'verhalten.regeln.ablaeufe', wert: [{ name: 'Termin', schritte: ['Name', 'Wunschzeit'] }] },
    { path: 'verhalten.regeln.rueckruf.modus', wert: 'sofort' }, { path: 'verhalten.regeln', wert: {} }, { path: '__proto__.x', wert: 1 }, { path: 'verhalten.regeln.konflikt', wert: 'kein Array' }];
  const r = M.reviewPatch(m, ops);
  assert.deepEqual(r.map((x) => x.ok), [true, true, true, true, true, true, false, false, false, false]); assert.deepEqual(r.map((x) => x.critical), [false, false, true, true, false, false, true, false, false, false]);
  const a = M.applyPatch(m, ops, new Set([0, 1, 4, 5])).modell; assert.equal(a.verhalten.verabschiedung, 'Schönen Tag!'); assert.equal(a.verhalten.regeln.konflikt[0].situation, 'Beschwerde'); assert.equal(a.verhalten.regeln.rueckruf.modus, 'auf_wunsch', 'kritisch ohne Bestätigung nicht angewendet'); assert.equal(a.verhalten.regeln.rueckruf.fenster, 'werktags 9–12 Uhr'); assert.equal(a.verhalten.regeln.ablaeufe[0].schritte.length, 2);
  const b = M.applyPatch(m, ops, new Set([2, 3])).modell; assert.equal(b.verhalten.regeln.rueckruf.modus, 'immer'); assert.equal(b.verhalten.regeln.konflikt[0].eskalieren, true);
  assert.equal(({}).x, undefined);
});
t('v4: previewScript und Wissensbasis berücksichtigen die neuen Felder als reinen Text', () => {
  const m = M.migrate(v3()); m.verhalten.verabschiedung = 'Auf Wiederhören!'; m.verhalten.regeln.konflikt = [{ situation: '<b>Beschwerde</b>', reaktion: 'Ich entschuldige mich.', eskalieren: false }]; m.verhalten.regeln.ablaeufe = [{ name: 'Termin', schritte: ['Name', 'Zeit'] }]; m.verhalten.regeln.rueckruf.modus = 'immer';
  const s = M.previewScript(M.normalize(m)); assert.equal(s.at(-1).text, 'Auf Wiederhören!'); assert.ok(s.some((x) => x.text === 'Ich entschuldige mich.'));
  const w = M.wissensbasis(M.normalize(m)); assert.ok(w.includes('## Konfliktregeln') && w.includes('## Abläufe') && w.includes('1. Name'));
  const plain = M.previewScript(M.migrate(v3())); assert.ok(!plain.some((x) => /Danke, das war alles/.test(x.text)), 'ohne Verabschiedung keine zusätzliche Zeile');
});
console.log(`${n} Tests bestanden`);
