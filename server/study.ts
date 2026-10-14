import { fsrs, Rating, State, type Card, type Grade } from 'ts-fsrs';
import { db } from './db.ts';
import { aiEnabled } from './llm.ts';
import { gradeShortAI } from './ai.ts';
import { topUpQuestions } from './ingest.ts';
import { HttpError } from './pdf.ts';
import type { QuestionPayload, QType } from './types.ts';

// ---------------------------------------------------------------- helpers
const sigmoid = (x: number) => 1 / (1 + Math.exp(-x));
const minutesSince = (iso: string | null) => (iso ? (Date.now() - Date.parse(iso.endsWith('Z') || iso.includes('T') ? iso : iso + 'Z')) / 60000 : Infinity);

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
  difficulty: number;
  times_seen: number;
  times_correct: number;
  last_seen: string | null;
  last_result: number | null;
}
interface ConceptRow {
  id: number;
  name: string;
  theta: number;
  attempts: number;
  correct: number;
  importance: number;
}

export function publicQuestion(q: QuestionRow) {
  const p = JSON.parse(q.payload) as QuestionPayload;
  const concept = q.concept_id ? (db.prepare('SELECT name FROM concepts WHERE id = ?').get(q.concept_id) as { name: string } | undefined) : undefined;
  return {
    id: q.id,
    type: q.type,
    level: q.level,
    stem: p.stem,
    options: p.options,
    selectCount: q.type === 'multi' ? p.answers?.length : undefined,
    concept: concept?.name ?? null,
    concept_id: q.concept_id,
    material_id: q.material_id,
    times_seen: q.times_seen,
  };
}

// ---------------------------------------------------------------- scheduler
export interface DrillOptions {
  materialId?: number | null;
  mode?: 'all' | 'mistakes' | 'new';
  difficulty?: 'mixed' | 'easy' | 'medium' | 'hard';
  conceptId?: number | null;
  exclude?: number[];
  lastConceptId?: number | null;
}

export function nextQuestion(deckId: number, o: DrillOptions) {
  const where: string[] = ["q.deck_id = ?", "q.status = 'active'"];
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
  const all = db
    .prepare(
      `SELECT q.*, c.theta AS c_theta, c.attempts AS c_attempts, c.importance AS c_importance
       FROM questions q LEFT JOIN concepts c ON c.id = q.concept_id WHERE ${where.join(' AND ')}`,
    )
    .all(...args) as (QuestionRow & { c_theta: number | null; c_attempts: number | null; c_importance: number | null })[];

  const levelOk = (l: number) =>
    o.difficulty === 'easy' ? l <= 2 : o.difficulty === 'medium' ? l >= 2 && l <= 4 : o.difficulty === 'hard' ? l >= 3 : true;
  let pool = all.filter((q) => levelOk(q.level));
  if (!pool.length) pool = all;
  const exclude = new Set(o.exclude ?? []);
  const fresh = pool.filter((q) => !exclude.has(q.id));
  if (fresh.length) pool = fresh;

  const unseen = all.filter((q) => q.times_seen === 0).length;
  let toppingUp = false;
  if (o.mode !== 'mistakes' && all.length > 0 && unseen < 4) {
    toppingUp = topUpQuestions(deckId, o.materialId ?? null, o.conceptId ? [o.conceptId] : []);
  }

  if (!pool.length) return { question: null, stats: { total: all.length, unseen, toppingUp } };

  let best: (typeof pool)[number] | null = null;
  let bestScore = -Infinity;
  for (const q of pool) {
    const theta = q.c_theta ?? 0;
    const attempts = q.c_attempts ?? 0;
    const m = masteryOf(theta, attempts);
    const p = sigmoid(theta - q.difficulty);
    const mins = minutesSince(q.last_seen);
    let s = 0;
    s += (1 - m) * 1.2 * ((q.c_importance ?? 3) / 3); // weak concepts first
    if (q.times_seen === 0) s += 0.8; // coverage of new material
    if (q.last_result === 0 && mins > 3) s += 0.9; // retry recent mistakes after a gap
    s += 0.6 * (1 - Math.min(1, Math.abs(p - 0.75) * 2.5)); // desirable difficulty (~75% success)
    if (mins < 5) s -= 3;
    else if (mins < 60) s -= 1;
    else if (mins < 1440) s -= 0.3;
    if (o.lastConceptId && q.concept_id === o.lastConceptId) s -= 0.4; // interleave concepts
    s += Math.random() * 0.35;
    if (s > bestScore) {
      bestScore = s;
      best = q;
    }
  }
  return { question: best ? publicQuestion(best) : null, stats: { total: all.length, unseen, toppingUp } };
}

// ---------------------------------------------------------------- grading
export type Response = { choice?: number; answer?: boolean | string; choices?: number[] };

const normalize = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\b(the|a|an)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

function levenshtein(a: string, b: string) {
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

function shortMatches(response: string, answers: string[]) {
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

export async function grade(type: QType, p: QuestionPayload, r: Response): Promise<{ correct: boolean; score: number; feedback?: string }> {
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
      for (const g of got) want.has(g) ? tp++ : fp++;
      const score = Math.max(0, (tp - fp) / Math.max(1, want.size));
      const ok = tp === want.size && fp === 0;
      return { correct: ok, score: ok ? 1 : Math.round(score * 100) / 100 };
    }
    case 'short': {
      const resp = typeof r.answer === 'string' ? r.answer : '';
      const ref = String(p.answer ?? '');
      if (shortMatches(resp, [ref, ...(p.accept ?? [])])) return { correct: true, score: 1 };
      if (resp.trim().length >= 2 && aiEnabled()) {
        try {
          const g = await gradeShortAI(p.stem, ref, p.accept ?? [], resp);
          return { correct: g.correct, score: g.correct ? 1 : 0, feedback: g.feedback };
        } catch (e) {
          console.warn('[grade] AI grading failed', e instanceof Error ? e.message : e);
        }
      }
      return { correct: false, score: 0 };
    }
  }
}

// ---------------------------------------------------------------- submit
export async function submitAnswer(
  questionId: number,
  body: { action: 'answer' | 'skip' | 'giveup'; response?: Response; timeMs?: number; context?: string },
) {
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

  const attemptId = db.transaction(() => {
    db.prepare('UPDATE questions SET times_seen = times_seen + 1, times_correct = times_correct + ?, last_seen = ?, last_result = ?, difficulty = difficulty - ? WHERE id = ?').run(
      g.correct ? 1 : 0,
      now,
      g.correct ? 1 : 0,
      0.15 * (outcome - prob),
      q.id,
    );
    if (concept)
      db.prepare('UPDATE concepts SET theta = theta + ?, attempts = attempts + 1, correct = correct + ?, last_seen = ? WHERE id = ?').run(delta, g.correct ? 1 : 0, now, concept.id);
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

export function publicCard(c: CardRow) {
  const now = new Date();
  const preview = scheduler.repeat(parseCard(c.fsrs), now);
  return {
    id: c.id,
    front: c.front,
    back: c.back,
    material_id: c.material_id,
    source_page: c.source_page,
    enabled: !!c.enabled,
    due: c.due,
    stage: cardStage(c.state, c.stability),
    intervals: {
      again: fmtInterval(now, preview[Rating.Again].card.due),
      hard: fmtInterval(now, preview[Rating.Hard].card.due),
      good: fmtInterval(now, preview[Rating.Good].card.due),
      easy: fmtInterval(now, preview[Rating.Easy].card.due),
    },
  };
}

export function dueCards(deckId: number, materialId?: number | null, limit = 50) {
  const now = new Date().toISOString();
  const scope = materialId ? 'AND material_id = ?' : '';
  const args = materialId ? [deckId, materialId] : [deckId];
  const due = db
    .prepare(`SELECT * FROM cards WHERE deck_id = ? ${scope} AND enabled = 1 AND state != 0 AND due <= ? ORDER BY due LIMIT ?`)
    .all(...args, now, limit) as CardRow[];
  const fresh = db.prepare(`SELECT * FROM cards WHERE deck_id = ? ${scope} AND enabled = 1 AND state = 0 ORDER BY id LIMIT ?`).all(...args, Math.max(0, Math.min(20, limit - due.length))) as CardRow[];
  return [...due, ...fresh].map(publicCard);
}

export function allCards(deckId: number, materialId?: number | null) {
  const rows = (materialId
    ? db.prepare('SELECT * FROM cards WHERE deck_id = ? AND material_id = ? ORDER BY id').all(deckId, materialId)
    : db.prepare('SELECT * FROM cards WHERE deck_id = ? ORDER BY id').all(deckId)) as CardRow[];
  return rows.map(publicCard);
}

export function reviewCard(cardId: number, rating: number) {
  const c = db.prepare('SELECT * FROM cards WHERE id = ?').get(cardId) as CardRow | undefined;
  if (!c) throw new HttpError(404, 'Card not found');
  if (![1, 2, 3, 4].includes(rating)) throw new HttpError(400, 'Rating must be 1-4');
  const res = scheduler.next(parseCard(c.fsrs), new Date(), rating as Grade);
  const card = res.card;
  db.prepare('UPDATE cards SET fsrs = ?, due = ?, state = ?, stability = ?, reps = ? WHERE id = ?').run(
    JSON.stringify(card),
    card.due.toISOString(),
    card.state,
    card.stability,
    card.reps,
    c.id,
  );
  db.prepare('INSERT INTO card_reviews(card_id, deck_id, rating) VALUES (?,?,?)').run(c.id, c.deck_id, rating);
  return publicCard(db.prepare('SELECT * FROM cards WHERE id = ?').get(c.id) as CardRow);
}

// ---------------------------------------------------------------- practice tests
export function createTest(deckId: number, cfg: { count: number; types: QType[]; timeLimitMin: number | null; materialId?: number | null; difficulty?: string }) {
  const count = Math.min(100, Math.max(1, Math.round(cfg.count || 10)));
  const types = cfg.types?.length ? cfg.types : (['mc', 'tf', 'multi', 'short'] as QType[]);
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
  const qs = ids
    .map((qid) => db.prepare('SELECT * FROM questions WHERE id = ?').get(qid) as QuestionRow | undefined)
    .filter(Boolean) as QuestionRow[];
  return {
    id: t.id,
    deck_id: t.deck_id,
    config: JSON.parse(t.config),
    time_limit_sec: t.time_limit_sec,
    started_at: t.started_at.includes('T') ? t.started_at : t.started_at.replace(' ', 'T') + 'Z',
    submitted_at: t.submitted_at,
    score: t.score,
    questions: qs.map(publicQuestion),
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
    const out = r
      ? await submitAnswer(qid, { action: 'answer', response: r, context: 'test' })
      : await submitAnswer(qid, { action: 'giveup', context: 'test' });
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

// ---------------------------------------------------------------- stats
export function deckStats(deckId: number) {
  const concepts = db.prepare('SELECT id, name, summary, importance, theta, attempts, correct, material_id, source_page FROM concepts WHERE deck_id = ? ORDER BY importance DESC, id').all(deckId) as (ConceptRow & {
    summary: string | null;
    material_id: number | null;
    source_page: number | null;
  })[];
  const conceptOut = concepts.map((c) => {
    const m = masteryOf(c.theta, c.attempts);
    return { id: c.id, name: c.name, summary: c.summary, importance: c.importance, attempts: c.attempts, correct: c.correct, material_id: c.material_id, source_page: c.source_page, mastery: m, label: masteryLabel(m, c.attempts) };
  });
  const weight = conceptOut.reduce((n, c) => n + c.importance, 0) || 1;
  const overall = conceptOut.reduce((n, c) => n + c.mastery * c.importance, 0) / weight;
  const q = db.prepare("SELECT COUNT(*) AS total, SUM(times_seen > 0) AS seen FROM questions WHERE deck_id = ? AND status='active'").get(deckId) as { total: number; seen: number | null };
  const a = db
    .prepare("SELECT COUNT(*) AS n, SUM(correct) AS c FROM attempts WHERE deck_id = ? AND action != 'skip' AND created_at >= datetime('now','-7 days')")
    .get(deckId) as { n: number; c: number | null };
  const today = db.prepare("SELECT COUNT(*) AS n FROM attempts WHERE deck_id = ? AND action != 'skip' AND date(created_at) = date('now')").get(deckId) as { n: number };
  const now = new Date().toISOString();
  const cards = db
    .prepare("SELECT COUNT(*) AS total, SUM(enabled = 1 AND (state = 0 OR due <= ?)) AS due FROM cards WHERE deck_id = ?")
    .get(now, deckId) as { total: number; due: number | null };
  const days = (db
    .prepare(
      `SELECT DISTINCT d FROM (SELECT date(created_at) AS d FROM attempts WHERE deck_id = ? UNION SELECT date(created_at) FROM card_reviews WHERE deck_id = ?) ORDER BY d DESC LIMIT 400`,
    )
    .all(deckId, deckId) as { d: string }[]).map((r) => r.d);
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
  return {
    mastery: overall,
    concepts: conceptOut,
    questions: { total: q.total, seen: q.seen ?? 0 },
    week: { answered: a.n, accuracy: a.n ? (a.c ?? 0) / a.n : null },
    today: today.n,
    cards: { total: cards.total, due: cards.due ?? 0 },
    streak,
  };
}

export function questionHistory(deckId: number, limit = 200) {
  return (db
    .prepare(
      `SELECT a.id, a.question_id, a.action, a.correct, a.score, a.context, a.created_at, q.type, json_extract(q.payload,'$.stem') AS stem, q.material_id, q.source_page
       FROM attempts a JOIN questions q ON q.id = a.question_id WHERE a.deck_id = ? AND a.action != 'skip' ORDER BY a.id DESC LIMIT ?`,
    )
    .all(deckId, limit)) as unknown[];
}
