/** Flashcards: FSRS review flow + leech detection (cards that keep failing get suspended, not repeated forever). */
import { beforeAll, describe, expect, it } from 'vitest';
import { createEmptyCard } from 'ts-fsrs';
import { db } from '../db.ts';
import { LEECH_LAPSES, allCards, reviewCard, undoReview } from '../study.ts';

let deckId: number;

const insertCard = (fsrs: object, front: string) =>
  Number(
    db
      .prepare('INSERT INTO cards(deck_id, front, back, fsrs, due, state, stability, reps, enabled) VALUES (?,?,?,?,?,?,?,?,1)')
      .run(deckId, front, 'back', JSON.stringify(fsrs), new Date().toISOString(), (fsrs as { state?: number }).state ?? 0, (fsrs as { stability?: number }).stability ?? 0, 0).lastInsertRowid,
  );

/** A card in Review state that has already lapsed `lapses` times. */
const reviewStateCard = (lapses: number) => ({
  ...createEmptyCard(new Date(Date.now() - 30 * 86400000)),
  state: 2, // Review
  stability: 5,
  difficulty: 6,
  reps: lapses + 3,
  lapses,
  last_review: new Date(Date.now() - 5 * 86400000),
  due: new Date(),
});

beforeAll(() => {
  deckId = Number(db.prepare("INSERT INTO decks(title) VALUES ('Cards deck')").run().lastInsertRowid);
});

describe('flashcard reviews', () => {
  it('a normal review schedules the card forward without suspending it', () => {
    const id = insertCard(createEmptyCard(new Date()), 'fresh card');
    const out = reviewCard(id, 3); // Good
    expect(out.suspendedAsLeech).toBe(false);
    expect(out.enabled).toBe(true);
    expect(out.leech).toBe(false);
  });

  it(`failing a review-state card for the ${LEECH_LAPSES}th time suspends it as a leech`, () => {
    const id = insertCard(reviewStateCard(LEECH_LAPSES - 1), 'leech card');
    const out = reviewCard(id, 1); // Again → lapse number LEECH_LAPSES
    expect(out.suspendedAsLeech).toBe(true);
    expect(out.enabled).toBe(false);
    expect(out.leech).toBe(true);
    expect(out.lapses).toBe(LEECH_LAPSES);
    // and it is flagged in the browse list
    const listed = allCards(deckId).find((c) => c.id === id)!;
    expect(listed.leech).toBe(true);
    expect(listed.enabled).toBe(false);
  });

  it('an ordinary lapse well below the threshold does not suspend', () => {
    const id = insertCard(reviewStateCard(2), 'hard but fine');
    const out = reviewCard(id, 1);
    expect(out.suspendedAsLeech).toBe(false);
    expect(out.enabled).toBe(true);
  });

  it('a resumed leech is not re-suspended by a passing review', () => {
    const id = insertCard(reviewStateCard(LEECH_LAPSES + 1), 'rewritten card');
    db.prepare('UPDATE cards SET enabled = 1 WHERE id = ?').run(id);
    const out = reviewCard(id, 3); // Good
    expect(out.suspendedAsLeech).toBe(false);
    expect(out.enabled).toBe(true);
  });
});

describe('review undo', () => {
  it('restores the pre-review scheduling state and removes the review-log row', () => {
    const id = insertCard(reviewStateCard(1), 'undo me');
    const before = db.prepare('SELECT fsrs, due, state, stability, reps FROM cards WHERE id = ?').get(id) as Record<string, unknown>;
    reviewCard(id, 4); // Easy — pushes due far out
    const logged = db.prepare('SELECT COUNT(*) n FROM card_reviews WHERE card_id = ?').get(id) as { n: number };
    expect(logged.n).toBe(1);

    const restored = undoReview(id);
    const after = db.prepare('SELECT fsrs, due, state, stability, reps FROM cards WHERE id = ?').get(id) as Record<string, unknown>;
    expect(after).toEqual(before);
    expect(restored.due).toBe(before.due);
    expect((db.prepare('SELECT COUNT(*) n FROM card_reviews WHERE card_id = ?').get(id) as { n: number }).n).toBe(0);
  });

  it('undoing a leech suspension re-enables the card', () => {
    const id = insertCard(reviewStateCard(LEECH_LAPSES - 1), 'leech undo');
    const out = reviewCard(id, 1); // Again → suspended as leech
    expect(out.suspendedAsLeech).toBe(true);
    const restored = undoReview(id);
    expect(restored.enabled).toBe(true);
  });

  it('refuses a second undo and cards never reviewed', () => {
    const id = insertCard(reviewStateCard(1), 'nothing to undo');
    expect(() => undoReview(id)).toThrowError(/Nothing to undo/);
    reviewCard(id, 3);
    undoReview(id);
    expect(() => undoReview(id)).toThrowError(/Nothing to undo/);
  });

  // ---- offline replays: ratings queued on a phone without signal are backdated honestly
  it('a backdated review schedules from the real review time and logs it', () => {
    const id = insertCard(createEmptyCard(new Date(Date.now() - 3 * 86400000)), 'offline replay');
    const twoDaysAgo = new Date(Date.now() - 2 * 86400000);
    const out = reviewCard(id, 3, twoDaysAgo.toISOString());
    // A Good rating on a new card schedules minutes ahead — of the *backdated* time, so it's already due again.
    expect(new Date(out.due).getTime()).toBeLessThan(Date.now());
    const log = db.prepare('SELECT created_at FROM card_reviews WHERE card_id = ? ORDER BY id DESC LIMIT 1').get(id) as { created_at: string };
    expect(log.created_at.slice(0, 10)).toBe(twoDaysAgo.toISOString().slice(0, 10));
  });

  it('rejects future or ancient reviewedAt values (treated as now)', () => {
    const id = insertCard(createEmptyCard(new Date()), 'bad timestamps');
    const out = reviewCard(id, 3, new Date(Date.now() + 86400000).toISOString()); // future → now
    expect(new Date(out.due).getTime()).toBeGreaterThan(Date.now());
    const id2 = insertCard(createEmptyCard(new Date()), 'ancient timestamp');
    const out2 = reviewCard(id2, 3, new Date(Date.now() - 90 * 86400000).toISOString()); // too old → now
    expect(new Date(out2.due).getTime()).toBeGreaterThan(Date.now());
    const id3 = insertCard(createEmptyCard(new Date()), 'garbage timestamp');
    const out3 = reviewCard(id3, 3, 'not-a-date'); // garbage → now
    expect(new Date(out3.due).getTime()).toBeGreaterThan(Date.now());
  });
});
