// @vitest-environment node
/**
 * Randomised backup round-trip (deterministic seed): decks + cards drawn from a PRNG
 * → archive → wipe everything → restore → byte-for-byte identical titles and counts,
 * with the search index usable again. Acts as a property test for writeArchive/restore.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../db.ts';
import { restoreBackup, writeBackupFile } from '../backup.ts';

// mulberry32 — tiny deterministic PRNG so failures reproduce from the seed.
function mulberry32(seed: number) {
  let a = seed;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface Planted {
  title: string;
  cards: number;
}

function plant(rand: () => number): Planted[] {
  const decks: Planted[] = [];
  const insDeck = db.prepare('INSERT INTO decks(title) VALUES (?)');
  const insCard = db.prepare('INSERT INTO cards(deck_id, front, back, fsrs, due, state) VALUES (?,?,?,?,?,?)');
  const tx = db.transaction(() => {
    const deckCount = 3 + Math.floor(rand() * 6); // 3..8 decks
    for (let d = 0; d < deckCount; d++) {
      const title = `Property deck ${d} ${Math.floor(rand() * 1e9).toString(36)}`;
      const id = Number(insDeck.run(title).lastInsertRowid);
      const cards = Math.floor(rand() * 26); // 0..25 cards (0-card decks matter too)
      for (let c = 0; c < cards; c++) {
        insCard.run(
          id,
          `front ${c} ${Math.floor(rand() * 1e6)}`,
          `back ${c}`,
          JSON.stringify({ stability: 1 + rand() * 10, difficulty: 1 + rand() * 6, reps: c, lapses: 0, state: c % 4, last_review: Date.now() }),
          Date.now() + Math.floor(rand() * 86_400_000),
          c % 4,
        );
      }
      decks.push({ title, cards });
    }
  });
  tx();
  return decks;
}

const counts = () => {
  const got = new Map<string, number>();
  for (const row of db.prepare('SELECT d.title AS title, COUNT(c.id) AS n FROM decks d LEFT JOIN cards c ON c.deck_id = d.id GROUP BY d.id').all() as { title: string; n: number }[]) {
    got.set(row.title, row.n);
  }
  return got;
};

describe('backup ↔ restore round trip (property, fixed seed)', () => {
  let archive: string;

  beforeAll(async () => {
    db.exec('DELETE FROM cards; DELETE FROM decks;'); // start from empty
    plant(mulberry32(42));
    archive = path.join(os.tmpdir(), `lumen-property-${process.pid}.lumen`);
    await writeBackupFile(archive);
  });

  afterAll(() => {
    fs.rmSync(archive, { force: true });
    db.exec('DELETE FROM cards; DELETE FROM decks;');
  });

  it('plants decks for the property', () => {
    expect((db.prepare('SELECT COUNT(*) n FROM decks').get() as { n: number }).n).toBeGreaterThan(0);
    expect((db.prepare('SELECT COUNT(*) n FROM cards').get() as { n: number }).n).toBeGreaterThan(0);
  });

  it('restores every title and card count exactly', async () => {
    // Recall what the archive held: rebuild expectation from the archive's own manifest
    // plus a fresh count taken pre-wipe (the archive was built from this same state).
    const plantedRows = db.prepare('SELECT d.title AS title, COUNT(c.id) AS n FROM decks d LEFT JOIN cards c ON c.deck_id = d.id GROUP BY d.id').all() as { title: string; n: number }[];
    const expected = new Map(plantedRows.map((r) => [r.title, r.n]));

    db.exec('DELETE FROM cards; DELETE FROM decks;');
    expect((db.prepare('SELECT COUNT(*) n FROM decks').get() as { n: number }).n).toBe(0);

    const result = await restoreBackup(archive);
    expect(result.decks).toBe(expected.size);

    const actual = counts(); // restored row state
    expect(actual.size).toBe(expected.size);
    for (const [title, n] of expected) expect(actual.get(title), `deck ${title}`).toBe(n);
    expect(result.titles.sort()).toEqual([...expected.keys()].sort());
  });

  it('search works against the restored data', () => {
    // Card fronts ("front 0 …") are indexed by rebuildSearchIndex after a restore.
    const hit = db.prepare('SELECT COUNT(*) n FROM search WHERE search MATCH ?').get('front') as { n: number };
    expect(hit.n).toBeGreaterThan(0);
  });
});
