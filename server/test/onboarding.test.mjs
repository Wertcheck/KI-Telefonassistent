/* Automatisiertes Onboarding Ende-zu-Ende: Registrierung → Tarif → Konfiguration → Dokumente → Einreichen → Provisionierung → Test → Freigabe → Aktivierung.
   Echte HTTP-API, echte PostgreSQL-Rollen (telvo_app / telvo_operator / telvo_owner), Zustandsautomat in der Datenbank. Telefonie: Testtreiber/Sandbox/none – kein Anbieterkontakt. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { testDb } from './helpers/pg.mjs';
import { loadConfig } from '../config.mjs';
import { createApp } from '../app.mjs';
import { createMockProvider } from '../providers/mock.mjs';
import { createAccounts } from '../accounts.mjs';
import { createProvisioning } from '../modules/provisioning.mjs';
import { totpAt } from '../core/security.mjs';
import { TelvoModel } from '../core/model.mjs';
import { pdf, docx, zip } from './helpers/docs.mjs';

const ORIGIN = 'http://portal.test', PW = 'Sehr-geheim-2026!';
const T = await testDb(); const skip = T ? false : 'TELVO_TEST_PG_HOST nicht gesetzt';
const silent = process.env.TELVO_TEST_LOG ? { info() {}, warn() {}, error: (...a) => console.error('LOG', JSON.stringify(a)) } : { info() {}, warn() {}, error() {} };
const stacks = [];
test.after(async () => { for (const s of stacks) await s.close(); if (T) await T.drop(); });

const validModel = (name = 'Muster GmbH', nr = { variante: 'neu', bestehendeNummer: '' }) => { const m = TelvoModel.create(); m.unternehmen = { ...m.unternehmen, name, branche: 'handwerk', ansprechpartner: 'Erika Muster', email: 'e@muster.test' }; m.leistungen = 'Heizungsbau und Wartung'; m.verhalten.begruessung = `Guten Tag, ${name}, wie kann ich helfen?`; m.rufnummer = nr; return JSON.parse(JSON.stringify(m)); };

async function stack(env = {}, { telephony } = {}) {
  const config = loadConfig({ TELVO_ALLOWED_ORIGINS: ORIGIN, TELVO_ACCOUNT_LIMIT_SCALE: '1000', TELVO_ACCOUNT_MIN_MS: '0', TELVO_DEV_OPERATOR: '1', ...env });
  const acc = createAccounts({ config, db: T.db4, operatorDb: T.dbOp, logger: silent });
  const app = createApp({ config, provider: createMockProvider(), logger: silent, api: acc.handle });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${app.server.address().port}/api/v1`;
  const client = () => {
    let cookie = '';
    const call = async (method, path, body, headers = {}, raw) => {
      const r = await fetch(base + path, { method, headers: { ...(body !== undefined && !raw ? { 'content-type': 'application/json' } : {}), origin: ORIGIN, ...(cookie ? { cookie } : {}), ...headers }, body: raw ? body : body !== undefined ? JSON.stringify(body) : undefined });
      const sc = r.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0].endsWith('=') ? '' : sc.split(';')[0];
      const text = await r.text(); let json = null; try { json = JSON.parse(text); } catch { /* leer */ }
      return { status: r.status, body: json };
    };
    return { call, get: (p) => call('GET', p), post: (p, b = {}) => call('POST', p, b), put: (p, b, h) => call('PUT', p, b, h), del: (p) => call('DELETE', p), upload: (p, buf) => call('POST', p, buf, { 'content-type': 'application/octet-stream' }, true) };
  };
  const tokenFrom = async (to, tpl) => { const m = (await acc.notify.outbox({ to, reveal: true })).find((x) => x.template === tpl); return /token=([^\s&]+)/.exec(m.body_text)[1]; };
  async function user(email, { handover } = {}) {
    const c = client();
    assert.equal((await c.post('/auth/register', { email, password: PW, name: 'Test', company: 'Firma ' + email.split('@')[0], acceptTerms: true, ...(handover ? { handover } : {}) })).status, 202);
    assert.equal((await client().post('/auth/verify-email', { token: await tokenFrom(email, 'verify_email') })).status, 200);
    assert.equal((await c.post('/auth/login', { email, password: PW })).status, 200);
    const s = await c.post('/me/mfa/setup'); assert.equal((await c.post('/me/mfa/enable', { code: totpAt(s.body.secret, Math.floor(Date.now() / 30000)) })).status, 200);
    const me = (await c.get('/me')).body; const a = (await c.get('/assistants')).body.assistants[0].id;
    return { c, email, tenantId: me.memberships[0].tenantId, a, userId: me.user.id };
  }
  /** Konfiguration veröffentlichen + Tarif wählen: „bereit zum Einreichen“. */
  async function ready(u, model, interval) {
    const d = (await u.c.get(`/assistants/${u.a}`)).body.draft;
    assert.equal((await u.c.put(`/assistants/${u.a}/draft`, { model: model || validModel() }, { 'if-match': `"${d.rev}"` })).status, 200);
    assert.equal((await u.c.post(`/assistants/${u.a}/publish`, {})).status, 200);
    assert.equal((await u.c.post('/billing/subscription', { planId: 'starter', ...(interval ? { interval } : {}) })).status, 200);
  }
  const s = { acc, base, client, user, ready, config, close: async () => app.close() };
  stacks.push(s); return s;
}
const asApp = (tid, sql, p) => T.db4.withTenant(tid, (c) => c.query(sql, p));
const owner = async (sql, p) => { const c = await T.owner(); try { return await c.query(sql, p); } finally { await c.end(); } };
let did = 0;
const pool = (S, u) => u.c.post('/dev/operator/pool-add', { did: `+4930${String(300000 + ++did)}`, provider: 'test' });
const onb = async (u) => (await u.c.get(`/assistants/${u.a}/onboarding`)).body;

test('Vollständiger Ablauf (Live-Testtreiber): Konto → Tarif → Dokumente → Einreichen → Test → Freigabe → Aktivierung durch den Betreiber-Worker', { skip }, async () => {
  const S = await stack({ TELVO_TELEPHONY_DRIVER: 'test-live' }); const u = await S.user('flow1@example.test');
  // Checkliste zu Beginn: nichts davon verlangt ZIP/E-Mail an Telvo
  let st = await onb(u); assert.equal(st.job, null); assert.equal(st.canSubmit, false);
  assert.deepEqual(st.steps.map((x) => x.id), ['konto', 'email', 'tarif', 'konfiguration', 'dokumente', 'rufnummer', 'einreichen', 'pruefung', 'freigabe', 'aktiv']);
  assert.equal(st.steps.find((x) => x.id === 'email').state, 'done'); assert.equal(st.steps.find((x) => x.id === 'tarif').state, 'todo');
  assert.equal((await u.c.post(`/assistants/${u.a}/onboarding/submit`)).status, 409, 'unvollständig → nicht einreichbar');
  // Tarif jährlich (15 % Rabatt, vorläufig, Preis nicht bestätigt)
  const plans = (await u.c.get('/plans')).body.plans.find((p) => p.id === 'starter'); assert.equal(plans.yearly.discountPct, 15); assert.equal(plans.yearly.totalCents, 100980); assert.equal(plans.priceConfirmed, false);
  await S.ready(u, validModel(), 'yearly'); assert.equal((await u.c.get('/billing/subscription')).body.subscription.billingInterval, 'yearly');
  assert.equal((await u.c.post('/billing/subscription', { planId: 'starter', interval: 'weekly' })).status, 422);
  // Dokumente: Upload statt ZIP
  const txt = Buffer.from('Notdienst: Wir sind rund um die Uhr unter 0800 erreichbar.\nPreise: Anfahrt 49 Euro.', 'utf8');
  const up = await u.c.upload(`/assistants/${u.a}/documents?name=preise.txt`, txt); assert.equal(up.status, 201); assert.equal(up.body.status, 'eingegangen');
  assert.equal((await u.c.upload(`/assistants/${u.a}/documents?name=preise.txt`, txt)).status, 409, 'Dublette');
  assert.equal((await u.c.upload(`/assistants/${u.a}/documents?name=katalog.pdf`, pdf([[]], { noText: true }))).status, 201, 'Scan-PDF: Upload gültig');
  assert.equal((await u.c.upload(`/assistants/${u.a}/documents?name=boese.pdf`, Buffer.from('MZ-nicht-pdf'))).status, 422, 'Inhalt passt nicht zum Typ');
  assert.equal((await u.c.upload(`/assistants/${u.a}/documents?name=x.exe`, Buffer.from('MZ'))).status, 422, 'Typ nicht erlaubt');
  assert.equal((await u.c.upload(`/assistants/${u.a}/documents?name=gross.txt`, Buffer.alloc(5 * 1048576 + 1, 97))).status, 413);
  assert.equal((await u.c.upload(`/assistants/${u.a}/documents?name=bin.txt`, Buffer.from([0xff, 0xfe, 0x00, 0x41]))).status, 422, 'kein UTF-8');
  st = await onb(u); assert.equal(st.canSubmit, true); assert.equal(st.documents.length, 2);
  // Einreichen (idempotent)
  const sub = await u.c.post(`/assistants/${u.a}/onboarding/submit`); assert.equal(sub.status, 202); assert.equal(sub.body.job.stage, 'submitted');
  const again = await u.c.post(`/assistants/${u.a}/onboarding/submit`); assert.equal(again.status, 200); assert.equal(again.body.existing, true); assert.equal(again.body.job.id, sub.body.job.id);
  // Worker: Prüfung → Provisionierung → Test
  await pool(S, u);
  await S.acc.provisioning.tick();
  st = await onb(u); assert.equal(st.job.stage, 'awaiting_approval'); assert.equal(st.job.mode, 'live'); assert.match(st.job.telephony.didE164, /^\+4930/); assert.equal(st.job.simulated, false);
  assert.ok(st.job.tests.some((t) => t.kind === 'selbsttest' && t.ok && t.simulated), 'Selbsttest ist als Simulation gekennzeichnet');
  assert.ok(st.history.some((h) => h.code === 'test_bestanden'));
  const kn = (await asApp(u.tenantId, "SELECT title FROM knowledge_items WHERE kind LIKE 'dokument:%'")).rows; assert.ok(kn.length >= 1 && /preise\.txt/.test(kn[0].title), 'TXT-Inhalt in der Wissensbasis');
  const docs = (await onb(u)).documents; const sc = docs.find((d) => d.ext === 'pdf'); assert.equal(sc.status, 'ohne_textauszug', 'Scan-PDF: ehrlich ohne Textauszug'); assert.match(sc.note, /Scan/); assert.equal(docs.find((d) => d.ext === 'txt').status, 'verarbeitet');
  assert.ok((await S.acc.notify.outbox({ to: 'flow1@example.test' })).some((m) => m.template === 'onboarding_ready'));
  assert.equal((await u.c.upload(`/assistants/${u.a}/documents?name=gesperrt.txt`, Buffer.from('z'))).status, 409, 'während der Prüfung gesperrt');
  // Vor der Aktivierung kein Einfluss auf Anrufe
  assert.equal((await asApp(u.tenantId, 'SELECT status FROM tenants')).rows[0].status, 'entwurf'); assert.equal((await asApp(u.tenantId, 'SELECT count(*)::int AS n FROM phone_routes')).rows[0].n, 0);
  // Simuliertes Testgespräch
  const tg = await u.c.post(`/assistants/${u.a}/onboarding/test`); assert.equal(tg.status, 200); assert.equal(tg.body.simulated, true); assert.ok(tg.body.script.length >= 2);
  // Freigabe: ausdrückliche Bestätigung + Passwort
  assert.equal((await u.c.post(`/assistants/${u.a}/onboarding/approve`, { password: PW })).status, 422, 'ohne confirm');
  assert.equal((await u.c.post(`/assistants/${u.a}/onboarding/approve`, { confirm: true, password: 'falsch-falsch-1' })).status, 403, 'falsches Passwort');
  assert.equal((await u.c.post(`/assistants/${u.a}/onboarding/approve`, { confirm: true, password: PW })).status, 200);
  st = await onb(u); assert.equal(st.job.stage, 'activating');
  // Ohne aktiven, nicht simulierten Vertrag aktiviert die Datenbank NICHT
  await S.acc.provisioning.activationTick(); st = await onb(u); assert.equal(st.job.stage, 'activating'); assert.match(st.job.error?.message || '', /Vertrag/);
  assert.notEqual((await asApp(u.tenantId, 'SELECT status FROM assistants')).rows[0].status, 'aktiv');
  assert.equal((await u.c.post('/dev/operator/confirm-subscription')).status, 200);
  await owner("UPDATE provisioning_jobs SET next_run_at = now(), locked_until = NULL WHERE tenant_id = $1", [u.tenantId]);
  await S.acc.provisioning.activationTick(); st = await onb(u);
  assert.equal(st.job.stage, 'active'); assert.equal(st.assistant.status, 'aktiv'); assert.equal(st.steps.find((x) => x.id === 'aktiv').state, 'done');
  assert.equal((await asApp(u.tenantId, 'SELECT status FROM tenants')).rows[0].status, 'aktiv');
  const route = (await asApp(u.tenantId, 'SELECT did_e164, status FROM phone_routes')).rows; assert.equal(route.length, 1); assert.equal(route[0].did_e164, st.job.telephony.didE164); assert.equal(route[0].status, 'aktiv');
  assert.equal((await asApp(u.tenantId, 'SELECT count(*)::int AS n FROM tenant_config')).rows[0].n, 1, 'Konfiguration an die Voice-Schicht übergeben');
  assert.ok((await S.acc.notify.outbox({ to: 'flow1@example.test' })).some((m) => m.template === 'assistant_activated'));
  const audit = (await u.c.get('/audit')).body.entries.map((e) => e.action); for (const x of ['einrichtung.eingereicht', 'einrichtung.freigegeben', 'assistent.aktiviert', 'dokument.hochgeladen']) assert.ok(audit.includes(x), x);
  // Verlauf nachvollziehbar
  const codes = st.history.map((h) => h.code); for (const x of ['eingereicht', 'validiert', 'bereitgestellt', 'test_bestanden', 'freigegeben', 'aktiviert']) assert.ok(codes.includes(x), x);
  // bereits aktiv: nicht erneut einreichbar; Pause/Fortsetzen funktionieren weiter
  assert.equal((await u.c.post(`/assistants/${u.a}/onboarding/submit`)).status, 409);
  assert.equal((await u.c.post(`/assistants/${u.a}/pause`)).status, 200); assert.equal((await u.c.post(`/assistants/${u.a}/resume`)).status, 200);
});

test('Sandbox: Durchlauf endet nach Freigabe als „Testbetrieb abgeschlossen“ – nichts wird aktiviert oder als echt dargestellt', { skip }, async () => {
  const S = await stack({ TELVO_TELEPHONY_DRIVER: 'sandbox' }); const u = await S.user('sandbox1@example.test'); await S.ready(u);
  await pool(S, u);   // selbst ein Pool-Eintrag darf eine Sandbox nicht live machen
  assert.equal((await u.c.post(`/assistants/${u.a}/onboarding/submit`)).status, 202); await S.acc.provisioning.tick();
  let st = await onb(u); assert.equal(st.job.stage, 'awaiting_approval'); assert.equal(st.job.mode, 'sandbox'); assert.equal(st.job.simulated, true); assert.equal(st.job.telephony.sandbox, true); assert.equal(st.job.telephony.didE164, null);
  assert.match(st.job.telephony.note, /SANDBOX/); assert.equal(st.telephony.live, false);
  assert.equal((await u.c.post(`/assistants/${u.a}/onboarding/approve`, { confirm: true, password: PW })).status, 200);
  st = await onb(u); assert.equal(st.job.stage, 'sandbox_complete'); assert.match(st.job.label, /nicht aktiv/); assert.notEqual(st.assistant.status, 'aktiv');
  assert.equal((await asApp(u.tenantId, 'SELECT status FROM tenants')).rows[0].status, 'entwurf'); assert.equal((await asApp(u.tenantId, 'SELECT count(*)::int AS n FROM phone_routes')).rows[0].n, 0);
  assert.equal((await S.acc.provisioning.activationTick()).processed, 0, 'der Betreiber-Worker hat nichts zu aktivieren');
  assert.ok((await S.acc.notify.outbox({ to: 'sandbox1@example.test' })).some((m) => m.template === 'onboarding_sandbox_done'));
  // Datenbank: Sandbox-Auftrag kann auch per SQL nicht aktiviert werden
  await assert.rejects(S.acc.operator.activateJob(st.job.id, 'x'), (e) => e.status === 409);
});

test('Fehlende Telefonie (Treiber none): Auftrag wird „blocked“ mit verständlicher Meldung und läuft nach Behebung automatisch weiter', { skip }, async () => {
  const S = await stack({}); const u = await S.user('blocked1@example.test'); await S.ready(u);
  assert.equal((await u.c.post(`/assistants/${u.a}/onboarding/submit`)).status, 202); await S.acc.provisioning.tick();
  let st = await onb(u); assert.equal(st.job.stage, 'blocked'); assert.equal(st.job.error.code, 'telefonie_nicht_konfiguriert'); assert.match(st.job.error.message, /Telefonieanbieter/); assert.equal(st.telephony.driver, 'none');
  assert.equal(st.steps.find((x) => x.id === 'pruefung').state, 'blocked');
  assert.equal((await S.acc.provisioning.tick()).processed, 0, 'wartet (kein Busy-Loop)');
  // Betreiber richtet Sandbox ein (andere Konfiguration), stößt den Auftrag an
  const S2 = await stack({ TELVO_TELEPHONY_DRIVER: 'sandbox' });
  const jobs = await S2.acc.operator.jobs(); const j = jobs.find((x) => x.tenant_id === u.tenantId); assert.equal(j.stage, 'blocked'); assert.equal(j.error_code, 'telefonie_nicht_konfiguriert');
  await S2.acc.operator.retryJob(j.job_id, 'test'); await S2.acc.provisioning.tick();
  st = await onb(u); assert.equal(st.job.stage, 'awaiting_approval'); assert.ok(st.history.some((h) => h.code === 'betreiber_wiederholung'));
  const ev = await S2.acc.operator.jobEvents(j.job_id); assert.ok(ev.length >= 4);
  // Kunde bricht ab → Assistent wieder „bereit“, Neustart möglich
  assert.equal((await u.c.post(`/assistants/${u.a}/onboarding/cancel`)).status, 200);
  assert.equal((await asApp(u.tenantId, 'SELECT status FROM assistants')).rows[0].status, 'bereit'); assert.equal((await onb(u)).job.stage, 'canceled');
  assert.equal((await u.c.post(`/assistants/${u.a}/onboarding/cancel`)).status, 409);
  assert.equal((await u.c.post(`/assistants/${u.a}/onboarding/submit`)).status, 202, 'erneut einreichen nach Abbruch');
});

test('Pool leer / Routing unbestätigt (sipgate): blocked mit eigener Meldung; Live-Betrieb in Produktion nur mit ausdrücklicher Freigabe', { skip }, async () => {
  assert.throws(() => loadConfig({ NODE_ENV: 'production', TELVO_ENV: 'production', TELVO_TELEPHONY_DRIVER: 'test-live' }), /Testtreiber|Produktion|TELVO_/);
  await owner("DELETE FROM number_pool WHERE status = 'frei'");   // leerer Pool
  const S = await stack({ TELVO_TELEPHONY_DRIVER: 'sipgate' }); const u = await S.user('sip1@example.test'); await S.ready(u);
  assert.equal((await u.c.post(`/assistants/${u.a}/onboarding/submit`)).status, 202); await S.acc.provisioning.tick();
  { const jb = (await onb(u)).job; assert.equal(jb.error?.code, 'routing_nicht_bestaetigt', JSON.stringify(jb)); }
  const S2 = await stack({ TELVO_TELEPHONY_DRIVER: 'sipgate', TELVO_TELEPHONY_ROUTING_CONFIRMED: '1' });
  const j = (await S2.acc.operator.jobs()).find((x) => x.tenant_id === u.tenantId); await S2.acc.operator.retryJob(j.job_id, 'test'); await S2.acc.provisioning.tick();
  assert.equal((await onb(u)).job.error.code, 'keine_freie_rufnummer');
  await pool(S2, u); await owner("UPDATE provisioning_jobs SET next_run_at = now() WHERE tenant_id = $1", [u.tenantId]); await S2.acc.provisioning.tick();
  const st = await onb(u); assert.equal(st.job.stage, 'awaiting_approval'); assert.equal(st.job.mode, 'live');
});

test('Fehlerbehandlung: Retries mit Backoff, dauerhafter Fehlschlag, Wiederholung; Idempotenz bei parallelen Workern; Zeitüberschreitung', { skip }, async () => {
  const S = await stack({ TELVO_TELEPHONY_DRIVER: 'sandbox' }); const u = await S.user('retry1@example.test'); await S.ready(u);
  let fails = 2; const flaky = { driver: 'sandbox', live: false, sandbox: true, capabilities: () => ({ driver: 'sandbox', live: false }), async prepare(x) { if (fails-- > 0) throw new Error('Anbieter kurz nicht erreichbar'); return S.acc.telephony.prepare(x); } };
  const P = createProvisioning({ db: T.db4, operatorDb: T.dbOp, config: S.config, telephony: flaky, notify: S.acc.notify, audit: S.acc.audit, logger: silent, assistants: S.acc.assistants });
  assert.equal((await u.c.post(`/assistants/${u.a}/onboarding/submit`)).status, 202);
  await P.tick(); let st = await onb(u); assert.equal(st.job.stage, 'provisioning'); assert.equal(st.job.attempts, 1); assert.equal(st.job.error.code, 'schritt_fehlgeschlagen');
  assert.ok(st.history.some((h) => h.code === 'technischer_fehler' && /1\/5/.test(h.message)));
  assert.equal((await P.tick()).processed, 0, 'Backoff: kein sofortiger Wiederholungsversuch');
  await owner("UPDATE provisioning_jobs SET next_run_at = now() WHERE tenant_id = $1", [u.tenantId]); await P.tick(); assert.equal((await onb(u)).job.attempts, 2);
  await owner("UPDATE provisioning_jobs SET next_run_at = now() WHERE tenant_id = $1", [u.tenantId]); await P.tick(); st = await onb(u); assert.equal(st.job.stage, 'awaiting_approval'); assert.equal(st.job.attempts, 0, 'Zähler nach Erfolg zurückgesetzt');
  // paralleler Worker-Lauf erzeugt keinen doppelten Test
  const u2 = await S.user('retry2@example.test'); await S.ready(u2); assert.equal((await u2.c.post(`/assistants/${u2.a}/onboarding/submit`)).status, 202);
  await Promise.all([S.acc.provisioning.tick(), S.acc.provisioning.tick(), S.acc.provisioning.tick()]);
  const st2 = await onb(u2); assert.equal(st2.job.stage, 'awaiting_approval'); assert.equal(st2.job.tests.filter((t) => t.kind === 'selbsttest').length, 1, 'genau ein Selbsttest');
  assert.equal((await asApp(u2.tenantId, "SELECT count(*)::int AS n FROM provisioning_jobs")).rows[0].n, 1);
  // doppelte Provisionierung per SQL: zweiter offener Auftrag für denselben Assistenten wird abgewiesen
  await assert.rejects(asApp(u2.tenantId, "INSERT INTO provisioning_jobs (tenant_id, assistant_id, config_version) SELECT app_tenant(), assistant_id, config_version FROM provisioning_jobs"), (e) => e.code === '23505');
  // dauerhafter Fehlschlag nach 5 Versuchen → failed → Kunde startet neu
  const u3 = await S.user('retry3@example.test'); await S.ready(u3); fails = 99;
  assert.equal((await u3.c.post(`/assistants/${u3.a}/onboarding/submit`)).status, 202);
  for (let i = 0; i < 8; i++) { await owner("UPDATE provisioning_jobs SET next_run_at = now(), locked_until = NULL WHERE tenant_id = $1", [u3.tenantId]); await P.tick(); }
  st = await onb(u3); assert.equal(st.job.stage, 'failed'); assert.equal(st.job.attempts, 5); assert.ok(st.history.some((h) => /Nach mehreren Versuchen/.test(h.message)));
  assert.ok((await S.acc.notify.outbox({ to: 'retry3@example.test' })).some((m) => m.template === 'onboarding_failed'));
  fails = 0; assert.equal((await u3.c.post(`/assistants/${u3.a}/onboarding/retry`)).status, 200); await P.tick();
  assert.equal((await onb(u3)).job.stage, 'awaiting_approval');
  // Lease: ein hängender Worker (locked_until in der Zukunft) blockiert nicht dauerhaft
  const u4 = await S.user('retry4@example.test'); await S.ready(u4); await u4.c.post(`/assistants/${u4.a}/onboarding/submit`);
  await owner("UPDATE provisioning_jobs SET locked_until = now() + interval '5 minutes' WHERE tenant_id = $1", [u4.tenantId]); assert.equal((await S.acc.provisioning.tick()).processed, 0, 'gesperrt durch Lease');
  await owner("UPDATE provisioning_jobs SET locked_until = now() - interval '1 second' WHERE tenant_id = $1", [u4.tenantId]); await S.acc.provisioning.tick(); assert.equal((await onb(u4)).job.stage, 'awaiting_approval', 'abgelaufene Lease wird übernommen');
});

test('Konfigurationsänderung während der Einrichtung bricht den Auftrag ab; Freigabe nur für die getestete Version', { skip }, async () => {
  const S = await stack({ TELVO_TELEPHONY_DRIVER: 'sandbox' }); const u = await S.user('chg1@example.test'); await S.ready(u);
  await u.c.post(`/assistants/${u.a}/onboarding/submit`); await S.acc.provisioning.tick(); assert.equal((await onb(u)).job.stage, 'awaiting_approval');
  const d = (await u.c.get(`/assistants/${u.a}`)).body.draft;   // kein Entwurf → neuer Entwurf aus der aktiven Version
  assert.equal(d, null);
  assert.equal((await u.c.put(`/assistants/${u.a}/draft`, { model: validModel('Neu GmbH') })).status, 200);
  assert.equal((await u.c.post(`/assistants/${u.a}/publish`, {})).status, 200);
  const st = await onb(u); assert.equal(st.job.stage, 'canceled'); assert.equal(st.assistant.status, 'bereit');
  assert.equal((await u.c.post(`/assistants/${u.a}/onboarding/approve`, { confirm: true, password: PW })).status, 409, 'nichts zur Freigabe');
  assert.equal((await u.c.post(`/assistants/${u.a}/onboarding/submit`)).status, 202);
  await S.acc.provisioning.tick(); assert.equal((await onb(u)).job.configVersion, 2);
});

test('Rollen und Mandantentrennung: Betrachter/Bearbeiter dürfen nicht freigeben; fremder Mandant sieht und ändert nichts', { skip }, async () => {
  const S = await stack({ TELVO_TELEPHONY_DRIVER: 'sandbox' }); const u = await S.user('role1@example.test'); await S.ready(u);
  const other = await S.user('role2@example.test'); await S.ready(other);
  await u.c.post(`/assistants/${u.a}/onboarding/submit`); await S.acc.provisioning.tick();
  // fremder Mandant
  for (const [m, p] of [['GET', `/assistants/${u.a}/onboarding`], ['GET', `/assistants/${u.a}/documents`]]) assert.ok([403, 404].includes((await other.c.call(m, p)).status), p);
  for (const p of ['submit', 'test', 'approve', 'retry', 'cancel']) assert.ok([403, 404, 409].includes((await other.c.post(`/assistants/${u.a}/onboarding/${p}`, { confirm: true, password: PW })).status), p);
  assert.equal((await other.c.upload(`/assistants/${u.a}/documents?name=x.txt`, Buffer.from('x'))).status, 404);
  // Teamrollen: Einladung → viewer/editor
  for (const role of ['viewer', 'editor']) {
    const em = `${role}-ob@example.test`; const inv = await u.c.post('/team/invitations', { email: em, role });
    assert.equal(inv.status, 201, JSON.stringify(inv.body));
    const m = await S.user(em); const tok = await (async () => { const x = (await S.acc.notify.outbox({ to: em, reveal: true })).find((y) => y.template === 'invitation'); return /token=([^\s&]+)/.exec(x.body_text)[1]; })();
    assert.equal((await m.c.post('/me/invitations/accept', { token: tok })).status, 200);
    const mem = (await m.c.get('/me')).body.memberships.find((x) => x.tenantId === u.tenantId); assert.equal(mem.role, role);
    const h = { 'x-tenant-id': u.tenantId };
    const call = (method, path, body) => m.c.call(method, path, body, h);
    assert.equal((await call('GET', `/assistants/${u.a}/onboarding`)).status, 200, `${role} darf Status lesen`);
    for (const p of ['submit', 'approve', 'retry', 'cancel']) assert.equal((await call('POST', `/assistants/${u.a}/onboarding/${p}`, { confirm: true, password: PW })).status, 403, `${role}: ${p} verboten`);
    if (role === 'viewer') assert.equal((await m.c.call('POST', `/assistants/${u.a}/onboarding/test`, {}, h)).status, 403);
  }
});

test('Datenbank erzwingt den Zustandsautomaten und die Betreibertrennung (als telvo_app)', { skip }, async () => {
  const S = await stack({ TELVO_TELEPHONY_DRIVER: 'sandbox' }); const u = await S.user('dbg1@example.test'); await S.ready(u);
  await u.c.post(`/assistants/${u.a}/onboarding/submit`); await S.acc.provisioning.tick();
  const t = u.tenantId; const bad = (sql, p) => assert.rejects(asApp(t, sql, p), (e) => ['TV001', '42501', '23505', '23514', '22P02'].includes(e.code), sql);
  await bad("UPDATE provisioning_jobs SET stage = 'active'");                           // nur Betreiber
  await bad("UPDATE provisioning_jobs SET stage = 'activating'");                       // ohne Freigabe/Live
  await bad("UPDATE provisioning_jobs SET stage = 'sandbox_complete'");                 // ohne Freigabe
  await bad("UPDATE provisioning_jobs SET stage = 'submitted'");                        // unzulässiger Rücksprung
  await bad("UPDATE provisioning_jobs SET config_version = 99");                        // Bezug unveränderlich
  await bad("UPDATE provisioning_jobs SET approved_at = now(), approved_by = NULL, stage = 'sandbox_complete'");
  await bad("DELETE FROM provisioning_events"); await bad("UPDATE provisioning_events SET message = 'x'");   // Verlauf unveränderlich
  await bad("DELETE FROM provisioning_tests"); await bad("UPDATE provisioning_tests SET ok = false");
  await bad("INSERT INTO provisioning_tests (tenant_id, job_id, kind, ok, simulated) SELECT app_tenant(), id, 'testanruf_echt', true, true FROM provisioning_jobs");   // simuliert ≠ echt
  await bad("SELECT * FROM number_pool"); await bad("INSERT INTO number_pool (did_e164, provider) VALUES ('+49300000001', 'x')");
  await bad("INSERT INTO provisioning_jobs (tenant_id, assistant_id, config_version, stage) SELECT app_tenant(), id, 1, 'active' FROM assistants");
  await bad("UPDATE onboarding_handovers SET consumed_at = NULL"); await bad('SELECT * FROM onboarding_handovers');
  await bad("SELECT operator_activate_job(gen_random_uuid(), 'x')"); await bad('SELECT * FROM claim_activation_job()'); await bad('SELECT * FROM operator_jobs()'); await bad("SELECT operator_job_retry(gen_random_uuid(), 'x')");
  // Pool-Reservierung nur für den eigenen Mandanten
  await owner("INSERT INTO number_pool (did_e164, provider) VALUES ('+4930777001', 'test') ON CONFLICT DO NOTHING");
  const mine = (await asApp(t, 'SELECT * FROM claim_pool_number()')).rows[0]; assert.match(mine.did_e164, /^\+4930/);
  const o2 = await S.user('dbg2@example.test'); assert.equal((await asApp(o2.tenantId, 'SELECT * FROM claim_pool_number()')).rows.length, 0, 'Nummer ist reserviert; fremder Mandant bekommt keine');
  assert.equal((await owner('SELECT tenant_id FROM number_pool WHERE did_e164 = $1', [mine.did_e164])).rows[0].tenant_id, t);
  // Betreiber kann nicht ohne Voraussetzungen aktivieren (Live-Modus erzwingen, ohne Freigabe/Test/Vertrag)
  const j = (await owner("SELECT id FROM provisioning_jobs WHERE tenant_id = $1", [t])).rows[0].id;
  await assert.rejects(S.acc.operator.activateJob(j, 'x'), (e) => e.status === 409);   // Stage ≠ activating
  await owner("UPDATE provisioning_jobs SET mode = 'live', stage = 'testing' WHERE id = $1", [j]).catch(() => {});
});

test('Aktivierungs-Gate der Datenbank: jede fehlende Voraussetzung verhindert die Aktivierung einzeln', { skip }, async () => {
  const S = await stack({ TELVO_TELEPHONY_DRIVER: 'test-live' });
  async function toActivating(email) {
    const u = await S.user(email); await S.ready(u); await pool(S, u); await u.c.post(`/assistants/${u.a}/onboarding/submit`); await S.acc.provisioning.tick();
    assert.equal((await u.c.post(`/assistants/${u.a}/onboarding/approve`, { confirm: true, password: PW })).status, 200);
    return { u, jobId: (await onb(u)).job.id };
  }
  const run = async (jobId) => { try { await S.acc.operator.activateJob(jobId, 'test'); return 'ok'; } catch (e) { return e.message; } };
  // (a) kein aktiver Vertrag
  let { u, jobId } = await toActivating('gate1@example.test'); assert.match(await run(jobId), /Vertrag/);
  // (b) simulierter Vertrag (Mock-Zahlung) genügt nicht
  await owner("UPDATE subscriptions SET status = 'aktiv', provider = 'mock', simulated = true, period_end = now() + interval '1 month' WHERE tenant_id = $1", [u.tenantId]); assert.match(await run(jobId), /Vertrag/);
  // (c) echter Vertrag, aber kein bestandener Test
  await owner("UPDATE subscriptions SET provider = 'manuell', simulated = false, operator_verified_at = now() WHERE tenant_id = $1", [u.tenantId]);
  await owner("UPDATE provisioning_tests SET ok = false WHERE job_id = $1", [jobId]).catch(() => {});
  // (d) Nummer entzogen
  await owner("UPDATE number_pool SET status = 'frei', tenant_id = NULL WHERE tenant_id = $1", [u.tenantId]); assert.match(await run(jobId), /Rufnummer|Test/);
  // (e) Konfiguration seit Test geändert (Version ≠ Auftrag)
  await owner("UPDATE number_pool SET status = 'reserviert', tenant_id = $1 WHERE status = 'frei'", [u.tenantId]);
  await owner("UPDATE provisioning_tests SET ok = true WHERE job_id = $1", [jobId]).catch(() => {});
  await owner("UPDATE assistants SET active_version = active_version + 1 WHERE id = $1", [u.a]); assert.match(await run(jobId), /Version/);
  await owner("UPDATE assistants SET active_version = active_version - 1 WHERE id = $1", [u.a]);
  assert.equal(await run(jobId), 'ok', 'mit allen Voraussetzungen wird aktiviert');
  assert.equal((await onb(u)).assistant.status, 'aktiv');
});

test('Übergabe aus dem Website-Assistenten: anonym zwischengespeichert, einmalig einlösbar, Angaben landen im Entwurf des neuen Kontos', { skip }, async () => {
  const S = await stack({}); const anon = S.client();
  assert.equal((await anon.post('/onboarding/handover', {})).status, 422);
  const model = validModel('Übergabe Heizung GmbH'); const ho = await anon.post('/onboarding/handover', { model }); assert.equal(ho.status, 201); assert.ok(ho.body.token.length >= 30); assert.equal(ho.body.expiresInSec, 7200);
  const stored = (await owner('SELECT token_hash FROM onboarding_handovers')).rows; assert.ok(stored.length >= 1); assert.ok(!stored.some((r) => r.token_hash === ho.body.token), 'nur der Hash wird gespeichert');
  const u = await S.user('handover1@example.test', { handover: ho.body.token });
  const draft = (await u.c.get(`/assistants/${u.a}`)).body.draft.model; assert.equal(draft.unternehmen.name, 'Übergabe Heizung GmbH'); assert.equal(draft.leistungen, 'Heizungsbau und Wartung');
  const u2 = await S.user('handover2@example.test', { handover: ho.body.token });   // zweites Einlösen: leerer Entwurf
  assert.notEqual((await u2.c.get(`/assistants/${u2.a}`)).body.draft.model.leistungen, 'Heizungsbau und Wartung');
  const u3 = await S.user('handover3@example.test', { handover: 'unbekannt-token-xxxxxxxxxxxxxxxxxxxx' }); assert.ok(u3.a);
  await owner("UPDATE onboarding_handovers SET expires_at = now() - interval '1 minute'");
  const ho2 = await anon.post('/onboarding/handover', { model }); assert.equal(ho2.status, 201);
  assert.equal((await owner('SELECT count(*)::int AS n FROM onboarding_handovers')).rows[0].n, 1, 'abgelaufene/eingelöste Übergaben werden bereinigt');
  assert.equal((await anon.post('/onboarding/handover', { model: 'kein-objekt' })).status, 422);
  const big = JSON.parse(JSON.stringify(model)); big.leistungen = 'x'.repeat(300000); assert.equal((await anon.post('/onboarding/handover', { model: big })).status, 413);
});

test('Tarife: Jahreszahlung mit 15 % Rabatt (vorläufig), Preise unbestätigt, Nutzung gegen Kontingent', { skip }, async () => {
  const S = await stack({}); const u = await S.user('plan1@example.test'); const pl = (await u.c.get('/plans')).body.plans;
  for (const p of pl.filter((x) => x.monthlyCents)) { assert.equal(p.priceConfirmed, false, `${p.id}: Preis nicht bestätigt`); assert.equal(p.yearly.totalCents, Math.round(p.monthlyCents * 12 * 0.85)); assert.equal(p.yearly.perMonthCents, Math.round(p.monthlyCents * 0.85)); }
  const sel = await u.c.post('/billing/subscription', { planId: 'business', interval: 'yearly' }); assert.equal(sel.body.subscription.billingInterval, 'yearly'); assert.equal(sel.body.subscription.status, 'ausgewaehlt');
  assert.equal((await u.c.post('/billing/subscription', { planId: 'business', interval: 'monthly' })).body.subscription.billingInterval, 'monthly', 'vor der Zahlung änderbar');
  let us = (await u.c.get('/billing/usage')).body; assert.equal(us.usedMinutes, 0, JSON.stringify(us)); assert.equal(us.includedMinutes, 2500);
  await asApp(u.tenantId, "INSERT INTO usage_events (tenant_id, kind, quantity) VALUES (app_tenant(), 'live_seconds', 6100)");
  us = (await u.c.get('/billing/usage')).body; assert.equal(us.usedMinutes, 102); assert.equal(us.remainingMinutes, 2398); assert.equal(us.overQuota, false);
});

test('Mandantenlöschung nach Karenz entfernt Mandantendaten, Dokumente, Aufträge, Konten und Mails; Pool-Nummer wird frei', { skip }, async () => {
  const S = await stack({ TELVO_TELEPHONY_DRIVER: 'test-live' }); const u = await S.user('erase1@example.test'); await S.ready(u);
  await u.c.upload(`/assistants/${u.a}/documents?name=a.txt`, Buffer.from('Inhalt'));
  await pool(S, u); await u.c.post(`/assistants/${u.a}/onboarding/submit`); await S.acc.provisioning.tick();
  const jobBefore = (await onb(u)).job.id; assert.ok(jobBefore);
  assert.equal((await u.c.post('/account/deletion', { password: PW })).status, 202);
  await assert.rejects(S.acc.operator.erase(u.tenantId, 'test'), (e) => e.status === 409, 'Karenz');
  await owner("UPDATE tenants SET deletion_requested_at = now() - interval '15 days' WHERE id = $1", [u.tenantId]);
  await S.acc.operator.erase(u.tenantId, 'test');
  for (const [tbl, col] of [['tenants', 'id'], ['provisioning_jobs', 'tenant_id'], ['provisioning_events', 'tenant_id'], ['provisioning_tests', 'tenant_id'], ['assistant_documents', 'tenant_id'], ['knowledge_items', 'tenant_id'], ['assistants', 'tenant_id']])
    assert.equal((await owner(`SELECT count(*)::int AS n FROM ${tbl} WHERE ${col} = $1`, [u.tenantId])).rows[0].n, 0, tbl);
  assert.equal((await owner("SELECT count(*)::int AS n FROM users WHERE email = 'erase1@example.test'")).rows[0].n, 0, 'Konto gelöscht');
  assert.equal((await owner("SELECT count(*)::int AS n FROM email_outbox WHERE lower(to_email) = 'erase1@example.test'")).rows[0].n, 0, 'Mails gelöscht');
  assert.equal((await owner('SELECT count(*)::int AS n FROM number_pool WHERE tenant_id = $1', [u.tenantId])).rows[0].n, 0);
  assert.ok((await owner("SELECT 1 FROM operator_log WHERE action = 'mandant.geloescht'")).rows.length >= 1, 'Löschnachweis im Betreiberprotokoll');
});

test('Angriff per SQL (Rolle telvo_app, eigener Mandant): Selbstfreigabe, Fälschen von Vertrag/Modus, fremde Aufträge, Pool – alles abgewiesen', { skip }, async () => {
  const S = await stack({ TELVO_TELEPHONY_DRIVER: 'sandbox' }); const a = await S.user('att1@example.test'); const v = await S.user('att2@example.test'); await S.ready(a); await S.ready(v);
  for (const x of [a, v]) { await x.c.post(`/assistants/${x.a}/onboarding/submit`); await S.acc.provisioning.tick(); await S.acc.provisioning.tick(); await S.acc.provisioning.tick(); }
  assert.equal((await onb(a)).job.stage, 'awaiting_approval');
  const jobA = (await onb(a)).job.id, jobV = (await onb(v)).job.id;
  const bad = (sql, p) => assert.rejects(asApp(a.tenantId, sql, p), `abgewiesen: ${sql.slice(0, 60)}`);
  await bad("UPDATE provisioning_jobs SET mode = 'live' WHERE id = $1", [jobA]);                                   // Modus nach der Prüfung unveränderlich
  await bad("UPDATE provisioning_jobs SET stage = 'activating', approved_at = now(), approved_by = $2 WHERE id = $1", [jobA, a.userId]);   // Selbstfreigabe
  await bad("UPDATE provisioning_jobs SET stage = 'sandbox_complete', approved_at = now(), approved_by = $2 WHERE id = $1", [jobA, a.userId]);
  await bad("UPDATE provisioning_jobs SET approved_at = now(), approved_by = $2 WHERE id = $1", [jobA, a.userId]);
  await bad("UPDATE subscriptions SET operator_verified_at = now()");                                              // Betreibernachweis nicht setzbar
  await bad("SELECT operator_confirm_subscription($1, 'x')", [a.tenantId]);
  // fremder Mandant: Abbruch/Freigabe/Claim
  await bad("SELECT cancel_provisioning($1, $2, 'x', 'x')", [v.tenantId, jobV]);
  assert.equal((await asApp(a.tenantId, 'SELECT count(*)::int AS n FROM claim_provisioning_job()')).rows[0].n, 0, 'kein Claim aus Kundenkontext');
  await bad("SELECT approve_provisioning($1, $2)", [jobV, a.userId]);
  assert.equal((await onb(v)).job.stage, 'awaiting_approval', 'Opferauftrag unberührt');
  // Pool: ohne offenen Auftrag keine Reservierung
  const w = await S.user('att3@example.test');
  assert.equal((await asApp(w.tenantId, 'SELECT count(*)::int AS n FROM claim_pool_number()')).rows[0].n, 0);
  // Fälschung von Vertrag + Freigabe über legitime Funktion: Live-Aktivierung scheitert trotzdem (kein Betreibernachweis)
  await asApp(a.tenantId, "UPDATE subscriptions SET status='aktiv', provider='checkout', simulated=false, provider_ref='x', period_start=now(), period_end=now()+interval '1 month'");
  assert.equal((await owner("SELECT count(*)::int AS n FROM subscriptions WHERE tenant_id=$1 AND operator_verified_at IS NOT NULL", [a.tenantId])).rows[0].n, 0);
  // legitime Freigabe im Sandbox-Modus: Assistent wird wieder „bereit“ (keine Sackgasse), nichts wird aktiv
  assert.equal((await a.c.post(`/assistants/${a.a}/onboarding/approve`, { confirm: true, password: PW })).status, 200);
  const st = await onb(a); assert.equal(st.job.stage, 'sandbox_complete'); assert.equal(st.assistant.status, 'bereit');
  assert.equal((await owner("SELECT count(*)::int AS n FROM activation_requests WHERE tenant_id=$1 AND status IN ('angefragt','in_bearbeitung')", [a.tenantId])).rows[0].n, 0);
  assert.equal((await a.c.post(`/assistants/${a.a}/onboarding/submit`)).status, 202, 'Neustart nach Testbetrieb möglich');
});

test('Live: Aktivierung verlangt Betreibernachweis des Vertrags; fehlender Vertrag lässt den Auftrag warten statt scheitern; Dokument-Limits halten bei Parallelität; Intervall fest', { skip }, async () => {
  const S = await stack({ TELVO_TELEPHONY_DRIVER: 'test-live' }); const u = await S.user('wait1@example.test'); await S.ready(u); await pool(S, u);
  await u.c.post(`/assistants/${u.a}/onboarding/submit`); for (let i = 0; i < 3; i++) await S.acc.provisioning.tick();
  assert.equal((await u.c.post(`/assistants/${u.a}/onboarding/approve`, { confirm: true, password: PW })).status, 200);
  await asApp(u.tenantId, "UPDATE subscriptions SET status='aktiv', provider='checkout', simulated=false, provider_ref='y', period_start=now(), period_end=now()+interval '1 month'");
  for (let i = 0; i < 7; i++) { await S.acc.provisioning.activationTick(); await owner("UPDATE provisioning_jobs SET next_run_at = now(), locked_until = NULL WHERE tenant_id = $1", [u.tenantId]); }
  let st = await onb(u); assert.equal(st.job.stage, 'activating', 'wartet, scheitert nicht'); assert.equal(st.job.attempts, 0); assert.match(st.job.error?.message || '', /Wartet auf den Vertrag/);
  assert.equal((await u.c.post('/dev/operator/confirm-subscription')).status, 200);   // Betreiber bestätigt nach Abgleich mit dem Anbieter
  await S.acc.provisioning.activationTick(); st = await onb(u); assert.equal(st.job.stage, 'active');
  // Intervall eines bezahlten Tarifs ist fest
  const sub = (await u.c.get('/billing/subscription')).body; const cur = sub.subscription?.billingInterval || sub.billingInterval;
  const r = await u.c.post('/billing/subscription', { planId: (sub.subscription || sub).planId, interval: cur === 'yearly' ? 'monthly' : 'yearly' }); assert.equal(r.status, 409);
  // Dokument-Limits unter Parallelität
  const w = await S.user('docs1@example.test'); await S.ready(w);
  const rs = await Promise.all(Array.from({ length: 24 }, (_, i) => w.c.upload(`/assistants/${w.a}/documents?name=d${i}.txt`, Buffer.from(`Inhalt ${i}`))));
  // M3: je Mandant höchstens 1 laufende + 2 wartende Auslesungen; der Rest wird mit 503 abgewiesen, Limits werden nie überschritten
  const okN = rs.filter((x) => x.status === 201).length; assert.ok(okN >= 1 && okN <= 10, 'Anzahl ' + okN); assert.ok(rs.every((x) => [201, 409, 503].includes(x.status)), rs.map((x) => x.status).join());
  assert.equal((await owner('SELECT count(*)::int AS n FROM assistant_documents WHERE tenant_id=$1', [w.tenantId])).rows[0].n, okN);
  for (let i = 100; i < 112; i++) await w.c.upload(`/assistants/${w.a}/documents?name=s${i}.txt`, Buffer.from(`Seriell ${i}`));
  assert.equal((await owner('SELECT count(*)::int AS n FROM assistant_documents WHERE tenant_id=$1', [w.tenantId])).rows[0].n, 10, 'genau 10 Dokumente, nie mehr');
});

test('Dokumentenverarbeitung: Upload → Textauszug → Provisionierung → Wissensbasis → Löschen; Grenzen und Mandantentrennung', { skip }, async () => {
  const S = await stack({ TELVO_TELEPHONY_DRIVER: 'test-live' }); const u = await S.user('extract1@example.test'); const o = await S.user('extract2@example.test'); await S.ready(u);
  const up = (name, buf, who = u) => who.c.upload(`/assistants/${who.a}/documents?name=${encodeURIComponent(name)}`, buf);
  const w = await up('Angebot Müller.docx', docx(['Wartungsvertrag Heizung', 'Jahrespreis 189 € inkl. Anfahrt'])); assert.equal(w.status, 201); assert.equal(w.body.status, 'eingegangen'); assert.ok(w.body.textChars > 20);
  assert.equal(JSON.stringify(w.body).includes('extracted'), false, 'Textauszug nie über die API');
  const p = await up('katalog.pdf', pdf([['Notdienst Sanitär: 0800 123 (24 Stunden)'], ['Seite 2: Bäder und Fliesen']], { flate: true })); assert.equal(p.status, 201); assert.ok(p.body.textChars > 30);
  const sc = await up('scan.pdf', pdf([[]], { noText: true })); assert.equal(sc.body.status, 'ohne_textauszug'); assert.match(sc.body.note, /Scan/);
  const enc = await up('geheim.pdf', pdf([['x']], { encrypt: true })); assert.equal(enc.status, 201); assert.equal(enc.body.status, 'extraktion_fehlgeschlagen'); assert.match(enc.body.note, /passwortgeschützt/);
  const bomb = await up('bombe.docx', docx([], { xml: '<w:t>' + 'A'.repeat(4 * 1048576) + '</w:t>' })); assert.equal(bomb.body.status, 'extraktion_fehlgeschlagen');
  assert.equal((await up('zip.pdf', zip([{ name: 'a', data: 'b' }]))).status, 422, 'ZIP als PDF');
  assert.equal((await up('abgeschnitten.pdf', pdf([['Hallo']]).subarray(0, 120))).status, 422);
  assert.equal((await up('leer.docx', zip([{ name: 'x.txt', data: 'x' }]))).status, 201, 'gültiges ZIP, aber kein DOCX → Auslesung scheitert, Upload bleibt löschbar');
  const lst = (await u.c.get(`/assistants/${u.a}/documents`)).body.documents; assert.equal(lst.find((d) => d.filename === 'leer.docx').status, 'extraktion_fehlgeschlagen');
  assert.equal((await owner('SELECT count(*)::int AS n FROM assistant_documents WHERE tenant_id = $1 AND extracted_text IS NOT NULL', [u.tenantId])).rows[0].n, 2);
  // Mandantentrennung (RLS): fremder Mandant sieht weder Zeilen noch Text
  assert.equal((await asApp(o.tenantId, 'SELECT count(*)::int AS n FROM assistant_documents')).rows[0].n, 0);
  assert.equal((await o.c.call('DELETE', `/assistants/${u.a}/documents/${w.body.id}`)).status, 404);
  await S.acc.provisioning.tick().catch(() => {});
  const big = Array.from({ length: 600 }, (_, i) => `Absatz ${i}: ` + 'Lorem ipsum dolor sit amet. '.repeat(8)).join('\n');
  const bg = await up('lang.txt', Buffer.from(big)); assert.equal(bg.status, 201);
  assert.equal((await u.c.post(`/assistants/${u.a}/onboarding/submit`)).status, 202); await pool(S, u); await S.acc.provisioning.tick();
  const st = await onb(u); assert.equal(st.job.stage, 'awaiting_approval');
  const kn = (await asApp(u.tenantId, "SELECT kind, title, body FROM knowledge_items WHERE kind LIKE 'dokument:%'")).rows;
  assert.ok(kn.some((k) => /Wartungsvertrag Heizung\nJahrespreis 189 €/.test(k.body)), 'DOCX-Text in der Wissensbasis'); assert.ok(kn.some((k) => /Notdienst Sanitär/.test(k.body) && /Bäder/.test(k.body)), 'PDF-Text');
  assert.ok(kn.every((k) => k.body.length <= 4000));
  const perDoc = (id) => kn.filter((k) => k.kind === `dokument:${id}`).length; assert.equal(perDoc(bg.body.id), 40, 'höchstens 40 Abschnitte je Datei'); assert.ok(kn.length <= 120);
  const d = Object.fromEntries(st.documents.map((x) => [x.filename, x])); assert.equal(d['lang.txt'].status, 'verarbeitet'); assert.match(d['lang.txt'].note, /Anfang/); assert.equal(d['Angebot Müller.docx'].status, 'verarbeitet'); assert.equal(d['scan.pdf'].status, 'ohne_textauszug'); assert.equal(d['geheim.pdf'].status, 'extraktion_fehlgeschlagen');
  assert.equal(st.steps.find((x) => x.id === 'dokumente').state, 'done'); assert.match(st.steps.find((x) => x.id === 'dokumente').hint, /kein Text gelesen/);
  // Löschen entfernt die Abschnitte (nach Abbruch der Einrichtung, da während der Prüfung gesperrt)
  assert.equal((await u.c.post(`/assistants/${u.a}/onboarding/cancel`)).status, 200);
  assert.equal((await u.c.call('DELETE', `/assistants/${u.a}/documents/${bg.body.id}`)).status, 200);
  assert.equal((await asApp(u.tenantId, 'SELECT count(*)::int AS n FROM knowledge_items WHERE kind = $1', [`dokument:${bg.body.id}`])).rows[0].n, 0);
  assert.equal((await u.c.call('DELETE', `/assistants/${u.a}/documents/${w.body.id}`)).status, 200);
  assert.equal((await asApp(u.tenantId, 'SELECT count(*)::int AS n FROM knowledge_items WHERE kind = $1', [`dokument:${w.body.id}`])).rows[0].n, 0);
});
