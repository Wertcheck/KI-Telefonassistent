/* Fake-Server für GPT-Live (Tests): REST (accept/reject/hangup/refer/create) + WebSocket-Sideband (/attach).
   Eigene Mini-Implementierung des WebSocket-Serverteils nur für Tests (Handshake + Textframes); die Anwendung selbst braucht keinen. */
import http from 'node:http';
import { createHash } from 'node:crypto';

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const frame = (text) => {
  const p = Buffer.from(text); const n = p.length;
  const h = n < 126 ? Buffer.from([0x81, n]) : Buffer.from([0x81, 126, n >> 8, n & 255]);
  return Buffer.concat([h, p]);
};
function decodeFrames(buf) {                   // Client → Server: maskierte Textframes (bis 64 KB)
  const out = []; let i = 0;
  while (i + 2 <= buf.length) {
    const op = buf[i] & 15; let len = buf[i + 1] & 127; let o = i + 2;
    if (len === 126) { len = buf.readUInt16BE(o); o += 2; }
    const mask = buf.subarray(o, o + 4); o += 4;
    if (o + len > buf.length) break;
    const data = Buffer.alloc(len); for (let k = 0; k < len; k++) data[k] = buf[o + k] ^ mask[k % 4];
    out.push({ op, text: data.toString('utf8') }); i = o + len;
  }
  return out;
}

export async function startFakeLive({ apiKey = 'test-key', failAttach = 0, acceptStatus = 200 } = {}) {
  const rest = [];                              // aufgezeichnete REST-Aufrufe
  const sockets = new Map();                    // sessionId → Set<socket>
  const received = [];                          // Client-Ereignisse über Sideband
  const backlog = new Map();                    // sessionId → [Ereignisse] (Replay beim Anhängen)
  const attachAuth = [];                        // beobachtete Authorization-Header am Sideband
  let attachFailures = failAttach, attaches = 0;

  const server = http.createServer(async (req, res) => {
    const chunks = []; for await (const c of req) chunks.push(c);
    const raw = Buffer.concat(chunks).toString('utf8');
    const m = req.url.match(/^\/v1\/live\/sessions(?:\/([^/]+)\/(accept|reject|hangup|refer))?$/);
    const entry = { method: req.method, url: req.url, auth: req.headers.authorization, body: raw ? JSON.parse(raw) : null, session: m?.[1], action: m?.[2] ?? 'create' };
    rest.push(entry);
    if (req.headers.authorization !== `Bearer ${apiKey}`) { res.writeHead(401).end('{"error":{"code":"invalid_api_key"}}'); return; }
    if (!m) { res.writeHead(404).end('{}'); return; }
    if (entry.action === 'accept' && acceptStatus !== 200) { res.writeHead(acceptStatus, { 'content-type': 'application/json' }).end('{"error":{"code":"decision_already_made"}}'); return; }
    res.writeHead(entry.action === 'create' ? 201 : 200, { 'content-type': 'application/json' }).end(entry.action === 'create' ? '{"session":{"id":"live_out_1"},"transport":{"type":"sip"}}' : '');
  });
  server.on('upgrade', (req, socket) => {
    const m = req.url.match(/^\/v1\/live\/sessions\/([^/]+)\/attach$/); attaches++;
    attachAuth.push(req.headers.authorization);
    if (!m || req.headers.authorization !== `Bearer ${apiKey}`) { socket.end('HTTP/1.1 401 Unauthorized\r\n\r\n'); return; }
    if (attachFailures > 0) { attachFailures--; socket.end('HTTP/1.1 503 Service Unavailable\r\n\r\n'); return; }
    const accept = createHash('sha1').update(req.headers['sec-websocket-key'] + GUID).digest('base64');
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
    const id = m[1]; if (!sockets.has(id)) sockets.set(id, new Set()); sockets.get(id).add(socket);
    for (const ev of backlog.get(id) || []) socket.write(frame(JSON.stringify(ev)));      // Replay
    socket.on('data', (b) => { for (const f of decodeFrames(b)) if (f.op === 1) received.push({ session: id, ...JSON.parse(f.text) }); });
    socket.on('close', () => sockets.get(id)?.delete(socket)); socket.on('error', () => {});
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  return {
    baseUrl: `http://127.0.0.1:${port}`, apiKey, rest, received, attachAuth,
    get attaches() { return attaches; },
    emit(sessionId, ev, { keep = false } = {}) {
      if (keep) { if (!backlog.has(sessionId)) backlog.set(sessionId, []); backlog.get(sessionId).push(ev); }
      for (const s of sockets.get(sessionId) || []) s.write(frame(JSON.stringify(ev)));
    },
    connections: (id) => (sockets.get(id)?.size || 0),
    dropConnections(id) { for (const s of [...(sockets.get(id) || [])]) s.destroy(); },
    failNextAttaches(n) { attachFailures = n; },
    async close() { for (const set of sockets.values()) for (const s of set) s.destroy(); await new Promise((r) => server.close(r)); },
  };
}
