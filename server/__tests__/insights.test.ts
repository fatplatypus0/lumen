/** Study insights: activity history, review forecast, retention projection, streak records. */
import { beforeAll, describe, expect, it } from 'vitest';
import { createEmptyCard } from 'ts-fsrs';
import { db } from '../db.ts';
import { deckInsights } from '../insights.ts';

let deckId: number;
const day = (offset: number) => new Date(Date.now() + offset * 86400000).toISOString();
const date = (offset: number) => day(offset).slice(0, 10);

beforeAll(() => {
  deckId = Number(db.prepare("INSERT INTO decks(title, exam_date) VALUES ('Insights deck', ?)").run(date(10)).lastInsertRowid);
  const qid = Number(db.prepare("INSERT INTO questions(deck_id, type, payload) VALUES (?, 'tf', '{}')").run(deckId).lastInsertRowid);
  // Three study days: 4 days ago, 3 days ago, 2 days ago (a 3-day run), with known accuracy.
  const addAttempt = (offset: number, correct: number) =>
    db.prepare("INSERT INTO attempts(question_id, deck_id, action, correct, created_at) VALUES (?,?,'answer',?,datetime(?))").run(qid, deckId, correct, day(offset));
  addAttempt(-4, 1);
  addAttempt(-4, 0);
  addAttempt(-3, 1);
  addAttempt(-2, 1);
  // A card review on a separate older day (extends study-day count but not the streak).
  const cid = Number(
    db.prepare('INSERT INTO cards(deck_id, front, back, fsrs, due, state, enabled) VALUES (?,?,?,?,?,2,1)').run(deckId, 'f', 'b', JSON.stringify(createEmptyCard(new Date())), day(3)).lastInsertRowid,
  );
  db.prepare('INSERT INTO card_reviews(card_id, deck_id, rating, created_at) VALUES (?,?,3,datetime(?))').run(cid, deckId, day(-10));
  // Cards due: one overdue (folds into today), one in 3 days (the one above), one far future (outside window).
  db.prepare('INSERT INTO cards(deck_id, front, back, fsrs, due, state, enabled) VALUES (?,?,?,?,?,2,1)').run(deckId, 'o', 'b', JSON.stringify(createEmptyCard(new Date())), day(-1));
  db.prepare('INSERT INTO cards(deck_id, front, back, fsrs, due, state, enabled) VALUES (?,?,?,?,?,2,1)').run(deckId, 'far', 'b', JSON.stringify(createEmptyCard(new Date())), day(40));
  // A studied concept so the projection exists and decays.
  db.prepare('INSERT INTO concepts(deck_id, name, importance, theta, attempts, correct, stability, last_correct) VALUES (?,?,1,1,5,4,4,datetime(?))').run(deckId, 'Osmosis', day(-1));
});

describe('deck insights', () => {
  it('buckets activity by day and counts both answers and card reviews', () => {
    const ins = deckInsights(deckId);
    const d4 = ins.activity.find((a) => a.d === date(-4));
    expect(d4?.answers).toBe(2);
    const d10 = ins.activity.find((a) => a.d === date(-10));
    expect(d10?.reviews).toBe(1);
  });

  it('forecasts due load with overdue folded into today and far-future excluded', () => {
    const ins = deckInsights(deckId);
    expect(ins.forecast).toHaveLength(14);
    expect(ins.forecast[0].d).toBe(date(0));
    expect(ins.forecast[0].due).toBe(1); // the overdue card
    expect(ins.forecast.find((f) => f.d === date(3))?.due).toBe(1);
    expect(ins.forecast.reduce((n, f) => n + f.due, 0)).toBe(2); // day-40 card is outside the window
  });

  it('projects retention as a declining curve and flags the exam day', () => {
    const ins = deckInsights(deckId);
    expect(ins.projection).toHaveLength(31);
    expect(ins.projection![0]).toBeGreaterThan(ins.projection![30]); // forgetting curve declines
    expect(ins.projection!.every((p) => p >= 0 && p <= 1)).toBe(true);
    expect(ins.examInDays).toBeGreaterThanOrEqual(9);
    expect(ins.examInDays).toBeLessThanOrEqual(11);
  });

  it('totals study days, answers, reviews, and the longest streak', () => {
    const ins = deckInsights(deckId);
    expect(ins.totals.answers).toBe(4);
    expect(ins.totals.reviews).toBe(1);
    expect(ins.totals.studyDays).toBe(4); // -10, -4, -3, -2
    expect(ins.totals.longestStreak).toBe(3); // the -4 → -2 run
    expect(ins.totals.firstDay).toBe(date(-10));
    expect(ins.totals.busiestDay?.d).toBe(date(-4));
  });

  it('daily accuracy rows carry counts for weekly bucketing', () => {
    const ins = deckInsights(deckId);
    const d4 = ins.accuracy.find((a) => a.d === date(-4));
    expect(d4?.n).toBe(2);
    expect(d4?.c).toBe(1);
  });
});
