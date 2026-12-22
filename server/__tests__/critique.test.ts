/**
 * Critique coverage: every generated batch faces the second-model review before it
 * ships — flag-and-drop with the quarter cap, watermark scoping, and hard guards so
 * answered or round-referenced questions are never deleted. Offline (no model) is a
 * no-op that touches nothing.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

// The reviewer only runs when a model is configured — force that on (per-test switchable)
// and script the verdicts instead of making real LLM calls.
const h = vi.hoisted(() => ({
  ai: true,
  critiqueAI: vi.fn(),
}));
vi.mock('../llm.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../llm.ts')>()),
  aiEnabled: () => h.ai,
}));
vi.mock('../ai.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../ai.ts')>()),
  critiqueAI: (...args: unknown[]) => h.critiqueAI(...args),
}));

import { critiqueMaterial, maxQuestionId } from '../critique.ts';
import { db } from '../db.ts';

let deckId = 0;
let matId = 0;

function seedQuestions(n: number, status: string = 'active'): number[] {
  const ins = db.prepare('INSERT INTO questions(deck_id, material_id, type, level, payload, status) VALUES (?,?,?,?,?,?)');
  const ids: number[] = [];
  for (let i = 0; i < n; i++) {
    ids.push(Number(ins.run(deckId, matId, 'mc', 2, JSON.stringify({ stem: `Seed question ${i}?`, options: ['a', 'b', 'c', 'd'], answer: 0 }), status).lastInsertRowid));
  }
  return ids;
}

function flagAll(ids: number[]) {
  h.critiqueAI.mockResolvedValue(ids.map((id) => ({ id, reason: 'ambiguous' })));
}

beforeEach(() => {
  h.ai = true;
  h.critiqueAI.mockReset();
  db.exec('DELETE FROM decks'); // cascades materials, questions, attempts, savant rows
  deckId = Number(db.prepare("INSERT INTO decks(title) VALUES ('Critique deck')").run().lastInsertRowid);
  matId = Number(db.prepare("INSERT INTO materials(deck_id, kind, name, page_count, status) VALUES (?, 'pdf', 'Notes.pdf', 3, 'ready')").run(deckId).lastInsertRowid);
});

describe('critiqueMaterial', () => {
  it('drops flagged questions up to the quarter cap, first-come', async () => {
    const ids = seedQuestions(8);
    const before = Math.min(...ids) - 1;
    flagAll(ids);

    await critiqueMaterial(matId, before);

    const alive = db.prepare('SELECT id FROM questions WHERE material_id = ? ORDER BY id').all(matId) as { id: number }[];
    expect(alive).toHaveLength(6); // floor(8 * 0.25) = 2 dropped
    expect(alive.map((r) => r.id)).toEqual(ids.slice(2)); // first-come order keeps the rest
    expect(h.critiqueAI).toHaveBeenCalledTimes(1);
  });

  it('never drops a question an answer already references', async () => {
    const ids = seedQuestions(8);
    const before = Math.min(...ids) - 1;
    db.prepare('INSERT INTO attempts(deck_id, question_id, action, correct) VALUES (?,?,?,?)').run(deckId, ids[0], 'answer', 0);
    // The model flags the answered id (which the review query never submits) plus every submitted one.
    h.critiqueAI.mockResolvedValue(ids.map((id) => ({ id, reason: 'giveaway' })));

    await critiqueMaterial(matId, before);

    const alive = (db.prepare('SELECT id FROM questions WHERE material_id = ? ORDER BY id').all(matId) as { id: number }[]).map((r) => r.id);
    expect(alive).toContain(ids[0]); // answered → untouched
    expect(alive).toHaveLength(7); // 8 − floor(7 submitted * 0.25) = 1 dropped
    expect(alive).not.toContain(ids[1]); // first submitted, first dropped
  });

  it('skips batches smaller than three without calling the model', async () => {
    const ids = seedQuestions(2);
    const before = Math.min(...ids) - 1;
    flagAll(ids);

    await critiqueMaterial(matId, before);

    expect(h.critiqueAI).not.toHaveBeenCalled();
    expect((db.prepare('SELECT COUNT(*) AS n FROM questions WHERE material_id = ?').get(matId) as { n: number }).n).toBe(2);
  });

  it('is a no-op without a configured model — nothing called, nothing deleted', async () => {
    h.ai = false;
    const ids = seedQuestions(8);
    const before = Math.min(...ids) - 1;
    flagAll(ids);

    await critiqueMaterial(matId, before);

    expect(h.critiqueAI).not.toHaveBeenCalled();
    expect((db.prepare('SELECT COUNT(*) AS n FROM questions WHERE material_id = ?').get(matId) as { n: number }).n).toBe(8);
  });

  it('incremental passes review new Savant questions but leave live round items alone', async () => {
    const ids = seedQuestions(8, 'savant');
    const before = Math.min(...ids) - 1;
    // Attach a round item to the first one: it has shipped into a live round.
    const courseId = Number(db.prepare('INSERT INTO savant_courses(deck_id, material_id, title) VALUES (?,?,?)').run(deckId, matId, 'Course').lastInsertRowid);
    const topicId = Number(db.prepare('INSERT INTO savant_topics(course_id, idx, title, source) VALUES (?,?,?,?)').run(courseId, 0, 'T1', '[]').lastInsertRowid);
    const pointId = Number(db.prepare('INSERT INTO savant_points(topic_id, idx, label, text) VALUES (?,?,?,?)').run(topicId, 0, 'P', 'text').lastInsertRowid);
    db.prepare('INSERT INTO savant_items(course_id, topic_id, point_id, question_id, kind) VALUES (?,?,?,?,?)').run(courseId, topicId, pointId, ids[0], 'quiz');
    flagAll(ids);

    await critiqueMaterial(matId, before);

    const alive = (db.prepare('SELECT id FROM questions WHERE material_id = ? ORDER BY id').all(matId) as { id: number }[]).map((r) => r.id);
    expect(alive).toContain(ids[0]); // referenced by a round item → never deleted
    expect(alive).toHaveLength(7); // 8 − floor(7 submitted * 0.25) = 1 dropped
    expect(alive).not.toContain(ids[1]);
  });

  it('full-material pass (sinceId 0) reviews non-Savant questions only, keeping the ≥8 bar', async () => {
    const normal = seedQuestions(8);
    seedQuestions(3, 'savant'); // live course content must not be swept up by an ingest pass
    flagAll([...normal, ...seedlessFlagTargets()]);

    await critiqueMaterial(matId); // null watermark = full-material pass

    const alive = db.prepare('SELECT id, status FROM questions WHERE material_id = ? ORDER BY id').all(matId) as { id: number; status: string | null }[];
    expect(alive).toHaveLength(9); // 11 total − floor(8 * 0.25) = 2 dropped from the 8 reviewed
    expect(alive.filter((r) => r.status === 'savant')).toHaveLength(3); // untouched
  });
});

/** The savant rows exist in the table but are outside the pass — flag them anyway to prove they're excluded. */
function seedlessFlagTargets(): number[] {
  return (db.prepare("SELECT id FROM questions WHERE material_id = ? AND status = 'savant'").all(matId) as { id: number }[]).map((r) => r.id);
}

describe('maxQuestionId', () => {
  it('is 0 for an empty material and the high-water mark afterwards', () => {
    expect(maxQuestionId(matId)).toBe(0);
    const ids = seedQuestions(3);
    expect(maxQuestionId(matId)).toBe(Math.max(...ids));
  });
});
