/* Sichere Textextraktion für Kundendokumente (DOCX, PDF, TXT/MD/CSV) – ohne externe Abhängigkeiten, ohne OCR.
   Grundsätze: Die Datei wird nur im Arbeitsspeicher gelesen (nie auf Platte entpackt, keine Pfadauflösung), es wird nichts ausgeführt (kein JavaScript, keine
   eingebetteten Dateien), jede Stufe hat harte Grenzen (Größe, Einträge, Kompressionsverhältnis, Seiten, Objekte, Ausgabe, Zeit). Fehler werden als ExtractError
   mit verständlicher Kundenmeldung gemeldet – nie als Absturz. `extractDocument` läuft in einem Worker-Thread mit Speicher- und Zeitlimit (hartes Abbrechen).
   Rückgabe: { text, pages?, warnings[] }. Gescannte PDFs ohne Textebene → ExtractError('kein_text'); verschlüsselte → ExtractError('verschluesselt'). */
import zlib from 'node:zlib';
import { Worker } from 'node:worker_threads';

export const EXTRACT_LIMITS = {
  maxTextChars: 200000, maxPages: 100, maxObjects: 20000, maxStreams: 3000,
  maxInflateBytes: 8 * 1048576, maxInflateTotal: 48 * 1048576,        // je Stream / insgesamt (PDF)
  zip: { maxEntries: 2000, maxEntryBytes: 24 * 1048576, maxRatio: 200, ratioFloor: 1048576, maxDeclaredTotal: 512 * 1048576 },
  deadlineMs: 6000, workerTimeoutMs: 10000, workerMemoryMb: 256, maxParallel: 2, maxWaitPerTenant: 2, maxQueue: 20,
};

export class ExtractError extends Error {
  constructor(code, message) { super(message); this.name = 'ExtractError'; this.code = code; }
}
const fail = (code, msg) => { throw new ExtractError(code, msg); };

function makeClock(ms) { const end = Date.now() + ms; let n = 0; return () => { if ((++n & 255) === 0 && Date.now() > end) fail('zu_komplex', 'Die Datei ist zu umfangreich, um sie automatisch auszulesen.'); }; }

/* ── Text normalisieren ── */
/** Entfernt Leerzeichen/Tabs am Zeilenende und kürzt Leerzeilen auf höchstens eine – bewusst OHNE Regex (lineare Laufzeit; die frühere Regex /[ \t]+\n/ war quadratisch: ReDoS). */
function squeezeLines(t) {
  const lines = t.split('\n'), out = []; let blank = 0;
  for (const l of lines) {
    let e = l.length; while (e > 0) { const c = l.charCodeAt(e - 1); if (c === 32 || c === 9) e--; else break; }
    if (e === 0) { if (++blank > 1) continue; out.push(''); } else { blank = 0; out.push(e === l.length ? l : l.slice(0, e)); }
  }
  return out.join('\n');
}
const endsWs = (s) => { const c = s.charCodeAt(s.length - 1); return c === 32 || c === 9 || c === 10 || c === 13 || c === 12 || c === 11 || c === 0xa0 || c === 0xfeff || (c >= 0x2000 && c <= 0x200a) || c === 0x2028 || c === 0x2029 || c === 0x202f || c === 0x205f || c === 0x3000 || c === 0x1680; };
/** Textblöcke zwischen zwei Markierungen ohne Regex (kein Rücksetzen/Backtracking, Fortschritt je Schritt garantiert). */
function* blocksBetween(text, start, end) {
  let i = 0;
  while (true) { const a = text.indexOf(start, i); if (a < 0) return; const from = a + start.length; const b = text.indexOf(end, from); if (b < 0) return; yield text.slice(from, b); i = b + end.length; }
}
export function normalizeText(s, warnings = []) {
  let t = String(s).replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069\u200b-\u200f\ufeff\ufffe\uffff]/g, '');
  try { t = t.normalize('NFC'); } catch { /* nie */ }
  t = squeezeLines(t).trim();
  if (t.length > EXTRACT_LIMITS.maxTextChars) { t = t.slice(0, EXTRACT_LIMITS.maxTextChars); warnings.push(`Der Text wurde nach ${EXTRACT_LIMITS.maxTextChars.toLocaleString('de-DE')} Zeichen gekürzt.`); }
  return t;
}

/* ── TXT / MD / CSV ── */
const CP1252 = '\u20ac\u0081\u201a\u0192\u201e\u2026\u2020\u2021\u02c6\u2030\u0160\u2039\u0152\u008d\u017d\u008f\u0090\u2018\u2019\u201c\u201d\u2022\u2013\u2014\u02dc\u2122\u0161\u203a\u0153\u009d\u017e\u0178';
const decodeCp1252 = (buf) => { let o = ''; for (let i = 0; i < buf.length; i++) { const b = buf[i]; o += b >= 0x80 && b <= 0x9f ? CP1252[b - 0x80] : String.fromCharCode(b); } return o; };

/** Entscheidet eindeutig UTF-8 / Windows-1252 oder lehnt als Binärdatei ab. */
export function decodeTextFile(buf, warnings = []) {
  const b = buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf ? buf.subarray(3) : buf;
  if (b.includes(0)) fail('binaer', 'Die Textdatei enthält Binärdaten oder ist nicht UTF-8-kodiert.');
  try { return new TextDecoder('utf-8', { fatal: true }).decode(b); } catch { /* weiter mit cp1252-Prüfung */ }
  let high = 0, undef = 0, ctrl = 0;
  for (const x of b) { if (x >= 0x80) high++; if (x === 0x81 || x === 0x8d || x === 0x8f || x === 0x90 || x === 0x9d) undef++; if (x < 0x20 && x !== 9 && x !== 10 && x !== 13) ctrl++; }
  if (undef || ctrl || high > b.length * 0.3) fail('binaer', 'Die Textdatei ist nicht UTF-8-kodiert oder enthält Binärdaten.');
  warnings.push('Die Datei war in Windows-1252 kodiert und wurde in UTF-8 umgewandelt.');
  return decodeCp1252(b);
}

/* ── ZIP (nur lesen, nur ein Eintrag) ── */
function readZipEntry(buf, wanted, clock) {
  const L = EXTRACT_LIMITS.zip;
  if (buf.length < 22) fail('beschaedigt', 'Die Datei ist beschädigt oder abgeschnitten.');
  let eocd = -1; const stop = Math.max(0, buf.length - 22 - 65535);
  for (let i = buf.length - 22; i >= stop; i--) { if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; } }
  if (eocd < 0) fail('beschaedigt', 'Die Datei ist beschädigt oder abgeschnitten.');
  if (eocd >= 20 && buf.readUInt32LE(eocd - 20) === 0x07064b50) fail('nicht_unterstuetzt', 'Dieses Dateiformat (Zip64) wird nicht unterstützt.');
  const disk = buf.readUInt16LE(eocd + 4), cdDisk = buf.readUInt16LE(eocd + 6), count = buf.readUInt16LE(eocd + 10), cdSize = buf.readUInt32LE(eocd + 12), cdOff = buf.readUInt32LE(eocd + 16);
  if (disk || cdDisk) fail('nicht_unterstuetzt', 'Mehrteilige Archive werden nicht unterstützt.');
  if (count === 0xffff || cdSize === 0xffffffff || cdOff === 0xffffffff) fail('nicht_unterstuetzt', 'Dieses Dateiformat (Zip64) wird nicht unterstützt.');
  if (count > L.maxEntries) fail('unsicher', 'Die Datei enthält auffällig viele Einträge und wird aus Sicherheitsgründen nicht gelesen.');
  if (cdOff + cdSize > eocd) fail('beschaedigt', 'Die Datei ist beschädigt oder abgeschnitten.');
  let p = cdOff, found = null, declared = 0;
  for (let n = 0; n < count; n++) {
    clock();
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== 0x02014b50) fail('beschaedigt', 'Die Datei ist beschädigt.');
    const flags = buf.readUInt16LE(p + 8), method = buf.readUInt16LE(p + 10), csize = buf.readUInt32LE(p + 20), usize = buf.readUInt32LE(p + 24);
    const nl = buf.readUInt16LE(p + 28), el = buf.readUInt16LE(p + 30), cl = buf.readUInt16LE(p + 32), off = buf.readUInt32LE(p + 42);
    if (p + 46 + nl + el + cl > buf.length) fail('beschaedigt', 'Die Datei ist beschädigt.');
    const name = buf.toString('utf8', p + 46, p + 46 + nl);
    if (csize === 0xffffffff || usize === 0xffffffff || off === 0xffffffff) fail('nicht_unterstuetzt', 'Dieses Dateiformat (Zip64) wird nicht unterstützt.');
    if (/(^|[\\/])\.\.([\\/]|$)|^[\\/]|\\|:|\u0000/.test(name)) fail('unsicher', 'Die Datei enthält unzulässige Pfadangaben und wird aus Sicherheitsgründen nicht gelesen.');
    declared += usize; if (declared > L.maxDeclaredTotal) fail('unsicher', 'Die Datei würde entpackt unverhältnismäßig groß (mögliche ZIP-Bombe) und wird nicht gelesen.');
    if (name === wanted) { if (found) fail('unsicher', 'Die Datei enthält mehrdeutige Einträge und wird nicht gelesen.'); found = { flags, method, csize, usize, off }; }
    p += 46 + nl + el + cl;
  }
  if (!found) fail('kein_docx', 'Die Datei ist kein gültiges Word-Dokument (DOCX).');
  if (found.flags & 1 || found.flags & 0x40) fail('verschluesselt', 'Die Datei ist passwortgeschützt oder verschlüsselt. Bitte ohne Passwortschutz erneut hochladen.');
  if (found.usize > L.maxEntryBytes) fail('unsicher', 'Der Dokumentinhalt ist unverhältnismäßig groß und wird nicht gelesen.');
  if (found.usize > L.ratioFloor && found.usize / Math.max(1, found.csize) > L.maxRatio) fail('unsicher', 'Die Datei ist auffällig stark komprimiert (mögliche ZIP-Bombe) und wird nicht gelesen.');
  if (found.off + 30 > buf.length || buf.readUInt32LE(found.off) !== 0x04034b50) fail('beschaedigt', 'Die Datei ist beschädigt.');
  const start = found.off + 30 + buf.readUInt16LE(found.off + 26) + buf.readUInt16LE(found.off + 28);
  if (start + found.csize > buf.length) fail('beschaedigt', 'Die Datei ist beschädigt oder abgeschnitten.');
  const data = buf.subarray(start, start + found.csize);
  if (found.method === 0) { if (found.csize !== found.usize) fail('beschaedigt', 'Die Datei ist beschädigt.'); return data; }
  if (found.method !== 8) fail('nicht_unterstuetzt', 'Dieses Dateiformat wird nicht unterstützt.');
  let out;
  try { out = zlib.inflateRawSync(data, { maxOutputLength: found.usize + 1 }); } catch (e) { fail(/larger than|ERR_BUFFER_TOO_LARGE/.test(String(e?.message) + String(e?.code)) ? 'unsicher' : 'beschaedigt', 'Der Dokumentinhalt ist beschädigt oder unverhältnismäßig groß.'); }
  if (out.length !== found.usize) fail('beschaedigt', 'Die Datei ist beschädigt.');
  return out;
}

/* ── DOCX: strikter Tokenizer für word/document.xml (kein XML-Parser, keine DTD/Entities) ── */
const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
function decodeEntities(s) {
  if (!s.includes('&')) return s;
  return s.replace(/&(#x[0-9a-fA-F]{1,6}|#[0-9]{1,7}|[a-z]{2,4});/g, (m, e) => {
    if (e[0] === '#') { const cp = e[1] === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10); return cp > 0 && cp <= 0x10ffff && !(cp >= 0xd800 && cp <= 0xdfff) ? String.fromCodePoint(cp) : ''; }
    return ENT[e] ?? m;
  });
}
export function docxXmlToText(xml, clock = () => {}, warnings = []) {
  if (/<!DOCTYPE|<!ENTITY/i.test(xml)) fail('unsicher', 'Das Dokument enthält unzulässige Strukturen (DTD) und wird nicht gelesen.');
  const out = []; let len = 0, i = 0, inT = false, skipDel = 0, fallback = 0, truncated = false;
  const push = (s) => { if (!s) return; out.push(s); len += s.length; if (len > EXTRACT_LIMITS.maxTextChars * 2) truncated = true; };
  while (i < xml.length && !truncated) {
    clock();
    const lt = xml.indexOf('<', i);
    if (lt < 0) { if (inT && !skipDel && !fallback) push(decodeEntities(xml.slice(i))); break; }
    if (inT && !skipDel && !fallback && lt > i) push(decodeEntities(xml.slice(i, lt)));
    if (xml.startsWith('<!--', lt)) { const e = xml.indexOf('-->', lt + 4); i = e < 0 ? xml.length : e + 3; continue; }
    if (xml.startsWith('<![CDATA[', lt)) { const e = xml.indexOf(']]>', lt + 9); if (inT && !skipDel && !fallback) push(xml.slice(lt + 9, e < 0 ? xml.length : e)); i = e < 0 ? xml.length : e + 3; continue; }
    // Tag-Ende unter Beachtung von Anführungszeichen
    let j = lt + 1, q = ''; while (j < xml.length) { const ch = xml[j]; if (q) { if (ch === q) q = ''; } else if (ch === '"' || ch === "'") q = ch; else if (ch === '>') break; j++; }
    if (j >= xml.length) break;
    const tag = xml.slice(lt + 1, j); i = j + 1;
    const selfClose = tag.endsWith('/'); const m = /^\/?([A-Za-z0-9_:.-]+)/.exec(tag); if (!m) continue;
    const closing = tag[0] === '/', name = m[1];
    if (name === 'w:t' && !closing) inT = !selfClose; else if (name === 'w:t') inT = false;
    else if (name === 'w:delText' || name === 'w:instrText') { if (closing) skipDel = Math.max(0, skipDel - 1); else if (!selfClose) skipDel++; }
    else if (name === 'mc:Fallback') { if (closing) fallback = Math.max(0, fallback - 1); else if (!selfClose) fallback++; }
    else if (!fallback) {
      if (closing) { if (name === 'w:p') push('\n'); else if (name === 'w:tc') push('\t'); else if (name === 'w:tr') push('\n'); }
      else if (name === 'w:tab' || name === 'w:ptab') push('\t');
      else if (name === 'w:br' || name === 'w:cr') push('\n');
      else if (name === 'w:noBreakHyphen') push('-');
    }
  }
  if (truncated) warnings.push('Der Text wurde gekürzt.');
  return out.join('');
}
function extractDocx(buf, clock, warnings) {
  const xml = readZipEntry(buf, 'word/document.xml', clock).toString('utf8');
  return { text: normalizeText(docxXmlToText(xml, clock, warnings), warnings) };
}

/* ── PDF ── */
const isWs = (c) => c === 32 || c === 10 || c === 13 || c === 9 || c === 12 || c === 0;
/** Liest den Wert hinter /Key (Dictionary, Array, Referenz oder Token) als Rohtext. */
function valueAfter(str, key) {
  const re = new RegExp(`/${key}(?![A-Za-z0-9_])\\s*`, 'g'); const m = re.exec(str); if (!m) return null;
  return readValue(str, m.index + m[0].length);
}
function readValue(s, i) {
  const c = s[i]; if (c === undefined) return null;
  if (c === '<' && s[i + 1] === '<') { const e = balanced(s, i, '<<', '>>'); return e < 0 ? null : s.slice(i, e); }
  if (c === '[') { const e = balanced(s, i, '[', ']'); return e < 0 ? null : s.slice(i, e); }
  const r = /^\d+\s+\d+\s+R\b/.exec(s.slice(i, i + 40)); if (r) return r[0];
  const t = /^[^\s/<>\[\]()]+|^\/[^\s/<>\[\]()]*/.exec(s.slice(i, i + 200)); return t ? t[0] : null;
}
function balanced(s, start, open, close) {
  let d = 0, i = start;
  while (i < s.length) {
    if (s[i] === '(') { let pd = 1; i++; while (i < s.length && pd) { if (s[i] === '\\') i++; else if (s[i] === '(') pd++; else if (s[i] === ')') pd--; i++; } continue; }
    if (s.startsWith(open, i)) { d++; i += open.length; continue; }
    if (s.startsWith(close, i)) { d--; i += close.length; if (d === 0) return i; continue; }
    i++;
  }
  return -1;
}
const refs = (v) => (v ? [...v.matchAll(/(\d{1,10})\s{1,10}\d{1,5}\s{1,10}R\b/g)].map((m) => Number(m[1])) : []);

function inflateLimited(data, max, state) {
  if (state.total > EXTRACT_LIMITS.maxInflateTotal) fail('zu_komplex', 'Die Datei ist zu umfangreich, um sie automatisch auszulesen.');
  try { const o = zlib.inflateSync(data, { maxOutputLength: max, finishFlush: zlib.constants.Z_SYNC_FLUSH }); state.total += o.length; return o; }
  catch (e) { if (e?.code === 'ERR_BUFFER_TOO_LARGE') { state.warn.add('Ein sehr großer Datenblock wurde übersprungen.'); return null; } return null; }
}
function decodeStream(dict, raw, state) {
  const f = valueAfter(dict, 'Filter'); if (!f) return raw;
  const filters = [...f.matchAll(/\/([A-Za-z0-9]+)/g)].map((m) => m[1]); let d = raw;
  for (const name of filters) {
    if (name === 'FlateDecode' || name === 'Fl') { d = inflateLimited(d, EXTRACT_LIMITS.maxInflateBytes, state); if (!d) return null; }
    else if (name === 'ASCIIHexDecode' || name === 'AHx') { const h = d.toString('latin1').replace(/>.*$/s, '').replace(/[^0-9a-fA-F]/g, ''); d = Buffer.from(h.length % 2 ? h + '0' : h, 'hex'); }
    else return null;   // LZW, DCT, JBIG2 usw. → nicht auslesbar
  }
  if (/\/Predictor\s+(1[0-5])/.test(dict)) state.warn.add('Ein Datenblock verwendet eine nicht unterstützte Kodierung.');
  return d;
}

function parseCMap(text, clock) {
  const map = new Map(); let width = 1;
  const hexStr = (h) => { const b = Buffer.from(h.length % 2 ? h + '0' : h, 'hex'); return b.length % 2 === 0 && b.length ? b.toString('utf16le').replace(/./gs, (c) => c) : String.fromCharCode(...b); };
  const u16be = (h) => { const b = Buffer.from(h.length % 2 ? h + '0' : h, 'hex'); let s = ''; for (let i = 0; i + 1 < b.length; i += 2) s += String.fromCharCode(b.readUInt16BE(i)); if (b.length === 1) s = String.fromCharCode(b[0]); return s; };
  void hexStr;
  for (const blk of blocksBetween(text, 'beginbfchar', 'endbfchar')) for (const m of blk.matchAll(/<([0-9a-fA-F]{1,64})>\s{0,64}<([0-9a-fA-F]{0,64})>/g)) { clock(); width = Math.max(width, m[1].length / 2); if (map.size < 70000) map.set(parseInt(m[1], 16), u16be(m[2])); }
  for (const blk of blocksBetween(text, 'beginbfrange', 'endbfrange')) {
    for (const m of blk.matchAll(/<([0-9a-fA-F]{1,64})>\s{0,64}<([0-9a-fA-F]{1,64})>\s{0,64}(?:<([0-9a-fA-F]{0,512})>|\[([^\]]{0,4096})\])/g)) {
      clock(); const lo = parseInt(m[1], 16), hi = Math.min(parseInt(m[2], 16), lo + 65535); width = Math.max(width, m[1].length / 2);
      if (m[3] !== undefined) { const base = u16be(m[3]); for (let c = lo; c <= hi && map.size < 70000; c++) { const last = base.charCodeAt(base.length - 1) + (c - lo); map.set(c, base.slice(0, -1) + String.fromCharCode(last & 0xffff)); } }
      else { const items = [...m[4].matchAll(/<([0-9a-fA-F]*)>/g)].map((x) => u16be(x[1])); for (let k = 0; k < items.length && lo + k <= hi; k++) map.set(lo + k, items[k]); }
    }
  }
  return { map, width: Math.round(width) || 1 };
}

function extractPdf(buf, clock, warnings) {
  const L = EXTRACT_LIMITS, s = buf.toString('latin1'), state = { total: 0, warn: new Set() };
  if (/\/Encrypt\s*(?:\d+\s+\d+\s+R|<<)/.test(s)) fail('verschluesselt', 'Die PDF-Datei ist passwortgeschützt oder verschlüsselt. Bitte ohne Passwortschutz erneut hochladen.');
  // 1) Objekte tolerant einsammeln
  const objs = new Map(); let nObjs = 0, nStreams = 0; const re = /(?:^|[\s>\]])(\d{1,10})\s+(\d{1,5})\s+obj\b/g; let m;
  while ((m = re.exec(s))) {
    clock(); if (++nObjs > L.maxObjects) { warnings.push('Die Datei enthält sehr viele Objekte; nur ein Teil wurde gelesen.'); break; }
    const num = Number(m[1]), bodyStart = m.index + m[0].length; const end = s.indexOf('endobj', bodyStart); const body = s.slice(bodyStart, end < 0 ? Math.min(s.length, bodyStart + 200000) : end);
    const sp = body.search(/stream\r?\n|stream\r(?!\n)/); let dict = body, data = null;
    if (sp >= 0 && body.slice(0, sp).includes('<<')) {
      dict = body.slice(0, sp); const ds = bodyStart + sp + body.slice(sp).match(/^stream\r?\n|^stream\r/)[0].length;
      let de = s.indexOf('endstream', ds); if (de < 0) de = end < 0 ? s.length : end;
      if (++nStreams <= L.maxStreams) { let e2 = de; if (s[e2 - 1] === '\n') e2--; if (s[e2 - 1] === '\r') e2--; data = buf.subarray(ds, e2); }
      if (end >= 0 && de > end) re.lastIndex = de;
    }
    if (!objs.has(num)) objs.set(num, { dict, data });
    if (end >= 0 && re.lastIndex < end && sp < 0) re.lastIndex = end;
  }
  if (!objs.size) fail('beschaedigt', 'Die PDF-Datei ist beschädigt oder enthält keine lesbaren Inhalte.');
  // 2) Objektströme (ObjStm) auflösen
  for (const [, o] of [...objs]) {
    if (!o.data || !/\/Type\s*\/ObjStm/.test(o.dict)) continue; clock();
    const d = decodeStream(o.dict, o.data, state); if (!d) continue;
    const n = Number(/\/N\s+(\d+)/.exec(o.dict)?.[1] || 0), first = Number(/\/First\s+(\d+)/.exec(o.dict)?.[1] || 0); if (!n || n > 5000 || !first) continue;
    const t = d.toString('latin1'); const nums = [...t.slice(0, first).matchAll(/\d+/g)].map((x) => Number(x[0]));
    for (let k = 0; k < n && 2 * k + 1 < nums.length; k++) { const a = first + nums[2 * k + 1], b = 2 * k + 3 < nums.length ? first + nums[2 * k + 3] : t.length; if (!objs.has(nums[2 * k])) objs.set(nums[2 * k], { dict: t.slice(a, b), data: null }); }
  }
  const dictOf = (n) => objs.get(n)?.dict || '';
  const streamOf = (n) => { const o = objs.get(n); if (!o?.data) return null; return decodeStream(o.dict, o.data, state); };
  // 3) Seitenbaum
  const pages = []; const seen = new Set();
  const typeOf = (d) => /\/Type\s*\/(Pages|Page|Catalog)\b/.exec(d)?.[1];
  const walk = (n, depth) => {
    if (pages.length >= L.maxPages || seen.has(n) || depth > 30) return; seen.add(n); clock();
    const d = dictOf(n), t = typeOf(d);
    if (t === 'Page' || (!t && /\/Contents/.test(d))) pages.push(n);
    else if (t === 'Pages' || /\/Kids/.test(d)) for (const k of refs(valueAfter(d, 'Kids'))) walk(k, depth + 1);
  };
  const cat = [...objs].find(([, o]) => /\/Type\s*\/Catalog\b/.test(o.dict));
  if (cat) { const r = refs(valueAfter(cat[1].dict, 'Pages'))[0]; if (r) walk(r, 0); }
  let totalPages = pages.length;
  if (!pages.length) { for (const [n, o] of objs) if (/\/Type\s*\/Page\b/.test(o.dict)) { totalPages++; if (pages.length < L.maxPages) pages.push(n); } }
  else { const cnt = Number(/\/Count\s+(\d+)/.exec(cat ? dictOf(refs(valueAfter(cat[1].dict, 'Pages'))[0]) : '')?.[1] || 0); if (cnt > totalPages) totalPages = cnt; }
  if (totalPages > L.maxPages) warnings.push(`Nur die ersten ${L.maxPages} Seiten wurden gelesen (das Dokument hat ${totalPages}).`);
  // 4) Schriften (ToUnicode) und Inhalte je Seite
  const fontCache = new Map();
  const fontInfo = (n) => {
    if (fontCache.has(n)) return fontCache.get(n); const d = dictOf(n); let info = { cmap: null, type0: /\/Subtype\s*\/Type0/.test(d) };
    const tu = refs(valueAfter(d, 'ToUnicode'))[0]; if (tu) { const st = streamOf(tu); if (st) info.cmap = parseCMap(st.toString('latin1'), clock); }
    fontCache.set(n, info); return info;
  };
  const resourceFonts = (pn) => {
    let n = pn, d = dictOf(pn), depth = 0; const res = {};
    while (depth++ < 10) {
      const r = valueAfter(d, 'Resources');
      if (r) { const rd = r.startsWith('<<') ? r : dictOf(refs(r)[0]); const f = valueAfter(rd, 'Font'); const fd = f ? (f.startsWith('<<') ? f : dictOf(refs(f)[0])) : ''; for (const x of fd.matchAll(/\/([^\s/<>\[\]()]+)\s+(\d+)\s+\d+\s+R/g)) if (!(x[1] in res)) res[x[1]] = Number(x[2]); if (Object.keys(res).length) break; }
      const par = refs(valueAfter(d, 'Parent'))[0]; if (!par) break; n = par; d = dictOf(n);
    }
    return res;
  };
  const texts = []; let textLen = 0, usedFontless = false, unmapped = false;
  const readContent = (streams, fonts) => {
    const r = interpret(Buffer.concat(streams.filter(Boolean)).toString('latin1'), fonts, fontInfo, clock, L.maxTextChars - textLen);
    if (r.unmapped) unmapped = true; if (r.fontless) usedFontless = true; return r.text;
  };
  for (const pn of pages) {
    clock(); const c = valueAfter(dictOf(pn), 'Contents'); const streams = refs(c).map(streamOf);
    const t = readContent(streams, resourceFonts(pn)); texts.push(t); textLen += t.length; if (textLen >= L.maxTextChars) { warnings.push('Der Text wurde gekürzt.'); break; }
  }
  let result = texts.join('\n\n');
  if (!/[\p{L}\p{N}]/u.test(result) && textLen < L.maxTextChars) {   // Rückfall: alle Streams mit Textoperatoren (z. B. Formularobjekte)
    const alt = []; let c = 0;
    for (const [n, o] of objs) { if (!o.data || /\/Type\s*\/(ObjStm|XRef|Metadata|EmbeddedFile)|\/Subtype\s*\/(Image|Type1C|CIDFontType0C|OpenType)|\/Length1/.test(o.dict)) continue; if (++c > 500) break; clock(); const d = streamOf(n); if (d && d.length < 4e6 && /\bBT\b/.test(d.toString('latin1', 0, Math.min(d.length, 200000)))) alt.push(readContent([d], {})); }
    result = alt.join('\n\n');
  }
  for (const w of state.warn) warnings.push(w);
  if (unmapped) warnings.push('Einzelne Schriften konnten nicht in Text umgewandelt werden; Teile des Inhalts fehlen eventuell.');
  void usedFontless;
  const text = normalizeText(result, warnings);
  if (!/[\p{L}\p{N}]/u.test(text)) fail('kein_text', 'Das Dokument enthält keinen auslesbaren Text (vermutlich ein Scan oder reine Bilder). Bitte reichen Sie den Inhalt als Text (TXT/DOCX) ein.');
  return { text, pages: totalPages || pages.length };
}

/** Interpretiert einen Content-Stream (nur Textoperatoren). */
function interpret(src, fonts, fontInfo, clock, budget) {
  let out = '', i = 0, cur = null, unmapped = false, fontless = false; const ops = [];
  const n = src.length;
  const emit = (str) => { if (out.length < budget + 1000) out += str; };
  const decode = (bytes) => {
    const f = cur; let r = '';
    if (f?.cmap) { const w = f.cmap.width; for (let k = 0; k + w <= bytes.length; k += w) { let code = 0; for (let b = 0; b < w; b++) code = code * 256 + bytes[k + b]; const ch = f.cmap.map.get(code); if (ch !== undefined) r += ch; else if (w === 1) r += decodeCp1252(Buffer.from([code])); } }
    else if (f?.type0) { unmapped = true; }
    else { fontless = !f; r = decodeCp1252(bytes); }
    return r;
  };
  const readString = () => { // an '(' ; liefert Buffer
    const a = []; let d = 1; i++;
    while (i < n && d) {
      const c = src.charCodeAt(i++);
      if (c === 0x5c) { const e = src[i++]; if (e === 'n') a.push(10); else if (e === 'r') a.push(13); else if (e === 't') a.push(9); else if (e === 'b') a.push(8); else if (e === 'f') a.push(12); else if (e === '\n') { /* Fortsetzung */ } else if (e === '\r') { if (src[i] === '\n') i++; } else if (e >= '0' && e <= '7') { let v = Number(e); for (let k = 0; k < 2 && src[i] >= '0' && src[i] <= '7'; k++) v = v * 8 + Number(src[i++]); a.push(v & 255); } else if (e !== undefined) a.push(e.charCodeAt(0) & 255); }
      else if (c === 0x28) { d++; a.push(c); } else if (c === 0x29) { d--; if (d) a.push(c); } else a.push(c & 255);
    }
    return Buffer.from(a);
  };
  let lastY = null;
  const nl = () => { if (out && !out.endsWith('\n')) emit('\n'); };
  const show = (b) => { emit(decode(b)); };
  while (i < n && out.length <= budget) {
    clock(); const c = src.charCodeAt(i);
    if (isWs(c)) { i++; continue; }
    if (c === 0x25) { while (i < n && src.charCodeAt(i) !== 10 && src.charCodeAt(i) !== 13) i++; continue; }
    if (c === 0x28) { ops.push({ t: 's', v: readString() }); if (ops.length > 2000) ops.splice(0, 1000); continue; }
    if (c === 0x3c && src[i + 1] === '<') { i += 2; ops.push({ t: 'x' }); continue; }
    if (c === 0x3e && src[i + 1] === '>') { i += 2; continue; }
    if (c === 0x3c) { const e = src.indexOf('>', i); const h = src.slice(i + 1, e < 0 ? n : e).replace(/[^0-9a-fA-F]/g, ''); i = e < 0 ? n : e + 1; ops.push({ t: 's', v: Buffer.from(h.length % 2 ? h + '0' : h, 'hex') }); continue; }
    if (c === 0x5b) { ops.push({ t: '[' }); i++; continue; }
    if (c === 0x5d) { const k = ops.map((o) => o.t).lastIndexOf('['); const arr = k >= 0 ? ops.splice(k).slice(1) : []; ops.push({ t: 'a', v: arr }); i++; continue; }
    if (c === 0x2f) { let j = i + 1; while (j < n && !/[\s/<>\[\]()]/.test(src[j])) j++; ops.push({ t: 'n', v: src.slice(i + 1, j) }); i = j; continue; }
    let j = i; while (j < n && !/[\s/<>\[\]()%]/.test(src[j])) j++; if (j === i) { i++; continue; }
    const tok = src.slice(i, j); i = j;
    if (/^[+-]?(\d+\.?\d*|\.\d+)$/.test(tok)) { ops.push({ t: 'd', v: Number(tok) }); if (ops.length > 2000) ops.splice(0, 1000); continue; }
    // Operator
    const last = ops[ops.length - 1];
    switch (tok) {
      case 'Tf': { const nm = ops.find((o, k) => o.t === 'n' && k === ops.length - 2); cur = nm && fonts[nm.v] ? fontInfo(fonts[nm.v]) : null; break; }
      case 'Tj': if (last?.t === 's') show(last.v); break;
      case "'": nl(); if (last?.t === 's') show(last.v); break;
      case '"': nl(); if (last?.t === 's') show(last.v); break;
      case 'TJ': if (last?.t === 'a') for (const e of last.v) { if (e.t === 's') show(e.v); else if (e.t === 'd' && e.v < -250 && out && !endsWs(out)) emit(' '); } break;
      case 'Td': case 'TD': if (last?.t === 'd' && Math.abs(last.v) > 0.01) nl(); else if (out && !endsWs(out)) emit(' '); break;
      case 'T*': nl(); break;
      case 'Tm': { if (last?.t === 'd') { if (lastY !== null && Math.abs(last.v - lastY) > 0.5) nl(); else if (out && !endsWs(out)) emit(' '); lastY = last.v; } break; }
      case 'ET': nl(); break;
      case 'BI': { const e = src.indexOf('EI', i); i = e < 0 ? n : e + 2; break; }
      default: break;
    }
    ops.length = 0;
  }
  return { text: out.length > budget ? out.slice(0, Math.max(0, budget)) : out, unmapped, fontless };
}

/* ── Inhaltsprüfung (billig, vor der Speicherung) ── */
/** Wirft ExtractError('inhalt', …), wenn die Datei offensichtlich nicht zum Typ passt. */
export function inspectContent(ext, buf) {
  if (ext === 'pdf') {
    if (buf.subarray(0, 5).toString('latin1') !== '%PDF-') fail('inhalt', 'Die Datei ist kein gültiges PDF.');
    if (!buf.subarray(Math.max(0, buf.length - 2048)).toString('latin1').includes('%%EOF')) fail('inhalt', 'Das PDF ist unvollständig oder beschädigt (Dateiende fehlt).');
    if (!/\bobj\b/.test(buf.toString('latin1', 0, Math.min(buf.length, 1 << 20)))) fail('inhalt', 'Das PDF enthält keine lesbare Struktur.');
  } else if (ext === 'docx') {
    if (!(buf[0] === 0x50 && buf[1] === 0x4b && buf[2] === 0x03 && buf[3] === 0x04)) fail('inhalt', 'Die Datei ist kein gültiges DOCX.');
  } else if (['txt', 'md', 'csv'].includes(ext)) {
    try { decodeTextFile(buf); } catch { fail('inhalt', 'Die Textdatei ist nicht UTF-8-kodiert oder enthält Binärdaten.'); }
  }
}

/** Synchrone Extraktion (ohne Worker); wirft ausschließlich ExtractError. */
export function extractSync(ext, buf, { deadlineMs = EXTRACT_LIMITS.deadlineMs } = {}) {
  const warnings = [], clock = makeClock(deadlineMs);
  try {
    if (ext === 'docx') { const r = extractDocx(buf, clock, warnings); if (!/[\p{L}\p{N}]/u.test(r.text)) fail('kein_text', 'Das Dokument enthält keinen Text.'); return { ...r, warnings }; }
    if (ext === 'pdf') { const r = extractPdf(buf, clock, warnings); return { ...r, warnings }; }
    if (['txt', 'md', 'csv'].includes(ext)) { const text = normalizeText(decodeTextFile(buf, warnings), warnings); if (!text) fail('kein_text', 'Die Datei enthält keinen Text.'); return { text, warnings }; }
    return fail('dateityp', 'Dieser Dateityp wird nicht unterstützt.');
  } catch (e) {
    if (e instanceof ExtractError) throw e;
    if (e instanceof RangeError) throw new ExtractError('zu_komplex', 'Die Datei ist zu umfangreich, um sie automatisch auszulesen.');
    throw new ExtractError('beschaedigt', 'Die Datei konnte nicht gelesen werden; sie ist vermutlich beschädigt.');
  }
}

/* ── Worker-Variante: hartes Zeit- und Speicherlimit, begrenzte Parallelität ── */
/* Fairness: höchstens maxParallel Auslesungen gleichzeitig; je Mandant höchstens 1 laufende + maxWaitPerTenant wartende; globale Warteschlange begrenzt (maxQueue).
   Überschreitung → ExtractError('ueberlastet') (die API antwortet 503/429 mit verständlicher Meldung) statt unbegrenzt zu warten. Freie Plätze gehen reihum an den ältesten Wartenden eines Mandanten ohne laufende Auslesung. */
let running = 0; const runningBy = new Map(); const waiters = [];
export const extractQueueState = () => ({ running, waiting: waiters.length });
const startFor = (t) => { running++; runningBy.set(t, (runningBy.get(t) || 0) + 1); };
const acquire = (tenant) => {
  const t = tenant ? String(tenant) : Symbol('anonym'), L = EXTRACT_LIMITS;   // ohne Mandant (interne Aufrufe/Tests) keine Mandantengrenze, nur die globale
  if (running < L.maxParallel && !runningBy.get(t) && !waiters.some((w) => w.t === t)) { startFor(t); return Promise.resolve(t); }
  if (waiters.filter((w) => w.t === t).length >= L.maxWaitPerTenant) fail('ueberlastet', 'Es werden gerade bereits mehrere Dokumente von Ihnen ausgelesen. Bitte warten Sie einen Moment und laden Sie die Datei dann erneut hoch.');
  if (waiters.length >= L.maxQueue) fail('ueberlastet', 'Das Auslesen von Dokumenten ist gerade stark ausgelastet. Bitte versuchen Sie es in einigen Minuten erneut.');
  return new Promise((resolve) => waiters.push({ t, resolve: () => { startFor(t); resolve(t); } }));
};
const release = (t) => {
  running--; const n = (runningBy.get(t) || 1) - 1; if (n > 0) runningBy.set(t, n); else runningBy.delete(t);
  const k = waiters.findIndex((w) => !runningBy.get(w.t));
  if (k >= 0 && running < EXTRACT_LIMITS.maxParallel) waiters.splice(k, 1)[0].resolve();
};
export async function extractDocument(ext, buf, { timeoutMs = EXTRACT_LIMITS.workerTimeoutMs, tenant = null } = {}) {
  const slot = await acquire(tenant);
  try {
    return await new Promise((resolve, reject) => {
      let done = false; let w;
      const end = (fn, v) => { if (done) return; done = true; clearTimeout(t); w?.terminate().catch(() => {}); fn(v); };
      const t = setTimeout(() => end(reject, new ExtractError('zu_komplex', 'Die Datei ist zu umfangreich, um sie automatisch auszulesen.')), timeoutMs);
      try {
        w = new Worker(new URL('./extract-worker.mjs', import.meta.url), { workerData: { ext, buf: new Uint8Array(buf) }, resourceLimits: { maxOldGenerationSizeMb: EXTRACT_LIMITS.workerMemoryMb, maxYoungGenerationSizeMb: 32 } });
      } catch { end(reject, new ExtractError('beschaedigt', 'Die Datei konnte nicht gelesen werden.')); return; }
      w.once('message', (m) => (m.ok ? end(resolve, m.result) : end(reject, new ExtractError(m.code || 'beschaedigt', m.message || 'Die Datei konnte nicht gelesen werden.'))));
      w.once('error', () => end(reject, new ExtractError('zu_komplex', 'Die Datei ist zu umfangreich, um sie automatisch auszulesen.')));
      w.once('exit', () => end(reject, new ExtractError('beschaedigt', 'Die Datei konnte nicht gelesen werden.')));
    });
  } finally { release(slot); }
}
