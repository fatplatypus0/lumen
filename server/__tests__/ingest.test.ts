// @vitest-environment node
/**
 * Regression: re-processing a text source that lives only in the database (the demo deck's
 * seeded material has `file_name: null` and pre-filled pages) must not crash the ingest pump.
 * Before the fix this hit `path.basename(null)` and the material was stuck in `error` with a
 * filesystem message the user could never act on.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { db } from '../db.ts';
import { seedDemoDeckIfEmpty } from '../seedDemo.ts';
import { enqueueMaterial } from '../ingest.ts';

/** The seeder returns "did it seed"; the deck id comes back from the (fresh) database. */
async function seedDemoDeckId(): Promise<number> {
  await seedDemoDeckIfEmpty();
  return (db.prepare('SELECT id FROM decks LIMIT 1').get() as { id: number }).id;
}

/** Pump runs async — poll the material's status until it settles. */
async function settle(id: number, ms = 15_000): Promise<{ status: string; error: string | null }> {
  const started = Date.now();
  for (;;) {
    const row = db.prepare('SELECT status, error FROM materials WHERE id = ?').get(id) as { status: string; error: string | null };
    if (row.status === 'ready' || row.status === 'error') return row;
    if (Date.now() - started > ms) throw new Error(`material ${id} never settled (status=${row.status})`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

describe('processMaterial with a file-less text source', () => {
  afterEach(() => {
    db.prepare('DELETE FROM walk_progress').run();
    db.prepare('DELETE FROM questions').run();
    db.prepare('DELETE FROM cards').run();
    db.prepare('DELETE FROM concepts').run();
    db.prepare('DELETE FROM pages').run();
    db.prepare('DELETE FROM materials').run();
    db.prepare('DELETE FROM decks').run();
  });

  it('re-processes the seeded demo material instead of crashing on path.basename(null)', async () => {
    const deckId = await seedDemoDeckId();
    const m = db.prepare("SELECT id, file_name FROM materials WHERE deck_id = ? AND kind = 'text'").get(deckId) as { id: number; file_name: string | null } | undefined;
    expect(m, 'demo deck should seed a text material').toBeTruthy();
    expect(m!.file_name).toBeNull(); // the exact shape that used to crash
    expect((db.prepare('SELECT COUNT(*) AS n FROM pages WHERE material_id = ?').get(m!.id) as { n: number }).n).toBeGreaterThan(0);

    // Same path as POST /api/materials/:id/retry and the study-toggle re-enqueue.
    enqueueMaterial(m!.id, true);
    const row = await settle(m!.id);

    expect(row.error).toBeNull();
    expect(row.status).toBe('ready');
    const questions = db.prepare('SELECT COUNT(*) AS n FROM questions WHERE material_id = ?').get(m!.id) as { n: number };
    expect(questions.n, 'generation should still run from the stored pages').toBeGreaterThan(0);
  });

  it('reports a clear error (not a TypeError) when a file-less material has no pages either', async () => {
    const deckId = Number(db.prepare('INSERT INTO decks(title) VALUES (?)').run('Empty source').lastInsertRowid);
    const id = Number(db.prepare("INSERT INTO materials(deck_id, kind, name, study, status) VALUES (?, 'text', 'Ghost notes', 1, 'pending')").run(deckId).lastInsertRowid);
    enqueueMaterial(id, true);
    const row = await settle(id);

    expect(row.status).toBe('error');
    expect(row.error).toBe('This source has no stored text left to read from. Delete it and add the file again.');
  });
});
