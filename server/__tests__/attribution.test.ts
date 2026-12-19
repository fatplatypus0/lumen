/**
 * Quote-verified page attribution (server/store.ts findQuotePage, server/study.ts
 * resolveQuestionPage). Generator-claimed page numbers clamp to a chunk's first page
 * when out of range, which piles later-page questions onto page 1 — the verbatim
 * quote each question carries is the ground truth for which page it belongs to.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../db.ts';
import { getWalkthrough, listWalkthroughs } from '../study.ts';
import { storeGenerated } from '../store.ts';

let deckId: number;
let matId: number;
let conceptId: number;

const PAGE_TEXTS = [
  'Photosynthesis is how plants make food from sunlight. Energy transformation introduction: metabolism splits into anabolism and catabolism.',
  'Chlorophyll a is found in all plants algae and cyanobacteria. Chlorophyll absorbs blue and red light for photosynthesis.',
  'Cellular respiration releases energy from glucose in the mitochondria. Catabolism breaks down molecules to release energy.',
];

const insQuestion = (stem: string, sourcePage: number | null, sourceQuote: string | null, concept: number | null = null) =>
  Number(
    db
      .prepare('INSERT INTO questions(deck_id, material_id, concept_id, type, level, payload, source_page, source_quote) VALUES (?,?,?,?,?,?,?,?)')
      .run(deckId, matId, concept, 'mc', 2, JSON.stringify({ stem, options: ['a', 'b', 'c'], answer: 0, explanation: 'x' }), sourcePage, sourceQuote).lastInsertRowid,
  );

beforeAll(() => {
  deckId = Number(db.prepare("INSERT INTO decks(title) VALUES ('Attribution deck')").run().lastInsertRowid);
  matId = Number(db.prepare("INSERT INTO materials(deck_id, kind, name, page_count, status) VALUES (?, 'pdf', 'Notes.pdf', 3, 'ready')").run(deckId).lastInsertRowid);
  const insPage = db.prepare('INSERT INTO pages(material_id, page_no, text) VALUES (?,?,?)');
  PAGE_TEXTS.forEach((t, i) => insPage.run(matId, i + 1, t));
  conceptId = Number(db.prepare('INSERT INTO concepts(deck_id, material_id, name, source_page) VALUES (?,?,?,2)').run(deckId, matId, 'Chlorophyll').lastInsertRowid);
});

afterAll(() => {
  db.prepare('DELETE FROM decks WHERE id = ?').run(deckId);
});

describe('storeGenerated quote verification', () => {
  it('stores the page that actually contains the quote, not the claimed page', () => {
    storeGenerated(deckId, matId, {
      concepts: [],
      cards: [],
      questions: [
        {
          type: 'mc',
          level: 2,
          stem: 'Which chlorophyll type is found in all plants, algae, and cyanobacteria?',
          options: ['Chlorophyll b', 'Chlorophyll a', 'Chlorophyll c'],
          answer: 1,
          explanation: 'Chlorophyll a is universal.',
          concept: 'Chlorophyll',
          page: 1, // the chunk-clamp lie: claimed page 1, content is on page 2
          quote: 'Chlorophyll a is found in all plants algae and cyanobacteria.',
        },
      ],
    });
    const row = db.prepare("SELECT source_page FROM questions WHERE json_extract(payload,'$.stem') LIKE '%chlorophyll type%'").get() as { source_page: number };
    expect(row.source_page).toBe(2);
  });
});

describe('getWalkthrough bucketing repair', () => {
  it('moves a misfiled question to its quote page and persists the correction', () => {
    const qid = insQuestion('Where does respiration release energy?', 1, 'Cellular respiration releases energy from glucose in the mitochondria.');
    const w = getWalkthrough(deckId, matId)!;
    expect(w.pages.map((p) => p.page)).toEqual([1, 2, 3]);
    expect(w.questions.find((q) => q.id === qid)?.source_page).toBe(3);
    const row = db.prepare('SELECT source_page FROM questions WHERE id = ?').get(qid) as { source_page: number };
    expect(row.source_page).toBe(3);
  });

  it('falls back to the concept page when the quote is nowhere and the claim is a stray', () => {
    const qid = insQuestion('What does chlorophyll absorb?', 99, 'a quote that appears on no page at all', conceptId);
    const w = getWalkthrough(deckId, matId)!;
    expect(w.questions.find((q) => q.id === qid)?.source_page).toBe(2);
    expect(w.pages.map((p) => p.page)).toEqual([1, 2, 3]); // no phantom page 99
  });

  it('hub totals use the same resolved pages (no phantoms)', () => {
    const hub = listWalkthroughs(deckId);
    expect(hub).toHaveLength(1);
    expect(hub[0].totalPages).toBe(3);
    expect(hub[0].questions).toBe(3);
  });
});
