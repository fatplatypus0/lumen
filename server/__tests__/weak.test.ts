/** Weakness-targeted practice (study.ts weakSpots + drill mode 'weak'): ranking
 * practiced-but-sagging concepts and restricting the question pool to them. */
import { beforeAll, describe, expect, it } from 'vitest';
import { db } from '../db.ts';
import { WEAK_MASTERY, deckToday, nextQuestion, weakSpots } from '../study.ts';

const DAY = 86_400_000;
const daysAgo = (n: number) => new Date(Date.now() - n * DAY).toISOString();

let deckId: number;
let strongId: number; // high theta, fresh — not weak
let weakId: number; // important, low theta, faded — weakest
let fadedId: number; // learned fine, but retention has decayed
let newId: number; // never practiced — not "weak", just new
let noQId: number; // weak but has no questions to drill

const mkConcept = (name: string, o: { importance?: number; theta?: number; attempts?: number; correct?: number; stability?: number; lastCorrect?: string | null }) =>
  Number(
    db
      .prepare('INSERT INTO concepts(deck_id, name, importance, theta, attempts, correct, stability, last_correct) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(deckId, name, o.importance ?? 3, o.theta ?? 0, o.attempts ?? 0, o.correct ?? 0, o.stability ?? 0, o.lastCorrect ?? null).lastInsertRowid,
  );
const mkQuestion = (conceptId: number | null, o: { lastResult?: number | null; timesSeen?: number } = {}) =>
  db
    .prepare("INSERT INTO questions(deck_id, concept_id, type, payload, last_result, times_seen) VALUES (?, ?, 'mc', ?, ?, ?)")
    .run(deckId, conceptId, JSON.stringify({ stem: 'Q?', options: ['a', 'b'], answer: 0 }), o.lastResult ?? null, o.timesSeen ?? 0);

beforeAll(() => {
  deckId = Number(db.prepare("INSERT INTO decks(title) VALUES ('Weak-spot deck')").run().lastInsertRowid);
  strongId = mkConcept('Strong suit', { theta: 2, attempts: 6, correct: 6, stability: 30, lastCorrect: daysAgo(0) });
  weakId = mkConcept('Achilles heel', { importance: 5, theta: -1, attempts: 4, correct: 1, stability: 1, lastCorrect: daysAgo(10) });
  fadedId = mkConcept('Faded memory', { importance: 2, theta: 1, attempts: 3, correct: 3, stability: 2, lastCorrect: daysAgo(14) });
  newId = mkConcept('Untouched', {});
  noQId = mkConcept('Undrillable', { importance: 4, theta: -2, attempts: 3, correct: 0, stability: 1, lastCorrect: daysAgo(20) });

  mkQuestion(strongId, { lastResult: 1, timesSeen: 3 });
  mkQuestion(weakId, { lastResult: 0, timesSeen: 2 });
  mkQuestion(weakId);
  mkQuestion(weakId);
  mkQuestion(fadedId);
  mkQuestion(fadedId);
  mkQuestion(newId);
});

describe('weakSpots', () => {
  it('ranks practiced, sagging concepts by importance × how far they fell', () => {
    const spots = weakSpots(deckId);
    expect(spots.map((s) => s.id)).toEqual([weakId, fadedId]);
    expect(spots[0].mastery).toBeLessThan(WEAK_MASTERY);
    expect(spots[0].score).toBeGreaterThan(spots[1].score);
  });

  it('ignores strong, never-practiced, and question-less concepts', () => {
    const ids = weakSpots(deckId).map((s) => s.id);
    expect(ids).not.toContain(strongId);
    expect(ids).not.toContain(newId);
    expect(ids).not.toContain(noQId);
  });

  it('reports accuracy and open mistakes per concept', () => {
    const heel = weakSpots(deckId).find((s) => s.id === weakId)!;
    expect(heel.accuracy).toBeCloseTo(0.25);
    expect(heel.mistakes).toBe(1);
    expect(heel.questions).toBe(3);
  });

  it('respects the limit', () => {
    expect(weakSpots(deckId, 1)).toHaveLength(1);
    expect(weakSpots(deckId, 1)[0].id).toBe(weakId);
  });
});

describe("drill mode 'weak'", () => {
  it('serves questions only from weak concepts and names its targets', () => {
    for (let i = 0; i < 5; i++) {
      const r = nextQuestion(deckId, { mode: 'weak' });
      expect(r.question).not.toBeNull();
      expect([weakId, fadedId]).toContain(r.question!.concept_id);
      expect(r.stats.targets).toEqual(['Achilles heel', 'Faded memory']);
    }
  });

  it('comes up empty when nothing is weak', () => {
    const solid = Number(db.prepare("INSERT INTO decks(title) VALUES ('Solid deck')").run().lastInsertRowid);
    db.prepare('INSERT INTO concepts(deck_id, name, theta, attempts, correct, stability, last_correct) VALUES (?, ?, 2, 5, 5, 30, ?)').run(solid, 'Rock', daysAgo(0));
    const r = nextQuestion(solid, { mode: 'weak' });
    expect(r.question).toBeNull();
    expect(r.stats.targets).toEqual([]);
  });
});

describe('deckToday weak-spot summary', () => {
  it('counts weak spots and names the weakest', () => {
    const row = db.prepare('SELECT id, title, emoji, exam_date FROM decks WHERE id = ?').get(deckId) as Parameters<typeof deckToday>[0];
    const t = deckToday(row);
    expect(t.weak_spots).toBe(2);
    expect(t.weakest).toBe('Achilles heel');
  });
});
