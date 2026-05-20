import { eq, sql } from 'drizzle-orm';
import { getDb, closeDb } from './client.js';
import { categories, products } from './schema.js';
import { getLogger } from '../logger.js';
import { closeRedis } from '../cache/redis.js';

const CATEGORY_SEEDS = [
  { slug: 'accessories', name: 'Accessories' },
  { slug: 'apparel', name: 'Apparel' },
  { slug: 'footwear', name: 'Footwear' },
  { slug: 'bags', name: 'Bags' },
  { slug: 'jewelry', name: 'Jewelry' },
];

const PRODUCTS_PER_CATEGORY = 200;

async function main(): Promise<void> {
  const log = getLogger().child({ module: 'seed' });
  const db = getDb();

  log.info('upserting categories');
  for (const c of CATEGORY_SEEDS) {
    await db
      .insert(categories)
      .values(c)
      .onConflictDoNothing({ target: categories.slug });
  }

  const all = await db.select().from(categories);
  log.info({ count: all.length }, 'categories present');

  const existing = await db
    .select({ count: sql<number>`COUNT(*)::int` })
    .from(products);
  if ((existing[0]?.count ?? 0) > 0) {
    log.info({ count: existing[0]?.count }, 'products already exist, skipping seed');
    await closeDb();
    await closeRedis();
    return;
  }

  log.info({ perCategory: PRODUCTS_PER_CATEGORY }, 'inserting sample products');

  const rows: Array<{
    sku: string;
    name: string;
    categoryId: number;
    basePrice: string;
    effectivePrice: string;
    stockQuantity: number;
  }> = [];

  for (const cat of all) {
    for (let i = 1; i <= PRODUCTS_PER_CATEGORY; i++) {
      const basePrice = (5 + (i % 100) * 1.5).toFixed(2);
      rows.push({
        sku: `${cat.slug.toUpperCase()}-${String(i).padStart(5, '0')}`,
        name: `${cat.name} item ${i}`,
        categoryId: cat.id,
        basePrice,
        effectivePrice: basePrice,
        stockQuantity: 50 + (i % 30),
      });
    }
  }

  const CHUNK = 500;
  for (let i = 0; i < rows.length; i += CHUNK) {
    await db.insert(products).values(rows.slice(i, i + CHUNK));
  }
  log.info({ total: rows.length }, 'seed complete');

  await closeDb();
  await closeRedis();
}

main().catch((err) => {
  // eslint-disable-next-line no-console
  console.error(err);
  process.exit(1);
});
