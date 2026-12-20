/* Strukturierte Logs ohne personenbezogene Daten: Rufnummern und IPs erscheinen nie im Klartext. */
const PHONE_LIKE = /(\+|00)?\d[\d\s().\-/]{6,}\d/g;
const EMAIL_LIKE = /[^\s@]+@[^\s@]+\.[^\s@]+/g;

// Geheimnismuster: Verbindungs-URLs mit Zugangsdaten, Bearer-/Cookie-Token, Schlüssel-/Token-ähnliche Zeichenfolgen (>= 32 Zeichen Base64/Hex), Passwort-Hashes.
const SECRET_URL = /\b[a-z][a-z0-9+.-]*:\/\/[^\s/:@]+:[^\s/@]+@/gi;
const SECRET_AUTH = /\b(bearer|basic)\s+[A-Za-z0-9._~+\/=-]{8,}/gi;
const SECRET_COOKIE = /\b(telvo_session|session|token|secret|password|passwort|api[_-]?key|authorization)\s*[=:]\s*[^\s,;"']{6,}/gi;
const SECRET_HASH = /\b(?:scrypt|argon2\w*|\$2[aby])[$:.\w+\/=-]{16,}/gi;
const UUID_ONLY = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;   // IDs bleiben für die Fehlersuche lesbar
const SECRET_BLOB = /[A-Za-z0-9_\-+\/=]{32,}/g;
/** Entfernt alles, was wie eine Rufnummer, E-Mail-Adresse oder ein Geheimnis aussieht (z. B. aus Fehlermeldungen von Anbietern/Treibern). */
export const scrub = (v) => (typeof v === 'string' ? v.replace(SECRET_URL, '[zugangsdaten]@').replace(SECRET_AUTH, '$1 [geheimnis]').replace(SECRET_COOKIE, '$1=[geheimnis]').replace(SECRET_HASH, '[hash]').replace(SECRET_BLOB, (m) => (UUID_ONLY.test(m) ? m : '[geheimnis]')).replace(EMAIL_LIKE, '[email]').replace(PHONE_LIKE, '[nummer]').slice(0, 300) : v);

/** Felder, die nie ins Log gelangen (Inhalte, Geheimnisse, Anmeldedaten). Gilt rekursiv und unabhängig von Groß-/Kleinschreibung. `message` bleibt für Fehlerdiagnose erhalten, wird aber bereinigt und auf 120 Zeichen gekürzt. */
const DROP = new Set(['phone', 'to', 'e164', 'number', 'ip', 'body', 'token', 'statustoken', 'prompt', 'text', 'transcript', 'clientsecret', 'secret', 'authorization', 'refreshtoken', 'accesstoken', 'cookie', 'password', 'passwort', 'apikey', 'api_key', 'instructions', 'content']);
export function safeValue(k, v, depth = 0) {
  const lk = String(k).toLowerCase();
  if (DROP.has(lk)) return undefined;
  if (typeof v === 'string') return lk === 'message' ? scrub(v).slice(0, 120) : scrub(v);
  if (v && typeof v === 'object') {
    if (depth >= 4) return '[tief]';
    if (Array.isArray(v)) return v.slice(0, 20).map((x) => safeValue('', x, depth + 1));
    const o = {}; for (const [kk, vv] of Object.entries(v)) { const s = safeValue(kk, vv, depth + 1); if (s !== undefined) o[kk] = s; } return o;
  }
  return v;
}

export function createLogger({ write = (line) => process.stdout.write(line + '\n'), level = 'info' } = {}) {
  const order = { debug: 0, info: 1, warn: 2, error: 3 };
  const emit = (lvl, evt, fields = {}) => {
    if (order[lvl] < order[level]) return;
    if (evt && typeof evt === 'object') { fields = { ...evt, ...fields }; evt = String(fields.msg || 'log'); delete fields.msg; }   // Aufrufe der Form logger.warn({ msg, … }) werden ebenso bereinigt
    const safe = {};
    for (const [k, v] of Object.entries(fields)) { const s = safeValue(k, v); if (s !== undefined) safe[k] = s; }   // verbotene Schlüssel entfallen, Werte (auch verschachtelt) werden bereinigt
    write(JSON.stringify({ t: new Date().toISOString(), level: lvl, evt, ...safe }));
  };
  return { debug: (e, f) => emit('debug', e, f), info: (e, f) => emit('info', e, f), warn: (e, f) => emit('warn', e, f), error: (e, f) => emit('error', e, f) };
}
