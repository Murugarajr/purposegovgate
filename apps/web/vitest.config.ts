import { defineConfig } from 'vitest/config';
// assetsInlineLimit 0, as in vite.config.ts: tests resolve imported assets as file URLs, the way the production build emits them, never as data: URLs.
export default defineConfig({ build: { assetsInlineLimit: 0 }, test: { name: 'web', include: ['src/**/*.test.ts'], passWithNoTests: true } });
