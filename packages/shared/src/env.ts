function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing required env var: ${name}`);
  return value;
}

function optional(name: string, fallback: string): string {
  return process.env[name] ?? fallback;
}

function int(name: string, fallback: number): number {
  const raw = process.env[name];
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw, 10);
  if (Number.isNaN(parsed)) throw new Error(`Invalid integer env var ${name}: ${raw}`);
  return parsed;
}

export const env = {
  NODE_ENV: optional('NODE_ENV', 'development'),
  LOG_LEVEL: optional('LOG_LEVEL', 'info'),
  PORT: int('PORT', 3000),
  API_KEY: optional('API_KEY', 'dev-key'),

  DATABASE_URL: optional('DATABASE_URL', 'postgres://modaco:modaco@localhost:5432/modaco'),
  PG_POOL_MAX: int('PG_POOL_MAX', 10),
  PG_POOL_IDLE_TIMEOUT_MS: int('PG_POOL_IDLE_TIMEOUT_MS', 10_000),

  REDIS_URL: optional('REDIS_URL', 'redis://localhost:6379'),
  CACHE_TTL_SECONDS: int('CACHE_TTL_SECONDS', 3600),

  AWS_REGION: optional('AWS_REGION', 'us-east-1'),
  AWS_ENDPOINT_URL: process.env.AWS_ENDPOINT_URL,
  INGEST_BUCKET: optional('INGEST_BUCKET', 'modaco-ingest'),
  S3_EVENT_QUEUE_URL: optional(
    'S3_EVENT_QUEUE_URL',
    'http://localhost:4566/000000000000/s3-events',
  ),
  CHUNK_QUEUE_URL: optional(
    'CHUNK_QUEUE_URL',
    'http://localhost:4566/000000000000/chunk-queue',
  ),

  CHUNK_TARGET_BYTES: int('CHUNK_TARGET_BYTES', 5 * 1024 * 1024),
  WORKER_BATCH_SIZE: int('WORKER_BATCH_SIZE', 500),

  // Vendor ingestion dynamic pricing rules. Both env vars are optional —
  // missing values mean "rule not applied". Markup is a JSON object mapping
  // category slug to a percentage (e.g. `{"accessories":5,"jewelry":10}`
  // means accessories prices are marked up 5%, jewelry 10%). Minimum margin
  // is in CENTS to keep ingestion arithmetic integer-precise.
  PRICING_CATEGORY_MARKUP_JSON: process.env.PRICING_CATEGORY_MARKUP_JSON,
  PRICING_MIN_MARGIN_CENTS: process.env.PRICING_MIN_MARGIN_CENTS,
} as const;

export type Env = typeof env;
