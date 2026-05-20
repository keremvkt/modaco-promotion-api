import type { Config } from 'drizzle-kit';

export default {
  schema: './src/db/schema.ts',
  out: './src/db/migrations',
  dialect: 'postgresql',
  dbCredentials: {
    url: process.env.DATABASE_URL ?? 'postgres://modaco:modaco@localhost:5432/modaco',
  },
  strict: true,
  verbose: true,
} satisfies Config;
