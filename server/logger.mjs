/* Strukturierte Logs ohne personenbezogene Daten: Rufnummern und IPs erscheinen nie im Klartext. */
const PHONE_LIKE = /(\+|00)?\d[\d\s().\-/]{6,}\d/g;
const EMAIL_LIKE = /[^\s@]+@[^\s@]+\.[^\s@]+/g;

/** Entfernt alles, was wie eine Rufnummer oder E-Mail-Adresse aussieht (z. B. aus Fehlermeldungen von Anbietern). */
export const scrub = (v) => (typeof v === 'string' ? v.replace(EMAIL_LIKE, '[email]').replace(PHONE_LIKE, '[nummer]').slice(0, 300) : v);

export function createLogger({ write = (line) => process.stdout.write(line + '\n'), level = 'info' } = {}) {
  const order = { debug: 0, info: 1, warn: 2, error: 3 };
  const emit = (lvl, evt, fields = {}) => {
    if (order[lvl] < order[level]) return;
    const safe = {};
    for (const [k, v] of Object.entries(fields)) {
      if (['phone', 'to', 'e164', 'number', 'ip', 'body', 'token', 'statusToken'].includes(k)) continue;   // nie loggen
      safe[k] = scrub(v);
    }
    write(JSON.stringify({ t: new Date().toISOString(), level: lvl, evt, ...safe }));
  };
  return { debug: (e, f) => emit('debug', e, f), info: (e, f) => emit('info', e, f), warn: (e, f) => emit('warn', e, f), error: (e, f) => emit('error', e, f) };
}
