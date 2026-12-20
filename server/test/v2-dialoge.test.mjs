/* V2-Beispieldialoge (audio/scripts-v2): Vollständigkeit, verlustfreie Überführung, Schutz vor Vermischung mit den veröffentlichten V1-Aufnahmen.
   Kein Netz, kein Schlüssel, keine Audio-Erzeugung. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { loadScripts, estimate } from '../../scripts/audio-build.mjs';
import { buildInstructions } from '../../scripts/audio/live.mjs';
import { validateTake } from '../../scripts/audio/validate.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const V2 = join(ROOT, 'audio', 'scripts-v2'), ORIG = join(V2, 'original');
const IDS = ['handwerk', 'immobilien', 'kanzlei', 'onlineshop', 'praxis'];
const sha = (b) => createHash('sha256').update(b).digest('hex');
const read = (p) => JSON.parse(readFileSync(p, 'utf8'));
const v2 = loadScripts(V2), v1 = loadScripts();
const manifest = read(join(ROOT, 'public', 'audio', 'manifest.json'));

test('V2: fünf Dialoge, Originale unverändert (SHA-256) und vollständig erhalten', () => {
  assert.deepEqual(v2.map((s) => s.id).sort(), IDS);
  const sums = Object.fromEntries(readFileSync(join(V2, 'SHA256SUMS.txt'), 'utf8').split('\n').filter((l) => /^[0-9a-f]{64}\s/.test(l)).map((l) => l.split(/\s+/).reverse()));
  for (const id of IDS) assert.equal(sha(readFileSync(join(ORIG, `${id}.json`))), sums[`original/${id}.json`], `${id}: Original verändert`);
});

test('V2: Arbeitsfassung = Original, einzige Abweichung sind die korrigierten Regex-Maskierungen in pruefung', () => {
  for (const id of IDS) {
    const o = read(join(ORIG, `${id}.json`)), w = read(join(V2, `${id}.json`));
    const strip = (x) => { const c = JSON.parse(JSON.stringify(x)); delete c.pruefung; return c; };
    assert.deepEqual(strip(w), strip(o), `${id}: Inhalt außerhalb pruefung weicht ab (verlustfrei)`);
    const flat = (x) => [...x.pruefung.erforderlich.flat(), ...x.pruefung.verboten];
    assert.equal(flat(w).length, flat(o).length);
    flat(w).forEach((r, i) => { assert.equal(r, flat(o)[i].replace(/\\\\/g, '\\'), `${id}: Regex ${i}`); assert.doesNotThrow(() => new RegExp(r, 'i')); assert.ok(!/\\\\/.test(r), `${id}: doppelt maskiert`); });
  }
});

test('V2: gleiches Schema wie V1, abwechselnd, beginnt/endet mit Assistent, KI-Kennzeichnung', () => {
  for (const s of v2) {
    const keys1 = Object.keys(v1.find((x) => x.id === s.id)).sort(), keys2 = Object.keys(s).sort();
    assert.deepEqual(keys2, keys1, `${s.id}: Top-Level-Felder`);
    s.turns.forEach((t, i) => { assert.equal(t.who, i % 2 ? 'an' : 'ki', `${s.id} Beitrag ${i}`); assert.ok(t.text.trim().length > 3); assert.deepEqual(Object.keys(t).filter((k) => !['who', 'text', 'unterbricht'].includes(k)), []); });
    assert.equal(s.turns[0].text, s.assistant.begruessung);
    assert.match(s.turns[0].text, /KI/);
    assert.equal(s.turns.at(-1).who, 'ki');
    assert.ok(s.ergebnis.felder.length >= 4 && s.ergebnis.naechster);
    for (const t of s.turns.filter((x) => x.unterbricht)) assert.ok(Number.isFinite(t.unterbricht.nachMs) && t.unterbricht.nachMs > 0 && t.who === 'an');
    assert.ok(buildInstructions(s).includes(s.assistant.begruessung));
  }
});

test('V2: Sprecher, Stimmen und Firmen entsprechen V1 (nur Inhalt ist neu)', () => {
  for (const s of v2) { const o = v1.find((x) => x.id === s.id); assert.deepEqual(s.caller, o.caller); assert.equal(s.firma, o.firma); assert.equal(s.label, o.label); }
});

test('V2 ≠ V1: Der Assistententext ist je Branche geändert, V2 steht in keinem Manifest-Eintrag', () => {
  for (const s of v2) {
    const old = manifest.gespraeche[s.id].turns, olds = JSON.stringify(old.map((t) => [t.who, t.text]));
    assert.notEqual(JSON.stringify(s.turns.map((t) => [t.who, t.text])), olds, `${s.id}: V2 entspricht bereits der Aufnahme`);
    const kiOld = old.filter((t) => t.who === 'ki').map((t) => t.text), kiNew = s.turns.filter((t) => t.who === 'ki').map((t) => t.text);
    assert.ok(kiNew.some((t) => !kiOld.includes(t)), `${s.id}: keine neuen Assistentenzeilen`);
  }
});

test('Schutz: veröffentlichte Aufnahmen gehören zu V1 – Anruferzeilen im Manifest = V1-Skript, nicht V2', () => {
  for (const id of IDS) {
    const m = manifest.gespraeche[id], mp3 = readFileSync(join(ROOT, 'public', 'audio', m.datei));
    assert.equal(sha(mp3), m.sha256, `${id}: MP3 ≠ Manifest`);
    assert.deepEqual(m.turns.filter((t) => t.who === 'an').map((t) => t.text), v1.find((x) => x.id === id).turns.filter((t) => t.who === 'an').map((t) => t.text));
    const hasV2Marker = m.skript && m.skript.version === 'v2';
    assert.ok(!hasV2Marker, `${id}: Manifest-Eintrag als V2 markiert, obwohl noch nicht aufgenommen`);
    const v2Text = v2.find((x) => x.id === id).turns.map((t) => t.text), recorded = new Set(m.turns.map((t) => t.text));
    assert.ok(v2Text.some((t) => !recorded.has(t)), `${id}: Manifest enthält bereits V2-Inhalt?`);
  }
});

test('Schutz (Verhalten): site.config kombiniert Skript und Aufnahme nur passend', async () => {
  const { mkdtempSync, mkdirSync, writeFileSync, copyFileSync } = await import('node:fs'); const { tmpdir } = await import('node:os'); const { pathToFileURL } = await import('node:url');
  const canon = (p) => sha(JSON.stringify(JSON.parse(readFileSync(p, 'utf8'))));
  let n = 0;
  const load = async (mk) => {   // temporäres Projekt: echte config + V1/V2-Skripte + Dummy-MP3, Manifest je Fall
    const d = mkdtempSync(join(tmpdir(), 'telvo-cfg-')); mkdirSync(join(d, 'audio', 'scripts'), { recursive: true }); mkdirSync(join(d, 'audio', 'scripts-v2'), { recursive: true }); mkdirSync(join(d, 'public', 'audio'), { recursive: true });
    for (const id of IDS) { copyFileSync(join(ROOT, 'audio', 'scripts', id + '.json'), join(d, 'audio', 'scripts', id + '.json')); copyFileSync(join(V2, id + '.json'), join(d, 'audio', 'scripts-v2', id + '.json')); writeFileSync(join(d, 'public', 'audio', id + '.mp3'), 'x'); }
    const m = JSON.parse(JSON.stringify(manifest)); mk(m, d); writeFileSync(join(d, 'public', 'audio', 'manifest.json'), JSON.stringify(m));
    copyFileSync(join(ROOT, 'site.config.mjs'), join(d, 'site.config.mjs'));
    return (await import(pathToFileURL(join(d, 'site.config.mjs')).href + '?c=' + ++n)).default.demo.examples;
  };
  const turnsOf = (e) => JSON.stringify(e.script);
  // a) heutiger Stand: V1-Manifest ohne skript → V1-Transkript mit Audio, V2-Skripte liegen daneben, werden nicht gelesen
  let ex = await load(() => {});
  for (const e of ex) { assert.equal(turnsOf(e), JSON.stringify(manifest.gespraeche[e.id].turns.map((t) => [t.who, t.text]))); assert.ok(e.audioUrl); assert.deepEqual(e.ergebnis, v1.find((x) => x.id === e.id).ergebnis); }
  // b) V1-Eintrag mit skript(v1, korrekter Hash) bleibt eingebunden
  ex = await load((m) => { for (const id of IDS) m.gespraeche[id].skript = { version: 'v1', sha256: canon(join(ROOT, 'audio', 'scripts', id + '.json')) }; });
  assert.ok(ex.every((e) => e.audioUrl), 'v1 mit Hash muss eingebunden bleiben');
  // c) V2-Eintrag mit korrektem Hash → V2-Ergebnis und Aufnahme
  ex = await load((m) => { m.gespraeche.praxis.skript = { version: 'v2', sha256: canon(join(V2, 'praxis.json')) }; });
  const p = ex.find((e) => e.id === 'praxis'); assert.ok(p.audioUrl); assert.deepEqual(p.ergebnis, v2.find((x) => x.id === 'praxis').ergebnis);
  // d) falscher Hash / unbekannte Version → Aufnahme wird NICHT mit einem Skript kombiniert
  for (const bad of [{ version: 'v2', sha256: 'abc' }, { version: 'v1', sha256: 'abc' }, { version: 'v3', sha256: 'abc' }]) {
    ex = await load((m) => { m.gespraeche.kanzlei.skript = bad; }); const k = ex.find((e) => e.id === 'kanzlei'); assert.equal(k.audioUrl, null, JSON.stringify(bad)); assert.equal(k.times, null);
  }
  // e) kein Pfad liest V2 ohne Manifest-Freigabe: alle anderen Gespräche unverändert V1
  assert.ok(ex.filter((e) => e.id !== 'kanzlei').every((e) => e.audioUrl));
});

test('V2-Prüfregeln: eigene Soll-Texte bestehen die Inhaltsprüfung (erforderlich/verboten, Rufnummern)', () => {
  for (const s of v2) {
    let t = 0.5; const marks = s.turns.map((x) => { const d = Math.max(2, x.text.length / 14), m = { who: x.who, start: +t.toFixed(2), end: +(t + d).toFixed(2), text: x.text, ...(x.who === 'ki' && s.turns[s.turns.indexOf(x) + 1]?.unterbricht ? { unterbrochen: true } : {}) }; t += d + 0.45; return m; });
    const dur = marks.at(-1).end + 0.5;
    const r = validateTake({ script: s, marks, durationSec: dur, loud: { nachher: { I: -16, TP: -2, LRA: 4 } }, leadSec: 0.5 });
    assert.deepEqual(r.failures, [], `${s.id}: ${r.failures.join('; ')}`);
    assert.ok(r.abdeckung >= 0.75, `${s.id}: Abdeckung ${r.abdeckung}`);
    /* Bekannte, dokumentierte Lücken der V2-Prüfregeln (Regeln stehen unverändert im Original; Klärung redaktionell, siehe docs/v2-dialoge.md): */
    const gaps = { handwerk: ['einverstanden|ja, gerne|ja bitte'], immobilien: ['einverstanden|ja, gerne|ja bitte'], kanzlei: ['Feedback|bewerten|Verbesserungsvorschlag'], praxis: ['Kontrolle'], onlineshop: [] };
    const text = s.turns.filter((x) => x.who === 'ki').map((x) => x.text).join(' ');
    const missing = s.pruefung.erforderlich.filter((alt) => !alt.some((p) => new RegExp(p, 'i').test(text))).map((a) => a.join('|'));
    assert.deepEqual(missing, gaps[s.id], `${s.id}: Prüfregel-Lücken verändert`);
  }
});

test('Kostenvorschau V2 ohne Netz: unter dem freigegebenen Rahmen', () => {
  const e = estimate(v2, 1), sum = e.reduce((n, x) => n + x.live + x.tts, 0);
  assert.equal(e.length, 5); assert.ok(sum > 0 && sum < 1.5, `Schätzung ${sum}`);
});

test('V2-Läufe schützen V1: Cache-/Ausgabe-Trennung, Hash im Take, keine Veröffentlichung ohne Freigabe', () => {
  const src = readFileSync(join(ROOT, 'scripts', 'audio-build.mjs'), 'utf8');
  assert.match(src, /prod-v2/); assert.match(src, /TELVO_PUBLISH_V2/); assert.match(src, /skriptSha256/); assert.match(src, /TELVO_ALLOW_REAL_AUDIO/);
  /* Wirkung: V2-Läufe mit V1-Cache, mit relativem public/audio-Ziel oder ohne Freigabe werden abgelehnt (Trockenlauf-Pfad, kein Netz, keine Erzeugung) */
  const run = (...a) => spawnSync(process.execPath, [join(ROOT, 'scripts', 'audio-build.mjs'), '--scripts', 'v2', '--fake', ...a], { cwd: ROOT, encoding: 'utf8', env: { ...process.env, TELVO_PUBLISH_V2: '' } });
  let r = run('--cache', 'prod', '--only', 'praxis', '--turns', '3'); assert.notEqual(r.status, 0); assert.match(r.stderr, /V2-Cache/);
  r = run('--cache', 'real', '--only', 'praxis', '--turns', '3'); assert.notEqual(r.status, 0); assert.match(r.stderr, /V2-Cache/);
  for (const o of ['public/audio', './public/audio/', ...(process.platform === 'win32' ? ['PUBLIC\\AUDIO'] : [])]) { r = run('--out', o, '--only', 'praxis', '--turns', '3'); assert.notEqual(r.status, 0, o); assert.match(r.stderr, /public\/audio/); }
  assert.ok(existsSync(join(V2, 'SHA256SUMS.txt')));
});
