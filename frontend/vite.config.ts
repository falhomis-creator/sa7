// Vite build for the portal front end (T027).
// - Output: frontend/dist, served by nginx as the site root (deploy.ps1 builds into dist.new first).
// - SA7_BUILD (set by deploy.ps1 to the short commit id) is compiled in as __SA7_BUILD__; the API
//   client compares it with the X-Sa7-Build header of the backend (decision a5).
// - "npm run dev" serves on http://localhost:5173 and sends /api to the backend on 127.0.0.1:8787.

import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

const build = /^[0-9a-f]{7,40}$/.test(process.env.SA7_BUILD ?? '') ? (process.env.SA7_BUILD as string).slice(0, 7) : 'dev';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  define: {
    __SA7_BUILD__: JSON.stringify(build),
  },
  build: {
    outDir: 'dist',
    target: 'es2020', // older Android WebViews and iOS 14 Safari still in use on the network
    sourcemap: false,
    assetsInlineLimit: 0, // fonts and icons stay files: cached once, never inside the JS
    chunkSizeWarningLimit: 400,
  },
  server: {
    proxy: {
      '/api': 'http://127.0.0.1:8787',
      '/img': 'http://127.0.0.1:8088',
    },
  },
  test: {
    environment: 'jsdom',
    include: ['tests/**/*.test.{ts,tsx}'],
    setupFiles: ['./tests/setup.ts'],
  },
});
