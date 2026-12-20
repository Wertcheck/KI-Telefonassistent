/* Verdrahtung des Konto-/Portal-Teils (identity, notify, assistants, billing, audit, API). Benötigt nur die Datenbank. */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createLimiter } from './ratelimit.mjs';
import { createAudit } from './modules/audit.mjs';
import { createNotify } from './modules/notify.mjs';
import { createIdentity } from './modules/identity.mjs';
import { createAssistants } from './modules/assistants.mjs';
import { createBilling } from './modules/billing.mjs';
import { createTeam } from './modules/team.mjs';
import { createOperator } from './modules/operator.mjs';
import { createMailer } from './modules/mailer.mjs';
import { createPayment } from './modules/payment.mjs';
import { createBotcheck } from './core/botcheck.mjs';
import { createApi } from './api.mjs';

export function createAccounts({ config, db, operatorDb = null, logger, limiter = createLimiter({ evict: true }) }) {
  const sweeper = setInterval(() => limiter.sweep(), 10 * 60e3); sweeper.unref();
  let openapi = { openapi: '3.1.0', info: { title: 'Telvo API', version: '0' }, paths: {} };
  try { openapi = JSON.parse(readFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../docs/openapi.json'), 'utf8')); } catch { /* Vertrag fehlt: Platzhalter */ }
  const audit = createAudit({ db, logger });
  const notify = createNotify({ db, config, logger });
  const identity = createIdentity({ db, config, notify, audit, logger });
  const assistants = createAssistants({ db, audit });
  const payment = createPayment({ config });
  const botcheck = createBotcheck({ config });
  const billing = createBilling({ db, config, notify, audit, payment });
  const team = createTeam({ db, notify, audit });
  const operator = operatorDb ? createOperator({ db: operatorDb }) : null;   // eigene Verbindung mit Rolle telvo_operator; ohne sie gibt es keine Betreiberschritte
  const purger = setInterval(() => notify.purgeOutbox().catch((e) => logger?.error?.('outbox.purge', { message: e.message })), 60 * 60e3); purger.unref();   // N12: abgelaufene Links löschen
  const mailer = createMailer({ db, config, logger });
  if (mailer.ready()) { const t = setInterval(() => mailer.dispatch().catch((e) => logger?.error?.('mail.dispatch', { message: e.message })), 15e3); t.unref(); }   // nur mit smtp + verifizierter Domain
  const handle = createApi({ config, identity, assistants, billing, payment, botcheck, team, operator, notify, audit, limiter, logger, openapi });
  return { handle, botcheck, payment, mailer, identity, assistants, billing, team, operator, notify, audit, limiter };
}
