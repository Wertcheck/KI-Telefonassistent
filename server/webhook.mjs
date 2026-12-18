/* Signaturprüfung für Anbieter-Webhooks: HMAC-SHA256 über „<Zeitstempel>.<Rohkörper>“, Zeitfenster gegen Replay. */
import { createHmac, timingSafeEqual } from 'node:crypto';

export const sign = (secret, ts, rawBody) => createHmac('sha256', secret).update(`${ts}.${rawBody}`).digest('hex');

/** Header-Format: `t=<unix-sekunden>,v1=<hex>`. */
export function verify({ secret, header, rawBody, toleranceSec = 300, now = Date.now() }) {
  if (!secret || typeof header !== 'string') return { ok: false, reason: 'signatur_fehlt' };
  const parts = Object.fromEntries(header.split(',').map((p) => p.trim().split('=')).filter((p) => p.length === 2));
  const ts = Number(parts.t), v1 = parts.v1;
  if (!Number.isInteger(ts) || typeof v1 !== 'string' || !/^[0-9a-f]{64}$/.test(v1)) return { ok: false, reason: 'signatur_format' };
  if (Math.abs(now / 1000 - ts) > toleranceSec) return { ok: false, reason: 'zeitfenster' };
  const a = Buffer.from(sign(secret, ts, rawBody), 'hex'), b = Buffer.from(v1, 'hex');
  return a.length === b.length && timingSafeEqual(a, b) ? { ok: true } : { ok: false, reason: 'signatur_ungueltig' };
}
