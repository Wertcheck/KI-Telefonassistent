/* Benachrichtigungen. Zwei strikt getrennte Ströme:
   - transactional: Konto-/Sicherheits-/Vertragsmails (kein Tracking, keine Werbung)
   - marketing:     nur mit bestätigter Einwilligung (Double-Opt-In), nie ohne Abmeldelink; derzeit KEINE Kampagnen implementiert.
   Versand: Treiber „outbox“ speichert die Nachricht in der Datenbank (status queued) – es wird NICHTS versendet. Ein echter Versandtreiber
   (SMTP/API eines freigegebenen E-Mail-Dienstes) ist nicht angeschlossen; bis dahin gilt der Status „queued“ ehrlich als „nicht versendet“. */
import { randomToken, sha256 } from '../core/security.mjs';

const link = (base, path, params) => `${base.replace(/\/$/, '')}/#/${path}?${new URLSearchParams(params)}`;

export const TEMPLATES = {
  verify_email: (d) => ({ subject: 'Bitte bestätigen Sie Ihre E-Mail-Adresse', body: `Guten Tag${d.name ? ' ' + d.name : ''},\n\nbitte bestätigen Sie Ihre E-Mail-Adresse für Ihr Telvo-Konto:\n${d.link}\n\nDer Link ist 24 Stunden gültig. Wenn Sie kein Konto angelegt haben, ignorieren Sie diese Nachricht.\n\nIhr Telvo-Team` }),
  already_registered: () => ({ subject: 'Telvo: Es existiert bereits ein Konto', body: 'Guten Tag,\n\nfür diese E-Mail-Adresse besteht bereits ein Telvo-Konto. Wenn Sie sich registrieren wollten, melden Sie sich bitte an oder setzen Sie Ihr Passwort zurück. Wenn Sie das nicht waren, können Sie diese Nachricht ignorieren.\n\nIhr Telvo-Team' }),
  password_reset: (d) => ({ subject: 'Telvo: Passwort zurücksetzen', body: `Guten Tag,\n\nüber den folgenden Link können Sie ein neues Passwort festlegen (60 Minuten gültig):\n${d.link}\n\nWenn Sie das nicht angefordert haben, ignorieren Sie diese Nachricht; Ihr Passwort bleibt unverändert.\n\nIhr Telvo-Team` }),
  password_changed: () => ({ subject: 'Sicherheitshinweis: Ihr Telvo-Passwort wurde geändert', body: 'Guten Tag,\n\nIhr Telvo-Passwort wurde soeben geändert; alle anderen Sitzungen wurden beendet. Waren Sie das nicht, setzen Sie Ihr Passwort sofort zurück und wenden Sie sich an den Support.\n\nIhr Telvo-Team' }),
  mfa_enabled: () => ({ subject: 'Sicherheitshinweis: Zwei-Faktor-Anmeldung aktiviert', body: 'Guten Tag,\n\ndie Zwei-Faktor-Anmeldung wurde für Ihr Telvo-Konto aktiviert.\n\nIhr Telvo-Team' }),
  mfa_disabled: () => ({ subject: 'Sicherheitshinweis: Zwei-Faktor-Anmeldung deaktiviert', body: 'Guten Tag,\n\ndie Zwei-Faktor-Anmeldung wurde für Ihr Telvo-Konto deaktiviert. Waren Sie das nicht, ändern Sie sofort Ihr Passwort.\n\nIhr Telvo-Team' }),
  login_locked: () => ({ subject: 'Sicherheitshinweis: Anmeldung vorübergehend gesperrt', body: 'Guten Tag,\n\nnach mehreren fehlgeschlagenen Anmeldeversuchen wurde die Anmeldung für Ihr Telvo-Konto vorübergehend gesperrt. Waren Sie das nicht, ändern Sie Ihr Passwort.\n\nIhr Telvo-Team' }),
  subscription_changed: (d) => ({ subject: `Telvo: ${d.title}`, body: `Guten Tag,\n\n${d.text}\n\n${d.simulated ? 'HINWEIS: Dies ist ein Testvorgang ohne echte Zahlung.\n\n' : ''}Ihr Telvo-Team` }),
  activation_requested: (d) => ({ subject: 'Telvo: Ihre Aktivierungsanfrage ist eingegangen', body: `Guten Tag,\n\nwir haben Ihre Anfrage zur Aktivierung von „${d.assistant}“ erhalten. Telvo richtet Rufnummer und Weiterleitung ein und meldet sich bei Ihnen. Bis dahin nimmt der Assistent noch keine Anrufe entgegen.\n\nIhr Telvo-Team` }),
  marketing_confirm: (d) => ({ subject: 'Bitte bestätigen Sie Ihre Anmeldung zu Telvo-Produktinformationen', body: `Guten Tag,\n\nSie haben um Produktinformationen von Telvo per E-Mail gebeten. Zur Bestätigung (Double-Opt-In) öffnen Sie bitte:\n${d.link}\n\nOhne Bestätigung senden wir Ihnen keine Informationen. Sie können sich jederzeit abmelden.\n\nIhr Telvo-Team` }),
};

export function createNotify({ db, config, logger }) {
  const base = config.portalBase;
  async function send({ template, to, data = {}, userId = null, tenantId = null, stream = 'transactional' }) {
    const t = TEMPLATES[template]; if (!t) throw new Error(`Unbekannte Vorlage: ${template}`);
    const m = t(data);
    const id = await db.system(async (c) => (await c.query(
      `INSERT INTO email_outbox (stream, template, to_email, subject, body_text, user_id, tenant_id, driver) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
      [stream, template, to, m.subject, m.body, userId, tenantId, config.mailDriver])).rows[0].id);
    logger?.info?.('mail.queued', { template, stream });   // keine Adresse und kein Inhalt im Log
    return id;
  }
  return {
    send,
    links: { verify: (token) => link(base, 'verify', { token }), reset: (token) => link(base, 'reset', { token }), confirmMarketing: (token) => link(base, 'newsletter/confirm', { token }), unsubscribe: (token) => link(base, 'newsletter/unsubscribe', { token }) },
    /** Marketing-Einwilligung anfragen (Double-Opt-In). Es wird nur die Bestätigungsmail gequeued; ohne Bestätigung gilt keine Einwilligung. */
    async requestMarketingConsent(email, { source, textVersion }) {
      const confirm = randomToken(24), unsub = randomToken(24);
      const row = await db.system(async (c) => (await c.query(
        `INSERT INTO marketing_consents (email, text_version, source, confirm_token_hash, unsubscribe_token_hash) VALUES ($1,$2,$3,$4,$5)
         ON CONFLICT (email, purpose) DO UPDATE SET confirm_token_hash = CASE WHEN marketing_consents.confirmed_at IS NULL OR marketing_consents.revoked_at IS NOT NULL THEN EXCLUDED.confirm_token_hash ELSE marketing_consents.confirm_token_hash END,
           revoked_at = CASE WHEN marketing_consents.confirmed_at IS NULL OR marketing_consents.revoked_at IS NOT NULL THEN NULL ELSE marketing_consents.revoked_at END,
           confirmed_at = CASE WHEN marketing_consents.revoked_at IS NOT NULL THEN NULL ELSE marketing_consents.confirmed_at END,
           requested_at = now()
         RETURNING confirmed_at, revoked_at`, [email, textVersion, source, sha256(confirm), sha256(unsub)])).rows[0]);
      if (!row.confirmed_at) await send({ template: 'marketing_confirm', to: email, data: { link: this.links.confirmMarketing(confirm) } });
      return { pending: !row.confirmed_at };
    },
    async confirmMarketing(token) {
      return db.system(async (c) => (await c.query(
        `UPDATE marketing_consents SET confirmed_at = now(), confirm_token_hash = NULL WHERE confirm_token_hash = $1 AND revoked_at IS NULL AND requested_at > now() - interval '7 days' RETURNING id`, [sha256(String(token))])).rowCount === 1);
    },
    async unsubscribe(token) {
      return db.system(async (c) => (await c.query(`UPDATE marketing_consents SET revoked_at = now() WHERE unsubscribe_token_hash = $1 AND revoked_at IS NULL RETURNING id`, [sha256(String(token))])).rowCount >= 0);
    },
    /** Einziges Tor für Werbe-Mails: nur mit bestätigter, nicht widerrufener Einwilligung. Kampagnen/Vorlagen sind noch nicht implementiert. */
    async canSendMarketing(email) {
      return db.system(async (c) => (await c.query(`SELECT 1 FROM marketing_consents WHERE email = $1 AND purpose = 'produktinfo' AND confirmed_at IS NOT NULL AND revoked_at IS NULL`, [email])).rowCount === 1);
    },
    async outbox({ limit = 50, to } = {}) {   // nur für Tests/Betrieb, kein API-Endpunkt
      return db.system(async (c) => (await c.query(`SELECT * FROM email_outbox ${to ? 'WHERE to_email = $2' : ''} ORDER BY id DESC LIMIT $1`, to ? [limit, to] : [limit])).rows);
    },
  };
}
