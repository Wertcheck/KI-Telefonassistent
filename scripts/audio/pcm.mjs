/* PCM-Hilfen für die Beispielgespräche: 16-Bit little-endian, mono, 24 kHz (Format von GPT-Live und OpenAI-TTS "pcm").
   Reines JavaScript, keine Abhängigkeiten. Nur das Enkodieren zu MP3 braucht später ffmpeg. */
export const SR = 24000;
const clamp16 = (v) => (v > 32767 ? 32767 : v < -32768 ? -32768 : v);

export const samplesOf = (buf) => buf.length >> 1;
export const secondsOf = (buf) => samplesOf(buf) / SR;
export const silence = (sec) => Buffer.alloc(Math.round(sec * SR) * 2);

/** Sprachähnliche Testtöne (NUR für Mock/QA): Silbenhüllkurve, deterministisch je Text. */
export function mockSpeech(text, { pitch = 220, rate = 14 } = {}) {
  const sec = Math.max(0.8, text.length / rate), n = Math.round(sec * SR), out = Buffer.alloc(n * 2);
  let seed = 0; for (const ch of text) seed = (seed * 31 + ch.charCodeAt(0)) >>> 0;
  for (let i = 0; i < n; i++) {
    const t = i / SR, syl = Math.pow(Math.abs(Math.sin(Math.PI * t * 3.6 + (seed % 7))), 0.8);
    const edge = Math.min(1, t / 0.03, (sec - t) / 0.05);
    out.writeInt16LE(Math.round(Math.sin(2 * Math.PI * pitch * t) * 7000 * syl * edge), i * 2);
  }
  return out;
}

export function fadeOut(buf, ms) {
  const n = Math.min(samplesOf(buf), Math.round((ms / 1000) * SR)), out = Buffer.from(buf), start = samplesOf(buf) - n;
  for (let i = 0; i < n; i++) out.writeInt16LE(Math.round(out.readInt16LE((start + i) * 2) * (1 - (i + 1) / n)), (start + i) * 2);
  return out;
}

/** Effektivwert eines Blocks (0–32768), zur Erkennung von Sprache vs. Stille. */
export function rms(buf) {
  const n = samplesOf(buf); if (!n) return 0; let s = 0;
  for (let i = 0; i < n; i++) { const v = buf.readInt16LE(i * 2); s += v * v; }
  return Math.sqrt(s / n);
}

/** Legt Spuren auf eine Zeitachse: events = [{ start (Sek.), pcm }]. Summe mit Begrenzung. Gibt { pcm, durationSec }. */
export function mix(events, tailSec = 0.6) {
  const end = Math.max(0, ...events.map((e) => e.start + secondsOf(e.pcm))) + tailSec, n = Math.ceil(end * SR);
  const acc = new Int32Array(n);
  for (const e of events) { const off = Math.round(e.start * SR), m = samplesOf(e.pcm); for (let i = 0; i < m; i++) acc[off + i] += e.pcm.readInt16LE(i * 2); }
  const out = Buffer.alloc(n * 2); for (let i = 0; i < n; i++) out.writeInt16LE(clamp16(acc[i]), i * 2);
  return { pcm: out, durationSec: n / SR };
}

/** Wellenform: `bars` Werte 0–1 (Spitzenpegel je Abschnitt, auf den lautesten Wert normiert, Wurzel für bessere Lesbarkeit). */
export function peaks(buf, bars = 96) {
  const n = samplesOf(buf), per = Math.max(1, Math.floor(n / bars)), raw = [];
  for (let b = 0; b < bars; b++) { let p = 0; for (let i = b * per; i < Math.min(n, (b + 1) * per); i++) p = Math.max(p, Math.abs(buf.readInt16LE(i * 2))); raw.push(p); }
  const top = Math.max(1, ...raw);
  return raw.map((p) => +Math.sqrt(p / top).toFixed(2));
}

export const toBase64 = (buf) => buf.toString('base64');
export const fromBase64 = (s) => { const b = Buffer.from(s, 'base64'); return b.length & 1 ? b.subarray(0, b.length - 1) : b; };

/** WAV-Container (nur für Prüfdateien im Cache). */
export function wav(buf) {
  const h = Buffer.alloc(44); h.write('RIFF', 0); h.writeUInt32LE(36 + buf.length, 4); h.write('WAVEfmt ', 8); h.writeUInt32LE(16, 16);
  h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22); h.writeUInt32LE(SR, 24); h.writeUInt32LE(SR * 2, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34);
  h.write('data', 36); h.writeUInt32LE(buf.length, 40); return Buffer.concat([h, buf]);
}

/** Kürzt die Anfangsstille auf keepSec. Erster Block mit Sprache (Effektivwert > rmsThr in 20-ms-Fenstern) bestimmt den Einsatz.
 *  Gibt { pcm, offsetSec } zurück – offsetSec ist die abgeschnittene Dauer (alle Zeitmarken um diesen Wert nach vorn schieben). */
export function trimLeading(buf, { keepSec = 0.5, rmsThr = 350 } = {}) {
  const w = Math.round(SR * 0.02) * 2;
  let onset = buf.length;
  for (let o = 0; o + w <= buf.length; o += w) if (rms(buf.subarray(o, o + w)) > rmsThr) { onset = o; break; }
  const cut = Math.max(0, Math.floor((onset / 2 / SR - keepSec) * SR)) * 2;
  return { pcm: buf.subarray(cut), offsetSec: cut / 2 / SR };
}
