/**
 * Tier 3 — Weekly battle plan (item 11).
 *
 * Due load + weak points + exam dates → a short AI-written schedule rendered on the
 * Today page ("Tue: 40 min on membrane transport, skip organelles (mastered).").
 * Every number and concept name in the prompt comes straight from the same
 * deckTodayBatch computation the Today page itself renders, so the narrator can only
 * describe reality — it cannot invent decks, topics or dates.
 *
 * One plan per day, cached against a hash of its exact inputs (a changed exam date or
 * a finished deck regenerates on the next visit); `force` bypasses the cache. Without
 * AI configured the endpoint reports available:false and the card simply doesn't render.
 */
import { createHash } from 'node:crypto';
import { db, getSetting, setSetting } from './db.ts';
import { aiEnabled, chat } from './llm.ts';
import { deckTodayBatch } from './study.ts';
import { savantDueByDeck } from './savant.ts';

export const PLAN_PROMPT_VERSION = 1;
const CACHE_KEY = 'battle_plan';
const MAX_LINES = 6;

export interface PlanDeckInput {
  title: string;
  exam_date: string | null;
  days_left: number | null;
  due: number;
  minutes: number;
  weakest: string | null;
  weak_spots: number;
  mistakes: number;
}

export interface BattlePlanInput {
  date: string;
  weekdays: string[];
  decks: PlanDeckInput[];
  hash: string;
}

interface CachedPlan {
  date: string;
  hash: string;
  lines: string[];
  at: number;
}

/** Everything the narrator may know: one compact record per deck, from the live plan. */
export function battlePlanInput(now = new Date()): BattlePlanInput {
  const date = now.toISOString().slice(0, 10);
  const rows = db.prepare('SELECT id, title, emoji, exam_date FROM decks ORDER BY id').all() as { id: number; title: string; emoji: string; exam_date: string | null }[];
  const today = deckTodayBatch(rows);
  const savant = savantDueByDeck();
  const decks: PlanDeckInput[] = rows.map((r) => {
    const d = today.get(r.id)!;
    const practiceLeft = Math.max(0, d.practice_goal - d.done_practice);
    const due = d.reviews_due + d.new_quota + (savant.get(r.id) ?? 0) + practiceLeft;
    const minutes = Math.round(d.reviews_due * 0.4 + d.new_quota * 0.6 + (savant.get(r.id) ?? 0) * 4 + practiceLeft * 0.5 + d.mistakes * 0.5);
    return { title: r.title, exam_date: d.exam_date, days_left: d.days_left, due, minutes, weakest: d.weakest, weak_spots: d.weak_spots, mistakes: d.mistakes };
  });
  const weekdays = Array.from({ length: 5 }, (_, i) => new Date(now.getTime() + i * 86_400_000).toLocaleDateString('en-US', { weekday: 'short', timeZone: 'UTC' }));
  const hash = createHash('sha256')
    .update(`v${PLAN_PROMPT_VERSION}|${date}|${JSON.stringify(decks)}`)
    .digest('hex')
    .slice(0, 16);
  return { date, weekdays, decks, hash };
}

const fmtDeck = (d: PlanDeckInput): string => {
  const when =
    d.exam_date == null
      ? 'no exam date'
      : d.days_left == null
        ? 'exam date already passed'
        : `${d.exam_date} (${d.days_left === 0 ? 'TODAY' : d.days_left === 1 ? 'tomorrow' : `${d.days_left} days away`})`;
  const weak = d.weakest ? `weakest: ${d.weakest} (${d.weak_spots} weak spot${d.weak_spots === 1 ? '' : 's'})` : 'no weak spots recorded';
  return `- "${d.title}" · exam ${when} · due today: ${d.due} items (~${d.minutes} min), mistakes to fix: ${d.mistakes} · ${weak}`;
};

export const PLAN_SYSTEM = (lang: 'en' | 'es' = 'en') =>
  `You are Lumen's study coach writing a battle plan for the days ahead.
Respond with the plan lines only: no intro, no preamble, no markdown, no blank lines.
Write every line in ${lang === 'es' ? 'Spanish' : 'English'}.`;

export function buildPlanPrompt(input: BattlePlanInput): string {
  const days = input.weekdays.join(', ');
  const decks = input.decks.length ? input.decks.map(fmtDeck).join('\n') : '- (no decks yet)';
  return `Rules:
- Use ONLY the decks and numbers below. Never invent decks, topics, concepts or dates. Concept names may only come from the deck titles and "weakest" fields given.
- One line per day, up to 5 lines, each at most 130 characters, format: "<Day>: <minutes> min on <focus>" — for example "Tue: 40 min on membrane transport, skip organelles (mastered)".
- Day names in order, starting with today or tomorrow: ${days}. Use those short day names.
- Lead with the weakest concepts (they are named below) and the mistakes to fix. When a deck has no weak spots and nothing due, you may say to skip it because it is mastered.
- Respect exam deadlines: the deck closest to its exam gets the lion's share of the days before it; on exam day, review only.

Today is ${input.date} (${input.weekdays[0]}).

DECKS:
${decks}`;
}

function readCache(): CachedPlan | null {
  const raw = getSetting(CACHE_KEY);
  if (!raw) return null;
  try {
    const c = JSON.parse(raw) as CachedPlan;
    return Array.isArray(c.lines) && c.lines.length ? c : null;
  } catch {
    return null;
  }
}

export interface BattlePlanResult {
  available: boolean;
  date: string;
  lines: string[] | null;
  cached: boolean;
  error?: string;
}

/** Generate (or serve today's cached) battle plan. Never throws — failures come back as `error`. */
export async function generateBattlePlan(opts: { force?: boolean; lang?: 'en' | 'es' } = {}): Promise<BattlePlanResult> {
  const input = battlePlanInput();
  // AI off → the card doesn't render, even for a plan generated earlier today: it is an
  // AI-written plan, and the endpoint must not claim otherwise.
  if (!aiEnabled()) return { available: false, date: input.date, lines: null, cached: false };
  const cached = readCache();
  if (!opts.force && cached && cached.date === input.date && cached.hash === input.hash) return { available: true, date: input.date, lines: cached.lines, cached: true };
  try {
    const md = await chat(PLAN_SYSTEM(opts.lang ?? 'en'), buildPlanPrompt(input), {
      maxTokens: 600,
      temperature: 0.7,
      timeoutMs: 60_000,
    });
    const lines = md
      .split('\n')
      .map((l) => l.replace(/^\s*(?:[-*••]|\d+[.)])\s*/, '').trim())
      .filter((l) => l.length > 3)
      .slice(0, MAX_LINES)
      .map((l) => l.slice(0, 240));
    if (!lines.length) throw new Error('The plan came back empty.');
    setSetting(CACHE_KEY, JSON.stringify({ date: input.date, hash: input.hash, lines, at: Date.now() } satisfies CachedPlan));
    return { available: true, date: input.date, lines, cached: false };
  } catch (e) {
    return { available: true, date: input.date, lines: null, cached: false, error: (e as Error).message };
  }
}
