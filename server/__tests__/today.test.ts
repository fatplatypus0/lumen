/** The day planner (study.ts deckToday + dueCards new-card quota): what's due,
 * exam-aware pacing of new cards, practice goals, and today's progress. */
import { createEmptyCard } from 'ts-fsrs';
import { beforeAll, describe, expect, it } from 'vitest';
import { db, setDailyGoals } from '../db.ts';
import { deckToday, dueCards } from '../study.ts';

const DAY = 86_400_000;
const past = new Date(Date.now() - DAY).toISOString();
const future = new Date(Date.now() + DAY).toISOString();

let emptyId: number;
let plainId: number; // no exam date
let examId: number; // exam in 5 days
let pastId: number; // exam already happened

const mkDeck = (title: string, exam: string | null) => Number(db.prepare('INSERT INTO decks(title, exam_date) VALUES (?, ?)').run(title, exam).lastInsertRowid);
const row = (id: number) => db.prepare('SELECT id, title, emoji, exam_date FROM decks WHERE id = ?').get(id) as Parameters<typeof deckToday>[0];
const mkCards = (deckId: number, n: number, extra: Partial<{ state: number; due: string; enabled: number }> = {}) => {
  const state = extra.state ?? 0;
  // Every card carries the FSRS blob publicCard() parses, like the real insert path.
  const fsrs =
    state === 0 ? JSON.stringify(createEmptyCard()) : JSON.stringify({ due: extra.due, stability: 3, difficulty: 5, elapsed_days: 0, scheduled_days: 1, reps: 2, lapses: 0, state, last_review: past });
  const stmt = db.prepare('INSERT INTO cards(deck_id, front, back, state, due, enabled, fsrs) VALUES (?, ?, ?, ?, ?, ?, ?)');
  for (let i = 0; i < n; i++) stmt.run(deckId, `F${i}`, `B${i}`, state, extra.due ?? null, extra.enabled ?? 1, fsrs);
};
const mkQuestions = (deckId: number, n: number, lastResult: number | null = null) => {
  const stmt = db.prepare("INSERT INTO questions(deck_id, type, payload, last_result) VALUES (?, 'mc', '{}', ?)");
  for (let i = 0; i < n; i++) stmt.run(deckId, lastResult);
};

beforeAll(() => {
  emptyId = mkDeck('Empty deck', null);

  // Steady-state deck: 25 unseen cards, 3 reviews due, 1 due later, questions with 2 mistakes.
  plainId = mkDeck('Plain deck', null);
  mkCards(plainId, 25);
  mkCards(plainId, 3, { state: 2, due: past });
  mkCards(plainId, 1, { state: 2, due: future });
  mkCards(plainId, 2, { state: 2, due: past, enabled: 0 }); // suspended — never due
  mkQuestions(plainId, 6);
  mkQuestions(plainId, 2, 0); // past mistakes

  // Exam deck: full timestamp exam date makes days_left deterministic (= 5).
  examId = mkDeck('Exam deck', new Date(Date.now() + 5 * DAY).toISOString());
  mkCards(examId, 30);
  mkQuestions(examId, 4);

  pastId = mkDeck('Done exam', new Date(Date.now() - 2 * DAY).toISOString());
  mkCards(pastId, 12);
  mkQuestions(pastId, 3);
});

describe('deckToday', () => {
  it('returns zeros for an empty deck', () => {
    const t = deckToday(row(emptyId));
    expect(t).toMatchObject({ cards_total: 0, reviews_due: 0, new_remaining: 0, new_quota: 0, questions: 0, mistakes: 0, practice_goal: 0, days_left: null, processing: false });
  });

  it('splits review-due from unseen and skips disabled cards', () => {
    const t = deckToday(row(plainId));
    expect(t.cards_total).toBe(31);
    expect(t.reviews_due).toBe(3); // not the future one, not the suspended ones
    expect(t.new_remaining).toBe(25);
    expect(t.mistakes).toBe(2);
    expect(t.questions).toBe(8);
  });

  it('paces 10 new cards a day and 10 practice questions without an exam', () => {
    const t = deckToday(row(plainId));
    expect(t.new_quota).toBe(10);
    expect(t.practice_goal).toBe(10);
  });

  it('spreads new cards over the days before the exam and raises the practice goal', () => {
    const t = deckToday(row(examId));
    expect(t.days_left).toBe(5);
    expect(t.new_quota).toBe(Math.ceil(30 / 4)); // last day reserved for review
    expect(t.practice_goal).toBe(15); // within a week of the exam
  });

  it('treats a passed exam like no exam, but flags it', () => {
    const t = deckToday(row(pastId));
    expect(t.exam_past).toBe(true);
    expect(t.days_left).toBeNull();
    expect(t.new_quota).toBe(10);
    expect(t.practice_goal).toBe(10);
  });

  it('counts today’s reviews and non-skip attempts as progress', () => {
    const cardId = (db.prepare('SELECT id FROM cards WHERE deck_id = ? LIMIT 1').get(plainId) as { id: number }).id;
    db.prepare('INSERT INTO card_reviews(card_id, deck_id, rating) VALUES (?, ?, 3)').run(cardId, plainId);
    const qId = (db.prepare('SELECT id FROM questions WHERE deck_id = ? LIMIT 1').get(plainId) as { id: number }).id;
    db.prepare("INSERT INTO attempts(question_id, deck_id, action, correct) VALUES (?, ?, 'answer', 1)").run(qId, plainId);
    db.prepare("INSERT INTO attempts(question_id, deck_id, action) VALUES (?, ?, 'skip')").run(qId, plainId);
    const t = deckToday(row(plainId));
    expect(t.done_reviews).toBe(1);
    expect(t.done_practice).toBe(1); // the skip doesn't count
  });

  it('flags decks with material still processing', () => {
    db.prepare("INSERT INTO materials(deck_id, kind, name, status) VALUES (?, 'pdf', 'Slides', 'generating')").run(emptyId);
    expect(deckToday(row(emptyId)).processing).toBe(true);
    db.prepare("UPDATE materials SET status = 'ready' WHERE deck_id = ?").run(emptyId);
    expect(deckToday(row(emptyId)).processing).toBe(false);
  });
});

describe('dueCards new-card quota', () => {
  it('caps how many unseen cards join the queue', () => {
    const q2 = dueCards(plainId, null, 50, 2);
    expect(q2.filter((c) => c.stage === 'New')).toHaveLength(2);
    expect(q2.filter((c) => c.stage !== 'New')).toHaveLength(3); // due reviews always ride along
  });

  it('a zero quota means reviews only, and the default cap still applies', () => {
    expect(dueCards(plainId, null, 50, 0).filter((c) => c.stage === 'New')).toHaveLength(0);
    expect(dueCards(plainId, null, 50).filter((c) => c.stage === 'New')).toHaveLength(20); // old behaviour untouched
    // an explicit daily goal is the user's own number: honoured (no 20 re-cap) up to the session limit
    expect(dueCards(plainId, null, 50, 99).filter((c) => c.stage === 'New')).toHaveLength(25); // all 25 unseen join
  });
});

describe('daily goals override (Settings → Daily goals)', () => {
  it('replaces both automatic quotas, then reverts when cleared', () => {
    setDailyGoals({ newPerDay: 4, practicePerDay: 6 });
    try {
      const t = deckToday(row(plainId)); // no exam: auto would be 10 / 10
      expect(t.new_quota).toBe(4);
      expect(t.practice_goal).toBe(6);
      const e = deckToday(row(examId)); // exam ramp would be 8 / 15
      expect(e.new_quota).toBe(4);
      expect(e.practice_goal).toBe(6);
      setDailyGoals({ newPerDay: null, practicePerDay: null });
      expect(deckToday(row(plainId)).new_quota).toBe(10);
      expect(deckToday(row(plainId)).practice_goal).toBe(10);
      expect(deckToday(row(examId)).practice_goal).toBe(15);
    } finally {
      setDailyGoals({ newPerDay: null, practicePerDay: null });
    }
  });

  it('applies a goal when the exam is only hours away (daysLeft = 1 under ceil semantics)', () => {
    const examSoon = mkDeck('Exam in six hours', new Date(Date.now() + 6 * 3600_000).toISOString());
    mkCards(examSoon, 10);
    mkQuestions(examSoon, 3);
    setDailyGoals({ newPerDay: 9, practicePerDay: 2 });
    try {
      const t = deckToday(row(examSoon));
      expect(t.days_left).toBe(1); // ceil semantics: hours away is still one day out
      expect(t.new_quota).toBe(9); // explicit goal replaces the ramp
      expect(t.practice_goal).toBe(2);
    } finally {
      setDailyGoals({ newPerDay: null, practicePerDay: null });
    }
  });

  it('a goal of 0 means deliberately none', () => {
    setDailyGoals({ newPerDay: 0, practicePerDay: 0 });
    try {
      const t = deckToday(row(plainId));
      expect(t.new_quota).toBe(0);
      expect(t.practice_goal).toBe(0);
    } finally {
      setDailyGoals({ newPerDay: null, practicePerDay: null });
    }
  });
});
