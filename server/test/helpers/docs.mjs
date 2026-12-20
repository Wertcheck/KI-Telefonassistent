/* Erzeugt kleine echte DOCX-/PDF-Dateien im Speicher für Tests (kein Binär-Fixture im Repository). */
import zlib from 'node:zlib';

const crcTable = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
export const crc32 = (b) => { let c = 0xffffffff; for (const x of b) c = crcTable[(c ^ x) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };

/** entries: [{ name, data(Buffer), method: 8|0, flags?, fakeUsize? }] */
export function zip(entries, { comment = '' } = {}) {
  const locals = [], cds = []; let off = 0;
  for (const e of entries) {
    const name = Buffer.from(e.name), raw = Buffer.from(e.data), method = e.method ?? 8, data = method === 8 ? zlib.deflateRawSync(raw) : raw;
    const lh = Buffer.alloc(30); lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(e.flags ?? 0, 6); lh.writeUInt16LE(method, 8); lh.writeUInt32LE(crc32(raw), 14); lh.writeUInt32LE(data.length, 18); lh.writeUInt32LE(e.fakeUsize ?? raw.length, 22); lh.writeUInt16LE(name.length, 26);
    locals.push(lh, name, data);
    const cd = Buffer.alloc(46); cd.writeUInt32LE(0x02014b50, 0); cd.writeUInt16LE(20, 4); cd.writeUInt16LE(20, 6); cd.writeUInt16LE(e.flags ?? 0, 8); cd.writeUInt16LE(method, 10); cd.writeUInt32LE(crc32(raw), 16); cd.writeUInt32LE(data.length, 20); cd.writeUInt32LE(e.fakeUsize ?? raw.length, 24); cd.writeUInt16LE(name.length, 28); cd.writeUInt32LE(off, 42);
    cds.push(cd, name); off += 30 + name.length + data.length;
  }
  const cdBuf = Buffer.concat(cds), c = Buffer.from(comment), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10); end.writeUInt32LE(cdBuf.length, 12); end.writeUInt32LE(off, 16); end.writeUInt16LE(c.length, 20);
  return Buffer.concat([...locals, cdBuf, end, c]);
}
const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
/** paragraphs: string[] (Tabulator als \t, Zeilenumbruch als \n innerhalb eines Absatzes) */
export function docxXml(paragraphs, extra = '') {
  const body = paragraphs.map((p) => `<w:p><w:pPr><w:pStyle w:val="Normal"/></w:pPr>${p.split(/(\t|\n)/).map((x) => x === '\t' ? '<w:r><w:tab/></w:r>' : x === '\n' ? '<w:r><w:br/></w:r>' : `<w:r><w:rPr><w:b/></w:rPr><w:t xml:space="preserve">${esc(x)}</w:t></w:r>`).join('')}</w:p>`).join('');
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}${extra}</w:body></w:document>`;
}
export const docx = (paragraphs, opts = {}) => zip([{ name: '[Content_Types].xml', data: '<Types/>' }, { name: 'word/document.xml', data: opts.xml ?? docxXml(paragraphs), method: opts.method ?? 8, flags: opts.flags }, ...(opts.more || [])]);

const pdfStr = (s) => '(' + s.replace(/\u20ac/g, '\x80').replace(/[\u2013\u2014]/g, '-').replace(/[\\()]/g, '\\$&') + ')';
/** pages: string[][] (Zeilen je Seite, Latin-1/WinAnsi). opts: { flate, encrypt, objstm:false, noText, toUnicode, truncate } */
export function pdf(pages, opts = {}) {
  const objs = []; const add = (body) => { objs.push(body); return objs.length; };
  const catalog = add(null), pagesObj = add(null), font = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
  const pageIds = [];
  for (const lines of pages) {
    let content = opts.noText ? '0 0 100 100 re f' : `BT /F1 12 Tf 72 720 Td ${lines.map((l, i) => `${i ? '0 -14 Td ' : ''}${pdfStr(l)} Tj`).join(' ')} ET`;
    if (opts.tj) content = `BT /F1 12 Tf 72 720 Td [${lines.map((l) => pdfStr(l)).join(' -400 ')}] TJ ET`;
    const data = opts.flate ? zlib.deflateSync(Buffer.from(content, 'latin1')) : Buffer.from(content, 'latin1');
    const cid = add({ stream: data, dict: `<< /Length ${data.length}${opts.flate ? ' /Filter /FlateDecode' : ''} >>` });
    pageIds.push(add(`<< /Type /Page /Parent ${pagesObj} 0 R /MediaBox [0 0 595 842] /Contents ${cid} 0 R /Resources << /Font << /F1 ${font} 0 R >> >> >>`));
  }
  objs[catalog - 1] = `<< /Type /Catalog /Pages ${pagesObj} 0 R >>`; objs[pagesObj - 1] = `<< /Type /Pages /Kids [${pageIds.map((i) => `${i} 0 R`).join(' ')}] /Count ${pageIds.length} >>`;
  const parts = [Buffer.from('%PDF-1.4\n')]; const offs = []; let pos = parts[0].length;
  objs.forEach((o, i) => { const b = typeof o === 'string' ? Buffer.from(`${i + 1} 0 obj\n${o}\nendobj\n`, 'latin1') : Buffer.concat([Buffer.from(`${i + 1} 0 obj\n${o.dict}\nstream\n`), o.stream, Buffer.from('\nendstream\nendobj\n')]); offs.push(pos); pos += b.length; parts.push(b); });
  const xref = `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offs.map((o) => String(o).padStart(10, '0') + ' 00000 n \n').join('')}`;
  parts.push(Buffer.from(`${xref}trailer\n<< /Size ${objs.length + 1} /Root ${catalog} 0 R${opts.encrypt ? ' /Encrypt 99 0 R' : ''} >>\nstartxref\n${pos}\n%%EOF\n`));
  const out = Buffer.concat(parts); return opts.truncate ? out.subarray(0, opts.truncate) : out;
}
