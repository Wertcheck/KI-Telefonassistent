/* Teilnetz-Schlüssel für faire Kontingente (Übergabe-Token). Die IP-Adresse selbst wird nie gespeichert: nur ein HMAC des Teilnetzes (IPv4 /24, IPv6 /48). */
import { hmac } from './security.mjs';

/** Liefert das Teilnetz als Text ('203.0.113.0/24', '2001:db8:1::/48') oder 'unbekannt'. */
export function subnetOf(ip) {
  let s = String(ip || '').trim().toLowerCase(); if (!s) return 'unbekannt';
  const m4 = /^(?:::ffff:)?(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.\d{1,3}$/.exec(s);
  if (m4) { const o = m4.slice(1, 4).map(Number); return o.every((n) => n <= 255) ? `${o.join('.')}.0/24` : 'unbekannt'; }
  if (!/^[0-9a-f:]+$/.test(s) || !s.includes(':')) return 'unbekannt';
  const [head, tail = null] = s.split('::'); const a = head ? head.split(':') : [], b = tail === null ? [] : (tail ? tail.split(':') : []);
  if (tail === null && a.length !== 8) return 'unbekannt';
  const full = tail === null ? a : [...a, ...Array(8 - a.length - b.length).fill('0'), ...b];
  if (full.length !== 8 || full.some((x) => !/^[0-9a-f]{1,4}$/.test(x))) return 'unbekannt';
  return `${full.slice(0, 3).map((x) => x.replace(/^0+(?=.)/, '')).join(':')}::/48`;
}
export const subnetKey = (secret, ip) => hmac(secret, 'subnet:' + subnetOf(ip)).slice(0, 32);
