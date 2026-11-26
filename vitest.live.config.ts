import { defineConfig } from 'vitest/config';
// Live tests against a real `wrangler dev` (workerd + Durable Objects + SQLite).
export default defineConfig({
  test: {
    include: ['apps/worker/test/live/**/*.test.ts'],
    testTimeout: 120000,
    hookTimeout: 120000,
    fileParallelism: false,
  },
});
