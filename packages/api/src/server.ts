import { createApp } from './app.js';
import { env } from '@modaco/shared/env';
import { getLogger } from '@modaco/shared/logger';
import { getPool, closeDb } from '@modaco/shared/db';
import { getRedis, closeRedis } from '@modaco/shared/cache';

const log = getLogger().child({ module: 'server' });

const pool = getPool();
const redis = getRedis();
const app = createApp({ pool, redis });

const server = app.listen(env.PORT, () => {
  log.info({ port: env.PORT, env: env.NODE_ENV }, 'api listening');
});
server.keepAliveTimeout = 65_000;
server.headersTimeout = 66_000;

let shuttingDown = false;
async function shutdown(signal: string): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  log.info({ signal }, 'shutdown initiated');
  const deadline = setTimeout(() => {
    log.error('forced exit after 15s');
    process.exit(1);
  }, 15_000);
  deadline.unref();

  try {
    await new Promise<void>((resolve, reject) =>
      server.close((err) => (err ? reject(err) : resolve())),
    );
    log.info('http server closed');
    await closeDb();
    log.info('db pool closed');
    await closeRedis();
    log.info('redis closed');
    process.exit(0);
  } catch (err) {
    log.error({ err }, 'shutdown error');
    process.exit(1);
  }
}

process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('unhandledRejection', (err) => log.error({ err }, 'unhandledRejection'));
process.on('uncaughtException', (err) => {
  log.fatal({ err }, 'uncaughtException');
  process.exit(1);
});
