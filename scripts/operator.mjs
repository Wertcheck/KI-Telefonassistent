#!/usr/bin/env node
/* Betreiber-Werkzeug (Telvo-intern, kein Kundenzugriff): Schritte, die bewusst NICHT per Kunden-API möglich sind.
     node scripts/operator.mjs confirm-subscription <tenantId>            Tarifwahl als Vertrag bestätigen (Provider „manuell“, Rechnung)
     node scripts/operator.mjs activate <tenantId> <assistantId>          Assistent nach Einrichtung von Rufnummer/Weiterleitung freischalten
     node scripts/operator.mjs reject <tenantId> <assistantId> "Grund"    Aktivierungsanfrage ablehnen
   Benötigt TELVO_DATABASE_URL (Laufzeitrolle, RLS gilt) und die üblichen Server-Variablen. Jeder Schritt wird im Audit-Log des Mandanten protokolliert. */
import { loadConfig } from '../server/config.mjs';
import { createDb } from '../server/db/index.mjs';
import { createAccounts } from '../server/accounts.mjs';

const [cmd, tenantId, assistantId, note] = process.argv.slice(2);
const config = loadConfig(process.env);
if (!config.db.configured) { console.error('TELVO_DATABASE_URL fehlt.'); process.exit(2); }
const db = createDb({ connectionString: config.db.url });
const acc = createAccounts({ config, db, logger: { info() {}, warn() {}, error: console.error } });
const who = `operator:${process.env.USERNAME || process.env.USER || 'unbekannt'}`;
try {
  let out;
  if (cmd === 'confirm-subscription' && tenantId) out = await acc.billing.operatorConfirm(tenantId, who);
  else if (cmd === 'activate' && tenantId && assistantId) out = await acc.assistants.operatorActivate(tenantId, assistantId, who);
  else if (cmd === 'reject' && tenantId && assistantId) out = await acc.assistants.operatorReject(tenantId, assistantId, note, who);
  else { console.error('Aufruf: operator.mjs confirm-subscription <tenantId> | activate <tenantId> <assistantId> | reject <tenantId> <assistantId> "Grund"'); process.exit(2); }
  console.log(JSON.stringify(out));
} catch (e) { console.error(e.message); process.exitCode = 1; }
finally { await db.close(); }
