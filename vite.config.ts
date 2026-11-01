import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

// Test builds only: point the browser's Vercel Blob uploads at a local mock (scripts/mock-blob.mjs).
const testBlobApi = process.env.TEST_BLOB_API;

export default defineConfig({
  root: 'web',
  define: testBlobApi ? { 'process.env.VERCEL_BLOB_API_URL': JSON.stringify(testBlobApi), 'process.env.NEXT_PUBLIC_VERCEL_BLOB_API_URL': JSON.stringify(testBlobApi) } : {},
  plugins: [react(), tailwindcss()],
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    // pdf.js ships as one big lazy chunk (only loaded when a PDF is opened); everything else should stay small.
    chunkSizeWarningLimit: 1600,
    rollupOptions: {
      output: {
        // Stable vendor chunks: heavyweights load only with the pages that need them,
        // and a code change in Lumen doesn't bust the cached pdf.js/KaTeX downloads.
        manualChunks(id: string) {
          if (!id.includes('node_modules')) return;
          if (id.includes('pdfjs-dist')) return 'pdfjs';
          if (id.includes('pdf-lib') || id.includes('@pdf-lib')) return 'pdflib';
          if (id.includes('katex')) return 'katex';
          if (
            /node_modules\/(react-markdown|remark-|rehype-|micromark|mdast-|unist-|unified|hast-|vfile|bail|trough|devlop|zwitch|longest-streak|markdown-table|ccount|character-entities|character-reference|decode-named-character|property-information|space-separated-tokens|comma-separated-tokens|estree-util|html-url-attributes|trim-lines|style-to-(js|object)|is-plain-obj|escape-string-regexp)/.test(
              id,
            )
          )
            return 'markdown';
        },
      },
    },
  },
  server: {
    host: '0.0.0.0',
    port: 5173,
    allowedHosts: true,
    proxy: { '/api': 'http://localhost:3000' },
  },
});
