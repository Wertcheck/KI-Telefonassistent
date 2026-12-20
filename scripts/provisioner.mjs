#!/usr/bin/env node
/* Eigenständiger Provisionierungs-Worker (Produktion: eigener Prozess, getrennt vom Webserver).
   - Kunden-Schritte (Prüfung, Provisionierung, Test) laufen mit der Laufzeitrolle telvo_app (TELVO_DATABASE_URL).
   - Die Aktivierung freigegebener Live-Aufträge läuft ausschließlich mit der Betreiberrolle telvo_operator (TELVO_OPERATOR_DATABASE_URL);
     die Datenbank prüft Freigabe, Test, Pool-Rufnummer und aktiven, nicht simulierten Vertrag selbst (operator_activate_job).
   Ohne TELVO_OPERATOR_DATABASE_URL läuft nur der Kunden-Teil; freigegebene Aufträge bleiben dann bewusst im Status „activating“.
   Start:  node scripts/provisioner.mjs        (Intervall TELVO_PROVISIONER_INTERVAL_MS, Standard 5000) */
import { loadConfig } from '../server/config.mjs';
import { createLogger } from '../server/logger.mjs';
import { createDb } from '../server/db/index.mjs';
import { createAccounts } from '../server/accounts.mjs';

const config = loadConfig(); const logger = createLogger();
if (!config.db.configured) { console.error('TELVO_DATABASE_URL fehlt.'); process.exit(2); }
const db = createDb({ connectionString: config.db.url, max: config.db.poolMax, statementTimeoutMs: config.db.statementTimeoutMs });
const operatorDb = config.db.operatorUrl ? createDb({ connectionString: config.db.operatorUrl, max: 2 }) : null;
const acc = createAccounts({ config: { ...config, provisioningWorker: false }, db, operatorDb, logger });
logger.info('provisioner.start', { aktivierung: Boolean(operatorDb), telefonie: config.telephony.driver });
const every = Math.max(1000, Number(process.env.TELVO_PROVISIONER_INTERVAL_MS) || 5000);
let busy = false;
const timer = setInterval(async () => {
  if (busy) return; busy = true;
  try { await acc.provisioning.tick(); await acc.provisioning.activationTick(); } catch (e) { logger.error('provisioner.fehler', { message: e.message }); } finally { busy = false; }
}, every);
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, async () => { clearInterval(timer); await db.close(); if (operatorDb) await operatorDb.close(); process.exit(0); });
