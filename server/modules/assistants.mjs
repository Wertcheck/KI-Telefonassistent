/* Assistenten und versionierte Konfiguration (Entwurf → Prüfung → Veröffentlichung → Rollback).
   Regeln: Der Mandant kommt immer aus der Sitzung (tenantId-Parameter), nie aus der Anfrage. Jede Veröffentlichung ist eine neue, unveränderliche Version;
   Rollback veröffentlicht eine ältere Version als NEUE Version. Anrufe binden die beim Annehmen aktive Version (calls.config_version, siehe Voice-Schicht). */
import { ApiError } from './identity.mjs';
import { normalizeModel, validateModel, previewScript } from '../core/model.mjs';

const MAX_ASSISTANTS = 3;
const MAX_MODEL_BYTES = 200_000;

export function createAssistants({ db, audit }) {
  const T = (tenantId, fn) => db.withTenant(tenantId, fn);
  const view = (r) => ({ id: r.id, name: r.name, status: r.status, activeVersion: r.active_version, createdAt: r.created_at, updatedAt: r.updated_at });
  async function mustGet(c, id, lock = false) {
    const a = (await c.query(`SELECT * FROM assistants WHERE id = $1${lock ? ' FOR UPDATE' : ''}`, [id])).rows[0];   // RLS: fremde Mandanten sind unsichtbar
    if (!a) throw new ApiError(404, 'nicht_gefunden', 'Assistent nicht gefunden.');
    return a;
  }
  const cfgView = (r) => r && ({ version: r.version, state: r.state, rev: r.rev, note: r.note, model: r.model, createdAt: r.created_at, updatedAt: r.updated_at, publishedAt: r.published_at });
  const syncVoice = (c, model) => c.query(`INSERT INTO tenant_config (tenant_id, version, model) SELECT app_tenant(), coalesce(max(version),0)+1, $1 FROM tenant_config`, [JSON.stringify(model)]);
  /** Mandantenstatus für die Voice-Schicht (resolve_route prüft tenants.status): aktiv, sobald ein Assistent aktiv ist; pausiert, wenn nur pausierte existieren. */
  const syncTenantStatus = (c) => c.query(`UPDATE tenants SET status = CASE WHEN EXISTS (SELECT 1 FROM assistants WHERE status = 'aktiv') THEN 'aktiv' WHEN EXISTS (SELECT 1 FROM assistants WHERE status = 'pausiert') THEN 'pausiert' ELSE 'entwurf' END WHERE id = app_tenant()`);
  const checkModel = (model) => {
    if (!model || typeof model !== 'object' || Array.isArray(model)) throw new ApiError(422, 'validierung', 'Die Konfiguration muss ein Objekt sein.');
    if (JSON.stringify(model).length > MAX_MODEL_BYTES) throw new ApiError(413, 'zu_gross', 'Die Konfiguration ist zu groß.');
  };

  return {
    async list(tenantId) { return T(tenantId, async (c) => (await c.query('SELECT * FROM assistants ORDER BY created_at')).rows.map(view)); },

    async create(tenantId, userId, { name }) {
      return T(tenantId, async (c) => {
        const n = Number((await c.query('SELECT count(*) AS n FROM assistants')).rows[0].n);
        if (n >= MAX_ASSISTANTS) throw new ApiError(409, 'limit', `Es sind höchstens ${MAX_ASSISTANTS} Assistenten je Konto möglich.`);
        const a = (await c.query('INSERT INTO assistants (tenant_id, name) VALUES (app_tenant(), $1) RETURNING *', [String(name || 'Neuer Assistent').slice(0, 120)])).rows[0];
        const t = (await c.query('SELECT name FROM tenants')).rows[0];
        const model = normalizeModel({ unternehmen: { name: t.name } });
        await c.query(`INSERT INTO assistant_configs (assistant_id, tenant_id, version, state, model, created_by) VALUES ($1, app_tenant(), 1, 'draft', $2, $3)`, [a.id, JSON.stringify(model), userId]);
        return view(a);
      });
    },

    async get(tenantId, id) {
      return T(tenantId, async (c) => {
        const a = await mustGet(c, id);
        const rows = (await c.query(`SELECT * FROM assistant_configs WHERE assistant_id = $1 AND (state = 'draft' OR version = $2)`, [id, a.active_version])).rows;
        return { ...view(a), draft: cfgView(rows.find((r) => r.state === 'draft')) || null, active: cfgView(rows.find((r) => r.version === a.active_version && r.state !== 'draft')) || null };
      });
    },

    async rename(tenantId, id, name) {
      return T(tenantId, async (c) => { await mustGet(c, id); await c.query('UPDATE assistants SET name = $2, updated_at = now() WHERE id = $1', [id, String(name || '').slice(0, 120) || 'Mein Telefonassistent']); return { ok: true }; });
    },

    /** Entwurf speichern. `ifMatch` = rev des Entwurfs, den der Client geladen hat (optimistisches Sperren). Ohne Entwurf wird aus der aktiven Version ein neuer angelegt. */
    async saveDraft(tenantId, id, userId, model, ifMatch) {
      checkModel(model);
      return T(tenantId, async (c) => {
        const a = await mustGet(c, id, true); const m = normalizeModel(model);
        let d = (await c.query(`SELECT * FROM assistant_configs WHERE assistant_id = $1 AND state = 'draft' FOR UPDATE`, [id])).rows[0];
        if (!d) {
          const next = Number((await c.query('SELECT coalesce(max(version),0)+1 AS v FROM assistant_configs WHERE assistant_id = $1', [id])).rows[0].v);
          d = (await c.query(`INSERT INTO assistant_configs (assistant_id, tenant_id, version, state, model, created_by) VALUES ($1, app_tenant(), $2, 'draft', $3, $4) RETURNING *`, [id, next, JSON.stringify(m), userId])).rows[0];
        } else {
          if (ifMatch === undefined || ifMatch === null) throw new ApiError(428, 'if_match_fehlt', 'Bitte die geladene Entwurfs-Revision (If-Match) mitsenden.');
          if (Number(ifMatch) !== d.rev) throw new ApiError(412, 'konflikt', 'Der Entwurf wurde zwischenzeitlich geändert. Bitte neu laden.', { current: cfgView(d) });
          d = (await c.query(`UPDATE assistant_configs SET model = $3, rev = rev + 1, updated_at = now() WHERE assistant_id = $1 AND version = $2 RETURNING *`, [id, d.version, JSON.stringify(m)])).rows[0];
        }
        await c.query('UPDATE assistants SET updated_at = now() WHERE id = $1', [id]);
        return { assistantId: a.id, draft: cfgView(d), validation: validateModel(m).errors };
      });
    },

    validate(model) { checkModel(model); const r = validateModel(model); return { ok: r.ok, errors: r.errors }; },

    async preview(tenantId, id) {
      return T(tenantId, async (c) => {
        await mustGet(c, id);
        const d = (await c.query(`SELECT model FROM assistant_configs WHERE assistant_id = $1 ORDER BY (state = 'draft') DESC, version DESC LIMIT 1`, [id])).rows[0];
        return { script: previewScript(d.model) };
      });
    },

    async publish(tenantId, id, userId, { note } = {}) {
      return T(tenantId, async (c) => {
        const a = await mustGet(c, id, true);
        const d = (await c.query(`SELECT * FROM assistant_configs WHERE assistant_id = $1 AND state = 'draft' FOR UPDATE`, [id])).rows[0];
        if (!d) throw new ApiError(409, 'kein_entwurf', 'Es gibt keine ungespeicherten Änderungen zum Veröffentlichen.');
        const v = validateModel(d.model);
        if (!v.ok) throw new ApiError(422, 'validierung', 'Die Konfiguration ist noch nicht vollständig.', { errors: v.errors });
        await c.query(`UPDATE assistant_configs SET state = 'abgeloest' WHERE assistant_id = $1 AND state = 'veroeffentlicht'`, [id]);
        await c.query(`UPDATE assistant_configs SET state = 'veroeffentlicht', model = $3, published_at = now(), note = $4, rev = rev + 1, updated_at = now() WHERE assistant_id = $1 AND version = $2`,
          [id, d.version, JSON.stringify(v.model), note ? String(note).slice(0, 300) : null]);
        const status = a.status === 'entwurf' ? 'bereit' : a.status;
        await c.query('UPDATE assistants SET active_version = $2, status = $3, updated_at = now() WHERE id = $1', [id, d.version, status]);
        // Brücke zur Voice-Schicht (liest tenant_config): NUR für bereits aktivierte Assistenten. Vor der Aktivierung hat eine Veröffentlichung keine Wirkung auf Anrufe.
        if (a.status === 'aktiv' || a.status === 'pausiert') await syncVoice(c, v.model);
        await c.query(`INSERT INTO audit_log (tenant_id, actor, action, detail) VALUES (app_tenant(), $1, 'konfiguration.veroeffentlicht', $2)`, [`user:${userId}`, JSON.stringify({ assistant: id, version: d.version })]);
        return { version: d.version, status };
      });
    },

    async versions(tenantId, id) {
      return T(tenantId, async (c) => {
        const a = await mustGet(c, id);
        const rows = (await c.query(`SELECT version, state, note, created_at, published_at, created_by FROM assistant_configs WHERE assistant_id = $1 AND state <> 'draft' ORDER BY version DESC LIMIT 100`, [id])).rows;
        return rows.map((r) => ({ version: r.version, state: r.state, active: r.version === a.active_version, note: r.note, createdAt: r.created_at, publishedAt: r.published_at }));
      });
    },
    async versionModel(tenantId, id, version) {
      return T(tenantId, async (c) => {
        await mustGet(c, id);
        const r = (await c.query('SELECT model FROM assistant_configs WHERE assistant_id = $1 AND version = $2 AND state <> \'draft\'', [id, Number(version)])).rows[0];
        if (!r) throw new ApiError(404, 'nicht_gefunden', 'Version nicht gefunden.'); return r.model;
      });
    },

    async rollback(tenantId, id, userId, version) {
      return T(tenantId, async (c) => {
        const a = await mustGet(c, id, true);
        const src = (await c.query(`SELECT * FROM assistant_configs WHERE assistant_id = $1 AND version = $2 AND state IN ('veroeffentlicht','abgeloest')`, [id, Number(version)])).rows[0];
        if (!src) throw new ApiError(404, 'nicht_gefunden', 'Version nicht gefunden.');
        if (src.version === a.active_version) throw new ApiError(409, 'bereits_aktiv', 'Diese Version ist bereits aktiv.');
        await c.query(`UPDATE assistant_configs SET state = 'abgeloest' WHERE assistant_id = $1 AND state = 'veroeffentlicht'`, [id]);
        const next = Number((await c.query('SELECT max(version)+1 AS v FROM assistant_configs WHERE assistant_id = $1', [id])).rows[0].v);
        // Ein offener Entwurf bleibt unverändert; ist seine Nummer belegt, wird er hinter die Rollback-Version verschoben.
        await c.query(`UPDATE assistant_configs SET version = version + 100000 WHERE assistant_id = $1 AND state = 'draft'`, [id]);
        await c.query(`INSERT INTO assistant_configs (assistant_id, tenant_id, version, state, model, note, created_by, published_at) VALUES ($1, app_tenant(), $2, 'veroeffentlicht', $3, $4, $5, now())`,
          [id, next, JSON.stringify(src.model), `Rollback auf Version ${src.version}`, userId]);
        await c.query(`UPDATE assistant_configs SET version = $2 WHERE assistant_id = $1 AND state = 'draft'`, [id, next + 1]);
        await c.query('UPDATE assistants SET active_version = $2, updated_at = now() WHERE id = $1', [id, next]);
        if (a.status === 'aktiv' || a.status === 'pausiert') await syncVoice(c, src.model);
        await c.query(`INSERT INTO audit_log (tenant_id, actor, action, detail) VALUES (app_tenant(), $1, 'konfiguration.rollback', $2)`, [`user:${userId}`, JSON.stringify({ assistant: id, von: a.active_version, auf: src.version, neu: next })]);
        return { version: next };
      });
    },

    /** Pausieren/Fortsetzen: wirkt nur, wenn der Assistent bereits aktiv oder pausiert ist (Aktivierung läuft über die Anfrage an Telvo). */
    async setPaused(tenantId, id, userId, paused) {
      return T(tenantId, async (c) => {
        const a = await mustGet(c, id);
        if (paused && a.status !== 'aktiv') throw new ApiError(409, 'nicht_aktiv', 'Der Assistent ist noch nicht aktiviert.');
        if (!paused && a.status !== 'pausiert') throw new ApiError(409, 'nicht_pausiert', 'Der Assistent ist nicht pausiert.');
        const s = paused ? 'pausiert' : 'aktiv';
        await c.query('UPDATE assistants SET status = $2, updated_at = now() WHERE id = $1', [id, s]);
        await syncTenantStatus(c);
        await c.query(`INSERT INTO audit_log (tenant_id, actor, action, detail) VALUES (app_tenant(), $1, $2, $3)`, [`user:${userId}`, paused ? 'assistent.pausiert' : 'assistent.fortgesetzt', JSON.stringify({ assistant: id })]);
        return { status: s };
      });
    },


    /** Betreiberschritt (kein Kundenzugriff): Telvo hat Rufnummer/Weiterleitung eingerichtet und schaltet den Assistenten frei. */
    async operatorActivate(tenantId, id, operator = 'operator') {
      return T(tenantId, async (c) => {
        const a = await mustGet(c, id, true);
        if (a.status !== 'aktivierung_angefragt') throw new ApiError(409, 'zustand', `Aktivierung nur nach Anfrage möglich (Status „${a.status}“).`);
        const v = (await c.query('SELECT model FROM assistant_configs WHERE assistant_id = $1 AND version = $2', [id, a.active_version])).rows[0];
        if (!v) throw new ApiError(409, 'keine_version', 'Keine veröffentlichte Version.');
        await c.query("UPDATE assistants SET status = 'aktiv', updated_at = now() WHERE id = $1", [id]);
        await c.query("UPDATE activation_requests SET status = 'aktiviert' WHERE assistant_id = $1 AND status IN ('angefragt','in_bearbeitung')", [id]);
        await syncVoice(c, v.model); await syncTenantStatus(c);
        await c.query("INSERT INTO audit_log (tenant_id, actor, action, detail) VALUES (app_tenant(), $1, 'assistent.aktiviert', $2)", [operator, JSON.stringify({ assistant: id, version: a.active_version })]);
        return { status: 'aktiv' };
      });
    },
    async operatorReject(tenantId, id, note, operator = 'operator') {
      return T(tenantId, async (c) => {
        const a = await mustGet(c, id, true);
        if (a.status !== 'aktivierung_angefragt') throw new ApiError(409, 'zustand', 'Keine offene Aktivierungsanfrage.');
        await c.query("UPDATE assistants SET status = 'bereit', updated_at = now() WHERE id = $1", [id]);
        await c.query("UPDATE activation_requests SET status = 'abgelehnt', note = $2 WHERE assistant_id = $1 AND status IN ('angefragt','in_bearbeitung')", [id, String(note || '').slice(0, 300)]);
        await c.query("INSERT INTO audit_log (tenant_id, actor, action, detail) VALUES (app_tenant(), $1, 'aktivierung.abgelehnt', $2)", [operator, JSON.stringify({ assistant: id })]);
        return { status: 'bereit' };
      });
    },

    /** Aktivierungsprüfliste (Gate). `ctx`: { emailVerified }. Nichts davon wird vorgetäuscht: ein Echt-Testanruf ist noch nicht verfügbar (siehe `info`). */
    async readiness(tenantId, id, ctx) {
      return T(tenantId, async (c) => {
        const a = await mustGet(c, id);
        const active = a.active_version ? (await c.query('SELECT model FROM assistant_configs WHERE assistant_id = $1 AND version = $2', [id, a.active_version])).rows[0] : null;
        const sub = (await c.query('SELECT status, simulated FROM subscriptions')).rows[0];
        const nr = active?.model?.rufnummer;
        const gates = [
          { id: 'email', label: 'E-Mail-Adresse bestätigt', ok: Boolean(ctx.emailVerified), hint: 'Bestätigen Sie den Link in der Registrierungs-E-Mail.' },
          { id: 'konfiguration', label: 'Konfiguration veröffentlicht', ok: Boolean(active), hint: 'Prüfen und veröffentlichen Sie Ihre Einstellungen.' },
          { id: 'rufnummer', label: 'Rufnummer-Angaben vollständig', ok: Boolean(nr && (nr.variante !== 'weiterleitung' || String(nr.bestehendeNummer || '').trim())), hint: 'Geben Sie Ihre bestehende Nummer an oder wählen Sie „Neue Nummer“.' },
          { id: 'tarif', label: 'Tarif aktiv', ok: Boolean(sub && sub.status === 'aktiv' && !sub.simulated) , hint: sub ? (sub.simulated ? 'Der Tarif wurde nur im Testmodus gebucht (keine echte Zahlung).' : 'Der Tarif ist noch nicht aktiv.') : 'Wählen Sie einen Tarif.' },
        ];
        return { ready: gates.every((g) => g.ok), gates, info: ['Ein echter Testanruf ist noch nicht verfügbar; die Textvorschau zeigt ein Beispielgespräch.', 'Telvo richtet Rufnummer und Weiterleitung nach Ihrer Anfrage ein.'], status: a.status };
      });
    },

    async requestActivation(tenantId, id, userId, ctx) {
      const r = await this.readiness(tenantId, id, ctx);
      if (!r.ready) throw new ApiError(409, 'nicht_bereit', 'Die Aktivierung ist noch nicht möglich.', { gates: r.gates });
      return T(tenantId, async (c) => {
        const a = await mustGet(c, id, true);
        if (a.status === 'aktiv' || a.status === 'aktivierung_angefragt') throw new ApiError(409, 'bereits', 'Die Aktivierung wurde bereits angefragt oder ist abgeschlossen.');
        await c.query(`INSERT INTO activation_requests (tenant_id, assistant_id, config_version, requested_by) VALUES (app_tenant(), $1, $2, $3)`, [id, a.active_version, userId]);
        await c.query(`UPDATE assistants SET status = 'aktivierung_angefragt', updated_at = now() WHERE id = $1`, [id]);
        await c.query(`INSERT INTO audit_log (tenant_id, actor, action, detail) VALUES (app_tenant(), $1, 'aktivierung.angefragt', $2)`, [`user:${userId}`, JSON.stringify({ assistant: id, version: a.active_version })]);
        return { status: 'aktivierung_angefragt', assistantName: a.name };
      });
    },
  };
}
