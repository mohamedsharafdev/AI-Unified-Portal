/// <reference types="vitest/config" />
import { fileURLToPath, URL } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// The portal is static files served next to the API (same origin, /api/v1).
// @shared points at the API's browser-safe shared code (expression language and
// form runtime), so the form shows and hides fields with the server's own rules.
export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: { '@shared': fileURLToPath(new URL('../src/platform/shared', import.meta.url)) },
  },
  // Libraries loaded on demand (exports, invoice reading): listed so the dev server prepares
  // them at start instead of reloading the page (and signing the user out) on first use.
  optimizeDeps: { include: ['exceljs', 'docx', 'jsqr', 'pdfjs-dist', 'tesseract.js'] },
  // No CORS handling here: it would answer OPTIONS itself, and Word asks OPTIONS of the memo's
  // WebDAV address first; without the API's DAV and Allow headers it opens the memo read-only.
  server: {
    port: 5173,
    cors: false,
    proxy: { '/api': { target: process.env.API_URL ?? 'http://localhost:3000', changeOrigin: false } },
  },
  preview: {
    port: 4173,
    cors: false,
    proxy: { '/api': { target: process.env.API_URL ?? 'http://localhost:3000', changeOrigin: false } },
  },
  build: {
    target: 'es2022',
    sourcemap: true,
    manifest: true,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes('node_modules/oidc-client-ts')) return 'oidc';
          return undefined;
        },
      },
    },
  },
  test: {
    environment: 'jsdom',
    globals: false,
    setupFiles: ['./src/test/setup.ts'],
    include: ['src/**/*.test.{ts,tsx}'],
    css: false,
  },
});
