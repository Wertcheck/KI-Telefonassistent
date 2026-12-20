#!/usr/bin/env node
/* Betreiber-Werkzeug (Telvo-intern, kein Kundenzugriff). Verbindet sich mit der EIGENEN Betreiberrolle telvo_operator (TELVO_OPERATOR_DATABASE_URL),
   die nur die operator_*-Funktionen ausführen darf (Migration 0004). Jeder Schritt wird im Audit-Log des Mandanten bzw. im Betreiberprotokoll festgehalten.
     node scripts/operator.mjs requests                                     offene Aktivierungsanfragen (mandantenübergreifend)
     node scripts/operator.mjs confirm-subscription <tenantId>             Tarifwahl als Vertrag bestätigen (Provider „manuell“, Rechnung)
     node scripts/operator.mjs activate <tenantId> <assistantId>           Assistent nach Einrichtung von Rufnummer/Weiterleitung freischalten
     node scripts/operator.mjs reject <tenantId> <assistantId> "Grund"     Aktivierungsanfrage ablehnen
     node scripts/operator.mjs due-erasures                                 Mandanten, deren Löschkarenz (14 Tage) abgelaufen ist
     node scripts/operator.mjs erase <tenantId>                             Mandanten endgültig löschen (nur nach Karenz; unwiderruflich) */
import { createDb } from '../server/db/index.mjs';
import { createOperator } from '../server/modules/operator.mjs';

const [cmd, tenantId, assistantId, note] = process.argv.slice(2);
const url = process.env.TELVO_OPERATOR_DATABASE_URL;
if (!url) { console.error('TELVO_OPERATOR_DATABASE_URL fehlt (Verbindung mit der Rolle telvo_operator).'); process.exit(2); }
const db = createDb({ connectionString: url, max: 1 });
const op = createOperator({ db });
const who = `operator:${process.env.USERNAME || process.env.USER || 'unbekannt'}`;
try {
  let out;
  if (cmd === 'requests') out = await op.openRequests();
  else if (cmd === 'due-erasures') out = await op.dueErasures();
  else if (cmd === 'confirm-subscription' && tenantId) out = await op.confirmSubscription(tenantId, who);
  else if (cmd === 'activate' && tenantId && assistantId) out = await op.activate(tenantId, assistantId, who);
  else if (cmd === 'reject' && tenantId && assistantId) out = await op.reject(tenantId, assistantId, note, who);
  else if (cmd === 'erase' && tenantId) out = await op.erase(tenantId, who);
  else { console.error('Aufruf: siehe Kopfkommentar von scripts/operator.mjs'); process.exit(2); }
  console.log(JSON.stringify(out));
} catch (e) { console.error(e.message); process.exitCode = 1; }
finally { await db.close(); }
