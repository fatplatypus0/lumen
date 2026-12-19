import { beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from '../db.ts';
import { generateWalkAlternatives, getWalkthrough, saveWalkPartial, saveWalkProgress, submitAnswer } from '../study.ts';
import { generatePageQuestionsAI } from '../ai.ts';
import type { GenQuestion } from '../types.ts';

vi.mock('../llm.ts', async (original) => ({ ...(await original<typeof import('../llm.ts')>()), aiEnabled: () => true }));
vi.mock('../ai.ts', async (original) => ({ ...(await original<typeof import('../ai.ts')>()), generatePageQuestionsAI: vi.fn() }));
const generate = vi.mocked(generatePageQuestionsAI);
let deck: number;
let material: number;
const text =
  'Mitochondria produce ATP for the cell through respiration. Chloroplasts capture sunlight to support photosynthesis in plants. The nucleus contains genetic material that guides cellular activities.';
const originalStem = 'What does the nucleus contain?';
const makeQ = (stem: string, quote: string): GenQuestion => ({ type: 'tf', level: 2, stem, answer: true, explanation: 'See the source.', page: 1, quote });

beforeEach(() => {
  db.prepare('DELETE FROM decks').run();
  deck = Number(db.prepare("INSERT INTO decks(title) VALUES ('Depth')").run().lastInsertRowid);
  material = Number(db.prepare("INSERT INTO materials(deck_id, kind, name, page_count, status) VALUES (?, 'text', 'Notes', 1, 'ready')").run(deck).lastInsertRowid);
  db.prepare('INSERT INTO pages(material_id,page_no,text) VALUES (?,1,?)').run(material, text);
  db.prepare('INSERT INTO questions(deck_id,material_id,type,level,payload,source_page) VALUES (?,?,?,2,?,1)').run(
    deck,
    material,
    'tf',
    JSON.stringify({ stem: originalStem, answer: true, explanation: 'Genetic material.' }),
  );
  saveWalkProgress(material, 1, 'verified', 1, 1, true);
  generate.mockReset();
});

describe('alternate walkthrough practice', () => {
  it('only offers distinct questions with matching source quotes and leaves page checks untouched', async () => {
    generate.mockResolvedValue([
      makeQ(originalStem, 'The nucleus contains genetic material that guides cellular activities.'),
      makeQ('Does this invented sentence belong here?', 'Completely unsupported information here.'),
      makeQ('Do mitochondria produce ATP for the cell?', 'Mitochondria produce ATP for the cell through respiration.'),
      makeQ('Do chloroplasts capture sunlight in plants?', 'Chloroplasts capture sunlight to support photosynthesis in plants.'),
    ]);
    const before = getWalkthrough(deck, material)!;
    const result = await generateWalkAlternatives(deck, material, 1);
    expect(result.questions).toHaveLength(2);
    expect(result.questions.map((q) => q.stem)).not.toContain(originalStem);
    expect(result.questions[0]).not.toHaveProperty('answer');
    expect(result.questions[0]).not.toHaveProperty('source_quote');
    expect((await generateWalkAlternatives(deck, material, 1)).questions).toEqual(result.questions);
    expect(generate).toHaveBeenCalledTimes(1);
    await submitAnswer(result.questions[0].id, { action: 'answer', response: { answer: true }, context: 'walk-extra' });
    const after = getWalkthrough(deck, material)!;
    expect(after.questions).toEqual(before.questions);
    expect(after.pages).toEqual(before.pages);
    expect((await generateWalkAlternatives(deck, material, 1)).questions).toHaveLength(1);
  });

  it('honestly returns no questions when candidates are unsupported or duplicates', async () => {
    generate.mockResolvedValue([makeQ(originalStem, text), makeQ('Are volcanoes made from chocolate?', 'This quotation is fabricated.')]);
    const result = await generateWalkAlternatives(deck, material, 1);
    expect(result.questions).toEqual([]);
    expect(result.message).toMatch(/No distinct, source-matched alternatives/);
  });

  it('rejects low-text pages, missing sources and saved page runs', async () => {
    await expect(generateWalkAlternatives(deck + 1000, material, 1)).rejects.toThrow(/Source not found/);
    db.prepare('UPDATE pages SET text = ? WHERE material_id = ?').run('tiny', material);
    await expect(generateWalkAlternatives(deck, material, 1)).rejects.toThrow(/too little readable text/);
    db.prepare('UPDATE pages SET text = ? WHERE material_id = ?').run(text, material);
    const id = getWalkthrough(deck, material)!.questions[0].id;
    saveWalkPartial(deck, material, 1, {
      runId: 'saved-run',
      page: 1,
      questionIds: [id],
      idx: 0,
      response: null,
      reveal: null,
      correctIds: [],
      wrongIds: [],
      recall: null,
      recallDone: false,
      updatedAt: new Date().toISOString(),
    });
    await expect(generateWalkAlternatives(deck, material, 1)).rejects.toThrow(/saved page check/);
  });

  it('filters exact repeated non-Latin stems', async () => {
    db.prepare('UPDATE questions SET payload = ? WHERE material_id = ?').run(JSON.stringify({ stem: 'ይህ ምንድን ነው?', answer: true, explanation: 'x' }), material);
    generate.mockResolvedValue([makeQ('ይህ   ምንድን ነው?', 'Mitochondria produce ATP for the cell through respiration.')]);
    expect((await generateWalkAlternatives(deck, material, 1)).questions).toEqual([]);
  });

  it('stops at the per-page generation limit', async () => {
    const insert = db.prepare("INSERT INTO questions(deck_id,material_id,type,level,payload,source_page,status,times_seen) VALUES (?,?,'tf',2,?,1,'walk_extra',1)");
    for (let i = 0; i < 12; i++) insert.run(deck, material, JSON.stringify({ stem: `Older alternate question ${i}?`, answer: true, explanation: 'x' }));
    const result = await generateWalkAlternatives(deck, material, 1);
    expect(result.questions).toEqual([]);
    expect(result.message).toMatch(/No unused alternate questions remain/);
    expect(generate).not.toHaveBeenCalled();
  });

  it('deduplicates concurrent requests after generation', async () => {
    const resolvers: ((questions: GenQuestion[]) => void)[] = [];
    generate.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolvers.push(resolve);
        }),
    );
    const a = generateWalkAlternatives(deck, material, 1);
    const b = generateWalkAlternatives(deck, material, 1);
    expect(generate).toHaveBeenCalledTimes(2);
    const candidates = [makeQ('Do mitochondria produce ATP for the cell?', 'Mitochondria produce ATP for the cell through respiration.')];
    resolvers[1](candidates);
    const rb = await b;
    resolvers[0](candidates);
    const ra = await a;
    expect(ra.questions).toEqual(rb.questions);
    expect(ra.questions).toHaveLength(1);
    expect((db.prepare("SELECT COUNT(*) AS n FROM questions WHERE status = 'walk_extra'").get() as { n: number }).n).toBe(1);
  });
});
