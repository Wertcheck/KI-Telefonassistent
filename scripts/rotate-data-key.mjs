#!/usr/bin/env node
/* Schlüsselrotation für ruhende Geheimnisse (TOTP-Secrets). Ablauf:
   1. Neuen Schlüssel erzeugen:  node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
   2. TELVO_DATA_KEY=<neu>, TELVO_DATA_KEY_PREV=<alt> setzen, Dienst neu starten (entschlüsselt weiter mit beiden).
   3. Dieses Skript ausführen (TELVO_DATABASE_URL, gleiche Schlüsselvariablen): verschlüsselt alle Werte mit dem neuen Schlüssel neu.
   4. Danach TELVO_DATA_KEY_PREV entfernen. Trocken: --dry (zählt nur). Mail-Links in der Outbox laufen binnen 7 Tagen ab und werden bereinigt. */
import { createDb } from '../server/db/index.mjs';
import { loadConfig } from '../server/config.mjs';
import { encrypt, decrypt } from '../server/core/security.mjs';

const dry = process.argv.includes('--dry');
const cfg = loadConfig(process.env);
if (!cfg.db.configured) { console.error('TELVO_DATABASE_URL fehlt.'); process.exit(2); }
const db = createDb({ connectionString: cfg.db.url, max: 1 });
let n = 0, bad = 0;
try {
  const rows = await db.system(async (c) => (await c.query('SELECT id, totp_secret_enc FROM users WHERE totp_secret_enc IS NOT NULL')).rows);
  for (const r of rows) {
    let plain; try { plain = decrypt(r.totp_secret_enc, cfg.dataKeys); } catch { bad++; continue; }
    if (!dry) await db.system((c) => c.query('UPDATE users SET totp_secret_enc = $2 WHERE id = $1', [r.id, encrypt(plain, cfg.dataKey)]));
    n++;
  }
  console.log(JSON.stringify({ neuVerschluesselt: dry ? 0 : n, pruefbar: n, nichtEntschluesselbar: bad, trocken: dry }));
  if (bad) process.exitCode = 1;
} finally { await db.close(); }
