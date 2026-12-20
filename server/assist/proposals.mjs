/* Änderungsvorschläge von Telvo Assist: erzeugen → Vorschau → (nur nach ausdrücklicher Bestätigung) als ENTWURF übernehmen.
   Es gibt keine parallele Schreiblogik: Die Übernahme ruft assistants.saveDraft (If-Match/Revision, Normalisierung, Größenprüfung) auf. Veröffentlichen/Aktivieren/Tarif/Zahlung/Provider
   sind für Assist unmöglich (weder Tool noch Route). Patch-Semantik und erlaubte Pfade: TelvoModel.reviewPatch/applyPatch (PATCH_PATHS) + Bereichs-Whitelist (context.mjs). */
import { ApiError } from '../modules/identity.mjs';
import { TelvoModel } from '../core/model.mjs';
import { AREA_PATHS, PATH_LABEL, PROPOSE_ROLES } from './context.mjs';

const MAX_OPS = 6;
const CRITICAL_ROLES = ['owner', 'admin'];   // kritische Pfade (Weiterleitung/Eskalationsziel/Rufnummer) übernehmen nur Inhaber/Administratoren
const clone = (o) => JSON.parse(JSON.stringify(o));
const view = (r) => ({ id: r.id, status: r.status, area: r.area, assistantId: r.assistant_id, reason: r.reason, ops: r.preview, requiresCriticalConfirm: r.preview.some((o) => o.critical), criticalNeedsAdmin: r.preview.some((o) => o.critical), baseRev: r.base_rev, baseVersion: r.base_version, createdAt: r.created_at, expiresAt: r.expires_at });

export function createProposals({ db, assistants, audit, config, logger }) {
  const T = (tenantId, fn) => db.withTenant(tenantId, fn);
  const ttlHours = () => config.assist.limits.proposalTtlHours;

  /** Prüft Rohvorschläge gegen Modell-Whitelist + Bereichs-Whitelist und berechnet die Vorschau. Wirft ApiError(422) bei Verstößen. */
  function review(model, area, ops) {
    const allowed = AREA_PATHS[area];
    if (!allowed) throw new ApiError(422, 'validierung', 'In diesem Bereich sind keine Vorschläge möglich.');
    if (!Array.isArray(ops) || !ops.length || ops.length > MAX_OPS) throw new ApiError(422, 'validierung', 'Ungültige Anzahl an Änderungen.');
    const paths = ops.map((o) => o?.path);
    if (new Set(paths).size !== paths.length) throw new ApiError(422, 'validierung', 'Ein Feld darf nur einmal vorkommen.');
    for (const p of paths) if (typeof p !== 'string' || !allowed.includes(p) || !Object.hasOwn(TelvoModel.PATCH_PATHS, p) || p === 'verhalten.aufzeichnung') throw new ApiError(422, 'validierung', 'Dieses Feld darf Assist nicht ändern.', { path: String(p).slice(0, 60) });
    const rev = clone(TelvoModel.reviewPatch(model, ops.map((o) => ({ path: o.path, wert: o.wert, grund: o.grund }))));
    const bad = rev.find((r) => !r.ok); if (bad) throw new ApiError(422, 'validierung', 'Der vorgeschlagene Wert ist ungültig.', { path: String(bad.path).slice(0, 60) });
    const preview = rev.map((r) => ({ path: r.path, label: PATH_LABEL[r.path] || r.path, alt: r.alt, wert: r.wert, grund: String(r.grund || '').slice(0, 300), critical: r.critical }));
    if (preview.every((p) => JSON.stringify(p.alt) === JSON.stringify(p.wert))) throw new ApiError(422, 'validierung', 'Der Vorschlag ändert nichts.');
    return { preview, ops: rev.map((r) => ({ path: r.path, wert: r.wert, grund: String(r.grund || '').slice(0, 300) })) };
  }

  async function baseOf(tenantId, assistantId) {
    const a = await assistants.get(tenantId, assistantId);   // RLS: fremder Mandant → 404
    const model = a.draft?.model || a.active?.model;
    if (!model) throw new ApiError(409, 'kein_entwurf', 'Es gibt noch keine Konfiguration.');
    return { model, rev: a.draft ? a.draft.rev : 0, version: a.activeVersion ?? null, hasDraft: Boolean(a.draft) };
  }

  return {
    review, baseOf,
    /** Erzeugt einen Vorschlag (ändert NICHTS an der Konfiguration). `session`: serverseitig gebildet. */
    async create(session, { area, reason, ops, conversationId = null }) {
      if (!PROPOSE_ROLES.includes(session.role)) throw new ApiError(403, 'rolle', 'Dafür fehlt Ihnen die Berechtigung.');
      if (!session.assistantId) throw new ApiError(409, 'kein_assistent', 'Es gibt keinen Assistenten, für den ein Vorschlag erstellt werden könnte.');
      if (area !== session.area) throw new ApiError(422, 'validierung', 'Der Bereich passt nicht zur aktuellen Ansicht.');
      const base = await baseOf(session.tenantId, session.assistantId);
      const r = review(base.model, area, ops);
      return T(session.tenantId, async (c) => {
        await c.query(`UPDATE assist_proposals SET status = 'abgelaufen', decided_at = now() WHERE status = 'vorgeschlagen' AND assistant_id = $1 AND user_id = $2 AND area = $3`, [session.assistantId, session.userId, area]);   // alte offene Vorschläge desselben Bereichs ersetzen
        const row = (await c.query(
          `INSERT INTO assist_proposals (tenant_id, assistant_id, conversation_id, user_id, area, ops, preview, reason, base_rev, base_version, expires_at)
           VALUES (app_tenant(), $1, $2, $3, $4, $5, $6, $7, $8, $9, now() + make_interval(hours => $10)) RETURNING *`,
          [session.assistantId, conversationId, session.userId, area, JSON.stringify(r.ops), JSON.stringify(r.preview), String(reason || '').slice(0, 500), base.rev, base.version, ttlHours()])).rows[0];
        return view(row);
      });
    },
    async list(session, conversationId) {
      return T(session.tenantId, async (c) => (await c.query(`SELECT * FROM assist_proposals WHERE conversation_id = $1 AND user_id = $2 ORDER BY created_at`, [conversationId, session.userId])).rows.map(view));
    },
    async get(session, id) {
      if (!/^[0-9a-f-]{36}$/i.test(String(id))) return null;
      return T(session.tenantId, async (c) => (await c.query(`SELECT * FROM assist_proposals WHERE id = $1 AND user_id = $2`, [id, session.userId])).rows[0] || null);
    },
    /** Übernahme als Entwurf. Erwartet: confirm === true UND proposalId === id; kritische Felder zusätzlich confirmCritical === true. */
    async apply(session, id, body) {
      if (!PROPOSE_ROLES.includes(session.role)) throw new ApiError(403, 'rolle', 'Dafür fehlt Ihnen die Berechtigung.');
      if (body?.confirm !== true) throw new ApiError(422, 'bestaetigung_fehlt', 'Bitte bestätigen Sie die Übernahme ausdrücklich.', { fields: { confirm: 'erforderlich' } });
      if (body.proposalId !== id) throw new ApiError(422, 'validierung', 'proposalId muss mit dem Pfad übereinstimmen.', { fields: { proposalId: 'abweichend' } });
      const p = await this.get(session, id);
      if (!p) throw new ApiError(404, 'nicht_gefunden', 'Vorschlag nicht gefunden.');
      if (p.status !== 'vorgeschlagen') throw new ApiError(409, 'bereits_entschieden', 'Dieser Vorschlag wurde bereits bearbeitet.');
      if (new Date(p.expires_at) < new Date()) { await T(session.tenantId, (c) => c.query(`UPDATE assist_proposals SET status = 'abgelaufen', decided_at = now() WHERE id = $1 AND status = 'vorgeschlagen'`, [id])); throw new ApiError(410, 'abgelaufen', 'Der Vorschlag ist abgelaufen. Bitte fordern Sie einen neuen an.'); }
      const critical = p.preview.some((o) => o.critical);
      if (critical && !CRITICAL_ROLES.includes(session.role)) throw new ApiError(403, 'rolle_kritisch', 'Sensible Felder (z. B. Weiterleitung, Eskalationsziel, Rufnummer) kann nur ein Inhaber oder Administrator übernehmen.');
      if (critical && body.confirmCritical !== true) throw new ApiError(422, 'bestaetigung_kritisch', 'Der Vorschlag enthält sensible Felder (z. B. Weiterleitung). Bitte bestätigen Sie diese gesondert.', { fields: { confirmCritical: 'erforderlich' } });
      // Frische (Vorprüfung; maßgeblich ist die Prüfung in der Transaktion unten): der Entwurf muss noch genau die Revision haben, auf der der Vorschlag beruht.
      const base = await baseOf(session.tenantId, p.assistant_id);
      const stale = p.base_rev > 0 ? !(base.hasDraft && base.rev === p.base_rev) : (base.hasDraft || base.version !== p.base_version);
      if (stale) throw new ApiError(409, 'veraltet', 'Die Konfiguration wurde seit dem Vorschlag geändert. Bitte fordern Sie einen neuen Vorschlag an.', { currentRev: base.rev });
      const applied = clone(TelvoModel.applyPatch(base.model, p.ops, new Set(p.ops.map((_, i) => i))));
      if (applied.log.some((l) => !l.angewendet)) throw new ApiError(422, 'validierung', 'Der Vorschlag ist nicht mehr gültig.', { fields: {} });
      // Atomar: Entwurf speichern UND Vorschlag beanspruchen in EINER Transaktion (assistants.saveDraft sperrt den Assistenten). Zwei gleichzeitige Übernahmen:
      // die zweite sieht entweder eine neue Revision (→ veraltet) oder den bereits beanspruchten Vorschlag (→ bereits_entschieden); der Entwurf wird nie doppelt geschrieben.
      const claim = async (c) => {
        const r = await c.query(`UPDATE assist_proposals SET status = 'bestaetigt_uebernommen', decided_at = now(), decided_by = $2 WHERE id = $1 AND status = 'vorgeschlagen' AND expires_at > now() AND user_id = $2 RETURNING id`, [id, session.userId]);
        if (r.rowCount !== 1) throw new ApiError(409, 'bereits_entschieden', 'Dieser Vorschlag wurde bereits bearbeitet oder ist abgelaufen.');
        if (p.base_rev === 0) {   // kein Entwurf zum Zeitpunkt des Vorschlags: aktive Version darf sich nicht geändert haben (Veröffentlichung/Rollback dazwischen)
          const v = (await c.query(`SELECT version FROM assistant_configs WHERE assistant_id = $1 AND state = 'veroeffentlicht'`, [p.assistant_id])).rows[0]?.version ?? null;
          if ((v ?? null) !== (p.base_version ?? null)) throw new ApiError(409, 'veraltet', 'Die Konfiguration wurde seit dem Vorschlag geändert. Bitte fordern Sie einen neuen Vorschlag an.');
        }
      };
      let out;
      try { out = await assistants.saveDraft(session.tenantId, p.assistant_id, session.userId, applied.modell, p.base_rev > 0 ? p.base_rev : undefined, claim); }   // BESTEHENDE Speicherlogik: If-Match/Revision
      catch (e) { if (e instanceof ApiError && [412, 428].includes(e.status)) throw new ApiError(409, 'veraltet', 'Die Konfiguration wurde gleichzeitig geändert. Bitte fordern Sie einen neuen Vorschlag an.'); throw e; }
      await audit.log({ tenantId: session.tenantId, actor: `user:${session.userId}`, action: 'assist.vorschlag_uebernommen', detail: { vorschlag: id, assistent: p.assistant_id, bereich: p.area, pfade: p.ops.map((o) => o.path), rev: out.draft.rev } });
      return { proposal: { id, status: 'bestaetigt_uebernommen' }, draft: out.draft, validation: out.validation };
    },
    async dismiss(session, id) {
      if (!PROPOSE_ROLES.includes(session.role)) throw new ApiError(403, 'rolle', 'Dafür fehlt Ihnen die Berechtigung.');
      const p = await this.get(session, id);
      if (!p) throw new ApiError(404, 'nicht_gefunden', 'Vorschlag nicht gefunden.');
      if (p.status !== 'vorgeschlagen') throw new ApiError(409, 'bereits_entschieden', 'Dieser Vorschlag wurde bereits bearbeitet.');
      await T(session.tenantId, (c) => c.query(`UPDATE assist_proposals SET status = 'verworfen', decided_at = now(), decided_by = $2 WHERE id = $1 AND status = 'vorgeschlagen'`, [id, session.userId]));
      await audit.log({ tenantId: session.tenantId, actor: `user:${session.userId}`, action: 'assist.vorschlag_verworfen', detail: { vorschlag: id, bereich: p.area } });
      return { proposal: { id, status: 'verworfen' } };
    },
  };
}
