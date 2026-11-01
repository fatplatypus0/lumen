import { defineConfig } from 'vitest/config';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';

// Each test run gets its own throwaway data directory, so tests never touch real decks.
const dataDir = path.join(os.tmpdir(), `lumen-test-${crypto.randomBytes(4).toString('hex')}`);

export default defineConfig({
  test: {
    include: ['server/__tests__/**/*.test.ts'],
    env: {
      LUMEN_DATA_DIR: dataDir,
      LUMEN_PASSWORD: 'correct horse battery staple',
    },
    // one process per file: the database and module-level health state start fresh every time
    pool: 'forks',
    isolate: true,
    testTimeout: 30_000,
  },
});
