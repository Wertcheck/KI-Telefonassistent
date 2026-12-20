/* Gemeinsame Bausteine der API-Hülle (docs/api-clients.md): Version, Request-ID, Deprecation-Header, Mindest-Client-Version. */
import { randomUUID } from 'node:crypto';

export const API_VERSION = '1';

/** Request-ID: eine gültige Client-ID (X-Request-Id, 8–64 Zeichen) wird übernommen, sonst erzeugt. Wird in Antwort-Header, Fehlerkörper und Logs geschrieben. */
export function requestIdOf(req) {
  if (req.telvoRequestId) return req.telvoRequestId;
  const h = req.headers?.['x-request-id'];
  req.telvoRequestId = typeof h === 'string' && /^[A-Za-z0-9._-]{8,64}$/.test(h) ? h : randomUUID();
  return req.telvoRequestId;
}

/** Deprecation-/Sunset-Header (RFC 9745 / RFC 8594) für einen Eintrag { deprecatedAt, sunset?, link? } (ISO-Zeitpunkte). */
export function deprecationHeaders({ deprecatedAt, sunset, link } = {}) {
  const h = {};
  const t = Date.parse(deprecatedAt); if (Number.isNaN(t)) return h;
  h.deprecation = `@${Math.floor(t / 1000)}`;
  if (sunset && !Number.isNaN(Date.parse(sunset))) h.sunset = new Date(sunset).toUTCString();
  if (link) h.link = `<${link}>; rel="deprecation"`;
  return h;
}
/** Sucht einen Deprecation-Eintrag { method, path, … } für Methode und Routenpfad (ohne /api/v1). */
export const matchDeprecation = (list, method, route) => (list || []).find((d) => d && d.method === method && d.path === route) || null;

/** Vergleicht dotted Versionen numerisch (1.10 > 1.9). Gibt <0, 0, >0 zurück; unlesbare Werte → null. */
export function compareVersions(a, b) {
  const p = (v) => (/^\d+(\.\d+){0,3}$/.test(String(v)) ? String(v).split('.').map(Number) : null);
  const x = p(a), y = p(b); if (!x || !y) return null;
  for (let i = 0; i < Math.max(x.length, y.length); i++) { const d = (x[i] || 0) - (y[i] || 0); if (d) return d; }
  return 0;
}
/** X-Telvo-Client: "<plattform>/<version>" (z. B. ios/1.4.2). */
export function parseClientHeader(v) {
  const m = /^(ios|android|web|other)\/(\d+(?:\.\d+){0,3})(?:[ +].*)?$/.exec(String(v || '').trim());
  return m ? { platform: m[1], version: m[2] } : null;
}
