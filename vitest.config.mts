import swc from 'unplugin-swc';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  plugins: [swc.vite({ module: { type: 'es6' } })],
  test: {
    globalSetup: ['test/support/global-setup.ts'],
    include: ['test/**/*.test.ts'],
    testTimeout: 60_000,
    hookTimeout: 120_000,
    // DB tests share one database per run; files run one at a time to keep
    // concurrency tests (1000 parallel inserts) meaningful and deterministic.
    fileParallelism: false,
    pool: 'forks',
  },
});
