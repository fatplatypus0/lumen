/** Walkthrough data: page grouping and progress persistence (server/study.ts). */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { db } from '../db.ts';
import { jaccard } from '../store.ts';
import {
  abandonWalkPage,
  finishWalkPage,
  generateWalkPageQuestions,
  reportQuestion,
  getWalkthrough,
  listWalkthroughs,
  markWalkExplained,
  markWalkPageRead,
  resetWalkthrough,
  saveWalkPartial,
  finishWalkSynthesis,
  saveWalkProgress,
  startWalkSynthesis,
  submitAnswer,
  walkRunContext,
  walkSynthesisContext,
  WALK_RECHECK_LADDER_DAYS,
  WALK_SHAKY_RECHECK_DAYS,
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

describe('batch 5: spaced rechecks (proof expiry ladder)', () => {
  let page2Ids: number[] = [];
  const DAY = 86_400_000;

  const insAttempt = (qid: number, correct: number, runId: string) =>
    db
      .prepare('INSERT INTO attempts(question_id, deck_id, context, action, correct, score, response, time_ms, delta) VALUES (?,?,?,?,?,?,?,?,?)')
      .run(qid, deckId, walkRunContext(matId, 2, runId), 'answer', correct, correct, '{}', 10, null);

  const finishRun = (runId: string, corrects: boolean[]) => {
    page2Ids.forEach((qid, i) => insAttempt(qid, corrects[i] ? 1 : 0, runId));
    return finishWalkPage(deckId, matId, 2, runId).page;
  };

  const passesInDb = () => (db.prepare('SELECT proof_passes FROM walk_progress WHERE material_id = ? AND page_no = 2').get(matId) as { proof_passes: number }).proof_passes;
  const approxDaysFromNow = (iso: string | null, days: number) => {
    expect(iso).not.toBeNull();
    expect(Math.abs(Date.parse(iso!) - (Date.now() + days * DAY))).toBeLessThan(10_000);
  };

  beforeAll(() => {
    page2Ids = (db.prepare('SELECT id FROM questions WHERE material_id = ? AND source_page = 2 ORDER BY id').all(matId) as { id: number }[]).map((r) => r.id);
    expect(page2Ids).toHaveLength(2);
  });

  beforeEach(() => {
    db.prepare('DELETE FROM walk_progress WHERE material_id = ?').run(matId);
    db.prepare('DELETE FROM attempts WHERE deck_id = ?').run(deckId);
  });

  it('uses a widening ladder: 3d, then 7d', () => {
    expect(WALK_RECHECK_LADDER_DAYS).toEqual([3, 7, 14, 30]);
    const first = finishRun('b5-run-1', [true, true]);
    expect(first).toMatchObject({ state: 'verified', proof_fresh: true, complete: true });
    approxDaysFromNow(first.next_recheck_at, 3);
    expect(passesInDb()).toBe(1);

    const second = finishRun('b5-run-2', [true, true]);
    approxDaysFromNow(second.next_recheck_at, 7);
    expect(passesInDb()).toBe(2);
  });

  it('shaky finishes come back tomorrow and do not widen the ladder', () => {
    const shaky = finishRun('b5-shaky', [true, false]);
    expect(shaky.state).toBe('shaky');
    approxDaysFromNow(shaky.next_recheck_at, WALK_SHAKY_RECHECK_DAYS);
    expect(passesInDb()).toBe(0);

    const verified = finishRun('b5-after-shaky', [true, true]);
    approxDaysFromNow(verified.next_recheck_at, 3);
    expect(passesInDb()).toBe(1);
  });

  it('an expired proof stops counting complete and surfaces in the hub as due', () => {
    finishRun('b5-expire', [true, true]);
    saveWalkProgress(matId, 1, 'verified', 2, 2); // legacy-style row: no recheck date counts as fresh
    db.prepare("UPDATE walk_progress SET next_recheck_at = '2000-01-01T00:00:00.000Z' WHERE material_id = ? AND page_no = 2").run(matId);

    const w = getWalkthrough(deckId, matId)!;
    const p2 = w.pages.find((p) => p.page === 2)!;
    expect(p2).toMatchObject({ state: 'verified', proof_fresh: false, complete: false });
    expect(w.pages.find((p) => p.page === 1)).toMatchObject({ proof_fresh: true, complete: true });

    const hub = listWalkthroughs(deckId)[0];
    expect(hub.recheckDue).toBe(1);
    expect(hub.verified).toBe(2);
    expect(hub.completePages).toBe(1); // only page 1; page 3 unread, page 2 overdue
    expect(hub.complete).toBe(false);
    expect(hub.currentPage).toBe(2);
  });

  it('abandoning an overdue recheck keeps the page due (date untouched)', () => {
    finishRun('b5-due', [true, true]);
    db.prepare("UPDATE walk_progress SET next_recheck_at = '2000-01-01T00:00:00.000Z' WHERE material_id = ? AND page_no = 2").run(matId);
    saveWalkPartial(deckId, matId, 2, {
      runId: 'b5-peek',
      page: 2,
      questionIds: page2Ids,
      idx: 0,
      response: null,
      reveal: null,
      correctIds: [],
      wrongIds: [],
    });
    const res = abandonWalkPage(deckId, matId, 2, 'b5-peek');
    expect(res.page).toMatchObject({ state: 'verified', proof_fresh: false, complete: false });
    expect(res.page.next_recheck_at).toBe('2000-01-01T00:00:00.000Z');
  });
});

describe('batch 6: synthesis runs and targeted remediation', () => {
  const DAY = 86_400_000;

  const responseFor = (qid: number, correct: boolean) => {
    const row = db.prepare('SELECT type, payload FROM questions WHERE id = ?').get(qid) as { type: string; payload: string };
    const p = JSON.parse(row.payload) as { answer: number | boolean; options?: string[] };
    if (row.type === 'tf') return { answer: correct ? (p.answer as boolean) : !(p.answer as boolean) };
    const opts = p.options?.length ?? 2;
    const right = p.answer as number;
    return { choice: correct ? right : (right + 1) % opts };
  };

  const answerAll = async (runId: string, ids: number[], wrongIds: number[] = []) => {
    for (const id of ids) await submitAnswer(id, { action: 'answer', response: responseFor(id, !wrongIds.includes(id)), context: walkSynthesisContext(matId, runId) });
  };

  const verifyPages12 = () => {
    saveWalkProgress(matId, 1, 'verified', 2, 2);
    saveWalkProgress(matId, 2, 'verified', 2, 2);
  };

  const pageIds = (page: number) => (db.prepare('SELECT id FROM questions WHERE material_id = ? AND source_page = ? ORDER BY id').all(matId, page) as { id: number }[]).map((r) => r.id);

  beforeEach(() => {
    db.prepare('DELETE FROM walk_progress WHERE material_id = ?').run(matId);
    db.prepare('DELETE FROM attempts WHERE deck_id = ?').run(deckId);
  });

  it('refuses to start without enough verified questions', () => {
    expect(() => startWalkSynthesis(deckId, matId)).toThrow(/Verify a few pages/);
  });

  it('starts from verified pages only, with a fresh run id each time', () => {
    verifyPages12();
    const a = startWalkSynthesis(deckId, matId);
    const b = startWalkSynthesis(deckId, matId);
    expect(a.runId).not.toBe(b.runId);
    const eligible = getWalkthrough(deckId, matId)!
      .questions.filter((q) => q.source_page === 1 || q.source_page === 2)
      .map((q) => q.id);
    expect(new Set(a.questionIds)).toEqual(new Set(eligible));
  });

  it('scores a clean run without touching page standings', async () => {
    verifyPages12();
    const { runId, questionIds } = startWalkSynthesis(deckId, matId);
    await answerAll(runId, questionIds);
    const fin = finishWalkSynthesis(deckId, matId, runId, questionIds);
    expect(fin).toMatchObject({ total: questionIds.length, correct: questionIds.length, weakPages: [] });
    expect(fin.perPage.every((p) => !p.downgraded)).toBe(true);
    const w = getWalkthrough(deckId, matId)!;
    expect(w.pages.find((p) => p.page === 2)?.state).toBe('verified');
  });

  it('downgrades pages whose synthesis questions mostly failed, due back tomorrow', async () => {
    verifyPages12();
    const { runId, questionIds } = startWalkSynthesis(deckId, matId);
    const page2 = pageIds(2);
    await answerAll(runId, questionIds, page2);
    const fin = finishWalkSynthesis(deckId, matId, runId, questionIds);
    expect(fin.weakPages).toEqual([2]);
    expect(new Set(fin.wrongIds)).toEqual(new Set(page2));
    expect(fin.perPage.find((p) => p.page === 2)).toMatchObject({ correct: 0, total: 2, downgraded: true });
    expect(fin.perPage.find((p) => p.page === 1)?.downgraded).toBe(false);

    const row = db.prepare('SELECT state, next_recheck_at, proof_passes FROM walk_progress WHERE material_id = ? AND page_no = 2').get(matId) as {
      state: string;
      next_recheck_at: string;
      proof_passes: number;
    };
    expect(row.state).toBe('shaky');
    expect(Math.abs(Date.parse(row.next_recheck_at) - (Date.now() + DAY))).toBeLessThan(10_000);
    expect(row.proof_passes).toBe(0); // history preserved, ladder untouched
    expect(getWalkthrough(deckId, matId)!.pages.find((p) => p.page === 1)?.state).toBe('verified');
  });

  it('rejects finishes with unsaved answers or questions outside the run', async () => {
    verifyPages12();
    const { runId, questionIds } = startWalkSynthesis(deckId, matId);
    expect(() => finishWalkSynthesis(deckId, matId, runId, questionIds)).toThrow(/not been saved/);
    const strayId = insQuestion('mc', { stem: 'B6 stray?', options: ['a', 'b'], answer: 0, explanation: 'x' }, 3);
    try {
      expect(() => finishWalkSynthesis(deckId, matId, runId, [...questionIds, strayId])).toThrow(/not part of this synthesis/);
    } finally {
      db.prepare('DELETE FROM questions WHERE id = ?').run(strayId);
    }
  });

  it('prefers bridge questions whose concept spans pages', () => {
    verifyPages12();
    const extra: number[] = [];
    for (let i = 0; i < 8; i++) {
      extra.push(insQuestion('mc', { stem: `B6 filler p1 ${i}?`, options: ['a', 'b'], answer: 0, explanation: 'x' }, 1));
      extra.push(insQuestion('mc', { stem: `B6 filler p2 ${i}?`, options: ['a', 'b'], answer: 0, explanation: 'x' }, 2));
    }
    const conceptId = Number(db.prepare('INSERT INTO concepts(deck_id, material_id, name, source_page) VALUES (?,?,?,1)').run(deckId, matId, 'Bridge concept').lastInsertRowid);
    const bridgeA = extra[0];
    const bridgeB = extra[1];
    db.prepare('UPDATE questions SET concept_id = ? WHERE id IN (?,?)').run(conceptId, bridgeA, bridgeB);
    try {
      const { questionIds } = startWalkSynthesis(deckId, matId);
      expect(questionIds).toHaveLength(10);
      expect(questionIds).toContain(bridgeA);
      expect(questionIds).toContain(bridgeB);
    } finally {
      db.prepare('DELETE FROM questions WHERE id IN (' + extra.map(() => '?').join(',') + ')').run(...extra);
      db.prepare('DELETE FROM concepts WHERE id = ?').run(conceptId);
    }
  });
});

describe('batch 7: question quality controls & hard pages', () => {
  let deck7: number;
  let mat7: number;

  const insQ7 = (type: string, payload: object, page: number | null) =>
    Number(db.prepare('INSERT INTO questions(deck_id, material_id, type, level, payload, source_page) VALUES (?,?,?,?,?,?)').run(deck7, mat7, type, 2, JSON.stringify(payload), page).lastInsertRowid);

  const pageRow = (page: number) => getWalkthrough(deck7, mat7)!.pages.find((p) => p.page === page)!;

  beforeAll(() => {
    deck7 = Number(db.prepare("INSERT INTO decks(title) VALUES ('Quality deck')").run().lastInsertRowid);
    mat7 = Number(db.prepare("INSERT INTO materials(deck_id, kind, name, page_count, status) VALUES (?, 'text', 'Hard Pages', 3, 'ready')").run(deck7).lastInsertRowid);
    const insPage = db.prepare('INSERT INTO pages(material_id, page_no, text) VALUES (?,?,?)');
    insPage.run(
      mat7,
      1,
      'Photosynthesis is the process by which plants convert sunlight water and carbon dioxide into glucose and oxygen. Chlorophyll is the green pigment that absorbs light in chloroplasts. Respiration releases energy from glucose inside mitochondria in all cells.',
    );
    insPage.run(mat7, 2, Array.from({ length: 60 }, (_, i) => String(10 + i)).join(' '));
    insPage.run(mat7, 3, 'Tiny.');
  });

  afterAll(() => {
    db.prepare('DELETE FROM decks WHERE id = ?').run(deck7);
  });

  it('reporting a question retires it with the reason kept, and the walk no longer shows it', () => {
    const qid = insQ7('mc', { stem: 'B7 bad question?', options: ['a', 'b'], answer: 0, explanation: 'x' }, 3);
    reportQuestion(qid, 'the answer is wrong');
    const row = db.prepare('SELECT status, report_reason FROM questions WHERE id = ?').get(qid) as { status: string; report_reason: string };
    expect(row).toEqual({ status: 'retired', report_reason: 'the answer is wrong' });
    const w = getWalkthrough(deck7, mat7)!;
    expect(w.questions.find((q) => q.id === qid)).toBeUndefined();
  });

  it('a successful backfill records the try and its outcome', async () => {
    const res = await generateWalkPageQuestions(deck7, mat7, 1);
    expect(res.added).toBeGreaterThan(0);
    const p1 = pageRow(1);
    expect(p1.gen_tries).toBe(1);
    expect(p1.gen_last_note).toMatch(/Made \d+ questions?\./);
    expect(p1.gen_last_at).toEqual(expect.any(String));
  });

  it('a page that yields no questions records the failure instead of failing silently', async () => {
    await expect(generateWalkPageQuestions(deck7, mat7, 2)).rejects.toThrow(/could not be made/);
    const p2 = pageRow(2);
    expect(p2.gen_tries).toBe(1);
    expect(p2.gen_last_note).toBe('No questions could be made from this text.');
    expect(p2.state).toBeNull(); // the bookkeeping row must not count as read
    expect(p2.complete).toBe(false);
  });

  it('backfill never remakes a question the user took out', async () => {
    const before = getWalkthrough(deck7, mat7)!.questions.filter((q) => q.source_page === 1);
    expect(before.length).toBeGreaterThan(0);
    const stems = before.map((q) => q.stem);
    for (const q of before) reportQuestion(q.id, 'took out in test');
    await generateWalkPageQuestions(deck7, mat7, 1);
    const after = getWalkthrough(deck7, mat7)!.questions.filter((q) => q.source_page === 1);
    for (const q of after) for (const stem of stems) expect(jaccard(stem, q.stem)).toBeLessThan(0.82);
    expect(pageRow(1).gen_tries).toBeGreaterThanOrEqual(2);
  });

  it('the hub counts pages that keep resisting generation as hard pages', () => {
    db.prepare(
      `INSERT INTO walk_progress(material_id, page_no, state, correct, total, explained, gen_tries, gen_last_at, gen_last_note, updated_at)
       VALUES (?, 2, 'in_progress', 0, 0, 0, 3, '2026-01-01T00:00:00.000Z', 'No questions could be made from this text.', '2026-01-01T00:00:00.000Z')
       ON CONFLICT(material_id, page_no) DO UPDATE SET gen_tries = 3`,
    ).run(mat7);
    const hub = listWalkthroughs(deck7)[0];
    expect(hub.hardPages).toBe(1);
  });
});

describe('batch 10: scale — a big source resolves fast and buckets correctly', () => {
  const PAGES10 = 240;
  let deck10: number;
  let mat10: number;
  const truth10 = new Map<number, number[]>(); // page -> question ids that belong there
  const sentence10 = (i: number) => `Zebra quokka section ${i} explains the femur lever mechanism in detail`;
  const expectOn = (page: number, id: number) => truth10.set(page, [...(truth10.get(page) ?? []), id]);

  beforeAll(() => {
    deck10 = Number(db.prepare("INSERT INTO decks(title) VALUES ('Scale deck')").run().lastInsertRowid);
    mat10 = Number(
      db.prepare("INSERT INTO materials(deck_id, kind, name, page_count, status) VALUES (?, 'text', 'Big book', ?, 'ready')").run(deck10, PAGES10).lastInsertRowid,
    );
    const insPage = db.prepare('INSERT INTO pages(material_id, page_no, text) VALUES (?,?,?)');
    for (let i = 1; i <= PAGES10; i++) {
      const text = `${sentence10(i)}. ${'The process continues in an orderly fashion across the whole system. '.repeat(14)}Closing notes for section ${i} end here.`;
      insPage.run(mat10, i, text);
    }
    const insQ10 = (page: number, quote: string | null, claimed: number) =>
      Number(
        db.prepare('INSERT INTO questions(deck_id, material_id, type, level, payload, source_page, source_quote) VALUES (?,?,?,?,?,?,?)')
          .run(deck10, mat10, 'mc', 2, JSON.stringify({ stem: `Scale question ${page} ${quote ?? 'claimed'}?`, options: ['a', 'b'], answer: 0, explanation: 'x' }), claimed, quote).lastInsertRowid,
      );
    // Exact-quote questions on every 3rd page (x2), all claiming page 1.
    for (let i = 1; i <= PAGES10; i += 3) {
      expectOn(i, insQ10(i, sentence10(i), 1));
      expectOn(i, insQ10(i, sentence10(i), 1));
    }
    // Loose-quote questions (punctuation moved): exact miss, punctuation-insensitive hit.
    for (let i = 2; i <= PAGES10; i += 3) expectOn(i, insQ10(i, sentence10(i).replace(' explains', ', explains'), 1));
    // Fuzzy questions (one word changed): only a token-window match can place them.
    for (let i = 3; i <= PAGES10; i += 3) expectOn(i, insQ10(i, sentence10(i).replace('lever', 'pulley'), 1));
    // Quote-less questions fall back to their claimed page.
    for (let k = 0; k < 10; k++) {
      const pg = ((k * 7) % PAGES10) + 1;
      expectOn(pg, insQ10(pg, null, pg));
    }
    // A handful of progressed pages for hub agreement.
    for (let i = 1; i <= 30; i += 3) saveWalkProgress(mat10, i, 'verified', 2, 2);
  });

  afterAll(() => {
    db.prepare('DELETE FROM decks WHERE id = ?').run(deck10);
  });

  it('buckets every question onto its true page', () => {
    const w = getWalkthrough(deck10, mat10)!;
    expect(w.questions).toHaveLength(330);
    expect(w.pages).toHaveLength(PAGES10);
    const byId = new Map(w.questions.map((q) => [q.id, q.source_page]));
    for (const [page, ids] of truth10) for (const id of ids) expect(byId.get(id)).toBe(page);
  });

  it('hub totals agree with the walk', () => {
    const hub = listWalkthroughs(deck10)[0];
    expect(hub.questions).toBe(330);
    expect(hub.totalPages).toBe(PAGES10);
    expect(hub.verified).toBe(10);
  });

  it('resolving a big source stays fast (no per-question full-text re-normalization)', () => {
    const t0 = Date.now();
    getWalkthrough(deck10, mat10);
    listWalkthroughs(deck10);
    expect(Date.now() - t0).toBeLessThan(4000);
  });
});
