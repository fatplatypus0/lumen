/**
 * Exam-Sprint: a day-by-day plan from today through the exam, built only from facts we
 * already have — cards already scheduled on each day (grouped by their due date), the
 * deck's exam-driven new-card ramp (the same formula deckToday applies each morning)
 * and the same practice thresholds. Two documented choices:
 *
 *  - Each day's `daysLeft` is measured at UTC noon, which keeps the plan's quotas in
 *    step with what deckToday reports when the page is opened during that day.
 *  - Exam day itself gets no new cards — the "review, don't cram" intent deckToday
 *    states (its `daysLeft === 0` branch can never fire under ceil semantics, so the
 *    plan enforces it directly).
 *  - Every third day before the exam is a mock-exam day (`mock`): spaced retrieval of
 *    the whole deck beats massed review in the final week (Roediger & Karpicke 2006).
 *
 * A null plan means "no usable exam date" (missing or already past).
 */
import { parseUtc } from './memory.ts';

const DAY_MS = 86_400_000;
const NOON = 'T12:00:00Z';

export interface SprintInput {
  /** decks.exam_date as YYYY-MM-DD. */
  examDate: string;
  /** Epoch ms "now". */
  now: number;
  /** Reviews due right now (deckToday.reviews_due). */
  overdue: number;
  /** Untouched new cards (deckToday.new_remaining). */
  fresh: number;
  /** Future reviews grouped by calendar day (SQLite date(due)), ascending. */
  scheduled: { day: string; n: number }[];
  /** Active questions (deckToday.questions). */
  practiceTotal: number;
  /** Settings → Daily goals (deckToday reads the same store); null fields = automatic ramp. */
  goals?: { newPerDay: number | null; practicePerDay: number | null };
}

export interface SprintDay {
  date: string;
  daysLeft: number;
  newCards: number;
  reviews: number;
  practice: number;
  exam: boolean;
  /** Mock-exam day: every third day before the exam (spaced testing beats massed review). */
  mock: boolean;
}

export interface SprintPlan {
  examDate: string;
  daysLeft: number;
  days: SprintDay[];
  totals: { newCards: number; reviews: number; practice: number; mocks: number };
}

const utcDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/** Practice per day — deckToday's thresholds, verbatim; an explicit goal replaces them. */
function practiceFor(daysLeft: number, total: number, override: number | null | undefined): number {
  if (total === 0) return 0;
  if (override != null) return override;
  if (daysLeft <= 2) return 20;
  if (daysLeft <= 7) return 15;
  return 10;
}

export function sprintPlan(input: SprintInput): SprintPlan | null {
  const examMs = parseUtc(`${input.examDate}T23:59:59`);
  if (Number.isNaN(examMs)) return null;
  if (examMs < input.now) return null; // already behind us

  const byDay = new Map<string, number>();
  for (const s of input.scheduled) byDay.set(s.day, s.n);

  const todayStr = utcDay(input.now);
  const examDay = input.examDate;
  const examNoonMs = Date.parse(`${examDay}${NOON}`);
  const days: SprintDay[] = [];
  let remaining = input.fresh;

  // Walk calendar days from today to the exam (UTC days, matching date(due) grouping).
  for (let t = Date.parse(`${todayStr}${NOON}`); t <= examNoonMs; t += DAY_MS) {
    const date = utcDay(t);
    const isExam = date === examDay;
    const daysLeft = Math.max(0, Math.ceil((examMs - t) / DAY_MS));
    const reviews = (date === todayStr ? input.overdue : 0) + (byDay.get(date) ?? 0);
    let newCards = 0;
    if (!isExam && remaining > 0 && daysLeft >= 1) {
      newCards = input.goals?.newPerDay != null ? Math.min(remaining, input.goals.newPerDay) : Math.min(remaining, Math.max(5, Math.ceil(remaining / Math.max(1, daysLeft - 1))), 40);
      remaining -= newCards;
    }
    // Mock-exam days: every third day measured back from the exam (daysLeft 3, 6, 9…),
    // never on exam day itself, and only when the deck has questions to draw from.
    const mock = !isExam && daysLeft > 0 && daysLeft % 3 === 0 && input.practiceTotal > 0;
    days.push({ date, daysLeft, newCards, reviews, practice: practiceFor(daysLeft, input.practiceTotal, input.goals?.practicePerDay), exam: isExam, mock });
    if (days.length > 400) break; // safety valve: never walk more than a year
  }
  if (!days.length) return null;

  const totals = days.reduce((acc, d) => ({ newCards: acc.newCards + d.newCards, reviews: acc.reviews + d.reviews, practice: acc.practice + d.practice, mocks: acc.mocks + (d.mock ? 1 : 0) }), {
    newCards: 0,
    reviews: 0,
    practice: 0,
    mocks: 0,
  });
  return { examDate: examDay, daysLeft: days[0].daysLeft, days, totals };
}
