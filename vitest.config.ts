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
  },
});
