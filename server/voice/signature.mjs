/* Webhook-Signaturprüfung (Header webhook-id, webhook-timestamp, webhook-signature "v1,<base64>").
   ACHTUNG: Das genaue OpenAI-Verfahren ist in der gelesenen Doku nur über das SDK-`unwrap` belegt (Fünf-Minuten-Toleranz laut Beispielcode).
   Implementiert ist das übliche „Standard-Webhooks“-Schema (HMAC-SHA256 über `${id}.${timestamp}.${body}`, Schlüssel = Base64 nach „whsec_“).
   [OFFEN] gegen einen offiziellen Testvektor prüfen, bevor echte Webhooks verarbeitet werden. */
import { createHmac, timingSafeEqual } from 'node:crypto';

export function signWebhook(secret, id, timestamp, body) {
  return 'v1,' + createHmac('sha256', keyOf(secret)).update(`${id}.${timestamp}.${body}`).digest('base64');
}
const keyOf = (secret) => (String(secret).startsWith('whsec_') ? Buffer.from(String(secret).slice(6), 'base64') : Buffer.from(String(secret), 'utf8'));

/** @returns {{ok: true} | {ok: false, reason: string}} */
export function verifyWebhook({ secret, headers, body, now = Date.now, toleranceSec = 300 }) {
  if (!secret) return { ok: false, reason: 'kein_geheimnis' };
  const id = headers['webhook-id'], ts = headers['webhook-timestamp'], sigHeader = headers['webhook-signature'];
  if (!id || !ts || !sigHeader) return { ok: false, reason: 'header_fehlt' };
  const t = Number(ts);
  if (!Number.isInteger(t) || Math.abs(now() / 1000 - t) > toleranceSec) return { ok: false, reason: 'zeitfenster' };
  const expected = Buffer.from(signWebhook(secret, id, ts, body));
  for (const part of String(sigHeader).split(' ')) {
    const got = Buffer.from(part);
    if (got.length === expected.length && timingSafeEqual(got, expected)) return { ok: true };
  }
  return { ok: false, reason: 'signatur' };
}
