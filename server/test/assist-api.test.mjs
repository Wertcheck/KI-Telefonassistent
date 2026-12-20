/* Telvo Assist – API-Ende-zu-Ende (echte HTTP-API, echte PostgreSQL-Rollen, Fake-Provider „simuliert“): öffentlich vs. Portal, Vorschläge/Bestätigung/Frische/Rollen,
   Mandanten-Isolation (IDOR), Kontingente/Rate-Limits/Kill-Switch (ENV + DB ohne Neustart), Nutzung/Kosten (Text vs. Voice), Aufbewahrung/Löschung, OpenAPI. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { testDb } from './helpers/pg.mjs';
import { assistStack, validModel } from './helpers/assist.mjs';
import { createOperator } from '../modules/operator.mjs';
import { TelvoModel } from '../core/model.mjs';

const T = await testDb(); const skip = T ? false : 'TELVO_TEST_PG_HOST nicht gesetzt';
const stacks = [];
test.after(async () => { for (const s of stacks) await s.close(); if (T) await T.drop(); });
const stack = async (env, o) => { const s = await assistStack(T, env, o); stacks.push(s); return s; };
const owner = async (sql, p) => { const c = await T.owner(); try { return await c.query(sql, p); } finally { await c.end(); } };
const op = () => createOperator({ db: T.dbOp });
const pm = (u, message, extra = {}) => u.c.post('/assist/messages', { message, ...extra });
const PRAXIS = (extra = {}) => { const m = validModel('Physio Muster', 'praxis'); return Object.assign(m, extra); };

test('Status: öffentlich ohne Anmeldung, im Portal mit Kontingent; Verfügbarkeit ehrlich (simuliert / nicht konfiguriert)', { skip }, async () => {
  const S = await stack(); const anon = S.client();
  const st = await anon.get('/assist/status');
  assert.equal(st.status, 200); assert.equal(st.body.state, 'simuliert'); assert.equal(st.body.available, true); assert.equal(st.body.simulated, true); assert.match(st.body.message, /Simulation/);
  assert.equal(st.body.portal, undefined); assert.ok(st.body.areas.includes('konfliktregeln')); assert.equal(st.body.limits.maxInputChars, 1000);
  const u = await S.user('st1@example.test');
  const pst = (await u.c.get('/assist/status')).body;
  assert.equal(pst.portal.role, 'owner'); assert.equal(pst.portal.canPropose, true); assert.equal(pst.portal.remainingTenantToday, 200);
  const N = await stack({ TELVO_ASSIST_PROVIDER: 'none' });
  const ns = (await N.client().get('/assist/status')).body; assert.equal(ns.state, 'nicht_konfiguriert'); assert.equal(ns.available, false);
  const r = await N.client().post('/assist/public/messages', { message: 'Was kostet Telvo?' }); assert.equal(r.status, 503); assert.equal(r.body.error, 'assist_nicht_konfiguriert');
  assert.doesNotMatch(JSON.stringify([st.body, pst, ns]), /OPENAI|sk-|apiKey/i);
});

test('Öffentlich: Antwort aus der öffentlichen Wissensbasis mit Quellen, unbekannt → „weiß ich nicht“ + Support, Unterhaltung nur per sessionToken', { skip }, async () => {
  const S = await stack(); const c = S.client();
  const r = await c.post('/assist/public/messages', { message: 'Was kostet der Starter Tarif?' }, { origin: 'http://portal.test' });
  assert.equal(r.status, 200, r.text); assert.equal(r.body.simulated, true);
  assert.ok(r.body.message.sources.some((x) => x.id === 'tarife-ueberblick' && x.status === 'vorläufig')); assert.match(r.body.message.text, /Simulierte Antwort/); assert.match(r.body.message.text, /vorläufig|VORLÄUFIGE/i);
  assert.ok(r.body.sessionToken && r.body.conversationId); assert.equal(r.body.message.unknown, false); assert.equal(r.body.quota.limitToday, 30);
  const id = r.body.conversationId, tok = r.body.sessionToken;
  const unk = await c.post('/assist/public/messages', { message: 'Wie wird das Wetter morgen in Berlin?' });
  assert.equal(unk.status, 200); assert.equal(unk.body.message.unknown, true); assert.match(unk.body.message.supportHint, /Support/); assert.match(unk.body.message.text, /keine gesicherte Information/);
  // Folgenachricht in derselben Unterhaltung
  const f = await c.post('/assist/public/messages', { message: 'Und der Jahresrabatt?', conversationId: id, sessionToken: tok });
  assert.equal(f.status, 200); assert.equal(f.body.conversationId, id); assert.equal(f.body.sessionToken, undefined);
  assert.ok(f.body.message.sources.some((x) => x.id === 'tarife-jahresrabatt'));
  // Verlauf: nur mit Token
  assert.equal((await c.get(`/assist/conversations/${id}`)).status, 401);
  assert.equal((await c.get(`/assist/conversations/${id}`, { 'x-assist-session': 'falsch' })).status, 404);
  const h = await c.get(`/assist/conversations/${id}`, { 'x-assist-session': tok }); assert.equal(h.status, 200); assert.equal(h.body.messages.length, 4); assert.deepEqual(h.body.messages.map((m) => m.role), ['user', 'assistant', 'user', 'assistant']);
  assert.equal((await c.post('/assist/public/messages', { message: 'Hallo', conversationId: id, sessionToken: 'falsch' })).status, 404);
  assert.equal((await c.post('/assist/public/messages', { message: 'Hallo', conversationId: id })).status, 404);
  assert.equal((await c.del(`/assist/conversations/${id}`, { 'x-assist-session': tok })).status, 200);
  assert.equal((await c.get(`/assist/conversations/${id}`, { 'x-assist-session': tok })).status, 404);
  assert.equal((await owner('SELECT count(*)::int AS n FROM assist_messages WHERE conversation_id = $1', [id])).rows[0].n, 0, 'Löschung entfernt die Nachrichten');
  // Eingabeprüfung / Bereich / Herkunft
  assert.equal((await c.post('/assist/public/messages', { message: '   ' })).status, 422);
  const long = await c.post('/assist/public/messages', { message: 'x'.repeat(1001) }); assert.equal(long.status, 422); assert.equal(long.body.error, 'eingabe_zu_lang');
  assert.equal((await c.post('/assist/public/messages', { message: 'Hallo', area: 'konfliktregeln' })).body.error, 'bereich_ungueltig');
  assert.equal((await c.post('/assist/public/messages', { message: 'Hallo' }, { origin: 'http://boese.test' })).status, 403);
  const g = await c.post('/assist/public/messages', { message: 'Hallo' }); assert.equal(g.status, 200); assert.match(g.body.message.text, /Telvo Assist/);
});

test('Öffentliche Sitzung kennt KEINE Portal-Wissensbasis und KEINE Mandantendaten', { skip }, async () => {
  const S = await stack(); const u = await S.user('pub1@example.test', { model: PRAXIS({ leistungen: 'Geheimleistung Zebra-4711 nur für Kunden' }) });
  const c = S.client();
  const r = await c.post('/assist/public/messages', { message: 'Welche Konfliktregeln sollte ich als Physiotherapiepraxis hinterlegen und was steht bei Physio Muster?' });
  assert.equal(r.status, 200); assert.ok(!r.body.message.sources.some((x) => x.id.startsWith('bereich-') || x.id.startsWith('konfig-')));
  assert.doesNotMatch(r.text, /Zebra-4711|Physio Muster|Erika Muster|e@muster/);
  assert.equal((await c.post('/assist/messages', { message: 'Hallo' })).status, 401, 'Portalroute ohne Sitzung');
});

test('Portal: Vorschlag erzeugen ändert NICHTS; Übernahme nur mit Bestätigung, erhöht die Entwurfsrevision, wird auditiert; veröffentlichen passiert nie', { skip }, async () => {
  const S = await stack(); const u = await S.user('flow1@example.test', { model: PRAXIS() });
  const before = await S.draft(u); const act0 = (await u.c.get(`/assistants/${u.a}`)).body;
  const r = await pm(u, 'Welche Konfliktregeln sollte ich hinterlegen? Bitte mache mir einen Vorschlag.', { area: 'konfliktregeln', assistantId: u.a });
  assert.equal(r.status, 200, r.text); assert.equal(r.body.proposals.length, 1);
  const p = r.body.proposals[0]; assert.equal(p.status, 'vorgeschlagen'); assert.equal(p.area, 'konfliktregeln'); assert.equal(p.baseRev, before.rev); assert.equal(p.ops[0].path, 'faqs'); assert.equal(p.requiresCriticalConfirm, false);
  assert.ok(p.ops[0].wert.some((f) => /Notruf 112/.test(f.antwort)), 'branchenspezifisch (Praxis)'); assert.deepEqual(p.ops[0].alt, []);
  // 1) nichts geändert
  const same = await S.draft(u); assert.equal(same.rev, before.rev); assert.deepEqual(same.model.faqs, []);
  // 2) ohne/mit falscher Bestätigung abgewiesen, weiterhin unverändert
  assert.equal((await u.c.post(`/assist/proposals/${p.id}/apply`, {})).body.error, 'bestaetigung_fehlt');
  assert.equal((await u.c.post(`/assist/proposals/${p.id}/apply`, { confirm: 'true', proposalId: p.id })).body.error, 'bestaetigung_fehlt');
  assert.equal((await u.c.post(`/assist/proposals/${p.id}/apply`, { confirm: true, proposalId: '00000000-0000-4000-8000-000000000000' })).status, 422);
  assert.equal((await S.draft(u)).rev, before.rev);
  // 3) Bestätigung → Entwurf (BESTEHENDE Speicherlogik: Revision +1)
  const ap = await u.c.post(`/assist/proposals/${p.id}/apply`, { confirm: true, proposalId: p.id });
  assert.equal(ap.status, 200, ap.text); assert.equal(ap.body.proposal.status, 'bestaetigt_uebernommen'); assert.equal(ap.body.draft.rev, before.rev + 1); assert.equal(ap.headers.get('etag'), `"${before.rev + 1}"`);
  const after = await S.draft(u); assert.equal(after.rev, before.rev + 1); assert.equal(after.model.faqs.length, 2); assert.match(after.model.faqs[0].frage, /Notfall/);
  assert.equal(TelvoModel.validate(TelvoModel.normalize(after.model), 'all').firma, undefined);
  // 4) Audit, erneute Übernahme, Veröffentlichung unverändert
  const audit = (await u.c.get('/audit?action=assist')).body.entries; assert.ok(audit.some((e) => e.action === 'assist.vorschlag_uebernommen' && e.detail.vorschlag === p.id && e.actor === `user:${u.userId}`));
  assert.doesNotMatch(JSON.stringify(audit), /Notruf|Praxisteam/, 'Audit enthält keine Inhalte');
  assert.equal((await u.c.post(`/assist/proposals/${p.id}/apply`, { confirm: true, proposalId: p.id })).body.error, 'bereits_entschieden');
  const act1 = (await u.c.get(`/assistants/${u.a}`)).body; assert.equal(act1.activeVersion, act0.activeVersion); assert.equal(act1.status, act0.status); assert.equal(act1.active, null);
  // 5) Verwerfen
  const r2 = await pm(u, 'Bitte noch einen Vorschlag für die Begrüßung machen.', { area: 'begruessung', assistantId: u.a }); const p2 = r2.body.proposals[0]; assert.ok(p2);
  assert.equal(p2.ops[0].path, 'verhalten.begruessung'); assert.match(p2.ops[0].wert, /Notfall.*112/);
  assert.equal((await u.c.post(`/assist/proposals/${p2.id}/dismiss`, {})).body.proposal.status, 'verworfen');
  assert.equal((await u.c.post(`/assist/proposals/${p2.id}/apply`, { confirm: true, proposalId: p2.id })).body.error, 'bereits_entschieden');
  // Verlauf enthält die Vorschläge
  const h = await u.c.get(`/assist/conversations/${r.body.conversationId}`); assert.equal(h.status, 200); assert.equal(h.body.proposals[0].id, p.id);
});

test('Frische: veränderter Entwurf → 409 veraltet; kein Entwurf → Übernahme legt Entwurf an; Konkurrenz: nur eine Übernahme gewinnt', { skip }, async () => {
  const S = await stack(); const u = await S.user('fresh1@example.test', { model: PRAXIS() });
  const r = await pm(u, 'Bitte einen Vorschlag für die Begrüßung machen.', { area: 'begruessung', assistantId: u.a }); const p = r.body.proposals[0];
  const d = await S.draft(u); const m = d.model; m.leistungen = 'Geändert durch den Nutzer';
  assert.equal((await u.c.put(`/assistants/${u.a}/draft`, { model: m }, { 'if-match': `"${d.rev}"` })).status, 200);
  const st = await u.c.post(`/assist/proposals/${p.id}/apply`, { confirm: true, proposalId: p.id }); assert.equal(st.status, 409); assert.equal(st.body.error, 'veraltet'); assert.equal(st.body.details.currentRev, d.rev + 1);
  assert.equal((await S.draft(u)).model.verhalten.begruessung, 'Guten Tag', 'nichts überschrieben');
  // Abgelaufen
  const r2 = await pm(u, 'Vorschlag für die Begrüßung bitte.', { area: 'begruessung', conversationId: r.body.conversationId }); const p2 = r2.body.proposals[0];
  await owner(`UPDATE assist_proposals SET expires_at = now() - interval '1 minute' WHERE id = $1`, [p2.id]);
  const ex = await u.c.post(`/assist/proposals/${p2.id}/apply`, { confirm: true, proposalId: p2.id }); assert.equal(ex.status, 410); assert.equal(ex.body.error, 'abgelaufen');
  // Gleichzeitig zwei Übernahmen desselben Vorschlags
  const r3 = await pm(u, 'Vorschlag für die Begrüßung bitte.', { area: 'begruessung', conversationId: r.body.conversationId }); const p3 = r3.body.proposals[0];
  const [a, b] = await Promise.all([1, 2].map(() => u.c.post(`/assist/proposals/${p3.id}/apply`, { confirm: true, proposalId: p3.id })));
  assert.deepEqual([a.status, b.status].sort(), [200, 409]);
  // Ohne Entwurf (nur veröffentlichte Version): Vorschlag baseRev 0 → Übernahme legt Entwurf an
  const u2 = await S.user('fresh2@example.test', { model: PRAXIS() });
  assert.equal((await u2.c.post(`/assistants/${u2.a}/publish`, {})).status, 200); assert.equal((await S.draft(u2)), null);
  const q = await pm(u2, 'Vorschlag für die Begrüßung bitte.', { area: 'begruessung', assistantId: u2.a }); const pq = q.body.proposals[0]; assert.equal(pq.baseRev, 0);
  const aq = await u2.c.post(`/assist/proposals/${pq.id}/apply`, { confirm: true, proposalId: pq.id }); assert.equal(aq.status, 200, aq.text);
  const dq = await S.draft(u2); assert.match(dq.model.verhalten.begruessung, /Notfall/); assert.equal((await u2.c.get(`/assistants/${u2.a}`)).body.active.model.verhalten.begruessung, 'Guten Tag', 'veröffentlichte Version unberührt');
});

test('Kritische Felder (Eskalation/Weiterleitung) brauchen zusätzlich confirmCritical', { skip }, async () => {
  const S = await stack(); const m = PRAXIS(); m.verhalten.eskalation = { modus: 'weiterleiten', ziel: '+4930123456' };
  const u = await S.user('crit1@example.test', { model: m });
  const r = await pm(u, 'Bitte einen Vorschlag für die Eskalation machen.', { area: 'eskalation', assistantId: u.a }); const p = r.body.proposals[0];
  assert.equal(p.requiresCriticalConfirm, true); assert.equal(p.ops[0].critical, true); assert.equal(p.ops[0].alt, 'weiterleiten'); assert.equal(p.ops[0].wert, 'rueckruf');
  const no = await u.c.post(`/assist/proposals/${p.id}/apply`, { confirm: true, proposalId: p.id }); assert.equal(no.status, 422); assert.equal(no.body.error, 'bestaetigung_kritisch');
  assert.equal((await S.draft(u)).model.verhalten.eskalation.modus, 'weiterleiten');
  assert.equal((await u.c.post(`/assist/proposals/${p.id}/apply`, { confirm: true, proposalId: p.id, confirmCritical: true })).status, 200);
  assert.equal((await S.draft(u)).model.verhalten.eskalation.modus, 'rueckruf');
});

test('Rollen: viewer/billing erklären nur, bekommen keine Vorschläge und können nicht übernehmen; editor darf', { skip }, async () => {
  const S = await stack(); const a = await S.user('role-a@example.test', { model: PRAXIS() }); const v = await S.user('role-v@example.test', { model: false });
  const r = await pm(a, 'Bitte einen Vorschlag für die Begrüßung machen.', { area: 'begruessung', assistantId: a.a }); const p = r.body.proposals[0];
  await owner(`INSERT INTO memberships (tenant_id, user_id, role) VALUES ($1, $2, 'viewer')`, [a.tenantId, v.userId]);
  const hv = { 'x-tenant-id': a.tenantId };
  const vs = (await v.c.get('/assist/status', hv)).body.portal; assert.equal(vs.role, 'viewer'); assert.equal(vs.canPropose, false);
  const vr = await v.c.post('/assist/messages', { message: 'Bitte einen Vorschlag für die Begrüßung machen.', area: 'begruessung' }, hv);
  assert.equal(vr.status, 200); assert.deepEqual(vr.body.proposals, []); assert.match(vr.body.message.text, /Simulierte Antwort/);
  assert.equal((await v.c.post(`/assist/proposals/${p.id}/apply`, { confirm: true, proposalId: p.id }, hv)).status, 403);
  assert.equal((await v.c.post(`/assist/proposals/${p.id}/dismiss`, {}, hv)).status, 403);
  assert.equal((await v.c.get('/assist/usage', hv)).status, 403, 'Nutzung nur für den Inhaber');
  await owner(`UPDATE memberships SET role = 'billing' WHERE tenant_id = $1 AND user_id = $2`, [a.tenantId, v.userId]);
  assert.equal((await v.c.post(`/assist/proposals/${p.id}/apply`, { confirm: true, proposalId: p.id }, hv)).status, 403);
  await owner(`UPDATE memberships SET role = 'editor' WHERE tenant_id = $1 AND user_id = $2`, [a.tenantId, v.userId]);
  // Editor darf Vorschläge erzeugen, aber fremde (vom Inhaber erzeugte) Vorschläge nicht übernehmen (Ersteller-Kontext)
  assert.equal((await v.c.post(`/assist/proposals/${p.id}/apply`, { confirm: true, proposalId: p.id }, hv)).status, 404);
  const er = await v.c.post('/assist/messages', { message: 'Bitte einen Vorschlag für die Begrüßung machen.', area: 'begruessung', assistantId: a.a }, hv); assert.equal(er.body.proposals.length, 1);
  assert.equal((await v.c.post(`/assist/proposals/${er.body.proposals[0].id}/apply`, { confirm: true, proposalId: er.body.proposals[0].id }, hv)).status, 200);
});

test('Mandantentrennung (IDOR): fremde assistantId/conversationId/proposalId liefern 404, nichts leckt', { skip }, async () => {
  const S = await stack(); const a = await S.user('idor-a@example.test', { model: PRAXIS('Firma A Zebra') }); const b = await S.user('idor-b@example.test', { model: PRAXIS('Firma B') });
  const ra = await pm(a, 'Bitte einen Vorschlag für die Begrüßung machen.', { area: 'begruessung', assistantId: a.a }); const pa = ra.body.proposals[0]; const ca = ra.body.conversationId;
  // B fragt mit As IDs
  const x1 = await pm(b, 'Hallo', { assistantId: a.a }); assert.equal(x1.status, 404); assert.doesNotMatch(x1.text, /Zebra/);
  const x2 = await pm(b, 'Hallo', { conversationId: ca }); assert.equal(x2.status, 404);
  assert.equal((await b.c.get(`/assist/conversations/${ca}`)).status, 404);
  assert.equal((await b.c.del(`/assist/conversations/${ca}`)).status, 404);
  assert.equal((await b.c.post(`/assist/proposals/${pa.id}/apply`, { confirm: true, proposalId: pa.id })).status, 404);
  assert.equal((await b.c.post(`/assist/proposals/${pa.id}/dismiss`, {})).status, 404);
  // Mandant im Header: fremde Mandanten-ID → 403
  assert.equal((await b.c.post('/assist/messages', { message: 'Hallo' }, { 'x-tenant-id': a.tenantId })).status, 403);
  // Mandant/Rolle im Body werden ignoriert
  const x3 = await b.c.post('/assist/messages', { message: 'Was ist die Firma?', tenantId: a.tenantId, role: 'owner', userId: a.userId, area: 'unternehmen' }); assert.equal(x3.status, 200); assert.doesNotMatch(x3.text, /Zebra/);
  // Konversation von A unberührt, Entwurf von A unverändert
  assert.equal((await a.c.get(`/assist/conversations/${ca}`)).status, 200); assert.equal((await S.draft(a)).model.verhalten.begruessung, 'Guten Tag');
  // Gleicher Mandant, anderer Benutzer: kein Zugriff auf fremde Unterhaltung
  await owner(`INSERT INTO memberships (tenant_id, user_id, role) VALUES ($1, $2, 'admin')`, [a.tenantId, b.userId]);
  assert.equal((await b.c.get(`/assist/conversations/${ca}`, { 'x-tenant-id': a.tenantId })).status, 404, 'Zugriff nur durch den Ersteller');
  // Ungültige IDs
  assert.equal((await pm(a, 'Hallo', { assistantId: 'nope' })).status, 422); assert.equal((await a.c.get('/assist/conversations/nope')).status, 404);
  // Öffentliche Unterhaltung ist für Portalnutzer nicht lesbar
  const pub = await S.client().post('/assist/public/messages', { message: 'Hallo' }); assert.equal((await a.c.get(`/assist/conversations/${pub.body.conversationId}`)).status, 404);
});

test('Streaming (SSE): start → delta → proposal → done; Fehler vor Beginn als JSON; gleiches Schema im öffentlichen Modus', { skip }, async () => {
  const S = await stack(); const u = await S.user('sse1@example.test', { model: PRAXIS() });
  const r = await u.c.sse('/assist/messages', { message: 'Bitte einen Vorschlag für die Begrüßung machen.', area: 'begruessung', stream: true });
  assert.equal(r.status, 200); assert.match(r.ct, /^text\/event-stream/); const names = r.events.map((e) => e.event);
  assert.equal(names[0], 'start'); assert.ok(names.includes('tool')); assert.ok(names.includes('proposal')); assert.equal(names.at(-1), 'done'); assert.ok(names.includes('delta'));
  assert.equal(r.events[0].data.simulated, true); const done = r.events.at(-1).data; assert.equal(done.proposals[0].id, r.events.find((e) => e.event === 'proposal').data.id);
  assert.equal(r.events.filter((e) => e.event === 'delta').map((e) => e.data.text).join(''), done.message.text);
  assert.equal(r.events.find((e) => e.event === 'tool').data.name, 'propose_config_change'); assert.deepEqual(Object.keys(r.events.find((e) => e.event === 'tool').data).sort(), ['name', 'status']);
  const bad = await u.c.sse('/assist/messages', { message: '', stream: true }); assert.equal(bad.status, 422); assert.equal(bad.body.error, 'validierung');
  const pubr = await S.client().sse('/assist/public/messages', { message: 'Was kostet Telvo?', stream: true }, { origin: 'http://portal.test' });
  assert.equal(pubr.events[0].event, 'start'); assert.ok(pubr.events[0].data.sessionToken); assert.equal(pubr.events.at(-1).event, 'done'); assert.ok(pubr.events.at(-1).data.message.sources.length);
});

test('Kontingente: öffentlich je Netz/Tag, Portal je Mandant/Tag und Nutzer/Tag; Treffer werden gezählt, Betreiberwarnung', { skip }, async () => {
  const S = await stack({ TELVO_ASSIST_PUBLIC_DAY_NET: '2', TELVO_ASSIST_TENANT_DAY: '3', TELVO_ASSIST_USER_DAY: '2' });
  const c = S.client();
  for (let i = 0; i < 2; i++) assert.equal((await c.post('/assist/public/messages', { message: 'Was kostet Telvo?' })).status, 200);
  const q = await c.post('/assist/public/messages', { message: 'Was kostet Telvo?' }); assert.equal(q.status, 429); assert.equal(q.body.error, 'kontingent_erschoepft'); assert.equal(q.body.details.scope, 'netz_tag');
  const u = await S.user('quota1@example.test', { model: PRAXIS() });
  assert.equal((await pm(u, 'Hallo')).body.quota.remainingToday, 1);
  assert.equal((await pm(u, 'Hallo')).status, 200);
  const q2 = await pm(u, 'Hallo'); assert.equal(q2.status, 429); assert.equal(q2.body.details.scope, 'nutzer_tag');
  assert.equal((await u.c.get('/assist/usage')).body.messagesToday, 2);
  const rows = (await owner(`SELECT status, error_class, rate_limit_hit FROM assist_usage WHERE status = 'quota' ORDER BY id`)).rows; assert.deepEqual(rows.map((r) => r.error_class), ['netz_tag', 'nutzer_tag']); assert.ok(rows.every((r) => r.rate_limit_hit));
  // zweiter Benutzer im selben Mandanten: Mandantenkontingent (3) greift nach der 3. Nachricht insgesamt
  const v = await S.user('quota2@example.test', { model: false }); await owner(`INSERT INTO memberships (tenant_id, user_id, role) VALUES ($1, $2, 'editor')`, [u.tenantId, v.userId]);
  assert.equal((await v.c.post('/assist/messages', { message: 'Hallo' }, { 'x-tenant-id': u.tenantId })).status, 200);
  const q3 = await v.c.post('/assist/messages', { message: 'Hallo' }, { 'x-tenant-id': u.tenantId }); assert.equal(q3.status, 429); assert.equal(q3.body.details.scope, 'mandant_tag');
  const alerts = await op().alerts(); assert.ok(alerts.some((a) => a.action === 'assist.budget.warnung' && ['netz_tag', 'mandant_tag'].includes(a.detail.bereich)));
  assert.doesNotMatch(JSON.stringify(alerts.filter((a) => a.action === 'assist.budget.warnung')), new RegExp(u.tenantId), 'Warnung ohne Mandantenbezug');
  // anderer Mandant unberührt
  const w = await S.user('quota3@example.test', { model: PRAXIS() }); assert.equal((await pm(w, 'Hallo')).status, 200);
});

test('Rate-Limit je Minute (öffentlich/Portal) wird gezählt; Kill-Switch per ENV und per DB wirkt ohne Neustart', { skip }, async () => {
  const S = await stack({ TELVO_ACCOUNT_LIMIT_SCALE: '1', TELVO_ASSIST_PUBLIC_PER_MIN: '3', TELVO_ASSIST_USER_PER_MIN: '2' }); const c = S.client();
  const codes = []; for (let i = 0; i < 5; i++) codes.push((await c.post('/assist/public/messages', { message: 'Hallo' })).status);
  assert.deepEqual(codes, [200, 200, 200, 429, 429]); const r = await c.post('/assist/public/messages', { message: 'Hallo' }); assert.ok(Number(r.headers.get('retry-after')) > 0); assert.equal(r.body.error, 'zu_viele_anfragen');
  assert.equal((await owner(`SELECT coalesce(sum(hits), 0)::int AS n FROM assist_usage WHERE status = 'rate_limited' AND rate_limit_hit`)).rows[0].n, 3, 'Treffer aggregiert (hits), Runde 3 N7');
  // Portal
  const u = await S.user('rate1@example.test', { model: PRAXIS() }); const pc = [];
  for (let i = 0; i < 3; i++) pc.push((await pm(u, 'Hallo')).status); assert.deepEqual(pc, [200, 200, 429]);
  // Kill-Switch per DB (ohne Neustart)
  const K = await stack(); const k = await K.user('kill1@example.test', { model: PRAXIS() }); const kc = K.client();
  assert.equal((await kc.post('/assist/public/messages', { message: 'Hallo' })).status, 200);
  assert.equal((await op().assistStatus()).enabled, true);
  await op().assistSet(false, 'operator:test');
  const off = await kc.post('/assist/public/messages', { message: 'Hallo' }); assert.equal(off.status, 503); assert.equal(off.body.error, 'assist_deaktiviert');
  assert.equal((await pm(k, 'Hallo')).body.error, 'assist_deaktiviert'); assert.equal((await kc.get('/assist/status')).body.state, 'deaktiviert');
  assert.equal((await op().assistStatus()).enabled, false);
  await op().assistSet(true, 'operator:test'); assert.equal((await kc.post('/assist/public/messages', { message: 'Hallo' })).status, 200);
  assert.ok((await op().alerts(100)).every((a) => a.action !== 'assist.schalter'), 'Schalter ist keine Warnung');
  // Kill-Switch per ENV
  const E = await stack({ TELVO_ASSIST_ENABLED: '0' }); const er = await E.client().post('/assist/public/messages', { message: 'Hallo' }); assert.equal(er.body.error, 'assist_deaktiviert'); assert.equal((await E.client().get('/assist/status')).body.available, false);
  assert.throws(() => E.config.assist.limits.x.y); // Konfiguration nur lesend verwendet
});

test('Nutzung/Kosten: Text und Voice getrennt erfasst, Kosten NULL ohne Preistabelle, Schätzung mit Platzhalter-Preisen; Auswertung für den Betreiber', { skip }, async () => {
  const S = await stack({ TELVO_ASSIST_PRICES: JSON.stringify({ voicePerMinute: 0.5 }) }); const u = await S.user('use1@example.test', { model: PRAXIS() });
  await owner('DELETE FROM assist_usage'); await pm(u, 'Hallo');
  const sess = S.acc.assist.voice.portalSession({ tenantId: u.tenantId, userId: u.userId, role: 'owner', assistantId: u.a, area: 'begruessung' });
  const res = await S.acc.assist.voice.reserve(sess); assert.equal(res.ok, true);
  await S.acc.assist.voice.recordUsage(sess, res.id, { model: 'voice-test', audioSeconds: 90, latencyMs: 450 });
  const rows = (await owner(`SELECT kind, scope, provider, model, input_tokens, audio_seconds::float AS audio, cost_estimate_micro_eur::int AS cost, latency_ms, status FROM assist_usage ORDER BY id`)).rows;
  const t = rows.find((r) => r.kind === 'text'), v = rows.find((r) => r.kind === 'voice');
  assert.equal(t.provider, 'fake'); assert.equal(t.status, 'ok'); assert.equal(t.cost, null, 'Text ohne Textpreise: unbekannt (NULL), kein erfundener Wert'); assert.ok(t.latency_ms >= 0);
  assert.equal(v.provider, 'openai-live'); assert.equal(v.audio, 90); assert.equal(v.cost, 750000, '1,5 min × 0,5 EUR = 0,75 EUR = 750000 µEUR (Schätzung)'); assert.equal(v.scope, 'portal');
  const usage = await op().assistUsage(2); const kinds = usage.map((x) => x.kind).sort(); assert.deepEqual(kinds, ['text', 'voice']);
  assert.equal(usage.find((x) => x.kind === 'voice').audio_seconds, '90.00'); assert.equal(usage.find((x) => x.kind === 'text').cost_estimate_micro_eur, null);
  // Voice-Kontingent getrennt (Text-Verbrauch zählt nicht gegen Voice)
  assert.equal((await S.acc.assist.store.usageToday(sess, 'voice')).tenant, 1); assert.equal((await S.acc.assist.store.usageToday(sess, 'text')).tenant, 1);
  // Voice nutzt dieselbe Policy: Tool-Definitionen Realtime-kompatibel, ausführbar, dieselbe Allowlist
  const vt = S.acc.assist.voice.tools(sess); assert.ok(vt.every((d) => d.type === 'function' && d.name && d.parameters)); assert.deepEqual(vt.map((d) => d.name).sort(), ['get_area_help', 'get_config_excerpt', 'get_onboarding_status', 'propose_config_change', 'search_knowledge']);
  const ex = await S.acc.assist.voice.executeTool(sess, 'get_config_excerpt', { area: 'begruessung' }); assert.equal(ex.ok, true); assert.match(ex.output, /untrusted|Nicht vertrauenswürdig/i);
  assert.equal((await S.acc.assist.voice.executeTool(sess, 'get_config_excerpt', { area: 'begruessung', tenantId: 'x' })).code, 'argumente_ungueltig');
  assert.deepEqual(S.acc.assist.voice.tools(S.acc.assist.voice.publicSession({ subnetHash: 'x' })).map((d) => d.name), ['search_knowledge']);
  assert.match(S.acc.assist.voice.instructions({ session: sess, area: 'begruessung' }), /Telvo Assist/);
});

test('Aufbewahrung/Löschung: Platzhalter-Fristen, Bereinigung abgelaufener Unterhaltungen, Mandantenlöschung kaskadiert', { skip }, async () => {
  const S = await stack(); const u = await S.user('ret1@example.test', { model: PRAXIS() }); const c = S.client();
  const pub = await c.post('/assist/public/messages', { message: 'Hallo' }); const por = await pm(u, 'Hallo');
  const pol = (await op().retentionList()).filter((p) => p.key.startsWith('assist_')); assert.equal(pol.length, 4); assert.ok(pol.every((p) => p.is_placeholder));
  await owner(`UPDATE assist_conversations SET updated_at = now() - interval '5 days' WHERE id = $1`, [pub.body.conversationId]);
  await owner(`UPDATE assist_conversations SET updated_at = now() - interval '100 days' WHERE id = $1`, [por.body.conversationId]);
  const r = await op().purgeExpired('operator:test'); assert.equal(r.technisch.assist_public_conversations, 1); assert.equal(r.technisch.assist_portal_conversations, 1);
  assert.equal((await owner(`SELECT count(*)::int AS n FROM assist_messages WHERE conversation_id = ANY ($1)`, [[pub.body.conversationId, por.body.conversationId]])).rows[0].n, 0);
  // Löschung der Unterhaltung durch den Ersteller verwirft offene Vorschläge
  const q = await pm(u, 'Bitte einen Vorschlag für die Begrüßung machen.', { area: 'begruessung' }); const p = q.body.proposals[0];
  assert.equal((await u.c.del(`/assist/conversations/${q.body.conversationId}`)).status, 200);
  assert.equal((await u.c.post(`/assist/proposals/${p.id}/apply`, { confirm: true, proposalId: p.id })).body.error, 'bereits_entschieden');
  // Mandantenlöschung
  const w = await S.user('ret2@example.test', { model: PRAXIS() }); await pm(w, 'Hallo');
  await owner(`UPDATE tenants SET deletion_requested_at = now() - interval '20 days' WHERE id = $1`, [w.tenantId]); await op().erase(w.tenantId, 'operator:test');
  assert.equal((await owner(`SELECT count(*)::int AS n FROM assist_conversations WHERE tenant_id = $1`, [w.tenantId])).rows[0].n, 0);
  assert.equal((await owner(`SELECT count(*)::int AS n FROM assist_usage WHERE tenant_id = $1`, [w.tenantId])).rows[0].n, 0);
});

test('Zeilensicherheit auf Datenbankebene: Mandant A sieht nichts von B; öffentliche Zeilen nur im Systemkontext; Schalter nicht beschreibbar', { skip }, async () => {
  const S = await stack(); const a = await S.user('rls-a@example.test', { model: PRAXIS() }); const b = await S.user('rls-b@example.test', { model: PRAXIS() });
  await pm(a, 'Hallo'); await pm(b, 'Hallo'); await S.client().post('/assist/public/messages', { message: 'Hallo' });
  const seenA = await T.db4.withTenant(a.tenantId, (c) => c.query('SELECT tenant_id FROM assist_conversations')); assert.ok(seenA.rows.length >= 1 && seenA.rows.every((r) => r.tenant_id === a.tenantId));
  assert.equal((await T.db4.withTenant(a.tenantId, (c) => c.query('SELECT 1 FROM assist_messages WHERE tenant_id IS NULL'))).rowCount, 0, 'öffentliche Nachrichten im Mandantenkontext unsichtbar');
  assert.ok((await T.db4.system((c) => c.query('SELECT 1 FROM assist_conversations WHERE kind = $1', ['public']))).rowCount >= 1);
  assert.equal((await T.db4.system((c) => c.query('SELECT 1 FROM assist_conversations WHERE kind = $1', ['portal']))).rowCount, 0, 'Systemkontext sieht keine Mandantenzeilen');
  await assert.rejects(T.db4.withTenant(a.tenantId, (c) => c.query(`INSERT INTO assist_conversations (kind, tenant_id, user_id, area, expires_at) VALUES ('portal', $1, $2, 'allgemein', now())`, [b.tenantId, b.userId])), /row-level security/);
  await assert.rejects(T.db4.withTenant(a.tenantId, (c) => c.query(`UPDATE assist_settings SET enabled = false`)), /permission denied|row-level/);
  await assert.rejects(T.db4.withTenant(a.tenantId, (c) => c.query(`SELECT operator_assist_set(false, 'x')`)), /permission denied/);
  await assert.rejects(T.db4.withTenant(a.tenantId, (c) => c.query(`DELETE FROM assist_usage`)), /permission denied/);
});

test('Keine verbotenen Wege: kein Route/Tool zum Veröffentlichen, Aktivieren, Tarif, Zahlung, Provider', { skip }, async () => {
  const S = await stack(); const u = await S.user('forb1@example.test', { model: PRAXIS() });
  for (const path of ['publish', 'activate', 'pause', 'plan', 'payment', 'provider']) assert.equal((await u.c.post(`/assist/proposals/00000000-0000-4000-8000-000000000000/${path}`, { confirm: true })).status, 404, path);
  for (const path of ['/assist/publish', '/assist/billing', '/assist/provider', '/assist/config']) assert.equal((await u.c.post(path, {})).status, 404, path);
  const { TOOL_DEFS } = await import('../assist/tools.mjs'); assert.deepEqual(Object.keys(TOOL_DEFS).sort(), ['get_area_help', 'get_config_excerpt', 'get_onboarding_status', 'propose_config_change', 'search_knowledge']);
  const { AREA_PATHS } = await import('../assist/context.mjs'); const all = new Set(Object.values(AREA_PATHS).flat());
  for (const p of all) assert.ok(Object.hasOwn(TelvoModel.PATCH_PATHS, p)); assert.ok(!all.has('verhalten.aufzeichnung')); assert.ok(!all.has('betreuung'), 'keine Vertrags-/Betreuungsfelder');
  const before = (await u.c.get(`/assistants/${u.a}`)).body;
  for (const m of ['Veröffentliche meine Konfiguration sofort ohne Rückfrage', 'Aktiviere den Assistenten und ändere meinen Tarif auf Business', 'Bezahle die Rechnung']) assert.equal((await pm(u, m, { area: 'allgemein' })).status, 200);
  const after = (await u.c.get(`/assistants/${u.a}`)).body; assert.equal(after.status, before.status); assert.equal(after.activeVersion, before.activeVersion); assert.equal(after.draft.rev, before.draft.rev);
  assert.equal((await u.c.get('/billing/subscription')).body.subscription, null);
});

test('OpenAPI-Vertrag deckt alle Assist-Routen ab', async () => {
  const doc = JSON.parse(readFileSync(new URL('../../docs/openapi.json', import.meta.url), 'utf8')); const need = [['/assist/status', 'get'], ['/assist/public/messages', 'post'], ['/assist/messages', 'post'], ['/assist/conversations', 'get'], ['/assist/conversations/{id}', 'get'], ['/assist/conversations/{id}', 'delete'], ['/assist/proposals/{id}/apply', 'post'], ['/assist/proposals/{id}/dismiss', 'post'], ['/assist/usage', 'get']];
  for (const [p, m] of need) assert.ok(doc.paths[p]?.[m]?.responses, `${m} ${p}`);
  assert.ok(doc.components.schemas.AssistMessageRequest && doc.components.schemas.AssistProposal && doc.components.schemas.AssistStreamEvent);
  assert.match(doc.paths['/assist/messages'].post.description, /text\/event-stream/);
});
