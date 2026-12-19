/** Walkthrough data: page grouping and progress persistence (server/study.ts). */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { db } from '../db.ts';
import {
  abandonWalkPage,
  finishWalkPage,
  generateWalkPageQuestions,
  getWalkthrough,
  listWalkthroughs,
  markWalkExplained,
  markWalkPageRead,
  resetWalkthrough,
  saveWalkPartial,
  saveWalkProgress,
  submitAnswer,
  walkRunContext,
} from '../study.ts';

let deckId: number;
let matId: number;

const insQuestion = (type: string, payload: object, page: number | null) =>
  Number(db.prepare('INSERT INTO questions(deck_id, material_id, type, level, payload, source_page) VALUES (?,?,?,?,?,?)').run(deckId, matId, type, 2, JSON.stringify(payload), page).lastInsertRowid);

beforeAll(() => {
  deckId = Number(db.prepare("INSERT INTO decks(title) VALUES ('Walk deck')").run().lastInsertRowid);
  matId = Number(db.prepare("INSERT INTO materials(deck_id, kind, name, page_count, status) VALUES (?, 'text', 'Notes', 3, 'ready')").run(deckId).lastInsertRowid);
  const insPage = db.prepare('INSERT INTO pages(material_id, page_no, text) VALUES (?,?,?)');
  insPage.run(matId, 1, 'Page one text.');
  insPage.run(matId, 2, 'Page two text.');
  insPage.run(matId, 3, 'Page three text.');
  insQuestion('mc', { stem: 'P1?', options: ['a', 'b'], answer: 0, explanation: 'x' }, 1);
  insQuestion('tf', { stem: 'P2?', answer: true, explanation: 'x' }, 2);
  insQuestion('mc', { stem: 'No page?', options: ['a', 'b'], answer: 1, explanation: 'x' }, null);
  insQuestion('mc', { stem: 'P2 again?', options: ['a', 'b'], answer: 0, explanation: 'x' }, 2);
});

afterAll(() => {
  db.prepare('DELETE FROM decks WHERE id = ?').run(deckId);
});

describe('getWalkthrough', () => {
  it('groups questions by page, with page-less questions on the first page', () => {
    const w = getWalkthrough(deckId, matId);
    expect(w).not.toBeNull();
    expect(w!.pages.map((p) => p.page)).toEqual([1, 2, 3]);
    expect(w!.pages.map((p) => p.questions)).toEqual([2, 2, 0]);
    expect(w!.questions).toHaveLength(4);
    expect(w!.pages.every((p) => p.state === null)).toBe(true);
  });

  it('never sends answers to the client', () => {
    const w = getWalkthrough(deckId, matId)!;
    for (const q of w.questions) {
      expect(q).not.toHaveProperty('answer');
      expect(q).not.toHaveProperty('accept');
    }
  });

  it('returns null for a material outside the deck', () => {
    expect(getWalkthrough(deckId + 999, matId)).toBeNull();
    expect(getWalkthrough(deckId, matId + 999)).toBeNull();
  });
});

describe('saveWalkProgress', () => {
  it('persists state and keeps `explained` once earned', () => {
    saveWalkProgress(matId, 1, 'verified', 2, 2, true);
    let w = getWalkthrough(deckId, matId)!;
    expect(w.pages[0]).toMatchObject({ state: 'verified', correct: 2, total: 2, explained: 1 });

    saveWalkProgress(matId, 1, 'verified', 2, 2);
    w = getWalkthrough(deckId, matId)!;
    expect(w.pages[0].explained).toBe(1);

    saveWalkProgress(matId, 2, 'shaky', 1, 2);
    w = getWalkthrough(deckId, matId)!;
    expect(w.pages[1]).toMatchObject({ state: 'shaky', correct: 1, total: 2, explained: 0 });
  });

  it('summarizes the hub standing: counts, current page, question total', () => {
    const hub = listWalkthroughs(deckId);
    expect(hub).toHaveLength(1);
    expect(hub[0].material.id).toBe(matId);
    expect(hub[0]).toMatchObject({ totalPages: 3, questions: 4, verified: 1, visited: 0, shaky: 1, currentPage: 2 });
  });
});

describe('batch 1: trustworthy progress', () => {
  let page2Ids: number[] = [];

  const insAttempt = (qid: number, correct: number, runId: string) =>
    db
      .prepare('INSERT INTO attempts(question_id, deck_id, context, action, correct, score, response, time_ms, delta) VALUES (?,?,?,?,?,?,?,?,?)')
      .run(qid, deckId, walkRunContext(matId, 2, runId), 'answer', correct, correct, '{}', 10, null);

  beforeAll(() => {
    db.prepare('DELETE FROM walk_progress WHERE material_id = ?').run(matId);
    db.prepare('DELETE FROM attempts WHERE deck_id = ?').run(deckId);
    page2Ids = (db.prepare('SELECT id FROM questions WHERE material_id = ? AND source_page = 2 ORDER BY id').all(matId) as { id: number }[]).map((r) => r.id);
    expect(page2Ids).toHaveLength(2);
  });

  it('stamps proof/attempt times and completes read-only pages when read', () => {
    saveWalkProgress(matId, 1, 'verified', 2, 2);
    const w = getWalkthrough(deckId, matId)!;
    expect(w.pages[0]).toMatchObject({ state: 'verified', read_only: false, complete: true });
    expect(w.pages[0].proved_at).toEqual(expect.any(String));
    expect(w.pages[0].last_attempt_at).toEqual(expect.any(String));

    expect(() => markWalkPageRead(deckId, matId, 1)).toThrow(/has questions/);
    const read = markWalkPageRead(deckId, matId, 3);
    expect(read.page).toMatchObject({ state: 'visited', read_only: true, complete: true, questions: 0 });

    const hub = listWalkthroughs(deckId)[0];
    expect(hub).toMatchObject({ totalPages: 3, verified: 1, readOnlyPages: 1, readComplete: 1, completePages: 2, complete: false });
  });

  it('saves and resumes a partial run, rejecting mismatched snapshots and pages', () => {
    const snapshot = {
      runId: 'batch1-run',
      page: 2,
      questionIds: page2Ids,
      idx: 0,
      response: { answer: true },
      reveal: null,
      correctIds: [],
      wrongIds: [],
    };
    const saved = saveWalkPartial(deckId, matId, 2, snapshot);
    expect(saved.page).toMatchObject({ state: null, in_progress: true, complete: false });
    expect(saved.page.run_state?.runId).toBe('batch1-run');

    const w = getWalkthrough(deckId, matId)!;
    expect(w.pages[1].run_state?.response).toEqual({ answer: true });
    expect(() => saveWalkPartial(deckId, matId, 2, { ...snapshot, questionIds: [...page2Ids].reverse() })).toThrow(/no longer matches/);
    expect(() => saveWalkPartial(deckId, matId, 99, snapshot)).toThrow(/not in this source/);
  });

  it('finishes a run from recorded attempts, not from a client tally', () => {
    insAttempt(page2Ids[0], 1, 'batch1-run');
    insAttempt(page2Ids[1], 0, 'batch1-run');
    expect(() => finishWalkPage(deckId, matId, 2, 'someone-elses-run')).toThrow(/newer run/);

    const fin = finishWalkPage(deckId, matId, 2, 'batch1-run');
    expect(fin.page).toMatchObject({ state: 'shaky', correct: 1, total: 2, proved_at: null, complete: false, in_progress: false });
    expect(fin.page.last_attempt_at).toEqual(expect.any(String));
    expect(fin.page.run_state).toBeNull();

    const explained = markWalkExplained(deckId, matId, 2);
    expect(explained.page).toMatchObject({ state: 'shaky', explained: 1, last_attempt_at: fin.page.last_attempt_at });
  });

  it('records a fresh proof time on a later verified run, then reset clears everything', () => {
    insAttempt(page2Ids[0], 1, 'batch1-run-2');
    insAttempt(page2Ids[1], 1, 'batch1-run-2');
    const fin = finishWalkPage(deckId, matId, 2, 'batch1-run-2');
    expect(fin.page).toMatchObject({ state: 'verified', correct: 2, total: 2, complete: true });
    expect(fin.page.proved_at).toEqual(expect.any(String));

    const hub = listWalkthroughs(deckId)[0];
    expect(hub).toMatchObject({ verified: 2, readComplete: 1, completePages: 3, complete: true });

    resetWalkthrough(deckId, matId);
    const w = getWalkthrough(deckId, matId)!;
    expect(w.pages.every((p) => p.state === null && !p.complete && !p.in_progress && p.proved_at === null)).toBe(true);
    expect(listWalkthroughs(deckId)[0]).toMatchObject({ verified: 0, readComplete: 0, completePages: 0, complete: false, inProgress: 0 });
  });
});

describe('batch 2: per-page coverage and backfill', () => {
  let deck2: number;
  let mat2: number;

  const insQ2 = (stem: string, page: number) =>
    Number(
      db
        .prepare('INSERT INTO questions(deck_id, material_id, type, level, payload, source_page) VALUES (?,?,?,?,?,?)')
        .run(deck2, mat2, 'mc', 2, JSON.stringify({ stem, options: ['a', 'b', 'c'], answer: 0, explanation: 'x' }), page).lastInsertRowid,
    );

  beforeAll(() => {
    deck2 = Number(db.prepare("INSERT INTO decks(title) VALUES ('Coverage deck')").run().lastInsertRowid);
    mat2 = Number(db.prepare("INSERT INTO materials(deck_id, kind, name, page_count, status) VALUES (?, 'text', 'Coverage notes', 4, 'ready')").run(deck2).lastInsertRowid);
    const insPage = db.prepare('INSERT INTO pages(material_id, page_no, text) VALUES (?,?,?)');
    const longSentence = 'The mitochondrion produces ATP through oxidative phosphorylation in the inner membrane. ';
    insPage.run(mat2, 1, longSentence.repeat(36)); // ~3.2k chars -> target 4
    insPage.run(
      mat2,
      2,
      [
        'Photosynthesis is the process by which green plants make food from sunlight water and carbon dioxide.',
        'Chlorophyll is the green pigment in plant leaves that absorbs light energy for photosynthesis.',
        'Mitochondria are organelles inside cells that release energy from food during respiration.',
        'Respiration is the process by which living cells release energy from glucose for all life processes.',
      ].join(' '),
    ); // ~450 chars -> target 2, no questions yet
    insPage.run(mat2, 3, 'Figure 2.1'); // low readable text
    insPage.run(mat2, 4, 'Cellular respiration takes place mainly in the mitochondria of the cell. '.repeat(26)); // ~2k chars -> target 3

    for (let i = 1; i <= 4; i++) insQ2(`Covered page question ${i}?`, 1);
    insQ2('Lonely question on page four?', 4);
  });

  afterAll(() => {
    db.prepare('DELETE FROM decks WHERE id = ?').run(deck2);
  });

  it('classifies coverage per page and counts hub gaps', () => {
    const w = getWalkthrough(deck2, mat2)!;
    expect(w.pages.map((p) => [p.page, p.coverage, p.target_questions])).toEqual([
      [1, 'covered', 4],
      [2, 'none', 2],
      [3, 'low_text', 0],
      [4, 'few', 3],
    ]);
    const hub = listWalkthroughs(deck2)[0];
    expect(hub).toMatchObject({ totalPages: 4, needsQuestions: 2, lowTextPages: 1 });
  });

  it('refuses low-text pages plainly and leaves covered pages alone', async () => {
    await expect(generateWalkPageQuestions(deck2, mat2, 3)).rejects.toThrow(/almost no readable text/);
    const covered = await generateWalkPageQuestions(deck2, mat2, 1);
    expect(covered.added).toBe(0);
    expect(covered.message).toMatch(/already has enough/);
  });

  it('backfills a none page with on-page questions (offline path)', async () => {
    const res = await generateWalkPageQuestions(deck2, mat2, 2);
    expect(res.added).toBeGreaterThanOrEqual(1);
    expect(res.page.questions).toBeGreaterThanOrEqual(2);
    expect(res.page.coverage).toBe('covered');
    const w = getWalkthrough(deck2, mat2)!;
    const page2qs = w.questions.filter((q) => q.source_page === 2);
    expect(page2qs.length).toBe(res.page.questions);
    const hub = listWalkthroughs(deck2)[0];
    expect(hub.needsQuestions).toBe(1); // only the "few" page remains
  });
});

describe('batch 4: closed-book runs (recall snapshot + abandon)', () => {
  let page2Ids: number[] = [];

  const insAttempt = (qid: number, correct: number, runId: string) =>
    db
      .prepare('INSERT INTO attempts(question_id, deck_id, context, action, correct, score, response, time_ms, delta) VALUES (?,?,?,?,?,?,?,?,?)')
      .run(qid, deckId, walkRunContext(matId, 2, runId), 'answer', correct, correct, '{}', 10, null);

  const attemptsForRun = (runId: string) => (db.prepare('SELECT COUNT(*) AS n FROM attempts WHERE deck_id = ? AND context = ?').get(deckId, walkRunContext(matId, 2, runId)) as { n: number }).n;

  const plainSnapshot = (runId: string) => ({ runId, page: 2, questionIds: page2Ids, idx: 0, response: null, reveal: null, correctIds: [], wrongIds: [] });

  beforeAll(() => {
    page2Ids = (db.prepare('SELECT id FROM questions WHERE material_id = ? AND source_page = 2 ORDER BY id').all(matId) as { id: number }[]).map((r) => r.id);
    expect(page2Ids).toHaveLength(2);
  });

  beforeEach(() => {
    db.prepare('DELETE FROM walk_progress WHERE material_id = ?').run(matId);
    db.prepare('DELETE FROM attempts WHERE deck_id = ?').run(deckId);
  });

  it('round-trips the from-memory recall text and its done flag', () => {
    const saved = saveWalkPartial(deckId, matId, 2, { ...plainSnapshot('b4-recall'), recall: 'the mitochondria', recallDone: true });
    expect(saved.page.run_state?.recall).toBe('the mitochondria');
    expect(saved.page.run_state?.recallDone).toBe(true);
    const w = getWalkthrough(deckId, matId)!;
    expect(w.pages[1].run_state?.recall).toBe('the mitochondria');
  });

  it('defaults recall for snapshots saved before it existed, and rejects oversized recall', () => {
    const saved = saveWalkPartial(deckId, matId, 2, plainSnapshot('b4-legacy'));
    expect(saved.page.run_state?.recall).toBeNull();
    expect(saved.page.run_state?.recallDone).toBe(false);
    expect(() => saveWalkPartial(deckId, matId, 2, { ...plainSnapshot('b4-huge'), recall: 'x'.repeat(2001), recallDone: true })).toThrow(/could not be read/);
  });

  it('abandoning a run deletes its attempts and snapshot so it can neither resume nor finish', () => {
    saveWalkPartial(deckId, matId, 2, plainSnapshot('b4-void'));
    insAttempt(page2Ids[0], 1, 'b4-void');
    expect(attemptsForRun('b4-void')).toBe(1);

    const res = abandonWalkPage(deckId, matId, 2, 'b4-void');
    expect(res.page.run_state).toBeNull();
    expect(res.page.in_progress).toBe(false);
    expect(attemptsForRun('b4-void')).toBe(0);
    expect(() => finishWalkPage(deckId, matId, 2, 'b4-void')).toThrow(/not been saved/);
  });

  it('abandoning a redo run keeps the page’s earlier verified standing', () => {
    insAttempt(page2Ids[0], 1, 'b4-keep');
    insAttempt(page2Ids[1], 1, 'b4-keep');
    const fin = finishWalkPage(deckId, matId, 2, 'b4-keep');
    expect(fin.page).toMatchObject({ state: 'verified', complete: true });
    const provedAt = fin.page.proved_at;

    saveWalkPartial(deckId, matId, 2, plainSnapshot('b4-peek'));
    insAttempt(page2Ids[0], 1, 'b4-peek');
    const res = abandonWalkPage(deckId, matId, 2, 'b4-peek');
    expect(res.page).toMatchObject({ state: 'verified', correct: 2, total: 2 });
    expect(res.page.proved_at).toBe(provedAt);
    expect(res.page.run_state).toBeNull();
  });

  it('records walk-run attempts under the run context, so partial saves line up', async () => {
    const qid = page2Ids[0]; // tf question, correct answer is true
    const r = await submitAnswer(qid, { action: 'answer', response: { answer: true }, context: walkRunContext(matId, 2, 'b4-ctx') });
    expect('correct' in r && r.correct).toBe(true);
    const row = db.prepare('SELECT context FROM attempts WHERE question_id = ? ORDER BY id DESC LIMIT 1').get(qid) as { context: string };
    expect(row.context).toBe(walkRunContext(matId, 2, 'b4-ctx'));
    const saved = saveWalkPartial(deckId, matId, 2, { ...plainSnapshot('b4-ctx'), idx: 1, correctIds: [qid] });
    expect(saved.page.run_state?.runId).toBe('b4-ctx');
  });

  it('refuses to abandon a different run than the one in progress', () => {
    saveWalkPartial(deckId, matId, 2, plainSnapshot('b4-real'));
    expect(() => abandonWalkPage(deckId, matId, 2, 'b4-other')).toThrow(/newer run/);
    const w = getWalkthrough(deckId, matId)!;
    expect(w.pages[1].run_state?.runId).toBe('b4-real');
  });
});
