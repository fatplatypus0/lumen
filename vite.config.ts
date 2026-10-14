import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

// Test builds only: point the browser's Vercel Blob uploads at a local mock (scripts/mock-blob.mjs).
const testBlobApi = process.env.TEST_BLOB_API;

export default defineConfig({
  root: 'web',
  define: testBlobApi
    ? { 'process.env.VERCEL_BLOB_API_URL': JSON.stringify(testBlobApi), 'process.env.NEXT_PUBLIC_VERCEL_BLOB_API_URL': JSON.stringify(testBlobApi) }
    : {},
  plugins: [react(), tailwindcss()],
  build: { outDir: 'dist', emptyOutDir: true, chunkSizeWarningLimit: 2000 },
  server: {
    host: '0.0.0.0',
    port: 5173,
    allowedHosts: true,
    proxy: { '/api': 'http://localhost:3000' },
  },
});
