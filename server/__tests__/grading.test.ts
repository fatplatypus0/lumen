import { describe, expect, it } from 'vitest';
import { gradeLocal, gradeRecall, levenshtein, masteryLabel, masteryOf, normalize, scoreCandidate, shortMatches, sigmoid, type Candidate } from '../grading.ts';

describe('mastery math', () => {
  it('is 0 before any attempt, regardless of theta', () => {
    expect(masteryOf(0, 0)).toBe(0);
    expect(masteryOf(5, 0)).toBe(0);
  });
  it('ramps up over the first 3 attempts', () => {
    const theta = 1.5;
    expect(masteryOf(theta, 1)).toBeCloseTo(sigmoid(theta) / 3);
    expect(masteryOf(theta, 2)).toBeCloseTo((sigmoid(theta) * 2) / 3);
    expect(masteryOf(theta, 3)).toBeCloseTo(sigmoid(theta));
    expect(masteryOf(theta, 30)).toBeCloseTo(sigmoid(theta)); // capped
  });
  it('stays in [0, 1)', () => {
    for (const theta of [-10, -1, 0, 1, 10]) {
      for (const attempts of [0, 1, 5, 100]) {
        const m = masteryOf(theta, attempts);
        expect(m).toBeGreaterThanOrEqual(0);
        expect(m).toBeLessThan(1);
      }
    }
  });
  it('labels every band', () => {
    expect(masteryLabel(0, 0)).toBe('New');
    expect(masteryLabel(0.1, 2)).toBe('Learning');
    expect(masteryLabel(0.5, 5)).toBe('Reviewing');
    expect(masteryLabel(0.75, 5)).toBe('Known');
    expect(masteryLabel(0.9, 9)).toBe('Mastered');
  });
});

describe('short-answer matching', () => {
  it('normalises case, punctuation and articles', () => {
    expect(normalize('The Mitochondrion!')).toBe('mitochondrion');
    expect(shortMatches('the mitochondrion', ['Mitochondrion'])).toBe(true);
  });
  it('accepts small typos (edit distance ≤ 18%)', () => {
    expect(shortMatches('mitochondrian', ['mitochondrion'])).toBe(true);
    expect(shortMatches('photosinthesis', ['photosynthesis'])).toBe(true);
  });
  it('rejects a different word', () => {
    expect(shortMatches('ribosome', ['mitochondrion'])).toBe(false);
  });
  it('accepts when most keywords of a multi-word answer are present, in any order', () => {
    expect(shortMatches('selectively permeable plasma membrane', ['the plasma membrane is selectively permeable'])).toBe(true); // 4/5 keywords ≥ 80%
    expect(shortMatches('active transport', ['active transport'])).toBe(true);
    expect(shortMatches('transport that is active', ['active transport'])).toBe(true); // 2/2 keywords, within +3 words
    expect(shortMatches('membrane', ['the plasma membrane is selectively permeable'])).toBe(false); // too few keywords
  });
  it('rejects empty and whitespace answers', () => {
    expect(shortMatches('', ['anything'])).toBe(false);
    expect(shortMatches('   ', ['anything'])).toBe(false);
  });
  it('checks the accepted alternatives too', () => {
    const r = gradeLocal('short', { stem: 's', answer: 'adenosine triphosphate', accept: ['ATP'], explanation: '' }, { answer: 'atp' });
    expect(r).toEqual({ correct: true, score: 1 });
  });
  it('returns null (needs AI) when nothing matches locally', () => {
    expect(gradeLocal('short', { stem: 's', answer: 'osmosis', explanation: '' }, { answer: 'the cell drinks water' })).toBeNull();
  });
});

describe('free recall grading', () => {
  const ref = 'Photosynthesis converts light energy into chemical energy that the plant stores as glucose.';

  it('credits an answer that conveys most of the reference in different words', () => {
    const r = gradeRecall('Photosynthesis converts light into chemical energy, which the plant stores as glucose', ref);
    expect(r.correct).toBe(true);
    expect(r.score).toBeGreaterThanOrEqual(0.6);
    expect(r.score).toBeLessThanOrEqual(1);
  });

  it('fails an answer that misses most of the reference content', () => {
    const r = gradeRecall('Photosynthesis makes food from light', ref);
    expect(r.correct).toBe(false);
    expect(r.score).toBeLessThan(0.6);
  });

  it('fails an empty response with zero score', () => {
    expect(gradeRecall('   ', ref)).toEqual({ correct: false, score: 0 });
  });

  it('falls back to exact matching when the reference has almost no content', () => {
    expect(gradeRecall('ok', 'ok')).toEqual({ correct: true, score: 1 });
    expect(gradeRecall('nope', 'ok')).toEqual({ correct: false, score: 0 });
  });

  it('ignores stopwords so function-word padding cannot inflate coverage', () => {
    const padded = 'the the the of and to is it that this in on for with a an as at by from';
    expect(gradeRecall(padded, ref).score).toBe(0);
  });
});

describe('levenshtein', () => {
  it('computes classic distances', () => {
    expect(levenshtein('kitten', 'sitting')).toBe(3);
    expect(levenshtein('', 'abc')).toBe(3);
    expect(levenshtein('same', 'same')).toBe(0);
  });
});

describe('objective grading', () => {
  it('grades multiple choice by index', () => {
    const p = { stem: 's', options: ['a', 'b'], answer: 1, explanation: '' };
    expect(gradeLocal('mc', p, { choice: 1 })).toEqual({ correct: true, score: 1 });
    expect(gradeLocal('mc', p, { choice: 0 })).toEqual({ correct: false, score: 0 });
    expect(gradeLocal('mc', p, {})).toEqual({ correct: false, score: 0 });
  });
  it('grades true/false strictly by boolean', () => {
    const p = { stem: 's', answer: true, explanation: '' };
    expect(gradeLocal('tf', p, { answer: true })).toEqual({ correct: true, score: 1 });
    expect(gradeLocal('tf', p, { answer: false })).toEqual({ correct: false, score: 0 });
    expect(gradeLocal('tf', p, { answer: 'true' })).toEqual({ correct: false, score: 0 }); // no string coercion
  });
  it('gives partial credit on multi-select and punishes wrong picks', () => {
    const p = { stem: 's', options: ['a', 'b', 'c', 'd'], answers: [0, 1], explanation: '' };
    expect(gradeLocal('multi', p, { choices: [0, 1] })).toEqual({ correct: true, score: 1 });
    expect(gradeLocal('multi', p, { choices: [0] })).toEqual({ correct: false, score: 0.5 });
    expect(gradeLocal('multi', p, { choices: [0, 2] })).toEqual({ correct: false, score: 0 }); // 1 hit - 1 wrong
    expect(gradeLocal('multi', p, { choices: [] })).toEqual({ correct: false, score: 0 });
    expect(gradeLocal('multi', p, { choices: [0, 1, 2] })).toEqual({ correct: false, score: 0.5 }); // all hits but an extra
  });
});

describe('adaptive scheduler score', () => {
  const base: Candidate = { id: 1, concept_id: 1, difficulty: 0, times_seen: 1, last_seen: null, last_result: 1, c_theta: 0, c_attempts: 3, c_importance: 3 };
  const rnd = () => 0; // deterministic
  const score = (q: Partial<Candidate>, mins = Infinity, lastConceptId: number | null = null) => scoreCandidate({ ...base, ...q }, mins, lastConceptId, rnd);

  it('prefers unseen questions', () => {
    expect(score({ times_seen: 0 })).toBeGreaterThan(score({ times_seen: 5 }));
  });
  it('prefers weak concepts over mastered ones', () => {
    expect(score({ c_theta: -2 })).toBeGreaterThan(score({ c_theta: 3 }));
  });
  it('retries a recent mistake only after a gap', () => {
    const soon = score({ last_result: 0 }, 2);
    const later = score({ last_result: 0 }, 10);
    expect(later).toBeGreaterThan(soon);
    expect(score({ last_result: 0 }, 10)).toBeGreaterThan(score({ last_result: 1 }, 10));
  });
  it('strongly avoids questions shown minutes ago', () => {
    expect(score({}, 2)).toBeLessThan(score({}, 90));
    expect(score({}, 90)).toBeLessThan(score({}, 2000));
  });
  it('interleaves: penalises the concept just asked', () => {
    expect(score({}, Infinity, 1)).toBeLessThan(score({}, Infinity, 2));
  });
  it('weights importance', () => {
    expect(score({ c_importance: 5, c_theta: -1 })).toBeGreaterThan(score({ c_importance: 1, c_theta: -1 }));
  });
  it('surfaces forgotten concepts (low retention) ahead of fresh ones', () => {
    const forgotten = scoreCandidate(base, Infinity, null, rnd, 0.2);
    const fresh = scoreCandidate(base, Infinity, null, rnd, 0.98);
    expect(forgotten).toBeGreaterThan(fresh);
    expect(fresh).toBeCloseTo(scoreCandidate(base, Infinity, null, rnd) + 0.9 * 0.02, 5);
  });
});
