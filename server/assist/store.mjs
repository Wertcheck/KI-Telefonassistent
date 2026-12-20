/* Datenbankzugriff von Telvo Assist. Mandantendaten NUR über db.withTenant (RLS); öffentliche (mandantenlose) Daten NUR über db.system (signierter Systemkontext).
   Die Kontingentprüfung reserviert atomar (Advisory-Lock je Schlüssel), bevor ein Providerauftrag entsteht. Keine Inhalte in der Nutzungstabelle. */
import { sha256 } from '../core/security.mjs';

const DAY = "(date_trunc('day', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC')";
// Zählt fürs Tageskontingent: abgeschlossene UND fehlgeschlagene Aufträge (ein Abbruch/Provider-Fehler nach Start hat Tokens/Audio verbraucht; sonst ließe sich das Kontingent per Abbruch umgehen),
// laufende Reservierungen (10 Minuten). NICHT gezählt: Ablehnungen vor dem Providerauftrag (quota, rate_limited, refused = Sprachsitzung ohne ausgegebenes Client-Secret). Validierungsfehler liegen vor reserve().
const COUNTED = "(status IN ('ok', 'error') OR (status = 'reserved' AND at > now() - interval '10 minutes'))";
const TOKENS = '(input_tokens + output_tokens)';

export function createStore({ db }) {
  const run = (session, fn) => (session.kind === 'public' ? db.system(fn) : db.withTenant(session.tenantId, fn));
  const lock = (c, key) => c.query('SELECT pg_advisory_xact_lock(hashtext($1))', [key]);
  const conv = (r) => r && ({ id: r.id, kind: r.kind, area: r.area, assistantId: r.assistant_id, messageCount: r.message_count, createdAt: r.created_at, updatedAt: r.updated_at, expiresAt: r.expires_at });
  const msgView = (r) => ({ id: Number(r.id), role: r.role, text: r.content, ...(r.meta?.sources ? { sources: r.meta.sources } : {}), ...(r.meta?.followUps ? { followUps: r.meta.followUps } : {}), ...(r.meta?.unknown ? { unknown: true } : {}), createdAt: r.created_at });

  return {
    /** DB-Schalter (Kill-Switch ohne Neustart). */
    async dbEnabled() { return db.system(async (c) => (await c.query('SELECT enabled FROM assist_settings')).rows[0]?.enabled !== false); },

    async createConversation(session, { area, assistantId = null, token = null, ttlHours = 24 }) {
      return run(session, async (c) => {
        const r = session.kind === 'public'
          ? await c.query(`INSERT INTO assist_conversations (kind, owner_hash, area, expires_at) VALUES ('public', $1, $2, now() + make_interval(hours => $3)) RETURNING *`, [sha256('assist:' + token), area, ttlHours])
          : await c.query(`INSERT INTO assist_conversations (kind, tenant_id, user_id, assistant_id, area, expires_at) VALUES ('portal', app_tenant(), $1, $2, $3, now() + interval '3650 days') RETURNING *`, [session.userId, assistantId, area]);
        return conv(r.rows[0]);
      });
    },
    /** Liefert die Unterhaltung nur dem Ersteller: öffentlich per Token-Hash, Portal per Benutzer (Mandant erzwingt RLS). Sonst null (kein Unterschied zwischen „fremd“ und „nicht vorhanden“). */
    async getConversation(session, id, token = null) {
      if (!/^[0-9a-f-]{36}$/i.test(String(id))) return null;
      return run(session, async (c) => {
        const r = session.kind === 'public'
          ? await c.query(`SELECT * FROM assist_conversations WHERE id = $1 AND kind = 'public' AND owner_hash = $2 AND expires_at > now()`, [id, sha256('assist:' + String(token || ''))])
          : await c.query(`SELECT * FROM assist_conversations WHERE id = $1 AND kind = 'portal' AND user_id = $2`, [id, session.userId]);
        return conv(r.rows[0]) || null;
      });
    },
    async listConversations(session, limit = 20) {
      return run(session, async (c) => (await c.query(`SELECT * FROM assist_conversations WHERE kind = 'portal' AND user_id = $1 ORDER BY updated_at DESC LIMIT $2`, [session.userId, limit])).rows.map(conv));
    },
    async appendMessage(session, conversationId, role, content, meta = {}) {
      return run(session, async (c) => {
        const tenant = session.kind === 'public' ? null : session.tenantId;
        const r = await c.query(`INSERT INTO assist_messages (conversation_id, tenant_id, role, content, meta) VALUES ($1, $2, $3, $4, $5) RETURNING id, created_at`, [conversationId, tenant, role, String(content).slice(0, 8000), JSON.stringify(meta)]);
        await c.query(`UPDATE assist_conversations SET message_count = message_count + 1, updated_at = now() WHERE id = $1`, [conversationId]);
        return { id: Number(r.rows[0].id), createdAt: r.rows[0].created_at };
      });
    },
    async setConversationArea(session, id, area) { return run(session, (c) => c.query('UPDATE assist_conversations SET area = $2 WHERE id = $1', [id, area])); },
    async messages(session, conversationId, limit = 200) {
      return run(session, async (c) => (await c.query(`SELECT * FROM (SELECT * FROM assist_messages WHERE conversation_id = $1 ORDER BY id DESC LIMIT $2) x ORDER BY id`, [conversationId, limit])).rows.map(msgView));
    },
    async deleteConversation(session, id) {
      return run(session, async (c) => {
        if (session.kind === 'portal') await c.query(`UPDATE assist_proposals SET status = 'verworfen', decided_at = now() WHERE conversation_id = $1 AND status = 'vorgeschlagen'`, [id]);
        return (await c.query('DELETE FROM assist_conversations WHERE id = $1', [id])).rowCount === 1;
      });
    },

    /** Kontingent atomar reservieren. Rückgabe: { ok:true, id, remaining, limit } oder { ok:false, scope, used, limit }. Verweigerungen werden als Nutzungszeile (status quota) gezählt. */
    async reserve(session, { kind = 'text', limits }) {
      return run(session, async (c) => {
        const pub = session.kind === 'public';
        const checks = pub
          ? [{ scope: 'global_tag', limit: limits.publicDayGlobal, key: 'assist:g', where: `scope = 'public'`, params: [] },
             { scope: 'netz_tag', limit: limits.publicDayNet, key: 'assist:n:' + session.subnetHash, where: `scope = 'public' AND subnet_hash = $2`, params: [session.subnetHash] }]
          : [{ scope: 'mandant_tag', limit: limits.tenantDay, key: 'assist:t:' + session.tenantId, where: `scope = 'portal' AND tenant_id = app_tenant()`, params: [] },
             { scope: 'nutzer_tag', limit: limits.userDay, key: 'assist:u:' + session.userId, where: `scope = 'portal' AND user_id = $2`, params: [session.userId] }];
        // Tokenbasierte Tagesobergrenze (nur Text): öffentlich global, Portal je Mandant. Reservierte Zeilen haben noch keine Tokens → weiche Grenze (Überschreitung höchstens um die gerade laufenden Anfragen).
        const tokenChecks = kind === 'text' && limits.publicDayTokens && limits.tenantDayTokens
          ? (pub ? [{ scope: 'global_tokens', limit: limits.publicDayTokens, where: `scope = 'public'`, params: [] }]
                 : [{ scope: 'mandant_tokens', limit: limits.tenantDayTokens, where: `scope = 'portal' AND tenant_id = app_tenant()`, params: [] }]) : [];
        for (const ch of checks) await lock(c, ch.key);
        let min = null;
        const deny = async (ch, used) => {
          await this.recordDenied(c, session, kind, 'quota', ch.scope);
          await c.query('SELECT assist_budget_warning($1, $2, $3)', [ch.scope === 'nutzer_tag' ? 'mandant_tag' : ch.scope, Math.min(used, 2e9), Math.min(ch.limit, 2e9)]).catch(() => {});
          return { ok: false, scope: ch.scope, used, limit: ch.limit };
        };
        for (const ch of checks) {
          const used = Number((await c.query(`SELECT count(*) AS n FROM assist_usage WHERE kind = $1 AND ${ch.where} AND ${COUNTED} AND at >= ${DAY}`, [kind, ...ch.params])).rows[0].n);
          if (used >= ch.limit) return deny(ch, used);
          if (!min || ch.limit - used - 1 < min.remaining) min = { remaining: ch.limit - used - 1, limit: ch.limit };
        }
        for (const ch of tokenChecks) {
          const used = Number((await c.query(`SELECT coalesce(sum(${TOKENS}), 0) AS n FROM assist_usage WHERE kind = 'text' AND ${ch.where} AND ${COUNTED} AND at >= ${DAY}`, ch.params)).rows[0].n);
          if (used >= ch.limit) return deny(ch, used);
        }
        const r = await c.query(`INSERT INTO assist_usage (kind, scope, tenant_id, user_id, subnet_hash, status) VALUES ($1, $2, $3, $4, $5, 'reserved') RETURNING id`,
          [kind, pub ? 'public' : 'portal', pub ? null : session.tenantId, pub ? null : session.userId, pub ? session.subnetHash : null]);
        return { ok: true, id: Number(r.rows[0].id), remaining: Math.max(0, min.remaining), limit: min.limit };
      });
    },
    async finish(session, id, f) {
      return run(session, (c) => c.query(
        `UPDATE assist_usage SET status = $2, provider = $3, model = $4, input_tokens = $5, output_tokens = $6, cached_tokens = $7, audio_seconds = $8, latency_ms = $9, error_class = $10, cost_estimate_micro_eur = $11, flags = $12, conversation_id = $13 WHERE id = $1`,
        [id, f.status || 'ok', f.provider || null, f.model || null, f.inputTokens || 0, f.outputTokens || 0, f.cachedTokens || 0, f.audioSeconds || 0, f.latencyMs ?? null, f.errorClass || null, f.cost ?? null, f.flags || [], f.conversationId || null]));
    },
    /** Verweigerungszeile (quota/rate_limited) AGGREGIEREN: je Stunde und Schlüssel eine Zeile mit Zähler (hits) statt einer Zeile je Anfrage (sonst füllt ein Angreifer die Tabelle). */
    async recordDenied(c, session, kind, status, errorClass) {
      const pub = session.kind === 'public';
      const who = pub ? 'subnet_hash = $4' : 'user_id = $4';
      const key = pub ? session.subnetHash : session.userId;
      const r = await c.query(`UPDATE assist_usage SET hits = hits + 1 WHERE id = (SELECT id FROM assist_usage WHERE kind = $1 AND status = $2 AND error_class = $3 AND ${who} AND at > now() - interval '1 hour' ORDER BY id DESC LIMIT 1) RETURNING id`, [kind, status, errorClass, key]);
      if (r.rowCount === 1) return;
      await c.query(`INSERT INTO assist_usage (kind, scope, tenant_id, user_id, subnet_hash, status, error_class, rate_limit_hit) VALUES ($1, $2, $3, $4, $5, $6, $7, true)`,
        [kind, pub ? 'public' : 'portal', pub ? null : session.tenantId, pub ? null : session.userId, pub ? session.subnetHash : null, status, errorClass]);
    },
    /** Rate-Limit-Treffer (Prozess-Limiter) als (aggregierte) Nutzungszeile zählen; darf nie die Anfrage verfälschen. */
    async recordRateLimit(session, kind = 'text') {
      try { await run(session, (c) => this.recordDenied(c, session, kind, 'rate_limited', 'minute')); } catch { /* Zählung ist best effort */ }
    },
    /** Heutige Nutzung (Portal: Mandant + eigener Benutzer; öffentlich: Teilnetz). */
    async usageToday(session, kind = 'text') {
      return run(session, async (c) => {
        const n = async (where, p) => Number((await c.query(`SELECT count(*) AS n FROM assist_usage WHERE kind = $1 AND ${where} AND ${COUNTED} AND at >= ${DAY}`, [kind, ...p])).rows[0].n);
        return session.kind === 'portal'
          ? { tenant: await n(`scope = 'portal' AND tenant_id = app_tenant()`, []), user: await n(`scope = 'portal' AND user_id = $2`, [session.userId]) }
          : { net: await n(`scope = 'public' AND subnet_hash = $2`, [session.subnetHash]) };
      });
    },
  };
}
