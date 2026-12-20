/* Konfigurationsprüfung für Geheimnisse. In Produktion verweigert der Start schwache/fehlende/wiederverwendete Geheimnisse.
   Fehlermeldungen nennen NUR den Namen der Variable, nie den Wert. */
const WEAK = /^(changeme|change-me|secret|password|passwort|test|testing|example|beispiel|default|dev|devsecret|todo|xxx+|0+|1+|a+|x+|telvo|geheim|admin|letmein|welcome|qwert|asdf|abc123)/i;
/** Bekannte Tastatur-/Zahlenfolgen und Platzhalterwörter irgendwo im Wert (ein zufälliges Geheimnis enthält sie praktisch nie). */
const PATTERNS = ['qwertz', 'qwerty', 'asdfgh', 'yxcvbn', 'zxcvbn', '123456', '654321', 'abcdef', 'password', 'passwort', 'changeme', 'letmein', 'geheim', 'secret', 'platzhalter', 'example', 'beispiel'];

/** @returns {string|null} Problem (ohne Wert) oder null */
export function secretProblem(value, { min = 32 } = {}) {
  const v = String(value || '');
  if (v.length < min) return `kürzer als ${min} Zeichen`;
  if (WEAK.test(v) || /^(.{1,4})\1+$/.test(v)) return 'erkennbar schwach/Platzhalter/Wiederholung';
  if (new Set(v).size < 10) return 'zu geringe Zeichenvielfalt';
  const low = v.toLowerCase(); if (PATTERNS.some((p) => low.includes(p))) return 'enthält Tastatur-/Zahlenfolge oder Platzhalterwort';
  return null;
}

/** Produktionsprüfung. `env` = Prozessumgebung, `cfg` = fertige Konfiguration. Wirft bei Verstößen (Startabbruch). */
export function validateSecrets(cfg, env) {
  if (!cfg.production) return;
  const issues = [];
  const check = (name, value, opt) => { if (!value) return; const p = secretProblem(value, opt); if (p) issues.push(`${name}: ${p}`); };
  if (cfg.accounts?.enabled && !env.TELVO_HASH_SECRET) issues.push('TELVO_HASH_SECRET: fehlt');
  if (!env.TELVO_TENANT_CTX_KEY) issues.push('TELVO_TENANT_CTX_KEY: fehlt'); check('TELVO_TENANT_CTX_KEY', env.TELVO_TENANT_CTX_KEY);
  check('TELVO_HASH_SECRET', env.TELVO_HASH_SECRET); check('TELVO_WEBHOOK_SECRET', env.TELVO_WEBHOOK_SECRET);
  check('TELVO_PAYMENT_WEBHOOK_SECRET', env.TELVO_PAYMENT_WEBHOOK_SECRET); check('TELVO_PAYMENT_EVENT_KEY', env.TELVO_PAYMENT_EVENT_KEY);
  check('TELVO_TELEPHONY_WEBHOOK_SECRET', env.TELVO_TELEPHONY_WEBHOOK_SECRET); check('TELVO_MAIL_WEBHOOK_SECRET', env.TELVO_MAIL_WEBHOOK_SECRET); check('TELVO_PAYMENT_API_KEY', env.TELVO_PAYMENT_API_KEY, { min: 16 });
  check('TELVO_TURNSTILE_SECRET', env.TELVO_TURNSTILE_SECRET, { min: 16 }); check('OPENAI_WEBHOOK_SECRET', env.OPENAI_WEBHOOK_SECRET, { min: 16 });
  if (cfg.mailDriver === 'smtp') check('TELVO_SMTP_PASS', env.TELVO_SMTP_PASS, { min: 8 });
  const dk = cfg.dataKey; if (dk && (new Set(dk).size < 8)) issues.push('TELVO_DATA_KEY: erkennbar schwach (zu wenig Vielfalt)');
  const seen = new Map();   // Geheimnisse dürfen nicht für mehrere Zwecke wiederverwendet werden
  for (const k of ['TELVO_HASH_SECRET', 'TELVO_WEBHOOK_SECRET', 'TELVO_PAYMENT_WEBHOOK_SECRET', 'TELVO_PAYMENT_EVENT_KEY', 'TELVO_TELEPHONY_WEBHOOK_SECRET', 'TELVO_MAIL_WEBHOOK_SECRET', 'TELVO_TURNSTILE_SECRET', 'OPENAI_WEBHOOK_SECRET', 'TELVO_TENANT_CTX_KEY']) { const v = env[k]; if (!v) continue; if (seen.has(v)) issues.push(`${k}: gleicher Wert wie ${seen.get(v)}`); else seen.set(v, k); }
  if (env.TELVO_DATA_KEY && [...seen.keys()].includes(env.TELVO_DATA_KEY)) issues.push('TELVO_DATA_KEY: gleicher Wert wie ein anderes Geheimnis');
  const users = new Map();   // getrennte Datenbankrollen (Rechtetrennung)
  for (const k of ['TELVO_DATABASE_URL', 'TELVO_OPERATOR_DATABASE_URL', 'TELVO_PROVISIONER_DATABASE_URL']) {
    const v = env[k]; if (!v) continue; let u; try { u = new URL(v); } catch { issues.push(`${k}: keine gültige Verbindungs-URL`); continue; }
    // Verbindungsparameter können die Rolle überschreiben (?user=…, ?options=-c role=…): in Produktion verboten, damit die geprüfte Rolle auch die tatsächliche ist
    const bad = ['user', 'password', 'options', 'role', 'service', 'passfile'].filter((p) => u.searchParams.has(p)); if (bad.length) { issues.push(`${k}: Parameter ${bad.join(', ')} nicht erlaubt (Rollen-/Zugangs-Override)`); continue; }
    const role = decodeURIComponent(u.username).toLowerCase();
    if (['postgres', 'root', 'admin', 'superuser', 'telvo_owner'].includes(role) || /^(pg_|rds|cloudsql)/.test(role) || /(^|_)(admin|owner|super)/.test(role)) issues.push(`${k}: Administrator-/Eigentümer-/Superuser-Rolle nicht erlaubt`);
    if (role && users.has(role)) issues.push(`${k}: gleiche Rolle wie ${users.get(role)} (Rechtetrennung)`); else if (role) users.set(role, k);
  }
  if (issues.length) throw new Error('Unsichere Geheimnis-Konfiguration in Produktion: ' + issues.join('; '));
}
