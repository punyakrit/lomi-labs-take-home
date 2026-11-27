import { once } from 'node:events';

import { pino } from 'pino';

import { loadConfig } from './config.ts';
import { createHealthServer } from './health-server.ts';

const config = loadConfig();
const logger = pino({ level: config.LOG_LEVEL, base: { service: 'worker' } });

let shuttingDown = false;
const healthServer = createHealthServer(() => ({
  healthy: !shuttingDown,
  details: { shuttingDown },
}));

async function shutdown(signal: NodeJS.Signals): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info({ signal }, 'shutting down');
  const deadline = setTimeout(() => {
    logger.error({ timeoutMs: config.SHUTDOWN_TIMEOUT_MS }, 'shutdown timed out, exiting');
    process.exit(1);
  }, config.SHUTDOWN_TIMEOUT_MS);
  deadline.unref();
  // Step 2: stop the BullMQ worker and release leases of runs that cannot finish in time.
  healthServer.close();
  await once(healthServer, 'close');
  logger.info('shutdown complete');
  process.exit(0);
}

process.once('SIGTERM', (signal) => void shutdown(signal));
process.once('SIGINT', (signal) => void shutdown(signal));
process.on('unhandledRejection', (reason) => {
  logger.fatal({ err: reason }, 'unhandled promise rejection');
  process.exit(1);
});

healthServer.listen(config.WORKER_HEALTH_PORT, config.WORKER_HEALTH_HOST);
await once(healthServer, 'listening');
logger.info({ port: config.WORKER_HEALTH_PORT }, 'worker started; health endpoint listening');
