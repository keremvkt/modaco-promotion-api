import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    testTimeout: 30_000,
    hookTimeout: 180_000,
    include: ['src/**/*.test.ts', 'src/**/*.integration.test.ts'],
    pool: 'forks',
  },
});
