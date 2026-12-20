// @vitest-environment node
/**
 * Pre-restore safety snapshots: restoreBackup() must keep a restorable .lumen of the
 * data it is about to replace (reported as `safetyBackup`), rotate old snapshots to the
 * newest three, and place them beside the auto-backups. Round-trips the snapshot back
 * through restore to prove the copy is genuinely usable — not just a file on disk.
 */
import fs from 'node:fs';
import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { DATA_DIR, db } from '../db.ts';
import { backupStatus, restoreBackup, writeBackupFile, writeSafetyBackup } from '../backup.ts';

const SAFETY_DIR = path.join(DATA_DIR, 'backups');
const titles = () => (db.prepare('SELECT title FROM decks ORDER BY id').all() as { title: string }[]).map((r) => r.title);
const insertDeck = (title: string) => Number(db.prepare('INSERT INTO decks(title) VALUES (?)').run(title).lastInsertRowid);

describe('pre-restore safety snapshot', () => {
  let work: string;

  beforeAll(() => {
    work = fs.mkdtempSync(path.join(DATA_DIR, 'safety-test-'));
    delete process.env.LUMEN_AUTO_BACKUP_DIR; // exercise the default <data dir>/backups home
  });

  it('snapshots the current data, reports it, and survives a round trip', async () => {
    // State A: one deck.
    insertDeck('Alpha');
    const before = path.join(work, 'state-a.lumen');
    await writeBackupFile(before);
    expect(fs.existsSync(before)).toBe(true);

    // Diverge: add a deck, so the pre-restore state (A + Beta) differs from `before` (A).
    insertDeck('Beta');
    expect(titles()).toEqual(['Alpha', 'Beta']);

    // Restore A: Beta is replaced away — but only after a snapshot of (Alpha, Beta) exists.
    const result = await restoreBackup(before);
    expect(titles()).toEqual(['Alpha']);
    expect(result.safetyBackup).toMatch(/^lumen-pre-restore-.+\.lumen$/);
    const safetyPath = path.join(SAFETY_DIR, String(result.safetyBackup));
    expect(fs.existsSync(safetyPath), 'snapshot must exist on disk').toBe(true);

    // Round trip: restoring the snapshot brings Beta back.
    const copy = path.join(work, 'safety-copy.lumen');
    fs.copyFileSync(safetyPath, copy); // restoreBackup consumes the file it is given
    const back = await restoreBackup(copy);
    expect(back.decks).toBe(2);
    expect(titles()).toEqual(['Alpha', 'Beta']);
    expect(back.safetyBackup).toMatch(/^lumen-pre-restore-/); // snapshot-of-the-snapshot
  });

  it('keeps only the newest three snapshots', async () => {
    for (let i = 0; i < 5; i++) {
      const p = await writeSafetyBackup();
      expect(fs.existsSync(p), 'every snapshot written must exist at write time').toBe(true);
    }
    const left = fs.readdirSync(SAFETY_DIR).filter((f) => f.startsWith('lumen-pre-restore-'));
    expect(left.length).toBe(3);
  });

  it('is reported in the status payload so the UI can point at it', () => {
    expect(backupStatus().autoBackup?.dir).toBe(SAFETY_DIR);
  });
});
