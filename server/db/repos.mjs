/* Mandantengebundene Repositories. Jede Methode läuft über db.withTenant(); eine tenantId ist Pflicht und kommt aus der
   Sitzung/Routenauflösung, nie aus Anfragedaten oder Modellausgaben. */
import { isUuid } from './index.mjs';

export const platformRepo = (db) => ({
  async createTenant(name, region = 'eu') {
    return db.system(async (c) => (await c.query('SELECT create_tenant($1, $2) AS id', [name, region])).rows[0].id);
  },
  /** Zielrufnummer (E.164) → Mandant. Nur die Funktion resolve_route ist ohne Kontext erlaubt; sie liefert minimale Daten. */
  async resolveRoute(did) {
    return db.system(async (c) => {
      const r = (await c.query('SELECT tenant_id, route_status, tenant_status FROM resolve_route($1)', [did])).rows[0];
      return r ? { tenantId: r.tenant_id, routeStatus: r.route_status, tenantStatus: r.tenant_status } : null;
    });
  },
  /** true bei erster Zustellung, false bei Duplikat (webhook-id). */
  async registerWebhook(id) {
    return db.system(async (c) => (await c.query('SELECT register_webhook_delivery($1) AS fresh', [id])).rows[0].fresh);
  },
});

export function tenantRepo(db, tenantId) {
  if (!isUuid(tenantId)) throw new Error('Ungültige Mandanten-ID.');
  const t = (fn) => db.withTenant(tenantId, fn);
  return {
    tenantId,
    tenant: () => t(async (c) => (await c.query('SELECT id, name, status, region FROM tenants')).rows[0] || null),
    setStatus: (status) => t((c) => c.query('UPDATE tenants SET status = $1 WHERE id = app_tenant()', [status])),
    config: {
      latest: () => t(async (c) => (await c.query('SELECT version, model FROM tenant_config ORDER BY version DESC LIMIT 1')).rows[0] || null),
      publish: (model) => t(async (c) => (await c.query(
        'INSERT INTO tenant_config (tenant_id, version, model) SELECT app_tenant(), coalesce(max(version), 0) + 1, $1 FROM tenant_config WHERE tenant_id = app_tenant() RETURNING version',
        [JSON.stringify(model)])).rows[0].version),
    },
    knowledge: {
      add: ({ kind = 'faq', title, body }) => t(async (c) => (await c.query(
        'INSERT INTO knowledge_items (tenant_id, kind, title, body) VALUES (app_tenant(), $1, $2, $3) RETURNING id', [kind, title, body])).rows[0].id),
      list: () => t(async (c) => (await c.query('SELECT id, kind, title, body FROM knowledge_items ORDER BY created_at')).rows),
      search: (q, limit = 3) => t(async (c) => (await c.query(
        `SELECT title, body FROM knowledge_items WHERE to_tsvector('german', title || ' ' || body) @@ plainto_tsquery('german', $1)
         ORDER BY ts_rank(to_tsvector('german', title || ' ' || body), plainto_tsquery('german', $1)) DESC LIMIT $2`, [String(q).slice(0, 200), Math.min(limit, 5)])).rows),
    },
    routes: {
      add: ({ did, provider = 'unbekannt' }) => t(async (c) => (await c.query(
        'INSERT INTO phone_routes (tenant_id, did_e164, provider) VALUES (app_tenant(), $1, $2) RETURNING id', [did, provider])).rows[0].id),
      setStatus: (did, status) => t((c) => c.query('UPDATE phone_routes SET status = $2 WHERE did_e164 = $1', [did, status])),
    },
    calls: {
      create: ({ sessionId, direction, callerHash }) => t(async (c) => (await c.query(
        'INSERT INTO calls (tenant_id, openai_session_id, direction, caller_hash) VALUES (app_tenant(), $1, $2, $3) RETURNING id', [sessionId, direction, callerHash || null])).rows[0].id),
      setStatus: (id, status) => t((c) => c.query('UPDATE calls SET status = $2 WHERE id = $1', [id, status])),
      finish: (id, { status = 'beendet', reason, seconds, confirmed }) => t((c) => c.query(
        'UPDATE calls SET status = $2, ended_at = now(), close_reason = $3, billed_seconds = $4, usage_confirmed = $5 WHERE id = $1', [id, status, reason || null, seconds ?? null, !!confirmed])),
      get: (id) => t(async (c) => (await c.query('SELECT * FROM calls WHERE id = $1', [id])).rows[0] || null),
      activeCount: () => t(async (c) => Number((await c.query("SELECT count(*) AS n FROM calls WHERE status IN ('klingelt','aktiv')")).rows[0].n)),
    },
    events: {
      /** false, wenn (call_id, event_id) schon vorhanden war (Replay nach Reconnect). */
      add: (callId, { eventId, type, payload = {} }) => t(async (c) => (await c.query(
        'INSERT INTO call_events (tenant_id, call_id, event_id, type, payload) VALUES (app_tenant(), $1, $2, $3, $4) ON CONFLICT DO NOTHING RETURNING id',
        [callId, eventId || null, type, JSON.stringify(payload)])).rowCount === 1),
    },
    usage: {
      add: (callId, kind, quantity) => t((c) => c.query('INSERT INTO usage_events (tenant_id, call_id, kind, quantity) VALUES (app_tenant(), $1, $2, $3)', [callId, kind, quantity])),
      /** Summe der letzten `hours` Stunden (Tagesbudget). */
      sumSince: (kind, hours) => t(async (c) => Number((await c.query("SELECT coalesce(sum(quantity), 0) AS n FROM usage_events WHERE kind = $1 AND created_at > now() - make_interval(hours => $2)", [kind, hours])).rows[0].n)),
      total: (kind) => t(async (c) => Number((await c.query('SELECT coalesce(sum(quantity), 0) AS n FROM usage_events WHERE kind = $1', [kind])).rows[0].n)),
    },
    consents: { add: (kind, textVersion) => t((c) => c.query('INSERT INTO consents (tenant_id, kind, text_version) VALUES (app_tenant(), $1, $2)', [kind, textVersion])) },
    audit: { add: (actor, action, detail = {}) => t((c) => c.query('INSERT INTO audit_log (tenant_id, actor, action, detail) VALUES (app_tenant(), $1, $2, $3)', [actor, action, JSON.stringify(detail)])) },
    /** Löschung aller Mandantendaten (Kaskade). */
    erase: () => t(async (c) => { await c.query('UPDATE tenants SET deletion_requested_at = coalesce(deletion_requested_at, now()) WHERE id = app_tenant()'); await c.query('SELECT erase_tenant()'); }),
  };
}
