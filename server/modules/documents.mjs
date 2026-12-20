/* Dokumente für die Wissensbasis (Upload im Portal statt ZIP-Übergabe). Datenminimierung: nur die genannten Dateitypen, harte Größen-/Anzahlgrenzen,
   Inhaltsprüfung (Magic Bytes / UTF-8), Speicherung mandantengetrennt (RLS), Löschung mit dem Mandanten oder auf Wunsch jederzeit.
   Textauszug: beim Upload (server/core/extract.mjs, Worker mit Zeit-/Speicherlimit, ohne OCR) für PDF, DOCX, TXT, MD, CSV; der Text liegt in assistant_documents.extracted_text (nie über die API ausgegeben),
   die Provisionierung übernimmt ihn in Abschnitten in die Wissensbasis. Scans ohne Textebene und fehlgeschlagene Auslesungen werden ehrlich gekennzeichnet; die Datei bleibt gültig und löschbar. */
import { createHash } from 'node:crypto';
import { ApiError } from './identity.mjs';
import { ExtractError, extractDocument, inspectContent } from '../core/extract.mjs';

export const DOC_LIMITS = { maxFileBytes: 5 * 1048576, maxFiles: 10, maxTotalBytes: 25 * 1048576, exts: ['pdf', 'txt', 'md', 'docx', 'csv'], chunkChars: 3500, maxChunksPerFile: 40, maxChunksPerAssistant: 120 };
const LOCKED_STAGES = ['provisioning', 'testing', 'awaiting_approval', 'activating'];

export function createDocuments({ db, audit }) {
  const T = (tid, fn) => db.withTenant(tid, fn);
  const view = (d) => ({ id: d.id, filename: d.filename, ext: d.ext, sizeBytes: d.size_bytes, status: d.status, textChars: d.text_chars, note: d.note, createdAt: d.created_at });
  const cleanName = (n) => String(n || '').replace(/[\\/]/g, '_').replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069\u200b-\u200f\ufeff<>:"'`|?*]/g, '').replace(/^\.+/, '').trim().slice(0, 150);
  function inspect(ext, buf) { try { inspectContent(ext, buf); } catch (e) { if (e instanceof ExtractError) throw new ApiError(422, 'dateiinhalt', e.message); throw e; } }
  /** Textauszug beim Upload; Fehler führen nie zur Ablehnung, sondern zu einem ehrlichen Status – außer Überlastung (503/429, nichts wird gespeichert). Alle Typen laufen im Worker-Thread (Zeit-/Speicherlimit) und in der fairen Warteschlange je Mandant. */
  async function extract(ext, buffer, tenantId = null) {
    try {
      const r = await extractDocument(ext, buffer, { tenant: tenantId });
      return { status: 'eingegangen', text: r.text, chars: r.text.length, note: r.warnings.length ? r.warnings.join(' ').slice(0, 300) : null };
    } catch (e) {
      if (e instanceof ExtractError && e.code === 'ueberlastet') throw new ApiError(503, 'ausgelastet', e.message, { retryAfterSec: 30 });
      const code = e instanceof ExtractError ? e.code : 'beschaedigt', msg = (e instanceof ExtractError ? e.message : 'Die Datei konnte nicht gelesen werden.').slice(0, 300);
      return { status: code === 'kein_text' ? 'ohne_textauszug' : 'extraktion_fehlgeschlagen', text: null, chars: null, note: msg };
    }
  }
  /** Gemeinsame Grenzprüfung (vor der Auslesung und beim Speichern erneut unter der Assistenten-Sperre): laufende Einrichtung, Dateizahl, Gesamtgröße, Duplikat. */
  async function limitsCheck(c, assistantId, size, sha) {
    if (!(await c.query('SELECT 1 FROM assistants WHERE id = $1', [assistantId])).rows[0]) throw new ApiError(404, 'nicht_gefunden', 'Assistent nicht gefunden.');
    const job = (await c.query(`SELECT stage FROM provisioning_jobs WHERE assistant_id = $1 AND stage = ANY($2)`, [assistantId, LOCKED_STAGES])).rows[0];
    if (job) throw new ApiError(409, 'gesperrt', 'Während der laufenden Einrichtung können keine Dokumente geändert werden. Brechen Sie die Einrichtung ab, um Dokumente zu ändern.');
    const t = (await c.query('SELECT count(*)::int AS n, coalesce(sum(size_bytes), 0)::bigint AS s FROM assistant_documents WHERE assistant_id = $1', [assistantId])).rows[0];
    if (t.n >= DOC_LIMITS.maxFiles) throw new ApiError(409, 'limit', `Höchstens ${DOC_LIMITS.maxFiles} Dokumente je Assistent.`);
    if (Number(t.s) + size > DOC_LIMITS.maxTotalBytes) throw new ApiError(409, 'limit', `Die Gesamtgröße darf ${DOC_LIMITS.maxTotalBytes / 1048576} MB nicht überschreiten.`);
    if ((await c.query('SELECT 1 FROM assistant_documents WHERE assistant_id = $1 AND sha256 = $2', [assistantId, sha])).rows[0]) throw new ApiError(409, 'doppelt', 'Diese Datei wurde bereits hochgeladen.');
  }
  return {
    extract,
    inspect,
    limits: DOC_LIMITS,
    async list(tenantId, assistantId) { return T(tenantId, async (c) => { if (!(await c.query('SELECT 1 FROM assistants WHERE id = $1', [assistantId])).rows[0]) throw new ApiError(404, 'nicht_gefunden', 'Assistent nicht gefunden.'); return (await c.query('SELECT * FROM assistant_documents WHERE assistant_id = $1 ORDER BY created_at', [assistantId])).rows.map(view); }); },
    async add(tenantId, assistantId, userId, { filename, buffer }) {
      const name = cleanName(filename); const ext = (name.split('.').pop() || '').toLowerCase();
      if (!name || !DOC_LIMITS.exts.includes(ext)) throw new ApiError(422, 'dateityp', `Nicht unterstützter Dateityp. Erlaubt: ${DOC_LIMITS.exts.join(', ')}.`);
      if (!buffer?.length) throw new ApiError(422, 'leer', 'Die Datei ist leer.');
      if (buffer.length > DOC_LIMITS.maxFileBytes) throw new ApiError(413, 'zu_gross', `Die Datei ist größer als ${DOC_LIMITS.maxFileBytes / 1048576} MB.`);
      inspect(ext, buffer);
      const sha = createHash('sha256').update(buffer).digest('hex');
      // Grenzen VOR der (teuren) Auslesung prüfen: Dateizahl, Gesamtgröße, Duplikat, gesperrte Einrichtung – abgelehnte Uploads belegen keinen Auslesedurchlauf
      await T(tenantId, async (c) => { await limitsCheck(c, assistantId, buffer.length, sha); });
      const ex = await extract(ext, buffer, tenantId);
      return T(tenantId, async (c) => {
        const a = (await c.query('SELECT id FROM assistants WHERE id = $1 FOR UPDATE', [assistantId])).rows[0]; if (!a) throw new ApiError(404, 'nicht_gefunden', 'Assistent nicht gefunden.');   // Sperre: parallele Uploads werden nacheinander gegen die Limits geprüft
        await limitsCheck(c, assistantId, buffer.length, sha);
        const d = (await c.query(`INSERT INTO assistant_documents (tenant_id, assistant_id, filename, ext, size_bytes, sha256, content, uploaded_by, status, extracted_text, text_chars, note) VALUES (app_tenant(), $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING *`, [assistantId, name, ext, buffer.length, sha, buffer, userId, ex.status, ex.text, ex.chars, ex.note])).rows[0];
        await c.query(`INSERT INTO audit_log (tenant_id, actor, action, detail) VALUES (app_tenant(), $1, 'dokument.hochgeladen', $2)`, [`user:${userId}`, JSON.stringify({ assistant: assistantId, document: d.id, ext, size: buffer.length, status: ex.status })]);
        return view(d);
      });
    },
    async remove(tenantId, assistantId, userId, docId) {
      return T(tenantId, async (c) => {
        const job = (await c.query(`SELECT stage FROM provisioning_jobs WHERE assistant_id = $1 AND stage = ANY($2)`, [assistantId, LOCKED_STAGES])).rows[0];
        if (job) throw new ApiError(409, 'gesperrt', 'Während der laufenden Einrichtung können keine Dokumente geändert werden.');
        const r = await c.query('DELETE FROM assistant_documents WHERE id = $1 AND assistant_id = $2 RETURNING id', [docId, assistantId]);
        if (!r.rowCount) throw new ApiError(404, 'nicht_gefunden', 'Dokument nicht gefunden.');
        await c.query('DELETE FROM knowledge_items WHERE kind = $1', [`dokument:${docId}`]);
        await c.query(`INSERT INTO audit_log (tenant_id, actor, action, detail) VALUES (app_tenant(), $1, 'dokument.geloescht', $2)`, [`user:${userId}`, JSON.stringify({ assistant: assistantId, document: docId })]);
        return { ok: true };
      });
    },
  };
}
