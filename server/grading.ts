/**
 * Pure study logic: mastery math, answer grading and the question-picking score.
 * No database access and no network, so every rule here is unit-testable (see server/__tests__).
 */
import type { QuestionPayload, QType } from './types.ts';

// ---------------------------------------------------------------- mastery
export const sigmoid = (x: number) => 1 / (1 + Math.exp(-x));

/** Elo-style concept mastery in [0,1): confidence ramps up over the first 3 attempts. */
export function masteryOf(theta: number, attempts: number) {
  if (!attempts) return 0;
  return sigmoid(theta) * Math.min(1, attempts / 3);
}

export function masteryLabel(m: number, attempts: number) {
  if (!attempts) return 'New';
  if (m < 0.4) return 'Learning';
  if (m < 0.7) return 'Reviewing';
  if (m < 0.85) return 'Known';
  return 'Mastered';
}

export const minutesSince = (iso: string | null) => (iso ? (Date.now() - Date.parse(iso.endsWith('Z') || iso.includes('T') ? iso : iso + 'Z')) / 60000 : Infinity);

// ---------------------------------------------------------------- grading
export type Response = { choice?: number; answer?: boolean | string; choices?: number[] };

export const normalize = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\b(the|a|an)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

export function levenshtein(a: string, b: string) {
  const dp = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let prev = dp[0];
    dp[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const tmp = dp[j];
      dp[j] = Math.min(dp[j] + 1, dp[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = tmp;
    }
  }
  return dp[b.length];
}

/** Function words dropped before recall scoring — content words carry the meaning. */
const RECALL_STOP = new Set(
  `a about above after again against all am an and any are aren't as at be because been before being below between both but by
   can cannot could couldn't did didn't do does doesn't doing don't down during each few for from further had hadn't has hasn't
   have haven't having he her here hers herself him himself his how i if in into is isn't it its itself just me more most
   my myself no nor not of off on once only or other ought our ours ourselves out over own same she should shouldn't so some
   such than that the their theirs them themselves then there these they this those through to too under until up very was
   wasn't we were weren't what when where which while who whom why with won't would wouldn't you your yours yourself yourselves
   also may might must shall will upon per via within without`
    .split(/\s+/)
    .filter(Boolean),
);

/** Content words of a string: normalised, stopwords removed, length > 1. */
export function contentWords(s: string): string[] {
  return normalize(s)
    .split(' ')
    .filter((w) => w.length > 1 && !RECALL_STOP.has(w));
}

/**
 * Free-recall grading: what fraction of the reference's content words the response
 * conveys. A correct recall needs ≥ 60% coverage — enough to prove the idea came back,
 * loose enough for different wording. Bag-of-words by design (works offline); the AI
 * grader in study.ts can rescue a good-but-different answer when a model is configured.
 */
export function gradeRecall(response: string, reference: string): { correct: boolean; score: number } {
  const ref = contentWords(reference);
  if (ref.length < 2) {
    // Degenerate reference (too little content to score against) — fall back to the
    // forgiving exact-match path used for short answers.
    const ok = shortMatches(response, [reference]);
    return { correct: ok, score: ok ? 1 : 0 };
  }
  const resp = new Set(contentWords(response));
  if (!resp.size) return { correct: false, score: 0 };
  const covered = ref.filter((w) => resp.has(w)).length;
  const score = Math.round((covered / ref.length) * 100) / 100;
  return { correct: score >= 0.6, score };
}

/** Forgiving short-answer match: exact after normalising, small typos, or most keywords present. */
export function shortMatches(response: string, answers: string[]) {
  const r = normalize(response);
  if (!r) return false;
  for (const a of answers.map(normalize).filter(Boolean)) {
    if (r === a) return true;
    const dist = levenshtein(r, a);
    if (dist / Math.max(r.length, a.length) <= 0.18) return true;
    const rw = new Set(r.split(' '));
    const aw = a.split(' ');
    if (aw.length > 1 && aw.filter((w) => rw.has(w)).length / aw.length >= 0.8 && r.split(' ').length <= aw.length + 3) return true;
  }
  return false;
}

/**
 * Grade without AI. Returns a result for mc/tf/multi and for short answers that match locally;
 * returns null for a short answer that needs the AI grader (or a "wrong" verdict from the caller).
 */
export function gradeLocal(type: QType, p: QuestionPayload, r: Response): { correct: boolean; score: number } | null {
  switch (type) {
    case 'mc': {
      const ok = r.choice === p.answer;
      return { correct: ok, score: ok ? 1 : 0 };
    }
    case 'tf': {
      const ok = r.answer === p.answer;
      return { correct: ok, score: ok ? 1 : 0 };
    }
    case 'multi': {
      const want = new Set(p.answers ?? []);
      const got = new Set(r.choices ?? []);
      let tp = 0;
      let fp = 0;
      for (const g of got) {
        if (want.has(g)) tp++;
        else fp++;
      }
      const score = Math.max(0, (tp - fp) / Math.max(1, want.size));
      const ok = tp === want.size && fp === 0;
      return { correct: ok, score: ok ? 1 : Math.round(score * 100) / 100 };
    }
    case 'short': {
      const resp = typeof r.answer === 'string' ? r.answer : '';
      const ref = String(p.answer ?? '');
      if (shortMatches(resp, [ref, ...(p.accept ?? [])])) return { correct: true, score: 1 };
      return null;
    }
    case 'recall': {
      const resp = typeof r.answer === 'string' ? r.answer : '';
      return gradeRecall(resp, String(p.answer ?? ''));
    }
  }
}

// ---------------------------------------------------------------- scheduler score
export interface Candidate {
  id: number;
  concept_id: number | null;
  difficulty: number;
  times_seen: number;
  last_seen: string | null;
  last_result: number | null;
  c_theta: number | null;
  c_attempts: number | null;
  c_importance: number | null;
}

/**
 * Priority of one question for the adaptive drill. Higher = asked sooner.
 * Weak concepts first, cover new material, retry recent mistakes after a gap,
 * aim near 75% predicted success, avoid repeats, interleave concepts — and surface
 * concepts whose predicted retention (`retention`, 0..1 from the forgetting curve)
 * has decayed, so the drill doubles as spaced review.
 */
export function scoreCandidate(q: Candidate, minsSinceSeen: number, lastConceptId: number | null | undefined, rnd: () => number = Math.random, retention?: number) {
  const theta = q.c_theta ?? 0;
  const attempts = q.c_attempts ?? 0;
  const m = masteryOf(theta, attempts);
  const p = sigmoid(theta - q.difficulty);
  let s = 0;
  s += (1 - m) * 1.2 * ((q.c_importance ?? 3) / 3); // weak concepts first
  if (retention !== undefined) s += 0.9 * (1 - retention); // forgotten concepts resurface (spaced review)
  if (q.times_seen === 0) s += 0.8; // coverage of new material
  if (q.last_result === 0 && minsSinceSeen > 3) s += 0.9; // retry recent mistakes after a gap
  s += 0.6 * (1 - Math.min(1, Math.abs(p - 0.75) * 2.5)); // desirable difficulty (~75% success)
  if (minsSinceSeen < 5) s -= 3;
  else if (minsSinceSeen < 60) s -= 1;
  else if (minsSinceSeen < 1440) s -= 0.3;
  if (lastConceptId && q.concept_id === lastConceptId) s -= 0.4; // interleave concepts
  s += rnd() * 0.35;
  return s;
}
