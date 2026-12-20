/* E-Mail-System: Vorlagen und Layout, Idempotenz, Unterdrückungsliste, Rate-Limit, Versandfenster, Dead-Letter mit Betreibersicht, Bounce-/Beschwerde-Webhook, Vorschau-CLI.
   Versand ausschließlich gegen einen lokalen Fake-SMTP-Server (kein echter Versand, keine externe Verbindung). */
import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { spawnSync } from 'node:child_process';
import { testDb } from './helpers/pg.mjs';
import { loadConfig } from '../config.mjs';
import { createApp } from '../app.mjs';
import { createMockProvider } from '../providers/mock.mjs';
import { createAccounts } from '../accounts.mjs';
import { createNotify, TEMPLATES } from '../modules/notify.mjs';
import { createMailer, berlinHour } from '../modules/mailer.mjs';
import { createOperator } from '../modules/operator.mjs';
import { SAMPLE_DATA } from '../modules/mail-templates.mjs';
import { previewMail, templateNames } from '../modules/mail-preview.mjs';
import { withFooter, toHtml, footerLines } from '../modules/mail-layout.mjs';
import { sign } from '../webhook.mjs';

const T = await testDb();
const skip = T ? false : 'TELVO_TEST_PG_HOST nicht gesetzt';
const silent = { info() {}, warn() {}, error() {} };
const WH = 'mail-webhook-geheimnis-fuer-tests-0123456789abcdef';
const OPERATOR = { TELVO_OPERATOR_NAME: 'Test-Betreiber (Platzhalter)', TELVO_OPERATOR_ADDRESS: 'Teststr. 1, 00000 Teststadt', TELVO_OPERATOR_EMAIL: 'info@telvo.test', TELVO_OPERATOR_FORM: 'einzelunternehmen', TELVO_OPERATOR_REF: 'einzelunternehmen-test' };
test.after(async () => { if (T) await T.drop(); });

function fakeSmtp(state = { reject: false }) {
  const got = [];
  const server = net.createServer((s) => {
    let data = '', inData = false, cur = { raw: '' };
    s.write('220 fake ESMTP\r\n');
    s.on('data', (d) => {
      data += d.toString('utf8');
      for (;;) {
        if (inData) { const i = data.indexOf('\r\n.\r\n'); if (i < 0) return; cur.raw = data.slice(0, i); data = data.slice(i + 5); inData = false; got.push(cur); cur = { raw: '' }; s.write('250 queued\r\n'); continue; }
        const i = data.indexOf('\r\n'); if (i < 0) return; const line = data.slice(0, i); data = data.slice(i + 2);
        if (/^EHLO/i.test(line)) s.write('250-fake\r\n250 AUTH PLAIN\r\n'); else if (/^AUTH/i.test(line)) s.write('235 ok\r\n');
        else if (/^MAIL FROM/i.test(line)) { cur.from = line; s.write('250 ok\r\n'); } else if (/^RCPT TO/i.test(line)) { cur.to = line; s.write(state.reject ? '550 no\r\n' : '250 ok\r\n'); }
        else if (/^DATA/i.test(line)) { inData = true; s.write('354 go\r\n'); } else if (/^QUIT/i.test(line)) { s.write('221 bye\r\n'); s.end(); } else s.write('500 ?\r\n');
      }
    });
    s.on('error', () => {});
  });
  return new Promise((r) => server.listen(0, '127.0.0.1', () => r({ server, port: server.address().port, got, state })));
}
const decode = (raw) => {
  const [head, ...rest] = raw.split('\r\n\r\n'); const body = rest.join('\r\n\r\n'); const b64 = (x) => Buffer.from(x.replace(/\r\n/g, ''), 'base64').toString('utf8');
  const bm = /boundary="([^"]+)"/.exec(head); if (!bm) return { head, text: b64(body), html: null };
  const parts = body.split('--' + bm[1]).filter((p) => /Content-Type/i.test(p)).map((p) => { const [h, ...b] = p.replace(/^\r\n/, '').split('\r\n\r\n'); return { type: /Content-Type: ([^;\r\n]+)/i.exec(h)[1], text: b64(b.join('\r\n\r\n')) }; });
  return { head, text: parts.find((x) => x.type === 'text/plain').text, html: parts.find((x) => x.type === 'text/html')?.text || null, types: parts.map((p) => p.type) };
};
const env = (port, extra = {}) => ({ TELVO_ALLOWED_ORIGINS: 'http://portal.test', TELVO_ACCOUNT_LIMIT_SCALE: '100', TELVO_ACCOUNT_MIN_MS: '0', TELVO_MAIL_DRIVER: 'smtp', TELVO_SMTP_HOST: '127.0.0.1', TELVO_SMTP_PORT: String(port), TELVO_SMTP_USER: 'u', TELVO_SMTP_PASS: 'p',
  TELVO_MAIL_FROM_INFO: 'info@telvo.test', TELVO_MAIL_FROM_SUPPORT: 'kundenservice@telvo.test', TELVO_MAIL_DOMAIN_VERIFIED: '1', TELVO_MAIL_MARKETING_WINDOW: '0-24', TELVO_MAIL_WEBHOOK_SECRET: WH, ...extra });
const hdr = (body, ts = Math.floor(Date.now() / 1000), secret = WH) => `t=${ts},v1=${sign(secret, ts, body)}`;
const hook = (mailer, ev, o = {}) => { const raw = typeof ev === 'string' ? ev : JSON.stringify(ev); return mailer.handleWebhook({ rawBody: raw, headers: { 'x-telvo-signature': o.sig === null ? undefined : (o.sig || hdr(raw, o.ts, o.secret)) } }); };
const owner = async (sql, p) => { const c = await T.owner(); try { return await c.query(sql, p); } finally { await c.end(); } };
let k = 0; const addr = (p) => `${p}${++k}@example.test`;

// ───────────────────────── Vorlagen und Layout (ohne Datenbank) ─────────────────────────
test('Vorlagen: alle vollständig, ohne Platzhalterreste und ohne sensible Inhalte; Pflichtvorlagen vorhanden', () => {
  const required = ['verify_email', 'password_reset', 'password_changed', 'mfa_enabled', 'mfa_disabled', 'invitation', 'activation_requested', 'onboarding_started', 'onboarding_failed', 'onboarding_blocked', 'onboarding_ready', 'assistant_activated',
    'payment_problem', 'subscription_canceled', 'deletion_requested', 'deletion_executed', 'team_member_added', 'team_role_changed', 'team_member_removed', 'pool_low', 'test_mail'];
  for (const r of required) assert.ok(TEMPLATES[r], `Vorlage fehlt: ${r}`);
  assert.deepEqual(templateNames(), Object.keys(TEMPLATES).sort());
  const cfg = loadConfig({ TELVO_ALLOWED_ORIGINS: 'http://portal.test' });
  for (const name of templateNames()) {
    const p = previewMail(name, cfg);
    assert.ok(p.subject.length > 5 && p.subject.length < 120, name); assert.ok(p.text.length > 40, name);
    assert.doesNotMatch(p.text + p.subject, /undefined|\[object|NaN|\{\{(?!LINK)/, name);
    assert.doesNotMatch(p.subject, /[\r\n]/, name); assert.match(p.html, /^<!doctype html>/); assert.match(p.html, /<html lang="de">/);
    assert.doesNotMatch(p.text, /passwort:|kennwort:|iban|\bcvv\b|sk_live|api[-_ ]?key/i, `keine sensiblen Angaben in ${name}`);
  }
  // Links in Mails zeigen nur auf die (Beispiel-)Portal-Basis
  for (const name of templateNames()) for (const u of previewMail(name, cfg).text.match(/https?:\/\/[^\s]+/g) || []) assert.ok(u.startsWith('https://portal.example.invalid/'), `${name}: ${u}`);
  // Onboarding-Zustände sind unterscheidbar, Zahlung/Kündigung/Löschung nennen keine Beträge oder Rufnummern
  assert.match(previewMail('onboarding_blocked', cfg).text, /Voraussetzung/); assert.match(previewMail('onboarding_failed', cfg, { message: 'x' }).subject, /nicht abgeschlossen/);
  for (const n of ['payment_problem', 'subscription_canceled', 'deletion_requested', 'deletion_executed']) assert.doesNotMatch(previewMail(n, cfg).text, /€|EUR|\+49\d|\d{6,}/, n);
});

test('Layout: Fußzeile aus Betreiberdaten, ohne Daten nur „Telvo“ (Versand) bzw. sichtbare Platzhalter-Markierung (Vorschau); HTML maskiert und verlinkt nur http(s)', () => {
  const none = loadConfig({ TELVO_ALLOWED_ORIGINS: 'http://portal.test' }), full = loadConfig({ TELVO_ALLOWED_ORIGINS: 'http://portal.test', ...OPERATOR });
  assert.deepEqual(footerLines(none), ['Telvo']); assert.match(footerLines(none, { preview: true }).join(' '), /PLATZHALTER/);
  assert.match(withFooter('Hallo', full), /Test-Betreiber \(Platzhalter\) · Teststr\. 1, 00000 Teststadt\ninfo@telvo\.test$/); assert.doesNotMatch(withFooter('Hallo', none), /PLATZHALTER/);
  const html = toHtml({ subject: '<b>Hi</b>', text: withFooter('Zeile <script>alert(1)</script>\nlink: https://portal.test/#/verify?token=a&x=b javascript:alert(1)', full), config: full });
  assert.doesNotMatch(html, /<script>/); assert.match(html, /&lt;script&gt;/); assert.match(html, /<title>&lt;b&gt;Hi&lt;\/b&gt;<\/title>/); assert.match(html, /href="https:\/\/portal\.test\/#\/verify\?token=a&amp;x=b"/); assert.doesNotMatch(html, /href="javascript/);
  assert.match(html, /Test-Betreiber/);
  // Marketing-Text mit eigener Fußzeile: die Betreiberzeile ist die letzte
  const m = toHtml({ subject: 's', text: withFooter('Info\n\n—\nSie erhalten diese Nachricht, weil …', full), config: full }); assert.ok(m.lastIndexOf('Sie erhalten') < m.lastIndexOf('Test-Betreiber'));
});

test('Versandfenster: berlinHour berücksichtigt Sommer-/Winterzeit', () => {
  assert.equal(berlinHour(Date.parse('2026-06-15T08:00:00Z')), 10); assert.equal(berlinHour(Date.parse('2026-01-15T08:00:00Z')), 9); assert.equal(berlinHour(Date.parse('2026-06-15T22:30:00Z')), 0);
  assert.throws(() => loadConfig({ TELVO_ALLOWED_ORIGINS: 'http://portal.test', TELVO_MAIL_MARKETING_WINDOW: '25-3' }), /MARKETING_WINDOW/);
  assert.throws(() => loadConfig({ TELVO_ALLOWED_ORIGINS: 'http://portal.test', TELVO_MAIL_WEBHOOK_SECRET: 'kurz' }), /WEBHOOK_SECRET/);
});

test('Links nur über die Portal-Basis-URL: fremde Adressen werden beim Einreihen abgelehnt', async () => {
  const notify = createNotify({ db: { system: async () => { throw new Error('nicht erreichbar'); } }, config: { portalBase: 'http://portal.test/portal', mailDriver: 'outbox', dataKey: Buffer.alloc(32), dataKeys: [Buffer.alloc(32)], hashSecret: 'x'.repeat(32) }, logger: silent });
  await assert.rejects(notify.send({ template: 'verify_email', to: 'a@b.test', data: { link: 'https://evil.example/#/verify?token=1' } }), /Portal-Basis/);
  await assert.rejects(notify.send({ template: 'team_role_changed', to: 'a@b.test', data: { tenant: 'x', role: 'y', portal: 'https://evil.example/' } }), /Portal-Basis/);
  await assert.rejects(notify.send({ template: 'verify_email', to: 'a@b.test', data: { link: 'http://portal.test/portal-evil/x' } }), /Portal-Basis/, 'Präfix-Trick');
  assert.equal(notify.links.portal('einrichtung'), 'http://portal.test/portal/#/einrichtung');
});

// ───────────────────────── Versand gegen Fake-SMTP ─────────────────────────
test('Versand: multipart (Klartext + HTML), Fußzeile aus Betreiberdaten, Link eingesetzt und danach nicht mehr gespeichert; Platzhalter-Modus ist gekennzeichnet', { skip }, async () => {
  const smtp = await fakeSmtp();
  try {
    const acc = createAccounts({ config: loadConfig(env(smtp.port, OPERATOR)), db: T.db4, logger: silent }); const to = addr('lay');
    assert.equal(acc.mailer.mode().mode, 'smtp'); assert.equal(acc.mailer.mode().live, true);
    await acc.notify.send({ template: 'verify_email', to, data: { name: 'Erika', link: acc.notify.links.verify('tok-1234567890-abcdefghijklmnopqrstuvwxyz-0123456789') } }); assert.ok((await acc.mailer.dispatch()).sent >= 1);
    const m = smtp.got.find((g) => g.to.includes(to)); const d = decode(m.raw);
    assert.deepEqual(d.types, ['text/plain', 'text/html']); assert.match(d.head, /Content-Type: multipart\/alternative/); assert.match(d.text, /#\/verify\?token=tok-/); assert.match(d.html, /<a href="http[^"]+#\/verify\?token=tok-/);
    assert.match(d.text, /—\nTelvo\nTest-Betreiber \(Platzhalter\) · Teststr\. 1/); assert.match(d.html, /Test-Betreiber/); assert.match(d.head, /Message-ID: <[0-9a-f-]{36}@telvo\.test>/);
    const row = (await acc.notify.outbox({ to }))[0]; assert.equal(row.status, 'sent'); assert.equal(row.has_secret, false); assert.doesNotMatch(row.body_text, /token=/); assert.match((await owner('SELECT message_id FROM email_outbox WHERE id = $1', [row.id])).rows[0].message_id, /^[0-9a-f-]{36}@telvo\.test$/);
    // ohne Betreiberdaten: Versand ja (Konto-/Sicherheitsmails), Fußzeile nur „Telvo“, nichts erfunden
    const acc2 = createAccounts({ config: loadConfig(env(smtp.port)), db: T.db4, logger: silent }); const to2 = addr('lay');
    await acc2.notify.send({ template: 'test_mail', to: to2 }); await acc2.mailer.dispatch(); const d2 = decode(smtp.got.find((g) => g.to.includes(to2)).raw); assert.match(d2.text, /—\nTelvo$/); assert.doesNotMatch(d2.text + d2.html, /PLATZHALTER|Teststr/);
    // Platzhalter-Modus (kein SMTP): im Betreiberstatus und in /system/status eindeutig als nicht versendend gekennzeichnet
    const off = createAccounts({ config: loadConfig({ TELVO_ALLOWED_ORIGINS: 'http://portal.test' }), db: T.db4, logger: silent }); const md = off.mailer.mode();
    assert.equal(md.mode, 'outbox'); assert.equal(md.live, false); assert.match(md.note, /PLATZHALTER.*NICHT versendet/);
  } finally { smtp.server.close(); }
});

test('Idempotenz: dieselbe Ursache erzeugt höchstens eine Nachricht', { skip }, async () => {
  const acc = createAccounts({ config: loadConfig({ TELVO_ALLOWED_ORIGINS: 'http://portal.test' }), db: T.db4, logger: silent }); const to = addr('idem');
  const a = await acc.notify.send({ template: 'test_mail', to, idempotencyKey: `t:${to}` }), b = await acc.notify.send({ template: 'test_mail', to, idempotencyKey: `t:${to}` }), c = await acc.notify.send({ template: 'test_mail', to, idempotencyKey: `t2:${to}` });
  assert.equal(a, b); assert.notEqual(a, c); assert.equal((await acc.notify.outbox({ to })).length, 2); await acc.notify.send({ template: 'test_mail', to }); await acc.notify.send({ template: 'test_mail', to }); assert.equal((await acc.notify.outbox({ to })).length, 4, 'ohne Schlüssel keine Zusammenfassung');
});

test('Unterdrückungsliste und Rate-Limit je Empfänger: unterdrückte Adressen erhalten nichts; Überschreitung wird zurückgestellt (kein Versuchsverbrauch) und später zugestellt', { skip }, async () => {
  const smtp = await fakeSmtp();
  try {
    const acc = createAccounts({ config: loadConfig(env(smtp.port, { TELVO_MAIL_RATE_PER_RECIPIENT_HOUR: '2' })), db: T.db4, logger: silent }); const op = createOperator({ db: T.dbOp });
    const sup = addr('sup'); await acc.notify.send({ template: 'password_reset', to: sup, data: { link: acc.notify.links.reset('t'.repeat(40)) } }); await acc.notify.send({ template: 'test_mail', to: sup });
    await op.mailSuppress(sup.toUpperCase(), 'Testfall', 't'); assert.equal((await acc.notify.outbox({ to: sup })).filter((m) => m.status === 'suppressed').length, 2, 'wartende Mails sofort gestoppt');
    await acc.notify.send({ template: 'test_mail', to: sup }); const r = await acc.mailer.dispatch(); assert.ok(r.suppressed >= 1); assert.equal(smtp.got.filter((g) => g.to.includes(sup)).length, 0);
    assert.ok((await op.mailSuppressions()).some((x) => x.email === sup && x.reason === 'manual')); assert.deepEqual(JSON.stringify(await op.mailSuppressions()).includes('"Testfall"'), true);
    assert.equal((await op.mailUnsuppress(sup, 't')).removed, true); assert.equal((await op.mailUnsuppress(sup, 't')).removed, false);
    await acc.notify.send({ template: 'test_mail', to: sup }); await acc.mailer.dispatch(); assert.equal(smtp.got.filter((g) => g.to.includes(sup)).length, 1, 'nach Aufhebung wieder zustellbar');
    // Rate-Limit: 2 je Stunde
    const rl = addr('rl'); for (let i = 0; i < 4; i++) await acc.notify.send({ template: 'test_mail', to: rl });
    const out = await acc.mailer.dispatch(); assert.equal(smtp.got.filter((g) => g.to.includes(rl)).length, 2); assert.ok(out.deferred >= 2);
    const rows = (await owner("SELECT status, attempts, next_attempt_at FROM email_outbox WHERE to_email = $1 ORDER BY id", [rl])).rows; assert.deepEqual(rows.map((x) => x.status), ['sent', 'sent', 'queued', 'queued']); assert.deepEqual(rows.slice(2).map((x) => x.attempts), [0, 0]); assert.ok(new Date(rows[2].next_attempt_at) > new Date());
    await owner("UPDATE email_outbox SET sent_at = now() - interval '2 hours' WHERE to_email = $1 AND status = 'sent'", [rl]); await owner("UPDATE email_outbox SET next_attempt_at = now() WHERE to_email = $1 AND status = 'queued'", [rl]);
    await acc.mailer.dispatch(); assert.equal(smtp.got.filter((g) => g.to.includes(rl)).length, 4, 'nach Ablauf der Stunde zugestellt');
  } finally { smtp.server.close(); }
});

test('Werbe-Versandfenster: außerhalb zurückgestellt (nachts), innerhalb zugestellt; Transaktionsmails sind nie an das Fenster gebunden', { skip }, async () => {
  const smtp = await fakeSmtp();
  try {
    const cfg = loadConfig(env(smtp.port, { ...OPERATOR, TELVO_MAIL_MARKETING_WINDOW: '8-20' })); let now = Date.parse('2026-06-15T01:00:00Z');   // 03:00 Berlin
    const acc = createAccounts({ config: cfg, db: T.db4, logger: silent }); const mailer = createMailer({ db: T.db4, config: cfg, logger: silent, now: () => now }); const to = addr('win');
    await acc.notify.requestMarketingConsent(to, { source: 'newsletter', textVersion: 'x' }); await acc.notify.confirmMarketing(/token=([^\s&]+)/.exec((await acc.notify.outbox({ to, reveal: true }))[0].body_text)[1]);
    await acc.notify.sendMarketing({ to, subject: 'Neuigkeiten', text: 'Hallo' }); await acc.notify.send({ template: 'test_mail', to });
    let r = await mailer.dispatch(); assert.ok(r.deferred >= 1); const sent = () => smtp.got.filter((g) => g.to.includes(to)).map((g) => decode(g.raw).text);
    assert.equal(sent().length, 2, 'Bestätigungsmail (Transaktion) und Testmail nachts zugestellt'); assert.ok(!sent().some((t) => /Neuigkeiten|Hallo/.test(t) && /Abmelden/.test(t)), 'Werbung wartet');
    await owner("UPDATE email_outbox SET next_attempt_at = now() WHERE to_email = $1 AND status = 'queued'", [to]); now = Date.parse('2026-06-15T08:00:00Z');   // 10:00 Berlin
    r = await mailer.dispatch(); assert.equal(sent().length, 3); assert.ok(sent().some((t) => /Abmelden/.test(t)));
  } finally { smtp.server.close(); }
});

test('Dead-Letter: nach 5 Versuchen failed, Betreibersicht ohne Inhalt/Adresse, Wiederholung nach Behebung; abgelaufene Links lassen sich nicht wiederbeleben', { skip }, async () => {
  const smtp = await fakeSmtp({ reject: true });
  try {
    const acc = createAccounts({ config: loadConfig(env(smtp.port)), db: T.db4, logger: silent }); const op = createOperator({ db: T.dbOp }); const to = addr('dead'), to2 = addr('dead');
    const id1 = await acc.notify.send({ template: 'test_mail', to }); const id2 = await acc.notify.send({ template: 'password_reset', to: to2, data: { link: acc.notify.links.reset('r'.repeat(40)) } });
    for (let i = 0; i < 5; i++) { await owner("UPDATE email_outbox SET next_attempt_at = now() WHERE id = ANY($1)", [[id1, id2]]); await acc.mailer.dispatch(); }
    const s = (await owner('SELECT status, attempts, secret_enc FROM email_outbox WHERE id = ANY($1) ORDER BY id', [[id1, id2]])).rows; assert.deepEqual(s.map((x) => x.status), ['failed', 'failed']); assert.deepEqual(s.map((x) => x.attempts), [5, 5]); assert.equal(s[1].secret_enc, null);
    const dead = await op.mailDead(); const d1 = dead.find((x) => String(x.id) === String(id1)); assert.equal(d1.template, 'test_mail'); assert.equal(d1.status, 'failed'); assert.match(d1.error, /SMTP 550/); assert.doesNotMatch(JSON.stringify(dead), /example\.test|token/);
    assert.ok((await op.mailStats()).failed >= 2);
    await assert.rejects(op.mailRequeue(id2, 't'), (e) => e.status === 409 && /Link/.test(e.message)); await assert.rejects(op.mailRequeue('abc', 't'), (e) => e.status === 422);
    smtp.state.reject = false; assert.equal((await op.mailRequeue(id1, 't')).status, 'queued'); await assert.rejects(op.mailRequeue(id1, 't'), (e) => e.status === 409, 'nur failed ist wiederholbar');
    await acc.mailer.dispatch(); assert.equal((await owner('SELECT status FROM email_outbox WHERE id = $1', [id1])).rows[0].status, 'sent'); assert.equal(smtp.got.filter((g) => g.to.includes(to)).length, 1);
    // Betreiberrolle: Anwendungsrolle kommt nicht an die Betreiberfunktionen
    await assert.rejects(T.db4.system((c) => c.query('SELECT * FROM operator_mail_dead(5)')), /permission denied/);
  } finally { smtp.server.close(); }
});

test('Bounce-/Beschwerde-Webhook: Signatur und Zeitfenster, Replay, harter Bounce → bounced + Unterdrückung, weicher Bounce nur vermerkt, Beschwerde widerruft Werbeeinwilligung', { skip }, async () => {
  const smtp = await fakeSmtp();
  try {
    const cfg = loadConfig(env(smtp.port, OPERATOR)); const acc = createAccounts({ config: cfg, db: T.db4, logger: silent }); const M = acc.mailer; const to = addr('bnc'), soft = addr('soft'), cmp = addr('cmp');
    const idHard = await acc.notify.send({ template: 'test_mail', to }), idSoft = await acc.notify.send({ template: 'test_mail', to: soft }); await M.dispatch();
    const mid = async (id) => (await owner('SELECT message_id FROM email_outbox WHERE id = $1', [id])).rows[0].message_id;
    // Ablehnungen
    const hard = { id: 'ev-' + k, type: 'bounce', email: to, messageId: await mid(idHard), permanent: true, reason: 'Postfach existiert nicht\r\nBcc: x' };
    assert.equal((await hook(M, hard, { sig: null })).status, 400); assert.equal((await hook(M, hard, { secret: 'falsch-falsch-falsch-falsch-falsch-1234' })).status, 400);
    assert.equal((await hook(M, hard, { ts: Math.floor(Date.now() / 1000) - 900 })).status, 400, 'Zeitfenster'); assert.equal((await hook(M, 'kein json')).status, 400);
    assert.equal((await hook(M, { id: 'x', type: 'bounce', email: 'kaputt' })).status, 422); assert.equal((await hook(M, { type: 'bounce', email: to })).status, 422); assert.equal((await hook(M, { id: 'y', type: 'andere', email: to })).status, 422);
    assert.equal((await M.handleWebhook({ rawBody: 'x'.repeat(9000), headers: {} })).status, 413);
    assert.equal((await owner('SELECT count(*)::int AS n FROM email_suppressions WHERE email = $1', [to])).rows[0].n, 0, 'abgelehnte Ereignisse haben keine Wirkung');
    // harter Bounce
    let r = await hook(M, hard); assert.equal(r.status, 200); assert.equal(r.body.suppressed, true);
    const row = (await owner('SELECT status, bounce_reason, bounced_at FROM email_outbox WHERE id = $1', [idHard])).rows[0]; assert.equal(row.status, 'bounced'); assert.equal(row.bounce_reason, 'Postfach existiert nicht Bcc: x', 'Steuerzeichen entfernt'); assert.ok(row.bounced_at);
    assert.deepEqual((await hook(M, hard)).body, { ok: true, duplicate: true });
    const sup = (await owner('SELECT reason, source FROM email_suppressions WHERE email = $1', [to])).rows[0]; assert.deepEqual({ ...sup }, { reason: 'bounce', source: 'webhook' });
    const before = smtp.got.length; await acc.notify.send({ template: 'test_mail', to }); await M.dispatch(); assert.equal(smtp.got.length, before, 'danach kein Versand an die Adresse'); assert.equal((await acc.notify.outbox({ to }))[0].status, 'suppressed');
    assert.ok((await createOperator({ db: T.dbOp }).mailDead()).some((x) => String(x.id) === String(idHard) && x.status === 'bounced'), 'Betreibersicht zeigt bounced');
    // weicher Bounce: nur vermerkt
    r = await hook(M, { id: 'soft-' + k, type: 'bounce', email: soft, messageId: await mid(idSoft), permanent: false, reason: 'Postfach voll' }); assert.equal(r.body.suppressed, false);
    assert.deepEqual({ ...(await owner('SELECT status, bounce_reason FROM email_outbox WHERE id = $1', [idSoft])).rows[0] }, { status: 'sent', bounce_reason: 'Postfach voll' }); assert.equal((await owner('SELECT count(*)::int AS n FROM email_suppressions WHERE email = $1', [soft])).rows[0].n, 0);
    // Beschwerde: Werbung widerrufen, Adresse unterdrückt
    await acc.notify.requestMarketingConsent(cmp, { source: 'newsletter', textVersion: 'x' }); await acc.notify.confirmMarketing(/token=([^\s&]+)/.exec((await acc.notify.outbox({ to: cmp, reveal: true }))[0].body_text)[1]); assert.equal(await acc.notify.canSendMarketing(cmp), true);
    r = await hook(M, { id: 'cmp-' + k, type: 'complaint', email: cmp.toUpperCase() }); assert.equal(r.body.suppressed, true); assert.equal(await acc.notify.canSendMarketing(cmp), false);
    assert.equal((await owner('SELECT reason FROM email_suppressions WHERE email = $1', [cmp])).rows[0].reason, 'complaint');
    assert.equal((await hook(M, { id: 'dl-' + k, type: 'delivered', email: cmp })).status, 200);
    // Betreiber kann aufheben; gleiche Ereignis-ID bleibt als Duplikat erkannt (Replay-Schutz überdauert)
    assert.equal((await createOperator({ db: T.dbOp }).mailUnsuppress(to, 't')).removed, true); assert.equal((await hook(M, hard)).body.duplicate, true);
    assert.equal((await acc.notify.purgeOutbox()).deleted >= 0, true);
  } finally { smtp.server.close(); }
});

test('Webhook-Route: ohne Geheimnis 404, mit Geheimnis signiert 200; Betreiber-Integrationsübersicht nennt den Zustand', { skip }, async () => {
  for (const [secret, expect] of [[WH, 200], ['', 404]]) {
    const cfg = loadConfig({ TELVO_ALLOWED_ORIGINS: 'http://portal.test', TELVO_ACCOUNT_LIMIT_SCALE: '100', ...(secret ? { TELVO_MAIL_WEBHOOK_SECRET: secret } : {}) });
    const acc = createAccounts({ config: cfg, db: T.db4, logger: silent }); const app = createApp({ config: cfg, provider: createMockProvider(), logger: silent, api: acc.handle });
    await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
    try {
      const raw = JSON.stringify({ id: 'route-' + ++k, type: 'delivered', email: 'a@example.test' });
      const res = await fetch(`http://127.0.0.1:${app.server.address().port}/api/v1/webhooks/mail`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-telvo-signature': hdr(raw) }, body: raw }); assert.equal(res.status, expect);
    } finally { app.close(); }
  }
  const { integrationReport } = await import('../integrations.mjs'); const rep = integrationReport(loadConfig({ TELVO_ALLOWED_ORIGINS: 'http://portal.test', TELVO_MAIL_WEBHOOK_SECRET: WH }));
  assert.equal(rep.find((i) => i.id === 'email').level, 'vorbereitet'); assert.equal(rep.find((i) => i.id === 'mail_rueckblaeufer').level, 'vorbereitet'); assert.match(rep.find((i) => i.id === 'mail_rueckblaeufer').detail, /Fake/);
});

test('Team-Mails: Rollenänderung, Entfernung und Löschantrag erzeugen Benachrichtigungen; Mailfehler blockieren die Änderung nicht', { skip }, async () => {
  const acc = createAccounts({ config: loadConfig({ TELVO_ALLOWED_ORIGINS: 'http://portal.test', TELVO_ACCOUNT_LIMIT_SCALE: '100', TELVO_ACCOUNT_MIN_MS: '0' }), db: T.db4, logger: silent });
  const reg = async (email) => { await acc.identity.register({ email, password: 'Sehr-geheim-2026!', name: 'T', company: 'Team GmbH ' + email, acceptTerms: true }); return (await owner('SELECT u.id, m.tenant_id FROM users u JOIN memberships m ON m.user_id = u.id WHERE u.email = $1', [email])).rows[0]; };
  const o = await reg(addr('own')), member = await reg(addr('mem'));
  await owner("INSERT INTO memberships (tenant_id, user_id, role) VALUES ($1, $2, 'editor')", [o.tenant_id, member.id]);
  const to = (await owner('SELECT email FROM users WHERE id = $1', [member.id])).rows[0].email, ownerMail = (await owner('SELECT email FROM users WHERE id = $1', [o.id])).rows[0].email;
  await acc.team.setRole(o.tenant_id, { userId: o.id, role: 'owner' }, member.id, 'viewer'); await acc.team.remove(o.tenant_id, { userId: o.id, role: 'owner' }, member.id);
  const mails = (await acc.notify.outbox({ to })).map((m) => m.template); assert.ok(mails.includes('team_role_changed') && mails.includes('team_member_removed'), mails.join());
  const role = (await acc.notify.outbox({ to })).find((m) => m.template === 'team_role_changed'); assert.match(role.body_text, /Leser/); assert.doesNotMatch(role.body_text, /\+49|token=/);
  await acc.team.requestDeletion(o.tenant_id, { userId: o.id, role: 'owner' }); await acc.team.requestDeletion(o.tenant_id, { userId: o.id, role: 'owner' });
  assert.equal((await acc.notify.outbox({ to: ownerMail })).filter((m) => m.template === 'deletion_requested').length, 1, 'nur beim ersten Antrag');
});

// ───────────────────────── Vorschau-CLI ─────────────────────────
test('CLI mail-preview: Vorlagenliste, Text- und HTML-Vorschau ohne Datenbank; unbekannte Vorlage → Fehlercode', () => {
  const run = (...a) => spawnSync(process.execPath, ['scripts/operator.mjs', 'mail-preview', ...a], { cwd: new URL('../..', import.meta.url), encoding: 'utf8', env: { PATH: process.env.PATH } });
  const list = run('--list'); assert.equal(list.status, 0); assert.ok(list.stdout.split('\n').includes('onboarding_blocked'));
  const t = run('payment_problem'); assert.equal(t.status, 0); assert.match(t.stdout, /^Betreff: Telvo: Problem bei der Zahlung/); assert.match(t.stdout, /PLATZHALTER: Betreiberangaben/);
  const h = run('invitation', '--html'); assert.equal(h.status, 0); assert.match(h.stdout, /^<!doctype html>/); assert.match(h.stdout, /Einladung/);
  const bad = run('gibt-es-nicht'); assert.equal(bad.status, 2); assert.match(bad.stderr, /Unbekannte Vorlage/);
  assert.equal(SAMPLE_DATA.link.startsWith('https://portal.example.invalid/'), true);
});
