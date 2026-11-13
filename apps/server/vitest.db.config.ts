import { defineConfig } from 'vitest/config';

// Database tests run against the disposable pgg_test database only. Files run one at a time because tests change
// table privileges and rely on a shared seeded environment.
export default defineConfig({
  test: {
    name: 'server-db',
    include: ['test/db/**/*.test.ts'],
    globalSetup: ['test/db/global-setup.ts'],
    fileParallelism: false,
    testTimeout: 30_000,
    hookTimeout: 120_000,
  },
});
