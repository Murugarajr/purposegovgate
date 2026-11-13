import { defineConfig } from 'vitest/config';

// Unit tests never touch a database.
export default defineConfig({
  test: { name: 'server-unit', include: ['src/**/*.test.ts', 'test/unit/**/*.test.ts'] },
});
