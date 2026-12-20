/* Bot-Schutz für öffentliche Formulare (Registrierung, Passwort-Reset, Erneut-senden, Newsletter).
   basic     – Honeypot-Feld (muss leer sein) + signiertes Zeitstempel-Token (Formular frühestens nach 2 s, höchstens 2 h alt). Ohne externen Dienst.
   turnstile – zusätzlich ein CAPTCHA-Token, serverseitig bei einem Turnstile-kompatiblen Dienst geprüft (vorbereitet; benötigt TELVO_TURNSTILE_SECRET).
   Leere Konfiguration = aus (nur lokal/Test; in Produktion Pflicht). Das schützt vor einfachen Skripten, ersetzt aber kein WAF/DDoS-Schutz. */
import { hmac, safeEqual } from './security.mjs';

export function createBotcheck({ config, fetchImpl = fetch, now = () => Date.now() }) {
  const mode = config.botcheck.mode;
  const sign = (t) => hmac(config.hashSecret, 'bot:' + t).slice(0, 32);
  const uses = new Map();   // Token → Anzahl Verwendungen (je Prozess; begrenzt). Ein Token gilt höchstens MAX_USES-mal; danach muss ein neues geholt werden (Rate-Limit auf /botcheck, 2 s Wartezeit).
  const MAX_USES = 5, MAX_ENTRIES = 20000;
  return {
    mode,
    issue() { const t = now(); return { token: `${t}.${sign(t)}`, minDelayMs: 2000, mode, siteKey: config.botcheck.siteKey || null }; },
    /** @returns {Promise<'ok'|'honeypot'|'invalid'>} */
    async check({ hp, bt, captcha, ip }) {
      if (!mode) return 'ok';
      if (hp) return 'honeypot';
      const [t, sig] = String(bt || '').split('.'); const age = now() - Number(t);
      if (!t || !sig || !safeEqual(sig, sign(t)) || !(age >= 2000 && age <= 2 * 3600e3)) return 'invalid';
      const n = (uses.get(bt) || 0) + 1; if (n > MAX_USES) return 'invalid';
      uses.set(bt, n); if (uses.size > MAX_ENTRIES) uses.delete(uses.keys().next().value);
      if (mode === 'turnstile') {
        if (!captcha) return 'invalid';
        try {
          const r = await fetchImpl(config.botcheck.verifyUrl, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, signal: AbortSignal.timeout(5000), body: new URLSearchParams({ secret: config.botcheck.secret, response: String(captcha).slice(0, 2048), ...(ip ? { remoteip: ip } : {}) }) });
          return (await r.json()).success === true ? 'ok' : 'invalid';
        } catch { return 'invalid'; }
      }
      return 'ok';
    },
  };
}
