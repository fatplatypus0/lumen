/**
 * Savant Mode — learn a chapter one subtopic at a time; you only move on when every learning point is right.
 * Design rationale (pretesting, mastery rounds, re-teach, confidence, interleaving, successive relearning):
 * see docs/savant-mode-research.md
 */
import { createEmptyCard } from 'ts-fsrs';
import { db } from './db.ts';
import { bg, jobClock, STALE_MS } from './bg.ts';
import { critiqueMaterial, maxQuestionId } from './critique.ts';
import { blockerMessage, topicBlockers, topicConceptIds } from './edges.ts';
import { aiEnabled } from './llm.ts';
import { getPages } from './ingest.ts';
import { grade, publicQuestion, reveal, type QuestionRow, type Response } from './study.ts';
import { DEFAULT_RELEARN_GAPS, relearnGapDays } from './memory.ts';
import { HttpError } from './pdf.ts';
import * as AI from './savant-ai.ts';
import { outlineOffline, prepOffline, variantsOffline } from './savant-offline.ts';
import type { GenQuestion, PageText, QType, QuestionPayload } from './types.ts';

// ---------------------------------------------------------------- rows
interface Course {
  id: number;
  deck_id: number;
  material_id: number;
  title: string;
  status: 'outlining' | 'review' | 'active' | 'finale' | 'done' | 'error';
  mode: null | 'finale' | 'finale-results' | 'fixup' | 'fixup-review' | 'relearn' | 'relearn-review';
  session_round: number;
  error: string | null;
  generator: string | null;
  relearn_stage: number;
  relearn_due: string | null;
  notes_doc_id: number | null;
  cards_added: number;
  teachback: string | null;
  created_at: string;
  started_at: string | null;
  completed_at: string | null;
}
interface Topic {
  id: number;
  course_id: number;
  idx: number;
  title: string;
  page_from: number | null;
  page_to: number | null;
  words: number;
  source: string;
  status: 'locked' | 'current' | 'mastered';
  phase: 'pretest' | 'lesson' | 'recall' | 'quiz' | 'review' | 'done';
  prep: 'none' | 'preparing' | 'ready' | 'error';
  prep_error: string | null;
  generator: string | null;
  model?: string | null;
  lesson: string | null;
  summary: string | null;
  tested_out: number;
  lesson_seen: number;
  round: number;
  recall_text: string | null;
  recall_feedback?: string | null;
  started_at: string | null;
  mastered_at: string | null;
  verified_at: string | null;
}
interface Point {
  id: number;
  topic_id: number;
  idx: number;
  label: string;
  text: string;
  importance: number;
  page: number | null;
  card_front: string | null;
  card_back: string | null;
  state: 'new' | 'missed' | 'ok';
  misses: number;
  corrects: number;
  shaky: number;
  reteach_level: number;
  reteach: string | null;
  generating: number;
  verified: number;
  hyper: number;
}
type Kind = 'pre' | 'quiz' | 'finale' | 'fixup' | 'relearn';
type RoundKind = 'quiz' | 'fixup' | 'relearn';
interface Item {
  id: number;
  course_id: number;
  topic_id: number | null;
  point_id: number;
  question_id: number;
  kind: Kind;
  round: number;
  seq: number;
  session: number;
  response: string | null;
  correct: number | null;
  score: number | null;
  feedback: string | null;
  confidence: 'sure' | 'unsure' | null;
  time_ms: number | null;
  answered_at: string | null;
}

const now = () => new Date().toISOString();
const DAY = 86_400_000;
/** Kept for display/back-compat; actual gaps come from relearnGapDays() (exam-anchored when the deck has an exam date). */
export const RELEARN_GAPS_DAYS = DEFAULT_RELEARN_GAPS;
const deckExamDate = (deckId: number) => (db.prepare('SELECT exam_date FROM decks WHERE id = ?').get(deckId) as { exam_date: string | null } | undefined)?.exam_date ?? null;
/** ISO due date for the next relearning session after `stage` completed sessions, or null when done. */
function nextRelearnDue(c: Course, stage: number): string | null {
  const gap = relearnGapDays(deckExamDate(c.deck_id), stage, Date.now());
  return gap === null ? null : new Date(Date.now() + gap * DAY).toISOString();
}
const shuffle = <T>(a: T[]) => {
  const r = [...a];
  for (let i = r.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [r[i], r[j]] = [r[j], r[i]];
  }
  return r;
};
const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));
/** Learning points per subtopic, from its length (→ 5–15 questions per round 1). */
// ~1 testable point per 55 words: dense textbook prose has a fact in almost every sentence
export const pointsTarget = (words: number) => clamp(Math.round(words / 55), 4, 15);

function getCourse(id: number): Course {
  const c = db.prepare('SELECT * FROM savant_courses WHERE id = ?').get(id) as Course | undefined;
  if (!c) throw new HttpError(404, 'Savant course not found');
  return c;
}
const getTopic = (id: number) => {
  const t = db.prepare('SELECT * FROM savant_topics WHERE id = ?').get(id) as Topic | undefined;
  if (!t) throw new HttpError(404, 'Subtopic not found');
  return t;
};
const topicsOf = (courseId: number) => db.prepare('SELECT * FROM savant_topics WHERE course_id = ? ORDER BY idx').all(courseId) as Topic[];
const pointsOf = (topicId: number) => db.prepare('SELECT * FROM savant_points WHERE topic_id = ? ORDER BY idx').all(topicId) as Point[];
const coursePoints = (courseId: number) => db.prepare('SELECT p.* FROM savant_points p JOIN savant_topics t ON t.id = p.topic_id WHERE t.course_id = ? ORDER BY t.idx, p.idx').all(courseId) as Point[];
const getPoint = (id: number) => db.prepare('SELECT * FROM savant_points WHERE id = ?').get(id) as Point;
const getQuestion = (id: number) => db.prepare('SELECT * FROM questions WHERE id = ?').get(id) as QuestionRow;
const pagesOf = (t: Topic) => JSON.parse(t.source) as PageText[];
const chapterPages = (courseId: number) => {
  const map = new Map<number, string>();
  for (const t of topicsOf(courseId)) for (const p of pagesOf(t)) map.set(p.page_no, (map.get(p.page_no) ? map.get(p.page_no) + '\n' : '') + p.text);
  return [...map.entries()].sort((a, b) => a[0] - b[0]).map(([page_no, text]) => ({ page_no, text }));
};
function itemsOf(courseId: number, kind: Kind, topicId: number | null, round?: number, session = 0): Item[] {
  const where = ['course_id = ?', 'kind = ?', topicId === null ? 'topic_id IS NULL' : 'topic_id = ?', 'session = ?'];
  const args: (number | string)[] = [courseId, kind];
  if (topicId !== null) args.push(topicId);
  args.push(session);
  if (round !== undefined) {
    where.push('round = ?');
    args.push(round);
  }
  return db.prepare(`SELECT * FROM savant_items WHERE ${where.join(' AND ')} ORDER BY round, seq, id`).all(...args) as Item[];
}
const sessionOf = (c: Course, kind: Kind) => (kind === 'relearn' ? c.relearn_stage : 0);

// ---------------------------------------------------------------- create + outline
export function createCourse(deckId: number, materialId: number, title: string): Course {
  const id = Number(db.prepare('INSERT INTO savant_courses(deck_id, material_id, title, outline_started) VALUES (?,?,?,?)').run(deckId, materialId, title, Date.now()).lastInsertRowid);
  void bg(runOutline(id));
  return getCourse(id);
}

const cleanPage = (text: string) =>
  text
    .split('\n')
    .filter((l) => !/^\s*(page\s+)?\d+\s*$/i.test(l))
    .join('\n')
    .trim();

class HandOff extends Error {}

async function waitForPages(materialId: number) {
  const deadline = Date.now() + 10 * 60_000;
  const clock = jobClock();
  while (Date.now() < deadline) {
    if (clock.expired()) throw new HandOff(); // serverless time limit: try again on a later request
    const m = db.prepare('SELECT status, error FROM materials WHERE id = ?').get(materialId) as { status: string; error: string | null } | undefined;
    if (!m) throw new Error('The file was deleted.');
    const n = (db.prepare('SELECT COUNT(*) AS n FROM pages WHERE material_id = ?').get(materialId) as { n: number }).n;
    if (!['pending', 'extracting'].includes(m.status) && n > 0) return;
    if (m.status === 'error' && n === 0) throw new Error(m.error ?? 'Could not read this file.');
    await new Promise((r) => setTimeout(r, 600));
  }
  throw new Error('Timed out waiting for the file to be read.');
}

async function runOutline(courseId: number) {
  try {
    const c = getCourse(courseId);
    await waitForPages(c.material_id);
    const pages = getPages(c.material_id)
      .map((p) => ({ page_no: p.page_no, text: cleanPage(p.text) }))
      .filter((p) => p.text.length > 0);
    if (pages.reduce((n, p) => n + p.text.length, 0) < 200) throw new Error('No selectable text found in these pages. Savant Mode needs a text-based PDF or pasted text.');
    let outline: { title: string; topics: AI.OutlineTopic[] } | null = null;
    let generator = 'offline';
    if (aiEnabled()) {
      // API only: if the AI can't outline the chapter, say so instead of quietly using the offline splitter
      try {
        outline = await AI.withRetry('outline', () => AI.outlineAI(c.title, pages));
        generator = 'ai';
      } catch (e) {
        throw new Error(`AI_FAIL: ${AI.aiFailMessage(e)}`, { cause: e });
      }
    }
    let topics = buildTopics(pages, (outline ?? outlineOffline(c.title, pages)).topics);
    if (topics.length === 0 && outline) topics = buildTopics(pages, outlineOffline(c.title, pages).topics);
    if (topics.length === 0) throw new Error('Could not find any teachable content in these pages.');
    db.transaction(() => {
      db.prepare('DELETE FROM savant_topics WHERE course_id = ?').run(courseId);
      const ins = db.prepare('INSERT INTO savant_topics(course_id, idx, title, page_from, page_to, words, source) VALUES (?,?,?,?,?,?,?)');
      topics.forEach((t, i) => ins.run(courseId, i, t.title, t.page_from, t.page_to, t.words, JSON.stringify(t.pages)));
      db.prepare("UPDATE savant_courses SET status = 'review', generator = ?, error = NULL WHERE id = ?").run(generator, courseId);
    })();
  } catch (e) {
    if (e instanceof HandOff) {
      db.prepare('UPDATE savant_courses SET outline_started = 0 WHERE id = ?').run(courseId);
      return;
    }
    console.error('[savant] outline failed', e);
    db.prepare("UPDATE savant_courses SET status = 'error', error = ? WHERE id = ?").run(e instanceof Error ? e.message : String(e), courseId);
  }
}

interface BuiltTopic {
  title: string;
  pages: PageText[];
  words: number;
  page_from: number;
  page_to: number;
}
const wordCount = (pages: PageText[]) => pages.reduce((n, p) => n + (p.text.match(/\S+/g)?.length ?? 0), 0);

/** Cut the chapter text at each subtopic's first words (falls back to page starts). */
export function buildTopics(pages: PageText[], outline: AI.OutlineTopic[]): BuiltTopic[] {
  let full = '';
  const starts: number[] = [];
  for (const p of pages) {
    starts.push(full.length);
    full += p.text + '\n';
  }
  const pageEnd = (pageNo: number) => {
    const i = pages.findIndex((p) => p.page_no === pageNo);
    return i < 0 ? full.length : starts[i] + pages[i].text.length + 1;
  };
  const find = (words: string, from: number) => {
    const ws = words.match(/[A-Za-z0-9]+/g)?.slice(0, 8);
    if (!ws || ws.length < 2) return -1;
    const re = new RegExp(ws.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('[^A-Za-z0-9]+'), 'gi');
    re.lastIndex = from;
    return re.exec(full)?.index ?? -1;
  };
  const found: { title: string; start: number; pageTo: number }[] = [];
  let prev = -1;
  for (const t of outline) {
    let pos = find(t.first_words || t.title, prev + 1);
    if (pos < 0) pos = find(t.title, prev + 1);
    if (pos < 0) {
      const i = pages.findIndex((p) => p.page_no === t.page_from);
      pos = i >= 0 ? Math.max(starts[i], prev + 1) : -1;
    }
    if (pos < 0 || pos <= prev || pos >= full.length) continue;
    found.push({ title: t.title.replace(/\s+/g, ' ').trim(), start: pos, pageTo: t.page_to });
    prev = pos;
  }
  const slice = (a: number, b: number): PageText[] => {
    const out: PageText[] = [];
    pages.forEach((p, i) => {
      const s = Math.max(a, starts[i]);
      const e = Math.min(b, starts[i] + p.text.length);
      if (e > s) {
        const text = full.slice(s, e).trim();
        if (text) out.push({ page_no: p.page_no, text });
      }
    });
    return out;
  };
  const built: BuiltTopic[] = [];
  found.forEach((f, i) => {
    const end = found[i + 1] ? found[i + 1].start : Math.max(f.start + 1, Math.min(full.length, pageEnd(f.pageTo)));
    const ps = slice(f.start, end);
    if (!ps.length) return;
    const t = { title: f.title, pages: ps, words: wordCount(ps), page_from: ps[0].page_no, page_to: ps[ps.length - 1].page_no };
    if (t.words < 40) {
      // too small to teach on its own: drop leading fragments, merge others into the previous subtopic
      const last = built[built.length - 1];
      if (!last) return;
      for (const p of t.pages) {
        const same = last.pages.find((x) => x.page_no === p.page_no);
        if (same) same.text += '\n' + p.text;
        else last.pages.push({ ...p });
      }
      last.words += t.words;
      last.page_to = Math.max(last.page_to, t.page_to);
      return;
    }
    built.push(t);
  });
  return built;
}

// ---------------------------------------------------------------- outline editing (status = review)
function assertReview(c: Course) {
  if (c.status !== 'review') throw new HttpError(409, 'The outline can only be changed before you start.');
}
export function renameTopic(topicId: number, title: string) {
  const t = getTopic(topicId);
  assertReview(getCourse(t.course_id));
  if (!title.trim()) throw new HttpError(400, 'Title is required');
  db.prepare('UPDATE savant_topics SET title = ? WHERE id = ?').run(title.trim().slice(0, 120), t.id);
}
export function mergeTopicWithNext(topicId: number) {
  const t = getTopic(topicId);
  assertReview(getCourse(t.course_id));
  const next = db.prepare('SELECT * FROM savant_topics WHERE course_id = ? AND idx > ? ORDER BY idx LIMIT 1').get(t.course_id, t.idx) as Topic | undefined;
  if (!next) throw new HttpError(400, 'This is the last subtopic.');
  const a = pagesOf(t);
  for (const p of pagesOf(next)) {
    const same = a.find((x) => x.page_no === p.page_no);
    if (same) same.text += '\n' + p.text;
    else a.push(p);
  }
  db.transaction(() => {
    db.prepare('UPDATE savant_topics SET source = ?, words = ?, page_to = ? WHERE id = ?').run(JSON.stringify(a), wordCount(a), Math.max(t.page_to ?? 0, next.page_to ?? 0), t.id);
    db.prepare('DELETE FROM savant_topics WHERE id = ?').run(next.id);
    reindex(t.course_id);
  })();
}
export function removeTopic(topicId: number) {
  const t = getTopic(topicId);
  assertReview(getCourse(t.course_id));
  if (topicsOf(t.course_id).length <= 1) throw new HttpError(400, 'A chapter needs at least one subtopic.');
  db.transaction(() => {
    db.prepare('DELETE FROM savant_topics WHERE id = ?').run(t.id);
    reindex(t.course_id);
  })();
}
function reindex(courseId: number) {
  topicsOf(courseId).forEach((t, i) => db.prepare('UPDATE savant_topics SET idx = ? WHERE id = ?').run(i, t.id));
}

export function startCourse(courseId: number) {
  const c = getCourse(courseId);
  assertReview(c);
  const ts = topicsOf(courseId);
  // Concept-graph gate: hold the first subtopic until its cross-chapter prerequisites are mastered.
  const held = topicBlockers(topicConceptIds(c.material_id, ts[0].page_from, ts[0].page_to));
  if (held.length) throw new HttpError(409, blockerMessage(held));
  db.transaction(() => {
    db.prepare("UPDATE savant_courses SET status = 'active', started_at = ? WHERE id = ?").run(now(), c.id);
    db.prepare("UPDATE savant_topics SET status = 'current', phase = 'pretest', started_at = ? WHERE id = ?").run(now(), ts[0].id);
  })();
  ensurePrepared(ts[0].id);
  if (ts[1]) ensurePrepared(ts[1].id);
}

// ---------------------------------------------------------------- preparing a subtopic (lesson, points, question variants)
const preparing = new Map<number, Promise<void>>();

export function ensurePrepared(topicId: number) {
  if (preparing.has(topicId)) return;
  const t = getTopic(topicId);
  if (t.prep === 'ready') return;
  db.prepare("UPDATE savant_topics SET prep = 'preparing', prep_error = NULL, prep_started = ? WHERE id = ?").run(Date.now(), topicId);
  const p = doPrepare(topicId)
    .catch((e) => {
      console.error('[savant] prepare failed', e);
      db.prepare("UPDATE savant_topics SET prep = 'error', prep_error = ? WHERE id = ?").run(e instanceof Error ? e.message : String(e), topicId);
    })
    .finally(() => preparing.delete(topicId));
  preparing.set(topicId, p);
  void bg(p);
}

function insertQuestion(c: Course, pointId: number, q: GenQuestion) {
  const { stem, options, answer, answers, accept, explanation, option_explanations } = q;
  return Number(
    db
      .prepare("INSERT INTO questions(deck_id, material_id, concept_id, type, level, payload, source_page, source_quote, difficulty, status, savant_point_id) VALUES (?,?,NULL,?,?,?,?,?,?,'savant',?)")
      .run(
        c.deck_id,
        c.material_id,
        q.type,
        q.level,
        JSON.stringify({ stem, options, answer, answers, accept, explanation, option_explanations }),
        q.page ?? null,
        q.quote ?? null,
        (q.level - 3) * 0.6,
        pointId,
      ).lastInsertRowid,
  );
}

async function doPrepare(topicId: number) {
  const t = getTopic(topicId);
  const c = getCourse(t.course_id);
  const all = topicsOf(c.id);
  const pages = pagesOf(t);
  const target = pointsTarget(t.words);
  let res: (AI.LessonResult & { questions: (GenQuestion & { point: number })[] }) | null = null;
  let generator = 'offline';

  if (aiEnabled()) {
    // API only: no silent offline fallback. Transient errors are retried; anything else is shown to the student.
    let L: AI.LessonResult;
    try {
      L = await AI.withRetry('lesson', () =>
        AI.lessonAI(
          {
            chapter: c.title,
            title: t.title,
            index: t.idx,
            total: all.length,
            before: all.filter((x) => x.idx < t.idx).map((x) => x.title),
            after: all.filter((x) => x.idx > t.idx).map((x) => x.title),
          },
          pages,
          target,
        ),
      );
    } catch (e) {
      throw new Error(`AI_FAIL: ${AI.aiFailMessage(e)}`, { cause: e });
    }
    const numbered = L.points.map((p, i) => ({ n: i + 1, text: p.text }));
    const ask = async (pts: typeof numbered) => {
      const batches: (typeof numbered)[] = [];
      for (let i = 0; i < pts.length; i += 8) batches.push(pts.slice(i, i + 8));
      let lastErr: unknown = null;
      const got = (
        await Promise.all(
          batches.map((bt) =>
            AI.withRetry('questions', () => AI.variantsAI(pages, bt, 3)).catch((e) => {
              lastErr = e;
              console.warn('[savant] questions batch failed', e instanceof Error ? e.message : e);
              return [] as (GenQuestion & { point: number })[];
            }),
          ),
        )
      ).flat();
      return { got, lastErr };
    };
    let { got: qs, lastErr } = await ask(numbered);
    let covered = new Set(qs.map((q) => q.point));
    const missing = numbered.filter((p) => !covered.has(p.n));
    if (missing.length && missing.length < numbered.length) {
      const again = await ask(missing); // one more go for the points that got no questions
      qs = qs.concat(again.got);
      covered = new Set(qs.map((q) => q.point));
    }
    if (covered.size < Math.ceil(L.points.length * 0.6)) {
      throw new Error(`AI_FAIL: The lesson was written, but the questions couldn’t be made${lastErr ? `: ${AI.aiFailMessage(lastErr)}` : '.'}`);
    }
    // keep only points that have at least one question (re-number)
    const keep = L.points.map((_, i) => covered.has(i + 1));
    const map = new Map<number, number>();
    let k = 0;
    keep.forEach((ok, i) => ok && map.set(i + 1, k++));
    res = {
      ...L,
      points: L.points.filter((_, i) => keep[i]),
      questions: qs.filter((q) => map.has(q.point)).map((q) => ({ ...q, point: map.get(q.point)! })),
    };
    generator = 'ai';
  }
  if (!res) res = prepOffline(t.title, pages, chapterPages(c.id), target);
  if (!res.points.length) throw new Error('EMPTY: There isn’t enough clear, testable content in this subtopic to build a quiz.');

  const r = res;
  const before = maxQuestionId(c.material_id);
  db.transaction(() => {
    db.prepare('DELETE FROM savant_points WHERE topic_id = ?').run(t.id);
    const insP = db.prepare('INSERT INTO savant_points(topic_id, idx, label, text, importance, page, card_front, card_back) VALUES (?,?,?,?,?,?,?,?)');
    const ids = r.points.map((p, i) => Number(insP.run(t.id, i, p.label, p.text, p.importance, p.page ?? null, p.front, p.back).lastInsertRowid));
    for (const q of r.questions) if (ids[q.point]) insertQuestion(c, ids[q.point], q);
  })();
  // Second-model review while the topic is still 'preparing': the round builder waits
  // for prep = ready, so a dropped question never reaches the student.
  await critiqueMaterial(c.material_id, before);
  db.prepare("UPDATE savant_topics SET lesson = ?, summary = ?, prep = 'ready', prep_error = NULL, generator = ?, model = ? WHERE id = ?").run(
    JSON.stringify(r.lesson),
    JSON.stringify(r.summary),
    generator,
    r.model,
    t.id,
  );
}

/** Keep at least one unseen question per point so a re-ask is always a NEW question. */
function ensureVariants(pointId: number) {
  const pt = getPoint(pointId);
  if (!pt || pt.generating) return;
  const unused = (
    db.prepare("SELECT COUNT(*) AS n FROM questions q WHERE q.savant_point_id = ? AND q.status = 'savant' AND NOT EXISTS (SELECT 1 FROM savant_items i WHERE i.question_id = q.id)").get(pointId) as {
      n: number;
    }
  ).n;
  if (unused >= 1) return;
  db.prepare('UPDATE savant_points SET generating = 1 WHERE id = ?').run(pointId);
  void bg(
    (async () => {
      try {
        const t = getTopic(pt.topic_id);
        const c = getCourse(t.course_id);
        const stems = (db.prepare("SELECT json_extract(payload,'$.stem') AS s FROM questions WHERE savant_point_id = ?").all(pointId) as { s: string }[]).map((r) => r.s);
        let qs: GenQuestion[] = [];
        if (aiEnabled()) {
          try {
            qs = (await AI.withRetry('top-up', () => AI.variantsAI(pagesOf(t), [{ n: 1, text: pt.text }], 3, stems))).map(({ point: _p, ...q }) => q);
          } catch (e) {
            console.warn('[savant] variant top-up failed', e instanceof Error ? e.message : e);
          }
        }
        // with AI configured, an existing question is reused rather than mixing in offline ones
        if (!qs.length && !aiEnabled()) qs = variantsOffline(chapterPages(c.id), pagesOf(t), pt.label, stems);
        const beforeV = maxQuestionId(c.material_id);
        db.transaction(() => qs.forEach((q) => insertQuestion(c, pointId, q)))();
        await critiqueMaterial(c.material_id, beforeV); // review before a round can pick these up
      } finally {
        db.prepare('UPDATE savant_points SET generating = 0 WHERE id = ?').run(pointId);
      }
    })(),
  );
}

// ---------------------------------------------------------------- choosing questions & building rounds
function pickQuestion(pointId: number, exclude: Set<number>, prefer?: QType[]): QuestionRow | null {
  const rows = db
    .prepare(
      `SELECT q.*, (SELECT COUNT(*) FROM savant_items i WHERE i.question_id = q.id) AS used,
              (SELECT MAX(i.id) FROM savant_items i WHERE i.question_id = q.id) AS last_item
       FROM questions q WHERE q.savant_point_id = ? AND q.status = 'savant'`,
    )
    .all(pointId) as (QuestionRow & { used: number; last_item: number | null })[];
  const lastType = (
    db.prepare('SELECT q.type FROM savant_items i JOIN questions q ON q.id = i.question_id WHERE i.point_id = ? ORDER BY i.id DESC LIMIT 1').get(pointId) as { type: QType } | undefined
  )?.type;
  const cands = rows.filter((q) => !exclude.has(q.id));
  if (!cands.length) return null;
  const score = (q: (typeof cands)[number]) => q.used * 1000 + (q.last_item ?? 0) / 1e6 + (q.type === lastType ? 20 : 0) + (prefer && !prefer.includes(q.type) ? 10 : 0) + Math.random();
  const best = cands.sort((a, b) => score(a) - score(b))[0];
  if (best.used > 0) ensureVariants(pointId);
  return best;
}

function insertItems(c: Course, kind: Kind, topicId: number | null, round: number, entries: { pointId: number; prefer?: QType[] }[]) {
  const exclude = new Set<number>();
  const ins = db.prepare('INSERT INTO savant_items(course_id, topic_id, point_id, question_id, kind, round, seq, session) VALUES (?,?,?,?,?,?,?,?)');
  let seq = 0;
  for (const e of entries) {
    const q = pickQuestion(e.pointId, exclude, e.prefer);
    if (!q) continue;
    exclude.add(q.id);
    ins.run(c.id, topicId, e.pointId, q.id, kind, round, seq++, sessionOf(c, kind));
  }
  return seq;
}

function createPretest(c: Course, t: Topic) {
  const pts = pointsOf(t.id);
  if (pts.length < 2) return;
  const n = pts.length >= 6 ? 3 : 2;
  const top = [...pts]
    .sort((a, b) => b.importance - a.importance || a.idx - b.idx)
    .slice(0, n)
    .sort((a, b) => a.idx - b.idx);
  insertItems(
    c,
    'pre',
    t.id,
    0,
    top.map((p) => ({ pointId: p.id, prefer: ['mc', 'tf'] as QType[] })),
  );
}

/** Earlier-subtopic retrieval (interleaving + cumulative review): shaky and previously missed points first. */
function reviewPointsFor(c: Course, t: Topic, n: number): Point[] {
  if (t.idx === 0) return [];
  const prev = coursePoints(c.id).filter((p) => topicsOf(c.id).some((x) => x.id === p.topic_id && x.idx < t.idx && x.status === 'mastered'));
  const weak = shuffle(prev.filter((p) => p.shaky || p.misses > 0)).sort((a, b) => b.shaky - a.shaky || b.misses - a.misses);
  const rest = shuffle(prev.filter((p) => !p.shaky && p.misses === 0));
  return [...weak, ...rest].slice(0, n);
}

function startRound(c: Course, kind: RoundKind, t: Topic | null) {
  const prevRound = kind === 'quiz' ? t!.round : c.session_round;
  const round = prevRound + 1;
  const session = sessionOf(c, kind);
  let main: Point[] = [];
  let review: Point[] = [];
  // Relearning sessions verify with *recall*, not recognition — short answers whenever possible.
  // Elsewhere, points missed 3+ times step down to recognition formats to rebuild from.
  const recog = (p: Point): QType[] | undefined => (kind === 'relearn' ? ['short'] : p.misses >= 3 ? ['mc', 'tf'] : undefined);

  if (prevRound === 0) {
    if (kind === 'quiz') {
      const pts = pointsOf(t!.id);
      main = [...pts];
      // fill to 5 questions with second questions on the most important points
      const byImp = [...pts].sort((a, b) => b.importance - a.importance || a.idx - b.idx);
      for (let i = 0; main.length < 5 && byImp.length && i < 20; i++) main.push(byImp[i % byImp.length]);
      main = main.slice(0, 15);
      review = reviewPointsFor(c, t!, 2);
    } else if (kind === 'fixup') {
      const wrong = itemsOf(c.id, 'finale', null).filter((i) => i.correct !== 1);
      main = [...new Set(wrong.map((i) => i.point_id))].map(getPoint);
    } else {
      const pts = coursePoints(c.id);
      const isWeak = (p: Point) => p.misses > 0 || p.shaky > 0 || p.hyper > 0; // hyper first: confident errors resurface
      const weak = [...pts.filter(isWeak)].sort((a, b) => b.hyper - a.hyper || b.misses - a.misses);
      const rest = shuffle(pts.filter((p) => !isWeak(p)));
      main = [...weak, ...rest].slice(0, Math.max(30, weak.length));
    }
  } else {
    const prev = itemsOf(c.id, kind, t?.id ?? null, prevRound, session);
    const ids = prev.filter((i) => i.correct !== 1 || (kind === 'quiz' && prevRound === 1 && i.confidence === 'unsure')).map((i) => i.point_id);
    main = [...new Set(ids)].map(getPoint);
  }

  // Order: spread repeats of the same point apart; interleave earlier-subtopic items through the round.
  const firsts: Point[] = [];
  const repeats: Point[] = [];
  const seen = new Set<number>();
  for (const p of main) {
    (seen.has(p.id) ? repeats : firsts).push(p);
    seen.add(p.id);
  }
  let order = kind === 'quiz' && prevRound === 0 ? [...firsts, ...shuffle(repeats)] : shuffle(firsts);
  if (review.length) {
    const out = [...order];
    review.forEach((r, i) => out.splice(Math.min(out.length, Math.round(((i + 1) * out.length) / (review.length + 1)) + i), 0, r));
    order = out;
  }
  const n = insertItems(
    c,
    kind,
    t?.id ?? null,
    round,
    order.map((p) => ({ pointId: p.id, prefer: recog(p) })),
  );
  if (kind === 'quiz') db.prepare('UPDATE savant_topics SET round = ? WHERE id = ?').run(round, t!.id);
  else db.prepare('UPDATE savant_courses SET session_round = ? WHERE id = ?').run(round, c.id);
  return n;
}

// ---------------------------------------------------------------- answering
const fmtResponse = (q: QuestionRow, p: QuestionPayload, r: Response | null) => {
  if (!r) return '';
  if (q.type === 'mc') return typeof r.choice === 'number' ? (p.options?.[r.choice] ?? '') : '';
  if (q.type === 'tf') return typeof r.answer === 'boolean' ? (r.answer ? 'True' : 'False') : '';
  if (q.type === 'multi')
    return (r.choices ?? [])
      .map((i) => p.options?.[i])
      .filter(Boolean)
      .join('; ');
  return typeof r.answer === 'string' ? r.answer : '';
};
const fmtAnswer = (q: QuestionRow, p: QuestionPayload) => {
  if (q.type === 'mc') return p.options?.[p.answer as number] ?? '';
  if (q.type === 'tf') return p.answer ? 'True' : 'False';
  if (q.type === 'multi') return (p.answers ?? []).map((i) => p.options?.[i]).join('; ');
  return String(p.answer ?? '');
};

export async function answerItem(itemId: number, body: { response?: Response; confidence?: string; timeMs?: number; giveUp?: boolean }) {
  const it = db.prepare('SELECT * FROM savant_items WHERE id = ?').get(itemId) as Item | undefined;
  if (!it) throw new HttpError(404, 'Question not found');
  if (it.answered_at) throw new HttpError(409, 'Already answered');
  const q = getQuestion(it.question_id);
  const p = JSON.parse(q.payload) as QuestionPayload;
  const g = body.giveUp ? { correct: false, score: 0, feedback: undefined as string | undefined } : await grade(q.type, p, body.response ?? {});
  const confidence = body.confidence === 'unsure' ? 'unsure' : body.giveUp ? 'unsure' : 'sure';
  const ts = now();
  let attemptId = 0;
  db.transaction(() => {
    db.prepare('UPDATE questions SET times_seen = times_seen + 1, times_correct = times_correct + ?, last_seen = ?, last_result = ? WHERE id = ?').run(g.correct ? 1 : 0, ts, g.correct ? 1 : 0, q.id);
    attemptId = Number(
      db
        .prepare('INSERT INTO attempts(question_id, deck_id, context, action, correct, score, response, time_ms) VALUES (?,?,?,?,?,?,?,?)')
        .run(q.id, q.deck_id, 'savant', body.giveUp ? 'giveup' : 'answer', g.correct ? 1 : 0, g.score, JSON.stringify(body.response ?? null), body.timeMs ?? null).lastInsertRowid,
    );
    db.prepare('UPDATE savant_items SET response = ?, correct = ?, score = ?, feedback = ?, confidence = ?, time_ms = ?, answered_at = ? WHERE id = ?').run(
      JSON.stringify(body.response ?? null),
      g.correct ? 1 : 0,
      g.score,
      g.feedback ?? null,
      confidence,
      body.timeMs ?? null,
      ts,
      it.id,
    );
    if (it.kind !== 'pre') {
      if (g.correct) db.prepare("UPDATE savant_points SET corrects = corrects + 1, state = 'ok', shaky = ? WHERE id = ?").run(confidence === 'unsure' ? 1 : 0, it.point_id);
      else db.prepare("UPDATE savant_points SET misses = misses + 1, state = 'missed' WHERE id = ?").run(it.point_id);
      // Hypercorrection: an error made while *sure* is the one most likely to resurface —
      // flag it so it gets an immediate re-teach and a guaranteed recall-format retest.
      if (!g.correct && confidence === 'sure' && !body.giveUp) db.prepare('UPDATE savant_points SET hyper = 1 WHERE id = ?').run(it.point_id);
      // Verified mastery: a correct answer in a later-day relearning session is the real signal
      // that the point stuck (same-day performance ≠ learning).
      if (g.correct && it.kind === 'relearn') {
        db.prepare('UPDATE savant_points SET verified = 1, hyper = 0 WHERE id = ?').run(it.point_id);
        const topicId = (db.prepare('SELECT topic_id FROM savant_points WHERE id = ?').get(it.point_id) as { topic_id: number }).topic_id;
        const open = db.prepare('SELECT COUNT(*) AS n FROM savant_points WHERE topic_id = ? AND verified = 0').get(topicId) as { n: number };
        if (!open.n) db.prepare('UPDATE savant_topics SET verified_at = COALESCE(verified_at, ?) WHERE id = ?').run(ts, topicId);
      }
    }
  })();
  if (!g.correct && it.kind !== 'pre') ensureVariants(it.point_id);

  const c = getCourse(it.course_id);
  let roundComplete = false;
  let roundPassed = false;
  if (it.kind === 'pre') {
    if (!itemsOf(c.id, 'pre', it.topic_id).some((i) => !i.answered_at)) db.prepare("UPDATE savant_topics SET phase = 'lesson' WHERE id = ? AND phase = 'pretest'").run(it.topic_id);
  } else if (it.kind === 'finale') {
    const open = itemsOf(c.id, 'finale', null).filter((i) => !i.answered_at).length;
    if (!open) db.prepare("UPDATE savant_courses SET mode = 'finale-results' WHERE id = ?").run(c.id);
    return { recorded: true, remaining: open };
  } else {
    const round = itemsOf(c.id, it.kind, it.topic_id, it.round, it.session);
    if (round.every((i) => i.answered_at)) {
      roundComplete = true;
      roundPassed = round.every((i) => i.correct === 1);
      evaluateRound(c, it.kind as RoundKind, it.topic_id ? getTopic(it.topic_id) : null, roundPassed);
    }
  }
  const pt = getPoint(it.point_id);
  return {
    attemptId,
    correct: g.correct,
    score: g.score,
    feedback: g.feedback,
    ...reveal(q, p),
    concept: null,
    confidence,
    confidentMiss: !g.correct && confidence === 'sure' && !body.giveUp,
    luckyGuess: g.correct && confidence === 'unsure',
    point: { id: pt.id, label: pt.label, text: pt.text, misses: pt.misses },
    roundComplete,
    roundPassed,
  };
}

function evaluateRound(c: Course, kind: RoundKind, t: Topic | null, passed: boolean) {
  if (kind === 'quiz') {
    if (!passed) db.prepare("UPDATE savant_topics SET phase = 'review' WHERE id = ?").run(t!.id);
    else {
      db.prepare("UPDATE savant_topics SET phase = 'done', status = 'mastered', mastered_at = ? WHERE id = ?").run(now(), t!.id);
      const next = topicsOf(c.id).find((x) => x.idx > t!.idx);
      if (next) ensurePrepared(next.id);
    }
  } else if (kind === 'fixup') {
    if (!passed) db.prepare("UPDATE savant_courses SET mode = 'fixup-review' WHERE id = ?").run(c.id);
    else finishCourse(c.id);
  } else {
    if (!passed) db.prepare("UPDATE savant_courses SET mode = 'relearn-review' WHERE id = ?").run(c.id);
    else {
      const stage = c.relearn_stage + 1;
      // Exam-anchored spacing (≈15% of time to exam) that keeps going until the exam;
      // without an exam date: expanding 1/3/7/14/30/60-day gaps.
      db.prepare('UPDATE savant_courses SET mode = NULL, session_round = 0, relearn_stage = ?, relearn_due = ? WHERE id = ?').run(stage, nextRelearnDue(c, stage), c.id);
    }
  }
}

// ---------------------------------------------------------------- finale & completion
function beginFinale(c: Course) {
  const pts = coursePoints(c.id);
  const total = pts.length;
  const n = total < 8 ? total : clamp(Math.ceil(total * 0.5), 8, 20);
  const weak = shuffle(pts.filter((p) => p.misses > 0 || p.shaky)).sort((a, b) => b.misses + b.shaky - (a.misses + a.shaky));
  const chosen = new Set<Point>(weak.slice(0, Math.ceil(n * 0.6)));
  // fill round-robin across subtopics so every subtopic is represented
  const byTopic = new Map<number, Point[]>();
  for (const p of shuffle(pts)) if (!chosen.has(p)) byTopic.set(p.topic_id, [...(byTopic.get(p.topic_id) ?? []), p]);
  const lists = [...byTopic.values()];
  for (let i = 0; chosen.size < n && lists.some((l) => l.length); i++) {
    const l = lists[i % lists.length];
    if (l.length) chosen.add(l.shift()!);
  }
  // interleave: alternate subtopics
  const groups = new Map<number, Point[]>();
  for (const p of chosen) groups.set(p.topic_id, [...(groups.get(p.topic_id) ?? []), p]);
  const order: Point[] = [];
  const gs = shuffle([...groups.values()]);
  while (gs.some((g) => g.length)) for (const g of gs) if (g.length) order.push(g.shift()!);
  db.prepare("UPDATE savant_courses SET status = 'finale', mode = 'finale', session_round = 0 WHERE id = ?").run(c.id);
  insertItems(
    getCourse(c.id),
    'finale',
    null,
    1,
    order.map((p) => ({ pointId: p.id })),
  );
  // Transfer: cross-subtopic integration questions, generated in the background and appended
  // to the finale while the student answers the first items (synchronous AI here would hang the UI).
  if (aiEnabled() && topicsOf(c.id).length >= 2) void bg(addIntegrationItems(c.id).catch((e) => console.warn('[savant] integration questions failed', e instanceof Error ? e.message : e)));
}

/** Generate 2–3 questions that each require combining points from two different subtopics. */
async function addIntegrationItems(courseId: number) {
  const c = getCourse(courseId);
  const pts = coursePoints(c.id).filter((p) => p.importance >= 2);
  const byTopic = new Map<number, Point[]>();
  for (const p of shuffle(pts)) byTopic.set(p.topic_id, [...(byTopic.get(p.topic_id) ?? []), p]);
  const topicIds = shuffle([...byTopic.keys()]);
  if (topicIds.length < 2) return;
  const pairs: { n: number; a: Point; b: Point }[] = [];
  for (let i = 0; pairs.length < 3 && i < 6; i++) {
    const ta = byTopic.get(topicIds[i % topicIds.length])!;
    const tb = byTopic.get(topicIds[(i + 1) % topicIds.length])!;
    if (ta.length && tb.length) pairs.push({ n: pairs.length + 1, a: ta[pairs.length % ta.length], b: tb[pairs.length % tb.length] });
  }
  if (!pairs.length) return;
  const qs = await AI.withRetry('integration', () =>
    AI.integrationAI(
      c.title,
      chapterPages(c.id),
      pairs.map((p) => ({ n: p.n, a: { label: p.a.label, text: p.a.text }, b: { label: p.b.label, text: p.b.text } })),
    ),
  );
  const beforeI = maxQuestionId(c.material_id);
  const placed: { qid: number; pointId: number }[] = [];
  db.transaction(() => {
    // Guard against the race where the finale finished while we were generating.
    const cur = getCourse(courseId);
    if (cur.status !== 'finale' || cur.mode !== 'finale') return;
    qs.slice(0, 3).forEach((q) => {
      const pair = pairs.find((p) => p.n === q.pair) ?? pairs[0];
      const { pair: _pair, ...gen } = q;
      placed.push({ qid: insertQuestion(cur, pair.a.id, gen), pointId: pair.a.id });
    });
  })();
  if (!placed.length) return;
  // Review before the finale items reference the questions; only survivors are attached.
  await critiqueMaterial(c.material_id, beforeI);
  const alive = new Set((db.prepare(`SELECT id FROM questions WHERE id IN (${placed.map(() => '?').join(',')})`).all(...placed.map((p) => p.qid)) as { id: number }[]).map((r) => r.id));
  db.transaction(() => {
    const cur = getCourse(courseId);
    if (cur.status !== 'finale' || cur.mode !== 'finale') {
      // The finale moved on during the review: don't leave orphaned questions behind.
      placed.forEach((p) => db.prepare('DELETE FROM questions WHERE id = ? AND NOT EXISTS (SELECT 1 FROM savant_items i WHERE i.question_id = questions.id)').run(p.qid));
      return;
    }
    const seq0 = (db.prepare("SELECT COALESCE(MAX(seq),0) AS m FROM savant_items WHERE course_id = ? AND kind = 'finale'").get(courseId) as { m: number }).m;
    const ins = db.prepare('INSERT INTO savant_items(course_id, topic_id, point_id, question_id, kind, round, seq, session) VALUES (?,NULL,?,?,?,1,?,0)');
    placed.filter((p) => alive.has(p.qid)).forEach(({ qid, pointId }, i) => ins.run(courseId, pointId, qid, 'finale', seq0 + 1 + i));
  })();
}

function finishCourse(courseId: number) {
  const c = getCourse(courseId);
  const ts = topicsOf(c.id);
  const pts = coursePoints(c.id);
  // Flashcards for EVERY learning point (they live on in the FSRS queue): same-day mastery
  // decays like anything else. Struggled points come due immediately, solid ones in 3 days.
  const withCards = pts.filter((p) => p.card_front && p.card_back);
  const existing = new Set((db.prepare('SELECT lower(front) AS f FROM cards WHERE deck_id = ?').all(c.deck_id) as { f: string }[]).map((r) => r.f));
  let added = 0;
  const insC = db.prepare('INSERT INTO cards(deck_id, material_id, front, back, source_page, fsrs, due, state) VALUES (?,?,?,?,?,?,?,0)');
  // chapter notes, made of each subtopic's summary + key terms
  let md = `# Chapter notes: ${c.title}\n\n_Made in Savant Mode · ${ts.length} subtopic${ts.length === 1 ? '' : 's'} mastered_\n\n`;
  ts.forEach((t, i) => {
    const sum = (t.summary ? JSON.parse(t.summary) : []) as string[];
    const lesson = (t.lesson ? JSON.parse(t.lesson) : null) as AI.Lesson | null;
    md += `## ${i + 1}. ${t.title.replace(/^\d+(\.\d+)*\s+/, '')}\n\n`;
    md += sum.map((s) => `- ${s}`).join('\n') + '\n\n';
    if (lesson?.key_terms?.length) md += `**Key terms:** ${lesson.key_terms.map((k) => `**${k.term}** — ${k.meaning}`).join(' · ')}\n\n`;
    if (t.page_from) md += `_Pages ${t.page_from}${t.page_to && t.page_to !== t.page_from ? `–${t.page_to}` : ''}_\n\n`;
  });
  db.transaction(() => {
    for (const p of withCards) {
      if (existing.has(p.card_front!.toLowerCase())) continue;
      const due = p.misses > 0 || p.shaky ? now() : new Date(Date.now() + 3 * DAY).toISOString();
      insC.run(c.deck_id, null, p.card_front, p.card_back, p.page, JSON.stringify(createEmptyCard(new Date())), due);
      added++;
    }
    const docId = Number(
      db
        .prepare("INSERT INTO docs(deck_id, material_id, kind, instructions, content, generator) VALUES (?,?,'summary','Savant Mode chapter notes',?,'savant')")
        .run(c.deck_id, c.material_id, md.trim()).lastInsertRowid,
    );
    // First relearning session is always the next day: it verifies that same-day mastery stuck.
    db.prepare("UPDATE savant_courses SET status = 'done', mode = NULL, session_round = 0, completed_at = ?, relearn_stage = 0, relearn_due = ?, notes_doc_id = ?, cards_added = ? WHERE id = ?").run(
      now(),
      new Date(Date.now() + DAY).toISOString(),
      docId,
      added,
      c.id,
    );
  })();
}

// ---------------------------------------------------------------- re-teach & explain
async function reteachFor(c: Course, pt: Point): Promise<string> {
  const cached = pt.reteach ? (JSON.parse(pt.reteach) as { level: number; md: string }) : null;
  if (cached && cached.level === pt.misses) return cached.md;
  const t = getTopic(pt.topic_id);
  const wrong = (db.prepare('SELECT * FROM savant_items WHERE point_id = ? AND correct = 0 AND kind != ? ORDER BY id DESC LIMIT 3').all(pt.id, 'pre') as Item[]).map((i) => {
    const q = getQuestion(i.question_id);
    const p = JSON.parse(q.payload) as QuestionPayload;
    return { stem: p.stem, answer: fmtResponse(q, p, i.response ? (JSON.parse(i.response) as Response) : null), correct: fmtAnswer(q, p), explanation: p.explanation, quote: q.source_quote };
  });
  let md = '';
  let aiNote = '';
  if (aiEnabled()) {
    try {
      md = await AI.withRetry('reteach', () => AI.reteachAI(pt.text, pagesOf(t), wrong));
    } catch (e) {
      console.warn('[savant] reteach failed', e instanceof Error ? e.message : e);
      aiNote = `_The AI couldn’t write a new explanation right now — ${AI.aiFailMessage(e)}_\n\n`;
    }
  }
  if (!md) {
    const w = wrong[0];
    md = `**The point:** ${pt.text}\n\n${w ? `Last time the question was _“${w.stem}”_ and the answer was **${w.correct}**${w.answer ? ` (you answered “${w.answer}”)` : ''}. ${w.explanation}\n\n` : ''}${
      w?.quote ? `> ${w.quote}\n\n` : ''
    }Read the source page once more, then say the point out loud in your own words before continuing.`;
    if (aiNote) return aiNote + md; // don't cache the fallback, so the next attempt tries the AI again
  }
  db.prepare('UPDATE savant_points SET reteach = ? WHERE id = ?').run(JSON.stringify({ level: pt.misses, md }), pt.id);
  return md;
}

export async function explainTopic(topicId: number, style: 'simpler' | 'example') {
  const t = getTopic(topicId);
  if (aiEnabled()) {
    try {
      return { markdown: await AI.withRetry('explain', () => AI.explainAI(style, t.title, pagesOf(t))), generator: 'ai' };
    } catch (e) {
      console.warn('[savant] explain failed', e instanceof Error ? e.message : e);
      throw new HttpError(503, AI.aiFailMessage(e));
    }
  }
  const text = pagesOf(t)
    .map((p) => p.text)
    .join('\n\n');
  return { markdown: `_No AI provider is available right now, so here is the original text for this subtopic:_\n\n${text}`, generator: 'offline' };
}

// ---------------------------------------------------------------- recall check
function parseFeedback(raw: string | null | undefined): AI.RecallFeedback | null {
  if (!raw) return null;
  try {
    return JSON.parse(raw) as AI.RecallFeedback;
  } catch {
    return null;
  }
}

/** AI looks for holes and misconceptions in the learner's brain dump (AI only: no offline guesswork). */
export async function checkRecall(topicId: number, textIn: unknown) {
  const t = getTopic(topicId);
  if (t.phase !== 'recall') throw new HttpError(409, 'This subtopic is past the recall step.');
  const text = String(textIn ?? '')
    .trim()
    .slice(0, 5000);
  if (text.split(/\s+/).filter(Boolean).length < 3) throw new HttpError(400, 'Write down a little more of what you remember first (a few words at least).');
  if (!aiEnabled()) throw new HttpError(503, 'Checking your recall needs an AI provider. Add one in Settings → AI providers, then try again.');
  const lesson = t.lesson ? (JSON.parse(t.lesson) as AI.Lesson) : null;
  let fb: AI.RecallFeedback;
  try {
    fb = await AI.withRetry('recall-check', () =>
      AI.recallCheckAI(
        { title: t.title, points: pointsOf(t.id).map((p) => ({ id: p.id, label: p.label, text: p.text })), summary: JSON.parse(t.summary ?? '[]'), keyTerms: lesson?.key_terms ?? [] },
        pagesOf(t),
        text,
      ),
    );
  } catch (e) {
    console.warn('[savant] recall check failed', e instanceof Error ? e.message : e);
    throw new HttpError(503, AI.aiFailMessage(e));
  }
  db.prepare('UPDATE savant_topics SET recall_text = ?, recall_feedback = ? WHERE id = ?').run(text, JSON.stringify(fb), t.id);
  return fb;
}

/**
 * Teach-back (generative learning): after finishing a chapter, the student explains the whole
 * chapter from memory; the AI grades it against every learning point. Points explained correctly
 * count as *verified* — but only when the explanation happens on a later day than mastery
 * (same-day performance is retrieval strength, not learning).
 */
export async function teachBack(courseId: number, textIn: unknown) {
  const c = getCourse(courseId);
  if (c.status !== 'done') throw new HttpError(409, 'Finish the chapter first, then teach it back.');
  const text = String(textIn ?? '')
    .trim()
    .slice(0, 12000);
  if (text.split(/\s+/).filter(Boolean).length < 10) throw new HttpError(400, 'Write a little more — explain the chapter as if to a classmate (a few sentences at least).');
  if (!aiEnabled()) throw new HttpError(503, 'Teach-back needs an AI provider. Add one in Settings → AI providers, then try again.');
  const pts = coursePoints(c.id);
  let fb: AI.RecallFeedback;
  try {
    fb = await AI.withRetry('teachback', () =>
      AI.teachbackAI({ title: c.title, points: pts.map((p) => ({ id: p.id, label: p.label, text: p.text })), summary: [], keyTerms: [] }, chapterPages(c.id), text),
    );
  } catch (e) {
    console.warn('[savant] teach-back failed', e instanceof Error ? e.message : e);
    throw new HttpError(503, AI.aiFailMessage(e));
  }
  const today = now().slice(0, 10);
  db.transaction(() => {
    db.prepare('UPDATE savant_courses SET teachback = ? WHERE id = ?').run(JSON.stringify(fb), c.id);
    const topics = new Map(topicsOf(c.id).map((t) => [t.id, t]));
    for (const p of fb.points) {
      if (p.status !== 'correct') continue;
      const topic = topics.get(pts.find((x) => x.id === p.pointId)?.topic_id ?? -1);
      // verified only when mastery happened on an earlier day than this explanation
      if (topic?.mastered_at && topic.mastered_at.slice(0, 10) < today) db.prepare('UPDATE savant_points SET verified = 1 WHERE id = ?').run(p.pointId);
    }
  })();
  return fb;
}

// ---------------------------------------------------------------- look back at finished steps
const PHASE_ORDER: Record<Topic['phase'], number> = { pretest: 0, lesson: 1, recall: 2, quiz: 3, review: 3, done: 4 };

/** Read-only replay of the steps a learner has already passed (Guess / Learn / Recall). Never unlocks a step ahead. */
export function topicReview(topicId: number) {
  const t = getTopic(topicId);
  if (t.status === 'locked') throw new HttpError(403, 'This subtopic is still locked.');
  const c = getCourse(t.course_id);
  if (c.mode === 'finale') throw new HttpError(409, 'Finish the chapter check first, then you can look back.');
  const reached = t.status === 'mastered' ? 4 : PHASE_ORDER[t.phase];
  // test-out in progress: the lesson stays closed until they've seen it (otherwise the test-out is pointless)
  const lessonOpen = t.status === 'mastered' || (reached >= 1 && !(t.tested_out && !t.lesson_seen));
  const guesses =
    reached >= 1
      ? itemsOf(c.id, 'pre', t.id)
          .filter((i) => i.answered_at)
          .map((i) => {
            const q = getQuestion(i.question_id);
            const p = JSON.parse(q.payload) as QuestionPayload;
            return {
              itemId: i.id,
              question: { ...publicQuestion(q, null), concept: null },
              response: i.response ? (JSON.parse(i.response) as Response) : null,
              reveal: { ...reveal(q, p), correct: i.correct === 1, score: i.score ?? 0, feedback: i.feedback ?? undefined, concept: null },
            };
          })
      : null;
  const recallOpen = reached >= 3 || (t.status === 'mastered' && !!t.summary);
  return {
    topicId: t.id,
    title: t.title,
    reached,
    testedOut: !!t.tested_out,
    guesses,
    lesson: lessonOpen && t.lesson ? JSON.parse(t.lesson) : null,
    page_from: t.page_from,
    page_to: t.page_to,
    model: t.model ?? null,
    recall: recallOpen ? { text: t.recall_text ?? '', feedback: parseFeedback(t.recall_feedback), summary: JSON.parse(t.summary ?? '[]') as string[] } : null,
  };
}

// ---------------------------------------------------------------- views
function itemView(c: Course, it: Item, current: Topic | null) {
  const q = getQuestion(it.question_id);
  const pt = getPoint(it.point_id);
  const origin = current && pt.topic_id !== current.id ? getTopic(pt.topic_id) : null;
  const pointTopic = origin ?? (it.topic_id ? null : getTopic(pt.topic_id));
  return {
    id: it.id,
    kind: it.kind,
    round: it.round,
    question: { ...publicQuestion(q, null), concept: null },
    point: { id: pt.id, label: pt.label, misses: pt.misses, page: pt.page },
    fromEarlier: origin ? origin.title : null,
    topicTitle: pointTopic?.title ?? null,
    hint: pt.misses >= 3 && it.kind !== 'finale' ? { page: q.source_page ?? pt.page, materialId: c.material_id } : null,
  };
}

function topicView(t: Topic) {
  const pts = pointsOf(t.id);
  return {
    id: t.id,
    idx: t.idx,
    title: t.title,
    status: t.status,
    phase: t.phase,
    prep: t.prep,
    words: t.words,
    page_from: t.page_from,
    page_to: t.page_to,
    questions: clamp(t.prep === 'ready' ? Math.max(5, pts.length) : Math.max(5, pointsTarget(t.words)), 5, 15),
    points: pts.length,
    pointsOk: pts.filter((p) => p.state === 'ok').length,
    round: t.round,
    tested_out: !!t.tested_out,
    lesson_seen: !!t.lesson_seen,
    verified: !!t.verified_at,
    pointsVerified: pts.filter((p) => p.verified).length,
  };
}

export function courseSummary(c: Course) {
  const ts = topicsOf(c.id);
  return {
    id: c.id,
    title: c.title,
    status: c.status,
    mode: c.mode,
    material_id: c.material_id,
    error: c.error,
    topics: ts.length,
    mastered: ts.filter((t) => t.status === 'mastered').length,
    current: ts.find((t) => t.status === 'current')?.title ?? null,
    relearn_stage: c.relearn_stage,
    relearn_due: c.relearn_due,
    relearn_is_due: c.status === 'done' && !!c.relearn_due && Date.parse(c.relearn_due) <= Date.now(),
    created_at: c.created_at,
    completed_at: c.completed_at,
  };
}

export function listCourses(deckId: number) {
  return (db.prepare('SELECT * FROM savant_courses WHERE deck_id = ? ORDER BY id DESC').all(deckId) as Course[]).map(courseSummary);
}
export const savantDue = (deckId: number) => listCourses(deckId).filter((c) => c.relearn_is_due).length;

/** Relearn-due counts for the whole library in one statement (the list endpoints walk
 * every deck; savantDue() per deck re-read every course each time). Same predicate as
 * courseSummary().relearn_is_due. */
export function savantDueByDeck(): Map<number, number> {
  const rows = db.prepare('SELECT deck_id, status, relearn_due FROM savant_courses').all() as { deck_id: number; status: string; relearn_due: string | null }[];
  const nowMs = Date.now();
  const out = new Map<number, number>();
  for (const r of rows) {
    if (r.status === 'done' && r.relearn_due && Date.parse(r.relearn_due) <= nowMs) out.set(r.deck_id, (out.get(r.deck_id) ?? 0) + 1);
  }
  return out;
}

function roundReviewStep(c: Course, kind: RoundKind, t: Topic | null) {
  const round = kind === 'quiz' ? t!.round : c.session_round;
  const items = itemsOf(c.id, kind, t?.id ?? null, round, sessionOf(c, kind));
  const missed = items
    .filter((i) => i.correct !== 1)
    .map((i) => {
      const q = getQuestion(i.question_id);
      const p = JSON.parse(q.payload) as QuestionPayload;
      const pt = getPoint(i.point_id);
      return {
        point: pt.text,
        label: pt.label,
        misses: pt.misses,
        stem: p.stem,
        yours: fmtResponse(q, p, i.response ? (JSON.parse(i.response) as Response) : null),
        answer: fmtAnswer(q, p),
        explanation: p.explanation,
        page: q.source_page,
      };
    });
  const unsure = kind === 'quiz' && round === 1 ? items.filter((i) => i.correct === 1 && i.confidence === 'unsure').length : 0;
  const toLesson = kind === 'quiz' && !!t!.tested_out && !t!.lesson_seen;
  return { kind: 'round-review' as const, mode: kind, round, total: items.length, correct: items.length - missed.length, missed, unsure, toLesson, materialId: c.material_id };
}

async function questionStep(c: Course, kind: RoundKind, t: Topic | null): Promise<unknown | null> {
  const session = sessionOf(c, kind);
  let round = kind === 'quiz' ? t!.round : c.session_round;
  if (round === 0) {
    startRound(c, kind, t);
    round = 1;
  }
  const items = itemsOf(c.id, kind, t?.id ?? null, round, session);
  const open = items.filter((i) => !i.answered_at);
  if (!open.length) {
    if (!items.length) {
      // nothing could be asked (no questions available) — treat as passed
      evaluateRound(getCourse(c.id), kind, t, true);
      return null;
    }
    evaluateRound(
      getCourse(c.id),
      kind,
      t,
      items.every((i) => i.correct === 1),
    );
    return null;
  }
  const it = open[0];
  const pt = getPoint(it.point_id);
  // Re-teach after repeated misses — or after a single *confident* miss (hypercorrection:
  // surprising feedback right now is when the correction sticks best).
  if ((pt.misses >= 2 || pt.hyper) && pt.reteach_level < pt.misses) {
    return { kind: 'reteach', pointId: pt.id, label: pt.label, point: pt.text, misses: pt.misses, markdown: await reteachFor(c, pt), materialId: c.material_id, page: pt.page };
  }
  const pts = t ? pointsOf(t.id) : [];
  return {
    kind: 'question',
    mode: kind,
    item: itemView(c, it, t),
    round,
    answered: items.length - open.length,
    total: items.length,
    points: pts.length,
    pointsOk: pts.filter((p) => p.state === 'ok').length,
  };
}

async function activeStep(c: Course): Promise<unknown | null> {
  const ts = topicsOf(c.id);
  const cur = ts.find((x) => x.status === 'current');
  if (!cur) {
    // the subtopic you just mastered waits on its celebration screen until you press "next"
    const last = [...ts].reverse().find((x) => x.status === 'mastered');
    if (last) return masteredStep(c, last, ts);
    beginFinale(c);
    return null;
  }
  if (cur.prep !== 'ready') {
    if (cur.prep === 'error')
      return {
        kind: 'prep-error',
        topicId: cur.id,
        message: (cur.prep_error ?? '').replace(/^(EMPTY|AI_FAIL): /, ''),
        empty: (cur.prep_error ?? '').startsWith('EMPTY'),
        ai: (cur.prep_error ?? '').startsWith('AI_FAIL'),
      };
    ensurePrepared(cur.id);
    return { kind: 'preparing', topicId: cur.id, title: cur.title };
  }
  const next = ts.find((x) => x.idx === cur.idx + 1);
  if (next && next.prep === 'none') ensurePrepared(next.id);

  switch (cur.phase) {
    case 'pretest': {
      let items = itemsOf(c.id, 'pre', cur.id);
      if (!items.length && !cur.tested_out) {
        createPretest(c, cur);
        items = itemsOf(c.id, 'pre', cur.id);
      }
      const open = items.find((i) => !i.answered_at);
      if (!open) {
        db.prepare("UPDATE savant_topics SET phase = 'lesson' WHERE id = ?").run(cur.id);
        return null;
      }
      return { kind: 'pretest', topicId: cur.id, item: itemView(c, open, cur), index: items.indexOf(open), total: items.length };
    }
    case 'lesson':
      return {
        kind: 'lesson',
        topicId: cur.id,
        title: cur.title,
        lesson: JSON.parse(cur.lesson ?? 'null'),
        page_from: cur.page_from,
        page_to: cur.page_to,
        materialId: c.material_id,
        testedOut: !!cur.tested_out,
        generator: cur.generator,
        model: cur.model ?? null,
      };
    case 'recall':
      return {
        kind: 'recall',
        topicId: cur.id,
        title: cur.title,
        summary: JSON.parse(cur.summary ?? '[]'),
        points: pointsOf(cur.id).map((p) => p.label),
        draft: cur.recall_text ?? '',
        feedback: parseFeedback(cur.recall_feedback),
        aiAvailable: aiEnabled(),
      };
    case 'quiz':
      return questionStep(c, 'quiz', cur);
    case 'review':
      return roundReviewStep(c, 'quiz', cur);
    case 'done':
      return masteredStep(c, cur, ts);
  }
}

function masteredStep(c: Course, t: Topic, ts: Topic[]) {
  const items = itemsOf(c.id, 'quiz', t.id);
  const r1 = items.filter((i) => i.round === 1);
  const next = ts.find((x) => x.idx > t.idx && x.status === 'locked');
  return {
    kind: 'mastered',
    topicId: t.id,
    title: t.title,
    rounds: t.round,
    firstTry: r1.length ? r1.filter((i) => i.correct === 1).length / r1.length : 1,
    answered: items.length,
    points: pointsOf(t.id).length,
    testedOut: !!t.tested_out && !t.lesson_seen,
    next: next ? { title: next.title, ready: next.prep === 'ready' } : null,
  };
}

function finaleSteps(c: Course) {
  const items = itemsOf(c.id, 'finale', null);
  if (c.mode === 'finale') {
    const open = items.filter((i) => !i.answered_at);
    if (!open.length) {
      db.prepare("UPDATE savant_courses SET mode = 'finale-results' WHERE id = ?").run(c.id);
      return null;
    }
    return { kind: 'finale-question', item: itemView(c, open[0], null), index: items.length - open.length, total: items.length };
  }
  // results
  const results = items.map((i) => {
    const q = getQuestion(i.question_id);
    const p = JSON.parse(q.payload) as QuestionPayload;
    const pt = getPoint(i.point_id);
    return {
      itemId: i.id,
      question: { ...publicQuestion(q, null), concept: null },
      response: i.response ? (JSON.parse(i.response) as Response) : null,
      reveal: { ...reveal(q, p), correct: i.correct === 1, score: i.score ?? 0, feedback: i.feedback ?? undefined, concept: null },
      topic: getTopic(pt.topic_id).title,
    };
  });
  const correct = results.filter((r) => r.reveal.correct).length;
  return { kind: 'finale-results', total: results.length, correct, results };
}

function doneStep(c: Course) {
  const ts = topicsOf(c.id);
  const pts = coursePoints(c.id);
  const quiz = db.prepare("SELECT correct, round FROM savant_items WHERE course_id = ? AND kind = 'quiz' AND answered_at IS NOT NULL").all(c.id) as { correct: number; round: number }[];
  const r1 = quiz.filter((q) => q.round === 1);
  const fin = itemsOf(c.id, 'finale', null);
  const examDate = deckExamDate(c.deck_id);
  return {
    kind: 'done',
    topics: ts.length,
    points: pts.length,
    answered: (db.prepare('SELECT COUNT(*) AS n FROM savant_items WHERE course_id = ? AND answered_at IS NOT NULL').get(c.id) as { n: number }).n,
    firstTry: r1.length ? r1.filter((q) => q.correct === 1).length / r1.length : null,
    finale: fin.length ? { correct: fin.filter((i) => i.correct === 1).length, total: fin.length } : null,
    struggled: pts
      .filter((p) => p.misses > 0)
      .sort((a, b) => b.misses - a.misses)
      .slice(0, 6)
      .map((p) => ({ label: p.label, misses: p.misses })),
    cardsAdded: c.cards_added,
    notesDocId: c.notes_doc_id,
    relearn: {
      stage: c.relearn_stage,
      // open-ended when an exam date drives the schedule; otherwise the fixed expanding ladder
      total: examDate ? null : RELEARN_GAPS_DAYS.length,
      openEnded: !!examDate,
      examDate,
      due: c.relearn_due,
      isDue: !!c.relearn_due && Date.parse(c.relearn_due) <= Date.now(),
    },
    verified: { points: pts.filter((p) => p.verified).length, total: pts.length, topics: ts.filter((t) => t.verified_at).length },
    teachback: c.teachback ? (JSON.parse(c.teachback) as unknown) : null,
    completed_at: c.completed_at,
  };
}

async function computeStep(c: Course): Promise<unknown | null> {
  switch (c.status) {
    case 'outlining':
      return { kind: 'outlining' };
    case 'error':
      return { kind: 'error', message: (c.error ?? '').replace(/^AI_FAIL: /, ''), ai: (c.error ?? '').startsWith('AI_FAIL') };
    case 'review':
      return { kind: 'outline' };
    case 'active':
      return activeStep(c);
    case 'finale':
      if (c.mode === 'finale' || c.mode === 'finale-results') return finaleSteps(c);
      if (c.mode === 'fixup') return questionStep(c, 'fixup', null);
      if (c.mode === 'fixup-review') return roundReviewStep(c, 'fixup', null);
      return finaleSteps(c);
    case 'done':
      if (c.mode === 'relearn') return questionStep(c, 'relearn', null);
      if (c.mode === 'relearn-review') return roundReviewStep(c, 'relearn', null);
      return doneStep(c);
  }
}

export async function courseView(courseId: number) {
  let step: unknown | null = null;
  for (let i = 0; i < 4 && step === null; i++) step = await computeStep(getCourse(courseId));
  const c = getCourse(courseId);
  const m = db.prepare('SELECT id, name, page_from, page_to, page_count, kind FROM materials WHERE id = ?').get(c.material_id);
  // session hygiene: the UI suggests a break once today's answer count gets high
  const answeredToday = (db.prepare("SELECT COUNT(*) AS n FROM savant_items WHERE course_id = ? AND answered_at IS NOT NULL AND date(answered_at) = date('now')").get(courseId) as { n: number }).n;
  const ts = topicsOf(c.id);
  const topics = ts.map((t) => ({
    ...topicView(t),
    // Locked subtopics show what's holding them (cross-chapter prereqs under the mastery gate).
    blockers: t.status === 'locked' ? topicBlockers(topicConceptIds(c.material_id, t.page_from, t.page_to)) : [],
  }));
  return { course: { ...courseSummary(c), generator: c.generator, material: m }, topics, step, answeredToday };
}

// ---------------------------------------------------------------- actions
export async function advance(courseId: number, action: string, body: { text?: string; pointId?: number } = {}) {
  const c = getCourse(courseId);
  const cur = topicsOf(c.id).find((t) => t.status === 'current') ?? null;
  const need = (cond: boolean, msg = 'That step isn’t available right now.') => {
    if (!cond) throw new HttpError(409, msg);
  };
  switch (action) {
    case 'start':
      startCourse(c.id);
      break;
    case 'test-out':
      need(!!cur && cur.phase === 'pretest');
      db.prepare("DELETE FROM savant_items WHERE topic_id = ? AND kind = 'pre' AND answered_at IS NULL").run(cur!.id);
      db.prepare("UPDATE savant_topics SET tested_out = 1, phase = 'quiz' WHERE id = ?").run(cur!.id);
      break;
    case 'lesson-done':
      need(!!cur && cur.phase === 'lesson');
      db.prepare("UPDATE savant_topics SET lesson_seen = 1, phase = 'recall' WHERE id = ?").run(cur!.id);
      break;
    case 'recall-done': {
      need(!!cur && cur.phase === 'recall');
      db.prepare("UPDATE savant_topics SET recall_text = ?, phase = 'quiz' WHERE id = ?").run((body.text ?? '').slice(0, 5000) || null, cur!.id);
      if (cur!.round > 0) startRound(getCourse(c.id), 'quiz', getTopic(cur!.id)); // back from a failed test-out
      break;
    }
    case 'next-round':
      if (c.status === 'active') {
        need(!!cur && cur.phase === 'review');
        if (cur!.tested_out && !cur!.lesson_seen) db.prepare("UPDATE savant_topics SET phase = 'lesson' WHERE id = ?").run(cur!.id);
        else {
          db.prepare("UPDATE savant_topics SET phase = 'quiz' WHERE id = ?").run(cur!.id);
          startRound(c, 'quiz', getTopic(cur!.id));
        }
      } else if (c.mode === 'fixup-review' || c.mode === 'relearn-review') {
        const kind = c.mode === 'fixup-review' ? 'fixup' : 'relearn';
        db.prepare('UPDATE savant_courses SET mode = ? WHERE id = ?').run(kind, c.id);
        startRound(getCourse(c.id), kind, null);
      } else need(false);
      break;
    case 'reteach-done': {
      const pt = getPoint(Number(body.pointId));
      need(!!pt);
      db.prepare('UPDATE savant_points SET reteach_level = misses WHERE id = ?').run(pt.id);
      break;
    }
    case 'next-topic': {
      need(c.status === 'active' && !cur);
      const next = topicsOf(c.id).find((t) => t.status === 'locked');
      if (next) {
        // Concept-graph gate: hold next→current until cross-chapter prerequisites are mastered.
        const held = topicBlockers(topicConceptIds(c.material_id, next.page_from, next.page_to));
        need(!held.length, blockerMessage(held));
        db.prepare("UPDATE savant_topics SET status = 'current', phase = 'pretest', started_at = ? WHERE id = ?").run(now(), next.id);
        ensurePrepared(next.id);
      } else beginFinale(c);
      break;
    }
    case 'fixup': {
      need(c.status === 'finale' && c.mode === 'finale-results');
      const wrong = itemsOf(c.id, 'finale', null).filter((i) => i.correct !== 1);
      if (!wrong.length) finishCourse(c.id);
      else {
        db.prepare("UPDATE savant_courses SET mode = 'fixup', session_round = 0 WHERE id = ?").run(c.id);
        startRound(getCourse(c.id), 'fixup', null);
      }
      break;
    }
    case 'start-relearn':
      need(c.status === 'done' && !c.mode && !!c.relearn_due, 'All review sessions are complete.');
      db.prepare("UPDATE savant_courses SET mode = 'relearn', session_round = 0 WHERE id = ?").run(c.id);
      db.prepare("DELETE FROM savant_items WHERE course_id = ? AND kind = 'relearn' AND session = ?").run(c.id, c.relearn_stage);
      startRound(getCourse(c.id), 'relearn', null);
      break;
    case 'retry-outline':
      need(c.status === 'error', 'This chapter is not in an error state.');
      db.prepare("UPDATE savant_courses SET status = 'outlining', error = NULL, outline_started = ? WHERE id = ?").run(Date.now(), c.id);
      void bg(runOutline(c.id));
      break;
    case 'regenerate': {
      // Rewrite the current subtopic's lesson + questions from scratch (its progress restarts; other subtopics are untouched).
      need(!!cur && cur.prep !== 'preparing', 'This subtopic is already being prepared.');
      const t = cur!;
      db.transaction(() => {
        db.prepare('DELETE FROM savant_items WHERE topic_id = ?').run(t.id);
        db.prepare('DELETE FROM questions WHERE savant_point_id IN (SELECT id FROM savant_points WHERE topic_id = ?)').run(t.id);
        db.prepare('DELETE FROM savant_points WHERE topic_id = ?').run(t.id);
        db.prepare(
          "UPDATE savant_topics SET prep = 'none', prep_error = NULL, phase = 'pretest', lesson = NULL, summary = NULL, lesson_seen = 0, tested_out = 0, round = 0, recall_text = NULL, recall_feedback = NULL, model = NULL WHERE id = ?",
        ).run(t.id);
      })();
      ensurePrepared(t.id);
      break;
    }
    case 'retry-prep':
      need(!!cur && cur.prep === 'error');
      db.prepare("UPDATE savant_topics SET prep = 'none' WHERE id = ?").run(cur!.id);
      ensurePrepared(cur!.id);
      break;
    case 'skip-empty':
      // only for a subtopic with nothing testable in it (e.g. a figure list) — not a way to skip learning
      need(!!cur && cur.prep === 'error' && (cur.prep_error ?? '').startsWith('EMPTY'));
      db.prepare("UPDATE savant_topics SET status = 'mastered', phase = 'done', mastered_at = ? WHERE id = ?").run(now(), cur!.id);
      break;
    default:
      throw new HttpError(400, `Unknown action: ${action}`);
  }
  return courseView(c.id);
}

export function deleteCourse(courseId: number) {
  const c = getCourse(courseId);
  db.prepare('DELETE FROM savant_courses WHERE id = ?').run(c.id);
  return { ok: true };
}

/** Boot: resume interrupted outline jobs; un-stick interrupted preparation. */
export function resumeSavant() {
  db.prepare("UPDATE savant_topics SET prep = 'none' WHERE prep = 'preparing'").run();
  db.prepare('UPDATE savant_points SET generating = 0 WHERE generating = 1').run();
  for (const r of db.prepare("SELECT id FROM savant_courses WHERE status = 'outlining'").all() as { id: number }[]) void runOutline(r.id);
}

/**
 * Serverless: un-stick work whose function was stopped by the time limit. Subtopics stuck in "preparing"
 * go back to "none" (the next course view prepares them again); outlines are restarted.
 */
let firstSweep = true;
export function resumeStaleSavant() {
  const stale = Date.now() - STALE_MS;
  const mine = [...preparing.keys()];
  db.prepare(`UPDATE savant_topics SET prep = 'none' WHERE prep = 'preparing' AND (prep_started IS NULL OR prep_started < ?)${mine.length ? ` AND id NOT IN (${mine.join(',')})` : ''}`).run(stale);
  if (firstSweep) {
    firstSweep = false; // a fresh instance: question top-ups flagged by a stopped one would block forever
    db.prepare('UPDATE savant_points SET generating = 0 WHERE generating = 1').run();
  }
  for (const r of db.prepare("SELECT id FROM savant_courses WHERE status = 'outlining' AND (outline_started IS NULL OR outline_started < ?)").all(stale) as { id: number }[]) {
    if (db.prepare("UPDATE savant_courses SET outline_started = ? WHERE id = ? AND status = 'outlining' AND (outline_started IS NULL OR outline_started < ?)").run(Date.now(), r.id, stale).changes)
      void bg(runOutline(r.id));
  }
}
