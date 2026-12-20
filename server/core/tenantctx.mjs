/* Kryptografisch gebundener Mandanten-/Benutzerkontext (Migration 0011, Befund M2).
   Der Schlüssel TELVO_TENANT_CTX_KEY lebt nur im Node-Prozess (und als abgeleitete HMAC-Pads in secret_material, nur für SECURITY-DEFINER-Funktionen lesbar).
   Signatur = HMAC-SHA256(SHA-256(Schlüsseltext), '<T|U>:' || id || ':' || exp) als Hex; exp = Ablauf in Unix-Sekunden. */
import { createHash, createHmac } from 'node:crypto';

/** Nur für lokale Entwicklung/Tests (öffentlich im Repository, daher in Produktion nie gültig). */
export const DEV_TENANT_CTX_KEY = 'telvo-dev-only-tenant-context-key-do-not-use-in-production-0001';
export const CTX_TTL_SECONDS = 600;     // die Datenbank akzeptiert höchstens 3600 s Restlaufzeit

/** Löst den Schlüssel auf: Env-Wert; ohne Wert nur außerhalb der Produktion der Entwicklungsschlüssel. */
export function resolveTenantCtxKey(env = process.env) {
  const k = env.TELVO_TENANT_CTX_KEY;
  if (k) return k;
  if (env.NODE_ENV === 'production') throw new Error('TELVO_TENANT_CTX_KEY fehlt (mindestens 32 Zeichen): ohne ihn ist keine Mandantentrennung möglich.');
  return DEV_TENANT_CTX_KEY;
}

export function createContextSigner(keyText, { now = () => Date.now() } = {}) {
  if (typeof keyText !== 'string' || keyText.length < 32) throw new Error('TELVO_TENANT_CTX_KEY: mindestens 32 Zeichen erforderlich.');
  const key = createHash('sha256').update(keyText, 'utf8').digest();
  const mac = (kind, id, exp) => createHmac('sha256', key).update(`${kind}:${id}:${exp}`, 'utf8').digest('hex');
  return {
    /** @returns {{id:string, exp:string, sig:string}} */
    sign(kind, id) { const exp = String(Math.floor(now() / 1000) + CTX_TTL_SECONDS); return { id: id || '', exp: id ? exp : '', sig: id ? mac(kind, id, exp) : '' }; },
    mac,
  };
}
