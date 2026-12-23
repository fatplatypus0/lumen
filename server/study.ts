import { fsrs, Rating, State, type Card, type Grade } from 'ts-fsrs';
import { dailyGoals, db, type DailyGoals } from './db.ts';
import { aiEnabled } from './llm.ts';
import { generatePageQuestionsAI, gradeShortAI } from './ai.ts';
import { generateOffline } from './heuristic.ts';
import { topUpQuestions } from './ingest.ts';
import { critiqueMaterial, maxQuestionId } from './critique.ts';
import { figureHints } from './figures.ts';
import { findQuoteAttributionPrepared, jaccard, preparePages, repairMaterialAttribution, storeGenerated, type PageTextRow, type PreparedPages, type QuoteAttribution } from './store.ts';
import { HttpError } from './pdf.ts';
import { gradeLocal, gradeRecall, masteryLabel, masteryOf, minutesSince, scoreCandidate, sigmoid, type Response } from './grading.ts';
import { flowState, type FlowBand } from './flow.ts';
import { calibration, conceptRetention, deckReadiness, effectiveMastery, forgetHorizonDays, nextStability, parseUtc, shouldRetire } from './memory.ts';
import type { GenQuestion, QuestionPayload, QType } from './types.ts';

export { masteryLabel, masteryOf, type Response };

export interface QuestionRow {
  id: number;
  deck_id: number;
  material_id: number | null;
  concept_id: number | null;
  type: QType;
  level: number;
  payload: string;
  source_page: number | null;
  source_quote: string | null;
  attribution?: string | null;
  attribution_confidence?: number | null;
  evidence_offset?: number | null;
  difficulty: number;
  times_seen: number;
  times_correct: number;
  last_seen: string | null;
  last_result: number | null;
  status: string;
}
interface ConceptRow {
  id: number;
  name: string;
  theta: number;
  attempts: number;
  correct: number;
  importance: number;
  stability: number;
  last_correct: string | null;
}

/** `conceptName` skips the per-question lookup when the caller already knows it (pass null for "no concept"). */
export function publicQuestion(q: QuestionRow, conceptName?: string | null) {
  const p = JSON.parse(q.payload) as QuestionPayload;
  const concept =
    conceptName !== undefined ? conceptName : q.concept_id ? ((db.prepare('SELECT name FROM concepts WHERE id = ?').get(q.concept_id) as { name: string } | undefined)?.name ?? null) : null;
  return {
    id: q.id,
    type: q.type,
    level: q.level,
    stem: p.stem,
    options: p.options,
    selectCount: q.type === 'multi' ? p.answers?.length : undefined,
    concept,
    concept_id: q.concept_id,
    material_id: q.material_id,
    times_seen: q.times_seen,
    source_page: q.source_page,
    attribution: q.attribution ?? null,
    attribution_confidence: q.attribution_confidence ?? null,
    evidence_offset: q.evidence_offset ?? null,
    figure: p.figure ?? null,
  };
}

// ---------------------------------------------------------------- scheduler
export interface DrillOptions {
  materialId?: number | null;
  mode?: 'all' | 'mistakes' | 'new' | 'cram' | 'weak';
  difficulty?: 'mixed' | 'easy' | 'medium' | 'hard';
  conceptId?: number | null;
  exclude?: number[];
  lastConceptId?: number | null;
  /** Opt-in flow-state difficulty (see flow.ts): adapt the band live to the attempt stream. */
  flow?: boolean;
  flowBand?: FlowBand;
  flowSince?: number | null;
}

export function nextQuestion(deckId: number, o: DrillOptions) {
  // Flow decides the band from the attempt stream; without it, `difficulty` is untouched.
  const flow = o.flow ? flowState(deckId, o.flowBand ?? 'medium', o.flowSince ?? null) : undefined;
  const difficulty = flow ? flow.band : o.difficulty;
  const flowStats = flow ? { flow } : {};
  const where: string[] = ['q.deck_id = ?', "q.status = 'active'"];
  const args: unknown[] = [deckId];
  if (o.materialId) {
    where.push('q.material_id = ?');
    args.push(o.materialId);
  }
  if (o.conceptId) {
    where.push('q.concept_id = ?');
    args.push(o.conceptId);
  }
  if (o.mode === 'mistakes') where.push('q.last_result = 0');
  if (o.mode === 'new') where.push('q.times_seen = 0');
  if (o.mode === 'cram') {
    // Exam day: no new material, and only instantly-gradable types for rapid-fire review.
    where.push('q.times_seen > 0');
    where.push("q.type NOT IN ('short','recall')");
  }
  // Weakness-targeted practice: restrict the pool to the concepts most worth drilling.
  let targets: ReturnType<typeof weakSpots> = [];
  if (o.mode === 'weak') {
    targets = weakSpots(deckId);
    if (!targets.length) return { question: null, stats: { total: 0, unseen: 0, toppingUp: false, targets: [] as string[], ...flowStats } };
    where.push(`q.concept_id IN (${targets.map(() => '?').join(', ')})`);
    args.push(...targets.map((t) => t.id));
  }
  const all = db
    .prepare(
      `SELECT q.*, c.theta AS c_theta, c.attempts AS c_attempts, c.importance AS c_importance, c.stability AS c_stability, c.last_correct AS c_last_correct
       FROM questions q LEFT JOIN concepts c ON c.id = q.concept_id WHERE ${where.join(' AND ')}`,
    )
    .all(...args) as (QuestionRow & { c_theta: number | null; c_attempts: number | null; c_importance: number | null; c_stability: number | null; c_last_correct: string | null })[];

  const levelOk = (l: number) => (difficulty === 'easy' ? l <= 2 : difficulty === 'medium' ? l >= 2 && l <= 4 : difficulty === 'hard' ? l >= 3 : true);
  let pool = all.filter((q) => levelOk(q.level));
  if (!pool.length) pool = all;
  const exclude = new Set(o.exclude ?? []);
  const fresh = pool.filter((q) => !exclude.has(q.id));
  if (fresh.length) pool = fresh;

  const unseen = all.filter((q) => q.times_seen === 0).length;
  let toppingUp = false;
  if (o.mode !== 'mistakes' && o.mode !== 'cram' && all.length > 0 && unseen < 4) {
    // Weak mode asks the generator for more questions on exactly the weak concepts.
    const focus = o.mode === 'weak' ? targets.map((t) => t.id) : o.conceptId ? [o.conceptId] : [];
    toppingUp = topUpQuestions(deckId, o.materialId ?? null, focus);
  }

  const targetNames = o.mode === 'weak' ? targets.map((t) => t.name) : undefined;
  if (!pool.length) return { question: null, stats: { total: all.length, unseen, toppingUp, targets: targetNames, ...flowStats } };

  let best: (typeof pool)[number] | null = null;
  let bestScore = -Infinity;
  const nowMs = Date.now();
  for (const q of pool) {
    const retention = (q.c_attempts ?? 0) > 0 ? conceptRetention(q.c_last_correct, q.c_stability ?? 0, nowMs) : undefined;
    // Exam day: weakest retention first, previous misses next, light shuffle, don't repeat a concept.
    const cramScore = () => (1 - (retention ?? 0.6)) * 3 + (q.last_result === 0 ? 1 : 0) + (q.concept_id && q.concept_id === o.lastConceptId ? -0.6 : 0) + Math.random() * 0.25;
    const s = o.mode === 'cram' ? cramScore() : scoreCandidate(q, minutesSince(q.last_seen), o.lastConceptId, Math.random, retention);
    if (s > bestScore) {
      bestScore = s;
      best = q;
    }
  }
  return { question: best ? publicQuestion(best) : null, stats: { total: all.length, unseen, toppingUp, targets: targetNames, ...flowStats } };
}

// ---------------------------------------------------------------- weak spots

/** Below this effective mastery a practiced concept counts as a weak spot. */
export const WEAK_MASTERY = 0.6;

/** The concepts most worth drilling right now: practiced at least once but with
 * low effective mastery (ability × what the forgetting curve says is left),
 * ranked by how important they are and how far they've fallen. Untouched
 * concepts aren't "weak" — they're new, and adaptive mode introduces them. */
type WeakRow = {
  id: number;
  name: string;
  importance: number;
  theta: number;
  attempts: number;
  correct: number;
  stability: number;
  last_correct: string | null;
  mistakes: number;
  questions: number;
};

function rankWeak(rows: WeakRow[], limit: number, nowMs: number) {
  return rows
    .map((c) => {
      const mastery = effectiveMastery(c, nowMs);
      return {
        id: c.id,
        name: c.name,
        importance: c.importance,
        attempts: c.attempts,
        accuracy: c.correct / c.attempts,
        mastery,
        retention: conceptRetention(c.last_correct, c.stability, nowMs),
        forgetInDays: forgetHorizonDays(c.last_correct, c.stability, nowMs),
        mistakes: c.mistakes,
        questions: c.questions,
        score: c.importance * (1 - mastery),
      };
    })
    .filter((c) => c.mastery < WEAK_MASTERY && c.questions > 0)
    .sort((a, b) => b.score - a.score || a.mastery - b.mastery)
    .slice(0, limit);
}

export type WeakSpot = ReturnType<typeof rankWeak>[number];

export function weakSpots(deckId: number, limit = 5, nowMs = Date.now()) {
  const rows = db
    .prepare(
      `SELECT c.id, c.name, c.importance, c.theta, c.attempts, c.correct, c.stability, c.last_correct,
              (SELECT COUNT(*) FROM questions q WHERE q.concept_id = c.id AND q.status = 'active' AND q.last_result = 0) AS mistakes,
              (SELECT COUNT(*) FROM questions q WHERE q.concept_id = c.id AND q.status = 'active') AS questions
       FROM concepts c WHERE c.deck_id = ? AND c.attempts > 0`,
    )
    .all(deckId) as WeakRow[];
  return rankWeak(rows, limit, nowMs);
}

/** The same ranking for every deck at once — deckTodayBatch walks the whole library. */
export function weakSpotsByDeck(deckIds: number[], limit = 5, nowMs = Date.now()): Map<number, WeakSpot[]> {
  const out = new Map<number, WeakSpot[]>();
  if (deckIds.length === 0) return out;
  const ph = deckIds.map(() => '?').join(',');
  const rows = db
    .prepare(
      `SELECT c.deck_id, c.id, c.name, c.importance, c.theta, c.attempts, c.correct, c.stability, c.last_correct,
              (SELECT COUNT(*) FROM questions q WHERE q.concept_id = c.id AND q.status = 'active' AND q.last_result = 0) AS mistakes,
              (SELECT COUNT(*) FROM questions q WHERE q.concept_id = c.id AND q.status = 'active') AS questions
       FROM concepts c WHERE c.deck_id IN (${ph}) AND c.attempts > 0`,
    )
    .all(...deckIds) as (WeakRow & { deck_id: number })[];
  const by = new Map<number, WeakRow[]>();
  for (const r of rows) {
    const list = by.get(r.deck_id) ?? [];
    list.push(r);
    by.set(r.deck_id, list);
  }
  for (const id of deckIds) out.set(id, rankWeak(by.get(id) ?? [], limit, nowMs));
  return out;
}

// ---------------------------------------------------------------- grading
export async function grade(type: QType, p: QuestionPayload, r: Response): Promise<{ correct: boolean; score: number; feedback?: string }> {
  // Free recall grades locally against the reference paragraph; a model, when configured,
  // gets one chance to rescue an answer that conveys the idea in different words.
  if (type === 'recall') {
    const resp = typeof r.answer === 'string' ? r.answer : '';
    const ref = String(p.answer ?? '');
    const local = gradeRecall(resp, ref);
    if (local.correct || !aiEnabled() || resp.trim().length < 2) return local;
    try {
      const g = await gradeShortAI(p.stem, ref, [], resp);
      if (g.correct) return { correct: true, score: Math.max(local.score, 0.6), feedback: g.feedback };
      return { ...local, feedback: g.feedback };
    } catch (e) {
      console.warn('[grade] AI recall grading failed', e instanceof Error ? e.message : e);
      return local;
    }
  }
  const local = gradeLocal(type, p, r);
  if (local) return local;
  // A short answer that didn't match locally: let the AI judge it when possible.
  const resp = typeof r.answer === 'string' ? r.answer : '';
  if (resp.trim().length >= 2 && aiEnabled()) {
    try {
      const g = await gradeShortAI(p.stem, String(p.answer ?? ''), p.accept ?? [], resp);
      return { correct: g.correct, score: g.correct ? 1 : 0, feedback: g.feedback };
    } catch (e) {
      console.warn('[grade] AI grading failed', e instanceof Error ? e.message : e);
    }
  }
  return { correct: false, score: 0 };
}

// ---------------------------------------------------------------- submit
export async function submitAnswer(questionId: number, body: { action: 'answer' | 'skip' | 'giveup'; response?: Response; timeMs?: number; context?: string }) {
  const q = db.prepare('SELECT * FROM questions WHERE id = ?').get(questionId) as QuestionRow | undefined;
  if (!q) throw new HttpError(404, 'Question not found');
  const p = JSON.parse(q.payload) as QuestionPayload;
  const now = new Date().toISOString();
  const context = body.context ?? 'drill';

  if (body.action === 'skip') {
    db.prepare('UPDATE questions SET last_seen = ? WHERE id = ?').run(now, q.id);
    db.prepare('INSERT INTO attempts(question_id, deck_id, context, action, time_ms) VALUES (?,?,?,?,?)').run(q.id, q.deck_id, context, 'skip', body.timeMs ?? null);
    return { skipped: true };
  }

  const g = body.action === 'giveup' ? { correct: false, score: 0 } : await grade(q.type, p, body.response ?? {});
  const concept = q.concept_id ? (db.prepare('SELECT * FROM concepts WHERE id = ?').get(q.concept_id) as ConceptRow | undefined) : undefined;
  const theta = concept?.theta ?? 0;
  const prob = sigmoid(theta - q.difficulty);
  const outcome = g.score;
  const kUser = (concept && concept.attempts < 5 ? 0.6 : 0.4) * (body.action === 'giveup' ? 1.2 : 1);
  const delta = kUser * (outcome - prob);
  // Memory model: how retrievable was this concept just now, and how stable is it after this attempt?
  const retentionNow = concept ? conceptRetention(concept.last_correct, concept.stability, Date.now()) : 0;
  const newStability = concept ? nextStability(concept.stability, retentionNow, g.correct) : 0;

  const attemptId = db.transaction(() => {
    db.prepare('UPDATE questions SET times_seen = times_seen + 1, times_correct = times_correct + ?, last_seen = ?, last_result = ?, difficulty = difficulty - ? WHERE id = ?').run(
      g.correct ? 1 : 0,
      now,
      g.correct ? 1 : 0,
      0.15 * (outcome - prob),
      q.id,
    );
    if (concept)
      db.prepare('UPDATE concepts SET theta = theta + ?, attempts = attempts + 1, correct = correct + ?, last_seen = ?, stability = ?, last_correct = COALESCE(?, last_correct) WHERE id = ?').run(
        delta,
        g.correct ? 1 : 0,
        now,
        newStability,
        g.correct ? now : null,
        concept.id,
      );
    // Item quality: a question that keeps failing for someone who knows the concept is a bad
    // item, not hard material — pull it from rotation so it stops corrupting learning and stats.
    if (q.status === 'active' && concept && !g.correct && shouldRetire(q.times_seen + 1, q.times_correct, masteryOf(concept.theta, concept.attempts + 1))) {
      db.prepare("UPDATE questions SET status = 'retired' WHERE id = ?").run(q.id);
    }
    return Number(
      db
        .prepare('INSERT INTO attempts(question_id, deck_id, context, action, correct, score, response, time_ms, delta) VALUES (?,?,?,?,?,?,?,?,?)')
        .run(q.id, q.deck_id, context, body.action, g.correct ? 1 : 0, g.score, JSON.stringify(body.response ?? null), body.timeMs ?? null, delta).lastInsertRowid,
    );
  })();

  return { attemptId, correct: g.correct, score: g.score, feedback: g.feedback, ...reveal(q, p) };
}

export function reveal(q: QuestionRow, p: QuestionPayload) {
  const mat = q.material_id
    ? (db.prepare('SELECT id, name, page_from, kind FROM materials WHERE id = ?').get(q.material_id) as { id: number; name: string; page_from: number | null; kind: string } | undefined)
    : undefined;
  const c = q.concept_id ? (db.prepare('SELECT name, theta, attempts FROM concepts WHERE id = ?').get(q.concept_id) as { name: string; theta: number; attempts: number } | undefined) : undefined;
  const m = c ? masteryOf(c.theta, c.attempts) : 0;
  return {
    answer: q.type === 'multi' ? p.answers : p.answer,
    accept: p.accept,
    explanation: p.explanation,
    option_explanations: p.option_explanations,
    source: {
      page: q.source_page,
      originalPage: q.source_page && mat?.page_from ? mat.page_from + q.source_page - 1 : null,
      quote: q.source_quote,
      material: mat ? { id: mat.id, name: mat.name, kind: mat.kind } : null,
    },
    concept: c ? { name: c.name, mastery: m, label: masteryLabel(m, c.attempts) } : null,
  };
}

/** "I was right" — the student overrides an auto-graded answer. */
export function overrideAttempt(attemptId: number) {
  const a = db.prepare('SELECT * FROM attempts WHERE id = ?').get(attemptId) as { id: number; question_id: number; correct: number; delta: number | null } | undefined;
  if (!a) throw new HttpError(404, 'Attempt not found');
  if (a.correct) return { ok: true };
  const q = db.prepare('SELECT concept_id FROM questions WHERE id = ?').get(a.question_id) as { concept_id: number | null };
  db.transaction(() => {
    db.prepare('UPDATE attempts SET correct = 1, score = 1 WHERE id = ?').run(a.id);
    db.prepare('UPDATE questions SET times_correct = times_correct + 1, last_result = 1 WHERE id = ?').run(a.question_id);
    if (q.concept_id) db.prepare('UPDATE concepts SET theta = theta - ? + 0.3, correct = correct + 1 WHERE id = ?').run(a.delta ?? 0, q.concept_id);
  })();
  return { ok: true };
}

// ---------------------------------------------------------------- flashcards (FSRS)
const scheduler = fsrs({ enable_fuzz: true, request_retention: 0.9 });

interface CardRow {
  id: number;
  deck_id: number;
  material_id: number | null;
  concept_id: number | null;
  front: string;
  back: string;
  source_page: number | null;
  fsrs: string;
  due: string;
  state: number;
  stability: number;
  reps: number;
  enabled: number;
  undo: string | null;
  figure_id?: number | null;
  /** Present when the caller LEFT JOINed figures (due/browse lists). */
  figure_caption?: string | null;
}

function parseCard(json: string): Card {
  const c = JSON.parse(json);
  return { ...c, due: new Date(c.due), last_review: c.last_review ? new Date(c.last_review) : undefined };
}

export function cardStage(state: number, stability: number) {
  if (state === State.New) return 'New';
  if (state === State.Learning || state === State.Relearning) return 'Learning';
  if (stability < 7) return 'Reviewing';
  if (stability < 21) return 'Known';
  return 'Mastered';
}

function fmtInterval(from: Date, to: Date) {
  const mins = Math.max(1, Math.round((to.getTime() - from.getTime()) / 60000));
  if (mins < 60) return `${mins}m`;
  const hrs = mins / 60;
  if (hrs < 24) return `${Math.round(hrs)}h`;
  const days = hrs / 24;
  if (days < 30) return `${Math.round(days)}d`;
  if (days < 365) return `${Math.round(days / 30)}mo`;
  return `${(days / 365).toFixed(1)}y`;
}

/** A card failed this many times in Review is a "leech": suspend it instead of letting it eat time forever. */
export const LEECH_LAPSES = 8;

export function publicCard(c: CardRow) {
  const now = new Date();
  const card = parseCard(c.fsrs);
  const preview = scheduler.repeat(card, now);
  return {
    id: c.id,
    front: c.front,
    back: c.back,
    material_id: c.material_id,
    source_page: c.source_page,
    figure: c.figure_id ? { id: c.figure_id, caption: c.figure_caption ?? null } : null,
    enabled: !!c.enabled,
    due: c.due,
    lapses: card.lapses ?? 0,
    leech: (card.lapses ?? 0) >= LEECH_LAPSES,
    stage: cardStage(c.state, c.stability),
    intervals: {
      again: fmtInterval(now, preview[Rating.Again].card.due),
      hard: fmtInterval(now, preview[Rating.Hard].card.due),
      good: fmtInterval(now, preview[Rating.Good].card.due),
      easy: fmtInterval(now, preview[Rating.Easy].card.due),
    },
  };
}

export function dueCards(deckId: number, materialId?: number | null, limit = 50, newLimit?: number) {
  const now = new Date().toISOString();
  const scope = materialId ? 'AND c.material_id = ?' : '';
  const args = materialId ? [deckId, materialId] : [deckId];
  const due = db
    .prepare(
      `SELECT c.*, f.caption AS figure_caption FROM cards c LEFT JOIN figures f ON f.id = c.figure_id
       WHERE c.deck_id = ? ${scope} AND c.enabled = 1 AND c.state != 0 AND c.due <= ? ORDER BY c.due LIMIT ?`,
    )
    .all(...args, now, limit) as CardRow[];
  // The day planner's pacing quota arrives as newLimit; without one, cap new cards at 20 per
  // session. An explicit goal (Settings → Daily goals) is the user's own number, so it's
  // respected up to the session's card limit instead of being re-capped at 20.
  const freshCap = Math.max(0, Math.min(newLimit ?? 20, limit - due.length));
  const fresh = db
    .prepare(
      `SELECT c.*, f.caption AS figure_caption FROM cards c LEFT JOIN figures f ON f.id = c.figure_id
       WHERE c.deck_id = ? ${scope} AND c.enabled = 1 AND c.state = 0 ORDER BY c.id LIMIT ?`,
    )
    .all(...args, freshCap) as CardRow[];
  return [...due, ...fresh].map(publicCard);
}

export function allCards(deckId: number, materialId?: number | null) {
  const rows = (
    materialId
      ? db.prepare('SELECT c.*, f.caption AS figure_caption FROM cards c LEFT JOIN figures f ON f.id = c.figure_id WHERE c.deck_id = ? AND c.material_id = ? ORDER BY c.id').all(deckId, materialId)
      : db.prepare('SELECT c.*, f.caption AS figure_caption FROM cards c LEFT JOIN figures f ON f.id = c.figure_id WHERE c.deck_id = ? ORDER BY c.id').all(deckId)
  ) as CardRow[];
  return rows.map(publicCard);
}

/**
 * How far back an offline review may be dated. Ratings queued on a phone in airplane mode
 * replay with their real timestamps so FSRS scheduling and streaks stay honest; anything
 * older than this (or in the future) is treated as happening now.
 */
const MAX_BACKDATE_MS = 14 * 86400000;

export function reviewCard(cardId: number, rating: number, reviewedAt?: string) {
  const c = db.prepare('SELECT * FROM cards WHERE id = ?').get(cardId) as CardRow | undefined;
  if (!c) throw new HttpError(404, 'Card not found');
  if (![1, 2, 3, 4].includes(rating)) throw new HttpError(400, 'Rating must be between 1 and 4.');
  let when = new Date();
  if (reviewedAt) {
    const t = new Date(reviewedAt);
    if (!Number.isNaN(t.getTime()) && t.getTime() <= Date.now() && Date.now() - t.getTime() <= MAX_BACKDATE_MS) when = t;
  }
  const res = scheduler.next(parseCard(c.fsrs), when, rating as Grade);
  const card = res.card;
  // Leech detection (classic SRS hygiene): a card you keep forgetting after real reviews is a
  // badly-formed card or a misunderstood concept — more repetitions won't fix it. Suspend it and
  // tell the student, instead of letting it silently eat minutes every day.
  const leech = rating === Rating.Again && (card.lapses ?? 0) >= LEECH_LAPSES && c.enabled === 1;
  // Snapshot the pre-review scheduling state so a mis-tapped rating can be undone (one level).
  const undo = JSON.stringify({ fsrs: c.fsrs, due: c.due, state: c.state, stability: c.stability, reps: c.reps, enabled: c.enabled });
  db.prepare('UPDATE cards SET fsrs = ?, due = ?, state = ?, stability = ?, reps = ?, enabled = ?, undo = ? WHERE id = ?').run(
    JSON.stringify(card),
    card.due.toISOString(),
    card.state,
    card.stability,
    card.reps,
    leech ? 0 : c.enabled,
    undo,
    c.id,
  );
  db.prepare('INSERT INTO card_reviews(card_id, deck_id, rating, created_at) VALUES (?,?,?,datetime(?))').run(c.id, c.deck_id, rating, when.toISOString());
  return { ...publicCard(db.prepare('SELECT * FROM cards WHERE id = ?').get(c.id) as CardRow), suspendedAsLeech: leech };
}

/** Undo the most recent review of a card: restore its scheduling state and drop the review-log row. */
export function undoReview(cardId: number) {
  const c = db.prepare('SELECT * FROM cards WHERE id = ?').get(cardId) as CardRow | undefined;
  if (!c) throw new HttpError(404, 'Card not found');
  if (!c.undo) throw new HttpError(400, 'Nothing to undo for this card.');
  const prev = JSON.parse(c.undo) as { fsrs: string; due: string; state: number; stability: number; reps: number; enabled: number };
  db.prepare('UPDATE cards SET fsrs = ?, due = ?, state = ?, stability = ?, reps = ?, enabled = ?, undo = NULL WHERE id = ?').run(
    prev.fsrs,
    prev.due,
    prev.state,
    prev.stability,
    prev.reps,
    prev.enabled,
    c.id,
  );
  db.prepare('DELETE FROM card_reviews WHERE id = (SELECT id FROM card_reviews WHERE card_id = ? ORDER BY id DESC LIMIT 1)').run(c.id);
  return publicCard(db.prepare('SELECT * FROM cards WHERE id = ?').get(c.id) as CardRow);
}

// ---------------------------------------------------------------- practice tests
export function createTest(deckId: number, cfg: { count: number; types: QType[]; timeLimitMin: number | null; materialId?: number | null; difficulty?: string }) {
  const count = Math.min(100, Math.max(1, Math.round(cfg.count || 10)));
  const types = cfg.types?.length ? cfg.types : (['mc', 'tf', 'multi', 'short', 'recall'] as QType[]);
  const args: unknown[] = [deckId, ...types];
  let sql = `SELECT id, concept_id, times_seen, level FROM questions WHERE deck_id = ? AND status = 'active' AND type IN (${types.map(() => '?').join(',')})`;
  if (cfg.materialId) {
    sql += ' AND material_id = ?';
    args.push(cfg.materialId);
  }
  let rows = db.prepare(sql).all(...args) as { id: number; concept_id: number | null; times_seen: number; level: number }[];
  if (cfg.difficulty === 'easy') rows = rows.filter((r) => r.level <= 2).length >= count ? rows.filter((r) => r.level <= 2) : rows;
  if (cfg.difficulty === 'hard') rows = rows.filter((r) => r.level >= 3).length >= count ? rows.filter((r) => r.level >= 3) : rows;
  if (!rows.length) throw new HttpError(400, 'No questions available for these settings yet.');
  // round-robin across concepts, preferring less-seen questions
  const groups = new Map<number, typeof rows>();
  for (const r of rows.sort((a, b) => a.times_seen - b.times_seen || Math.random() - 0.5)) {
    const k = r.concept_id ?? -1;
    groups.set(k, [...(groups.get(k) ?? []), r]);
  }
  const lists = [...groups.values()].sort(() => Math.random() - 0.5);
  const picked: number[] = [];
  while (picked.length < count && lists.some((l) => l.length)) for (const l of lists) if (l.length && picked.length < count) picked.push(l.shift()!.id);
  const shuffled = picked.sort(() => Math.random() - 0.5);
  const id = Number(
    db
      .prepare('INSERT INTO tests(deck_id, config, question_ids, time_limit_sec) VALUES (?,?,?,?)')
      .run(deckId, JSON.stringify({ ...cfg, count: shuffled.length, types }), JSON.stringify(shuffled), cfg.timeLimitMin ? cfg.timeLimitMin * 60 : null).lastInsertRowid,
  );
  return getTest(id);
}

interface TestRow {
  id: number;
  deck_id: number;
  config: string;
  question_ids: string;
  results: string | null;
  score: number | null;
  time_limit_sec: number | null;
  started_at: string;
  submitted_at: string | null;
}

export function getTest(id: number) {
  const t = db.prepare('SELECT * FROM tests WHERE id = ?').get(id) as TestRow | undefined;
  if (!t) throw new HttpError(404, 'Test not found');
  const ids = JSON.parse(t.question_ids) as number[];
  // one query for all questions and one for all concept names (instead of 2 per question — that
  // matters when every statement is a network round-trip to a cloud database)
  const rows = ids.length ? (db.prepare(`SELECT * FROM questions WHERE id IN (${ids.map(() => '?').join(',')})`).all(...ids) as QuestionRow[]) : [];
  const byId = new Map(rows.map((r) => [r.id, r]));
  const qs = ids.map((qid) => byId.get(qid)).filter(Boolean) as QuestionRow[];
  const cids = [...new Set(qs.map((q) => q.concept_id).filter((x): x is number => x != null))];
  const names = new Map(
    cids.length ? (db.prepare(`SELECT id, name FROM concepts WHERE id IN (${cids.map(() => '?').join(',')})`).all(...cids) as { id: number; name: string }[]).map((c) => [c.id, c.name]) : [],
  );
  return {
    id: t.id,
    deck_id: t.deck_id,
    config: JSON.parse(t.config),
    time_limit_sec: t.time_limit_sec,
    started_at: t.started_at.includes('T') ? t.started_at : t.started_at.replace(' ', 'T') + 'Z',
    submitted_at: t.submitted_at,
    score: t.score,
    questions: qs.map((q) => publicQuestion(q, q.concept_id != null ? (names.get(q.concept_id) ?? null) : null)),
    results: t.results ? JSON.parse(t.results) : null,
  };
}

export async function submitTest(id: number, responses: Record<string, Response | null>) {
  const t = db.prepare('SELECT * FROM tests WHERE id = ?').get(id) as TestRow | undefined;
  if (!t) throw new HttpError(404, 'Test not found');
  if (t.submitted_at) return getTest(id);
  const ids = JSON.parse(t.question_ids) as number[];
  const results: Record<string, unknown>[] = [];
  let total = 0;
  for (const qid of ids) {
    const r = responses[String(qid)];
    const out = r ? await submitAnswer(qid, { action: 'answer', response: r, context: 'test' }) : await submitAnswer(qid, { action: 'giveup', context: 'test' });
    const o = out as { score?: number };
    total += o.score ?? 0;
    results.push({ questionId: qid, response: r ?? null, unanswered: !r, ...out });
  }
  const score = ids.length ? Math.round((total / ids.length) * 1000) / 10 : 0;
  db.prepare("UPDATE tests SET results = ?, score = ?, submitted_at = datetime('now') WHERE id = ?").run(JSON.stringify(results), score, id);
  return getTest(id);
}

export function listTests(deckId: number) {
  return (db.prepare('SELECT id, config, score, started_at, submitted_at, time_limit_sec FROM tests WHERE deck_id = ? ORDER BY id DESC LIMIT 50').all(deckId) as TestRow[]).map((t) => ({
    ...t,
    config: JSON.parse(t.config),
  }));
}

// ---------------------------------------------------------------- the day's plan

/** One deck's slice of the daily plan (GET /api/today): what's due, how many new
 * cards today's pacing allows, how much practice keeps mastery honest, and how
 * much of all that is already done. New-card pacing works backwards from the
 * exam date — spread what's left over the remaining days, reserving the final
 * day for review — and falls back to a steady 10 a day when there is no exam. */
export interface DeckToday {
  weak_spots: number;
  weakest: string | null;
  id: number;
  title: string;
  emoji: string;
  exam_date: string | null;
  days_left: number | null;
  exam_past: boolean;
  cards_total: number;
  reviews_due: number;
  new_remaining: number;
  new_quota: number;
  questions: number;
  mistakes: number;
  practice_goal: number;
  done_reviews: number;
  done_practice: number;
  processing: boolean;
}

type PlanDeck = { id: number; title: string; emoji: string; exam_date: string | null };

interface TodayCounts {
  total: number;
  due_now: number | null;
  fresh: number | null;
  questions: number;
  mistakes: number | null;
  doneReviews: number;
  donePractice: number;
  busy: boolean;
}

export function deckToday(d: PlanDeck): DeckToday {
  return deckTodayBatch([d]).get(d.id)!;
}

/** The whole library's plan in a constant number of statements. The Today page and the
 * reminder sweep walk every deck, and one query per deck per figure was the single biggest
 * server cost (500+ statements on a40-deck library — a round trip each on Turso). */
export function deckTodayBatch(rows: PlanDeck[]): Map<number, DeckToday> {
  const out = new Map<number, DeckToday>();
  if (rows.length === 0) return out;
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const ids = rows.map((r) => r.id);
  const ph = ids.map(() => '?').join(',');
  const group = <T extends { deck_id: number }>(sql: string, ...args: (string | number)[]) => {
    const m = new Map<number, Omit<T, 'deck_id'>>();
    for (const r of db.prepare(sql).all(...args) as T[]) m.set(r.deck_id, r as Omit<T, 'deck_id'>);
    return m;
  };
  const cards = group<{ deck_id: number; total: number; due_now: number | null; fresh: number | null }>(
    `SELECT deck_id, COUNT(*) AS total, SUM(enabled = 1 AND state != 0 AND due <= ?) AS due_now, SUM(enabled = 1 AND state = 0) AS fresh FROM cards WHERE deck_id IN (${ph}) GROUP BY deck_id`,
    nowIso,
    ...ids,
  );
  const questions = group<{ deck_id: number; total: number; mistakes: number | null }>(
    `SELECT deck_id, COUNT(*) AS total, SUM(last_result = 0) AS mistakes FROM questions WHERE deck_id IN (${ph}) AND status = 'active' GROUP BY deck_id`,
    ...ids,
  );
  const doneReviews = group<{ deck_id: number; n: number }>(`SELECT deck_id, COUNT(*) AS n FROM card_reviews WHERE deck_id IN (${ph}) AND date(created_at) = date('now') GROUP BY deck_id`, ...ids);
  const donePractice = group<{ deck_id: number; n: number }>(
    `SELECT deck_id, COUNT(*) AS n FROM attempts WHERE deck_id IN (${ph}) AND action != 'skip' AND date(created_at) = date('now') GROUP BY deck_id`,
    ...ids,
  );
  const busyRows = group<{ deck_id: number; n: number }>(
    `SELECT deck_id, COUNT(*) AS n FROM materials WHERE deck_id IN (${ph}) AND status IN ('pending','extracting','generating') GROUP BY deck_id`,
    ...ids,
  );
  const goals = dailyGoals();
  const weak = weakSpotsByDeck(ids, 3, nowMs);
  for (const d of rows) {
    const c = cards.get(d.id) ?? { total: 0, due_now: null, fresh: null };
    const q = questions.get(d.id) ?? { total: 0, mistakes: null };
    out.set(
      d.id,
      computeToday(
        d,
        nowMs,
        goals,
        {
          total: c.total,
          due_now: c.due_now,
          fresh: c.fresh,
          questions: q.total,
          mistakes: q.mistakes,
          doneReviews: doneReviews.get(d.id)?.n ?? 0,
          donePractice: donePractice.get(d.id)?.n ?? 0,
          busy: (busyRows.get(d.id)?.n ?? 0) > 0,
        },
        weak.get(d.id) ?? [],
      ),
    );
  }
  return out;
}

function computeToday(d: PlanDeck, nowMs: number, goals: DailyGoals, c: TodayCounts, weak: WeakSpot[]): DeckToday {
  const examMs = d.exam_date ? parseUtc(d.exam_date.includes('T') ? d.exam_date : `${d.exam_date}T23:59:59`) : null;
  const examPast = examMs != null && examMs < nowMs;
  const daysLeft = examMs == null || examPast ? null : Math.max(0, Math.ceil((examMs - nowMs) / 86_400_000));

  const reviewsDue = c.due_now ?? 0;
  const fresh = c.fresh ?? 0;
  // Settings → Daily goals: an explicit number replaces the automatic ramp (exam day still
  // gets zero new cards — "review, don't cram" wins over any goal).
  let newQuota = 0;
  if (fresh > 0) {
    if (daysLeft === 0)
      newQuota = 0; // exam day: review, don't cram new cards
    else if (goals.newPerDay != null) newQuota = Math.min(fresh, goals.newPerDay);
    else if (daysLeft === null) newQuota = Math.min(fresh, 10);
    else newQuota = Math.min(fresh, Math.max(5, Math.ceil(fresh / Math.max(1, daysLeft - 1))), 40);
  }
  // Practice leans in as the exam approaches — unless the user set their own daily number.
  const practiceGoal = c.questions === 0 ? 0 : goals.practicePerDay != null ? goals.practicePerDay : daysLeft === null ? 10 : daysLeft <= 2 ? 20 : daysLeft <= 7 ? 15 : 10;

  return {
    weak_spots: weak.length,
    weakest: weak[0]?.name ?? null,
    id: d.id,
    title: d.title,
    emoji: d.emoji,
    exam_date: d.exam_date,
    days_left: daysLeft,
    exam_past: examPast,
    cards_total: c.total,
    reviews_due: reviewsDue,
    new_remaining: fresh,
    new_quota: newQuota,
    questions: c.questions,
    mistakes: c.mistakes ?? 0,
    practice_goal: practiceGoal,
    done_reviews: c.doneReviews,
    done_practice: c.donePractice,
    processing: c.busy,
  };
}

// ---------------------------------------------------------------- stats
/** Confidence calibration from Savant answers (the only flow that records sure/unsure). */
function deckCalibration(deckId: number) {
  const rows = db
    .prepare(
      `SELECT i.correct, i.confidence FROM savant_items i
       JOIN savant_courses sc ON sc.id = i.course_id
       WHERE sc.deck_id = ? AND i.kind != 'pre' AND i.answered_at IS NOT NULL AND i.confidence IN ('sure','unsure')`,
    )
    .all(deckId) as { correct: number; confidence: 'sure' | 'unsure' }[];
  return calibration(rows.map((r) => ({ correct: !!r.correct, confidence: r.confidence })));
}

/** Consecutive study days counting back from today (days DESC; a gap ends the run). */
export function streakFromDays(days: string[]): number {
  let streak = 0;
  const cursor = new Date();
  const fmt = (d: Date) => d.toISOString().slice(0, 10);
  if (days[0] !== fmt(cursor)) cursor.setUTCDate(cursor.getUTCDate() - 1); // streak still alive if you studied yesterday
  for (const d of days) {
    if (d === fmt(cursor)) {
      streak++;
      cursor.setUTCDate(cursor.getUTCDate() - 1);
    } else break;
  }
  return streak;
}

export function deckStats(deckId: number) {
  const deck = db.prepare('SELECT exam_date FROM decks WHERE id = ?').get(deckId) as { exam_date: string | null } | undefined;
  const concepts = db
    .prepare('SELECT id, name, summary, importance, theta, attempts, correct, material_id, source_page, stability, last_correct FROM concepts WHERE deck_id = ? ORDER BY importance DESC, id')
    .all(deckId) as (ConceptRow & {
    summary: string | null;
    material_id: number | null;
    source_page: number | null;
  })[];
  const nowMs = Date.now();
  const conceptOut = concepts.map((c) => {
    const m = masteryOf(c.theta, c.attempts);
    const retention = c.attempts > 0 ? conceptRetention(c.last_correct, c.stability, nowMs) : 0;
    return {
      id: c.id,
      name: c.name,
      summary: c.summary,
      importance: c.importance,
      attempts: c.attempts,
      correct: c.correct,
      material_id: c.material_id,
      source_page: c.source_page,
      mastery: effectiveMastery(c, nowMs), // accuracy × predicted retention right now
      rawMastery: m,
      retention,
      forgetInDays: forgetHorizonDays(c.last_correct, c.stability, nowMs),
      label: masteryLabel(m, c.attempts),
    };
  });
  const weight = conceptOut.reduce((n, c) => n + c.importance, 0) || 1;
  const overall = conceptOut.reduce((n, c) => n + c.mastery * c.importance, 0) / weight;
  const examMs = deck?.exam_date ? parseUtc(deck.exam_date.includes('T') ? deck.exam_date : `${deck.exam_date}T23:59:59`) : null;
  const readiness = { ...deckReadiness(concepts, nowMs, examMs), exam_date: deck?.exam_date ?? null };
  const calib = deckCalibration(deckId);
  const q = db.prepare("SELECT COUNT(*) AS total, SUM(times_seen > 0) AS seen FROM questions WHERE deck_id = ? AND status='active'").get(deckId) as { total: number; seen: number | null };
  const retired = db.prepare("SELECT COUNT(*) AS n FROM questions WHERE deck_id = ? AND status='retired'").get(deckId) as { n: number };
  // the error log: questions whose last attempt was wrong — clearing these is the highest-value practice
  const mistakes = db.prepare("SELECT COUNT(*) AS n FROM questions WHERE deck_id = ? AND status='active' AND last_result = 0").get(deckId) as { n: number };
  const a = db.prepare("SELECT COUNT(*) AS n, SUM(correct) AS c FROM attempts WHERE deck_id = ? AND action != 'skip' AND created_at >= datetime('now','-7 days')").get(deckId) as {
    n: number;
    c: number | null;
  };
  const today = db.prepare("SELECT COUNT(*) AS n FROM attempts WHERE deck_id = ? AND action != 'skip' AND date(created_at) = date('now')").get(deckId) as { n: number };
  const now = new Date().toISOString();
  const cards = db.prepare('SELECT COUNT(*) AS total, SUM(enabled = 1 AND (state = 0 OR due <= ?)) AS due FROM cards WHERE deck_id = ?').get(now, deckId) as { total: number; due: number | null };
  const days = (
    db
      .prepare(`SELECT DISTINCT d FROM (SELECT date(created_at) AS d FROM attempts WHERE deck_id = ? UNION SELECT date(created_at) FROM card_reviews WHERE deck_id = ?) ORDER BY d DESC LIMIT 400`)
      .all(deckId, deckId) as { d: string }[]
  ).map((r) => r.d);
  const streak = streakFromDays(days);
  return {
    mastery: overall,
    concepts: conceptOut,
    readiness,
    calibration: calib,
    questions: { total: q.total, seen: q.seen ?? 0, retired: retired.n, mistakes: mistakes.n },
    week: { answered: a.n, accuracy: a.n ? (a.c ?? 0) / a.n : null },
    today: today.n,
    cards: { total: cards.total, due: cards.due ?? 0 },
    streak,
  };
}

export function questionHistory(deckId: number, limit = 200) {
  return db
    .prepare(
      `SELECT a.id, a.question_id, a.action, a.correct, a.score, a.context, a.created_at, q.type, json_extract(q.payload,'$.stem') AS stem, q.material_id, q.source_page
       FROM attempts a JOIN questions q ON q.id = a.question_id WHERE a.deck_id = ? AND a.action != 'skip' ORDER BY a.id DESC LIMIT ?`,
    )
    .all(deckId, limit) as unknown[];
}

// ---------------------------------------------------------------- walkthrough
/** One page of a Walkthrough: how many questions live on it and how the walk left it. */
export interface WalkRunState {
  runId: string;
  page: number;
  questionIds: number[];
  idx: number;
  response: unknown;
  reveal: unknown;
  correctIds: number[];
  wrongIds: number[];
  /** The user's from-memory answer typed before the choices were shown (closed-book recall gate). */
  recall: string | null;
  recallDone: boolean;
  updatedAt: string;
}

export interface WalkPageRow {
  page: number;
  questions: number;
  state: 'visited' | 'verified' | 'shaky' | null;
  correct: number;
  total: number;
  explained: number;
  proved_at: string | null;
  last_attempt_at: string | null;
  /** When this verified page's proof expires; null when no recheck is scheduled (legacy rows count as fresh). */
  next_recheck_at: string | null;
  /** False only for a verified page whose recheck date has passed — its tick no longer counts complete. */
  proof_fresh: boolean;
  /** How many times making questions for this page has been tried (hard-page signal). */
  gen_tries: number;
  gen_last_at: string | null;
  gen_last_note: string | null;
  text_chars: number;
  target_questions: number;
  coverage: 'covered' | 'few' | 'none' | 'low_text';
  /** Complete means verified for a questions page, or read for a read-only page. */
  complete: boolean;
  read_only: boolean;
  in_progress: boolean;
  run_state: WalkRunState | null;
}

interface WalkProgressRow {
  page_no: number;
  state: string;
  correct: number;
  total: number;
  explained: number;
  proved_at: string | null;
  last_attempt_at: string | null;
  next_recheck_at: string | null;
  proof_passes: number;
  gen_tries: number;
  gen_last_at: string | null;
  gen_last_note: string | null;
  run_id: string | null;
  run_state: string | null;
  updated_at: string;
}

type WalkCompletionState = 'visited' | 'verified' | 'shaky';

const walkNowIso = () => new Date().toISOString();

/** Spaced rechecks: an honest verified finish stays fresh for this many days; each further pass waits longer. */
export const WALK_RECHECK_LADDER_DAYS = [3, 7, 14, 30];
export const WALK_SHAKY_RECHECK_DAYS = 1;

const walkRecheckAt = (nowIso: string, days: number) => new Date(Date.parse(nowIso) + days * 86_400_000).toISOString();

/** A proof with no scheduled recheck (legacy rows) or a future/unreadable date counts as fresh. */
function walkProofIsFresh(nextRecheckAt: string | null | undefined): boolean {
  if (!nextRecheckAt) return true;
  const t = Date.parse(nextRecheckAt);
  return Number.isNaN(t) || t > Date.now();
}
export const walkRunContext = (materialId: number, page: number, runId: string) => `walk:${materialId}:${page}:${runId}`;

const isPlainRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

function intArrayOrNull(v: unknown): number[] | null {
  if (!Array.isArray(v) || !v.every((x) => Number.isInteger(x))) return null;
  const nums = v as number[];
  return new Set(nums).size === nums.length ? nums : null;
}

/**
 * Validate a partial-run snapshot against the questions that currently live on the
 * page. The checked answers must be exactly the page prefix up to the current
 * question, so a snapshot cannot skip ahead or resurrect a run from different questions.
 */
function validateWalkRunState(input: unknown, page: number, expectedIds: number[]): WalkRunState {
  const bad = (msg: string): never => {
    throw new HttpError(400, msg);
  };
  if (!isPlainRecord(input)) bad('This saved run could not be read.');
  const o = input as Record<string, unknown>;
  const runId = typeof o.runId === 'string' ? o.runId.trim() : '';
  if (!runId || runId.length > 128) bad('This saved run could not be read.');
  if (Number(o.page) !== page || !Number.isInteger(Number(o.page))) bad('This saved run is for a different page.');
  const questionIds = intArrayOrNull(o.questionIds);
  if (!questionIds || questionIds.length !== expectedIds.length || questionIds.some((id, i) => id !== expectedIds[i])) bad('This saved run no longer matches the questions on this page.');
  const questionIdsOk = questionIds!;
  const idx = Number(o.idx);
  if (!Number.isInteger(idx) || idx < 0 || idx >= Math.max(1, expectedIds.length)) bad('This saved run could not be read.');
  const correctIds = intArrayOrNull(o.correctIds);
  const wrongIds = intArrayOrNull(o.wrongIds);
  if (!correctIds || !wrongIds) bad('This saved run could not be read.');
  const correctIdsOk = correctIds!;
  const wrongIdsOk = wrongIds!;
  const expectedSet = new Set(expectedIds);
  if ([...correctIdsOk, ...wrongIdsOk].some((id) => !expectedSet.has(id)) || correctIdsOk.some((id) => wrongIdsOk.includes(id))) bad('This saved run could not be read.');
  const revealValue = o.reveal ?? null;
  if (revealValue !== null && !isPlainRecord(revealValue)) bad('This saved run could not be read.');
  const response = o.response ?? null;
  if (response !== null && !isPlainRecord(response)) bad('This saved run could not be read.');
  const recallValue = o.recall ?? null;
  if (recallValue !== null && (typeof recallValue !== 'string' || recallValue.length > 2000)) bad('This saved run could not be read.');
  const recallDoneValue = o.recallDone ?? false;
  if (typeof recallDoneValue !== 'boolean') bad('This saved run could not be read.');
  const checkedCount = idx + (revealValue ? 1 : 0);
  const checked = new Set([...correctIdsOk, ...wrongIdsOk]);
  if (checked.size !== checkedCount || expectedIds.slice(0, checkedCount).some((id) => !checked.has(id))) bad('This saved run no longer matches the questions on this page.');
  let serialized = '';
  try {
    serialized = JSON.stringify(input);
  } catch {
    bad('This saved run could not be read.');
  }
  if (serialized.length > 120000) bad('This saved run is too large to save.');
  return {
    runId,
    page,
    questionIds: questionIdsOk,
    idx,
    response,
    reveal: revealValue,
    correctIds: correctIdsOk,
    wrongIds: wrongIdsOk,
    recall: recallValue as string | null,
    recallDone: recallDoneValue as boolean,
    updatedAt: typeof o.updatedAt === 'string' && o.updatedAt.length <= 40 ? o.updatedAt : walkNowIso(),
  };
}

function parseWalkRunState(raw: string | null, page: number, expectedIds: number[]): WalkRunState | null {
  if (!raw) return null;
  try {
    return validateWalkRunState(JSON.parse(raw), page, expectedIds);
  } catch {
    return null;
  }
}

export const WALK_LOW_TEXT_CHARS = 80;

export function walkTargetQuestions(textChars: number): number {
  if (textChars < WALK_LOW_TEXT_CHARS) return 0;
  if (textChars < 1800) return 2;
  if (textChars < 3000) return 3;
  return 4;
}

export function walkCoverageFor(textChars: number, questionCount: number): WalkPageRow['coverage'] {
  if (textChars < WALK_LOW_TEXT_CHARS) return 'low_text';
  if (questionCount === 0) return 'none';
  return questionCount < walkTargetQuestions(textChars) ? 'few' : 'covered';
}

function serializeWalkPage(page: number, questionCount: number, row: WalkProgressRow | undefined, expectedIds: number[], textChars = 0): WalkPageRow {
  const runState = row?.run_state ? parseWalkRunState(row.run_state, page, expectedIds) : null;
  const state = row && (row.state === 'visited' || row.state === 'verified' || row.state === 'shaky') ? (row.state as WalkCompletionState) : null;
  const readOnly = questionCount === 0;
  const proofFresh = walkProofIsFresh(row?.next_recheck_at);
  const complete = readOnly ? state === 'visited' || state === 'verified' : state === 'verified' && proofFresh;
  return {
    page,
    questions: questionCount,
    state,
    correct: row?.correct ?? 0,
    total: row?.total ?? questionCount,
    explained: row?.explained ?? 0,
    proved_at: row?.proved_at ?? null,
    last_attempt_at: row?.last_attempt_at ?? null,
    next_recheck_at: row?.next_recheck_at ?? null,
    proof_fresh: proofFresh,
    gen_tries: row?.gen_tries ?? 0,
    gen_last_at: row?.gen_last_at ?? null,
    gen_last_note: row?.gen_last_note ?? null,
    text_chars: textChars,
    target_questions: walkTargetQuestions(textChars),
    coverage: walkCoverageFor(textChars, questionCount),
    complete,
    read_only: readOnly,
    in_progress: !!runState,
    run_state: runState,
  };
}

function getWalkProgressRow(materialId: number, pageNo: number): WalkProgressRow | undefined {
  return db
    .prepare(
      'SELECT page_no, state, correct, total, explained, proved_at, last_attempt_at, next_recheck_at, proof_passes, gen_tries, gen_last_at, gen_last_note, run_id, run_state, updated_at FROM walk_progress WHERE material_id = ? AND page_no = ?',
    )
    .get(materialId, pageNo) as WalkProgressRow | undefined;
}

/**
 * The page a question really belongs to. Generator-claimed page numbers can be badly
 * wrong (out-of-range claims clamp to a chunk's first page), so trust order is:
 * (1) the page actually containing the question's verbatim quote, (2) the claimed
 * page if it exists in this material, (3) its concept's page (same material),
 * (4) the first page. Stray out-of-range numbers never create phantom pages.
 */
function resolveQuestionPage(
  q: Pick<QuestionRow, 'source_page' | 'source_quote' | 'concept_id'>,
  pageTexts: PageTextRow[],
  conceptPageById: Map<number, number | null>,
  prep?: PreparedPages,
): { page: number; attribution: QuoteAttribution | null } {
  const P = prep ?? (pageTexts.length ? preparePages(pageTexts) : null);
  const valid = (n: number | null | undefined) => n != null && (P === null || P.pageSet.has(n));
  const cp = q.concept_id ? (conceptPageById.get(q.concept_id) ?? null) : null;
  const attribution = q.source_quote && P ? findQuoteAttributionPrepared(P, q.source_quote, valid(q.source_page) ? q.source_page : null, valid(cp) ? cp : null) : null;
  if (attribution) return { page: attribution.page, attribution };
  if (valid(q.source_page)) return { page: q.source_page!, attribution };
  if (valid(cp)) return { page: cp!, attribution };
  return { page: pageTexts[0]?.page_no ?? q.source_page ?? 1, attribution };
}

/**
 * Everything the Walkthrough split view needs for one source: its pages (from the extracted
 * text), its active questions bucketed by verified source page, and the saved per-page
 * completion. Quote-verified corrections are persisted back to the questions table so
 * citations elsewhere heal too. Null if the material doesn't belong to this deck.
 */
export function getWalkthrough(deckId: number, materialId: number) {
  const mat = db.prepare('SELECT id, name, kind, page_count, page_from, page_to, status FROM materials WHERE id = ? AND deck_id = ?').get(materialId, deckId) as
    { id: number; name: string; kind: string; page_count: number | null; page_from: number | null; page_to: number | null; status: string } | undefined;
  if (!mat) return null;

  // Heal attribution for this material (questions, cards, concepts) before bucketing.
  try {
    repairMaterialAttribution(materialId);
  } catch {
    /* best-effort: resolution below still buckets by fresh quote matching */
  }
  const conceptNames = new Map((db.prepare('SELECT id, name FROM concepts WHERE deck_id = ?').all(deckId) as { id: number; name: string }[]).map((c) => [c.id, c.name]));
  const qs = db.prepare("SELECT * FROM questions WHERE deck_id = ? AND material_id = ? AND status = 'active' ORDER BY id").all(deckId, materialId) as QuestionRow[];
  const pageTexts = db.prepare('SELECT page_no, text FROM pages WHERE material_id = ? ORDER BY page_no').all(materialId) as PageTextRow[];
  const pageNos = pageTexts.map((p) => p.page_no);
  const prep = preparePages(pageTexts);
  const conceptPageById = new Map(
    (db.prepare('SELECT id, source_page FROM concepts WHERE material_id = ?').all(materialId) as { id: number; source_page: number | null }[]).map((c) => [c.id, c.source_page]),
  );

  // Resolve each question's real page once; persist quote-verified corrections (page + how we know).
  const resolved = new Map<number, number>();
  for (const q of qs) {
    const r = resolveQuestionPage(q, pageTexts, conceptPageById, prep);
    resolved.set(q.id, r.page);
    const a = r.attribution;
    if (a && (a.page !== q.source_page || a.method !== q.attribution || a.confidence !== q.attribution_confidence || a.offset !== q.evidence_offset)) {
      try {
        db.prepare('UPDATE questions SET source_page = ?, attribution = ?, attribution_confidence = ?, evidence_offset = ? WHERE id = ?').run(a.page, a.method, a.confidence, a.offset, q.id);
        q.source_page = a.page;
        q.attribution = a.method;
        q.attribution_confidence = a.confidence;
        q.evidence_offset = a.offset;
      } catch {
        /* best-effort repair; bucketing above already uses the corrected page */
      }
    }
  }
  const bucketOf = (q: QuestionRow) => resolved.get(q.id) ?? pageNos[0] ?? 1;

  const textCharsByPage = new Map(pageTexts.map((p) => [p.page_no, p.text.trim().length]));
  const counts = new Map<number, number>();
  const idsByPage = new Map<number, number[]>();
  for (const q of qs) {
    const pg = bucketOf(q);
    counts.set(pg, (counts.get(pg) ?? 0) + 1);
    idsByPage.set(pg, [...(idsByPage.get(pg) ?? []), q.id]);
  }
  const prog = new Map(
    (
      db
        .prepare(
          'SELECT page_no, state, correct, total, explained, proved_at, last_attempt_at, next_recheck_at, proof_passes, gen_tries, gen_last_at, gen_last_note, run_id, run_state, updated_at FROM walk_progress WHERE material_id = ?',
        )
        .all(materialId) as WalkProgressRow[]
    ).map((r) => [r.page_no, r]),
  );
  const allPages = [...new Set([...pageNos, ...qs.map(bucketOf)])].sort((a, b) => a - b);
  const pages: WalkPageRow[] = allPages.map((page) => {
    const r = prog.get(page);
    const expectedIds = idsByPage.get(page) ?? [];
    // A stored run whose questions have changed (regenerated/retired/re-attributed)
    // is stale: clear it rather than resurrecting a mismatched run later.
    if (r?.run_state && !parseWalkRunState(r.run_state, page, expectedIds)) {
      try {
        db.prepare('UPDATE walk_progress SET run_id = NULL, run_state = NULL WHERE material_id = ? AND page_no = ? AND run_state = ?').run(materialId, page, r.run_state);
      } catch {
        /* best-effort cleanup */
      }
      r.run_state = null;
      r.run_id = null;
    }
    return serializeWalkPage(page, counts.get(page) ?? 0, r, expectedIds, textCharsByPage.get(page) ?? 0);
  });
  const questions = qs.map((q) => ({ ...publicQuestion(q, q.concept_id ? (conceptNames.get(q.concept_id) ?? null) : null), source_page: bucketOf(q) }));
  return { material: mat, pages, questions };
}

/** Upsert one page's walkthrough standing. `explained` only ever turns on, never off. */
export function saveWalkProgress(materialId: number, pageNo: number, state: WalkCompletionState, correct: number, total: number, explained = false) {
  const now = walkNowIso();
  db.prepare(
    `INSERT INTO walk_progress(material_id, page_no, state, correct, total, explained, proved_at, last_attempt_at, run_id, run_state, updated_at)
     VALUES (?,?,?,?,?,?,?,?,NULL,NULL,?)
     ON CONFLICT(material_id, page_no) DO UPDATE SET
       state = excluded.state,
       correct = excluded.correct,
       total = excluded.total,
       explained = MAX(walk_progress.explained, excluded.explained),
       proved_at = CASE WHEN excluded.state = 'verified' THEN COALESCE(walk_progress.proved_at, excluded.proved_at) ELSE walk_progress.proved_at END,
       last_attempt_at = CASE WHEN excluded.total > 0 THEN excluded.last_attempt_at ELSE walk_progress.last_attempt_at END,
       run_id = NULL,
       run_state = NULL,
       updated_at = excluded.updated_at`,
  ).run(materialId, pageNo, state, Math.max(0, Math.floor(correct) || 0), Math.max(0, Math.floor(total) || 0), explained ? 1 : 0, state === 'verified' ? now : null, total > 0 ? now : null, now);
}

function walkPageOrThrow(deckId: number, materialId: number, pageNo: number) {
  const w = getWalkthrough(deckId, materialId);
  if (!w) throw new HttpError(404, 'Source not found');
  const page = w.pages.find((p) => p.page === pageNo);
  if (!page) throw new HttpError(400, 'That page is not in this source.');
  const expectedIds = w.questions.filter((q) => q.source_page === pageNo).map((q) => q.id);
  return { w, page, expectedIds };
}

function latestRunResults(deckId: number, context: string, questionIds: number[]): Map<number, boolean> {
  const out = new Map<number, boolean>();
  if (!questionIds.length) return out;
  const rows = db
    .prepare(
      `SELECT question_id, correct FROM attempts
       WHERE deck_id = ? AND context = ? AND action = 'answer' AND question_id IN (${questionIds.map(() => '?').join(',')})
       ORDER BY id`,
    )
    .all(deckId, context, ...questionIds) as { question_id: number; correct: number | null }[];
  for (const r of rows) out.set(r.question_id, r.correct === 1);
  return out;
}

/**
 * Save a partial prove run. The snapshot is validated against the page's current
 * questions, and every already-checked question must have a recorded attempt in
 * this run — the snapshot alone can never invent progress.
 */
export function saveWalkPartial(deckId: number, materialId: number, pageNo: number, input: unknown) {
  const { page, expectedIds } = walkPageOrThrow(deckId, materialId, pageNo);
  const snapshot = validateWalkRunState(input, pageNo, expectedIds);
  const checkedIds = [...snapshot.correctIds, ...snapshot.wrongIds];
  if (checkedIds.length) {
    const results = latestRunResults(deckId, walkRunContext(materialId, pageNo, snapshot.runId), checkedIds);
    if (checkedIds.some((id) => !results.has(id))) throw new HttpError(409, 'Save the checked answers first, then leave this page.');
  }
  const now = walkNowIso();
  snapshot.updatedAt = now;
  db.prepare(
    `INSERT INTO walk_progress(material_id, page_no, state, correct, total, explained, proved_at, last_attempt_at, run_id, run_state, updated_at)
     VALUES (?, ?, 'in_progress', 0, 0, 0, NULL, ?, ?, ?, ?)
     ON CONFLICT(material_id, page_no) DO UPDATE SET
       last_attempt_at = CASE WHEN excluded.last_attempt_at IS NOT NULL THEN excluded.last_attempt_at ELSE walk_progress.last_attempt_at END,
       run_id = excluded.run_id,
       run_state = excluded.run_state,
       updated_at = excluded.updated_at`,
  ).run(materialId, pageNo, checkedIds.length ? now : null, snapshot.runId, JSON.stringify(snapshot), now);
  const row = getWalkProgressRow(materialId, pageNo);
  return { ok: true, page: serializeWalkPage(page.page, expectedIds.length, row, expectedIds, page.text_chars) };
}

/**
 * Finish a prove run with a server-derived score: the latest recorded attempt for
 * each question in this run decides correctness. Client-supplied tallies are ignored.
 */
export function finishWalkPage(deckId: number, materialId: number, pageNo: number, runIdRaw: unknown) {
  const runId = typeof runIdRaw === 'string' ? runIdRaw.trim() : '';
  if (!runId || runId.length > 128) throw new HttpError(400, 'This run could not be recognised. Please answer the page again.');
  const { page, expectedIds } = walkPageOrThrow(deckId, materialId, pageNo);
  if (page.run_state && page.run_state.runId !== runId) throw new HttpError(409, 'This page already has a newer run in progress.');
  const now = walkNowIso();
  if (!expectedIds.length) {
    db.prepare(
      `INSERT INTO walk_progress(material_id, page_no, state, correct, total, explained, proved_at, last_attempt_at, run_id, run_state, updated_at)
       VALUES (?, ?, 'visited', 0, 0, 0, NULL, NULL, NULL, NULL, ?)
       ON CONFLICT(material_id, page_no) DO UPDATE SET
         state = 'visited', correct = 0, total = 0, proved_at = NULL, last_attempt_at = NULL,
         run_id = NULL, run_state = NULL, updated_at = excluded.updated_at`,
    ).run(materialId, pageNo, now);
    const row = getWalkProgressRow(materialId, pageNo);
    return { ok: true, page: serializeWalkPage(page.page, 0, row, [], page.text_chars) };
  }
  const results = latestRunResults(deckId, walkRunContext(materialId, pageNo, runId), expectedIds);
  if (expectedIds.some((id) => !results.has(id))) throw new HttpError(409, 'Some answers from this run have not been saved yet. Finish the questions, then try again.');
  const correct = expectedIds.filter((id) => results.get(id)).length;
  const total = expectedIds.length;
  const state: WalkCompletionState = correct / total >= 0.7 ? 'verified' : 'shaky';
  const priorPasses = getWalkProgressRow(materialId, pageNo)?.proof_passes ?? 0;
  const nextPasses = state === 'verified' ? priorPasses + 1 : priorPasses;
  const nextRecheckAt = walkRecheckAt(now, state === 'verified' ? WALK_RECHECK_LADDER_DAYS[Math.min(priorPasses, WALK_RECHECK_LADDER_DAYS.length - 1)] : WALK_SHAKY_RECHECK_DAYS);
  db.prepare(
    `INSERT INTO walk_progress(material_id, page_no, state, correct, total, explained, proved_at, last_attempt_at, run_id, run_state, next_recheck_at, proof_passes, updated_at)
     VALUES (?,?,?,?,?,0,?, ?,NULL,NULL,?,?,?)
     ON CONFLICT(material_id, page_no) DO UPDATE SET
       state = excluded.state,
       correct = excluded.correct,
       total = excluded.total,
       proved_at = CASE WHEN excluded.state = 'verified' THEN excluded.proved_at ELSE walk_progress.proved_at END,
       last_attempt_at = excluded.last_attempt_at,
       run_id = NULL,
       run_state = NULL,
       next_recheck_at = excluded.next_recheck_at,
       proof_passes = excluded.proof_passes,
       updated_at = excluded.updated_at`,
  ).run(materialId, pageNo, state, correct, total, state === 'verified' ? now : null, now, nextRecheckAt, nextPasses, now);
  const row = getWalkProgressRow(materialId, pageNo);
  return { ok: true, page: serializeWalkPage(page.page, total, row, expectedIds, page.text_chars) };
}

/**
 * Void an in-progress prove run because the user showed/hid back the page mid-run
 * (closed-book honesty): the run's recorded attempts are deleted and the saved
 * snapshot is cleared, so the run can neither be resumed nor finished. Any earlier
 * standing (a page verified by a previous honest run) is left untouched.
 */
export function abandonWalkPage(deckId: number, materialId: number, pageNo: number, runIdRaw: unknown) {
  const runId = typeof runIdRaw === 'string' ? runIdRaw.trim() : '';
  if (!runId || runId.length > 128) throw new HttpError(400, 'This run could not be recognised.');
  const { page, expectedIds } = walkPageOrThrow(deckId, materialId, pageNo);
  if (page.run_state && page.run_state.runId !== runId) throw new HttpError(409, 'This page already has a newer run in progress.');
  db.prepare('DELETE FROM attempts WHERE deck_id = ? AND context = ?').run(deckId, walkRunContext(materialId, pageNo, runId));
  db.prepare('UPDATE walk_progress SET run_id = NULL, run_state = NULL WHERE material_id = ? AND page_no = ?').run(materialId, pageNo);
  const row = getWalkProgressRow(materialId, pageNo);
  return { ok: true, page: serializeWalkPage(page.page, expectedIds.length, row, expectedIds, page.text_chars) };
}

export const walkSynthesisContext = (materialId: number, runId: string) => `walk-synth:${materialId}:${runId}`;
export const WALK_SYNTHESIS_MAX = 10;
export const WALK_SYNTHESIS_MIN = 3;

interface SynthesisQuestion {
  id: number;
  page: number;
  conceptId: number | null;
}

/** Questions eligible for synthesis: everything living on a verified page of this source. */
function synthesisPool(w: NonNullable<ReturnType<typeof getWalkthrough>>): SynthesisQuestion[] {
  const verifiedPages = new Set(w.pages.filter((p) => p.state === 'verified' && !p.read_only).map((p) => p.page));
  return w.questions.filter((q) => q.source_page != null && verifiedPages.has(q.source_page)).map((q) => ({ id: q.id, page: q.source_page!, conceptId: q.concept_id }));
}

const shuffleSlice = <T>(arr: T[]): T[] => {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
};

/**
 * Start a synthesis run: a mixed, closed-book set drawn from verified pages, with
 * "bridge" questions first (their concept is questioned on two or more pages, so
 * they force connections across the source). The server picks the set; attempts
 * are recorded under the run's context and `finishWalkSynthesis` scores them.
 */
export function startWalkSynthesis(deckId: number, materialId: number) {
  const w = getWalkthrough(deckId, materialId);
  if (!w) throw new HttpError(404, 'Source not found');
  const pool = synthesisPool(w);
  if (pool.length < WALK_SYNTHESIS_MIN) throw new HttpError(400, 'Verify a few pages first — synthesis mixes questions from pages you have proved.');
  const conceptPages = new Map<number, Set<number>>();
  for (const q of pool) {
    if (q.conceptId == null) continue;
    if (!conceptPages.has(q.conceptId)) conceptPages.set(q.conceptId, new Set());
    conceptPages.get(q.conceptId)!.add(q.page);
  }
  const bridges = pool.filter((q) => q.conceptId != null && (conceptPages.get(q.conceptId)?.size ?? 0) >= 2);
  const bridgeIds = new Set(bridges.map((q) => q.id));
  const questionIds = [...shuffleSlice(bridges), ...shuffleSlice(pool.filter((q) => !bridgeIds.has(q.id)))].slice(0, WALK_SYNTHESIS_MAX).map((q) => q.id);
  const runId = globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  return { ok: true, runId, questionIds };
}

export interface WalkSynthesisPageResult {
  page: number;
  correct: number;
  total: number;
  downgraded: boolean;
}

/**
 * Score a synthesis run from its recorded attempts (never a client tally). Pages
 * whose synthesis questions mostly failed are downgraded to shaky with a recheck
 * due tomorrow — the targeted-remediation signal — while their proof history
 * (proved_at, passes) is preserved for the re-prove.
 */
export function finishWalkSynthesis(deckId: number, materialId: number, runIdRaw: unknown, idsRaw: unknown) {
  const runId = typeof runIdRaw === 'string' ? runIdRaw.trim() : '';
  if (!runId || runId.length > 128) throw new HttpError(400, 'This synthesis run could not be recognised. Please start it again.');
  const ids = intArrayOrNull(idsRaw);
  if (!ids || ids.length < 1 || ids.length > WALK_SYNTHESIS_MAX) throw new HttpError(400, 'This synthesis run could not be read. Please start it again.');
  const w = getWalkthrough(deckId, materialId);
  if (!w) throw new HttpError(404, 'Source not found');
  const eligible = new Set(synthesisPool(w).map((q) => q.id));
  if (ids!.some((id) => !eligible.has(id))) throw new HttpError(400, 'Those questions are not part of this synthesis. Start it again.');
  const results = latestRunResults(deckId, walkSynthesisContext(materialId, runId), ids!);
  if (ids!.some((id) => !results.has(id))) throw new HttpError(409, 'Some answers from this run have not been saved yet. Finish the questions, then try again.');

  const pageOf = new Map(w.questions.map((q) => [q.id, q.source_page ?? w.pages[0]?.page ?? 1]));
  const byPage = new Map<number, { correct: number; total: number }>();
  const wrongIds: number[] = [];
  let correct = 0;
  for (const id of ids!) {
    const pg = pageOf.get(id) ?? 1;
    const agg = byPage.get(pg) ?? { correct: 0, total: 0 };
    agg.total++;
    if (results.get(id)) {
      agg.correct++;
      correct++;
    } else wrongIds.push(id);
    byPage.set(pg, agg);
  }
  const now = walkNowIso();
  const perPage: WalkSynthesisPageResult[] = [...byPage.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([page, agg]) => {
      let downgraded = false;
      if (agg.total > 0 && agg.correct / agg.total < 0.7) {
        const r = db
          .prepare("UPDATE walk_progress SET state = 'shaky', next_recheck_at = ? WHERE material_id = ? AND page_no = ? AND state = 'verified'")
          .run(walkRecheckAt(now, WALK_SHAKY_RECHECK_DAYS), materialId, page);
        downgraded = r.changes > 0;
      }
      return { page, correct: agg.correct, total: agg.total, downgraded };
    });
  const weakPages = perPage.filter((p) => p.correct / p.total < 0.7).map((p) => p.page);
  return { ok: true, runId, total: ids!.length, correct, wrongIds, weakPages, perPage };
}

/** Mark a questions-free page read. That completes the page. */
export function markWalkPageRead(deckId: number, materialId: number, pageNo: number) {
  const { page, expectedIds } = walkPageOrThrow(deckId, materialId, pageNo);
  if (expectedIds.length) throw new HttpError(400, 'This page has questions — finish them to complete it.');
  const now = walkNowIso();
  db.prepare(
    `INSERT INTO walk_progress(material_id, page_no, state, correct, total, explained, proved_at, last_attempt_at, run_id, run_state, updated_at)
     VALUES (?, ?, 'visited', 0, 0, 0, NULL, NULL, NULL, NULL, ?)
     ON CONFLICT(material_id, page_no) DO UPDATE SET
       state = 'visited', correct = 0, total = 0, proved_at = NULL, last_attempt_at = NULL,
       run_id = NULL, run_state = NULL, updated_at = excluded.updated_at`,
  ).run(materialId, pageNo, now);
  const row = getWalkProgressRow(materialId, pageNo);
  return { ok: true, page: serializeWalkPage(page.page, 0, row, [], page.text_chars) };
}

/** Record only the self-explanation flag; proof timestamps/scores are left untouched. */
export function markWalkExplained(deckId: number, materialId: number, pageNo: number) {
  const { page, expectedIds } = walkPageOrThrow(deckId, materialId, pageNo);
  const now = walkNowIso();
  db.prepare(
    `INSERT INTO walk_progress(material_id, page_no, state, correct, total, explained, proved_at, last_attempt_at, run_id, run_state, updated_at)
     VALUES (?, ?, 'visited', 0, ?, 1, NULL, NULL, NULL, NULL, ?)
     ON CONFLICT(material_id, page_no) DO UPDATE SET
       explained = 1,
       updated_at = excluded.updated_at`,
  ).run(materialId, pageNo, expectedIds.length, now);
  const row = getWalkProgressRow(materialId, pageNo);
  return { ok: true, page: serializeWalkPage(page.page, expectedIds.length, row, expectedIds, page.text_chars) };
}

/** Clear every page's walk standing for one source (ticks and partial runs). */
export function resetWalkthrough(deckId: number, materialId: number) {
  if (!getWalkthrough(deckId, materialId)) throw new HttpError(404, 'Source not found');
  db.prepare('DELETE FROM walk_progress WHERE material_id = ?').run(materialId);
  return { ok: true };
}

/** Invalidate all walk progress for a material (used when its content is regenerated). */
export function clearWalkProgress(materialId: number) {
  db.prepare('DELETE FROM walk_progress WHERE material_id = ?').run(materialId);
}

/**
 * Backfill questions for one page whose coverage is "none" or "few". Generation
 * sees only that page (AI when configured, otherwise the offline generator), so
 * new questions are grounded in the page being repaired and deduplicated against
 * the whole source. Low-text pages refuse plainly instead of inventing questions.
 */
/** Take a question out of circulation for good, keeping the user's reason. */
export function reportQuestion(questionId: number, reasonRaw: unknown) {
  const reason = typeof reasonRaw === 'string' ? reasonRaw.trim().slice(0, 500) : '';
  db.prepare("UPDATE questions SET status = 'retired', report_reason = ? WHERE id = ?").run(reason || null, questionId);
  return { ok: true };
}

/**
 * Remember a backfill attempt for this page (hard-page tracking). Creates the
 * progress row in the neutral in-progress state when needed — never a standing
 * that could count as read/proved — and only ever touches the gen_* columns.
 */
function recordWalkGenTry(materialId: number, pageNo: number, note: string) {
  const now = walkNowIso();
  db.prepare(
    `INSERT INTO walk_progress(material_id, page_no, state, correct, total, explained, proved_at, last_attempt_at, next_recheck_at, proof_passes, gen_tries, gen_last_at, gen_last_note, updated_at)
     VALUES (?, ?, 'in_progress', 0, 0, 0, NULL, NULL, NULL, 0, 1, ?, ?, ?)
     ON CONFLICT(material_id, page_no) DO UPDATE SET
       gen_tries = walk_progress.gen_tries + 1,
       gen_last_at = excluded.gen_last_at,
       gen_last_note = excluded.gen_last_note,
       updated_at = excluded.updated_at`,
  ).run(materialId, pageNo, now, note, now);
}

export async function generateWalkPageQuestions(deckId: number, materialId: number, pageNo: number) {
  const { w, page, expectedIds } = walkPageOrThrow(deckId, materialId, pageNo);
  if (page.coverage === 'low_text') throw new HttpError(400, 'This page has almost no readable text, so questions cannot be made from it yet. You can still mark it read.');
  if (page.coverage === 'covered') return { ok: true, added: 0, page, message: 'This page already has enough questions.' };

  const pg = db.prepare('SELECT page_no, text FROM pages WHERE material_id = ? AND page_no = ?').get(materialId, pageNo) as PageTextRow | undefined;
  if (!pg || pg.text.trim().length < WALK_LOW_TEXT_CHARS) throw new HttpError(400, 'This page has almost no readable text, so questions cannot be made from it yet. You can still mark it read.');

  const needed = Math.min(4, Math.max(2, page.target_questions - expectedIds.length + 1));
  const retiredStems = (db.prepare("SELECT json_extract(payload,'$.stem') AS stem FROM questions WHERE material_id = ? AND status = 'retired'").all(materialId) as { stem: string | null }[])
    .map((r) => r.stem)
    .filter((x): x is string => !!x);
  const stems = [...w.questions.map((q) => q.stem), ...retiredStems];
  const focus = [
    ...new Set(
      w.questions
        .filter((q) => q.source_page === pageNo)
        .map((q) => q.concept)
        .filter((c): c is string => !!c),
    ),
  ];

  let qs: GenQuestion[] = [];
  if (aiEnabled()) {
    try {
      qs = await generatePageQuestionsAI(pg, needed, focus, stems, figureHints(materialId, [pageNo]));
    } catch (e) {
      console.warn('[walk-backfill] page generation failed, falling back to offline:', e);
    }
  }
  // Offline fallback keeps backfill working when no AI is configured — or when the
  // configured providers are unreachable/quota-exhausted right now.
  if (!qs.length) qs = generateOffline([pg]).questions;
  qs = qs.map((q) => ({ ...q, page: pageNo })).slice(0, needed);
  if (!qs.length) {
    recordWalkGenTry(materialId, pageNo, 'No questions could be made from this text.');
    throw new HttpError(503, 'Questions could not be made from this page yet. Please try again in a bit.');
  }
  const freshQs = qs.filter((q) => !retiredStems.some((stem) => jaccard(stem, q.stem) >= 0.82));
  if (!freshQs.length) {
    recordWalkGenTry(materialId, pageNo, 'Everything made repeated a question you took out.');
    const refreshed = getWalkthrough(deckId, materialId);
    return {
      ok: true,
      added: 0,
      page: refreshed?.pages.find((p) => p.page === pageNo) ?? page,
      message: 'Nothing new could be made without repeating a question you took out.',
    };
  }

  const before = maxQuestionId(materialId);
  storeGenerated(deckId, materialId, { concepts: [], cards: [], questions: freshQs });
  // Second-model review before the batch ships — the count below is what survived it.
  await critiqueMaterial(materialId, before);
  const added = (db.prepare('SELECT COUNT(*) AS n FROM questions WHERE material_id = ? AND id > ?').get(materialId, before) as { n: number }).n;
  recordWalkGenTry(materialId, pageNo, added ? `Made ${added} question${added === 1 ? '' : 's'}.` : 'The questions made already existed for this page.');
  const refreshed = getWalkthrough(deckId, materialId);
  const newPage = refreshed?.pages.find((p) => p.page === pageNo) ?? page;
  return {
    ok: true,
    added,
    page: newPage,
    message: added ? undefined : 'Those questions already existed, so nothing new was added.',
  };
}

/**
 * Optional alternate practice. Variants live outside the active page-check pool:
 * generating or answering them never changes a page's saved check or its question set.
 * Quotes must match the source; stem matching filters obvious repeats, not semantic duplicates.
 */
export async function generateWalkAlternatives(deckId: number, materialId: number, pageNo: number) {
  const { page } = walkPageOrThrow(deckId, materialId, pageNo);
  if (page.run_state) throw new HttpError(409, 'Finish or exit the saved page check before starting alternate practice.');
  const pg = db.prepare('SELECT page_no, text FROM pages WHERE material_id = ? AND page_no = ?').get(materialId, pageNo) as PageTextRow | undefined;
  if (!pg || pg.text.trim().length < WALK_LOW_TEXT_CHARS) throw new HttpError(400, 'This page has too little readable text to create alternate questions.');
  const list = () =>
    db
      .prepare("SELECT * FROM questions WHERE deck_id = ? AND material_id = ? AND source_page = ? AND status = 'walk_extra' AND times_seen = 0 ORDER BY id LIMIT 2")
      .all(deckId, materialId, pageNo) as QuestionRow[];
  const publicRows = (rows: QuestionRow[]) => rows.map((q) => ({ ...publicQuestion(q, null), source_page: pageNo }));
  const unused = list();
  if (unused.length) return { questions: publicRows(unused), message: null };

  const all = db.prepare('SELECT payload, status FROM questions WHERE material_id = ?').all(materialId) as { payload: string; status: string }[];
  const count = (db.prepare("SELECT COUNT(*) AS n FROM questions WHERE material_id = ? AND source_page = ? AND status = 'walk_extra'").get(materialId, pageNo) as { n: number }).n;
  if (count >= 12) return { questions: [], message: 'No unused alternate questions remain for this page. Use the regular page check instead.' };
  const stems = all
    .map((row) => {
      try {
        return (JSON.parse(row.payload) as QuestionPayload).stem;
      } catch {
        return '';
      }
    })
    .filter(Boolean);
  let generated: GenQuestion[] = [];
  if (aiEnabled()) {
    try {
      generated = await generatePageQuestionsAI(pg, 3, [], stems, figureHints(materialId, [pageNo]));
    } catch (e) {
      console.warn('[walk-alternatives] AI unavailable:', e);
    }
  }
  if (!generated.length) generated = generateOffline([pg]).questions;
  const prep = preparePages([pg]);
  const insert =
    db.prepare(`INSERT INTO questions(deck_id, material_id, concept_id, type, level, payload, source_page, source_quote, attribution, attribution_confidence, evidence_offset, difficulty, status)
    VALUES (?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'walk_extra')`);
  const beforeAlt = maxQuestionId(materialId);
  db.transaction(() => {
    // Another request may have generated questions while this one awaited the model.
    if (list().length) return;
    const latest = db.prepare('SELECT payload FROM questions WHERE material_id = ?').all(materialId) as { payload: string }[];
    const latestStems = latest
      .map((row) => {
        try {
          return (JSON.parse(row.payload) as QuestionPayload).stem;
        } catch {
          return '';
        }
      })
      .filter(Boolean);
    const currentCount = (db.prepare("SELECT COUNT(*) AS n FROM questions WHERE material_id = ? AND source_page = ? AND status = 'walk_extra'").get(materialId, pageNo) as { n: number }).n;
    let added = 0;
    if (currentCount >= 12) return;
    for (const q of generated) {
      const attr = q.quote ? findQuoteAttributionPrepared(prep, q.quote, pageNo) : null;
      if (!attr || attr.page !== pageNo || (attr.method !== 'exact' && attr.method !== 'exact_loose')) continue;
      const normalizedStem = q.stem.normalize('NFKC').toLocaleLowerCase().replace(/\s+/g, ' ').trim();
      if (!normalizedStem || latestStems.some((stem) => stem.normalize('NFKC').toLocaleLowerCase().replace(/\s+/g, ' ').trim() === normalizedStem || jaccard(stem, q.stem) >= 0.82)) continue;
      const { stem, options, answer, answers, accept, explanation, option_explanations } = q;
      insert.run(
        deckId,
        materialId,
        q.type,
        q.level,
        JSON.stringify({ stem, options, answer, answers, accept, explanation, option_explanations }),
        pageNo,
        q.quote,
        attr.method,
        attr.confidence,
        attr.offset,
        (q.level - 3) * 0.6,
      );
      latestStems.push(q.stem);
      if (++added >= Math.min(2, 12 - currentCount)) break;
    }
  })();
  await critiqueMaterial(materialId, beforeAlt); // review this batch before it ships
  const fresh = list();
  return { questions: publicRows(fresh), message: fresh.length ? null : 'No distinct, source-matched alternatives could be made. Try the regular page check instead.' };
}

/** Hub listing for the Walkthrough tab: every ready source with its walk standing. */
export function listWalkthroughs(deckId: number) {
  const mats = db.prepare("SELECT id, name, kind, page_count FROM materials WHERE deck_id = ? AND status = 'ready' ORDER BY id").all(deckId) as {
    id: number;
    name: string;
    kind: string;
    page_count: number | null;
  }[];
  const pageTextsStmt = db.prepare('SELECT page_no, text FROM pages WHERE material_id = ? ORDER BY page_no');
  const qPagesStmt = db.prepare("SELECT source_page, source_quote, concept_id FROM questions WHERE deck_id = ? AND material_id = ? AND status = 'active'");
  const conceptStmt = db.prepare('SELECT id, source_page FROM concepts WHERE material_id = ?');
  const progStmt = db.prepare('SELECT page_no, state, run_state, next_recheck_at, gen_tries FROM walk_progress WHERE material_id = ?');
  return mats.map((m) => {
    const pageTexts = pageTextsStmt.all(m.id) as PageTextRow[];
    const prep = preparePages(pageTexts);
    const pageNos = pageTexts.map((p) => p.page_no);
    const conceptPageById = new Map((conceptStmt.all(m.id) as { id: number; source_page: number | null }[]).map((c) => [c.id, c.source_page]));
    const union = new Set(pageNos);
    const counts = new Map<number, number>();
    let questions = 0;
    for (const r of qPagesStmt.all(deckId, m.id) as Pick<QuestionRow, 'source_page' | 'source_quote' | 'concept_id'>[]) {
      questions++;
      const pg = resolveQuestionPage(r, pageTexts, conceptPageById, prep).page;
      union.add(pg);
      counts.set(pg, (counts.get(pg) ?? 0) + 1);
    }
    const pages = [...union].sort((a, b) => a - b);
    const textCharsByPage = new Map(pageTexts.map((p) => [p.page_no, p.text.trim().length]));
    const prog = new Map((progStmt.all(m.id) as { page_no: number; state: string; run_state: string | null; next_recheck_at: string | null; gen_tries: number }[]).map((r) => [r.page_no, r]));
    const questionCount = (pg: number) => counts.get(pg) ?? 0;
    const isComplete = (pg: number) => {
      const st = prog.get(pg)?.state;
      return questionCount(pg) === 0 ? st === 'visited' || st === 'verified' : st === 'verified' && walkProofIsFresh(prog.get(pg)?.next_recheck_at);
    };
    const completePages = pages.filter(isComplete).length;
    return {
      material: m,
      totalPages: pages.length,
      questions,
      verified: pages.filter((pg) => questionCount(pg) > 0 && prog.get(pg)?.state === 'verified').length,
      readOnlyPages: pages.filter((pg) => questionCount(pg) === 0).length,
      readComplete: pages.filter((pg) => questionCount(pg) === 0 && (prog.get(pg)?.state === 'visited' || prog.get(pg)?.state === 'verified')).length,
      completePages,
      complete: pages.length > 0 && completePages === pages.length,
      inProgress: pages.filter((pg) => !!prog.get(pg)?.run_state).length,
      needsQuestions: pages.filter((pg) => {
        const c = walkCoverageFor(textCharsByPage.get(pg) ?? 0, counts.get(pg) ?? 0);
        return c === 'none' || c === 'few';
      }).length,
      lowTextPages: pages.filter((pg) => walkCoverageFor(textCharsByPage.get(pg) ?? 0, counts.get(pg) ?? 0) === 'low_text').length,
      recheckDue: pages.filter((pg) => questionCount(pg) > 0 && prog.get(pg)?.state === 'verified' && !walkProofIsFresh(prog.get(pg)?.next_recheck_at)).length,
      hardPages: pages.filter((pg) => {
        const c = walkCoverageFor(textCharsByPage.get(pg) ?? 0, counts.get(pg) ?? 0);
        return (c === 'none' || c === 'few') && (prog.get(pg)?.gen_tries ?? 0) >= 3;
      }).length,
      visited: pages.filter((pg) => questionCount(pg) > 0 && prog.get(pg)?.state === 'visited').length,
      shaky: pages.filter((pg) => questionCount(pg) > 0 && prog.get(pg)?.state === 'shaky').length,
      currentPage: pages.find((pg) => !isComplete(pg)) ?? pages[0] ?? null,
    };
  });
}
