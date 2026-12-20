/* Audit-Protokoll (append-only: die Laufzeitrolle hat nur INSERT/SELECT auf audit_log). Keine Gesprächsinhalte, keine Geheimnisse, keine Klartext-Nummern. */
export function createAudit({ db, logger }) {
  return {
    async log({ tenantId, actor, action, detail = {} }) {
      if (!tenantId) return;
      try { await db.withTenant(tenantId, (c) => c.query('INSERT INTO audit_log (tenant_id, actor, action, detail) VALUES (app_tenant(), $1, $2, $3)', [actor, action, JSON.stringify(detail)])); }
      catch (e) { logger?.error?.('audit.fehler', { action, message: e.message }); }
    },
    async list(tenantId, limit = 50) {
      return db.withTenant(tenantId, async (c) => (await c.query('SELECT actor, action, detail, at FROM audit_log ORDER BY id DESC LIMIT $1', [Math.min(limit, 200)])).rows);
    },
  };
}
