import { loadConfig } from './config.mjs';
import { createLogger } from './logger.mjs';
import { createApp } from './app.mjs';
import { createMockProvider } from './providers/mock.mjs';
import { createSipgateProvider } from './providers/sipgate.mjs';

const config = loadConfig();
const logger = createLogger();
let provider;
if (config.provider === 'sipgate') {
  const s = config.sipgate;
  if (!s.apiBase || !s.flowId || !s.token) throw new Error('SIPGATE_API_BASE, SIPGATE_FLOW_ID und SIPGATE_TOKEN sind erforderlich.');
  provider = createSipgateProvider(s);
} else provider = createMockProvider();

let voice = null, db = null, api = null;
if (config.db.configured) {
  const { createDb } = await import('./db/index.mjs');
  const { platformRepo } = await import('./db/repos.mjs');
  db = createDb({ tenantCtxKey: config.tenantCtxKey, connectionString: config.db.url, max: config.db.poolMax, statementTimeoutMs: config.db.statementTimeoutMs });
  const { createAccounts } = await import('./accounts.mjs');
  const operatorDb = config.devOperator && config.db.operatorUrl ? createDb({ tenantCtxKey: config.tenantCtxKey, connectionString: config.db.operatorUrl, max: 2 }) : null;   // Betreiberverbindung nur lokal/Test für die Dev-Endpunkte
  const provisionerDb = config.provisioningWorker && config.db.provisionerUrl ? createDb({ tenantCtxKey: config.tenantCtxKey, connectionString: config.db.provisionerUrl, max: 3, statementTimeoutMs: config.db.statementTimeoutMs }) : null;   // eigene Worker-Rolle (telvo_provisioner)
  api = createAccounts({ config, db, operatorDb, provisionerDb, logger }).handle;
  if (!(await db.contextKeyOk())) logger.error('db.mandantenkontext_schluessel', { hinweis: 'TELVO_TENANT_CTX_KEY passt nicht zur Datenbank (node scripts/tenant-ctx-key.mjs install) oder Migration 0011 fehlt: Mandantenzugriffe bleiben leer (fail-closed).' });
  logger.info('konto_api.bereit', { zahlung: config.paymentDriver, mail: config.mailDriver });
} else logger.info('konto_api.nicht_konfiguriert', { fehlt: 'TELVO_DATABASE_URL' });
if (config.voice.configured) {
  const { platformRepo } = await import('./db/repos.mjs');
  const { createLiveClient } = await import('./voice/openai-live.mjs');
  const { createVoiceService } = await import('./voice/service.mjs');
  const client = createLiveClient({ apiKey: config.voice.apiKey, baseUrl: config.voice.baseUrl, allowReal: config.voice.allowReal, model: config.voice.model });
  voice = createVoiceService({ config, db, platform: platformRepo(db), client, logger });
  logger.info('voice.bereit', { model: config.voice.model, real: client.real });
} else logger.info('voice.nicht_konfiguriert', { fehlt: config.voice.missing.join(',') });

for (const i of (await import('./integrations.mjs')).integrationReport(config)) logger.info('integration', i);
const app = createApp({ config, provider, logger, voice, api });
app.server.listen(config.port, config.host || undefined, () => logger.info('server.start', { port: config.port, provider: provider.name, mode: config.mock ? 'simulation' : 'live' }));
if (config.demo && process.env.TELVO_DEMO_CLEANUP === '1') {   // Demo: alte Testmandanten regelmäßig entfernen (Kindprozess mit eigener Verbindung; der Server selbst hat keine Löschrechte)
  const { spawn } = await import('node:child_process');
  const run = () => { const c = spawn(process.execPath, ['scripts/render-bootstrap.mjs', 'cleanup'], { stdio: 'inherit', cwd: new URL('..', import.meta.url) }); c.on('error', (e) => logger.error('demo.cleanup', { message: e.message })); };
  setInterval(run, 6 * 3600e3).unref();
}
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, async () => { app.close(); if (voice) await voice.shutdown(); if (db) await db.close(); process.exit(0); });
