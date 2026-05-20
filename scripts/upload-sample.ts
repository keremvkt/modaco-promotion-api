// Uploads a CSV to the LocalStack S3 ingest bucket, which triggers the
// splitter via the configured S3 -> SQS notification.
//
// Usage:
//   pnpm ingest:upload ./samples/products-500000.csv

import { createReadStream, statSync } from 'node:fs';
import path from 'node:path';
import { argv, stdout } from 'node:process';
import { PutObjectCommand, S3Client } from '@aws-sdk/client-s3';

const ENDPOINT = process.env.AWS_ENDPOINT_URL ?? 'http://localhost:4566';
const REGION = process.env.AWS_REGION ?? 'us-east-1';
const BUCKET = process.env.INGEST_BUCKET ?? 'modaco-ingest';

async function main(): Promise<void> {
  const file = argv[2];
  if (!file) {
    throw new Error('usage: pnpm ingest:upload <path-to-csv>');
  }
  const abs = path.resolve(process.cwd(), file);
  const stat = statSync(abs);
  const key = `vendor/${Date.now()}-${path.basename(abs)}`;

  stdout.write(`uploading ${abs} (${stat.size} bytes) -> s3://${BUCKET}/${key}\n`);

  const s3 = new S3Client({
    region: REGION,
    endpoint: ENDPOINT,
    forcePathStyle: true,
    credentials: { accessKeyId: 'test', secretAccessKey: 'test' },
    requestChecksumCalculation: 'WHEN_REQUIRED',
    responseChecksumValidation: 'WHEN_REQUIRED',
  });

  await s3.send(
    new PutObjectCommand({
      Bucket: BUCKET,
      Key: key,
      Body: createReadStream(abs),
      ContentLength: stat.size,
      ContentType: 'text/csv',
    }),
  );

  stdout.write('upload complete. Splitter should pick it up shortly.\n');
}

main().catch((err) => {
  // eslint-disable-next-line no-console
  console.error(err);
  process.exit(1);
});
