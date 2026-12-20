/* Versandschicht für die E-Mail-Outbox. Treiber:
     outbox – kein Versand (Standard, lokale Entwicklung): Nachrichten bleiben „queued“.
     smtp   – SMTP-Versand über einen freigegebenen Dienst (Zugangsdaten und VERIFIZIERTE Absenderdomain erforderlich: TELVO_MAIL_DOMAIN_VERIFIED=1).
   Der Treiber ist technisch vorbereitet; ohne Konfiguration wird nie versendet. Es gibt keine Abhängigkeiten (node:net/node:tls).
   Werbe-Mails: Einwilligung wird im Moment des Versands erneut geprüft; ohne vollständige Betreiberangaben (Impressumsdaten) werden sie nicht versendet. */
import net from 'node:net';
import tls from 'node:tls';
import { randomUUID } from 'node:crypto';
import { decrypt } from '../core/security.mjs';

const CRLF = '\r\n';
const noCtl = (s) => /[\r\n\0]/.test(String(s));
const b64lines = (s) => Buffer.from(s, 'utf8').toString('base64').replace(/(.{76})/g, '$1' + CRLF);
const encWord = (s) => (/^[\x20-\x7e]*$/.test(s) ? s : `=?UTF-8?B?${Buffer.from(s, 'utf8').toString('base64')}?=`);
const addrOf = (a) => { const m = /<([^>]+)>/.exec(a); return m ? m[1] : a; };
const plainAddr = (a) => /^[^\s<>,;"]+@[^\s<>,;"]+$/.test(a);   // Empfänger ohne Anzeigename/Klammern (Schutz vor Text im To-Feld)

/** Baut eine RFC-5322-Nachricht (text/plain, UTF-8, Base64). */
export function buildMessage({ from, to, replyTo, subject, text, listUnsubscribe, marketing, domain }) {
  for (const v of [from, to, replyTo || '', subject, listUnsubscribe || '']) if (noCtl(v)) throw new Error('Ungültige Kopfzeile');
  const h = [`From: ${from}`, `To: ${to}`, ...(replyTo ? [`Reply-To: ${replyTo}`] : []), `Subject: ${encWord(subject)}`, `Date: ${new Date().toUTCString()}`,
    `Message-ID: <${randomUUID()}@${domain || 'telvo.invalid'}>`, 'MIME-Version: 1.0', 'Content-Type: text/plain; charset=UTF-8', 'Content-Transfer-Encoding: base64',
    ...(marketing ? [`List-Unsubscribe: <${listUnsubscribe}>`, 'Precedence: bulk'] : ['Auto-Submitted: auto-generated'])];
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
export function createMailer({ db, config, logger, send = smtpSend }) {
  const m = config.mail;
  const ready = () => config.mailDriver === 'smtp' && m.domainVerified && m.host && m.fromInfo;
  const operatorComplete = () => Boolean(config.operator.name && config.operator.address && config.operator.email);
  const footer = () => `\n\n—\n${config.operator.name || ''}${config.operator.address ? ' · ' + config.operator.address : ''}`;
  return {
    ready,
    /** Verarbeitet fällige Nachrichten. Ohne Treiber/Domainverifizierung passiert nichts (Nachrichten bleiben queued). */
    async dispatch({ limit = 20 } = {}) {
      if (!ready()) return { sent: 0, failed: 0, suppressed: 0, skipped: true };
      const out = { sent: 0, failed: 0, suppressed: 0 };
      const rows = await db.system(async (c) => (await c.query(`SELECT * FROM email_outbox WHERE status = 'queued' AND next_attempt_at <= now() ORDER BY id LIMIT $1`, [limit])).rows);
      for (const r of rows) {
        // Anspruch auf die Zeile (parallele Dispatcher): nur wer sie auf „sending“-Zeitfenster schiebt, versendet.
        const claimed = await db.system(async (c) => (await c.query(`UPDATE email_outbox SET next_attempt_at = now() + interval '5 minutes', attempts = attempts + 1 WHERE id = $1 AND status = 'queued' AND next_attempt_at <= now() RETURNING id`, [r.id])).rowCount);
        if (!claimed) continue;
        try {
          if (r.stream === 'marketing') {
            const ok = operatorComplete() && (await db.system(async (c) => (await c.query(`SELECT 1 FROM marketing_consents WHERE email = $1 AND purpose = 'produktinfo' AND confirmed_at IS NOT NULL AND revoked_at IS NULL`, [r.to_email])).rowCount === 1));
            if (!ok) { await db.system((c) => c.query(`UPDATE email_outbox SET status = 'suppressed', secret_enc = NULL, error = 'Einwilligung/Betreiberangaben fehlen' WHERE id = $1`, [r.id])); out.suppressed++; continue; }
          }
          let text = r.body_text;
          if (r.secret_enc) {
            if (!r.secret_expires_at || new Date(r.secret_expires_at) <= new Date()) { await db.system((c) => c.query(`UPDATE email_outbox SET status = 'failed', secret_enc = NULL, error = 'Link abgelaufen' WHERE id = $1`, [r.id])); out.failed++; continue; }
            text = text.replace('{{LINK}}', decrypt(r.secret_enc, config.dataKeys));
          }
          if (r.stream === 'marketing') text += footer();
          const from = r.stream === 'transactional' && /^(password_|verify_|mfa_|login_|already_)/.test(r.template) ? `Telvo <${m.fromInfo}>` : `Telvo <${m.fromSupport || m.fromInfo}>`;
          const data = buildMessage({ from, to: r.to_email, replyTo: m.replyTo || m.fromSupport || m.fromInfo, subject: r.subject, text, listUnsubscribe: r.list_unsubscribe, marketing: r.stream === 'marketing', domain: m.fromInfo.split('@')[1] });
          await send({ host: m.host, port: m.port, secure: m.secure, user: m.user, pass: m.pass, starttls: true, requireTls: config.production, heloName: m.fromInfo.split('@')[1] }, { from, to: r.to_email, data });
          await db.system((c) => c.query(`UPDATE email_outbox SET status = 'sent', sent_at = now(), secret_enc = NULL, error = NULL WHERE id = $1`, [r.id])); out.sent++;
        } catch (e) {
          const final = r.attempts + 1 >= MAX_ATTEMPTS;
          await db.system((c) => c.query(`UPDATE email_outbox SET status = $2, next_attempt_at = now() + ($3 || ' minutes')::interval, error = $4, secret_enc = CASE WHEN $2 = 'failed' THEN NULL ELSE secret_enc END WHERE id = $1`, [r.id, final ? 'failed' : 'queued', String(Math.min(60, 2 ** (r.attempts + 1))), String(e.message).slice(0, 200)]));
          out.failed++; logger?.warn?.('mail.fehler', { template: r.template, versuch: r.attempts + 1 });   // keine Adresse, kein Inhalt
        }
      }
      return out;
    },
  };
}
