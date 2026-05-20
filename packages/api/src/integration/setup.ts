// Shared Testcontainers setup helpers. Each integration test file owns its
// own containers (avoids cross-file global state issues with module-level
// env caches in @modaco/shared/env).

import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { RedisContainer, type StartedRedisContainer } from '@testcontainers/redis';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export interface IntegrationEnv {
  pgContainer: StartedPostgreSqlContainer;
  redisContainer: StartedRedisContainer;
  databaseUrl: string;
  redisUrl: string;
}

export async function startContainers(): Promise<IntegrationEnv> {
  const pg = await new PostgreSqlContainer('postgres:16-alpine')
    .withDatabase('modaco_test')
    .withUsername('modaco')
    .withPassword('modaco')
    .start();

  const redis = await new RedisContainer('redis:7-alpine').start();

  return {
    pgContainer: pg,
    redisContainer: redis,
    databaseUrl: pg.getConnectionUri(),
    redisUrl: `redis://${redis.getHost()}:${redis.getMappedPort(6379)}`,
  };
}

export async function applyMigrations(databaseUrl: string): Promise<void> {
  const pgMod = await import('pg');
  const here = path.dirname(fileURLToPath(import.meta.url));
  const sqlPath = path.resolve(
    here,
    '../../../shared/src/db/migrations/0000_initial.sql',
  );
  const sql = readFileSync(sqlPath, 'utf8');
  const PgClient = (pgMod as unknown as { Client: typeof import('pg').Client }).Client;
  const client = new PgClient({ connectionString: databaseUrl });
  await client.connect();
  try {
    // Strip drizzle statement breakpoints and run each statement.
    const statements = sql
      .split('-->')
      .map((s) => s.replace(/^\s*statement-breakpoint\s*/, ''))
      .map((s) => s.trim())
      .filter((s) => s.length > 0);
    for (const stmt of statements) {
      await client.query(stmt);
    }
  } finally {
    await client.end();
  }
}

export async function seedCategoriesAndProducts(
  databaseUrl: string,
  opts: { perCategory: number; categories: string[] },
): Promise<{ categories: Array<{ id: number; slug: string }> }> {
  const pgMod = await import('pg');
  const PgClient = (pgMod as unknown as { Client: typeof import('pg').Client }).Client;
  const client = new PgClient({ connectionString: databaseUrl });
  await client.connect();
  try {
    const inserted: Array<{ id: number; slug: string }> = [];
    for (const slug of opts.categories) {
      const r = await client.query(
        `INSERT INTO categories (slug, name) VALUES ($1, $2) ON CONFLICT (slug) DO UPDATE SET name = EXCLUDED.name RETURNING id::int`,
        [slug, slug.charAt(0).toUpperCase() + slug.slice(1)],
      );
      inserted.push({ id: Number((r.rows[0] as { id: number }).id), slug });
    }

    for (const cat of inserted) {
      const values: string[] = [];
      const params: unknown[] = [];
      let i = 1;
      for (let n = 1; n <= opts.perCategory; n++) {
        const sku = `${cat.slug.toUpperCase()}-${String(n).padStart(5, '0')}`;
        const name = `${cat.slug} item ${n}`;
        const base = (10 + (n % 50) * 0.5).toFixed(2);
        values.push(`($${i++}, $${i++}, $${i++}, $${i++}::numeric, $${i++}::numeric, $${i++})`);
        params.push(sku, name, cat.id, base, base, 100);
      }
      await client.query(
        `INSERT INTO products (sku, name, category_id, base_price, effective_price, stock_quantity)
         VALUES ${values.join(',')}`,
        params,
      );
    }
    return { categories: inserted };
  } finally {
    await client.end();
  }
}
