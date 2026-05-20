// Generates a CSV at samples/products-<N>.csv with N rows for the ingestion
// flow. Streams to disk so we never hold the whole file in memory.
//
// Usage:
//   pnpm samples:generate            # default 500_000 rows
//   pnpm samples:generate 100000
//   pnpm samples:generate 250000 ./samples/big.csv

import { createWriteStream } from 'node:fs';
import path from 'node:path';
import { argv, stdout } from 'node:process';

const CATEGORIES = ['accessories', 'apparel', 'footwear', 'bags', 'jewelry'];

async function main(): Promise<void> {
  const rows = Number.parseInt(argv[2] ?? '500000', 10);
  if (!Number.isFinite(rows) || rows <= 0) {
    throw new Error(`invalid row count: ${argv[2]}`);
  }
  const outPath = path.resolve(
    process.cwd(),
    argv[3] ?? `samples/products-${rows}.csv`,
  );
  stdout.write(`writing ${rows} rows to ${outPath}\n`);

  const stream = createWriteStream(outPath, { encoding: 'utf8' });

  const writeLine = (line: string): Promise<void> =>
    new Promise((resolve, reject) => {
      const ok = stream.write(line + '\n', (err) => (err ? reject(err) : undefined));
      if (ok) resolve();
      else stream.once('drain', resolve);
    });

  await writeLine('sku,name,category_slug,base_price,stock_quantity');

  for (let i = 1; i <= rows; i++) {
    const cat = CATEGORIES[i % CATEGORIES.length]!;
    const sku = `VND-${cat.toUpperCase()}-${i.toString().padStart(7, '0')}`;
    const name = `Vendor ${cat} item ${i}`;
    const price = (5 + (i % 200) * 0.75).toFixed(2);
    const stock = 10 + (i % 90);
    await writeLine(`${sku},${name},${cat},${price},${stock}`);
    if (i % 50_000 === 0) stdout.write(`  ${i} rows...\n`);
  }

  await new Promise<void>((resolve) => stream.end(resolve));
  stdout.write('done\n');
}

main().catch((err) => {
  // eslint-disable-next-line no-console
  console.error(err);
  process.exit(1);
});
