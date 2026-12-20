/* Plattformbausteine für native Clients (Apps folgen später; Vertrag: docs/api-clients.md):
   Idempotency-Key, Änderungsfeed (since-Cursor), Push-Geräteregistrierung (nur Struktur, kein Versand), Ereignisfeed.
   Mandant und Benutzer kommen immer aus der Sitzung; nichts hiervon gelangt per Body in die Mandantenbestimmung. */
import { sha256, encrypt } from '../core/security.mjs';
import { ApiError } from './identity.mjs';

export const IDEM_KEY = /^[A-Za-z0-9_-]{8,64}$/;
export const EVENT_TYPES = ['verpasster_anruf', 'neue_zusammenfassung', 'systemmeldung', 'einrichtung_status', 'zahlung'];
const TOKEN = /^[A-Za-z0-9:_\-.=]{16,4096}$/;
/** Sichtbarkeit der Feed-Typen je Rolle (spiegelt die Rollenmatrix: Vertragsdaten nur owner/admin/billing, Team nur owner/admin). */
export function visibleChangeTypes(role) {
  const t = ['assistant', 'assistant_draft', 'assistant_published', 'phone_route', 'provisioning_job', 'call'];
  if (['owner', 'admin', 'billing'].includes(role)) t.push('subscription');
  if (['owner', 'admin'].includes(role)) t.push('member');
  return t;
}

export function createPlatform({ db, config }) {
  const T = (tenantId, fn) => db.withTenant(tenantId, fn);
  const lastPrune = new Map();   // Mandant → Zeitpunkt des letzten Aufräumens (höchstens 1/min je Mandant und Prozess; sonst löscht jeder Feed-Abruf = Schreiblast/DoS-Hebel)
  const PRUNE_EVERY_MS = config.platform?.pruneEveryMs ?? 60000;
  return {
    // ── Idempotenz ──
    /** Ergebnis: { state: 'new' } | { state: 'replay', status, response }. 422 bei anderem Inhalt, 409 solange die erste Anfrage läuft. */
    async idemBegin(tenantId, userId, key, scope, payload) {
      const hash = sha256(`${scope}\n${payload}`);
      return T(tenantId, async (c) => {
        await c.query('DELETE FROM idempotency_keys WHERE expires_at < now()');
        const ins = await c.query('INSERT INTO idempotency_keys (tenant_id, user_id, key, scope, request_hash) VALUES (app_tenant(), $1, $2, $3, $4) ON CONFLICT DO NOTHING RETURNING 1', [userId, key, scope.slice(0, 120), hash]);
        if (ins.rowCount === 1) return { state: 'new' };
        const r = (await c.query('SELECT request_hash, status, response, created_at < now() - interval \'60 seconds\' AS stale FROM idempotency_keys WHERE user_id = $1 AND key = $2', [userId, key])).rows[0];
        if (!r) return { state: 'new' };
        if (r.request_hash !== hash) throw new ApiError(422, 'idempotency_key_konflikt', 'Dieser Idempotency-Key wurde bereits mit einer anderen Anfrage verwendet.');
        if (r.status === null) {
          if (!r.stale) throw new ApiError(409, 'idempotency_laeuft', 'Die erste Anfrage mit diesem Idempotency-Key wird noch verarbeitet.', { retryAfterSec: 2 });
          await c.query('UPDATE idempotency_keys SET status = NULL, created_at = now() WHERE user_id = $1 AND key = $2', [userId, key]);   // abgebrochene Bearbeitung (>60 s): erneut zulassen
          return { state: 'new' };
        }
        return { state: 'replay', status: r.status, response: r.response };
      });
    },
    async idemComplete(tenantId, userId, key, status, response) {
      await T(tenantId, (c) => c.query('UPDATE idempotency_keys SET status = $3, response = $4 WHERE user_id = $1 AND key = $2', [userId, key, status, JSON.stringify(response)]));
    },
    async idemRelease(tenantId, userId, key) { await T(tenantId, (c) => c.query('DELETE FROM idempotency_keys WHERE user_id = $1 AND key = $2 AND status IS NULL', [userId, key])); },

    // ── Änderungsfeed ──
    /** since: letzter bekannter Cursor (Dezimalstring); 0 = von Beginn der Aufbewahrung; fehlend = nur aktuellen Cursor liefern. */
    async changes(tenantId, role, { since = null, limit = 100 } = {}) {
      const n = Math.min(500, Math.max(1, Math.trunc(Number(limit)) || 100));
      let from = null;   // ohne since: nur den aktuellen Cursor liefern (Neustart: erst Vollabgleich über die GET-Routen, dann ab diesem Cursor)
      if (since !== null && since !== undefined && since !== '') {
        if (!/^\d{1,18}$/.test(String(since))) throw new ApiError(422, 'validierung', 'Ungültiger Cursor.', { fields: { since: 'ungueltig' } });
        from = Number(since);
      }
      return T(tenantId, async (c) => {
        const t = Date.now(), last = lastPrune.get(tenantId) || 0;
        if (t - last >= PRUNE_EVERY_MS) { lastPrune.set(tenantId, t); if (lastPrune.size > 5000) for (const [k, v] of lastPrune) if (t - v > PRUNE_EVERY_MS) lastPrune.delete(k); await c.query('SELECT platform_prune_own()'); }
        const k = (await c.query('SELECT seq, pruned_seq FROM change_counters')).rows[0] || { seq: '0', pruned_seq: '0' };
        const head = Number(k.seq), pruned = Number(k.pruned_seq);
        if (from === null) return { cursor: String(head), changes: [], hasMore: false };
        if (from < pruned) throw new ApiError(410, 'cursor_zu_alt', 'Der Cursor liegt außerhalb der Aufbewahrung. Bitte einen Vollabgleich durchführen und danach ohne since neu beginnen.', { fullSync: true, cursor: String(head) });
        if (from > head) throw new ApiError(422, 'validierung', 'Ungültiger Cursor.', { fields: { since: 'unbekannt' } });
        const rows = (await c.query('SELECT seq, type, entity_id, rev, op, at FROM change_log WHERE seq > $1 AND seq <= $2 AND type = ANY($3) ORDER BY seq LIMIT $4', [from, head, visibleChangeTypes(role), n + 1])).rows;
        const hasMore = rows.length > n, page = hasMore ? rows.slice(0, n) : rows;
        return { cursor: String(hasMore ? page[page.length - 1].seq : head), changes: page.map((r) => ({ type: r.type, id: r.entity_id, rev: r.rev === null ? null : Number(r.rev), at: r.at, op: r.op })), hasMore };
      });
    },

    // ── Push-Geräteregistrierung (nur Struktur) ──
    async pushPut(userId, sessionId, { platform, token, appVersion }) {
      if (!['apns', 'fcm'].includes(platform)) throw new ApiError(422, 'validierung', 'Plattform muss apns oder fcm sein.', { fields: { platform: 'ungueltig' } });
      if (typeof token !== 'string' || !TOKEN.test(token)) throw new ApiError(422, 'validierung', 'Ungültiges Push-Token.', { fields: { token: 'ungueltig' } });
      const av = typeof appVersion === 'string' && /^[0-9A-Za-z.+_-]{1,32}$/.test(appVersion) ? appVersion : null, h = sha256(token);
      await db.system(async (c) => {
        // Ein Token gehört höchstens einer Sitzung. Übernehmen (Gerät wurde neu angemeldet) darf es nur derselbe Nutzer; ein Token eines ANDEREN Nutzers wird nie überschrieben/gelöscht (kein Fremdzugriff auf Registrierungen).
        const other = (await c.query('SELECT user_id FROM device_push_tokens WHERE platform = $1 AND token_hash = $2 AND session_id <> $3', [platform, h, sessionId])).rows[0];
        if (other && other.user_id !== userId) throw new ApiError(409, 'push_token_vergeben', 'Dieses Push-Token ist bereits einem anderen Konto zugeordnet.');
        if (other) await c.query('DELETE FROM device_push_tokens WHERE platform = $1 AND token_hash = $2 AND session_id <> $3 AND user_id = $4', [platform, h, sessionId, userId]);
        await c.query(`INSERT INTO device_push_tokens (session_id, user_id, platform, token_enc, token_hash, app_version) VALUES ($1,$2,$3,$4,$5,$6)
          ON CONFLICT (session_id) DO UPDATE SET platform = EXCLUDED.platform, token_enc = EXCLUDED.token_enc, token_hash = EXCLUDED.token_hash, app_version = EXCLUDED.app_version, updated_at = now()`, [sessionId, userId, platform, encrypt(token, config.dataKey), h, av]);
      });
      return { ok: true, platform, delivery: config.platform?.pushDriver || 'none' };
    },
    async pushDelete(sessionId) { return db.system(async (c) => (await c.query('DELETE FROM device_push_tokens WHERE session_id = $1', [sessionId])).rowCount); },

    // ── Ereignisfeed ──
    /** Schnittstelle für Pfade, die ein Ereignis melden (Trigger aus Migration 0013 füllen einrichtung_status/zahlung selbst). Keine Inhalte, keine Rufnummern. */
    async eventRecord(tenantId, { type, refType, refId = null, code = null }) {
      if (!EVENT_TYPES.includes(type)) throw new ApiError(422, 'validierung', 'Unbekannter Ereignistyp.');
      return T(tenantId, async (c) => (await c.query('INSERT INTO notification_events (tenant_id, type, ref_type, ref_id, code) VALUES (app_tenant(), $1, $2, $3, $4) RETURNING id', [type, String(refType).slice(0, 40), refId, code ? String(code).slice(0, 60) : null])).rows[0].id);
    },
    async eventList(tenantId, role, { limit = 50, before = null } = {}) {
      const n = Math.min(200, Math.max(1, Math.trunc(Number(limit)) || 50));
      let b = null; if (before) { const d = new Date(before); if (Number.isNaN(d.getTime())) throw new ApiError(422, 'validierung', 'Ungültiger Parameter before.', { fields: { before: 'ungueltig' } }); b = d.toISOString(); }
      const types = EVENT_TYPES.filter((t) => t !== 'zahlung' || ['owner', 'admin', 'billing'].includes(role));
      return T(tenantId, async (c) => ({ events: (await c.query('SELECT id, type, ref_type, ref_id, code, status, created_at FROM notification_events WHERE type = ANY($1) AND ($3::timestamptz IS NULL OR created_at < $3) ORDER BY created_at DESC, id DESC LIMIT $2', [types, n, b])).rows
        .map((r) => ({ id: r.id, type: r.type, refType: r.ref_type, refId: r.ref_id, code: r.code, status: r.status, createdAt: r.created_at })) }));
    },
  };
}
