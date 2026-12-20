/* Benachrichtigungen. Zwei strikt getrennte Ströme:
   - transactional: Konto-/Sicherheits-/Vertragsmails (kein Tracking, keine Werbung)
   - marketing:     nur mit bestätigter Einwilligung (Double-Opt-In), nie ohne Abmeldelink; derzeit KEINE Kampagnen implementiert.
   Versand: Treiber „outbox“ speichert die Nachricht in der Datenbank (status queued) – es wird NICHTS versendet. Ein echter Versandtreiber
   (SMTP/API eines freigegebenen E-Mail-Dienstes) ist nicht angeschlossen; bis dahin gilt der Status „queued“ ehrlich als „nicht versendet“. */
import { randomToken, sha256, hmac, safeEqual, encrypt, decrypt } from '../core/security.mjs';
import { EXTRA_TEMPLATES } from './mail-templates.mjs';

const link = (base, path, params) => `${base.replace(/\/$/, '')}/#/${path}?${new URLSearchParams(params)}`;

/** M7: Von Kunden frei wählbare Namen (Firma, Assistent, Einlader, Anzeigename) dürfen in Mails weder Links noch Markup noch Steuerzeichen enthalten (Phishing über Einladungs-/Registrierungsmails).
    Entfernt URLs (mit/ohne Schema), www-Adressen, E-Mail-Adressen, domänenähnliche Wörter, Markup-/Anführungszeichen und Steuerzeichen und kürzt auf max Zeichen. Bewusst ohne verschachtelte Quantoren (lineare Laufzeit). */
export function plainName(v, max = 60) {
  let t = String(v ?? '').slice(0, 400).replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069\u200b-\u200f\ufeff]+/g, ' ');
  t = t.replace(/(?:https?|ftp|file|javascript|data|mailto):\S*/gi, '').replace(/www\.\S*/gi, '').replace(/\S+@\S+/g, '').replace(/\S+\.[A-Za-z]{2,}\S*/g, '');
  t = t.replace(/<[^<>]{0,200}>/g, ' ').replace(/[<>"`\[\]{}|\\„“”]/g, '').replace(/\s+/g, ' ').trim();
  return t.slice(0, max).trim();
}
/** Freitext aus Systemmeldungen: nur Links/Markup entfernen (Sätze mit Punkten bleiben lesbar). */
export function plainMessage(v, max = 400) {
  return String(v ?? '').slice(0, 2000).replace(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]+/g, ' ').replace(/(?:https?|ftp|file|javascript|data|mailto):\S*/gi, '').replace(/www\.\S*/gi, '').replace(/\S+@\S+/g, '').replace(/[<>`]/g, '').replace(/[ \t]+/g, ' ').trim().slice(0, max);
}
const NAME_KEYS = ['name', 'tenant', 'inviter', 'assistant', 'mandant'];

export const TEMPLATES = {
  verify_email: (d) => ({ subject: 'Bitte bestätigen Sie Ihre E-Mail-Adresse', body: `Guten Tag${d.name ? ' ' + d.name : ''},\n\nbitte bestätigen Sie Ihre E-Mail-Adresse für Ihr Telvo-Konto:\n${d.link}\n\nDer Link ist 24 Stunden gültig. Wenn Sie kein Konto angelegt haben, ignorieren Sie diese Nachricht.\n\nIhr Telvo-Team` }),
  already_registered: () => ({ subject: 'Telvo: Es existiert bereits ein Konto', body: 'Guten Tag,\n\nfür diese E-Mail-Adresse besteht bereits ein Telvo-Konto. Wenn Sie sich registrieren wollten, melden Sie sich bitte an oder setzen Sie Ihr Passwort zurück. Wenn Sie das nicht waren, können Sie diese Nachricht ignorieren.\n\nIhr Telvo-Team' }),
  password_reset: (d) => ({ subject: 'Telvo: Passwort zurücksetzen', body: `Guten Tag,\n\nüber den folgenden Link können Sie ein neues Passwort festlegen (60 Minuten gültig):\n${d.link}\n\nWenn Sie das nicht angefordert haben, ignorieren Sie diese Nachricht; Ihr Passwort bleibt unverändert.\n\nIhr Telvo-Team` }),
  password_changed: () => ({ subject: 'Sicherheitshinweis: Ihr Telvo-Passwort wurde geändert', body: 'Guten Tag,\n\nIhr Telvo-Passwort wurde soeben geändert; alle anderen Sitzungen wurden beendet. Waren Sie das nicht, setzen Sie Ihr Passwort sofort zurück und wenden Sie sich an den Support.\n\nIhr Telvo-Team' }),
  mfa_enabled: () => ({ subject: 'Sicherheitshinweis: Zwei-Faktor-Anmeldung aktiviert', body: 'Guten Tag,\n\ndie Zwei-Faktor-Anmeldung wurde für Ihr Telvo-Konto aktiviert.\n\nIhr Telvo-Team' }),
  mfa_disabled: () => ({ subject: 'Sicherheitshinweis: Zwei-Faktor-Anmeldung deaktiviert', body: 'Guten Tag,\n\ndie Zwei-Faktor-Anmeldung wurde für Ihr Telvo-Konto deaktiviert. Waren Sie das nicht, ändern Sie sofort Ihr Passwort.\n\nIhr Telvo-Team' }),
  login_locked: () => ({ subject: 'Sicherheitshinweis: Anmeldung vorübergehend gesperrt', body: 'Guten Tag,\n\nnach mehreren fehlgeschlagenen Anmeldeversuchen wurde die Anmeldung für Ihr Telvo-Konto vorübergehend gesperrt. Waren Sie das nicht, ändern Sie Ihr Passwort.\n\nIhr Telvo-Team' }),
  subscription_changed: (d) => ({ subject: `Telvo: ${d.title}`, body: `Guten Tag,\n\n${d.text}\n\n${d.simulated ? 'HINWEIS: Dies ist ein Testvorgang ohne echte Zahlung.\n\n' : ''}Ihr Telvo-Team` }),
  operator_payment_notice: (d) => ({ subject: `Telvo-Betrieb: ${d.title}${d.simulated ? ' (SANDBOX)' : ''}`, body: `Betreiberhinweis (keine Kundenmitteilung).\n\nMandant: ${d.mandant}\nEreignis: ${d.ereignis}\nAbweichung: ${d.gruende}\nErwartet (Cent): ${d.erwartet}\nErhalten (Cent): ${d.erhalten}\n\nDas Abonnement wurde NICHT aktiviert bzw. verlängert. Prüfen Sie die Zahlung beim Anbieter; Klärung: scripts/operator.mjs payment-clear <Mandant> "Vermerk".\n${d.simulated ? '\nHINWEIS: Sandbox-Vorgang ohne echte Zahlung.\n' : ''}` }),
  activation_requested: (d) => ({ subject: 'Telvo: Ihre Aktivierungsanfrage ist eingegangen', body: `Guten Tag,\n\nwir haben Ihre Anfrage zur Aktivierung von „${d.assistant}“ erhalten. Telvo richtet Rufnummer und Weiterleitung ein und meldet sich bei Ihnen. Bis dahin nimmt der Assistent noch keine Anrufe entgegen.\n\nIhr Telvo-Team` }),
  onboarding_ready: (d) => ({ subject: 'Telvo: Ihr Assistent ist bereit zur Prüfung', body: `Guten Tag,\n\nIhr Assistent „${d.assistant}“ wurde eingerichtet und automatisch getestet. Bitte prüfen Sie das Testgespräch im Kundenportal und geben Sie ihn frei.\n${d.simulated ? '\nHINWEIS: Dieser Durchlauf ist eine Simulation (Testmodus). Es wird keine Rufnummer geschaltet und nichts aktiviert.\n' : ''}\nIhr Telvo-Team` }),
  onboarding_failed: (d) => ({ subject: 'Telvo: Die Einrichtung konnte nicht abgeschlossen werden', body: `Guten Tag,\n\ndie Einrichtung Ihres Assistenten konnte nicht abgeschlossen werden.\n${d.message}\n\nSie können sie im Kundenportal erneut starten oder Ihre Angaben anpassen.\n\nIhr Telvo-Team` }),
  onboarding_sandbox_done: (d) => ({ subject: 'Telvo: Testbetrieb abgeschlossen (nicht aktiv)', body: `Guten Tag,\n\nSie haben „${d.assistant}“ im Testmodus freigegeben. Der Assistent ist NICHT aktiv und nimmt keine Anrufe an. Für die Live-Schaltung ist ein eingerichteter Telefonieanbieter erforderlich.\n\nIhr Telvo-Team` }),
  assistant_activated: (d) => ({ subject: 'Telvo: Ihr Assistent ist aktiv', body: `Guten Tag,\n\nIhr Assistent „${d.assistant}“ ist aktiviert und nimmt Anrufe an. Status und Einstellungen finden Sie im Kundenportal.\n\nIhr Telvo-Team` }),
  invitation: (d) => ({ subject: 'Telvo: Einladung zu einem Team', body: `Guten Tag,\n\nEin Telvo-Kunde hat Sie zu einem Team bei Telvo eingeladen (Rolle: ${d.role}).\nAngaben des Einladenden (nicht von Telvo geprüft): Einladender: „${d.inviter || 'unbekannt'}“, Team: „${d.tenant}“.\nMelden Sie sich mit dieser E-Mail-Adresse an (oder registrieren Sie sich) und öffnen Sie dann den Link:\n${d.link}\n\nDer Link ist 7 Tage gültig. Wenn Sie die Einladung nicht erwarten, ignorieren Sie diese Nachricht.\n\nIhr Telvo-Team` }),
  marketing_info: (d) => ({ subject: d.subject, body: `${d.text}\n\n—\nSie erhalten diese Nachricht, weil Sie Produktinformationen von Telvo angefordert und bestätigt haben.\nAbmelden (jederzeit, ein Klick): ${d.unsubscribe}\n` }),
  marketing_confirm: (d) => ({ subject: 'Bitte bestätigen Sie Ihre Anmeldung zu Telvo-Produktinformationen', body: `Guten Tag,\n\nSie haben um Produktinformationen von Telvo per E-Mail gebeten. Zur Bestätigung (Double-Opt-In) öffnen Sie bitte:\n${d.link}\n\nOhne Bestätigung senden wir Ihnen keine Informationen. Sie können sich jederzeit abmelden.\n\nIhr Telvo-Team` }),
};

for (const [k, v] of Object.entries(EXTRA_TEMPLATES)) if (!(k in TEMPLATES)) TEMPLATES[k] = v;   // weitere Vorlagen (mail-templates.mjs); bestehende Namen haben Vorrang

/** Gültigkeit der in der Outbox verschlüsselt abgelegten Links (Stunden). Danach wird der Link gelöscht (purgeOutbox). */
const SECRET_TTL_H = { verify_email: 24, password_reset: 1, marketing_confirm: 24 * 7, invitation: 24 * 7 };
const b64u = (s) => Buffer.from(s, 'utf8').toString('base64url');

export function createNotify({ db, config, logger }) {
  const base = config.portalBase;
  const key = config.dataKey, keys = config.dataKeys;
  /** Abmelde-Token (N11): signiert statt gespeichert – <b64(email)>.<HMAC>. Lässt sich nicht erraten oder für andere Adressen fälschen und bleibt dauerhaft gültig. */
  const unsubToken = (email) => `${b64u(email)}.${hmac(config.hashSecret, 'unsub:' + email).slice(0, 40)}`;
  const parseUnsub = (token) => {
    const [p, sig] = String(token || '').split('.'); if (!p || !sig || p.length > 400) return null;
    let email; try { email = Buffer.from(p, 'base64url').toString('utf8'); } catch { return null; }
    return email && [config.hashSecret, ...(config.hashSecretPrev || [])].some((sec) => safeEqual(sig, hmac(sec, 'unsub:' + email).slice(0, 40))) ? email : null;
  };

  /** N12: Der Link (mit Token) wird NICHT im Klartext gespeichert: body_text enthält {{LINK}}, der Link liegt verschlüsselt (AES-256-GCM) mit Ablauf in secret_enc.
      Ein Versandtreiber setzt ihn erst im Moment des Versands ein. */
  async function send({ template, to, data = {}, userId = null, tenantId = null, stream = 'transactional', listUnsubscribe = null, idempotencyKey = null }) {
    const t = TEMPLATES[template]; if (!t) throw new Error(`Unbekannte Vorlage: ${template}`);
    const { link, ...rest } = data;
    // Links in Mails führen ausschließlich auf die Portal-Basis-URL (kein Phishing-/Open-Redirect-Risiko durch Aufrufer)
    for (const v of [link, rest.portal]) if (v && !String(v).startsWith(base.replace(/\/$/, '') + '/')) throw new Error('Link außerhalb der Portal-Basis-URL');
    const clean = (v) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, ' ').trim() : v);   // keine Header-/Zeilenumbruch-Injektion über Namen
    const m = t({ ...Object.fromEntries(Object.entries(rest).map(([k, v]) => [k, ['text', 'body', 'link', 'unsubscribe'].includes(k) ? v : NAME_KEYS.includes(k) ? plainName(v) : k === 'message' ? plainMessage(v) : clean(v)])), ...(link ? { link: '{{LINK}}' } : {}) });
    m.subject = clean(m.subject);
    const ttl = SECRET_TTL_H[template] || 24;
    const id = await db.system(async (c) => { const ins = (await c.query(
      `INSERT INTO email_outbox (stream, template, to_email, subject, body_text, user_id, tenant_id, driver, secret_enc, secret_expires_at, list_unsubscribe, idempotency_key)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9, CASE WHEN $9::text IS NULL THEN NULL ELSE now() + ($10 || ' hours')::interval END, $11, $12)
       ON CONFLICT (idempotency_key) WHERE idempotency_key IS NOT NULL DO NOTHING RETURNING id`,
      [stream, template, to, m.subject, m.body, userId, tenantId, config.mailDriver, link ? encrypt(link, key) : null, String(ttl), listUnsubscribe, idempotencyKey ? String(idempotencyKey).slice(0, 200) : null])).rows[0];
      return ins ? ins.id : (await c.query('SELECT id FROM email_outbox WHERE idempotency_key = $1', [String(idempotencyKey).slice(0, 200)])).rows[0].id;   // gleiche Ursache → vorhandene Nachricht
    });
    logger?.info?.('mail.queued', { template, stream });   // keine Adresse, kein Link, kein Inhalt im Log
    return id;
  }
  const self = {
    send,
    links: { portal: (path = '') => `${base.replace(/\/$/, '')}/${path ? '#/' + path : ''}`, verify: (token) => link(base, 'verify', { token }), reset: (token) => link(base, 'reset', { token }), invite: (token) => link(base, 'invite', { token }),
      confirmMarketing: (token) => link(base, 'newsletter/confirm', { token }), unsubscribe: (email) => link(base, 'newsletter/unsubscribe', { token: unsubToken(email) }) },
    /** Marketing-Einwilligung anfragen (Double-Opt-In). Es wird nur die Bestätigungsmail gequeued; ohne Bestätigung gilt keine Einwilligung. */
    async requestMarketingConsent(email, { source, textVersion }) {
      const confirm = randomToken(24);
      const row = await db.system(async (c) => (await c.query(
        `INSERT INTO marketing_consents (email, text_version, source, confirm_token_hash, unsubscribe_token_hash) VALUES ($1,$2,$3,$4,$5)
         ON CONFLICT (email, purpose) DO UPDATE SET confirm_token_hash = CASE WHEN marketing_consents.confirmed_at IS NULL OR marketing_consents.revoked_at IS NOT NULL THEN EXCLUDED.confirm_token_hash ELSE marketing_consents.confirm_token_hash END,
           revoked_at = CASE WHEN marketing_consents.confirmed_at IS NULL OR marketing_consents.revoked_at IS NOT NULL THEN NULL ELSE marketing_consents.revoked_at END,
           confirmed_at = CASE WHEN marketing_consents.revoked_at IS NOT NULL THEN NULL ELSE marketing_consents.confirmed_at END,
           requested_at = now()
         RETURNING confirmed_at, revoked_at`, [email, textVersion, source, sha256(confirm), sha256(randomToken(16))])).rows[0]);
      if (!row.confirmed_at) await send({ template: 'marketing_confirm', to: email, data: { link: self.links.confirmMarketing(confirm) } });
      return { pending: !row.confirmed_at };
    },
    async confirmMarketing(token) {
      return db.system(async (c) => (await c.query(
        `UPDATE marketing_consents SET confirmed_at = now(), confirm_token_hash = NULL WHERE confirm_token_hash = $1 AND revoked_at IS NULL AND confirmed_at IS NULL AND requested_at > now() - interval '7 days' RETURNING id`, [sha256(String(token))])).rowCount === 1);
    },
    /** Abmeldung per signiertem Token. Idempotent; ungültiges Token → false. Widerruf wird dauerhaft gespeichert und bereits wartende Werbe-Mails werden unterdrückt. */
    async unsubscribe(token) {
      const email = parseUnsub(token); if (!email) return false;
      await db.system(async (c) => {
        await c.query(`UPDATE marketing_consents SET revoked_at = coalesce(revoked_at, now()), confirm_token_hash = NULL WHERE email = $1`, [email]);
        await c.query(`UPDATE email_outbox SET status = 'suppressed', secret_enc = NULL WHERE stream = 'marketing' AND status = 'queued' AND to_email = $1`, [email]);
      });
      return true;
    },
    /** Einziges Tor für Werbe-Mails: nur mit bestätigter, nicht widerrufener Einwilligung. */
    async canSendMarketing(email) {
      return db.system(async (c) => (await c.query(`SELECT 1 FROM marketing_consents WHERE email = $1 AND purpose = 'produktinfo' AND confirmed_at IS NOT NULL AND revoked_at IS NULL`, [email])).rowCount === 1);
    },
    /** Werbe-Mail einreihen: nur mit Einwilligung; stets mit Abmeldelink (Text und List-Unsubscribe-Header). Ohne Einwilligung passiert nichts. */
    async sendMarketing({ to, subject, text }) {
      if (!(await self.canSendMarketing(to))) return { queued: false, reason: 'keine_einwilligung' };
      const unsubscribe = self.links.unsubscribe(to);
      const id = await send({ template: 'marketing_info', to, stream: 'marketing', data: { subject: String(subject).slice(0, 200), text: String(text).slice(0, 20000), unsubscribe }, listUnsubscribe: unsubscribe });
      return { queued: true, id };
    },
    /** Nur für Tests/Betrieb, kein API-Endpunkt. `reveal` setzt den (noch gültigen) Link in den Text ein – nur lokal/Test (Dev-Ausgang). */
    async outbox({ limit = 50, to, reveal = false } = {}) {
      const rows = await db.system(async (c) => (await c.query(`SELECT * FROM email_outbox ${to ? 'WHERE to_email = $2' : ''} ORDER BY id DESC LIMIT $1`, to ? [limit, to] : [limit])).rows);
      return rows.map(({ secret_enc, secret_expires_at, ...r }) => {
        const live = secret_enc && new Date(secret_expires_at) > new Date();
        return { ...r, has_secret: Boolean(secret_enc), body_text: reveal && live ? r.body_text.replace('{{LINK}}', decrypt(secret_enc, keys)) : r.body_text };
      });
    },
    /** Bereinigung: abgelaufene Links werden gelöscht, Mails älter als 30 Tage entfernt (Aufbewahrung begrenzt). */
    async purgeOutbox() {
      return db.system(async (c) => {
        const a = await c.query(`UPDATE email_outbox SET secret_enc = NULL WHERE secret_enc IS NOT NULL AND (secret_expires_at < now() OR status IN ('sent','suppressed','failed'))`);
        const b = await c.query(`DELETE FROM email_outbox WHERE created_at < now() - interval '30 days'`);
        await c.query(`DELETE FROM mail_events WHERE received_at < now() - interval '90 days'`);   // Replay-Schutz-Einträge: das Zeitfenster der Signatur ist 5 Minuten
        return { secretsCleared: a.rowCount, deleted: b.rowCount };
      });
    },
  };
  return self;
}
