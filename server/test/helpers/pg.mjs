/* Testhilfe: frische Datenbank je Testdatei in einem lokalen Testcluster (scripts/test-pg.sh). Ohne TELVO_TEST_PG_HOST → null (Tests werden übersprungen). */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { createDb } from '../../db/index.mjs';
import { migrate } from '../../db/migrate.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

/** isolated: true → Produktionsabbild (Kunden-Rolle darf claim_provisioning_job NICHT ausführen). Standard: Einzelprozess-Entwicklungsmodus (db/allow-shared-worker.sql) für ältere Tests. */
export async function testDb({ isolated = false } = {}) {
  const host = process.env.TELVO_TEST_PG_HOST; if (!host) return null;
  const port = Number(process.env.TELVO_TEST_PG_PORT || 5432);
  const name = 'telvo_t_' + randomBytes(5).toString('hex');
  const admin = { host, port, user: process.env.TELVO_TEST_PG_ADMIN || 'postgres', database: 'postgres' };
  for (let k = 0; ; k++) {   // parallele Testdateien führen die Rollen-Einrichtung gleichzeitig aus („tuple concurrently updated“) → wiederholen
    try {
    execFileSync('psql', ['-h', host, '-p', String(port), '-U', admin.user, '-d', 'postgres', '-q', '-v', 'ON_ERROR_STOP=1', '-f', path.join(ROOT, 'db/setup-roles.sql')], { stdio: 'pipe' });
      break;
    } catch (e) { if (k >= 4) throw e; await new Promise((r) => setTimeout(r, 150 * (k + 1))); }
  }
  const a = new pg.Client(admin); await a.connect();
  await a.query(`CREATE DATABASE ${name} OWNER telvo_owner`); await a.end();
  const base = { host, port, database: name };
  await migrate({ ...base, user: 'telvo_owner' });
  if (!isolated) { const o = new pg.Client({ ...base, user: 'telvo_owner' }); await o.connect(); await o.query(readFileSync(path.join(ROOT, 'db/allow-shared-worker.sql'), 'utf8')); await o.end(); }
  const db = createDb({ ...base, user: 'telvo_app', max: 1 });          // max 1: erzwingt Wiederverwendung derselben Verbindung (Pooling-Test)
  const db4 = createDb({ ...base, user: 'telvo_app', max: 4 });
  const dbOp = createDb({ ...base, user: 'telvo_operator', max: 2 });
  const dbProv = createDb({ ...base, user: 'telvo_provisioner', max: 2 });   // Worker-Rolle (Migration 0006)   // Betreiberrolle: nur operator_*-Funktionen
  return {
    db, db4, dbOp, dbProv, base, name,
    owner: () => { const c = new pg.Client({ ...base, user: 'telvo_owner' }); return c.connect().then(() => c); },
    async drop() {
      await db.close(); await db4.close(); await dbOp.close(); await dbProv.close();
      const c = new pg.Client(admin); await c.connect(); await c.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`); await c.end();
    },
  };
}
