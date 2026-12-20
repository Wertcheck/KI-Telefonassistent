#!/usr/bin/env node
/* Render-Bootstrap für die ONLINE-DEMO (TELVO_ENV=demo). Nur node + pg. Idempotent und bei jedem Start sicher wiederholbar.
   Aufruf (render.yaml startCommand):  node scripts/render-bootstrap.mjs --start
     1. leitet aus EINEM Geheimnis (TELVO_DEMO_MASTER_SECRET, von Render erzeugt) alle Schlüssel/Passwörter ab (HMAC, getrennte Bezeichner; explizit gesetzte Variablen haben Vorrang),
     2. legt als Render-DB-Benutzer die Rollen telvo_owner/app/operator/provisioner an (Passwörter immer neu gesetzt), übergibt Datenbank und Schema an telvo_owner,
     3. migriert als telvo_owner (scripts-gleich: server/db/migrate.mjs, inkl. Mandantenkontext-Schlüssel),
     4. entfernt Demo-Mandanten, die älter als TELVO_DEMO_RETENTION_DAYS (Standard 7) sind,
     5. baut die Verbindungs-URLs (telvo_app, telvo_provisioner – eigene Worker-Rolle, KEIN Betreiberzugang) und startet server/index.mjs im selben Prozess.
   Weitere Aufrufe:  `... cleanup` (nur Aufräumen; der Server startet es alle 6 h als Kindprozess), ohne Argument: nur Schritte 1–4.
   Demo-Kompromiss: auf dem Free-Plan gibt es keinen Worker-Dienst; der Provisionierungs-Worker läuft deshalb im Webprozess (TELVO_PROVISIONING_WORKER=1) mit der eigenen DB-Rolle telvo_provisioner.
   Der Render-Datenbankbenutzer (Administrator) und das Master-Geheimnis liegen weiter in der Prozessumgebung; das ist für eine öffentlich erreichbare TEST-Demo mit Wegwerfdaten vertretbar, nicht für Produktion. */
import { createHmac } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { migrate } from '../server/db/migrate.mjs';
import { secretProblem } from '../server/core/secrets.mjs';

const ROLES = [
  ['telvo_owner', 'LOGIN NOSUPERUSER NOBYPASSRLS'],
  ['telvo_app', 'LOGIN NOSUPERUSER NOBYPASSRLS NOINHERIT'],
  ['telvo_operator', 'LOGIN NOSUPERUSER NOBYPASSRLS NOINHERIT'],
  ['telvo_provisioner', 'LOGIN NOSUPERUSER NOBYPASSRLS NOINHERIT'],
];

/** Ableitung: stabile, voneinander unabhängige Werte (≥ 43 Zeichen, besteht die Geheimnisprüfung von server/core/secrets.mjs). */
export function derive(master, label, { raw = false } = {}) {
  if (typeof master !== 'string' || master.length < 32) throw new Error('TELVO_DEMO_MASTER_SECRET fehlt oder ist kürzer als 32 Zeichen.');
  for (let i = 0; i < 50; i++) {
    const d = createHmac('sha256', master).update(`telvo-demo-v1:${label}:${i}`).digest();
    const v = raw ? d.toString('base64') : d.toString('base64url');
    if (raw || !secretProblem(v)) return v;   // praktisch immer im ersten Versuch
  }
  throw new Error('Ableitung fehlgeschlagen.');
}

/* Externe Render-Hostnamen (mit Punkt) verlangen TLS; die interne URL (ohne Punkt) nicht. Unix-Socket-URLs (lokaler Test, leerer Host) werden unverändert gelassen. */
const sslFix = (u) => { try { const x = new URL(u); const h = x.hostname; if (h && h.includes('.') && !['localhost', '127.0.0.1'].includes(h) && !x.searchParams.has('sslmode')) x.searchParams.set('sslmode', 'no-verify'); return x.toString(); } catch { return u; } };
const asUser = (adminUrl, user, pw) => { const m = /^(postgres(?:ql)?:\/\/)(?:[^@/]*@)?(.*)$/.exec(sslFix(adminUrl)); if (!m) throw new Error('DATABASE_URL hat kein postgres://-Format.'); return `${m[1]}${encodeURIComponent(user)}:${encodeURIComponent(pw)}@${m[2]}`; };

/** Gibt die abgeleiteten Umgebungswerte zurück (ohne process.env zu verändern). */
export function demoEnv(env) {
  const m = env.TELVO_DEMO_MASTER_SECRET;
  const d = (k, label = k, o) => env[k] || derive(m, label, o);
  return {
    NODE_ENV: 'production', TELVO_ENV: 'demo',
    TELVO_TENANT_CTX_KEY: d('TELVO_TENANT_CTX_KEY'), TELVO_DATA_KEY: d('TELVO_DATA_KEY', 'TELVO_DATA_KEY', { raw: true }), TELVO_HASH_SECRET: d('TELVO_HASH_SECRET'),
    TELVO_PAYMENT_EVENT_KEY: d('TELVO_PAYMENT_EVENT_KEY'), TELVO_PAYMENT_WEBHOOK_SECRET: d('TELVO_PAYMENT_WEBHOOK_SECRET'),
    TELVO_BOTCHECK: env.TELVO_BOTCHECK || 'basic', TELVO_PROVISIONING_WORKER: env.TELVO_PROVISIONING_WORKER || '1',
    TELVO_PAYMENT_DRIVER: env.TELVO_PAYMENT_DRIVER || 'sandbox', TELVO_TELEPHONY_DRIVER: env.TELVO_TELEPHONY_DRIVER || 'sandbox', TELVO_ASSIST_PROVIDER: env.TELVO_ASSIST_PROVIDER || 'fake', TELVO_MAIL_DRIVER: env.TELVO_MAIL_DRIVER || 'outbox',
  };
}
const pw = (env, role) => derive(env.TELVO_DEMO_MASTER_SECRET, 'dbpw:' + role);

export async function setupRoles(env, log = () => {}) {
  const admin = new pg.Client({ connectionString: sslFix(env.DATABASE_URL) });
  await admin.connect();
  try {
    for (const [role, attrs] of ROLES) {
      const lit = admin.escapeLiteral(pw(env, role));
      await admin.query(`DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${role}') THEN CREATE ROLE ${role} ${attrs}; END IF; END $$`);
      // nur das Passwort setzen: Attribute (NOCREATEDB/NOCREATEROLE …) darf der Nicht-Superuser von Render nicht ändern (PG16+: "permission denied to alter role"); beim Anlegen sind sie bereits per Voreinstellung aus
      await admin.query(`ALTER ROLE ${role} PASSWORD ${lit}`);
    }
    // Der Render-Benutzer muss Mitglied von telvo_owner sein, um Datenbank/Schema zu übergeben (idempotent, Fehler „bereits Mitglied“ gibt es nicht).
    await admin.query('GRANT telvo_owner TO CURRENT_USER').catch((e) => log('hinweis: GRANT telvo_owner: ' + e.message));
    const db = (await admin.query('SELECT current_database() AS d')).rows[0].d;
    try { await admin.query(`ALTER DATABASE ${admin.escapeIdentifier(db)} OWNER TO telvo_owner`); await admin.query('ALTER SCHEMA public OWNER TO telvo_owner'); }
    catch (e) {   // Falls der Render-Benutzer die Eigentümerschaft nicht übergeben darf: telvo_owner bekommt die nötigen Rechte direkt (Tabellen gehören trotzdem telvo_owner)
      log('hinweis: Eigentümerwechsel nicht möglich (' + e.message + ') – vergebe Rechte direkt');
      await admin.query(`GRANT ALL ON DATABASE ${admin.escapeIdentifier(db)} TO telvo_owner`); await admin.query('GRANT ALL ON SCHEMA public TO telvo_owner');
    }
    log('rollen bereit');
  } finally { await admin.end(); }
}

export async function runMigrations(env, log = () => {}) {
  const e = { ...env, ...demoEnv(env) };
  return migrate({ connectionString: asUser(env.DATABASE_URL, 'telvo_owner', pw(env, 'telvo_owner')) }, { log, tenantCtxKey: e.TELVO_TENANT_CTX_KEY });
}

/** Entfernt Demo-Mandanten (inkl. Konten) nach Ablauf der Frist über den vorgesehenen Löschpfad (operator_erase_tenant als telvo_owner). */
export async function cleanup(env, log = () => {}) {
  const days = Math.max(1, Math.min(60, Number(env.TELVO_DEMO_RETENTION_DAYS) || 7));
  const c = new pg.Client({ connectionString: asUser(env.DATABASE_URL, 'telvo_owner', pw(env, 'telvo_owner')) });
  await c.connect();
  let n = 0;
  try {
    const old = (await c.query(`SELECT id FROM tenants WHERE created_at < now() - make_interval(days => $1)`, [days])).rows;
    for (const t of old) {
      try {
        await c.query('BEGIN');
        await c.query(`UPDATE tenants SET deletion_requested_at = now() - interval '15 days' WHERE id = $1`, [t.id]);   // nur telvo_owner darf rückdatieren (Trigger deletion_guard)
        await c.query(`SELECT operator_erase_tenant($1, 'demo-cleanup')`, [t.id]);
        await c.query('COMMIT'); n++;
      } catch (e) { await c.query('ROLLBACK').catch(() => {}); log('cleanup: Mandant übersprungen: ' + e.message); }
    }
    const u = await c.query(`DELETE FROM users WHERE created_at < now() - make_interval(days => $1) AND NOT EXISTS (SELECT 1 FROM memberships m WHERE m.user_id = users.id)`, [days]).catch((e) => { log('cleanup: Konten: ' + e.message); return { rowCount: 0 }; });
    await c.query("SELECT operator_purge_expired('demo-cleanup')").catch((e) => log('cleanup: Aufbewahrungsfristen: ' + e.message));   // reguläre Fristen (retention_policies) für mandantenlose Daten
    log(`cleanup: ${n} Demo-Mandanten, ${u.rowCount} verwaiste Konten entfernt (älter als ${days} Tage)`);
  } finally { await c.end(); }
  return n;
}

export async function bootstrap(env = process.env, log = (m) => console.log('[bootstrap] ' + m)) {
  if (!env.DATABASE_URL) throw new Error('DATABASE_URL fehlt (render.yaml: fromDatabase).');
  await setupRoles(env, log);
  const applied = await runMigrations(env, log);
  log(`migrationen: ${applied.length} neu angewendet`);
  await cleanup(env, log).catch((e) => log('cleanup fehlgeschlagen: ' + e.message));
}

/** Setzt die Prozessumgebung für den Server (nur nicht gesetzte Werte) und liefert die DB-URLs. */
export function applyServerEnv(env = process.env) {
  const d = demoEnv(env);
  for (const [k, v] of Object.entries(d)) if (!env[k] || k === 'NODE_ENV' || k === 'TELVO_ENV') env[k] = v;
  env.TELVO_DATABASE_URL = asUser(env.DATABASE_URL, 'telvo_app', pw(env, 'telvo_app'));
  env.TELVO_PROVISIONER_DATABASE_URL = asUser(env.DATABASE_URL, 'telvo_provisioner', pw(env, 'telvo_provisioner'));
  delete env.TELVO_OPERATOR_DATABASE_URL;   // Demo: keine Betreiberverbindung
  env.TELVO_DEMO_CLEANUP = '1';
  if (!env.TELVO_PORTAL_BASE_URL && env.TELVO_ALLOWED_ORIGINS) env.TELVO_PORTAL_BASE_URL = env.TELVO_ALLOWED_ORIGINS.split(',')[0].trim().replace(/\/$/, '') + '/KI-Telefonassistent/portal/';
}

if (process.argv[1] && fileURLToPath(import.meta.url) === fileURLToPath(new URL('file:///' + process.argv[1].replace(/\\/g, '/').replace(/^\//, '')))) {
  const arg = process.argv[2];
  try {
    if (arg === 'cleanup') await cleanup(process.env, (m) => console.log('[bootstrap] ' + m));
    else {
      await bootstrap();
      if (arg === '--start') { applyServerEnv(); await import('../server/index.mjs'); }
    }
  } catch (e) { console.error('[bootstrap] FEHLER: ' + e.message); process.exit(1); }
}
