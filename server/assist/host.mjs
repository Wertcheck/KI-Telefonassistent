/* Zielhost-Sperre für Aufrufe, die den OPENAI_API_KEY mitsenden (Text-Provider und Sprach-Client-Secret). An EINER Stelle.
   Der Schlüssel darf nur gesendet werden an: (a) den echten OpenAI-Host – ausschließlich mit TELVO_ALLOW_REAL_ASSIST=1; (b) Loopback/localhost (lokale Fake-Server für Tests);
   (c) Hosts, die ausdrücklich in TELVO_ASSIST_HOST_ALLOWLIST stehen (z. B. ein eigener Proxy) – dann nur über HTTPS. Alles andere (auch beliebige https-Hosts) wird abgelehnt:
   eine falsch gesetzte OPENAI_BASE_URL darf den Schlüssel nie an einen fremden Host schicken. Hostnamen werden normalisiert (Kleinschreibung, abschließender Punkt). */
const IPV4_LOOPBACK = /^127(?:\.\d{1,3}){3}$/;
export const normalizeHost = (h) => String(h || '').toLowerCase().replace(/^\[|\]$/g, '').replace(/\.+$/, '');
export const isRealOpenAiHost = (h) => { const n = normalizeHost(h); return n === 'openai.com' || n.endsWith('.openai.com'); };
export const isLoopbackHost = (h) => { const n = normalizeHost(h); return n === 'localhost' || n.endsWith('.localhost') || IPV4_LOOPBACK.test(n) || n === '::1'; };

/** → { real, loopback, listed, ok, reason }. `ok` = Senden ist ohne weitere Prüfung zulässig, außer bei real (dann zusätzlich allowReal). */
export function classifyTarget(baseUrl, { allowlist = [] } = {}) {
  let u; try { u = new URL(baseUrl); } catch { return { ok: false, reason: 'ungueltig' }; }
  if (!['https:', 'http:'].includes(u.protocol)) return { ok: false, reason: 'protokoll' };
  const host = normalizeHost(u.hostname), real = isRealOpenAiHost(host), loopback = isLoopbackHost(host);
  const listed = allowlist.map(normalizeHost).includes(host);
  if (u.username || u.password) return { ok: false, reason: 'zugangsdaten_in_url' };
  if (real) return { ok: u.protocol === 'https:', real: true, loopback: false, listed, host, reason: u.protocol === 'https:' ? null : 'https_noetig' };
  if (loopback) return { ok: true, real: false, loopback: true, listed, host, reason: null };
  if (listed && u.protocol === 'https:') return { ok: true, real: false, loopback: false, listed: true, host, reason: null };
  return { ok: false, real: false, loopback: false, listed, host, reason: listed ? 'https_noetig' : 'host_nicht_erlaubt' };
}
