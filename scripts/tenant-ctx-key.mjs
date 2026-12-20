#!/usr/bin/env node
/* Schlüssel des signierten Mandantenkontexts (Migration 0011) in der Datenbank verwalten. Läuft als telvo_owner (TELVO_OWNER_DATABASE_URL), nie als Laufzeitrolle.
     node scripts/tenant-ctx-key.mjs install   installiert TELVO_TENANT_CTX_KEY (neuer Wert → bisheriger bleibt als „prev“ gültig)
     node scripts/tenant-ctx-key.mjs retire    entfernt den vorherigen Schlüssel (nach vollständigem Ausrollen des neuen)
   Rotation ohne Ausfall: 1) install mit NEUEM Schlüssel (altes Material gilt weiter) → 2) Dienste mit neuem TELVO_TENANT_CTX_KEY neu starten → 3) retire. */
import pg from 'pg';
import { resolveTenantCtxKey } from '../server/core/tenantctx.mjs';
import { secretProblem } from '../server/core/secrets.mjs';

const [cmd] = process.argv.slice(2);
const url = process.env.TELVO_OWNER_DATABASE_URL;
if (!['install', 'retire'].includes(cmd) || !url) { console.error('Aufruf: TELVO_OWNER_DATABASE_URL=… [TELVO_TENANT_CTX_KEY=…] node scripts/tenant-ctx-key.mjs install|retire'); process.exit(2); }
const c = new pg.Client({ connectionString: url }); await c.connect();
try {
  if (cmd === 'install') {
    const key = resolveTenantCtxKey(process.env);
    if (process.env.NODE_ENV === 'production') { const p = secretProblem(key); if (p) { console.error(`TELVO_TENANT_CTX_KEY: ${p}`); process.exit(2); } }
    console.log('Mandantenkontext-Schlüssel:', (await c.query('SELECT install_tenant_ctx_key($1) AS s', [key])).rows[0].s);
  } else console.log('vorheriger Schlüssel entfernt:', (await c.query('SELECT retire_tenant_ctx_prev_key() AS r')).rows[0].r);
} finally { await c.end(); }
