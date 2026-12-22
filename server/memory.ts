/**
 * Concept-level memory model: forgetting, review scheduling and readiness.
 *
 * Why this exists (see docs/savant-mode-research.md for the sources):
 * - Performance during a study session is a poor index of learning (Soderstrom & Bjork 2015):
 *   what matters is what survives time. So every concept carries a *stability* (how slowly it
 *   decays) and the app reasons about *retrievability* — the probability a learner could
 *   recall it right now — instead of a frozen "mastered" flag.
 * - The retrievability curve is FSRS's power forgetting curve: R(t) = (1 + t / 9S)^-1,
 *   calibrated so R = 90% exactly when t = S days (same convention the flashcards use).
 * - Review gaps are anchored to the exam date: the optimal gap between reviews is roughly
 *   10–20% of the time you need to remember the material (Cepeda, Vul, Rohrer, Wixted &
 *   Pashler 2008 — the "temporal ridgeline"). Without an exam date, gaps expand geometrically.
 *
 * Everything here is pure (no database, no clock reads) so it is unit-testable.
 */

const DAY_MS = 86_400_000;

export const DEFAULT_RELEARN_GAPS = [1, 3, 7, 14, 30, 60]; // days; successive relearning, extended

export const daysBetween = (fromMs: number, toMs: number) => Math.max(0, (toMs - fromMs) / DAY_MS);

export const parseUtc = (iso: string) => Date.parse(iso.endsWith('Z') || iso.includes('+') ? iso : iso.replace(' ', 'T') + 'Z');

/** P(recall) after `days` for a memory with the given stability (days). No history → 0. */
export function retrievability(days: number, stability: number): number {
  if (stability <= 0) return 0;
  return Math.pow(1 + days / (9 * stability), -1);
}

/**
 * Stability update after one retrieval attempt.
 * - First ever success starts at 1 day.
 * - A success when recall was *hard* (low R) grows stability the most — the spacing effect:
 *   reviews that come later (when R has dropped) buy more durability than immediate repeats.
 * - A failure halves stability (relearning is faster than initial learning, so not to zero).
 */
export function nextStability(stability: number, r: number, correct: boolean): number {
  if (!correct) return Math.max(0.5, stability * 0.5);
  if (stability <= 0) return 1;
  const growth = 1 + 2.2 * (1 - r); // R=1 (immediate repeat) → ×1, R=0.5 → ×2.1, R→0 → ×3.2
  return Math.min(365, Math.max(stability + 0.25, stability * growth));
}

/** Current P(recall) for a concept; `lastCorrectIso` is the last successful retrieval. */
export function conceptRetention(lastCorrectIso: string | null, stability: number, nowMs: number): number {
  if (!lastCorrectIso || stability <= 0) return 0;
  return retrievability(daysBetween(parseUtc(lastCorrectIso), nowMs), stability);
}

/** Days until predicted recall falls to `target` (default 0.7 — the "will need a review
 * to stay reliable" line). Returns null when the concept was never successfully
 * retrieved (no curve to walk) and 0 when it is already at or below the target. */
export function forgetHorizonDays(lastCorrectIso: string | null, stability: number, nowMs: number, target = 0.7): number | null {
  if (!lastCorrectIso || stability <= 0) return null;
  const elapsed = daysBetween(parseUtc(lastCorrectIso), nowMs);
  const tAtTarget = 9 * stability * (1 / target - 1); // R(t) = (1 + t/9S)^-1 solved for t
  return Math.max(0, tAtTarget - elapsed);
}

export interface ConceptMemory {
  theta: number;
  attempts: number;
  importance: number;
  stability: number;
  last_correct: string | null;
}

const sigmoid = (x: number) => 1 / (1 + Math.exp(-x));
/** Accuracy-based mastery (how well it went) × retention (how much is left right now). */
export function effectiveMastery(c: ConceptMemory, nowMs: number): number {
  if (!c.attempts) return 0;
  const base = sigmoid(c.theta) * Math.min(1, c.attempts / 3);
  return base * conceptRetention(c.last_correct, c.stability, nowMs);
}

/**
 * Deck readiness: importance-weighted predicted recall now and on exam day
 * (assuming no further study — i.e. "if you stopped today").
 */
export function deckReadiness(concepts: ConceptMemory[], nowMs: number, examMs: number | null) {
  const weight = concepts.reduce((n, c) => n + c.importance, 0) || 1;
  const at = (ms: number) => concepts.reduce((n, c) => n + (c.attempts ? conceptRetention(c.last_correct, c.stability, ms) * c.importance : 0), 0) / weight;
  return {
    now: Math.round(at(nowMs) * 100) / 100,
    at_exam: examMs && examMs > nowMs ? Math.round(at(examMs) * 100) / 100 : null,
  };
}

/**
 * Days until the next relearning session after finishing `stage` sessions.
 * Returns null when there is nothing left to schedule.
 *
 * With an exam date: gap ≈ 15% of the time remaining (Cepeda et al.'s 10–20% band),
 * clamped to [1, 45] days, never overshooting the exam, and sessions continue until the
 * exam instead of stopping after three. The first gap is always 1 day — the next-day
 * session is what *verifies* that same-day mastery actually stuck.
 * Without an exam date: 1, 3, 7, 14, 30, 60 days, then done.
 */
export function relearnGapDays(examIso: string | null, stage: number, nowMs: number): number | null {
  if (stage === 0) return 1; // verification session: always next day
  if (!examIso) return stage < DEFAULT_RELEARN_GAPS.length ? DEFAULT_RELEARN_GAPS[stage] : null;
  const examMs = parseUtc(examIso.includes('T') ? examIso : `${examIso}T23:59:59`);
  const daysLeft = (examMs - nowMs) / DAY_MS;
  if (daysLeft <= 0.5) return null; // exam is here — reviewing after it has no target
  const gap = Math.min(45, Math.max(1, Math.round(0.15 * daysLeft)));
  return Math.min(gap, Math.max(1, Math.floor(daysLeft - 0.5))); // never land after the exam
}

// ---------------------------------------------------------------- metacognitive calibration
export interface CalibrationStats {
  sure: { n: number; accuracy: number | null };
  unsure: { n: number; accuracy: number | null };
  /** sure-accuracy minus unsure-accuracy; small or negative = poorly calibrated */
  gap: number | null;
  /** fraction of all misses that were made with high confidence (hypercorrection targets) */
  confidentMissRate: number | null;
  /** Brier score over the ordinal ratings mapped to probabilities (sure→0.75, unsure→0.25):
   *  the standard proper-score summary of both discrimination and calibration; lower is better. */
  brier: number | null;
  /** total answers with a confidence rating */
  n: number;
}

export function calibration(answers: { correct: boolean; confidence: 'sure' | 'unsure' }[]): CalibrationStats {
  const sure = answers.filter((a) => a.confidence === 'sure');
  const unsure = answers.filter((a) => a.confidence === 'unsure');
  const acc = (xs: typeof answers) => (xs.length ? Math.round((xs.filter((a) => a.correct).length / xs.length) * 100) / 100 : null);
  const misses = answers.filter((a) => !a.correct);
  const sureAcc = acc(sure);
  const unsureAcc = acc(unsure);
  // Midpoint mapping of the two-level rating to a probability (category midpoints of a
  // four-point scale) so every answer can be scored by the Brier rule: (p − outcome)^2.
  const prob = (c: 'sure' | 'unsure') => (c === 'sure' ? 0.75 : 0.25);
  const brier = answers.length ? Math.round((answers.reduce((n, a) => n + (prob(a.confidence) - (a.correct ? 1 : 0)) ** 2, 0) / answers.length) * 10000) / 10000 : null;
  return {
    sure: { n: sure.length, accuracy: sureAcc },
    unsure: { n: unsure.length, accuracy: unsureAcc },
    gap: sureAcc !== null && unsureAcc !== null ? Math.round((sureAcc - unsureAcc) * 100) / 100 : null,
    confidentMissRate: misses.length ? Math.round((misses.filter((m) => m.confidence === 'sure').length / misses.length) * 100) / 100 : null,
    brier,
    n: answers.length,
  };
}

// ---------------------------------------------------------------- item quality
/**
 * Flag a question whose stats say "bad item" rather than "hard material": enough attempts,
 * mostly answered wrong, *by someone who demonstrably knows the concept*. Those corrupt both
 * learning and the mastery signal, so they are pulled from rotation automatically.
 */
export function shouldRetire(timesSeen: number, timesCorrect: number, conceptMastery: number): boolean {
  return timesSeen >= 4 && timesCorrect / timesSeen <= 0.25 && conceptMastery >= 0.6;
}
