/* Verdrahtung des Konto-/Portal-Teils (identity, notify, assistants, billing, audit, API). Benötigt nur die Datenbank. */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createLimiter } from './ratelimit.mjs';
import { createAudit } from './modules/audit.mjs';
import { createNotify } from './modules/notify.mjs';
import { createIdentity } from './modules/identity.mjs';
import { createAssistants } from './modules/assistants.mjs';
import { createCalls } from './modules/calls.mjs';
import { createBilling } from './modules/billing.mjs';
import { createTeam } from './modules/team.mjs';
import { createOperator } from './modules/operator.mjs';
import { createMailer } from './modules/mailer.mjs';
import { createProvisioning } from './modules/provisioning.mjs';
import { createDocuments } from './modules/documents.mjs';
import { createTelephony } from './providers/telephony.mjs';
import { createPayment } from './modules/payment.mjs';
import { createTelephonyOps } from './modules/telephony-ops.mjs';
import { createBotcheck } from './core/botcheck.mjs';
import { createPlatform } from './modules/platform.mjs';
import { createAssist } from './assist/index.mjs';
import { createApi } from './api.mjs';

export function createAccounts({ config, db, operatorDb = null, provisionerDb = null, logger, limiter = createLimiter({ evict: true }) }) {
  const sweeper = setInterval(() => limiter.sweep(), 10 * 60e3); sweeper.unref();
  let openapi = { openapi: '3.1.0', info: { title: 'Telvo API', version: '0' }, paths: {} };
  try { openapi = JSON.parse(readFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../docs/openapi.json'), 'utf8')); } catch { /* Vertrag fehlt: Platzhalter */ }
  const audit = createAudit({ db, logger });
  const notify = createNotify({ db, config, logger });
  const identity = createIdentity({ db, config, notify, audit, logger });
  const assistants = createAssistants({ db, audit });
  const calls = createCalls({ db, audit, config });
  const payment = createPayment({ config });
  const botcheck = createBotcheck({ config, db, logger });
  const billing = createBilling({ db, config, notify, audit, payment });
  const team = createTeam({ db, notify, audit });
  const operator = operatorDb ? createOperator({ db: operatorDb, eventKey: config.payment.eventKey }) : null;   // eigene Verbindung mit Rolle telvo_operator; ohne sie gibt es keine Betreiberschritte
  const purger = setInterval(() => notify.purgeOutbox().catch((e) => logger?.error?.('outbox.purge', { message: e.message })), 60 * 60e3); purger.unref();   // N12: abgelaufene Links löschen
  const mailer = createMailer({ db, config, logger });
  if (mailer.ready()) { const t = setInterval(() => mailer.dispatch().catch((e) => logger?.error?.('mail.dispatch', { message: e.message })), 15e3); t.unref(); }   // nur mit smtp + verifizierter Domain
  const telephony = createTelephony({ config });
  const telephonyOps = createTelephonyOps({ db, config, telephony, notify, logger });
  if (config.telephony.driver !== 'none') { const t = setInterval(() => telephonyOps.processDue().then(() => telephonyOps.maintenance()).catch((e) => logger?.error?.('telefonie.wartung', { message: e.message })), 60e3); t.unref(); }   // Ereignis-Wiederholung, Ruhezeiten, Pool-Warnung
  const provisioning = createProvisioning({ db, operatorDb, provisionerDb, config, telephony, notify, audit, logger, assistants });
  const documents = createDocuments({ db, audit });
  if (config.provisioningWorker) { const t = setInterval(() => provisioning.tick().then(() => provisioning.activationTick()).then(() => provisioning.maintenanceTick()).catch((e) => logger?.error?.('provisioning.tick', { message: e.message })), 5e3); t.unref(); }
  if (config.payment.autoVerify && operator && config.provisioningWorker) { const t = setInterval(() => operator.autoVerifyPayments({ logger }).catch((e) => logger?.error?.('payment.autoverify', { message: e.message })), 30e3); t.unref(); }   // Standard AUS (TELVO_PAYMENT_AUTOVERIFY=1)
  const platform = createPlatform({ db, config });
  const assist = createAssist({ config, db, assistants, provisioning, billing, audit, botcheck, limiter, logger });   // Telvo Assist (Kern; docs/telvo-assist.md)
  const handle = createApi({ assist, platform, calls, config, identity, assistants, billing, payment, botcheck, provisioning, documents, team, operator, notify, audit, limiter, telephonyOps, mailer, logger, openapi });
  return { handle, assist, platform, calls, telephonyOps, provisioning, documents, telephony, botcheck, payment, mailer, identity, assistants, billing, team, operator, notify, audit, limiter };
}
