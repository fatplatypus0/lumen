/** Flashcards: FSRS review flow + leech detection (cards that keep failing get suspended, not repeated forever). */
import { beforeAll, describe, expect, it } from 'vitest';
import { createEmptyCard } from 'ts-fsrs';
import { db } from '../db.ts';
import { LEECH_LAPSES, allCards, reviewCard } from '../study.ts';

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
