// @vitest-environment node
/**
 * Query-count ratchet for the library list endpoints: deckSummary()/deckToday() per deck
 * fanned out into500+ statements on a40-deck library (a round trip each on Turso). The
 * batched variants must stay flat as decks are added, and deckListSummaries must produce
 * exactly what the per-deck summary did.
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest';

process.env.LUMEN_PASSWORD = 'batch-query-test-password';

const { db } = await import('../db.ts');
const { deckTodayBatch } = await import('../study.ts');
const { savantDueByDeck } = await import('../savant.ts');
const { deckListSummaries, deckSummary } = await import('../app.ts');

type DeckRow = { id: number; title: string; emoji: string; exam_date: string | null; created_at: string };

let decks: DeckRow[] = [];
let prepares = 0;
const origPrepare = db.prepare.bind(db);

beforeAll(() => {
  // Two decks with real content so the aggregates have something to count.
  const insDeck = db.prepare('INSERT INTO decks(title, emoji, exam_date, created_at) VALUES (?,?,?,?)');
  const insCard = db.prepare('INSERT INTO cards(deck_id, front, back, due, state, stability, reps, enabled, created_at) VALUES (?,?,?,?,?,?,?,?,?)');
  const insQ = db.prepare('INSERT INTO questions(deck_id, type, level, payload, difficulty, times_seen, times_correct, last_result, status, created_at) VALUES (?,?,?,?,?,?,?,?,?,?)');
  const insConcept = db.prepare('INSERT INTO concepts(deck_id, name, summary, importance, theta, attempts, correct, stability) VALUES (?,?,?,?,?,?,?,?)');
  const insReview = db.prepare('INSERT INTO card_reviews(card_id, deck_id, rating, created_at) VALUES (?,?,?,?)');
  const now = new Date().toISOString();
  const yesterday = new Date(Date.now() - 86_400_000).toISOString();
  for (let i = 0; i < 2; i++) {
    const id = Number(insDeck.run(`Batch deck ${i}`, '🧪', null, now).lastInsertRowid);
    for (let c = 0; c < 5; c++) {
      const cardId = Number(insCard.run(id, `front ${c}`, `back ${c}`, c % 2 ? now : yesterday, c % 2 ? 0 : 2, 3.2, 4, 1, now).lastInsertRowid);
      insReview.run(cardId, id, 3, yesterday);
    }
    insConcept.run(id, 'Concept', null, 4, 0.2, 6, 4, 3.5);
    insQ.run(id, 'mcq', 1, '{"stem":"s","options":["a","b"]}', 1, 3, 2, 0, 'active', now);
    decks.push(db.prepare('SELECT id, title, emoji, exam_date, created_at FROM decks WHERE id = ?').get(id) as DeckRow);
  }
});

afterEach(() => {
  (db as unknown as { prepare: typeof db.prepare }).prepare = origPrepare;
  prepares = 0;
});

function count(fn: () => void) {
  prepares = 0;
  (db as unknown as { prepare: typeof db.prepare }).prepare = ((...args: Parameters<typeof db.prepare>) => {
    prepares++;
    return origPrepare(...args);
  }) as typeof db.prepare;
  fn();
  return prepares;
}

describe('batched library reads', () => {
  it('deckTodayBatch runs a flat number of statements no matter how many decks', () => {
    const one = count(() => void deckTodayBatch([decks[0]]));
    const two = count(() => void deckTodayBatch(decks));
    expect(two).toBeLessThanOrEqual(one + 1); // one extra row must not add per-deck queries
    expect(two).toBeLessThanOrEqual(10);
    // The values still come back per deck.
    const out = deckTodayBatch(decks);
    expect(out.size).toBe(2);
    expect(out.get(decks[0].id)!.title).toBe('Batch deck 0');
    expect(out.get(decks[1].id)!.cards_total).toBe(5);
  });

  it('deckListSummaries runs a flat number of statements and matches deckSummary exactly', () => {
    const one = count(() => void deckListSummaries([decks[0]]));
    const two = count(() => void deckListSummaries(decks));
    expect(two).toBeLessThanOrEqual(one + 1);
    expect(two).toBeLessThanOrEqual(10);
    expect(deckListSummaries(decks)).toEqual(decks.map(deckSummary));
  });

  it('savantDueByDeck is a single statement', () => {
    expect(count(() => void savantDueByDeck())).toBe(1);
    expect(savantDueByDeck().size).toBe(0);
  });
});
