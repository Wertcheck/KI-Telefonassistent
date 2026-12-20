/* Versandschicht für die E-Mail-Outbox. Treiber:
     outbox – kein Versand (Standard, lokale Entwicklung): Nachrichten bleiben „queued“. Das ist der PLATZHALTER-MODUS und überall als solcher gekennzeichnet (mode()).
     smtp   – SMTP-Versand über einen freigegebenen Dienst (Zugangsdaten und VERIFIZIERTE Absenderdomain erforderlich: TELVO_MAIL_DOMAIN_VERIFIED=1).
   Der Treiber ist technisch vorbereitet; ohne Konfiguration wird nie versendet. Es gibt keine Abhängigkeiten (node:net/node:tls).
   Werbe-Mails: Einwilligung wird im Moment des Versands erneut geprüft; ohne vollständige Betreiberangaben (Impressumsdaten) werden sie nicht versendet.
   Zustellung: Wiederholung mit Backoff (2, 4, 8 … max. 60 min), nach 5 Versuchen Status „failed“ (Dead-Letter; Sicht: scripts/operator.mjs mail-dead),
   Unterdrückungsliste, Rate-Limit je Empfänger und Stunde (Rückstellung ohne Versuchsverbrauch), Versandfenster nur für Werbung,
   Bounce-/Beschwerde-Webhook (signiert, Replay-Schutz). Jede Nachricht: Klartext + einfaches HTML (multipart/alternative), Fußzeile aus den Betreiberdaten. */
import net from 'node:net';
import tls from 'node:tls';
import { randomUUID } from 'node:crypto';
import { decrypt } from '../core/security.mjs';
import { verify as verifySignature } from '../webhook.mjs';
import { withFooter, toHtml, operatorComplete } from './mail-layout.mjs';

const CRLF = '\r\n';
const noCtl = (s) => /[\r\n\0]/.test(String(s));
const b64lines = (s) => Buffer.from(s, 'utf8').toString('base64').replace(/(.{76})/g, '$1' + CRLF);
const encWord = (s) => (/^[\x20-\x7e]*$/.test(s) ? s : `=?UTF-8?B?${Buffer.from(s, 'utf8').toString('base64')}?=`);
const addrOf = (a) => { const m = /<([^>]+)>/.exec(a); return m ? m[1] : a; };
const plainAddr = (a) => /^[^\s<>,;"]+@[^\s<>,;"]+$/.test(a);   // Empfänger ohne Anzeigename/Klammern (Schutz vor Text im To-Feld)

/** Baut eine RFC-5322-Nachricht (UTF-8, Base64). Mit `html` als multipart/alternative (Klartext zuerst), sonst text/plain. */
export function buildMessage({ from, to, replyTo, subject, text, html, listUnsubscribe, marketing, domain, messageId }) {
  for (const v of [from, to, replyTo || '', subject, listUnsubscribe || '', messageId || '']) if (noCtl(v)) throw new Error('Ungültige Kopfzeile');
  const boundary = 'telvo-' + randomUUID();
  const h = [`From: ${from}`, `To: ${to}`, ...(replyTo ? [`Reply-To: ${replyTo}`] : []), `Subject: ${encWord(subject)}`, `Date: ${new Date().toUTCString()}`,
    `Message-ID: <${messageId || randomUUID()}@${domain || 'telvo.invalid'}>`, 'MIME-Version: 1.0',
    ...(html ? [`Content-Type: multipart/alternative; boundary="${boundary}"`] : ['Content-Type: text/plain; charset=UTF-8', 'Content-Transfer-Encoding: base64']),
    ...(marketing ? [`List-Unsubscribe: <${listUnsubscribe}>`, 'Precedence: bulk'] : ['Auto-Submitted: auto-generated'])];
  if (html) {
    const part = (type, body) => `--${boundary}${CRLF}Content-Type: ${type}; charset=UTF-8${CRLF}Content-Transfer-Encoding: base64${CRLF}${CRLF}${b64lines(body)}${CRLF}`;
    return h.join(CRLF) + CRLF + CRLF + part('text/plain', text) + part('text/html', html) + `--${boundary}--${CRLF}`;
  }
  return h.join(CRLF) + CRLF + CRLF + b64lines(text) + CRLF;
}

/** Minimaler SMTP-Client: EHLO, optional STARTTLS, AUTH PLAIN, MAIL/RCPT/DATA. Eine Nachricht je Verbindung. */
export async function smtpSend(cfg, { from, to, data }) {
  const timeout = cfg.timeoutMs || 10000;
  let sock = cfg.secure ? tls.connect({ host: cfg.host, port: cfg.port, servername: cfg.host, rejectUnauthorized: cfg.rejectUnauthorized !== false }) : net.connect({ host: cfg.host, port: cfg.port });
  sock.setTimeout(timeout);
  let buf = '', waiter = null, fail = null;
  const feed = () => { if (!waiter) return; const lines = buf.split(CRLF); if (lines.length < 2) return;
    const complete = lines.slice(0, -1); const last = complete[complete.length - 1];
    if (/^\d{3} /.test(last) || /^\d{3}$/.test(last)) { const w = waiter; waiter = null; const reply = complete; buf = lines[lines.length - 1]; w.res({ code: Number(last.slice(0, 3)), lines: reply }); } };
  const wire = (s) => { s.on('data', (d) => { buf += d.toString('utf8'); feed(); }); s.on('error', (e) => { fail = e; if (waiter) { waiter.rej(e); waiter = null; } }); s.on('timeout', () => { const e = new Error('SMTP-Zeitüberschreitung'); s.destroy(e); }); };
  wire(sock);
  const read = () => new Promise((res, rej) => { if (fail) return rej(fail); waiter = { res, rej }; feed(); });
  const cmd = async (line, ok) => { sock.write(line + CRLF); const r = await read(); if (!ok.includes(r.code)) throw new Error(`SMTP ${r.code}`); return r; };
  try {
    let r = await read(); if (r.code !== 220) throw new Error(`SMTP ${r.code}`);
    r = await cmd(`EHLO ${cfg.heloName || 'telvo.local'}`, [250]);
    if (!cfg.secure && cfg.starttls !== false && r.lines.some((l) => /STARTTLS/i.test(l))) {
      await cmd('STARTTLS', [220]); sock.removeAllListeners('data');
      sock = tls.connect({ socket: sock, servername: cfg.host, rejectUnauthorized: cfg.rejectUnauthorized !== false }); sock.setTimeout(timeout); buf = ''; wire(sock);
      r = await cmd(`EHLO ${cfg.heloName || 'telvo.local'}`, [250]);
    } else if (!cfg.secure && cfg.requireTls) throw new Error('TLS erforderlich, Server bietet kein STARTTLS');
    if (cfg.user) await cmd('AUTH PLAIN ' + Buffer.from(`\0${cfg.user}\0${cfg.pass}`).toString('base64'), [235]);
    if (!plainAddr(to)) throw new Error('Ungültiger Empfänger');
    await cmd(`MAIL FROM:<${addrOf(from)}>`, [250]); await cmd(`RCPT TO:<${addrOf(to)}>`, [250, 251]); await cmd('DATA', [354]);
    sock.write(data.replace(/^\./gm, '..') + '.' + CRLF); const done = await read(); if (done.code !== 250) throw new Error(`SMTP ${done.code}`);
    try { await cmd('QUIT', [221]); } catch { /* egal */ }
  } finally { sock.destroy(); }
}

const MAX_ATTEMPTS = 5;
const EMAIL = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]{2,}$/;
const clip = (s, n) => String(s ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, n);

/** Stunde (0–23) in Europe/Berlin – für das Versandfenster der Werbung. */
export function berlinHour(ms = Date.now()) { return Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Berlin', hour: 'numeric', hourCycle: 'h23' }).format(new Date(ms))); }

export function createMailer({ db, config, logger, send = smtpSend, now = Date.now }) {
  const m = config.mail;
  const ready = () => config.mailDriver === 'smtp' && m.domainVerified && m.host && m.fromInfo;
  const [winFrom, winTo] = String(m.marketingWindow || '8-20').split('-').map(Number);
  const inMarketingWindow = () => { const h = berlinHour(now()); return h >= winFrom && h < winTo; };

  /** Unterdrückt eine Adresse (harter Bounce, Beschwerde, manuell) und stoppt wartende Mails an sie. Idempotent. */
  async function suppress(email, reason, source = 'webhook', note = null) {
    const e = String(email).trim().toLowerCase();
    await db.system(async (c) => {
      await c.query(`INSERT INTO email_suppressions (email, reason, source, note) VALUES ($1,$2,$3,$4) ON CONFLICT (email) DO NOTHING`, [e, reason, clip(source, 60), note ? clip(note, 200) : null]);
      await c.query(`UPDATE email_outbox SET status = 'suppressed', secret_enc = NULL, error = 'Unterdrückungsliste' WHERE status = 'queued' AND lower(to_email) = $1`, [e]);
    });
  }

  return {
    ready,
    /** Betriebsart für Anzeige im Portal/Betreiberstatus: 'outbox' = Platzhalter ohne Versand, 'smtp' = Versand aktiv. */
    mode() {
      if (ready()) return { mode: 'smtp', live: true, note: 'E-Mail-Versand über SMTP aktiv.' };
      return { mode: 'outbox', live: false, note: config.mailDriver === 'smtp' ? 'SMTP konfiguriert, aber nicht einsatzbereit.' : 'PLATZHALTER: E-Mails werden nur in der Ausgangsbox gespeichert und NICHT versendet.' };
    },
    suppress,
    /** Verarbeitet fällige Nachrichten. Ohne Treiber/Domainverifizierung passiert nichts (Nachrichten bleiben queued). */
    async dispatch({ limit = 20 } = {}) {
      if (!ready()) return { sent: 0, failed: 0, suppressed: 0, skipped: true };
      const out = { sent: 0, failed: 0, suppressed: 0, deferred: 0 };
      const rows = await db.system(async (c) => (await c.query(`SELECT * FROM email_outbox WHERE status = 'queued' AND next_attempt_at <= now() ORDER BY id LIMIT $1`, [limit])).rows);
      for (const r of rows) {
        // Anspruch auf die Zeile (parallele Dispatcher): nur wer sie auf „sending“-Zeitfenster schiebt, versendet.
        const claimed = await db.system(async (c) => (await c.query(`UPDATE email_outbox SET next_attempt_at = now() + interval '5 minutes', attempts = attempts + 1 WHERE id = $1 AND status = 'queued' AND next_attempt_at <= now() RETURNING id`, [r.id])).rowCount);
        if (!claimed) continue;
        const defer = (minutes) => db.system((c) => c.query(`UPDATE email_outbox SET next_attempt_at = now() + ($2 || ' minutes')::interval, attempts = GREATEST(attempts - 1, 0) WHERE id = $1`, [r.id, String(minutes)]));
        try {
          const to = r.to_email.toLowerCase();
          if ((await db.system((c) => c.query('SELECT 1 FROM email_suppressions WHERE email = $1', [to]))).rowCount) {
            await db.system((c) => c.query(`UPDATE email_outbox SET status = 'suppressed', secret_enc = NULL, error = 'Unterdrückungsliste' WHERE id = $1`, [r.id])); out.suppressed++; continue;
          }
          if (r.stream === 'marketing') {
            const ok = operatorComplete(config) && (await db.system(async (c) => (await c.query(`SELECT 1 FROM marketing_consents WHERE email = $1 AND purpose = 'produktinfo' AND confirmed_at IS NOT NULL AND revoked_at IS NULL`, [r.to_email])).rowCount === 1));
            if (!ok) { await db.system((c) => c.query(`UPDATE email_outbox SET status = 'suppressed', secret_enc = NULL, error = 'Einwilligung/Betreiberangaben fehlen' WHERE id = $1`, [r.id])); out.suppressed++; continue; }
            if (!inMarketingWindow()) { await defer(30); out.deferred++; continue; }   // Werbung nur im Versandfenster
          }
          const recent = (await db.system((c) => c.query(`SELECT count(*)::int AS n FROM email_outbox WHERE lower(to_email) = $1 AND status = 'sent' AND sent_at > now() - interval '1 hour'`, [to]))).rows[0].n;
          if (recent >= m.ratePerRecipientHour) { await defer(10); out.deferred++; continue; }   // Schutz vor Mail-Flut an eine Adresse (auch bei Missbrauch von „Passwort vergessen“)
          let text = r.body_text;
          if (r.secret_enc) {
            if (!r.secret_expires_at || new Date(r.secret_expires_at) <= new Date()) { await db.system((c) => c.query(`UPDATE email_outbox SET status = 'failed', secret_enc = NULL, error = 'Link abgelaufen' WHERE id = $1`, [r.id])); out.failed++; continue; }
            text = text.replace('{{LINK}}', decrypt(r.secret_enc, config.dataKeys));
          }
          text = withFooter(text, config);
          const html = toHtml({ subject: r.subject, text, config });
          const messageId = randomUUID();
          const from = r.stream === 'transactional' && /^(password_|verify_|mfa_|login_|already_)/.test(r.template) ? `Telvo <${m.fromInfo}>` : `Telvo <${m.fromSupport || m.fromInfo}>`;
          const domain = m.fromInfo.split('@')[1];
          const data = buildMessage({ from, to: r.to_email, replyTo: m.replyTo || m.fromSupport || m.fromInfo, subject: r.subject, text, html, listUnsubscribe: r.list_unsubscribe, marketing: r.stream === 'marketing', domain, messageId: `${messageId}` });
          await send({ host: m.host, port: m.port, secure: m.secure, user: m.user, pass: m.pass, starttls: true, requireTls: config.production, heloName: domain }, { from, to: r.to_email, data });
          await db.system((c) => c.query(`UPDATE email_outbox SET status = 'sent', sent_at = now(), secret_enc = NULL, error = NULL, message_id = $2 WHERE id = $1`, [r.id, `${messageId}@${domain}`])); out.sent++;
        } catch (e) {
          const final = r.attempts + 1 >= MAX_ATTEMPTS;
          await db.system((c) => c.query(`UPDATE email_outbox SET status = $2, next_attempt_at = now() + ($3 || ' minutes')::interval, error = $4, secret_enc = CASE WHEN $2 = 'failed' THEN NULL ELSE secret_enc END WHERE id = $1`, [r.id, final ? 'failed' : 'queued', String(Math.min(60, 2 ** (r.attempts + 1))), String(e.message).slice(0, 200)]));
          out.failed++; logger?.warn?.(final ? 'mail.dead_letter' : 'mail.fehler', { template: r.template, versuch: r.attempts + 1 });   // keine Adresse, kein Inhalt
        }
      }
      return out;
    },
    /** Bounce-/Beschwerde-Webhook des Versanddienstes (generisches Format, signiert wie die übrigen Webhooks: Header x-telvo-signature = t=<s>,v1=<hex>).
        Körper: { id, type: 'bounce'|'complaint'|'delivered', email, messageId?, permanent?: boolean, reason? }. Replay: Zeitfenster + Ereignis-ID. */
    async handleWebhook({ rawBody, headers = {} }) {
      if (!m.webhookSecret) return { status: 404, body: { error: 'nicht_gefunden' } };
      if (Buffer.byteLength(rawBody || '') > 8192) return { status: 413, body: { error: 'zu_gross' } };
      const v = verifySignature({ secret: m.webhookSecret, header: headers['x-telvo-signature'], rawBody, now: now() });
      if (!v.ok) { logger?.warn?.('mail.webhook_abgelehnt', { reason: v.reason }); return { status: 400, body: { error: 'signatur' } }; }
      let p; try { p = JSON.parse(rawBody); } catch { return { status: 400, body: { error: 'json' } }; }
      const type = p?.type, id = typeof p?.id === 'string' ? p.id.trim().slice(0, 100) : '';
      const email = typeof p?.email === 'string' ? p.email.trim().toLowerCase() : '';
      if (!id || !['bounce', 'complaint', 'delivered'].includes(type) || (type !== 'delivered' && !EMAIL.test(email))) return { status: 422, body: { error: 'ereignis' } };
      const fresh = await db.system(async (c) => (await c.query('INSERT INTO mail_events (event_id, type) VALUES ($1,$2) ON CONFLICT (event_id) DO NOTHING RETURNING event_id', [id, type])).rowCount);
      if (!fresh) return { status: 200, body: { ok: true, duplicate: true } };
      if (type === 'delivered') return { status: 200, body: { ok: true } };
      const mid = typeof p.messageId === 'string' ? p.messageId.replace(/^<|>$/g, '').slice(0, 200) : null;
      const reason = clip(p.reason || (type === 'complaint' ? 'Beschwerde' : 'Zustellung nicht möglich'), 200);
      const permanent = type === 'complaint' || p.permanent === true;
      await db.system(async (c) => {
        if (mid) await c.query(`UPDATE email_outbox SET status = CASE WHEN $3 AND $4 THEN 'bounced' ELSE status END, bounced_at = now(), bounce_reason = $2 WHERE message_id = $1`, [mid, reason, permanent, type === 'bounce']);
        if (type === 'complaint') await c.query(`UPDATE marketing_consents SET revoked_at = coalesce(revoked_at, now()), confirm_token_hash = NULL WHERE email = $1`, [email]);
      });
      if (permanent) await suppress(email, type === 'complaint' ? 'complaint' : 'bounce', 'webhook', reason);
      return { status: 200, body: { ok: true, suppressed: permanent } };
    },
  };
}
