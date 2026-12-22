import { describe, expect, it } from 'vitest';
import { DEFAULT_RELEARN_GAPS, calibration, conceptRetention, deckReadiness, effectiveMastery, forgetHorizonDays, nextStability, relearnGapDays, retrievability, shouldRetire } from '../memory.ts';

const DAY = 86_400_000;

describe('retrievability (forgetting curve)', () => {
  it('is 1 at t=0 and decays monotonically', () => {
    expect(retrievability(0, 5)).toBe(1);
    let prev = 1;
    for (const t of [0.5, 1, 2, 5, 10, 30]) {
      const r = retrievability(t, 5);
      expect(r).toBeLessThan(prev);
      prev = r;
    }
  });

  it('equals 90% when elapsed time equals stability (FSRS definition)', () => {
    for (const s of [1, 7, 42]) expect(retrievability(s, s)).toBeCloseTo(0.9, 10);
  });

  it('is 0 with no stability', () => {
    expect(retrievability(3, 0)).toBe(0);
  });
});

describe('nextStability', () => {
  it('first success establishes a day of stability', () => {
    expect(nextStability(0, 0, true)).toBe(1);
  });

  it('success grows stability more after more forgetting (spacing effect)', () => {
    const afterEasy = nextStability(10, 0.95, true); // reviewed almost immediately
    const afterSpaced = nextStability(10, 0.5, true); // reviewed after real forgetting
    expect(afterSpaced).toBeGreaterThan(afterEasy);
    expect(afterEasy).toBeGreaterThan(10); // but never shrinks on success
  });

  it('failure halves stability with a floor', () => {
    expect(nextStability(10, 0.3, false)).toBe(5);
    expect(nextStability(0.2, 0.3, false)).toBe(0.5);
  });

  it('is capped at a year', () => {
    expect(nextStability(364, 0, true)).toBe(365);
  });
});

describe('conceptRetention / effectiveMastery', () => {
  it('returns 0 before any successful retrieval', () => {
    expect(conceptRetention(null, 5, Date.now())).toBe(0);
  });

  it('decays with time since the last correct answer', () => {
    const now = Date.now();
    const iso = (msAgo: number) => new Date(now - msAgo).toISOString();
    const fresh = conceptRetention(iso(0), 3, now);
    const stale = conceptRetention(iso(10 * DAY), 3, now);
    expect(fresh).toBeGreaterThan(0.99);
    expect(stale).toBeLessThan(0.75);
    expect(stale).toBeLessThan(fresh);
  });

  it('effectiveMastery discounts accuracy by retention', () => {
    const now = Date.now();
    const base = { theta: 2, attempts: 5, importance: 3, stability: 2 };
    const fresh = effectiveMastery({ ...base, last_correct: new Date(now).toISOString() }, now);
    const stale = effectiveMastery({ ...base, last_correct: new Date(now - 14 * DAY).toISOString() }, now);
    expect(fresh).toBeGreaterThan(stale);
    expect(effectiveMastery({ ...base, attempts: 0, last_correct: null }, now)).toBe(0);
  });
});

describe('deckReadiness', () => {
  it('predicts lower recall on exam day than now', () => {
    const now = Date.now();
    const concepts = [
      { theta: 1, attempts: 4, importance: 3, stability: 5, last_correct: new Date(now - DAY).toISOString() },
      { theta: 0.5, attempts: 2, importance: 1, stability: 2, last_correct: new Date(now).toISOString() },
    ];
    const r = deckReadiness(concepts, now, now + 14 * DAY);
    expect(r.now).toBeGreaterThan(0);
    expect(r.at_exam).not.toBeNull();
    expect(r.at_exam!).toBeLessThan(r.now);
  });

  it('has no exam-day estimate without a future exam', () => {
    const r = deckReadiness([], Date.now(), null);
    expect(r.at_exam).toBeNull();
  });
});

describe('relearnGapDays', () => {
  const now = Date.now();
  const examIn = (days: number) => new Date(now + days * DAY).toISOString().slice(0, 10);

  it('first gap is always one day (next-day verification)', () => {
    expect(relearnGapDays(null, 0, now)).toBe(1);
    expect(relearnGapDays(examIn(60), 0, now)).toBe(1);
  });

  it('without an exam: expanding ladder, then done', () => {
    DEFAULT_RELEARN_GAPS.forEach((gap, i) => expect(relearnGapDays(null, i === 0 ? 0 : i, now)).toBe(i === 0 ? 1 : gap));
    expect(relearnGapDays(null, DEFAULT_RELEARN_GAPS.length, now)).toBeNull();
  });

  it('with an exam: ≈15% of remaining time, clamped, never past the exam', () => {
    expect(relearnGapDays(examIn(100), 2, now)).toBe(15);
    expect(relearnGapDays(examIn(3), 2, now)).toBeLessThanOrEqual(3);
    expect(relearnGapDays(examIn(400), 2, now)).toBe(45); // cap
    expect(relearnGapDays(examIn(2), 5, now)).toBeGreaterThanOrEqual(1); // keeps going near the exam
  });

  it('stops once the exam has passed', () => {
    expect(relearnGapDays(examIn(-1), 2, now)).toBeNull();
  });
});

describe('forgetHorizonDays', () => {
  const NOW = Date.parse('2026-06-15T12:00:00Z');
  it('is null without a successful retrieval (no curve to walk)', () => {
    expect(forgetHorizonDays(null, 5, NOW)).toBeNull();
    expect(forgetHorizonDays('2026-06-10T12:00:00Z', 0, NOW)).toBeNull();
  });

  it('is 0 once recall has already fallen to the target', () => {
    // stability 1d: the target (R=0.7) is reached at 9·1·(1/0.7−1) ≈ 3.86 days —
    // seven days since the last correct answer is well past it.
    expect(forgetHorizonDays('2026-06-08T12:00:00Z', 1, NOW)).toBe(0);
  });

  it('counts down from the stability-solved horizon', () => {
    // stability 10d: horizon = 9·10·(1/0.7−1) ≈ 38.57 days from the last correct answer.
    const h = forgetHorizonDays('2026-06-15T12:00:00Z', 10, NOW)!;
    expect(h).toBeCloseTo(38.57, 1);
    // one day later the horizon shrinks by exactly one day
    const h2 = forgetHorizonDays('2026-06-15T12:00:00Z', 10, NOW + 86400000)!;
    expect(h2).toBeCloseTo(h - 1, 5);
  });

  it('grows with stability (stronger memories fade later)', () => {
    const weak = forgetHorizonDays('2026-06-15T12:00:00Z', 2, NOW)!;
    const strong = forgetHorizonDays('2026-06-15T12:00:00Z', 20, NOW)!;
    expect(strong).toBeGreaterThan(weak);
  });
});

describe('calibration', () => {
  it('splits accuracy by confidence and reports the gap', () => {
    const answers = [
      ...Array.from({ length: 8 }, () => ({ correct: true, confidence: 'sure' as const })),
      ...Array.from({ length: 2 }, () => ({ correct: false, confidence: 'sure' as const })),
      ...Array.from({ length: 3 }, () => ({ correct: true, confidence: 'unsure' as const })),
      ...Array.from({ length: 3 }, () => ({ correct: false, confidence: 'unsure' as const })),
    ];
    const c = calibration(answers);
    expect(c.n).toBe(16);
    expect(c.sure).toEqual({ n: 10, accuracy: 0.8 });
    expect(c.unsure).toEqual({ n: 6, accuracy: 0.5 });
    expect(c.gap).toBeCloseTo(0.3);
    expect(c.confidentMissRate).toBeCloseTo(0.4);
    // Brier under the midpoint mapping (sure→0.75, unsure→0.25):
    // 8 sure-right (0.0625) + 2 sure-wrong (0.5625) + 3 unsure-right (0.5625) + 3 unsure-wrong (0.0625)
    expect(c.brier).toBeCloseTo((8 * 0.0625 + 2 * 0.5625 + 3 * 0.5625 + 3 * 0.0625) / 16, 4);
  });

  it('handles empty input', () => {
    const c = calibration([]);
    expect(c.gap).toBeNull();
    expect(c.sure.accuracy).toBeNull();
    expect(c.confidentMissRate).toBeNull();
    expect(c.brier).toBeNull();
  });
});

describe('shouldRetire (item quality)', () => {
  it('retires an item the knowledgeable student keeps failing', () => {
    expect(shouldRetire(4, 1, 0.8)).toBe(true);
  });

  it('keeps items that are merely hard, unseen, or failed by a weak student', () => {
    expect(shouldRetire(3, 0, 0.9)).toBe(false); // not enough attempts
    expect(shouldRetire(6, 3, 0.9)).toBe(false); // passes half the time
    expect(shouldRetire(6, 1, 0.3)).toBe(false); // student doesn't know the concept yet
  });
});
