/* Textextraktion: DOCX/PDF/Text, Missbrauchsfälle (ZIP-Bombe, Pfad-Tricks, DTD, Verschlüsselung), Fuzzing. Läuft ohne Datenbank. */
import test from 'node:test';
import assert from 'node:assert/strict';
import zlib from 'node:zlib';
import { extractSync, extractDocument, inspectContent, ExtractError, EXTRACT_LIMITS } from '../core/extract.mjs';
import { zip, docx, docxXml, pdf } from './helpers/docs.mjs';
import { splitChunks } from '../modules/provisioning.mjs';

const code = (fn) => { try { fn(); } catch (e) { assert.ok(e instanceof ExtractError, String(e)); return e.code; } return null; };

test('DOCX: Umlaute, Absätze, Tabulator, Zeilenumbruch, Entities, Unicode-NFC', () => {
  const r = extractSync('docx', docx(['Öffnungszeiten: Mo–Fr 8–17 Uhr', 'Preis\t45 € & mehr', 'Zeile 1\nZeile 2', 'Cafe\u0301 <b>']));
  assert.equal(r.text, 'Öffnungszeiten: Mo–Fr 8–17 Uhr\nPreis\t45 € & mehr\nZeile 1\nZeile 2\nCafé <b>');
  assert.deepEqual(r.warnings, []);
});
test('DOCX: gelöschter Text, Rückfallzweig und numerische Entities', () => {
  const xml = docxXml(['Sichtbar'], '<w:p><w:r><w:delText>Gelöscht</w:delText></w:r></w:p><mc:AlternateContent><mc:Choice><w:p><w:r><w:t>Textfeld &#x41;&#66;</w:t></w:r></w:p></mc:Choice><mc:Fallback><w:p><w:r><w:t>DUBLETTE</w:t></w:r></w:p></mc:Fallback></mc:AlternateContent>');
  const t = extractSync('docx', docx([], { xml })).text; assert.match(t, /Sichtbar/); assert.match(t, /Textfeld AB/); assert.doesNotMatch(t, /Gelöscht|DUBLETTE/);
});
test('DOCX: DTD/Entity-Deklaration wird abgelehnt (kein XXE / Billion Laughs)', () => {
  const xml = '<?xml version="1.0"?><!DOCTYPE d [<!ENTITY a "aaaa"><!ENTITY b "&a;&a;&a;">]><w:document><w:body><w:p><w:r><w:t>&b;</w:t></w:r></w:p></w:body></w:document>';
  assert.equal(code(() => extractSync('docx', docx([], { xml }))), 'unsicher');
});
test('DOCX: ZIP-Bombe, Pfad-Tricks, Verschlüsselung, Zip64, fehlendes document.xml, Duplikate', () => {
  const bomb = docx([], { xml: '<w:document><w:t>' + 'A'.repeat(4 * 1048576) + '</w:t></w:document>' });
  assert.ok(bomb.length < 100000); assert.equal(code(() => extractSync('docx', bomb)), 'unsicher');
  assert.equal(code(() => extractSync('docx', docx(['x'], { more: [{ name: '../../evil.txt', data: 'x' }] }))), 'unsicher');
  assert.equal(code(() => extractSync('docx', docx(['x'], { more: [{ name: '/etc/passwd', data: 'x' }] }))), 'unsicher');
  assert.equal(code(() => extractSync('docx', docx(['x'], { more: [{ name: 'a\\..\\b', data: 'x' }] }))), 'unsicher');
  assert.equal(code(() => extractSync('docx', docx(['x'], { flags: 1 }))), 'verschluesselt');
  assert.equal(code(() => extractSync('docx', zip([{ name: 'readme.txt', data: 'x' }]))), 'kein_docx');
  assert.equal(code(() => extractSync('docx', docx(['x'], { more: [{ name: 'word/document.xml', data: '<w:t>y</w:t>' }] }))), 'unsicher');
  const lie = zip([{ name: 'word/document.xml', data: '<w:t>' + 'B'.repeat(5000) + '</w:t>', fakeUsize: 20 }]); assert.equal(code(() => extractSync('docx', lie)), 'unsicher', 'falsche Größenangabe (mehr Daten als angegeben)');
  const z64 = Buffer.from(docx(['x'])); z64.writeUInt16LE(0xffff, z64.length - 22 + 10); assert.equal(code(() => extractSync('docx', z64)), 'nicht_unterstuetzt');
  assert.equal(code(() => extractSync('docx', docx([], { xml: '<w:document></w:document>' }))), 'kein_text');
});
test('DOCX: abgeschnitten/korrupt → kontrollierter Fehler', () => {
  const d = docx(['Hallo Welt']);
  for (const cut of [0, 10, 22, d.length - 5, Math.floor(d.length / 2)]) assert.ok(['beschaedigt'].includes(code(() => extractSync('docx', d.subarray(0, cut)))), `cut ${cut}`);
});

test('PDF: einfache Seite, Umlaute (WinAnsi), mehrere Seiten, Flate, TJ', () => {
  const lines = ['Müller & Söhne GmbH', 'Öffnungszeiten: Montag bis Freitag', 'Größe: 45 €'];
  const plain = extractSync('pdf', pdf([lines, ['Seite zwei: Heizungswartung ab 89 Euro.']]));
  assert.equal(plain.pages, 2); assert.match(plain.text, /Müller & Söhne GmbH\nÖffnungszeiten: Montag bis Freitag\nGröße: 45 €\n\nSeite zwei/);
  const fl = extractSync('pdf', pdf([lines, ['Zwei']], { flate: true })); assert.equal(fl.text, plain.text.replace('Seite zwei: Heizungswartung ab 89 Euro.', 'Zwei'));
  const tj = extractSync('pdf', pdf([['Hallo', 'Welt']], { tj: true, flate: true })); assert.equal(tj.text, 'Hallo Welt');
});
test('PDF: ToUnicode-CMap (Identity-H) wird ausgewertet', () => {
  const cmap = '/CIDInit begincmap 1 begincodespacerange <0000> <FFFF> endcodespacerange 2 beginbfchar <0001> <0048> <0002> <00E4> endbfchar 1 beginbfrange <0003> <0005> <0061> endbfrange endcmap';
  const objs = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>', '<< /Type /Page /Parent 2 0 R /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>', null, '<< /Type /Font /Subtype /Type0 /BaseFont /X /Encoding /Identity-H /ToUnicode 6 0 R >>', null];
  const content = 'BT /F1 12 Tf <0001000200030004> Tj ET';
  let s = '%PDF-1.5\n'; objs.forEach((o, i) => { const n = i + 1; if (n === 4) s += `4 0 obj\n<< /Length ${content.length} >>\nstream\n${content}\nendstream\nendobj\n`; else if (n === 6) s += `6 0 obj\n<< /Length ${cmap.length} >>\nstream\n${cmap}\nendstream\nendobj\n`; else s += `${n} 0 obj\n${o}\nendobj\n`; });
  s += 'trailer\n<< /Root 1 0 R >>\n%%EOF\n';
  assert.equal(extractSync('pdf', Buffer.from(s, 'latin1')).text, 'Häab');
});
test('PDF: verschlüsselt, Scan ohne Text, abgeschnitten, kein PDF', () => {
  assert.equal(code(() => extractSync('pdf', pdf([['x']], { encrypt: true }))), 'verschluesselt');
  const scan = (() => { try { extractSync('pdf', pdf([[]], { noText: true })); } catch (e) { return e; } })(); assert.equal(scan.code, 'kein_text'); assert.match(scan.message, /Scan/);
  assert.equal(code(() => inspectContent('pdf', pdf([['Hallo']], { truncate: 150 }))), 'inhalt');
  assert.equal(code(() => inspectContent('pdf', Buffer.from('%PDF-1.4 test'))), 'inhalt');
  assert.equal(code(() => inspectContent('pdf', zip([{ name: 'a', data: 'b' }]))), 'inhalt', 'ZIP als .pdf');
  assert.equal(code(() => inspectContent('docx', pdf([['x']]))), 'inhalt', 'PDF als .docx');
  assert.equal(code(() => extractSync('pdf', Buffer.from('%PDF-1.4\nnichts\n%%EOF'))), 'beschaedigt');
});
test('PDF: Seitenlimit und Textlimit', () => {
  const many = Array.from({ length: 130 }, (_, i) => [`Seite ${i + 1}`]); const r = extractSync('pdf', pdf(many));
  assert.match(r.text, /Seite 100/); assert.doesNotMatch(r.text, /Seite 101/); assert.ok(r.warnings.some((w) => /100 Seiten/.test(w)));
  const big = extractSync('txt', Buffer.from('Wort '.repeat(80000))); assert.equal(big.text.length <= EXTRACT_LIMITS.maxTextChars, true); assert.ok(big.warnings.length);
});
test('PDF: Flate-Bombe wird begrenzt, nicht entpackt', () => {
  const bombStream = zlib.deflateSync(Buffer.alloc(60 * 1048576, 32)); const base = pdf([['Sichtbar']]).toString('latin1').replace('%%EOF', '');
  const extra = Buffer.concat([Buffer.from(base, 'latin1'), Buffer.from(`9 0 obj\n<< /Length ${bombStream.length} /Filter /FlateDecode >>\nstream\n`), bombStream, Buffer.from('\nendstream\nendobj\n%%EOF\n')]);
  const t0 = Date.now(); const r = extractSync('pdf', extra); assert.match(r.text, /Sichtbar/); assert.ok(Date.now() - t0 < 5000);
});

test('Textdateien: UTF-8, BOM, Windows-1252 eindeutig, Binär abgelehnt', () => {
  assert.equal(extractSync('txt', Buffer.from('\ufeffÄpfel\r\nBirnen')).text, 'Äpfel\nBirnen');
  const w = extractSync('csv', Buffer.from([0x50, 0x72, 0x65, 0x69, 0x73, 0x3a, 0x20, 0x34, 0x35, 0x20, 0x80, 0x20, 0x66, 0xfc, 0x72, 0x20, 0x4d, 0xfc, 0x6c, 0x6c, 0x65, 0x72])); assert.equal(w.text, 'Preis: 45 € für Müller'); assert.equal(w.warnings.length, 1);
  assert.equal(code(() => extractSync('txt', Buffer.from([0xff, 0xfe, 0x00, 0x41]))), 'binaer');
  assert.equal(code(() => extractSync('txt', Buffer.from([0x81, 0x41, 0x42]))), 'binaer');
  assert.equal(code(() => extractSync('md', Buffer.from('  \n  '))), 'kein_text');
  assert.equal(extractSync('txt', Buffer.from('a\u0000'.slice(0, 1) + '\u0007b\u202ec')).text, 'abc', 'Steuerzeichen entfernt');
});

test('Worker: Ergebnis, Zeitlimit und Fehler ohne Absturz', async () => {
  const r = await extractDocument('docx', docx(['Im Worker gelesen'])); assert.equal(r.text, 'Im Worker gelesen');
  await assert.rejects(extractDocument('pdf', pdf([['x']], { encrypt: true })), (e) => e.code === 'verschluesselt');
  await assert.rejects(extractDocument('docx', docx(['x']), { timeoutMs: 1 }), (e) => e instanceof ExtractError);
  const rs = await Promise.all(Array.from({ length: 6 }, (_, i) => extractDocument('pdf', pdf([[`Parallel ${i}`]])))); assert.deepEqual(rs.map((x) => x.text), rs.map((_, i) => `Parallel ${i}`));
});

test('Chunking: Grenzen und Absatzgrenzen', () => {
  const t = Array.from({ length: 1000 }, (_, i) => `Absatz ${i} ` + 'x'.repeat(200)).join('\n\n');
  const a = splitChunks(t, 3500, 40); assert.equal(a.items.length, 40); assert.ok(a.truncated); assert.ok(a.items.every((x) => x.length <= 3500));
  const b = splitChunks('kurz', 3500, 40); assert.deepEqual(b, { items: ['kurz'], truncated: false });
  assert.deepEqual(splitChunks('x', 3500, 0).items, []);
});

test('Fuzz: 300 zufällig korrumpierte Varianten ohne Absturz oder Hänger', () => {
  let seed = 12345; const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
  const bases = [['docx', docx(['Hallo Welt', 'Zweiter Absatz\tTab'])], ['pdf', pdf([['Hallo Welt'], ['Seite zwei']], { flate: true })], ['pdf', pdf([['Klartext']])]];
  const t0 = Date.now(); let ok = 0, err = 0;
  for (let i = 0; i < 300; i++) {
    const [ext, base] = bases[i % bases.length]; const b = Buffer.from(base);
    const mode = i % 4;
    if (mode === 0) for (let k = 0; k < 1 + Math.floor(rnd() * 8); k++) b[Math.floor(rnd() * b.length)] = Math.floor(rnd() * 256);
    let v = b; if (mode === 1) v = b.subarray(0, Math.floor(rnd() * b.length)); if (mode === 2) { const s = Math.floor(rnd() * b.length); v = Buffer.concat([b.subarray(0, s), b.subarray(s + 1 + Math.floor(rnd() * 40))]); }
    if (mode === 3) { const s = Math.floor(rnd() * b.length); v = Buffer.concat([b.subarray(0, s), Buffer.from(Array.from({ length: 30 }, () => Math.floor(rnd() * 256))), b.subarray(s)]); }
    try { const r = extractSync(ext, v); assert.equal(typeof r.text, 'string'); ok++; } catch (e) { assert.ok(e instanceof ExtractError, `${ext}#${i}: ${e?.stack}`); err++; }
  }
  assert.ok(Date.now() - t0 < 20000, 'Laufzeit'); assert.ok(ok + err === 300);
});
