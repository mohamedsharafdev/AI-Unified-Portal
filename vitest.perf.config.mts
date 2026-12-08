import swc from 'unplugin-swc';
import { defineConfig } from 'vitest/config';

// EXPLAIN baselines against a database seeded by scripts/perf/seed.sql.
// No global setup: the seeded database must not be recreated.
//   TEST_DB_NAME=portal_perf npx vitest run -c vitest.perf.config.mts
export default defineConfig({
  plugins: [swc.vite({ module: { type: 'es6' } })],
  test: { include: ['test/perf/**/*.test.ts'], testTimeout: 300_000, fileParallelism: false, pool: 'forks' },
});
