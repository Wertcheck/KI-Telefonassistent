/* Dokumente für die Wissensbasis (Upload im Portal statt ZIP-Übergabe). Datenminimierung: nur die genannten Dateitypen, harte Größen-/Anzahlgrenzen,
   Inhaltsprüfung (Magic Bytes / UTF-8), Speicherung mandantengetrennt (RLS), Löschung mit dem Mandanten oder auf Wunsch jederzeit.
   Textauszug: TXT/MD/CSV werden bei der Provisionierung in die Wissensbasis übernommen; PDF/DOCX werden gespeichert, ein automatischer Textauszug fehlt noch (ehrlich gekennzeichnet). */
import { createHash } from 'node:crypto';
import { ApiError } from './identity.mjs';

export const DOC_LIMITS = { maxFileBytes: 5 * 1048576, maxFiles: 10, maxTotalBytes: 25 * 1048576, exts: ['pdf', 'txt', 'md', 'docx', 'csv'] };
const LOCKED_STAGES = ['provisioning', 'testing', 'awaiting_approval', 'activating'];

export function createDocuments({ db, audit }) {
  const T = (tid, fn) => db.withTenant(tid, fn);
  const view = (d) => ({ id: d.id, filename: d.filename, ext: d.ext, sizeBytes: d.size_bytes, status: d.status, textChars: d.text_chars, note: d.note, createdAt: d.created_at });
  const cleanName = (n) => String(n || '').replace(/[\\/]/g, '_').replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069\u200b-\u200f\ufeff<>:"'`|?*]/g, '').replace(/^\.+/, '').trim().slice(0, 150);
  function inspect(ext, buf) {
    if (ext === 'pdf' && buf.subarray(0, 5).toString('latin1') !== '%PDF-') throw new ApiError(422, 'dateiinhalt', 'Die Datei ist kein gültiges PDF.');
    if (ext === 'docx' && !(buf[0] === 0x50 && buf[1] === 0x4b && buf[2] === 0x03 && buf[3] === 0x04)) throw new ApiError(422, 'dateiinhalt', 'Die Datei ist kein gültiges DOCX.');
    if (['txt', 'md', 'csv'].includes(ext)) { try { const t = new TextDecoder('utf-8', { fatal: true }).decode(buf); if (t.includes('\u0000')) throw new Error('nul'); } catch { throw new ApiError(422, 'dateiinhalt', 'Die Textdatei ist nicht UTF-8-kodiert oder enthält Binärdaten.'); } }
  }
  return {
    limits: DOC_LIMITS,
    async list(tenantId, assistantId) { return T(tenantId, async (c) => { if (!(await c.query('SELECT 1 FROM assistants WHERE id = $1', [assistantId])).rows[0]) throw new ApiError(404, 'nicht_gefunden', 'Assistent nicht gefunden.'); return (await c.query('SELECT * FROM assistant_documents WHERE assistant_id = $1 ORDER BY created_at', [assistantId])).rows.map(view); }); },
    async add(tenantId, assistantId, userId, { filename, buffer }) {
      const name = cleanName(filename); const ext = (name.split('.').pop() || '').toLowerCase();
      if (!name || !DOC_LIMITS.exts.includes(ext)) throw new ApiError(422, 'dateityp', `Nicht unterstützter Dateityp. Erlaubt: ${DOC_LIMITS.exts.join(', ')}.`);
      if (!buffer?.length) throw new ApiError(422, 'leer', 'Die Datei ist leer.');
      if (buffer.length > DOC_LIMITS.maxFileBytes) throw new ApiError(413, 'zu_gross', `Die Datei ist größer als ${DOC_LIMITS.maxFileBytes / 1048576} MB.`);
      inspect(ext, buffer);
      const sha = createHash('sha256').update(buffer).digest('hex');
      return T(tenantId, async (c) => {
        const a = (await c.query('SELECT id FROM assistants WHERE id = $1 FOR UPDATE', [assistantId])).rows[0]; if (!a) throw new ApiError(404, 'nicht_gefunden', 'Assistent nicht gefunden.');   // Sperre: parallele Uploads werden nacheinander gegen die Limits geprüft
        const job = (await c.query(`SELECT stage FROM provisioning_jobs WHERE assistant_id = $1 AND stage = ANY($2)`, [assistantId, LOCKED_STAGES])).rows[0];
        if (job) throw new ApiError(409, 'gesperrt', 'Während der laufenden Einrichtung können keine Dokumente geändert werden. Brechen Sie die Einrichtung ab, um Dokumente zu ändern.');
        const t = (await c.query('SELECT count(*)::int AS n, coalesce(sum(size_bytes), 0)::bigint AS s FROM assistant_documents WHERE assistant_id = $1', [assistantId])).rows[0];
        if (t.n >= DOC_LIMITS.maxFiles) throw new ApiError(409, 'limit', `Höchstens ${DOC_LIMITS.maxFiles} Dokumente je Assistent.`);
        if (Number(t.s) + buffer.length > DOC_LIMITS.maxTotalBytes) throw new ApiError(409, 'limit', `Die Gesamtgröße darf ${DOC_LIMITS.maxTotalBytes / 1048576} MB nicht überschreiten.`);
        if ((await c.query('SELECT 1 FROM assistant_documents WHERE assistant_id = $1 AND sha256 = $2', [assistantId, sha])).rows[0]) throw new ApiError(409, 'doppelt', 'Diese Datei wurde bereits hochgeladen.');
        const d = (await c.query(`INSERT INTO assistant_documents (tenant_id, assistant_id, filename, ext, size_bytes, sha256, content, uploaded_by) VALUES (app_tenant(), $1, $2, $3, $4, $5, $6, $7) RETURNING *`, [assistantId, name, ext, buffer.length, sha, buffer, userId])).rows[0];
        await c.query(`INSERT INTO audit_log (tenant_id, actor, action, detail) VALUES (app_tenant(), $1, 'dokument.hochgeladen', $2)`, [`user:${userId}`, JSON.stringify({ assistant: assistantId, document: d.id, ext, size: buffer.length })]);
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
