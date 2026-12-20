/* Sicherheits-Grundbausteine ohne Fremdabhängigkeit (node:crypto): Passwort-Hashing (scrypt), Token, TOTP (RFC 6238), Verschlüsselung (AES-256-GCM). */
import { scrypt, randomBytes, createHash, createHmac, createCipheriv, createDecipheriv, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

const scryptRaw = promisify(scrypt);
/** N3: Höchstens MAX_PARALLEL scrypt-Berechnungen gleichzeitig (je ~32 MiB, Thread-Pool-Schutz), weitere warten in einer begrenzten Warteschlange;
    ist sie voll, wird sofort abgelehnt (HTTP 503), statt Speicher/Thread-Pool des Servers zu erschöpfen. */
export class BusyError extends Error { constructor() { super('Server ausgelastet'); this.code = 'BUSY'; } }
export const scryptLimits = { maxParallel: 4, maxQueue: 32 };
let running = 0; const waiting = [];
async function scryptAsync(...args) {
  if (running >= scryptLimits.maxParallel) {
    if (waiting.length >= scryptLimits.maxQueue) throw new BusyError();
    await new Promise((r) => waiting.push(r));
  } else running++;
  try { return await scryptRaw(...args); }
  finally { const next = waiting.shift(); if (next) next(); else running--; }
}
export const scryptStats = () => ({ running, queued: waiting.length });
const SCRYPT = { N: 32768, r: 8, p: 1, keylen: 64, maxmem: 96 * 1024 * 1024 };

export const sha256 = (s) => createHash('sha256').update(s).digest('hex');
export const randomToken = (bytes = 32) => randomBytes(bytes).toString('base64url');
export const safeEqual = (a, b) => { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && timingSafeEqual(x, y); };

/** Format: scrypt$N$r$p$salt$hash – Parameter stehen im Hash, damit sie später angehoben werden können (needsRehash). */
export async function hashPassword(pw, params = SCRYPT) {
  const salt = randomBytes(16);
  const h = await scryptAsync(pw.normalize('NFKC'), salt, params.keylen, { N: params.N, r: params.r, p: params.p, maxmem: params.maxmem });
  return ['scrypt', params.N, params.r, params.p, salt.toString('base64'), h.toString('base64')].join('$');
}
export async function verifyPassword(pw, stored) {
  const parts = String(stored).split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
  const [, N, r, p, salt, hash] = parts, expected = Buffer.from(hash, 'base64');
  try {
    const h = await scryptAsync(String(pw).normalize('NFKC'), Buffer.from(salt, 'base64'), expected.length, { N: +N, r: +r, p: +p, maxmem: SCRYPT.maxmem });
    return h.length === expected.length && timingSafeEqual(h, expected);
  } catch (e) { if (e instanceof BusyError) throw e; return false; }   // Überlast ist kein „falsches Passwort“
}
export const needsRehash = (stored) => { const [, N, r, p] = String(stored).split('$'); return +N < SCRYPT.N || +r < SCRYPT.r || +p < SCRYPT.p; };
/** Scheinprüfung gegen Zeitunterschiede bei unbekannter E-Mail (verhindert Benutzer-Erkennung über die Antwortzeit). */
let dummy; export async function dummyVerify(pw) { dummy ||= await hashPassword('dummy-password-for-timing'); await verifyPassword(pw, dummy); }

const COMMON = new Set(['passwort123', 'password123', '1234567890', 'qwertzuiop', 'passwort1234', 'telvo123456', 'willkommen123', 'password1234', 'changeme123']);
/** Mindestlänge 10, nicht trivial, nicht die E-Mail. Gibt Fehlercodes zurück (leer = ok). */
export function passwordProblems(pw, email = '') {
  const out = [];
  if (typeof pw !== 'string' || pw.length < 10) out.push('zu_kurz');
  if (typeof pw === 'string' && pw.length > 200) out.push('zu_lang');
  if (typeof pw === 'string') {
    const l = pw.toLowerCase();
    if (COMMON.has(l) || /^(.)\1+$/.test(pw)) out.push('zu_einfach');
    if (email && (l === email.toLowerCase() || l.includes(email.split('@')[0].toLowerCase()) && email.split('@')[0].length >= 5)) out.push('enthaelt_email');
  }
  return out;
}

// ── TOTP (RFC 6238, SHA-1, 6 Stellen, 30 s) ─────────────────────────
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
export function base32Encode(buf) { let bits = '', out = ''; for (const b of buf) bits += b.toString(2).padStart(8, '0'); for (let i = 0; i < bits.length; i += 5) out += B32[parseInt(bits.slice(i, i + 5).padEnd(5, '0'), 2)]; return out; }
export function base32Decode(s) { let bits = ''; for (const c of s.replace(/=+$/, '').toUpperCase()) { const i = B32.indexOf(c); if (i < 0) throw new Error('base32'); bits += i.toString(2).padStart(5, '0'); } const out = []; for (let i = 0; i + 8 <= bits.length; i += 8) out.push(parseInt(bits.slice(i, i + 8), 2)); return Buffer.from(out); }
export const newTotpSecret = () => base32Encode(randomBytes(20));
export function totpAt(secretB32, step) {
  const msg = Buffer.alloc(8); msg.writeBigUInt64BE(BigInt(step));
  const h = createHmac('sha1', base32Decode(secretB32)).update(msg).digest();
  const o = h[h.length - 1] & 15, n = ((h[o] & 0x7f) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3];
  return String(n % 1_000_000).padStart(6, '0');
}
/** Prüft ±1 Zeitschritt; liefert den passenden Schritt (für Wiederverwendungsschutz) oder null. */
export function verifyTotp(secretB32, code, { now = Date.now(), lastStep = null, window = 1 } = {}) {
  if (!/^\d{6}$/.test(String(code))) return null;
  const cur = Math.floor(now / 30000);
  for (let d = -window; d <= window; d++) { const st = cur + d; if (lastStep !== null && st <= lastStep) continue; if (safeEqual(totpAt(secretB32, st), String(code))) return st; }
  return null;
}
export const otpauthUri = (secret, email, issuer = 'Telvo') => `otpauth://totp/${encodeURIComponent(issuer)}:${encodeURIComponent(email)}?secret=${secret}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=6&period=30`;

export function newRecoveryCodes(n = 8) { return Array.from({ length: n }, () => { const b = randomBytes(8).toString('hex'); return `${b.slice(0, 4)}-${b.slice(4, 8)}-${b.slice(8, 12)}-${b.slice(12)}`; }); }
export const hashRecovery = (c) => sha256('rc:' + String(c).trim().toLowerCase());

// ── Verschlüsselung ruhender Geheimnisse (AES-256-GCM, Schlüssel aus TELVO_DATA_KEY) ──
export function dataKey(env = process.env) {
  const raw = env.TELVO_DATA_KEY;
  if (raw) { const k = Buffer.from(raw, 'base64'); if (k.length !== 32) throw new Error('TELVO_DATA_KEY muss 32 Byte (Base64) lang sein.'); return k; }
  if (env.NODE_ENV === 'production' || !['local', 'test', undefined, ''].includes(env.TELVO_ENV)) throw new Error('TELVO_DATA_KEY fehlt (Pflicht außerhalb von local/test).');
  return createHash('sha256').update('telvo-dev-only-data-key').digest();   // nur lokal/Test
}
export function encrypt(plain, key) { const iv = randomBytes(12), c = createCipheriv('aes-256-gcm', key, iv), ct = Buffer.concat([c.update(String(plain), 'utf8'), c.final()]); return ['v1', iv.toString('base64'), c.getAuthTag().toString('base64'), ct.toString('base64')].join('.'); }
/** Entschlüsselt mit dem aktuellen Schlüssel; bei einer Liste werden bei Schlüsselrotation auch die vorherigen Schlüssel versucht (GCM-Tag verhindert Fehlentschlüsselung). */
export function decrypt(blob, keys) {
  const [v, iv, tag, ct] = String(blob).split('.'); if (v !== 'v1') throw new Error('Format');
  let last; for (const key of [].concat(keys)) { try { const d = createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64')); d.setAuthTag(Buffer.from(tag, 'base64')); return Buffer.concat([d.update(Buffer.from(ct, 'base64')), d.final()]).toString('utf8'); } catch (e) { last = e; } }
  throw last || new Error('Kein Schlüssel');
}
/** Aktueller Schlüssel + vorherige Schlüssel (TELVO_DATA_KEY_PREV, kommagetrennt, Base64) für die Rotation. */
export function dataKeys(env = process.env) {
  const prev = String(env.TELVO_DATA_KEY_PREV || '').split(',').map((s) => s.trim()).filter(Boolean).map((s) => { const k = Buffer.from(s, 'base64'); if (k.length !== 32) throw new Error('TELVO_DATA_KEY_PREV: jeder Schlüssel muss 32 Byte (Base64) lang sein.'); return k; });
  return [dataKey(env), ...prev];
}

export const hmac = (secret, s) => createHmac('sha256', secret).update(s).digest('hex');
export const isEmail = (s) => typeof s === 'string' && s.length <= 254 && /^[A-Za-z0-9.!#$%&'*+\/=?^_`{|}~-]+@[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?\.[A-Za-z]{2,}$/.test(s);
export const normEmail = (s) => String(s || '').trim().toLowerCase();
