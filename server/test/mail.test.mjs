/* Versandschicht: SMTP-Treiber gegen einen lokalen Fake-SMTP-Server (kein echter Versand, keine externe Verbindung). */
import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { testDb } from './helpers/pg.mjs';
import { loadConfig } from '../config.mjs';
import { createAccounts } from '../accounts.mjs';
import { buildMessage } from '../modules/mailer.mjs';

const T = await testDb();
const skip = T ? false : 'TELVO_TEST_PG_HOST nicht gesetzt';
const silent = { info() {}, warn() {}, error() {} };

function fakeSmtp({ rejectRcpt = false } = {}) {
  const got = [];
  const server = net.createServer((s) => {
    let data = '', inData = false, cur = { raw: '' };
    s.write('220 fake ESMTP\r\n');
    s.on('data', (d) => {
      data += d.toString('utf8');
      for (;;) {
        if (inData) { const i = data.indexOf('\r\n.\r\n'); if (i < 0) return; cur.raw = data.slice(0, i); data = data.slice(i + 5); inData = false; got.push(cur); cur = { raw: '' }; s.write('250 queued\r\n'); continue; }
        const i = data.indexOf('\r\n'); if (i < 0) return; const line = data.slice(0, i); data = data.slice(i + 2);
        if (/^EHLO/i.test(line)) s.write('250-fake\r\n250 AUTH PLAIN\r\n');
        else if (/^AUTH/i.test(line)) s.write('235 ok\r\n');
        else if (/^MAIL FROM/i.test(line)) { cur.from = line; s.write('250 ok\r\n'); }
        else if (/^RCPT TO/i.test(line)) { cur.to = line; s.write(rejectRcpt ? '550 no\r\n' : '250 ok\r\n'); }
        else if (/^DATA/i.test(line)) { inData = true; s.write('354 go\r\n'); }
        else if (/^QUIT/i.test(line)) { s.write('221 bye\r\n'); s.end(); }
        else s.write('500 ?\r\n');
      }
    });
    s.on('error', () => {});
  });
  return new Promise((r) => server.listen(0, '127.0.0.1', () => r({ server, port: server.address().port, got })));
}
/** Zerlegt eine Nachricht: Kopf, Klartext (text/plain) und – falls vorhanden – HTML-Teil. */
const decode = (raw) => {
  const [head, ...rest] = raw.split('\r\n\r\n'); const body = rest.join('\r\n\r\n'); const b64 = (x) => Buffer.from(x.replace(/\r\n/g, ''), 'base64').toString('utf8');
  const bm = /boundary="([^"]+)"/.exec(head); if (!bm) return { head, text: b64(body), html: null };
  const parts = body.split('--' + bm[1]).filter((p) => /Content-Type/i.test(p)).map((p) => { const [h, ...b] = p.replace(/^\r\n/, '').split('\r\n\r\n'); return { type: /Content-Type: ([^;\r\n]+)/i.exec(h)[1], text: b64(b.join('\r\n\r\n')) }; });
  return { head, text: parts.find((x) => x.type === 'text/plain').text, html: parts.find((x) => x.type === 'text/html')?.text || null };
};
const env = (port, extra = {}) => ({ TELVO_ALLOWED_ORIGINS: 'http://portal.test', TELVO_ACCOUNT_LIMIT_SCALE: '100', TELVO_ACCOUNT_MIN_MS: '0', TELVO_MAIL_DRIVER: 'smtp', TELVO_SMTP_HOST: '127.0.0.1', TELVO_SMTP_PORT: String(port), TELVO_SMTP_USER: 'u', TELVO_SMTP_PASS: 'p',
  TELVO_MAIL_FROM_INFO: 'info@telvo.test', TELVO_MAIL_FROM_SUPPORT: 'kundenservice@telvo.test', TELVO_MAIL_DOMAIN_VERIFIED: '1', TELVO_MAIL_MARKETING_WINDOW: '0-24', ...extra });

test('Konfiguration: smtp nur mit Host, Absender und bestätigter Domain; Absender konfigurierbar', () => {
  assert.throws(() => loadConfig({ TELVO_MAIL_DRIVER: 'smtp' }), /TELVO_SMTP_HOST/);
  assert.throws(() => loadConfig({ TELVO_MAIL_DRIVER: 'smtp', TELVO_SMTP_HOST: 'x', TELVO_MAIL_FROM_INFO: 'info@telvo.test' }), /DOMAIN_VERIFIED/);
  assert.throws(() => loadConfig({ TELVO_MAIL_DRIVER: 'smtp', TELVO_SMTP_HOST: 'x', TELVO_MAIL_FROM_INFO: 'kaputt', TELVO_MAIL_DOMAIN_VERIFIED: '1' }), /Absenderadresse/);
  assert.throws(() => loadConfig({ TELVO_MAIL_DRIVER: 'ses' }), /outbox/);
  assert.equal(loadConfig({}).mailDriver, 'outbox');
  assert.throws(() => loadConfig({ TELVO_OPERATOR_FORM: 'gmbh' }), /einzelunternehmen/);
  assert.equal(loadConfig(env(25)).mail.fromSupport, 'kundenservice@telvo.test');
});
test('Nachrichtenaufbau: Kopfzeilen-Injektion wird abgelehnt, Umlaute im Betreff kodiert', () => {
  assert.throws(() => buildMessage({ from: 'a@b.test', to: 'x@y.test\r\nBcc: z@evil.test', subject: 's', text: 't' }), /Kopfzeile/);
  assert.throws(() => buildMessage({ from: 'a@b.test', to: 'x@y.test', subject: 's\nBcc: z', text: 't' }), /Kopfzeile/);
  assert.match(buildMessage({ from: 'a@b.test', to: 'x@y.test', subject: 'Bestätigen Sie', text: 't' }), /Subject: =\?UTF-8\?B\?/);
});
test('Treiber outbox: dispatch versendet nichts', { skip }, async () => {
  const acc = createAccounts({ config: loadConfig({ TELVO_ALLOWED_ORIGINS: 'http://portal.test' }), db: T.db4, logger: silent });
  await acc.notify.send({ template: 'already_registered', to: 'kein-versand@example.test' });
  assert.deepEqual(await acc.mailer.dispatch(), { sent: 0, failed: 0, suppressed: 0, skipped: true });
  assert.equal((await acc.notify.outbox({ to: 'kein-versand@example.test' }))[0].status, 'queued');
});
test('SMTP: Zustellung mit eingesetztem Link, danach kein Geheimnis mehr; Werbung nur mit Einwilligung, Abmeldelink und Betreiberangaben', { skip }, async () => {
  const smtp = await fakeSmtp();
  try {
    const cfg = loadConfig(env(smtp.port, { TELVO_OPERATOR_NAME: 'Test-Betreiber (Platzhalter)', TELVO_OPERATOR_ADDRESS: 'Teststr. 1, 00000 Teststadt', TELVO_OPERATOR_EMAIL: 'info@telvo.test', TELVO_OPERATOR_FORM: 'einzelunternehmen', TELVO_OPERATOR_REF: 'einzelunternehmen-test' }));
    const acc = createAccounts({ config: cfg, db: T.db4, logger: silent });
    await acc.identity.register({ email: 'smtp1@example.test', password: 'Sehr-geheim-2026!', name: 'Erika', company: 'Muster GmbH', acceptTerms: true });
    const r = await acc.mailer.dispatch(); assert.ok(r.sent >= 1, JSON.stringify(r));
    const m = smtp.got.find((g) => /smtp1@example\.test/.test(g.to)); assert.ok(m, 'Nachricht am Server'); const d = decode(m.raw);
    assert.match(d.text, /portal\/#\/verify\?token=[\w-]{40,}/); assert.match(m.from, /info@telvo\.test/); assert.match(d.head, /Auto-Submitted/); assert.doesNotMatch(d.head, /List-Unsubscribe/);
    const row = (await acc.notify.outbox({ to: 'smtp1@example.test' }))[0]; assert.equal(row.status, 'sent'); assert.equal(row.has_secret, false); assert.doesNotMatch(row.body_text, /token=/);
    assert.equal((await acc.mailer.dispatch()).sent, 0, 'nichts doppelt');
    // Werbung
    await acc.notify.requestMarketingConsent('werb@example.test', { source: 'newsletter', textVersion: 'x' });
    const ct = /token=([^\s&]+)/.exec((await acc.notify.outbox({ to: 'werb@example.test', reveal: true }))[0].body_text)[1]; await acc.notify.confirmMarketing(ct);
    await acc.notify.sendMarketing({ to: 'werb@example.test', subject: 'Neuigkeiten', text: 'Hallo' });
    await acc.mailer.dispatch(); const w = smtp.got.find((g) => /werb@example\.test/.test(g.to) && /List-Unsubscribe/.test(g.raw)); assert.ok(w, 'Werbe-Mail mit Abmeldekopf'); assert.match(decode(w.raw).text, /Test-Betreiber/);
    // Abmeldung zwischen Einreihen und Versand → unterdrückt
    await acc.notify.sendMarketing({ to: 'werb@example.test', subject: 'Zwei', text: 'zwei' });
    const n = smtp.got.length; await acc.notify.unsubscribe(decodeURIComponent(/token=([^\s&]+)/.exec(acc.notify.links.unsubscribe('werb@example.test'))[1]));
    await acc.mailer.dispatch(); assert.equal(smtp.got.length, n, 'nach Abmeldung nichts mehr gesendet');
    // Betreiberangaben unvollständig → Werbung wird nicht versendet (Rechtspflicht: Absenderidentität)
    const acc2 = createAccounts({ config: loadConfig(env(smtp.port)), db: T.db4, logger: silent });
    await acc2.notify.requestMarketingConsent('werb2@example.test', { source: 'newsletter', textVersion: 'x' });
    await acc2.notify.confirmMarketing(/token=([^\s&]+)/.exec((await acc2.notify.outbox({ to: 'werb2@example.test', reveal: true }))[0].body_text)[1]);
    await acc2.notify.sendMarketing({ to: 'werb2@example.test', subject: 'x', text: 'x' }); const n2 = smtp.got.length; const rr = await acc2.mailer.dispatch();
    assert.ok(rr.suppressed >= 1); assert.equal(smtp.got.filter((g) => /werb2@/.test(g.to)).length, 1 /* nur die Bestätigungsmail */); void n2;
  } finally { smtp.server.close(); }
});
test('SMTP-Fehler: Wiederholungen mit Wartezeit, nach 5 Versuchen failed, Geheimnis gelöscht, kein Inhalt im Fehlertext', { skip }, async () => {
  const smtp = await fakeSmtp({ rejectRcpt: true });
  try {
    const acc = createAccounts({ config: loadConfig(env(smtp.port)), db: T.db4, logger: silent });
    await acc.identity.register({ email: 'fail1@example.test', password: 'Sehr-geheim-2026!', name: 'F', company: 'F GmbH', acceptTerms: true });
    const o = await T.owner();
    for (let i = 0; i < 5; i++) { await o.query("UPDATE email_outbox SET next_attempt_at = now() WHERE to_email = 'fail1@example.test'"); await acc.mailer.dispatch(); }
    const row = (await o.query("SELECT status, attempts, secret_enc, error FROM email_outbox WHERE to_email = 'fail1@example.test'")).rows[0]; await o.end();
    assert.equal(row.status, 'failed'); assert.equal(row.attempts, 5); assert.equal(row.secret_enc, null); assert.match(row.error, /SMTP 550/); assert.doesNotMatch(row.error, /token|example/);
  } finally { smtp.server.close(); }
});
test.after(async () => { if (T) await T.drop(); });
