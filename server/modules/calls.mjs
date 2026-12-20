/* Anrufhistorie für das Kundenportal und spätere native Clients (Migration 0014).
   Alle Zugriffe laufen über db.withTenant(): Mandant aus der Sitzung, Zeilen zusätzlich durch Row-Level-Security begrenzt (fremde IDs → 404, nie 403 mit Hinweis).
   DATENSCHUTZ: Es gibt keine Klartext-Rufnummer (nur caller_display „…123“/„unterdrückt“) und der Hash (caller_hash) verlässt die Datenbank nie.
   Zusammenfassungen werden NICHT erzeugt (kein Pfad schreibt sie derzeit; summary bleibt null). Transkripte: kein Schreibpfad; Lesepfad nur mit Freigabe. */
import { ApiError } from './identity.mjs';
import { decrypt } from '../core/security.mjs';

export const CALL_STATUS = ['klingelt', 'aktiv', 'beendet', 'fehlgeschlagen', 'abgewiesen'];
export const CALLBACK_STATUS = ['none', 'offen', 'erledigt', 'nicht_erreichbar'];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const CURSOR = /^[A-Za-z0-9_-]{20,200}$/;
const TS = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/;

const COLS = `id, direction, status, started_at, ended_at, billed_seconds, outcome, summary_text, callback_status, caller_display, transcript_available,
  to_char(started_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS started_key`;
const secondsOf = (r) => (r.billed_seconds != null ? r.billed_seconds : r.ended_at ? Math.max(0, Math.round((new Date(r.ended_at) - new Date(r.started_at)) / 1000)) : null);
/** Öffentliche Darstellung. Keine Hashes, keine Sitzungs-IDs des Anbieters, keine technischen Abschlussgründe. */
export const callView = (r) => ({
  id: r.id, direction: r.direction, status: r.status, startedAt: r.started_at, endedAt: r.ended_at, durationSeconds: secondsOf(r),
  callerDisplay: r.caller_display || 'unbekannt', summary: r.summary_text || null, callbackStatus: r.callback_status, outcome: r.outcome || null, transcriptAvailable: r.transcript_available === true,
});

export function createCalls({ db, audit, config }) {
  const bad = (msg, field) => new ApiError(422, 'validierung', msg, field ? { fields: { [field]: 'ungültig' } } : undefined);
  return {
    /** Seite der Anrufe, neueste zuerst. Cursor = undurchsichtiger Keyset-Wert (Zeit + ID); nextCursor = null → Ende. */
    async list(tenantId, { cursor = null, limit = 20, status = null, callback = null } = {}) {
      const n = Math.min(Math.max(1, Math.trunc(Number(limit)) || 20), 100);
      if (status !== null && !CALL_STATUS.includes(status)) throw bad('Ungültiger Statusfilter.', 'status');
      if (callback !== null && !CALLBACK_STATUS.includes(callback)) throw bad('Ungültiger Rückruf-Filter.', 'callback');
      let ts = null, id = null;
      if (cursor) {
        if (!CURSOR.test(cursor)) throw bad('Ungültiger Cursor.', 'cursor');
        try { const [a, b] = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')); if (!TS.test(a) || !UUID.test(b)) throw 0; ts = a; id = b; } catch { throw bad('Ungültiger Cursor.', 'cursor'); }
      }
      const rows = await db.withTenant(tenantId, async (c) => (await c.query(
        `SELECT ${COLS} FROM calls WHERE ($2::text IS NULL OR status = $2) AND ($3::text IS NULL OR callback_status = $3)
           AND ($4::timestamptz IS NULL OR (started_at, id) < ($4::timestamptz, $5::uuid)) ORDER BY started_at DESC, id DESC LIMIT $1`, [n + 1, status, callback, ts, id])).rows);
      const more = rows.length > n, page = more ? rows.slice(0, n) : rows;
      const last = page[page.length - 1];
      return { calls: page.map(callView), nextCursor: more ? Buffer.from(JSON.stringify([last.started_key, last.id])).toString('base64url') : null };
    },
    async get(tenantId, id) {
      if (!UUID.test(String(id))) throw new ApiError(404, 'nicht_gefunden', 'Anruf nicht gefunden.');
      const r = (await db.withTenant(tenantId, (c) => c.query(`SELECT ${COLS} FROM calls WHERE id = $1`, [id]))).rows[0];
      if (!r) throw new ApiError(404, 'nicht_gefunden', 'Anruf nicht gefunden.');
      return callView(r);
    },
    /** Echte Aggregate über die letzten `days` Tage (1–90). Leere Menge → Nullen (nie erfundene Werte). */
    async summary(tenantId, days = 30) {
      const d = Number(days);
      if (!Number.isInteger(d) || d < 1 || d > 90) throw bad('days muss eine ganze Zahl von 1 bis 90 sein.', 'days');
      return db.withTenant(tenantId, async (c) => {
        const rows = (await c.query(`SELECT status, count(*)::int AS n, coalesce(sum(billed_seconds), 0)::bigint AS secs FROM calls WHERE started_at >= now() - make_interval(days => $1) GROUP BY status`, [d])).rows;
        const open = (await c.query(`SELECT count(*)::int AS n FROM calls WHERE callback_status = 'offen'`)).rows[0].n;
        const byStatus = Object.fromEntries(CALL_STATUS.map((s) => [s, 0])); let total = 0, secs = 0;
        for (const r of rows) { byStatus[r.status] = r.n; total += r.n; secs += Number(r.secs); }
        const answered = byStatus.beendet;
        return { days: d, since: new Date(Date.now() - d * 86400e3).toISOString(), total, byStatus, totalDurationSeconds: secs, averageDurationSeconds: answered ? Math.round(secs / answered) : null, openCallbacks: open };
      });
    },
    /** Einziges änderbares Feld: Rückrufstatus. Audit in derselben Transaktion (scheitert das Protokoll, wird die Änderung zurückgerollt). */
    async setCallbackStatus(tenantId, userId, id, status) {
      if (!UUID.test(String(id))) throw new ApiError(404, 'nicht_gefunden', 'Anruf nicht gefunden.');
      if (!CALLBACK_STATUS.includes(status)) throw bad('Ungültiger Rückrufstatus.', 'callback_status');
      return db.withTenant(tenantId, async (c) => {
        const cur = (await c.query('SELECT callback_status FROM calls WHERE id = $1 FOR UPDATE', [id])).rows[0];
        if (!cur) throw new ApiError(404, 'nicht_gefunden', 'Anruf nicht gefunden.');
        if (cur.callback_status !== status) {
          await c.query('UPDATE calls SET callback_status = $2 WHERE id = $1', [id, status]);
          await audit.log({ tenantId, actor: `user:${userId}`, action: 'anruf.rueckruf_status', detail: { anruf: id, von: cur.callback_status, nach: status }, tx: c });
        }
        return callView((await c.query(`SELECT ${COLS} FROM calls WHERE id = $1`, [id])).rows[0]);
      });
    },
    /** Transkript: nur wenn vorhanden UND die aktuelle Mandantenkonfiguration die Aufzeichnung vorsieht (Freigabe). Sonst 404 (nichts vorhanden) bzw. 403 (nicht freigegeben). */
    async transcript(tenantId, id, userId = null) {
      if (!UUID.test(String(id))) throw new ApiError(404, 'nicht_gefunden', 'Anruf nicht gefunden.');
      const out = await db.withTenant(tenantId, async (c) => {
        const call = (await c.query('SELECT id FROM calls WHERE id = $1', [id])).rows[0];
        if (!call) return { error: new ApiError(404, 'nicht_gefunden', 'Anruf nicht gefunden.') };
        const t = (await c.query('SELECT content_enc, created_at FROM call_transcripts WHERE call_id = $1', [id])).rows[0];
        if (!t) return { error: new ApiError(404, 'kein_transkript', 'Für diesen Anruf ist kein Transkript vorhanden.') };
        const cfg = (await c.query('SELECT model FROM tenant_config ORDER BY version DESC LIMIT 1')).rows[0];
        if (cfg?.model?.verhalten?.aufzeichnung !== true) return { error: new ApiError(403, 'transkript_nicht_freigegeben', 'Das Transkript ist nicht freigegeben: Die Aufzeichnung ist in der Konfiguration nicht vorgesehen.') };
        await audit.log({ tenantId, actor: userId ? `user:${userId}` : 'system', action: 'anruf.transkript_gelesen', detail: { anruf: id }, tx: c });   // Lesezugriff auf Gesprächsinhalte wird nachvollziehbar (nur Anruf-ID, kein Inhalt)
        return { t };
      });
      if (out.error) throw out.error;
      let text; try { text = decrypt(out.t.content_enc, config.dataKeys); } catch { throw new ApiError(500, 'intern', 'Interner Fehler.'); }
      return { callId: id, createdAt: out.t.created_at, text };
    },
  };
}
