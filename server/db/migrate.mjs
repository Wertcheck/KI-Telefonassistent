/* Migrationsrunner: nummerierte SQL-Dateien, je Datei eine Transaktion, Prüfsumme, Advisory-Lock gegen paralleles Migrieren.
   Läuft als telvo_owner (nie als Laufzeitrolle) in einem eigenen Deploy-Schritt, nicht beim Anwendungsstart. */
import { readdir, readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { resolveTenantCtxKey } from '../core/tenantctx.mjs';

export const MIGRATIONS_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../migrations');
const LOCK_KEY = 7340211;

export async function migrate(poolOptions, { dir = MIGRATIONS_DIR, log = () => {}, tenantCtxKey } = {}) {
  const ctxKey = tenantCtxKey || resolveTenantCtxKey();      // Produktion ohne Schlüssel: Abbruch VOR jeder Änderung
  const files = (await readdir(dir)).filter((f) => /^\d{4}_[a-z0-9_]+\.sql$/.test(f)).sort();
  const client = new pg.Client(poolOptions);
  await client.connect();
  const applied = [];
  try {
    await client.query('SELECT pg_advisory_lock($1)', [LOCK_KEY]);
    await client.query(`CREATE TABLE IF NOT EXISTS schema_migrations (version text PRIMARY KEY, checksum text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now())`);
    const done = new Map((await client.query('SELECT version, checksum FROM schema_migrations')).rows.map((r) => [r.version, r.checksum]));
    for (const f of files) {
      const sql = await readFile(path.join(dir, f), 'utf8');
      const sum = createHash('sha256').update(sql).digest('hex');
      if (done.has(f)) {
        if (done.get(f) !== sum) throw new Error(`Migration ${f} wurde nach der Anwendung verändert (Prüfsumme weicht ab).`);
        continue;
      }
      try {
        await client.query('BEGIN');
        await client.query(sql);
        await client.query('INSERT INTO schema_migrations (version, checksum) VALUES ($1, $2)', [f, sum]);
        await client.query('COMMIT');
      } catch (e) { await client.query('ROLLBACK'); throw new Error(`Migration ${f} fehlgeschlagen: ${e.message}`); }
      applied.push(f); log(`migration angewendet: ${f}`);
    }
    // Schlüssel des signierten Mandantenkontexts (Migration 0011) installieren bzw. wechseln (altes Material bleibt als „prev“ gültig, bis retire ausgeführt wird)
    if ((await client.query("SELECT to_regproc('install_tenant_ctx_key') IS NOT NULL AS ok")).rows[0].ok) {
      const r = (await client.query('SELECT install_tenant_ctx_key($1) AS s', [ctxKey])).rows[0].s;
      if (r !== 'unveraendert') log(`Mandantenkontext-Schlüssel ${r}`);
    }
  } finally {
    try { await client.query('SELECT pg_advisory_unlock($1)', [LOCK_KEY]); } catch { /* Verbindung wird ohnehin geschlossen */ }
    await client.end();
  }
  return applied;
}
