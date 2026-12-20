/* Provisionierung: von „eingereicht“ bis „aktiv“ als nachvollziehbarer Zustandsautomat (Tabelle provisioning_jobs, erzwungen durch Datenbank-Trigger).
     submitted → validating → provisioning → testing → awaiting_approval → activating → active
   Nebenzustände: blocked (externe Voraussetzung fehlt, wird automatisch erneut geprüft), failed (nach Retries oder dauerhaftem Fehler; Wiederholung möglich),
   sandbox_complete (Freigabe im Simulationsmodus: es wird NICHTS aktiviert), canceled.
   Rollen: Dieser Worker läuft als telvo_app und führt nur bis „awaiting_approval“ (und die Kundenfreigabe) aus. Die echte Aktivierung führt – getrennt –
   der Betreiber-Worker über operator_activate_job() aus (Rolle telvo_operator; die Datenbank prüft Freigabe, Test, Rufnummer und Vertrag erneut).
   Schritte sind idempotent; Fehler werden mit exponentiellem Backoff wiederholt (max. 5 Versuche); Schritte haben ein Zeitlimit; Aufträge werden per Lease beansprucht. */
import { createHash } from 'node:crypto';
import { ApiError } from './identity.mjs';
import { validateModel, previewScript } from '../core/model.mjs';
import { DOC_LIMITS } from './documents.mjs';
import { buildInstructions } from '../voice/instructions.mjs';
import { TEMPLATES } from './notify.mjs';

export const STAGE_INFO = {
  submitted: ['Eingereicht', 'Ihre Einrichtung wurde eingereicht und wird gleich geprüft.'],
  validating: ['Konfiguration wird geprüft', 'Wir prüfen Ihre Angaben und Dokumente.'],
  provisioning: ['Assistent wird eingerichtet', 'Wissensbasis, Konfiguration und Rufnummer werden vorbereitet.'],
  testing: ['Automatischer Test', 'Der Assistent wird automatisch getestet.'],
  awaiting_approval: ['Bereit zur Prüfung und Freigabe', 'Bitte prüfen Sie das Testgespräch und geben Sie den Assistenten frei.'],
  activating: ['Aktivierung läuft', 'Sie haben freigegeben. Telvo schaltet den Assistenten jetzt live.'],
  active: ['Aktiv', 'Der Assistent ist live und nimmt Anrufe an.'],
  sandbox_complete: ['Testbetrieb abgeschlossen (nicht aktiv)', 'Die Einrichtung wurde im Testmodus abgeschlossen. Der Assistent ist NICHT aktiv; die Live-Schaltung erfordert einen eingerichteten Telefonieanbieter.'],
  failed: ['Einrichtung fehlgeschlagen', 'Die Einrichtung konnte nicht abgeschlossen werden. Sie können sie erneut starten oder Ihre Angaben anpassen.'],
  blocked: ['Wartet auf Voraussetzung', 'Eine externe Voraussetzung fehlt noch. Telvo wurde informiert; es geschieht nichts Weiteres, was Sie tun müssten.'],
  canceled: ['Abgebrochen', 'Die Einrichtung wurde abgebrochen.'],
};
const OPEN = ['submitted', 'validating', 'provisioning', 'testing', 'awaiting_approval', 'activating', 'blocked', 'failed'];
const STEP_TIMEOUT_MS = 15000, MAX_ATTEMPTS = 5, BLOCK_RECHECK_SEC = 300;
/** Feste Meldung der Fehler-Mail (identisch zur Vorlage in provisioner_notify, Migration 0010). */
export const FAILED_MESSAGE = 'Nach mehreren Versuchen konnte ein technischer Schritt nicht abgeschlossen werden.';
const backoffSec = (attempts) => Math.min(30 * 2 ** attempts, 900);

/** Teilt Text an Absatz-/Satzgrenzen in Abschnitte (<= size Zeichen, höchstens max Stück). */
export function splitChunks(text, size, max) {
  const items = []; let i = 0; const n = text.length;
  while (i < n && items.length < max) {
    let e = Math.min(n, i + size);
    if (e < n) { const win = text.slice(i + Math.floor(size * 0.6), e); const k = Math.max(win.lastIndexOf('\n\n'), win.lastIndexOf('\n'), win.lastIndexOf('. ')); if (k >= 0) e = i + Math.floor(size * 0.6) + k + 1; }
    const piece = text.slice(i, e).trim(); if (piece) items.push(piece); i = e;
  }
  return { items, truncated: text.slice(i).trim().length > 0 };
}

export function createProvisioning({ db, operatorDb = null, provisionerDb = null, config, telephony, notify, audit, logger = { info() {}, warn() {}, error() {} }, assistants }) {
  const T = (tid, fn) => db.withTenant(tid, fn);
  /** Worker-Verbindung: eigene Rolle telvo_provisioner (Produktion). Ohne sie (nur Entwicklung bzw. dokumentierte Ausnahme) nutzt der Worker die App-Verbindung. */
  const wdb = provisionerDb || db;
  const W = (tid, fn) => wdb.withTenant(tid, fn);
  const sha = (o) => createHash('sha256').update(typeof o === 'string' ? o : JSON.stringify(o)).digest('hex');
  const ev = (c, job, level, code, message, stage = job.stage) => c.query('INSERT INTO provisioning_events (tenant_id, job_id, stage, level, code, message) VALUES (app_tenant(), $1, $2, $3, $4, $5)', [job.id, stage, level, code || null, String(message).slice(0, 500)]);
  const jobView = (j, tests = []) => !j ? null : ({
    id: j.id, assistantId: j.assistant_id, configVersion: j.config_version, stage: j.stage, label: STAGE_INFO[j.stage][0], description: STAGE_INFO[j.stage][1],
    mode: j.mode, simulated: j.mode !== 'live', attempts: j.attempts, error: j.error_code ? { code: j.error_code, message: j.error_message } : null,
    telephony: j.telephony && Object.keys(j.telephony).length ? { provider: j.telephony.provider, sandbox: Boolean(j.telephony.sandbox), variant: j.telephony.variant, didE164: j.telephony.didE164 || null, forwardingTarget: j.telephony.forwardingTarget || null, note: j.telephony.note || '' } : null,
    approvedAt: j.approved_at, createdAt: j.created_at, updatedAt: j.updated_at, finishedAt: j.finished_at,
    tests: tests.map((t) => ({ id: t.id, kind: t.kind, ok: t.ok, simulated: t.simulated, summary: t.summary, text: testText(t.summary), createdAt: t.created_at })),
  });
  const openJob = async (c, assistantId, lock = false) => (await c.query(`SELECT * FROM provisioning_jobs WHERE assistant_id = $1 AND stage = ANY($2)${lock ? ' FOR UPDATE' : ''}`, [assistantId, OPEN])).rows[0];
  const mustAssistant = async (c, id, lock = false) => { const a = (await c.query(`SELECT * FROM assistants WHERE id = $1${lock ? ' FOR UPDATE' : ''}`, [id])).rows[0]; if (!a) throw new ApiError(404, 'nicht_gefunden', 'Assistent nicht gefunden.'); return a; };
  const requesterMail = async (userId) => userId ? (await db.system(async (c) => (await c.query('SELECT email FROM users WHERE id = $1', [userId])).rows[0]))?.email : null;
  /** Worker-Benachrichtigung (M6): mit eigener Rolle über provisioner_notify. Der Worker liefert NUR den Vorlagenschlüssel, den Assistentennamen (wird in der Datenbank bereinigt) und ein Simulations-Kennzeichen –
      Betreff und Text entstehen in der Datenbank aus festen Vorlagen; Empfänger = Auftraggeber des Auftrags im eigenen Mandantenkontext. Ein kompromittierter Worker kann so keine freien Texte/Links versenden. */
  const wmail = async (j, template, data = {}) => {
    if (!provisionerDb) return mail(j, template, data);
    try { await W(j.tenant_id, (c) => c.query('SELECT provisioner_notify($1, $2, $3, $4, $5)', [j.id, template, String(data.assistant ?? '').slice(0, 200), Boolean(data.simulated), config.mailDriver])); }
    catch (e) { logger.warn({ msg: 'Benachrichtigung fehlgeschlagen', err: e.message }); }
  };
  const mail = async (j, template, data = {}, extra = {}) => { try { const to = await requesterMail(j.requested_by); if (to) await notify.send({ template, to, userId: j.requested_by, tenantId: j.tenant_id, data, ...extra }); } catch (e) { logger.warn({ msg: 'Benachrichtigung fehlgeschlagen', err: e.message }); } };

  /** Selbsttest: prüft, was ohne echten Anruf prüfbar ist. Kennzeichnet sich als Simulation (kein echter Anruf). */
  /** Lesbare Zusammenfassung eines Testergebnisses (jsonb → Text). */
  const testText = (s) => { if (!s || typeof s !== 'object') return typeof s === 'string' ? s : ''; const ch = Array.isArray(s.checks) ? s.checks : []; return [s.note, ch.length ? `${ch.filter((x) => x.ok).length} von ${ch.length} Prüfungen bestanden${ch.some((x) => !x.ok) ? ': ' + ch.filter((x) => !x.ok).map((x) => x.detail).join(' ') : '.'}` : ''].filter(Boolean).join(' '); };
  function selfTest(model, tenantName, snapshot, tele) {
    const checks = []; const add = (id, ok, detail) => checks.push({ id, ok: Boolean(ok), detail });
    const v = validateModel(model); add('konfiguration', v.ok, v.ok ? 'Alle Pflichtangaben sind vollständig.' : `${Object.keys(v.errors).length} Angaben fehlen.`);
    let ins = ''; try { ins = buildInstructions({ model, tenantName }); } catch { /* unten geprüft */ }
    add('anweisungen', ins.length > 200 && ins.length < 20000, `Gesprächsanweisungen erzeugt (${ins.length} Zeichen).`);
    add('ki_hinweis', /künstliche Intelligenz|KI/.test(ins), 'Der Assistent weist zu Beginn darauf hin, dass er eine KI ist.');
    const script = previewScript(model); add('beispielgespraech', Array.isArray(script) && script.length >= 2, `Beispielgespräch aus Ihren Angaben erzeugt (${script.length} Zeilen).`);
    add('uebergabe', Boolean(snapshot), 'Konfiguration für die Voice-Schicht übergabefähig (Prüfsumme gebildet).');
    add('telefonie', Boolean(tele), tele?.sandbox ? 'SIMULIERT: Telefonie im Sandbox-Modus (keine Rufnummer geschaltet).' : tele?.didE164 ? `Rufnummer ${tele.didE164} reserviert.` : 'Telefonie vorbereitet.');
    return { ok: checks.every((c) => c.ok), simulated: true, checks, note: 'Automatischer Selbsttest ohne echten Anruf.' };
  }

  async function validatingStep(c, j) {
    const cfg = (await c.query(`SELECT model FROM assistant_configs WHERE assistant_id = $1 AND version = $2 AND state IN ('veroeffentlicht','abgeloest')`, [j.assistant_id, j.config_version])).rows[0];
    if (!cfg) return permanent(c, j, 'konfiguration_fehlt', 'Die eingereichte Konfigurationsversion existiert nicht mehr. Bitte veröffentlichen Sie Ihre Konfiguration und starten Sie die Einrichtung erneut.');
    const v = validateModel(cfg.model);
    if (!v.ok) { await ev(c, j, 'error', 'validierung', `Konfiguration unvollständig: ${Object.values(v.errors).slice(0, 5).join(' · ')}`); return permanent(c, j, 'validierung', `Ihre Konfiguration ist nicht vollständig (${Object.keys(v.errors).length} Angaben). Bitte ergänzen, veröffentlichen und erneut einreichen.`); }
    const u = (await c.query('SELECT email_verified FROM provisioner_requester($1)', [j.id])).rows[0];   // ohne Zugriff auf die Tabelle users
    if (!u?.email_verified) return permanent(c, j, 'email_unbestaetigt', 'Die E-Mail-Adresse ist nicht bestätigt.');
    await c.query(`UPDATE provisioning_jobs SET stage = 'provisioning', resume_stage = NULL, attempts = 0, error_code = NULL, error_message = NULL, next_run_at = now() WHERE id = $1`, [j.id]);
    await ev(c, j, 'info', 'validiert', 'Konfiguration geprüft: vollständig.', 'validating');
  }
  async function permanent(c, j, code, message) {
    await c.query(`UPDATE provisioning_jobs SET stage = 'failed', error_code = $2, error_message = $3, locked_until = NULL WHERE id = $1`, [j.id, code, message.slice(0, 500)]);
    await ev(c, j, 'error', code, message, 'failed'); j.failed = true;
  }
  async function provisioningStep(c, j) {
    const cfg = (await c.query(`SELECT model FROM assistant_configs WHERE assistant_id = $1 AND version = $2`, [j.assistant_id, j.config_version])).rows[0];
    const tenantName = (await c.query('SELECT name FROM tenants')).rows[0].name;
    // 1) Dokumente → Wissensbasis (idempotent: je Dokument werden die Einträge ersetzt)
    const docs = (await c.query('SELECT id, filename, ext, content, status, extracted_text, note FROM assistant_documents WHERE assistant_id = $1 ORDER BY created_at FOR UPDATE', [j.assistant_id])).rows;   // Sperre: parallel gelöschte Dokumente hinterlassen keine verwaisten Abschnitte (N6)
    let chunks = 0, withText = 0;
    for (const d of docs) {
      await c.query('DELETE FROM knowledge_items WHERE kind = $1', [`dokument:${d.id}`]);   // idempotent: Einträge je Dokument ersetzen
      const text = d.extracted_text;
      if (!text) { // Scan, fehlgeschlagene oder fehlende Auslesung: Status und Hinweis bleiben ehrlich (vom Upload gesetzt); Altbestand ohne Auslesung wird markiert
        if (d.status === 'eingegangen') await c.query(`UPDATE assistant_documents SET status = 'ohne_textauszug', note = $2 WHERE id = $1`, [d.id, 'Aus dieser Datei konnte kein Text übernommen werden. Bitte laden Sie sie erneut hoch oder reichen Sie den Inhalt als TXT ein.']);
        continue;
      }
      const room = Math.min(DOC_LIMITS.maxChunksPerFile, DOC_LIMITS.maxChunksPerAssistant - chunks);
      const parts = splitChunks(text, DOC_LIMITS.chunkChars, Math.max(0, room));
      for (let i = 0; i < parts.items.length; i++) await c.query(`INSERT INTO knowledge_items (tenant_id, kind, title, body) VALUES (app_tenant(), $1, $2, $3)`, [`dokument:${d.id}`, `${d.filename} (Teil ${i + 1})`.slice(0, 300), parts.items[i]]);
      chunks += parts.items.length;
      const cut = parts.items.length === 0 ? 'Aus Platzgründen wurde dieses Dokument nicht in die Wissensbasis übernommen (Gesamtgrenze je Assistent erreicht).' : parts.truncated ? 'Nur der Anfang des Dokuments wurde übernommen (Längenbegrenzung der Wissensbasis).' : null;
      if (parts.items.length) withText++;
      await c.query(`UPDATE assistant_documents SET status = $2, text_chars = $3, note = $4 WHERE id = $1`, [d.id, parts.items.length ? 'verarbeitet' : 'ohne_textauszug', parts.items.reduce((n, x) => n + x.length, 0), cut ? `${cut}${d.note ? ' ' + d.note : ''}`.slice(0, 300) : d.note]);
    }
    // 2) Übergabe an die Voice-Schicht: Anweisungen bilden und Prüfsumme festhalten (die Konfiguration selbst wird erst bei der Aktivierung scharf geschaltet)
    const snapshot = sha({ model: cfg.model, instructions: buildInstructions({ model: cfg.model, tenantName }), docs: docs.map((d) => sha(d.content)) });
    // 3) Telefonie
    const nr = cfg.model.rufnummer || {};
    let prep;
    try { prep = await telephony.prepare({ variant: nr.variante === 'weiterleitung' ? 'weiterleitung' : 'neu', existingNumber: nr.bestehendeNummer, claim: async () => (await c.query('SELECT * FROM claim_pool_number()')).rows[0] }); }
    catch (e) {
      if (!e.blocked) throw e;
      await c.query(`UPDATE provisioning_jobs SET stage = 'blocked', resume_stage = 'provisioning', error_code = $2, error_message = $3, next_run_at = now() + $4 * interval '1 second', locked_until = NULL WHERE id = $1`, [j.id, e.code, e.message.slice(0, 500), BLOCK_RECHECK_SEC]);
      await ev(c, j, 'warn', e.code, e.message, 'blocked'); j.blocked = true; return;
    }
    await c.query(`UPDATE provisioning_jobs SET stage = 'testing', mode = $2, telephony = $3, voice_snapshot_sha256 = $4, attempts = 0, error_code = NULL, error_message = NULL, next_run_at = now() WHERE id = $1`, [j.id, prep.mode, JSON.stringify(prep.telephony), snapshot]);
    await ev(c, j, 'info', 'bereitgestellt', `Wissensbasis (${chunks} Abschnitte aus ${withText} von ${docs.length} Dokumenten) und Telefonie vorbereitet${prep.mode === 'sandbox' ? ' – SANDBOX: nichts wird geschaltet' : ''}.`, 'provisioning');
  }
  async function testingStep(c, j) {
    const cfg = (await c.query(`SELECT model FROM assistant_configs WHERE assistant_id = $1 AND version = $2`, [j.assistant_id, j.config_version])).rows[0];
    const tenantName = (await c.query('SELECT name FROM tenants')).rows[0].name;
    const r = selfTest(cfg.model, tenantName, j.voice_snapshot_sha256, j.telephony);
    await c.query('INSERT INTO provisioning_tests (tenant_id, job_id, kind, ok, simulated, summary) VALUES (app_tenant(), $1, $2, $3, true, $4)', [j.id, 'selbsttest', r.ok, JSON.stringify(r)]);
    if (!r.ok) return permanent(c, j, 'selbsttest', `Der automatische Test ist fehlgeschlagen: ${r.checks.filter((x) => !x.ok).map((x) => x.detail).join(' ')}`);
    await c.query(`UPDATE provisioning_jobs SET stage = 'awaiting_approval', locked_until = NULL, attempts = 0 WHERE id = $1`, [j.id]);
    await ev(c, j, 'info', 'test_bestanden', 'Automatischer Test bestanden. Bitte prüfen Sie das Testgespräch und geben Sie den Assistenten frei.', 'testing'); j.ready = true;
  }

  async function runStage(j, tid) {
    return W(tid, async (c) => {
      const cur = (await c.query('SELECT * FROM provisioning_jobs WHERE id = $1 FOR UPDATE', [j.job_id])).rows[0];
      if (!cur) return null;
      if (cur.stage === 'submitted') { await c.query(`UPDATE provisioning_jobs SET stage = 'validating', next_run_at = now() WHERE id = $1`, [cur.id]); await ev(c, cur, 'info', 'gestartet', 'Prüfung gestartet.', 'submitted'); }
      else if (cur.stage === 'validating') await validatingStep(c, cur);
      else if (cur.stage === 'provisioning') await provisioningStep(c, cur);
      else if (cur.stage === 'testing') await testingStep(c, cur);
      else if (cur.stage === 'blocked') {
        await c.query(`UPDATE provisioning_jobs SET stage = $2, next_run_at = now(), locked_until = NULL WHERE id = $1`, [cur.id, cur.resume_stage || 'validating']);
        await ev(c, cur, 'info', 'erneut_geprueft', 'Voraussetzung wird erneut geprüft.', 'blocked');
      }
      await c.query('UPDATE provisioning_jobs SET locked_until = NULL WHERE id = $1 AND locked_until IS NOT NULL', [cur.id]);
      return cur;
    });
  }
  const withTimeout = (p) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(Object.assign(new Error('Zeitüberschreitung'), { code: 'zeitueberschreitung' })), STEP_TIMEOUT_MS).unref())]);
  async function recordError(j, e) {
    logger.error({ msg: 'Provisionierungsschritt fehlgeschlagen', job: j.job_id, stage: j.stage, err: e.message });
    const failedNow = await W(j.tenant_id, async (c) => {
      const cur = (await c.query('SELECT * FROM provisioning_jobs WHERE id = $1 FOR UPDATE', [j.job_id])).rows[0]; if (!cur) return null;
      const attempts = cur.attempts + 1, last = attempts >= MAX_ATTEMPTS;
      await c.query(`UPDATE provisioning_jobs SET attempts = $2, error_code = $3, error_message = $4, locked_until = NULL, next_run_at = now() + $5 * interval '1 second', stage = $6 WHERE id = $1`,
        [cur.id, attempts, (e.code && String(e.code).length < 60 ? String(e.code) : 'schritt_fehlgeschlagen'), 'Ein technischer Fehler ist aufgetreten. Der Schritt wird automatisch wiederholt.'.slice(0, 500), backoffSec(attempts), last ? 'failed' : cur.stage]);
      await ev(c, cur, 'error', 'technischer_fehler', last ? 'Nach mehreren Versuchen nicht abgeschlossen. Bitte erneut starten; wenn der Fehler bleibt, meldet sich Telvo.' : `Technischer Fehler, neuer Versuch (${attempts}/${MAX_ATTEMPTS}).`);
      return last ? cur : null;
    }).catch((err) => { logger.error({ msg: 'Fehlerprotokoll fehlgeschlagen', err: err.message }); return null; });
    if (failedNow) await wmail(failedNow, 'onboarding_failed', { message: FAILED_MESSAGE });
  }

  /** Ein Durchlauf des Kunden-/App-Workers: beansprucht Aufträge und führt je einen Schritt aus. */
  async function tick(max = 25) {
    let n = 0;
    for (; n < max; n++) {
      const j = (await wdb.system(async (c) => (await c.query('SELECT * FROM claim_provisioning_job()')).rows[0]));
      if (!j) break;
      try {
        const cur = await withTimeout(runStage(j, j.tenant_id));
        if (cur) { const fresh = await W(j.tenant_id, async (c) => (await c.query('SELECT * FROM provisioning_jobs WHERE id = $1', [j.job_id])).rows[0]);
          if (fresh?.stage === 'awaiting_approval' && cur.stage === 'testing') await wmail(fresh, 'onboarding_ready', { assistant: await assistantName(j.tenant_id, fresh.assistant_id), simulated: fresh.mode !== 'live' });
          if (fresh?.stage === 'blocked' && cur.stage !== 'blocked') await mail(fresh, 'onboarding_blocked', { assistant: await assistantName(j.tenant_id, fresh.assistant_id), message: fresh.error_message || '', portal: notify.links.portal('einrichtung') }, { idempotencyKey: `onb-blocked:${fresh.id}:${fresh.error_code || ''}` });   // höchstens eine Mail je Auftrag und Ursache
          if (fresh?.stage === 'failed' && cur.stage !== 'failed') await wmail(fresh, 'onboarding_failed', { message: FAILED_MESSAGE }); }
      } catch (e) { await recordError(j, e); }
    }
    return { processed: n };
  }
  const assistantName = (tid, aid) => W(tid, async (c) => (await c.query('SELECT name FROM assistants WHERE id = $1', [aid])).rows[0]?.name || 'Ihr Assistent');

  /** Betreiber-Worker: schaltet freigegebene Live-Aufträge über die Datenbankfunktion scharf. Nur mit Betreiber-Verbindung. */
  async function activationTick(max = 10) {
    if (!operatorDb) return { processed: 0, disabled: true };
    let n = 0;
    for (; n < max; n++) {
      const j = (await operatorDb.system(async (c) => (await c.query('SELECT * FROM claim_activation_job()')).rows[0]));
      if (!j) break;
      try {
        await operatorDb.system((c) => c.query('SELECT operator_activate_job($1, $2)', [j.job_id, 'worker:provisioner']));
        const row = await W(j.tenant_id, async (c) => (await c.query('SELECT * FROM provisioning_jobs WHERE id = $1', [j.job_id])).rows[0]);
        await wmail(row, 'assistant_activated', { assistant: await assistantName(j.tenant_id, j.assistant_id) });
      } catch (e) {
        const wait = e.code === 'TV003';   // Vertrag fehlt / noch nicht bestätigt: kein Fehlschlag, der Auftrag wartet sichtbar
        const msg = wait ? `Wartet auf den Vertrag: ${e.message}.` : e.code === 'TV001' ? e.message : 'Technischer Fehler bei der Aktivierung.';
        await operatorDb.system((c) => c.query('SELECT operator_job_fail($1, $2, $3, $4)', [j.job_id, wait ? 'wartet_auf_vertrag' : e.code === 'TV001' ? 'voraussetzung' : 'aktivierung', msg, 'worker:provisioner'])).catch(() => {});
      }
    }
    return { processed: n };
  }

  /** Wartung (Worker): abgelaufene technische Daten (Übergabe-Token, Bot-Token, verwaiste Abschnitte) alle 5 Min. über die Worker-Rolle;
      Aufbewahrungsfristen (operator_purge_expired) höchstens alle 6 Stunden – nur mit Betreiberverbindung. Fehler stoppen den Worker nie. */
  const last = { house: 0, purge: 0 };
  async function maintenanceTick(now = Date.now()) {
    const out = {};
    if (now - last.house >= 300e3) {
      last.house = now;
      try { out.housekeeping = (await wdb.system((c) => c.query('SELECT housekeeping_expired() AS r'))).rows[0].r; out.plattform = (await wdb.system((c) => c.query('SELECT platform_housekeeping() AS r'))).rows[0].r; } catch (e) { logger.error({ msg: 'Bereinigung fehlgeschlagen', err: e.message }); }
    }
    if (operatorDb && now - last.purge >= 6 * 3600e3) {
      last.purge = now;
      try { out.purge = (await operatorDb.system((c) => c.query('SELECT operator_purge_expired($1) AS r', ['worker:provisioner']))).rows[0].r; } catch (e) { logger.error({ msg: 'Aufbewahrungsbereinigung fehlgeschlagen', err: e.message }); }
    }
    return out;
  }

  return {
    tick, activationTick, maintenanceTick, selfTest, jobView,

    /** Kunde reicht die veröffentlichte Konfiguration zur Einrichtung ein (idempotent). */
    async submit(tenantId, assistantId, userId, ctx) {
      const r = await assistants.readiness(tenantId, assistantId, ctx);
      if (!r.ready) throw new ApiError(409, 'nicht_bereit', 'Die Einrichtung kann noch nicht gestartet werden.', { gates: r.gates });
      return T(tenantId, async (c) => {
        const a = await mustAssistant(c, assistantId, true);
        if (a.status === 'aktiv' || a.status === 'pausiert') throw new ApiError(409, 'bereits', 'Der Assistent ist bereits aktiviert.');
        const open = await openJob(c, assistantId, true);
        if (open && open.config_version === a.active_version) return { job: jobView(open), existing: true };
        if (open) await c.query('SELECT cancel_provisioning($1, $2, $3, $4)', [tenantId, open.id, `user:${userId}`, 'Durch neue Einreichung ersetzt.']);
        if (a.status !== 'bereit' && !open) throw new ApiError(409, 'zustand', 'Bitte veröffentlichen Sie zuerst Ihre Konfiguration.');
        await c.query(`INSERT INTO activation_requests (tenant_id, assistant_id, config_version, requested_by) VALUES (app_tenant(), $1, $2, $3)`, [assistantId, a.active_version, userId]);
        await c.query(`UPDATE assistants SET status = 'aktivierung_angefragt', updated_at = now() WHERE id = $1`, [assistantId]);
        const j = (await c.query(`INSERT INTO provisioning_jobs (tenant_id, assistant_id, config_version, requested_by) VALUES (app_tenant(), $1, $2, $3) RETURNING *`, [assistantId, a.active_version, userId])).rows[0];
        await ev(c, j, 'info', 'eingereicht', 'Einrichtung eingereicht.');
        await c.query(`INSERT INTO audit_log (tenant_id, actor, action, detail) VALUES (app_tenant(), $1, 'einrichtung.eingereicht', $2)`, [`user:${userId}`, JSON.stringify({ assistant: assistantId, version: a.active_version, job: j.id })]);
        return { job: jobView(j), existing: false, assistantName: a.name };
      });
    },

    /** Gesamtstatus der Einrichtung für das Portal (Checkliste, Auftrag, Verlauf, Tests, Dokumente). */
    async status(tenantId, assistantId, ctx) {
      const base = await T(tenantId, async (c) => {
        const a = await mustAssistant(c, assistantId);
        const job = (await c.query('SELECT * FROM provisioning_jobs WHERE assistant_id = $1 ORDER BY created_at DESC LIMIT 1', [assistantId])).rows[0];
        const tests = job ? (await c.query('SELECT * FROM provisioning_tests WHERE job_id = $1 ORDER BY created_at', [job.id])).rows : [];
        const events = job ? (await c.query('SELECT at, stage, level, code, message FROM provisioning_events WHERE job_id = $1 ORDER BY id DESC LIMIT 50', [job.id])).rows : [];
        const docs = (await c.query('SELECT id, filename, ext, size_bytes, status, text_chars, note, created_at FROM assistant_documents WHERE assistant_id = $1 ORDER BY created_at', [assistantId])).rows;
        const sub = (await c.query('SELECT status, simulated, provider, plan_id, billing_interval FROM subscriptions')).rows[0];
        const draft = (await c.query(`SELECT 1 FROM assistant_configs WHERE assistant_id = $1 AND state = 'draft'`, [assistantId])).rows[0];
        return { a, job, tests, events, docs, sub, draft };
      });
      const { a, job, tests, events, docs, sub } = base;
      const gates = (await assistants.readiness(tenantId, assistantId, ctx)).gates;
      const g = (id) => gates.find((x) => x.id === id)?.ok;
      const live = Boolean(job && job.mode === 'live');
      const stageDone = (s) => job && ['awaiting_approval', 'activating', 'active', 'sandbox_complete'].includes(job.stage) && ['testing', 'awaiting_approval'].includes(s) || false;
      const submitted = Boolean(job && !['canceled'].includes(job.stage));
      const steps = [
        { id: 'konto', label: 'Konto angelegt', state: 'done' },
        { id: 'email', label: 'E-Mail-Adresse bestätigen', state: g('email') ? 'done' : 'todo', hint: 'Bestätigen Sie den Link in der Registrierungs-E-Mail.', href: '#/account' },
        { id: 'tarif', label: 'Tarif wählen', state: g('tarif') ? 'done' : 'todo', hint: sub ? `Gewählt: ${sub.plan_id} (${sub.billing_interval === 'yearly' ? 'jährlich' : 'monatlich'}).` : 'Wählen Sie Ihren Tarif. Die Zahlung ist erst für die Live-Schaltung nötig.', href: '#/plan' },
        { id: 'konfiguration', label: 'Assistent konfigurieren und veröffentlichen', state: g('konfiguration') ? 'done' : 'todo', hint: base.draft ? 'Es gibt ungeveröffentlichte Änderungen.' : 'Name, Leistungen, Öffnungszeiten, Verhalten, Weiterleitung.', href: '#/assistant' },
        { id: 'dokumente', label: 'Dokumente hochladen (optional)', state: docs.length ? 'done' : 'optional', hint: `${docs.length} Dokument${docs.length === 1 ? '' : 'e'} hochgeladen${docs.some((x) => ['ohne_textauszug', 'extraktion_fehlgeschlagen'].includes(x.status)) ? `; bei ${docs.filter((x) => ['ohne_textauszug', 'extraktion_fehlgeschlagen'].includes(x.status)).length} konnte kein Text gelesen werden (Details unter Dokumente)` : ''}.`, href: '#/einrichtung' },
        { id: 'rufnummer', label: 'Rufnummer-Wunsch angeben', state: g('rufnummer') ? 'done' : 'todo', hint: 'Neue Nummer oder Weiterleitung Ihrer bestehenden Nummer.', href: '#/assistant' },
        { id: 'einreichen', label: 'Einrichtung starten', state: submitted ? 'done' : (r2(gates) ? 'current' : 'todo'), hint: 'Prüft und provisioniert Ihren Assistenten automatisch.' },
        { id: 'pruefung', label: 'Automatische Prüfung und Test', state: !job || job.stage === 'canceled' ? 'todo' : ['failed'].includes(job.stage) ? 'blocked' : job.stage === 'blocked' ? 'blocked' : stageDone('testing') ? 'done' : 'current', hint: job ? STAGE_INFO[job.stage][1] : '' },
        { id: 'freigabe', label: 'Testgespräch prüfen und freigeben', state: job?.approved_at ? 'done' : job?.stage === 'awaiting_approval' ? 'current' : 'todo', hint: 'Ihre ausdrückliche Freigabe ist erforderlich.' },
        { id: 'aktiv', label: 'Aktivierung', state: a.status === 'aktiv' ? 'done' : job?.stage === 'activating' ? 'current' : job?.stage === 'sandbox_complete' ? 'blocked' : 'todo', hint: job?.stage === 'sandbox_complete' ? STAGE_INFO.sandbox_complete[1] : 'Der Assistent nimmt erst nach der Aktivierung Anrufe an.' },
      ];
      const nextStep = steps.find((s) => s.state === 'current' || s.state === 'todo');
      const liveGates = [
        { id: 'vertrag', label: 'Tarif bezahlt/bestätigt (echter Vertrag)', ok: Boolean(sub && sub.status === 'aktiv' && !sub.simulated && ['checkout', 'manuell'].includes(sub.provider)), hint: sub?.simulated ? 'Der Tarif wurde nur im Testmodus gebucht.' : 'Für die Live-Schaltung ist ein aktiver Vertrag nötig.' },
        { id: 'telefonie', label: 'Telefonieanbieter und Rufnummer (live)', ok: live, hint: telephony.capabilities().note },
        { id: 'test', label: 'Test bestanden', ok: tests.some((t) => t.ok), hint: '' },
        { id: 'freigabe', label: 'Kundenfreigabe erteilt', ok: Boolean(job?.approved_at), hint: '' },
      ];
      return {
        assistant: { id: a.id, name: a.name, status: a.status, activeVersion: a.active_version },
        steps, next: nextStep?.id || null, job: jobView(job, tests), history: events.map((e) => ({ at: e.at, stage: e.stage, level: e.level, code: e.code, message: e.message })),
        documents: docs.map((d) => ({ id: d.id, filename: d.filename, ext: d.ext, sizeBytes: d.size_bytes, status: d.status, textChars: d.text_chars, note: d.note, createdAt: d.created_at })),
        liveGates, telephony: telephony.capabilities(),
        canSubmit: r2(gates) && !(job && OPEN.includes(job.stage)) && !['aktiv', 'pausiert'].includes(a.status), gates,
      };
    },

    /** Simuliertes Testgespräch (Textsimulation aus der Konfiguration; kein echter Anruf, keine KI-Antwort, keine Kosten). */
    async simulatedTest(tenantId, assistantId) {
      return T(tenantId, async (c) => {
        const a = await mustAssistant(c, assistantId); const job = await openJob(c, assistantId, true);
        if (!job || !['awaiting_approval', 'testing'].includes(job.stage)) throw new ApiError(409, 'zustand', 'Ein Testgespräch ist erst nach der automatischen Prüfung möglich.');
        const n = Number((await c.query(`SELECT count(*) AS n FROM provisioning_tests WHERE job_id = $1 AND kind = 'testgespraech_simuliert'`, [job.id])).rows[0].n);
        if (n >= 20) throw new ApiError(429, 'limit', 'Zu viele Testgespräche für diese Einrichtung.');
        const cfg = (await c.query('SELECT model FROM assistant_configs WHERE assistant_id = $1 AND version = $2', [assistantId, job.config_version])).rows[0];
        const script = previewScript(cfg.model);
        await c.query(`INSERT INTO provisioning_tests (tenant_id, job_id, kind, ok, simulated, summary) VALUES (app_tenant(), $1, 'testgespraech_simuliert', true, true, $2)`, [job.id, JSON.stringify({ note: 'Textsimulation – kein echter Anruf.', lines: script.length })]);
        void a; return { simulated: true, note: 'Simulation aus Ihren Angaben. Keine echte KI-Antwort, keine Sprachausgabe, kein echter Anruf.', script };
      });
    },

    /** Ausdrückliche Kundenfreigabe. Live → „activating“ (Betreiber-Worker schaltet scharf); Sandbox → „sandbox_complete“ (nichts wird aktiv). */
    async approve(tenantId, assistantId, userId) {
      const out = await T(tenantId, async (c) => {
        const a = await mustAssistant(c, assistantId, true); const job = await openJob(c, assistantId, true);
        if (!job || job.stage !== 'awaiting_approval') throw new ApiError(409, 'zustand', 'Es liegt keine Einrichtung zur Freigabe vor.');
        if (job.config_version !== a.active_version) throw new ApiError(409, 'veraltet', 'Die Konfiguration wurde seit dem Test geändert. Bitte starten Sie die Einrichtung erneut.');
        if (!(await c.query('SELECT 1 FROM provisioning_tests WHERE job_id = $1 AND ok LIMIT 1', [job.id])).rows[0]) throw new ApiError(409, 'kein_test', 'Es gibt noch keinen bestandenen Test.');
        const live = job.mode === 'live';
        await c.query('SELECT approve_provisioning($1, $2)', [job.id, userId]);   // einziger Weg zur Freigabe: die Datenbank prüft Mandant, Rolle, Version und Test erneut
        await ev(c, job, 'info', 'freigegeben', live ? 'Freigabe erteilt. Die Aktivierung wird ausgeführt, sobald alle Live-Voraussetzungen erfüllt sind.' : 'Freigabe erteilt – SANDBOX: Der Assistent wird nicht aktiviert.', 'awaiting_approval');
        await c.query(`INSERT INTO audit_log (tenant_id, actor, action, detail) VALUES (app_tenant(), $1, 'einrichtung.freigegeben', $2)`, [`user:${userId}`, JSON.stringify({ assistant: assistantId, version: job.config_version, job: job.id, mode: job.mode })]);
        return { live, job: jobView((await c.query('SELECT * FROM provisioning_jobs WHERE id = $1', [job.id])).rows[0]), requestedBy: job.requested_by, name: a.name };
      });
      if (!out.live) await mail({ id: null, requested_by: userId, tenant_id: tenantId }, 'onboarding_sandbox_done', { assistant: out.name });
      return { job: out.job };
    },

    async retry(tenantId, assistantId, userId) {
      return T(tenantId, async (c) => {
        const job = await openJob(c, assistantId, true);
        if (!job || job.stage !== 'failed') throw new ApiError(409, 'zustand', 'Nur eine fehlgeschlagene Einrichtung kann erneut gestartet werden.');
        await c.query(`UPDATE provisioning_jobs SET stage = 'submitted', attempts = 0, error_code = NULL, error_message = NULL, next_run_at = now(), locked_until = NULL WHERE id = $1`, [job.id]);
        await ev(c, job, 'info', 'wiederholt', 'Einrichtung erneut gestartet.', 'failed');
        await c.query(`INSERT INTO audit_log (tenant_id, actor, action, detail) VALUES (app_tenant(), $1, 'einrichtung.wiederholt', $2)`, [`user:${userId}`, JSON.stringify({ job: job.id })]);
        return { ok: true };
      });
    },

    async cancel(tenantId, assistantId, userId) {
      return T(tenantId, async (c) => {
        const job = await openJob(c, assistantId, true);
        if (!job) throw new ApiError(409, 'zustand', 'Es gibt keine laufende Einrichtung.');
        await c.query('SELECT cancel_provisioning($1, $2, $3, $4)', [tenantId, job.id, `user:${userId}`, 'Vom Kunden abgebrochen.']);
        return { ok: true };
      });
    },
  };
}
function r2(gates) { return gates.every((g) => g.ok); }
