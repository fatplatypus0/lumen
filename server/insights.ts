import { db } from './db.ts';
import { conceptRetention } from './memory.ts';

/**
 * Study insights: the deck's history and trajectory, computed from data the app already
 * records (attempts, card_reviews, card schedules, concept memory). Nothing here writes.
 */

const DAY_MS = 86400000;
const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10);

interface DayCount {
  d: string;
  n: number;
}

export function deckInsights(deckId: number) {
  const nowMs = Date.now();
  const today = iso(nowMs);

  // ---- activity calendar: answers + card reviews per day, last ~17 weeks
  const answersByDay = db
    .prepare(`SELECT date(created_at) d, COUNT(*) n FROM attempts WHERE deck_id = ? AND action != 'skip' AND created_at >= datetime('now','-119 days') GROUP BY d`)
    .all(deckId) as DayCount[];
  const reviewsByDay = db.prepare(`SELECT date(created_at) d, COUNT(*) n FROM card_reviews WHERE deck_id = ? AND created_at >= datetime('now','-119 days') GROUP BY d`).all(deckId) as DayCount[];
  const activity = new Map<string, { answers: number; reviews: number }>();
  for (const r of answersByDay) activity.set(r.d, { answers: r.n, reviews: 0 });
  for (const r of reviewsByDay) {
    const cur = activity.get(r.d) ?? { answers: 0, reviews: 0 };
    cur.reviews = r.n;
    activity.set(r.d, cur);
  }

  // ---- review-load forecast: cards scheduled over the next 14 days (overdue folds into today)
  const dueRows = db.prepare(`SELECT date(due) d, COUNT(*) n FROM cards WHERE deck_id = ? AND enabled = 1 AND state != 0 AND due < datetime('now','+14 days') GROUP BY d`).all(deckId) as DayCount[];
  const forecast: { d: string; due: number }[] = Array.from({ length: 14 }, (_, i) => ({ d: iso(nowMs + i * DAY_MS), due: 0 }));
  for (const r of dueRows) {
    const slot = r.d <= today ? forecast[0] : forecast.find((f) => f.d === r.d);
    if (slot) slot.due += r.n;
  }

  // ---- accuracy history: daily correct-rate for the last 8 weeks (client buckets into weeks)
  const accuracy = db
    .prepare(
      `SELECT date(created_at) d, COUNT(*) n, SUM(correct) c FROM attempts
       WHERE deck_id = ? AND action != 'skip' AND correct IS NOT NULL AND created_at >= datetime('now','-56 days') GROUP BY d ORDER BY d`,
    )
    .all(deckId) as { d: string; n: number; c: number | null }[];

  // ---- retention projection: predicted recall today → +30 days if you stopped studying now
  const concepts = db.prepare('SELECT importance, attempts, stability, last_correct FROM concepts WHERE deck_id = ?').all(deckId) as {
    importance: number;
    attempts: number;
    stability: number;
    last_correct: string | null;
  }[];
  const weight = concepts.reduce((n, c) => n + c.importance, 0) || 1;
  const readinessAt = (ms: number) => concepts.reduce((n, c) => n + (c.attempts ? conceptRetention(c.last_correct, c.stability, ms) * c.importance : 0), 0) / weight;
  const studied = concepts.some((c) => c.attempts > 0);
  const projection = studied ? Array.from({ length: 31 }, (_, day) => Math.round(readinessAt(nowMs + day * DAY_MS) * 1000) / 1000) : null;
  const deck = db.prepare('SELECT exam_date FROM decks WHERE id = ?').get(deckId) as { exam_date: string | null } | undefined;
  const examInDays = deck?.exam_date ? Math.ceil((new Date(`${deck.exam_date}T23:59:59Z`).getTime() - nowMs) / DAY_MS) : null;

  // ---- lifetime totals + streak records, from the full per-day history
  const history = db
    .prepare(
      `SELECT d, SUM(n) n FROM (
         SELECT date(created_at) d, COUNT(*) n FROM attempts WHERE deck_id = ? AND action != 'skip' GROUP BY d
         UNION ALL
         SELECT date(created_at) d, COUNT(*) n FROM card_reviews WHERE deck_id = ? GROUP BY d
       ) GROUP BY d ORDER BY d`,
    )
    .all(deckId, deckId) as DayCount[];
  let longestStreak = 0;
  let run = 0;
  let prev: string | null = null;
  for (const r of history) {
    run = prev !== null && Date.parse(r.d) - Date.parse(prev) === DAY_MS ? run + 1 : 1;
    longestStreak = Math.max(longestStreak, run);
    prev = r.d;
  }
  const totalAnswers = (db.prepare(`SELECT COUNT(*) n FROM attempts WHERE deck_id = ? AND action != 'skip'`).get(deckId) as { n: number }).n;
  const totalReviews = (db.prepare(`SELECT COUNT(*) n FROM card_reviews WHERE deck_id = ?`).get(deckId) as { n: number }).n;

  return {
    activity: [...activity.entries()].map(([d, v]) => ({ d, ...v })).sort((a, b) => (a.d < b.d ? -1 : 1)),
    forecast,
    accuracy,
    projection,
    examInDays: examInDays !== null && examInDays >= 0 ? examInDays : null,
    totals: {
      answers: totalAnswers,
      reviews: totalReviews,
      studyDays: history.length,
      longestStreak,
      firstDay: history[0]?.d ?? null,
      busiestDay: history.reduce((a: DayCount | null, r) => (a === null || r.n > a.n ? r : a), null),
    },
  };
}
