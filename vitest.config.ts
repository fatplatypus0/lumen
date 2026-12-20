import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['server/__tests__/**/*.test.{ts,tsx}'],
    // Setup assigns each test file its own throwaway database directory.
    setupFiles: ['server/__tests__/setup.ts'],
    env: {
      LUMEN_PASSWORD: 'correct horse battery staple',
    },
    // one process per file: the database and module-level health state start fresh every time
    pool: 'forks',
    isolate: true,
    testTimeout: 30_000,
    coverage: {
      provider: 'v8',
      reporter: ['text', 'html', 'lcov'],
      reportsDirectory: 'coverage',
      include: ['server/**/*.ts', 'web/src/**/*.{ts,tsx}'],
      exclude: [
        'server/__tests__/**',
        'server/index.ts', // process wiring: listeners, timers, listen() — exercised by e2e
        'web/src/main.tsx', // route tree + service worker registration boot
        'web/src/vite-env.d.ts',
      ],
      // Thresholds ratchet the measured baseline (443 tests): any run below them fails CI.
      thresholds: {
        lines: 45,
        statements: 43,
        functions: 36,
        branches: 34,
      },
    },
  },
});
