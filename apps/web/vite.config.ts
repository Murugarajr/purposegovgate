import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// The production build is served by the governance server on one origin, so the browser sends no cross-origin requests.
// `npm run dev -w @pgg/web` runs Vite on 5173 and proxies the API; 5173 is already an allowed origin in PUBLIC_ORIGINS.
export default defineConfig({
  plugins: [react()],
  // assetsInlineLimit 0: every imported asset is emitted as a file. Vite would otherwise inline small files (the hero SVGs are under 4 KB) as data: URLs, which the CSP
  // (default-src 'self') blocks.
  build: { outDir: 'dist', sourcemap: false, assetsInlineLimit: 0 },
  server: {
    host: '127.0.0.1',
    port: 5173,
    proxy: { '/api': 'http://127.0.0.1:4000' },
  },
});
