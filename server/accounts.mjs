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
import { createApi } from './api.mjs';

export function createAccounts({ config, db, logger, limiter = createLimiter({ evict: true }) }) {
  const sweeper = setInterval(() => limiter.sweep(), 10 * 60e3); sweeper.unref();
  let openapi = { openapi: '3.1.0', info: { title: 'Telvo API', version: '0' }, paths: {} };
  try { openapi = JSON.parse(readFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../docs/openapi.json'), 'utf8')); } catch { /* Vertrag fehlt: Platzhalter */ }
  const audit = createAudit({ db, logger });
  const notify = createNotify({ db, config, logger });
  const identity = createIdentity({ db, config, notify, audit, logger });
  const assistants = createAssistants({ db, audit });
  const billing = createBilling({ db, config, notify, audit });
  const handle = createApi({ config, identity, assistants, billing, notify, audit, limiter, logger, openapi });
  return { handle, identity, assistants, billing, notify, audit, limiter };
}
