/* Audit-Protokoll (append-only: die Laufzeitrolle hat nur INSERT/SELECT auf audit_log). Keine Gesprächsinhalte, keine Geheimnisse, keine Klartext-Nummern. */
export function createAudit({ db, logger }) {
  let failures = 0;
  return {
    /** N6: Mit `tx` (Client der laufenden Mandanten-Transaktion) wird IN DERSELBEN Transaktion geschrieben – scheitert das Protokoll, wird die Aktion zurückgerollt (für sicherheitsrelevante
        Änderungen: Rollen, Entfernen, Löschantrag). Ohne `tx` (nachträgliches Protokoll) wird einmal wiederholt; schlägt auch das fehl, wird laut als `audit.verloren` (Fehlerstufe) geloggt und gezählt (`stats()`),
        die bereits abgeschlossene Aktion bleibt unberührt. */
    async log({ tenantId, actor, action, detail = {}, tx = null }) {
      if (!tenantId) return;
      const sql = 'INSERT INTO audit_log (tenant_id, actor, action, detail) VALUES (app_tenant(), $1, $2, $3)', p = [actor, action, JSON.stringify(detail)];
      if (tx) { await tx.query(sql, p); return; }
      for (let k = 0; k < 2; k++) {
        try { await db.withTenant(tenantId, (c) => c.query(sql, p)); return; }
        catch (e) { if (k === 1) { failures++; logger?.error?.('audit.verloren', { action, message: e.message, failures }); } }
      }
    },
    stats: () => ({ failures }),
    async list(tenantId, limit = 50) {
      return db.withTenant(tenantId, async (c) => (await c.query('SELECT id, actor, action, detail, at FROM audit_log ORDER BY id DESC LIMIT $1', [Math.min(limit, 200)])).rows);
    },
    /** Seitenabruf (Keyset): neueste zuerst; before = letzte gesehene ID; Filter: Aktionspräfix, Zeitraum. nextBefore = null → Ende. */
    async page(tenantId, { limit = 50, before = null, action = null, from = null, to = null } = {}) {
      const n = Math.min(Math.max(1, limit), 1000);
      const rows = await db.withTenant(tenantId, async (c) => (await c.query(
        `SELECT id, actor, action, detail, at FROM audit_log WHERE ($2::bigint IS NULL OR id < $2) AND ($3::text IS NULL OR starts_with(action, $3)) AND ($4::timestamptz IS NULL OR at >= $4) AND ($5::timestamptz IS NULL OR at < $5) ORDER BY id DESC LIMIT $1`,
        [n + 1, before, action, from, to])).rows);
      const more = rows.length > n; const entries = more ? rows.slice(0, n) : rows;
      return { entries, nextBefore: more ? entries[entries.length - 1].id : null };
    },
  };
}
