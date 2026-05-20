import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { getDb, closeDb } from './client.js';
import { getLogger } from '../logger.js';

async function main(): Promise<void> {
  const log = getLogger().child({ module: 'migrate' });
  const here = path.dirname(fileURLToPath(import.meta.url));
  const migrationsFolder = path.resolve(here, 'migrations');
  log.info({ migrationsFolder }, 'running migrations');
  await migrate(getDb(), { migrationsFolder });
  log.info('migrations complete');
  await closeDb();
}

main().catch((err) => {
  // eslint-disable-next-line no-console
  console.error(err);
  process.exit(1);
});
