/* PostgreSQL-Zugriff (Treiber `pg`, CTO-Entscheidung 2). Mandantenkontext ausschließlich über withTenant():
   BEGIN → Kontext (app.tenant_id/-exp/-sig, transaktionslokal, HMAC-signiert – Migration 0011) → Arbeit → COMMIT/ROLLBACK.
   Der Kontext verfällt mit der Transaktion und kann nicht auf die nächste Nutzung der Pool-Verbindung durchsickern; jede Transaktion überschreibt
   alle Kontextvariablen (auch bei früher gesetzten Sitzungswerten). Ohne gültige Signatur liefert app_tenant() NULL (keine Zeilen). */
import pg from 'pg';
import { randomUUID } from 'node:crypto';
import { createContextSigner, resolveTenantCtxKey } from '../core/tenantctx.mjs';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export const isUuid = (v) => typeof v === 'string' && UUID.test(v);

/** @param {object} o pg-Pool-Optionen (connectionString oder host/port/user/…) plus statementTimeoutMs, idleInTxMs */
export function createDb({ statementTimeoutMs = 5000, idleInTxMs = 10000, max = 10, tenantCtxKey, ...poolOptions } = {}) {
  const signer = createContextSigner(tenantCtxKey || resolveTenantCtxKey());
  const pool = new pg.Pool({ max, statement_timeout: statementTimeoutMs, idle_in_transaction_session_timeout: idleInTxMs, ...poolOptions });
  pool.on('error', () => {});                 // Fehler idle-Verbindungen dürfen den Prozess nicht beenden

  async function run(setup, fn) {
    const client = await pool.connect();
    let broken = false;
    try {
      await client.query('BEGIN');
      if (setup) await client.query(setup.text, setup.values);
      const out = await fn(client);
      await client.query('COMMIT');
      return out;
    } catch (e) {
      try { await client.query('ROLLBACK'); } catch { broken = true; }
      throw e;
    } finally { client.release(broken); }      // defekte Verbindung wird verworfen, nicht zurück in den Pool gegeben
  }

  /** Setzt ALLE Kontextvariablen transaktionslokal (leer, wenn nicht benötigt) – überschreibt auch Sitzungswerte aus früheren Nutzungen der Verbindung. */
  function ctxSetup(userId, tenantId, system = false) {
    const t = signer.sign('T', tenantId), u = signer.sign('U', userId), s = signer.sign('S', system ? 'system' : '');   // „S“ nur in db.system(): Zugriff auf Identitäts-/Mail-Tabellen
    return { text: `SELECT set_config('app.tenant_id', $1, true), set_config('app.tenant_exp', $2, true), set_config('app.tenant_sig', $3, true),
                           set_config('app.user_id', $4, true), set_config('app.user_exp', $5, true), set_config('app.user_sig', $6, true),
                           set_config('app.sys_exp', $7, true), set_config('app.sys_sig', $8, true)`, values: [t.id, t.exp, t.sig, u.id, u.exp, u.sig, s.exp, s.sig] };
  }

  return {
    pool,
    /** Einziger Weg zu mandantenbezogenen Daten. tenantId muss vertrauenswürdig serverseitig bestimmt sein. */
    withTenant(tenantId, fn) {
      if (!isUuid(tenantId)) return Promise.reject(new Error('Ungültige Mandanten-ID.'));
      return run(ctxSetup(null, tenantId), fn);
    },
    /** Benutzerkontext (app.user_id, transaktionslokal) – z. B. für die eigene Mandantenliste und register_account(). Optional zusätzlich ein Mandant. */
    withUser(userId, fn, tenantId = null) {
      if (!isUuid(userId) || (tenantId !== null && !isUuid(tenantId))) return Promise.reject(new Error('Ungültige ID.'));
      return run(ctxSetup(userId, tenantId), fn);
    },
    /** Prüft, ob die Datenbank den Anwendungsschlüssel akzeptiert (Schlüssel installiert/abgestimmt). Wirft NIE; false = Mandantenzugriffe würden fail-closed leer bleiben. */
    async contextKeyOk() {
      try {
        const id = randomUUID();
        return await this.withTenant(id, async (c) => (await c.query('SELECT app_tenant() AS t, app_user() AS u')).rows[0].t === id) && await this.system(async (c) => (await c.query('SELECT app_system() AS s')).rows[0].s === true);
      } catch { return false; }
    },
    /** Ohne Mandantenkontext. Nur für die SECURITY-DEFINER-Funktionen (create_tenant, resolve_route, register_webhook_delivery). */
    system(fn) { return run(ctxSetup(null, null, true), fn); },
    async close() { await pool.end(); },
  };
}
