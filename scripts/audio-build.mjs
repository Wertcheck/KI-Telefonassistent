#!/usr/bin/env node
/**
 * Telvo – Beispielgespräche produzieren (Skripte audio/scripts/*.json → public/audio/<id>.mp3 + manifest.json).
 *
 *   node scripts/audio-build.mjs                 Trockenlauf: Skripte prüfen, Kosten schätzen (kein Netz, kein Schlüssel)
 *   node scripts/audio-build.mjs --fake [--out d] Pipeline-Test mit Testtönen (NUR für QA, nie ausliefern)
 *   OPENAI_API_KEY=… node scripts/audio-build.mjs --real [--only id,id]
 *
 * Echt: ausschließlich OpenAI Text-to-Speech (/v1/audio/speech). Kein GPT-Live, kein Telefonanbieter.
 * Der Schlüssel wird nur aus der Umgebung gelesen und nie ausgegeben. Kostenlimit hart bei LIMIT_USD (Standard 10).
 */
import { readFileSync, writeFileSync, mkdirSync, existsSync, readdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const flag = (n) => args.includes(n);
const opt = (n, d) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : d; };

const MODEL = process.env.TELVO_TTS_MODEL || 'gpt-4o-mini-tts';
const ASSISTANT_VOICE = process.env.TELVO_TTS_ASSISTANT_VOICE || 'marin';
const LIMIT_USD = Number(process.env.TELVO_AUDIO_LIMIT_USD || 10);
/* Obergrenze je Zeichen: höchster dokumentierter OpenAI-TTS-Preis (tts-1-hd, 30 $/1 Mio. Zeichen) – bewusst konservativ.
   Der echte Preis von gpt-4o-mini-tts liegt laut Preisseite darunter (Token-basiert, ca. 0,015 $/Min); verbindlich ist die OpenAI-Abrechnung. */
const USD_PER_CHAR_UPPER = 30 / 1e6;
const SAFETY = 3;

const STYLE = {
  ki: 'Sprich Deutsch (Deutschland) als freundliche, kompetente Telefonassistentin: warm, ruhig, klar, natürliches Gesprächstempo, kein Werbesprecher-Ton, Zahlen und Telefonnummern deutlich und in kleinen Gruppen.',
  an: (s) => `Sprich Deutsch (Deutschland) wie ein echter Mensch am Telefon, spontan und alltäglich, leichte Zögerer erlaubt, nicht vorgelesen. Rolle: ${s}.`,
};

const dir = join(ROOT, 'audio', 'scripts');
const only = opt('--only', '')?.split(',').filter(Boolean);
const scripts = readdirSync(dir).filter((f) => f.endsWith('.json')).map((f) => JSON.parse(readFileSync(join(dir, f), 'utf8')))
  .filter((s) => !only?.length || only.includes(s.id));
if (!scripts.length) throw new Error('Keine Skripte gefunden.');

const chars = scripts.reduce((n, s) => n + s.turns.reduce((m, t) => m + t.text.length, 0), 0);
const estimate = chars * USD_PER_CHAR_UPPER * SAFETY;
console.log(`Skripte: ${scripts.length}, Zeichen: ${chars}, geschätzte Obergrenze: ${estimate.toFixed(2)} USD (Limit ${LIMIT_USD} USD)`);
if (estimate > LIMIT_USD) { console.error('Geschätzte Kosten überschreiten das Limit – Abbruch.'); process.exit(2); }
for (const s of scripts) {
  const words = s.turns.reduce((n, t) => n + t.text.split(/\s+/).length, 0);
  console.log(`  ${s.id.padEnd(11)} ${String(s.turns.length).padStart(2)} Redebeiträge, ${words} Wörter, ≈ ${Math.round(words / 2.5)} s`);
}
if (!flag('--real') && !flag('--fake')) { console.log('Trockenlauf beendet (nichts erzeugt).'); process.exit(0); }

const real = flag('--real');
const key = process.env.OPENAI_API_KEY;
if (real && !key) { console.error('OPENAI_API_KEY ist nicht gesetzt (Schlüssel nur lokal verwenden). Abbruch.'); process.exit(3); }
const OUT = opt('--out', join(ROOT, 'public', 'audio'));
const CACHE = join(ROOT, 'audio', '.cache', real ? 'real' : 'fake');
mkdirSync(OUT, { recursive: true }); mkdirSync(CACHE, { recursive: true });
const ff = (a) => execFileSync('ffmpeg', ['-v', 'error', '-y', ...a], { stdio: ['ignore', 'inherit', 'inherit'] });
const probe = (f) => Number(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', f]).toString());
const sha = (b) => createHash('sha256').update(b).digest('hex');

let spent = 0;
async function speak(turn, s, idx) {
  const voice = turn.who === 'ki' ? ASSISTANT_VOICE : s.caller.voice;
  const instr = turn.who === 'ki' ? STYLE.ki : STYLE.an(s.caller.stil);
  const file = join(CACHE, `${s.id}-${String(idx).padStart(2, '0')}-${sha(`${MODEL}|${voice}|${instr}|${turn.text}`).slice(0, 12)}.wav`);
  if (existsSync(file)) return file;
  if (!real) { ff(['-f', 'lavfi', '-i', `sine=frequency=${turn.who === 'ki' ? 220 : 330}:duration=${Math.max(1, turn.text.length / 15)}`, '-ar', '24000', '-ac', '1', file]); return file; }
  const cost = turn.text.length * USD_PER_CHAR_UPPER * SAFETY;
  if (spent + cost > LIMIT_USD) throw new Error('Kostenlimit würde überschritten – Abbruch.');
  spent += cost;
  const r = await fetch('https://api.openai.com/v1/audio/speech', {
    method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
    body: JSON.stringify({ model: MODEL, voice, input: turn.text, instructions: instr, response_format: 'wav' }),
  });
  if (!r.ok) throw new Error(`TTS-Fehler ${r.status} (Turn ${idx + 1}, ${s.id})`); // Antwort-Body nie ausgeben
  writeFileSync(file, Buffer.from(await r.arrayBuffer()));
  return file;
}

const manifest = { erzeugt: new Date().toISOString(), modell: real ? MODEL : 'FAKE-Testtöne', kennzeichnung: 'Beispielgespräch mit synthetischen KI-Stimmen, gestellte Situation, keine echten Personen.', gespraeche: {} };
for (const s of scripts) {
  const files = []; const marks = []; let t = 0; const list = [];
  for (let i = 0; i < s.turns.length; i++) {
    const f = await speak(s.turns[i], s, i);
    const d = probe(f);
    // kurze, deterministische Gesprächspausen; Sprecherwechsel etwas länger als Fortsetzung desselben Sprechers
    const same = i > 0 && s.turns[i - 1].who === s.turns[i].who;
    const gap = i === 0 ? 0.25 : same ? 0.22 : 0.28 + (parseInt(sha(s.id + i).slice(0, 2), 16) / 255) * 0.32;
    if (i) { const g = join(CACHE, `gap-${Math.round(gap * 1000)}.wav`); if (!existsSync(g)) ff(['-f', 'lavfi', '-i', 'anullsrc=r=24000:cl=mono', '-t', String(gap), g]); list.push(g); t += gap; }
    marks.push({ who: s.turns[i].who, start: +t.toFixed(2), end: +(t + d).toFixed(2) }); t += d; list.push(f); files.push(f);
  }
  const lst = join(CACHE, `${s.id}.txt`); writeFileSync(lst, list.map((f) => `file '${f}'`).join('\n'));
  const out = join(OUT, `${s.id}.mp3`);
  // Zusammenfügen, sanfte Telefon-Bandbreite (kein Roboterklang), einheitliche Lautheit -16 LUFS, True Peak -1,5 dB
  ff(['-f', 'concat', '-safe', '0', '-i', lst, '-af', 'highpass=f=90,lowpass=f=7600,loudnorm=I=-16:TP=-1.5:LRA=7', '-ar', '44100', '-ac', '1', '-c:a', 'libmp3lame', '-b:a', '80k', out]);
  const dur = probe(out); const bytes = readFileSync(out);
  manifest.gespraeche[s.id] = { datei: `${s.id}.mp3`, dauerSekunden: +dur.toFixed(1), bytes: bytes.length, sha256: sha(bytes), stimmen: { ki: ASSISTANT_VOICE, anrufer: s.caller.voice }, zeichen: s.turns.reduce((n, x) => n + x.text.length, 0), turns: marks };
  console.log(`✔ ${s.id}: ${dur.toFixed(1)} s, ${(bytes.length / 1024).toFixed(0)} KB`);
}
manifest.kostenObergrenzeUsd = real ? +spent.toFixed(2) : 0;
writeFileSync(join(OUT, 'manifest.json'), JSON.stringify(manifest, null, 1));
console.log(real ? `Fertig. Kosten-Obergrenze dieser Produktion: ${spent.toFixed(2)} USD (verbindlich: OpenAI-Abrechnung).` : 'Fertig (FAKE – nicht ausliefern).');
