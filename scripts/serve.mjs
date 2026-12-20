import http from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const dist = process.env.DIST ? path.resolve(process.env.DIST) : path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../dist');
const types = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript', '.svg': 'image/svg+xml', '.webp': 'image/webp', '.woff2': 'font/woff2', '.mp3': 'audio/mpeg', '.txt': 'text/plain' };
const port = Number(process.env.PORT) || 4173;
http.createServer(async (req, res) => {
  let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  if (p.endsWith('/')) p += 'index.html';
  const file = path.join(dist, path.normalize(p));
  if (!file.startsWith(dist)) { res.writeHead(403).end(); return; }
  try {
    const b = await readFile(file); const ct = types[path.extname(file)] || 'application/octet-stream';
    const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');   // Range-Anfragen wie GitHub Pages (Audio-Spulen)
    if (m) { const a = m[1] === '' ? b.length - Number(m[2]) : Number(m[1]); const z = m[1] !== '' && m[2] !== '' ? Math.min(Number(m[2]), b.length - 1) : b.length - 1;
      res.writeHead(206, { 'content-type': ct, 'accept-ranges': 'bytes', 'content-range': `bytes ${a}-${z}/${b.length}`, 'content-length': z - a + 1 }).end(b.subarray(a, z + 1)); return; }
    res.writeHead(200, { 'content-type': ct, 'accept-ranges': 'bytes' }).end(b);
  }
  catch { res.writeHead(404, { 'content-type': 'text/plain' }).end('404'); }
}).listen(port, () => console.log(`http://localhost:${port}`));
