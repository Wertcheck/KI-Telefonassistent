#!/usr/bin/env node
/**
 * Telvo – Beispielgespräche produzieren (audio/scripts/*.json → <out>/<id>.mp3 + manifest.json).
 * Assistent = echte GPT-Live-Sitzung, Anrufer = OpenAI-TTS. Bausteine: scripts/audio/{live,tts,mock,pcm}.mjs
 *
 *   node scripts/audio-build.mjs                      Trockenlauf: Skripte prüfen, Kosten schätzen (kein Netz, kein Schlüssel)
 *   node scripts/audio-build.mjs --fake [--out dir]   komplette Pipeline mit Testadaptern (Testtöne; NUR QA, nie ausliefern)
 *   TELVO_ALLOW_REAL_AUDIO=1 node scripts/audio-build.mjs --real [--only id,id] [--takes N] [--turns N] [--max-usd X] [--pick N]
 *   node scripts/audio-build.mjs --from-cache [--only id] [--out dir]   gespeicherte Takes nur neu bearbeiten (kein API-Aufruf)
 *
 * --real ist KOSTENPFLICHTIG und läuft nur mit TELVO_ALLOW_REAL_AUDIO=1 (gesonderte Freigabe). Schlüssel und Modell kommen aus der
 * Umgebung oder der lokalen .env (OPENAI_API_KEY, OPENAI_LIVE_MODEL); sie werden nie ausgegeben. --turns N kürzt Skripte (Smoke-Test).
 */
import { readFileSync, writeFileSync, mkdirSync, existsSync, readdirSync, copyFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import { join, dirname, resolve, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SR, mix, peaks, wav, trimLeading } from './audio/pcm.mjs';
import { runLiveCall, buildInstructions, connectReal, realClock, virtualClock } from './audio/live.mjs';
import { createTts } from './audio/tts.mjs';
import { mockTts, mockLiveConnect } from './audio/mock.mjs';
import { validateTake } from './audio/validate.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const flag = (n) => args.includes(n);
const opt = (n, d) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : d; };

/* Preise (offizielle Preisseite, geprüft 2026-12-19): GPT-Live 0,05 $/Min aktiv, sekundengenau; TTS konservativ mit tts-1-hd (30 $/1 Mio. Zeichen). */
const LIVE_USD_PER_MIN = 0.05, TTS_USD_PER_CHAR = 30 / 1e6, CHARS_PER_SEC = 14, OVERHEAD = 1.4;
const TTS_MODEL = process.env.TELVO_TTS_MODEL || 'gpt-4o-mini-tts';
const LIVE_VOICE = process.env.TELVO_LIVE_VOICE || 'marin';
const LIMIT_USD = Number(opt('--max-usd', process.env.TELVO_AUDIO_LIMIT_USD || 5));
const TAKES = Math.max(1, Number(opt('--takes', 1)));
const MAX_TURNS = Number(opt('--turns', 0));
const STYLE_KI = 'Sprich Deutsch (Deutschland) als freundliche, kompetente Telefonassistentin: warm, ruhig, natürliches Gesprächstempo, Zahlen und Telefonnummern deutlich in kleinen Gruppen.';
const styleAn = (s) => `Sprich Deutsch (Deutschland) wie ein echter Mensch am Telefon: spontan und alltäglich, leichte Zögerer erlaubt, nicht vorgelesen. Rolle: ${s}.`;

const sha = (b) => createHash('sha256').update(b).digest('hex');

/** Skript laden und prüfen: abwechselnd, beginnt und endet mit 'ki'. Aufeinanderfolgende gleiche Sprecher werden zusammengeführt. */
export function loadScripts(dir = join(ROOT, 'audio', 'scripts'), { only = [], maxTurns = 0 } = {}) {
  const list = readdirSync(dir).filter((f) => f.endsWith('.json')).map((f) => JSON.parse(readFileSync(join(dir, f), 'utf8')))
    .filter((s) => !only.length || only.includes(s.id));
  for (const s of list) {
    const t = [];
    for (const x of s.turns) { if (t.length && t[t.length - 1].who === x.who) t[t.length - 1] = { ...t[t.length - 1], text: `${t[t.length - 1].text} ${x.text}` }; else t.push({ ...x }); }
    if (maxTurns) t.splice(maxTurns % 2 ? maxTurns : maxTurns + 1);
    const errs = [];
    if (t[0]?.who !== 'ki') errs.push('beginnt nicht mit dem Assistenten');
    if (t[t.length - 1]?.who !== 'ki') errs.push('endet nicht mit dem Assistenten');
    if (!s.assistant?.begruessung || !s.assistant?.wissen?.length || !s.assistant?.ablauf?.length) errs.push('assistant.{begruessung,wissen,ablauf} fehlt');
    if (!s.caller?.voice) errs.push('caller.voice fehlt');
    if (/\b(Diagnose|Rechtsberatung)\b/.test(t.filter((x) => x.who === 'ki').map((x) => x.text).join(' ')) && !/keine|nicht|kann/.test(t.map((x) => x.text).join(' '))) errs.push('Verdacht auf Beratungsaussage');
    if (errs.length) throw new Error(`Skript ${s.id}: ${errs.join('; ')}`);
    s.turns = t;
  }
  if (!list.length) throw new Error('Keine Skripte gefunden.');
  return list;
}

/* Kalibriert am Smoke-Test (Praxis, 7 Beiträge): Sitzung 58 s bei ≈ 46 s Sprechzeit → ca. 12 s Wartezeit bis zur Begrüßung + ≈ 1,0 × Sprechzeit.
   Mit Sicherheit: 17 s fest (inkl. Auslauf) + 1,15 × Sprechzeit. TTS: Obergrenze über den höchsten dokumentierten Zeichenpreis (tts-1-hd). */
export function estimate(scripts, takes = 1) {
  return scripts.map((s) => {
    const sec = s.turns.reduce((n, t) => n + t.text.length, 0) / CHARS_PER_SEC, liveSec = 17 + sec * 1.15;
    const anChars = s.turns.filter((t) => t.who === 'an').reduce((n, t) => n + t.text.length, 0);
    return { id: s.id, sec: Math.round(sec), liveSec: Math.round(liveSec), liveTake: (liveSec / 60) * LIVE_USD_PER_MIN, live: (liveSec / 60) * LIVE_USD_PER_MIN * takes, tts: anChars * TTS_USD_PER_CHAR, turns: s.turns.length };   // TTS-Zeilen sind gecacht: nur einmal je Skript
  });
}

function loadEnvKey() {
  const out = {}; for (const f of [join(ROOT, '.env'), join(ROOT, '..', 'Telvo', '.env')]) {
    if (!existsSync(f)) continue;
    for (const line of readFileSync(f, 'utf8').split(/\r?\n/)) { const m = line.match(/^\s*(OPENAI_API_KEY|OPENAI_LIVE_MODEL)\s*=\s*(.*?)\s*$/); if (m && !(m[1] in out)) out[m[1]] = m[2].replace(/^['"]|['"]$/g, ''); }
  }
  return out;
}

/* Lautheit: Zielwert -16 LUFS. Das Material hat ein hohes Spitzen-/Mittelwert-Verhältnis (gemessen ca. 22 dB statt der 14,5 dB, die -16 LUFS bei
   -1,5 dBTP erlauben). Eine reine Verstärkung würde übersteuern, loudnorm im dynamischen Modus kürzt die Dynamik stärker (LRA -1,3 LU).
   Daher: Verstärkung + weicher Spitzenbegrenzer (5 ms Anstieg, 120 ms Abklingen, Grenze -1,9 dBFS), Gain per Messung nachgeregelt. */
const LOUD = { I: -16, TOL: 0.1, LIMIT: 0.8 };
const RAW_IN = ['-f', 's16le', '-ar', String(SR), '-ac', '1', '-i', 'pipe:0'];
const ff = (args, input) => spawnSync('ffmpeg', ['-hide_banner', '-nostats', ...args], { input, maxBuffer: 1 << 29 });
const PRE = 'highpass=f=90,lowpass=f=7600';
function measure(pcm) {   // gemessen mit loudnorm (nur Analyse): integrierte Lautheit, True Peak, LRA
  const r = ff([...RAW_IN, '-af', 'loudnorm=print_format=json', '-f', 'null', '-'], pcm), j = /\{[^{}]*"input_i"[^{}]*\}/.exec(String(r.stderr));
  if (!j) throw new Error('Lautheitsmessung fehlgeschlagen.'); const m = JSON.parse(j[0]); return { I: +m.input_i, TP: +m.input_tp, LRA: +m.input_lra };
}
export function normalize(pcm) {
  const before = measure(Buffer.from(ff([...RAW_IN, '-af', PRE, '-f', 's16le', '-ar', String(SR), '-ac', '1', 'pipe:1'], pcm).stdout));
  let gain = LOUD.I - before.I + 0.5, out, after;
  for (let i = 0; i < 4; i++) {
    out = Buffer.from(ff([...RAW_IN, '-af', `${PRE},volume=${gain.toFixed(2)}dB,alimiter=limit=${LOUD.LIMIT}:attack=5:release=120:level=disabled`, '-f', 's16le', '-ar', String(SR), '-ac', '1', 'pipe:1'], pcm).stdout);
    after = measure(out); if (Math.abs(after.I - LOUD.I) <= LOUD.TOL) break; gain += LOUD.I - after.I;
  }
  return { pcm: out, before, gainDb: +gain.toFixed(2) };
}
export function decode(file) { return Buffer.from(spawnSync('ffmpeg', ['-v', 'error', '-i', file, '-f', 's16le', '-ar', String(SR), '-ac', '1', 'pipe:1'], { maxBuffer: 1 << 29 }).stdout); }
export function encode(pcm, out) {
  const n = normalize(pcm);
  execFileSync('ffmpeg', ['-v', 'error', '-y', ...RAW_IN, '-ar', '44100', '-ac', '1', '-c:a', 'libmp3lame', '-b:a', '96k', out], { input: n.pcm, stdio: ['pipe', 'inherit', 'inherit'], maxBuffer: 1 << 28 });
  const d = Number(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', out]).toString());
  return { duration: d, vorher: n.before, nachher: measure(decode(out)), gainDb: n.gainDb };
}

/** Ein Gespräch erzeugen (Adapter austauschbar). Gibt Zeitachse, Protokoll und Kosten zurück. */
export async function produce(script, { tts, connect, clock, model, voice, log }) {
  const callerPcm = [];
  for (const t of script.turns.filter((x) => x.who === 'an')) callerPcm.push(await tts(t.text, { voice: script.caller.voice, instructions: styleAn(script.caller.stil), who: 'an' }));
  const call = await runLiveCall({ connect, clock, model, voice, instructions: buildInstructions(script), turns: script.turns, callerPcm, log });
  return { call, callerChars: script.turns.filter((x) => x.who === 'an').reduce((n, t) => n + t.text.length, 0) };
}

export function assemble(call) {
  const events = [...call.assistant, ...call.caller].map((e) => ({ start: e.start, pcm: e.pcm }));
  const m = mix(events); const marks = call.marks.map((x) => ({ ...x, start: +x.start.toFixed(2), end: +x.end.toFixed(2) })).sort((a, b) => a.start - b.start);
  return { ...m, marks, peaks: peaks(m.pcm) };
}

async function main() {
  const real = flag('--real'), fake = flag('--fake'), fromCache = flag('--from-cache') && !real && !fake;   // Cache: nur Nachbearbeitung, nie ein API-Aufruf
  const only = (opt('--only', '') || '').split(',').filter(Boolean);
  /* Skriptquelle: Standard audio/scripts (V1, entspricht den veröffentlichten MP3). '--scripts v2' = audio/scripts-v2 (noch nicht aufgenommen). */
  const SRC = opt('--scripts', 'v1'); if (!['v1', 'v2'].includes(SRC)) { console.error("--scripts erwartet 'v1' oder 'v2'."); process.exit(2); }
  const SCRIPT_DIR = join(ROOT, 'audio', SRC === 'v2' ? 'scripts-v2' : 'scripts');
  const scripts = loadScripts(SCRIPT_DIR, { only, maxTurns: MAX_TURNS });
  const scriptSha = (id) => sha(JSON.stringify(JSON.parse(readFileSync(join(SCRIPT_DIR, `${id}.json`), 'utf8'))));   // Hash des kanonisierten JSON: unabhängig von Zeilenenden/Einrückung
  const MAX_TAKES = Math.max(TAKES, Number(opt('--max-takes', TAKES)));
  const est = estimate(scripts, TAKES), total = est.reduce((n, e) => n + e.live + e.tts, 0);
  const ceil = estimate(scripts, MAX_TAKES), ceilTotal = ceil.reduce((n, e) => n + e.live + e.tts, 0);
  console.log(`Skripte: ${scripts.length}, Takes je Skript: ${TAKES}, Modell Live: ${process.env.OPENAI_LIVE_MODEL || '(aus .env, Standard gpt-live-1.1)'}, Stimme: ${LIVE_VOICE}, TTS: ${TTS_MODEL}`);
  for (const e of est) console.log(`  ${e.id.padEnd(11)} ${String(e.turns).padStart(2)} Beiträge, ≈ ${String(e.sec).padStart(3)} s Sprechzeit, Live ≈ ${String(e.liveSec).padStart(3)} s/Take → ${e.live.toFixed(2)} $ + TTS ≤ ${e.tts.toFixed(2)} $`);
  console.log(`Geschätzte Gesamtkosten (${TAKES} Takes je Skript, Preisseite 2026-12-19): ${total.toFixed(2)} USD`);
  console.log(`Obergrenze bei bis zu ${MAX_TAKES} Takes je Skript (nur falls Takes verworfen werden): ${ceilTotal.toFixed(2)} USD, Limit ${LIMIT_USD} USD, API: ${scripts.length * TAKES}–${scripts.length * MAX_TAKES} Live-Sitzungen, ${scripts.reduce((n, s) => n + s.turns.filter((t) => t.who === 'an').length, 0)} TTS-Aufrufe (gecacht)`);
  if (ceilTotal > LIMIT_USD) { console.error('Schätzung überschreitet das Limit – Abbruch.'); process.exit(2); }
  if (!real && !fake && !fromCache) { console.log('Trockenlauf beendet (nichts erzeugt, kein Netz).'); return; }

  let ttsFn, connect, clock, model = 'mock', env = {};
  if (real) {
    if (process.env.TELVO_ALLOW_REAL_AUDIO !== '1') { console.error('Echte Erzeugung ist kostenpflichtig und nicht freigegeben (TELVO_ALLOW_REAL_AUDIO=1 fehlt). Es wurde nichts gesendet.'); process.exit(4); }
    env = loadEnvKey(); const key = process.env.OPENAI_API_KEY || env.OPENAI_API_KEY;
    if (!key) { console.error('OPENAI_API_KEY nicht gefunden (Umgebung oder lokale .env). Abbruch.'); process.exit(3); }
    model = process.env.OPENAI_LIVE_MODEL || env.OPENAI_LIVE_MODEL || 'gpt-live-1.1';
    ttsFn = createTts({ key, model: TTS_MODEL }); connect = connectReal({ key });
  }
  const OUT = opt('--out', SRC === 'v2' ? join(ROOT, 'audio', '.cache', 'v2-out') : real ? join(ROOT, 'public', 'audio') : join(ROOT, 'audio', '.cache', fromCache ? 'optimiert-out' : 'fake-out'));
  const CACHE = join(ROOT, 'audio', '.cache', opt('--cache', SRC === 'v2' ? (real || fromCache ? 'prod-v2' : 'fake-v2') : real || fromCache ? 'prod' : 'fake'));
  /* Schutz vor Vermischung: V2-Läufe schreiben nie in den Cache der veröffentlichten V1-Takes und nur mit gesonderter Freigabe in public/audio. */
  if (SRC === 'v2' && !/^(prod-v2|fake-v2|v2[\w-]*)$/.test(basename(CACHE))) throw new Error('V2 darf nur einen V2-Cache verwenden (prod-v2, fake-v2 oder v2*).');
  if (SRC === 'v2' && resolve(OUT).toLowerCase() === resolve(ROOT, 'public', 'audio').toLowerCase() && process.env.TELVO_PUBLISH_V2 !== '1') throw new Error('V2-Aufnahmen werden nicht nach public/audio geschrieben (TELVO_PUBLISH_V2=1 fehlt – erst nach Hörprüfung und ausdrücklicher Freigabe).');   // 'real' = Smoke-Test-Rohdaten (Referenz, wird nie überschrieben)
  if (real && CACHE.endsWith('real')) throw new Error("Cache 'real' ist die Smoke-Test-Referenz und wird nicht überschrieben.");
  if (fromCache) { env = loadEnvKey(); model = process.env.OPENAI_LIVE_MODEL || env.OPENAI_LIVE_MODEL || 'gpt-live-1.1'; }   // nur Modellname fürs Manifest; Schlüssel wird nicht verwendet
  mkdirSync(OUT, { recursive: true }); mkdirSync(CACHE, { recursive: true });
  const manifest = { erzeugt: new Date().toISOString(), modell: real || fromCache ? `${model} + ${TTS_MODEL}` : 'FAKE-Testtöne', modus: real || fromCache ? 'real' : 'fake', review: 'offen',
    kennzeichnung: 'Inszeniertes Beispielgespräch mit KI-Stimmen: Der Assistent ist eine echte KI-Sprachausgabe, der Anrufer eine synthetische Stimme. Gestellte Situation, keine echten Personen.', gespraeche: {} };
  let spent = 0, ttsChars = 0, failed = 0;
  const ttsDir = join(ROOT, 'audio', '.cache', 'tts');
  /* Anruferzeilen werden gecacht (Schlüssel: Modell, Stimme, Anweisung, Text) – weitere Takes kosten kein TTS mehr. */
  const callerTts = real ? async (text, o) => {
    const f = join(ttsDir, `${sha(`${TTS_MODEL}|${o.voice}|${o.instructions}|${text}`).slice(0, 24)}.pcm`);
    if (existsSync(f)) return readFileSync(f);
    const b = await ttsFn(text, o); ttsChars += text.length; mkdirSync(ttsDir, { recursive: true }); writeFileSync(f, b); return b;
  } : mockTts;
  const report = {};
  for (const s of scripts) {
    const recs = [], budget = est.find((e) => e.id === s.id);
    for (let k = 1; k <= MAX_TAKES; k++) {
      if (k > TAKES && recs.some((x) => x.validation?.ok)) break;                       // Zusatz-Takes nur, wenn noch kein gültiger da ist
      const dir = join(CACHE, `${s.id}-take${k}`); mkdirSync(dir, { recursive: true });
      const file = join(dir, 'result.json');
      let rec;
      try {
        if (fromCache || (existsSync(file) && flag('--reuse'))) { if (!existsSync(file)) throw new Error(`Take nicht im Cache: ${file} (es wird nichts neu erzeugt).`); rec = JSON.parse(readFileSync(file, 'utf8')); if (rec.skriptSha256 && rec.skriptSha256 !== scriptSha(s.id)) throw new Error(`Cache-Take gehört zu einer anderen Skriptfassung (${s.id}) – nicht wiederverwendet.`); if (!rec.skriptSha256 && SRC === 'v2') throw new Error(`Cache-Take ohne Skriptfassung darf nicht für V2 verwendet werden (${s.id}).`); }
        else {
          if (real && spent + budget.liveTake + (k === 1 ? budget.tts : 0) > LIMIT_USD) { console.log(`  ! ${s.id} take ${k} übersprungen: Kostenlimit ${LIMIT_USD} $ würde überschritten.`); break; }
          const answers = s.turns.filter((t) => t.who === 'ki').map((t) => t.text);
          const live = real ? { connect, clock: realClock(), model, voice: LIVE_VOICE } : { connect: mockLiveConnect(answers), clock: virtualClock(), model, voice: 'mock' };
          const before = ttsChars; let produced;
          try { produced = await produce(s, { tts: callerTts, ...live, log: (m) => console.log(`    ${s.id} take ${k}: ${m}`) }); }
          catch (e) { if (e.diag) { writeFileSync(join(dir, 'diag.json'), JSON.stringify(e.diag, null, 1)); console.error(`    Diagnose (nur Zähler): ${JSON.stringify(e.diag)}`); } if (real) spent += ((e.diag?.dauerSek || 0) / 60) * LIVE_USD_PER_MIN; throw e; }
          const { call } = produced, a = assemble(call), secs = call.usageSeconds ?? call.durationSec;
          const cost = real ? (secs / 60) * LIVE_USD_PER_MIN + (ttsChars - before) * TTS_USD_PER_CHAR : 0; spent += cost;
          writeFileSync(join(dir, 'mix.wav'), wav(a.pcm));
          rec = { take: k, skriptSha256: scriptSha(s.id), modell: model, durationSec: a.durationSec, marks: a.marks, liveSeconds: +secs.toFixed(1), kostenObergrenzeUsd: +cost.toFixed(3), usage: call.usage };
          writeFileSync(file, JSON.stringify(rec, null, 1));
        }
        /* Endbearbeitung je Take (Cache bleibt Rohmaterial): Anfangsstille kürzen, Zeitmarken verschieben, MP3, Wellenform aus dem fertigen MP3, Prüfung. */
        const raw = readFileSync(join(dir, 'mix.wav')).subarray(44);
        const { pcm, offsetSec } = trimLeading(raw), shift = (x) => +Math.max(0, x - offsetSec).toFixed(2);
        const marks = rec.marks.map((t) => ({ ...t, start: shift(t.start), end: shift(t.end) }));
        const fin = join(dir, 'final.mp3'), enc = encode(pcm, fin), finalPcm = decode(fin);
        const validation = validateTake({ script: s, marks, durationSec: enc.duration, loud: enc, leadSec: marks[0].start });
        Object.assign(rec, { final: fin, marks: undefined, validation, entry: { dauerSekunden: +enc.duration.toFixed(1), peaks: peaks(finalPcm), turns: marks, anfangsstilleGekuerztSek: +offsetSec.toFixed(2),
          lautheit: { ziel: LOUD.I, vorher: enc.vorher, nachher: enc.nachher, gainDb: enc.gainDb }, liveSekunden: rec.liveSeconds, kostenObergrenzeUsd: rec.kostenObergrenzeUsd } });
        console.log(`  ${validation.ok ? '✔' : '✘'} ${s.id} take ${k}: ${enc.duration.toFixed(1)} s, Live ${rec.liveSeconds} s, ${enc.nachher.I} LUFS, Score ${validation.score}${validation.failures.length ? ' | ' + validation.failures.join('; ') : ''}${validation.warnings.length ? ' | Hinweise: ' + validation.warnings.join('; ') : ''}`);
      } catch (e) {
        console.error(`  ✘ ${s.id} take ${k} verworfen: ${e.message}`); rec = { take: k, validation: { ok: false, score: 0, failures: [e.message], warnings: [] } };
        if (fromCache) throw e;
      }
      recs.push(rec);
    }
    const valid = recs.filter((x) => x.validation.ok).sort((x, y) => y.validation.score - x.validation.score || x.validation.warnings.length - y.validation.warnings.length || x.take - y.take);
    report[s.id] = recs.map((x) => ({ take: x.take, gueltig: x.validation.ok, score: x.validation.score, fehler: x.validation.failures, hinweise: x.validation.warnings, abdeckung: x.validation.abdeckung }));
    if (!valid.length) { failed++; console.error(`  ✘✘ ${s.id}: KEIN gültiger Take (${recs.length} versucht) – nicht eingebunden.`); continue; }
    const chosen = valid[0], out = join(OUT, `${s.id}.mp3`); copyFileSync(chosen.final, out);
    const bytes = readFileSync(out);
    manifest.gespraeche[s.id] = { datei: `${s.id}.mp3`, bytes: bytes.length, sha256: sha(bytes), take: chosen.take, takesGesamt: recs.length, takesGueltig: valid.length, auswahl: report[s.id],
      stimmen: { assistent: real ? LIVE_VOICE : 'mock', anrufer: s.caller.voice }, skript: { quelle: `audio/${SRC === 'v2' ? 'scripts-v2' : 'scripts'}/${s.id}.json`, version: SRC, sha256: scriptSha(s.id) }, ...chosen.entry };
    console.log(`  → ${s.id}.mp3 ${chosen.entry.dauerSekunden} s, ${(bytes.length / 1024).toFixed(0)} KB (Take ${chosen.take} von ${recs.length}, Score ${chosen.validation.score})`);
  }
  if (!failed && (real || fromCache)) manifest.review = 'technisch-geprueft';          // Hörprüfung durch Menschen steht trotzdem aus
  /* Teil-Läufe (--only): bereits vorhandene Einträge anderer Gespräche im selben Ausgabeordner bleiben erhalten. */
  try { const prev = JSON.parse(readFileSync(join(OUT, 'manifest.json'), 'utf8')); if (prev.modus === manifest.modus) { const same = (g) => (g?.skript?.version || 'v1') === SRC; const keep = Object.fromEntries(Object.entries(prev.gespraeche).filter(([, g]) => same(g))); manifest.gespraeche = { ...keep, ...manifest.gespraeche };   /* V1- und V2-Einträge werden nie in einem Manifest gemischt */ manifest.auswahlBericht = { ...prev.auswahlBericht }; manifest.kostenObergrenzeUsd = +((prev.kostenObergrenzeUsd || 0)).toFixed(2); } } catch { /* kein Vorgänger */ }
  if (real || fromCache) manifest.review = Object.keys(manifest.gespraeche).length >= 5 ? 'technisch-geprueft' : Object.keys(manifest.gespraeche).length ? 'teilweise-technisch-geprueft' : 'offen';   // eingetragen werden nur Gespräche mit gültigem Take
  manifest.auswahlBericht = { ...manifest.auswahlBericht, ...report }; manifest.tts = { zeichenNeu: ttsChars };
  manifest.kostenObergrenzeUsd = +((manifest.kostenObergrenzeUsd || 0) + spent).toFixed(2);
  writeFileSync(join(OUT, 'manifest.json'), JSON.stringify(manifest, null, 1));
  console.log(fromCache ? `Fertig (aus dem Cache nachbearbeitet, kein API-Aufruf): ${OUT}` : real ? `Fertig. Kosten laut Sitzungsdaten/Zeichenzahl (Obergrenze): ${spent.toFixed(2)} USD, neue TTS-Zeichen: ${ttsChars} (verbindlich: OpenAI-Abrechnung). review: ${manifest.review}.` : `Fertig (FAKE, ${OUT}) – nicht ausliefern.`);
  if (failed) { console.error(`${failed} Skript(e) ohne gültigen Take.`); process.exit(1); }
}

if (process.argv[1]?.endsWith('audio-build.mjs')) {
  main().catch((e) => { console.error(`Fehler: ${e.message}`); process.exit(1); });
}
