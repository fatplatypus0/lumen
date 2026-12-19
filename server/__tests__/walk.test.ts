/** Walkthrough data: page grouping and progress persistence (server/study.ts). */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../db.ts';
import { getWalkthrough, listWalkthroughs, saveWalkProgress } from '../study.ts';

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
