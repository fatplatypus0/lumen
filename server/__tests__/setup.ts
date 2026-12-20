import '@testing-library/jest-dom/vitest';
import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// Each test file needs its own database, not just its own process.
process.env.LUMEN_DATA_DIR = mkdtempSync(path.join(os.tmpdir(), 'lumen-test-'));
