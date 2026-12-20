// @vitest-environment node
/**
 * Daily auto-backup rotation: one .lumen per day into LUMEN_AUTO_BACKUP_DIR, newest
 * LUMEN_AUTO_BACKUP_KEEP kept, 20h skip so restarts don't rewrite all day, and the
 * status payload reports it.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DATA_DIR } from '../db.ts';

describe('auto-backup rotation', () => {
  let dir: string;
  let backup: typeof import('../backup.ts');

  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-auto-'));
    process.env.LUMEN_AUTO_BACKUP_DIR = dir;
    process.env.LUMEN_AUTO_BACKUP_KEEP = '3';
    backup = await import('../backup.ts');
  });

  afterAll(() => {
    delete process.env.LUMEN_AUTO_BACKUP_DIR;
    delete process.env.LUMEN_AUTO_BACKUP_KEEP;
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('falls back to a backups folder beside the database when no env dir is set', async () => {
    delete process.env.LUMEN_AUTO_BACKUP_DIR;
    expect(backup.autoBackupEnabled()).toBe(true); // on by default on local disks
    expect(backup.backupStatus().autoBackup?.dir).toBe(path.join(DATA_DIR, 'backups'));
    process.env.LUMEN_AUTO_BACKUP_DIR = dir; // explicit dir for the rest of the suite
    expect(backup.backupStatus().autoBackup?.dir).toBe(dir);
  });

  it('rotates into the default folder when the env var is off', async () => {
    delete process.env.LUMEN_AUTO_BACKUP_DIR;
    const { setSetting } = await import('../db.ts');
    setSetting('auto_backup_last_at', new Date(Date.now() - 21 * 3600_000).toISOString()); // outside the 20h skip
    const file = await backup.runAutoBackup();
    expect(String(file)).toContain(path.join(DATA_DIR, 'backups'));
    fs.rmSync(path.join(DATA_DIR, 'backups'), { recursive: true, force: true });
    // Reset the skip window and env dir so the following tests behave as before.
    setSetting('auto_backup_last_at', new Date(Date.now() - 21 * 3600_000).toISOString());
    process.env.LUMEN_AUTO_BACKUP_DIR = dir;
  });

  it('writes a valid archive and records the time', async () => {
    const file = await backup.runAutoBackup();
    expect(file).toBeTruthy();
    expect(String(file)).toContain(dir);
    const raw = zlib.gunzipSync(fs.readFileSync(String(file)));
    expect(raw.subarray(0, 14).toString('latin1')).toBe('LUMEN-BACKUP 1');
    expect(backup.backupStatus().autoBackup?.lastAt).toBeTruthy();
  });

  it('skips a second run inside the 20h window', async () => {
    expect(await backup.runAutoBackup()).toBeNull();
  });

  it('prunes to the newest keep-N files', async () => {
    // Age the existing backups and add extras so rotation has something to cut.
    const files = () => fs.readdirSync(dir).filter((f) => f.endsWith('.lumen') && !f.startsWith('.'));
    for (let i = 0; i < 5; i++) {
      const f = path.join(dir, `old-${i}.lumen`);
      fs.writeFileSync(f, 'x');
      const t = Date.now() - (i + 1) * 3600_000;
      fs.utimesSync(f, t / 1000, t / 1000);
    }
    // Force the 20h guard off, then rotate.
    const { setSetting } = await import('../db.ts');
    setSetting('auto_backup_last_at', new Date(Date.now() - 21 * 3600_000).toISOString());
    const file = await backup.runAutoBackup();
    expect(file).toBeTruthy();
    const left = files();
    expect(left.length).toBe(3); // keep = 3
    expect(left).toContain(path.basename(String(file))); // the fresh one survives
    expect(left.some((f) => f.startsWith('old-'))).toBe(true); // old ones fill the rest
    expect(fs.existsSync(path.join(dir, 'old-4.lumen'))).toBe(false); // oldest pruned
  });

  it('reports the auto-backup block in the status payload', () => {
    const s = backup.backupStatus().autoBackup;
    expect(s?.dir).toBe(dir);
    expect(s?.keep).toBe(3);
  });
});
