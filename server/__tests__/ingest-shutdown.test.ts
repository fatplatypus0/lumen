// @vitest-environment node
/**
 * The ingest pump must hand the Tesseract worker back after every material. The worker
 * holds a thread plus ~100 MB of language data; on a memory-tight host (a 512 MB
 * instance) leaving it resident while slide decks are OCR'd pushed the server to its
 * ceiling and froze uploads mid-flight ("Uploading… 0%").
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../ocr.ts', async (importOriginal) => {
  const orig = await importOriginal<typeof import('../ocr.ts')>();
  return { ...orig, shutdownOcr: vi.fn(orig.shutdownOcr) };
});

import { shutdownOcr } from '../ocr.ts';
import { db } from '../db.ts';
import { seedDemoDeckIfEmpty } from '../seedDemo.ts';
import { enqueueMaterial } from '../ingest.ts';

const spy = vi.mocked(shutdownOcr);

/** Pump runs async — poll until the material settles (same pattern as ingest.test). */
async function settle(id: number, ms = 15_000): Promise<string> {
  const started = Date.now();
  for (;;) {
    const row = db.prepare('SELECT status FROM materials WHERE id = ?').get(id) as { status: string };
    if (row.status === 'ready' || row.status === 'error') return row.status;
    if (Date.now() - started > ms) throw new Error(`material ${id} never settled (status=${row.status})`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

describe('ingest pump OCR worker lifecycle', () => {
  afterEach(() => {
    spy.mockClear();
    db.prepare('DELETE FROM walk_progress').run();
    db.prepare('DELETE FROM questions').run();
    db.prepare('DELETE FROM cards').run();
    db.prepare('DELETE FROM concepts').run();
    db.prepare('DELETE FROM pages').run();
    db.prepare('DELETE FROM materials').run();
    db.prepare('DELETE FROM decks').run();
  });

  it('shuts the shared OCR worker down once a material drains', async () => {
    await seedDemoDeckIfEmpty();
    const deckId = (db.prepare('SELECT id FROM decks LIMIT 1').get() as { id: number }).id;
    const m = db.prepare("SELECT id FROM materials WHERE deck_id = ? AND kind = 'text'").get(deckId) as { id: number };
    expect(m, 'demo deck should seed a text material').toBeTruthy();

    spy.mockClear();
    enqueueMaterial(m!.id, true);
    const status = await settle(m!.id);
    expect(status).toBe('ready');

    await vi.waitFor(() => expect(spy, 'pump should release the OCR worker after the batch').toHaveBeenCalled());
  });
});
