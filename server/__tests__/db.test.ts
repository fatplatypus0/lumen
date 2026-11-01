import { describe, expect, it } from 'vitest';
import { db, getSetting, setSetting } from '../db.ts';

describe('schema migrations', () => {
  it('records the schema version after boot', () => {
    expect(Number(getSetting('schema_version'))).toBeGreaterThanOrEqual(2);
  });

  it('created the versioned tables and columns', () => {
    const cols = (t: string) => (db.prepare(`PRAGMA table_info(${t})`).all() as { name: string }[]).map((c) => c.name);
    expect(cols('login_attempts')).toEqual(expect.arrayContaining(['ip', 'n', 'since']));
    expect(cols('questions')).toContain('savant_point_id');
    expect(cols('materials')).toEqual(expect.arrayContaining(['beat', 'chunks_done']));
  });

  it('is idempotent: re-running does nothing and keeps the version', async () => {
    const before = getSetting('schema_version');
    const { runMigrations } = await import('../db.ts');
    runMigrations();
    expect(getSetting('schema_version')).toBe(before);
  });
});

describe('settings', () => {
  it('round-trips and deletes', () => {
    setSetting('test_key', 'hello');
    expect(getSetting('test_key')).toBe('hello');
    setSetting('test_key', null);
    expect(getSetting('test_key')).toBeUndefined();
  });
});
