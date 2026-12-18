/** Demo deck seeding (server/seedDemo.ts): an empty library gets one ready-made deck. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../db.ts';
import { DEMO_TITLE, seedDemoDeck, seedDemoDeckIfEmpty } from '../seedDemo.ts';
import { deckStats } from '../study.ts';

let deckId = 0;
const deckCount = () => (db.prepare('SELECT COUNT(*) AS n FROM decks').get() as { n: number }).n;
const demoId = () => (db.prepare('SELECT id FROM decks WHERE title = ?').get(DEMO_TITLE) as { id: number } | undefined)?.id;

beforeAll(async () => {
  expect(await seedDemoDeckIfEmpty()).toBe(true);
  deckId = demoId() ?? 0;
});

afterAll(() => {
  db.prepare('DELETE FROM decks').run();
});

describe('seedDemoDeck', () => {
  it('creates a complete deck: sources, pages, questions of every type, flashcards', () => {
    expect(deckId).toBeGreaterThan(0);
    const mats = db.prepare('SELECT status, study FROM materials WHERE deck_id = ?').all(deckId) as { status: string; study: number }[];
    expect(mats).toHaveLength(2);
    expect(mats.every((m) => m.status === 'ready' && m.study === 1)).toBe(true);
    const pages = (db.prepare('SELECT COUNT(*) AS n FROM pages p JOIN materials m ON m.id = p.material_id WHERE m.deck_id = ?').get(deckId) as { n: number }).n;
    expect(pages).toBe(6);

    const types = (db.prepare('SELECT DISTINCT type FROM questions WHERE deck_id = ?').all(deckId) as { type: string }[]).map((r) => r.type).sort();
    expect(types).toEqual(['mc', 'multi', 'short', 'tf']);
    const nq = (db.prepare('SELECT COUNT(*) AS n FROM questions WHERE deck_id = ?').get(deckId) as { n: number }).n;
    expect(nq).toBeGreaterThanOrEqual(26);
    const nc = (db.prepare('SELECT COUNT(*) AS n FROM cards WHERE deck_id = ?').get(deckId) as { n: number }).n;
    expect(nc).toBe(12);
  });

  it('replays a believable study history (stats, streak, error log all populated)', () => {
    const s = deckStats(deckId);
    expect(s.concepts).toHaveLength(4);
    expect(s.questions.seen).toBeGreaterThanOrEqual(15);
    expect(s.questions.mistakes).toBeGreaterThan(0);
    expect(s.week.answered).toBe(20);
    expect(s.today).toBeGreaterThan(0);
    expect(s.streak).toBeGreaterThanOrEqual(3);
    expect(s.cards.due).toBeGreaterThan(0);
    expect(s.mastery).toBeGreaterThan(0);
  });

  it('is idempotent: seeding again creates nothing', async () => {
    const before = deckCount();
    expect(await seedDemoDeck()).toBeNull();
    expect(await seedDemoDeckIfEmpty()).toBe(false);
    expect(deckCount()).toBe(before);
  });

  it('does not reseed once the user has their own decks', async () => {
    db.prepare('DELETE FROM decks WHERE id = ?').run(deckId);
    db.prepare("INSERT INTO decks(title) VALUES ('My own deck')").run();
    expect(await seedDemoDeckIfEmpty()).toBe(false);
    expect(demoId()).toBeUndefined();
  });
});
