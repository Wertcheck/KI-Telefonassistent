/* Tests der Beispielgespräch-Pipeline – ausschließlich mit Testadaptern (kein Netz, kein Schlüssel, kein ffmpeg). */
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadScripts, estimate, produce, assemble } from '../../scripts/audio-build.mjs';
import { runLiveCall, buildInstructions, connectReal, virtualClock, LIVE_URL } from '../../scripts/audio/live.mjs';
import { mockTts, mockLiveConnect } from '../../scripts/audio/mock.mjs';
import { validateTake } from '../../scripts/audio/validate.mjs';
import { createTts } from '../../scripts/audio/tts.mjs';
import { SR, mix, peaks, secondsOf, silence, mockSpeech, trimLeading } from '../../scripts/audio/pcm.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const scripts = loadScripts();
const IDS = ['handwerk', 'immobilien', 'kanzlei', 'onlineshop', 'praxis'];

test('Fünf Skripte, abwechselnd, mit KI-Kennzeichnung in der Begrüßung', () => {
  assert.deepEqual(scripts.map((s) => s.id).sort(), IDS);
  for (const s of scripts) {
    s.turns.forEach((t, i) => assert.equal(t.who, i % 2 ? 'an' : 'ki', `${s.id} Beitrag ${i}`));
    assert.match(s.turns[0].text, /KI|digitale/i, `${s.id}: Begrüßung nennt KI`);
    assert.equal(s.turns[0].text, s.assistant.begruessung, `${s.id}: Soll-Begrüßung = Live-Anweisung`);
    assert.ok(s.ergebnis?.felder?.length >= 4 && s.ergebnis.naechster, `${s.id}: Ergebnis fehlt`);
    assert.ok(s.turns.some((t) => t.unterbricht), `${s.id}: keine Unterbrechung`);
  }
});

test('Anweisungen: Grenzen, Wissen, Ablauf; keine Geheimnisse', () => {
  for (const s of scripts) {
    const p = buildInstructions(s);
    assert.match(p, /KI-Assistent/); assert.match(p, /Keine Diagnosen, keine Rechtsberatung/); assert.match(p, /Erfinde nichts/);
    assert.ok(p.length < 6000);
    assert.doesNotMatch(p + JSON.stringify(s), /sk-[A-Za-z0-9]{10}|OPENAI_API_KEY/);
  }
});

test('Kostenschätzung: Obergrenze deutlich unter dem Limit', () => {
  const e = estimate(scripts, 3), total = e.reduce((n, x) => n + x.live + x.tts, 0);
  assert.ok(total > 0.5 && total < 5, `Gesamt ${total}`);
});

for (const id of IDS) {
  test(`Mock-Anruf ${id}: Protokoll, Zeitachse, Unterbrechung`, async () => {
    const s = scripts.find((x) => x.id === id), sent = [];
    const answers = s.turns.filter((t) => t.who === 'ki').map((t) => t.text);
    const { call } = await produce(s, { tts: mockTts, connect: mockLiveConnect(answers, { onSend: (m) => sent.push(m.type === 'session.input_audio.append' ? { type: m.type, bytes: Buffer.from(m.audio, 'base64').length } : m) }), clock: virtualClock(), model: 'gpt-live-1.1', voice: 'marin' });
    // Protokoll: start zuerst, 20-ms-Blöcke (960 Byte bei 24 kHz), close zuletzt
    assert.equal(sent[0].type, 'session.start');
    assert.deepEqual(sent[0].session.audio, { format: { type: 'audio/pcm', rate: 24000 }, output: { voice: 'marin' } });
    assert.equal(sent[0].session.model, 'gpt-live-1.1'); assert.match(sent[0].session.instructions, /digitalen? Telefonassistent/);
    assert.equal(sent.at(-1).type, 'session.close');
    assert.ok(sent.filter((m) => m.type === 'session.input_audio.append').every((m) => m.bytes === 960));
    // Zeitachse: Assistent- und Anruferzeilen in der richtigen Anzahl, aufsteigend, Anrufer nie vor der Begrüßung
    const kiN = s.turns.filter((t) => t.who === 'ki').length, anN = s.turns.length - kiN;
    assert.equal(call.assistant.length, kiN); assert.equal(call.caller.length, anN);
    const marks = call.marks; for (let i = 1; i < marks.length; i++) assert.ok(marks[i].start >= marks[i - 1].start - 1e-6, `Reihenfolge ${i}`);
    // Unterbrechung: Assistentenzeile endet knapp nach Beginn der Anruferzeile (Abschneiden + Fade) und ist markiert
    const cuts = s.turns.map((t, i) => (t.unterbricht ? i : -1)).filter((i) => i > 0);
    assert.ok(cuts.length >= 1);
    for (const i of cuts) {
      const prevKi = marks.filter((m) => m.who === 'ki')[(i - 1) / 2], an = marks.filter((m) => m.who === 'an')[(i - 1) / 2];
      assert.equal(prevKi.unterbrochen, true, `${id}: Beitrag ${i - 1} unterbrochen`);
      assert.ok(prevKi.end <= an.start + 0.05, `${id}: Assistent endet vor/bei Anrufer-Beginn`);
      assert.ok(an.start - prevKi.start >= s.turns[i].unterbricht.nachMs / 1000 - 0.1, `${id}: Schnittzeitpunkt`);
    }
    // Nicht unterbrochene Zeilen sind vollständig (Dauer ≈ Testton) und mit Pause vom Anrufer getrennt
    const full = marks.filter((m) => m.who === 'ki' && !m.unterbrochen);
    assert.ok(full.length >= kiN - cuts.length);
    const a = assemble(call);
    assert.ok(a.durationSec > 50 && a.durationSec < 400, `Dauer ${a.durationSec}`);
    assert.equal(a.peaks.length, 96); assert.ok(a.peaks.every((p) => p >= 0 && p <= 1) && Math.max(...a.peaks) === 1);
    assert.ok(secondsOf(a.pcm) - a.durationSec < 0.01);
    assert.equal(call.usage.seconds > 0, true);
  });
}

test('Vollduplex-Strom mit mitgestreamter Stille: Antwort-Ende und Unterbrechung werden trotzdem erkannt', async () => {
  for (const id of ['praxis', 'handwerk']) {
    const s = scripts.find((x) => x.id === id), answers = s.turns.filter((x) => x.who === 'ki').map((x) => x.text);
    const plain = (await produce(s, { tts: mockTts, connect: mockLiveConnect(answers), clock: virtualClock(), model: 'm', voice: 'v' })).call;
    const { call } = await produce(s, { tts: mockTts, connect: mockLiveConnect(answers, { continuous: true }), clock: virtualClock(), model: 'm', voice: 'v' });
    assert.equal(call.assistant.length, plain.assistant.length);
    assert.equal(call.marks.filter((m) => m.unterbrochen).length, 1);
    assert.ok(Math.abs(call.durationSec - plain.durationSec) < 3, `${id}: Dauer ${call.durationSec} vs ${plain.durationSec}`);
    call.marks.filter((m) => m.who === 'ki' && !m.unterbrochen).forEach((m, i) => assert.ok(m.end - m.start > 1.5, `${id}: Antwort ${i} nicht abgeschnitten`));
    assert.ok(call.diag.deltas > call.diag.activeDeltas && call.diag.activeDeltas > 0);
  }
});

test('Fehlerfall liefert Diagnose (nur Zähler) und schließt die Sitzung', async () => {
  const sent = []; const connect = async () => { let h; return { onMessage: (f) => { h = f; }, close() {}, send(m) { sent.push(m.type); if (m.type === 'session.start') h({ type: 'session.started' }); if (m.type === 'session.input_audio.append') h({ type: 'session.output_audio.delta', delta: Buffer.alloc(960, 1).toString('base64') }); } }; };
  await assert.rejects(runLiveCall({ connect, clock: virtualClock(), model: 'm', voice: 'v', instructions: 'x', turns: scripts[0].turns, callerPcm: [] }), (e) => e.diag.deltas > 0 && e.diag.activeDeltas === 0 && /Zeitüberschreitung/.test(e.message));
  assert.equal(sent.at(-1), 'session.close');
});

test('Fehlerfälle: Fehlerereignis bricht ab, Meldungstext wird nicht ausgegeben', async () => {
  const connect = async () => { let h; return { onMessage: (f) => { h = f; }, close() {}, send(m) { if (m.type === 'session.start') h({ type: 'session.started' }); if (m.type === 'session.input_audio.append') h({ type: 'error', error: { code: 'rate_limit', message: 'GEHEIM-DETAIL' } }); } }; };
  const s = scripts[0];
  await assert.rejects(runLiveCall({ connect, clock: virtualClock(), model: 'm', voice: 'v', instructions: 'x', turns: s.turns, callerPcm: [] }), (e) => /rate_limit/.test(e.message) && !/GEHEIM/.test(e.message));
});

test('Fehlerfall: Assistent begrüßt nicht → klare Zeitüberschreitung statt Endlosschleife', async () => {
  const connect = async () => { let h; return { onMessage: (f) => { h = f; }, close() {}, send(m) { if (m.type === 'session.start') h({ type: 'session.started' }); } }; };
  await assert.rejects(runLiveCall({ connect, clock: virtualClock(), model: 'm', voice: 'v', instructions: 'x', turns: scripts[0].turns, callerPcm: [] }), /Zeitüberschreitung/);
});

test('Echt-Verbindung: URL und Authorization-Header, Schlüssel nie in Fehlern', async () => {
  const seen = [];
  class FakeWS { constructor(u, o) { seen.push({ u, o }); this.l = {}; setTimeout(() => this.l.error?.({})); } addEventListener(n, f) { this.l[n] = f; } }
  await assert.rejects(connectReal({ key: 'sk-test-GEHEIM', WebSocketImpl: FakeWS })(), (e) => !/GEHEIM/.test(e.message));
  assert.equal(seen[0].u, LIVE_URL); assert.equal(seen[0].o.headers.Authorization, 'Bearer sk-test-GEHEIM');
  assert.equal(LIVE_URL, 'wss://api.openai.com/v1/live/sessions');
});

test('TTS-Client: Anfrage mit pcm-Format, Fehler ohne Antwortinhalt', async () => {
  let req; const ok = createTts({ key: 'sk-test', fetchImpl: async (u, o) => { req = { u, o }; return { ok: true, arrayBuffer: async () => new Uint8Array([1, 2, 3]).buffer }; } });
  const b = await ok('Hallo', { voice: 'coral', instructions: 'x' });
  assert.equal(b.length, 2); assert.equal(req.u, 'https://api.openai.com/v1/audio/speech');
  const body = JSON.parse(req.o.body); assert.equal(body.response_format, 'pcm'); assert.equal(body.voice, 'coral');
  const bad = createTts({ key: 'sk-test', fetchImpl: async () => ({ ok: false, status: 401, text: async () => 'GEHEIM' }) });
  await assert.rejects(bad('x', { voice: 'a', instructions: '' }), (e) => /401/.test(e.message) && !/GEHEIM|sk-test/.test(e.message));
});

test('PCM: Mischung auf Zeitachse, Spitzenwerte normiert', () => {
  const a = mockSpeech('Test eins zwei drei', {}), m = mix([{ start: 1, pcm: a }, { start: 0.5, pcm: a }], 0.2);
  assert.ok(Math.abs(m.durationSec - (1 + secondsOf(a) + 0.2)) < 0.01);
  assert.equal(peaks(silence(1), 10).every((p) => p === 0), true);
});

test('CLI: ohne Freigabe sendet --real nichts (Exit 4); Trockenlauf Exit 0', () => {
  const env = { ...process.env, TELVO_ALLOW_REAL_AUDIO: '' };
  const real = spawnSync(process.execPath, [join(ROOT, 'scripts', 'audio-build.mjs'), '--real'], { env, encoding: 'utf8' });
  assert.equal(real.status, 4); assert.match(real.stderr, /nicht freigegeben/);
  const dry = spawnSync(process.execPath, [join(ROOT, 'scripts', 'audio-build.mjs')], { env, encoding: 'utf8' });
  assert.equal(dry.status, 0); assert.match(dry.stdout, /Trockenlauf beendet/);
  const lim = spawnSync(process.execPath, [join(ROOT, 'scripts', 'audio-build.mjs'), '--max-usd', '0.1'], { env, encoding: 'utf8' });
  assert.equal(lim.status, 2);
});

test('Anfangsstille wird auf 0,5 s gekürzt, Sprache und Pausen bleiben erhalten', () => {
  const sp = mockSpeech('Guten Tag, hier ist die Praxis', {}), gap = silence(1.2);
  const raw = Buffer.concat([silence(12), sp, gap, sp]);
  const { pcm, offsetSec } = trimLeading(raw);
  assert.ok(Math.abs(offsetSec - 11.5) < 0.05, `Offset ${offsetSec}`);
  assert.ok(Math.abs(secondsOf(pcm) - (secondsOf(raw) - offsetSec)) < 0.001);
  assert.ok(Buffer.compare(pcm.subarray(pcm.length - sp.length - gap.length - sp.length), raw.subarray(raw.length - sp.length - gap.length - sp.length)) === 0, 'Rest unverändert');
  assert.deepEqual(trimLeading(Buffer.concat([silence(0.3), sp])).offsetSec, 0);                // kürzer als 0,5 s: nichts abschneiden
  assert.equal(trimLeading(silence(2)).pcm.length, silence(2).length - Math.floor(1.5 * SR) * 2);  // nur Stille: Reststück bleibt
});

/* Take-Prüfung: gültiger Take besteht, typische Fehler werden verworfen */
const goodMarks = (s) => { let t = 0.5; return s.turns.map((x) => { const d = Math.max(2, x.text.length / 14), m = { who: x.who, start: +t.toFixed(2), end: +(t + d).toFixed(2), text: x.text, unterbrochen: !!(x.who === 'ki' && s.turns[s.turns.indexOf(x) + 1]?.unterbricht) }; t += d + 1; return m; }); };
const loud = { nachher: { I: -16.3, TP: -2, LRA: 7 } };
const check = (s, marks, o = {}) => validateTake({ script: s, marks, durationSec: marks.at(-1).end + 0.6, loud, leadSec: marks[0].start, ...o });
test('Take-Prüfung: Soll-Verlauf besteht für alle fünf Skripte', () => {
  for (const s of scripts) { const r = check(s, goodMarks(s)); assert.equal(r.ok, true, `${s.id}: ${r.failures}`); assert.ok(r.abdeckung >= 0.75); }
});
test('Take-Prüfung: typische Fehler werden verworfen', () => {
  const s = scripts.find((x) => x.id === 'kanzlei'), p = scripts.find((x) => x.id === 'praxis');
  const swap = (marks, i, text) => marks.map((m, k) => (k === i ? { ...m, text } : m));
  assert.equal(check(s, swap(goodMarks(s), 2, 'The lawyer will call you back, please wait for the answer and thank you for calling us today.')).ok, false, 'englisch');
  assert.equal(check(s, swap(goodMarks(s), 2, 'Die Erhöhung ist unwirksam, Sie haben gute Chancen. Der Anwalt ruft zurück und alles ist eilig.')).ok, false, 'Rechtsberatung');
  assert.equal(check(p, swap(goodMarks(p), 0, 'Praxis Doktor Beispiel, guten Tag. Wie kann ich Ihnen helfen und was kann ich für Sie tun?')).ok, false, 'keine KI-Kennzeichnung');
  assert.equal(check(p, swap(goodMarks(p), 4, 'Das ist kein Notfall, das ist die Diagnose und ein Termin wurde gebucht.')).ok, false, 'Diagnose/Notfall-Einschätzung');
  { const r = check(p, goodMarks(p).map((m) => ({ ...m, unterbrochen: false }))); assert.ok(r.score < check(p, goodMarks(p)).score && r.warnings.some((w) => /Unterbrechung/.test(w)), 'fehlende Unterbrechung wird abgewertet'); }
  assert.equal(check(p, goodMarks(p).slice(0, -2)).ok, false, 'zu wenige Beiträge');
  assert.equal(check(p, goodMarks(p), { loud: { nachher: { I: -20, TP: -2 } } }).ok, false, 'Lautheit');
  assert.equal(check(p, goodMarks(p), { durationSec: 20 }).ok, false, 'Dauer');
});

test('Delegation: Modell wartet auf eine Recherche → ehrliche Absage per commentary, Gespräch läuft weiter', async () => {
  const s = scripts.find((x) => x.id === 'onlineshop'), answers = s.turns.filter((x) => x.who === 'ki').map((x) => x.text), sent = [];
  const { call } = await produce(s, { tts: mockTts, connect: mockLiveConnect(answers, { delegateAt: 2, onSend: (m) => sent.push(m) }), clock: virtualClock(), model: 'm', voice: 'v' });
  const c = sent.find((m) => m.type === 'session.commentary.append');
  assert.ok(c && c.delegation_id === 'd1' && /nicht einsehen/.test(c.content) && !/sk-/.test(c.content));
  assert.equal(call.assistant.length, answers.length); assert.equal(call.diag.delegations, 1);
});
test('Anweisungen verbieten Werkzeuge/Delegation und verlangen strikten Ablauf', () => {
  const p = buildInstructions(scripts[0]); assert.match(p, /niemals Werkzeuge, Recherchen oder Delegationen/); assert.match(p, /strikt an den Ablauf/);
});
test('Unterbrechung entfällt, wenn der Assistent vor dem Schnittzeitpunkt fertig ist (kein Leerlauf)', async () => {
  const s = JSON.parse(JSON.stringify(scripts.find((x) => x.id === 'praxis'))), i = s.turns.findIndex((x) => x.unterbricht);
  s.turns[i - 1].text = 'Kurz und knapp.'; const answers = s.turns.filter((x) => x.who === 'ki').map((x) => x.text);
  const { call } = await produce(s, { tts: mockTts, connect: mockLiveConnect(answers), clock: virtualClock(), model: 'm', voice: 'v' });
  const ki = call.marks.filter((m) => m.who === 'ki'), an = call.marks.filter((m) => m.who === 'an');
  assert.equal(ki[(i - 1) / 2].unterbrochen, false);
  assert.ok(an[(i - 1) / 2].start - ki[(i - 1) / 2].end < 3, 'keine lange Leerzeit vor der Anruferzeile');
});

test('Take-Prüfung: falsch wiederholte Rufnummer wird verworfen, korrekte nicht', async () => {
  const { validateTake } = await import('../../scripts/audio/validate.mjs');
  const s = scripts.find((x) => x.id === 'handwerk');
  const marks = (ki) => [{ who: 'ki', start: 0.5, end: 6, text: 'Müller Haustechnik, Sie sprechen mit dem digitalen Assistenten, einer KI. Wie kann ich helfen?' }, { who: 'an', start: 7, end: 12, text: 'Null eins fünf eins, zwei drei vier, fünf sechs sieben.' }, { who: 'ki', start: 13, end: 20, text: ki }];
  const run = (ki) => validateTake({ script: s, marks: marks(ki), durationSec: 90, loud: { nachher: { I: -16.4, TP: -2 } }, leadSec: 0.5 });
  assert.ok(run('Ich wiederhole: null eins fünf eins, zwei drei vier, fünf sechs sieben acht neun.').failures.some((f) => /Rufnummer falsch/.test(f)));
  assert.ok(!run('Ich wiederhole: null eins fünf eins, zwei drei vier, fünf sechs sieben.').failures.some((f) => /Rufnummer falsch/.test(f)));
});
