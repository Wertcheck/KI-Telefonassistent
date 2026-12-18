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

const app = createApp({ config, provider, logger });
app.server.listen(config.port, () => logger.info('server.start', { port: config.port, provider: provider.name, mode: config.mock ? 'simulation' : 'live' }));
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { app.close(); process.exit(0); });
