#!/usr/bin/env node
/* Eigenständiger Provisionierungs-Worker (Produktion: eigener Prozess, getrennt vom Webserver).
   - Kunden-Schritte (Prüfung, Provisionierung, Test) laufen mit der Laufzeitrolle telvo_app (TELVO_DATABASE_URL).
   - Die Aktivierung freigegebener Live-Aufträge läuft ausschließlich mit der Betreiberrolle telvo_operator (TELVO_OPERATOR_DATABASE_URL);
     die Datenbank prüft Freigabe, Test, Pool-Rufnummer und aktiven, nicht simulierten Vertrag selbst (operator_activate_job).
   Der Kunden-Teil läuft mit der EIGENEN Rolle telvo_provisioner (TELVO_PROVISIONER_DATABASE_URL, Migration 0006); Fallback auf telvo_app nur außerhalb Produktion.
   Wartung: abgelaufene Übergabe-/Bot-Token (Worker-Rolle) und – mit Betreiberverbindung – Aufbewahrungsfristen (operator_purge_expired, höchstens alle 6 h).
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
// Eigene Worker-Rolle (Migration 0006): Produktion verlangt TELVO_PROVISIONER_DATABASE_URL (Rolle telvo_provisioner) oder die ausdrückliche Ausnahme TELVO_ALLOW_SHARED_WORKER_ROLE=1.
if (config.production && !config.db.provisionerUrl && !config.allowSharedWorkerRole) { console.error('TELVO_PROVISIONER_DATABASE_URL fehlt (Rolle telvo_provisioner). Ausnahme nur bewusst: TELVO_ALLOW_SHARED_WORKER_ROLE=1.'); process.exit(2); }
const provisionerDb = config.db.provisionerUrl ? createDb({ connectionString: config.db.provisionerUrl, max: 3, statementTimeoutMs: config.db.statementTimeoutMs }) : null;
const acc = createAccounts({ config: { ...config, provisioningWorker: false }, db, operatorDb, provisionerDb, logger });
logger.info('provisioner.start', { aktivierung: Boolean(operatorDb), eigene_rolle: Boolean(provisionerDb), telefonie: config.telephony.driver });
const every = Math.max(1000, Number(process.env.TELVO_PROVISIONER_INTERVAL_MS) || 5000);
let busy = false;
const timer = setInterval(async () => {
  if (busy) return; busy = true;
  try { await acc.provisioning.tick(); await acc.provisioning.activationTick(); await acc.provisioning.maintenanceTick(); if (config.payment.autoVerify && acc.operator) await acc.operator.autoVerifyPayments({ logger }); } catch (e) { logger.error('provisioner.fehler', { message: e.message }); } finally { busy = false; }
}, every);
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, async () => { clearInterval(timer); await db.close(); if (operatorDb) await operatorDb.close(); if (provisionerDb) await provisionerDb.close(); process.exit(0); });
