/**
 * Quote-verified page attribution (server/store.ts findQuotePage, server/study.ts
 * resolveQuestionPage). Generator-claimed page numbers clamp to a chunk's first page
 * when out of range, which piles later-page questions onto page 1 — the verbatim
 * quote each question carries is the ground truth for which page it belongs to.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../db.ts';
import { getWalkthrough, listWalkthroughs } from '../study.ts';
import { findQuoteAttribution, repairMaterialAttribution, storeGenerated } from '../store.ts';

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
    const row = db.prepare("SELECT source_page, attribution, attribution_confidence, evidence_offset FROM questions WHERE json_extract(payload,'$.stem') LIKE '%chlorophyll type%'").get() as {
      source_page: number;
      attribution: string;
      attribution_confidence: number;
      evidence_offset: number;
    };
    expect(row.source_page).toBe(2);
    expect(row.attribution).toBe('exact');
    expect(row.attribution_confidence).toBe(1);
    expect(row.evidence_offset).toBeGreaterThanOrEqual(0);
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

describe('findQuoteAttribution stages', () => {
  const pages = PAGE_TEXTS.map((text, i) => ({ page_no: i + 1, text }));

  it('exact match returns confidence 1 with an evidence offset', () => {
    const a = findQuoteAttribution(pages, 'Chlorophyll absorbs blue and red light for photosynthesis.', 1);
    expect(a?.page).toBe(2);
    expect(a?.method).toBe('exact');
    expect(a?.confidence).toBe(1);
    expect(a?.offset).toBeGreaterThanOrEqual(0);
  });

  it('folds ligatures and curly quotes via normalization', () => {
    const lig = [{ page_no: 1, text: 'The \ufb01nal chapter explains energy transformation in cells.' }];
    const a = findQuoteAttribution(lig, 'The final chapter explains energy transformation in cells.', null);
    expect(a?.page).toBe(1);
    expect(a?.method).toBe('exact');
  });

  it('joins hyphenated line breaks', () => {
    const hyph = [{ page_no: 1, text: 'Metabol- ism splits into anabolism and catabolism pathways.' }];
    const a = findQuoteAttribution(hyph, 'Metabolism splits into anabolism and catabolism pathways.', null);
    expect(a?.page).toBe(1);
    expect(a?.method).toBe('exact');
  });

  it('punctuation-insensitive stage catches comma/case drift', () => {
    const a = findQuoteAttribution(pages, 'Chlorophyll absorbs blue and red light, for photosynthesis!', 1);
    expect(a?.page).toBe(2);
    expect(a?.method).toBe('exact_loose');
    expect(a?.confidence).toBe(0.9);
  });

  it('fuzzy token window tolerates a swapped word (OCR-style drift)', () => {
    const a = findQuoteAttribution(pages, 'Cellular respiration releases energy from glucose in the mitochondrion organelle.', 1);
    expect(a?.page).toBe(3);
    expect(a?.method).toBe('fuzzy');
    expect(a?.confidence).toBeGreaterThanOrEqual(0.75);
    expect(a?.confidence).toBeLessThan(1);
  });

  it('repeated quote prefers the claimed page, then the hint, then the first hit', () => {
    const repeated = [
      { page_no: 1, text: 'Mitochondria produce most of the cell energy.' },
      { page_no: 2, text: 'Mitochondria produce most of the cell energy.' },
    ];
    expect(findQuoteAttribution(repeated, 'Mitochondria produce most of the cell energy.', 2)?.page).toBe(2);
    expect(findQuoteAttribution(repeated, 'Mitochondria produce most of the cell energy.', null, 2)?.page).toBe(2);
    expect(findQuoteAttribution(repeated, 'Mitochondria produce most of the cell energy.', null)?.page).toBe(1);
  });

  it('returns null when the quote is nowhere or too short to trust', () => {
    expect(findQuoteAttribution(pages, 'quantum flux capacitors invert the glycolysis manifold entirely', 1)).toBeNull();
    expect(findQuoteAttribution(pages, 'too short', 1)).toBeNull();
  });
});

describe('repairMaterialAttribution (legacy rows)', () => {
  it('heals a misfiled legacy question, card, and concept; marks quote-less rows claimed', () => {
    const qid = insQuestion('Legacy chlorophyll question?', 1, 'Chlorophyll a is found in all plants algae and cyanobacteria.');
    const cardId = Number(
      db
        .prepare('INSERT INTO cards(deck_id, material_id, front, back, source_page, fsrs) VALUES (?,?,?,?,?,?)')
        .run(deckId, matId, 'Cellular respiration releases energy', 'glucose mitochondria catabolism breaks down molecules', 1, '{}').lastInsertRowid,
    );
    const conceptLegacyId = Number(
      db
        .prepare('INSERT INTO concepts(deck_id, material_id, name, summary, source_page) VALUES (?,?,?,?,1)')
        .run(deckId, matId, 'Chlorophyll legacy', 'found in all plants algae and cyanobacteria absorbs blue and red light').lastInsertRowid,
    );
    const claimedQid = insQuestion('Quote-less legacy question?', 3, null);

    const summary = repairMaterialAttribution(matId);
    expect(summary.questions.exact).toBeGreaterThanOrEqual(1);

    const q = db.prepare('SELECT source_page, attribution, attribution_confidence FROM questions WHERE id = ?').get(qid) as {
      source_page: number;
      attribution: string;
      attribution_confidence: number;
    };
    expect(q).toEqual({ source_page: 2, attribution: 'exact', attribution_confidence: 1 });

    const c = db.prepare('SELECT source_page, attribution FROM cards WHERE id = ?').get(cardId) as { source_page: number; attribution: string };
    expect(c.source_page).toBe(3);
    expect(c.attribution).toBe('fuzzy');

    const cg = db.prepare('SELECT source_page, attribution FROM concepts WHERE id = ?').get(conceptLegacyId) as { source_page: number; attribution: string };
    expect(cg.source_page).toBe(2);
    expect(cg.attribution).toBe('fuzzy');

    const cq = db.prepare('SELECT source_page, attribution, attribution_confidence FROM questions WHERE id = ?').get(claimedQid) as {
      source_page: number;
      attribution: string;
      attribution_confidence: number;
    };
    expect(cq).toEqual({ source_page: 3, attribution: 'claimed', attribution_confidence: 0.4 });
  });

  it('walkthrough bucketing uses fuzzy evidence and persists the method', () => {
    const qid = insQuestion('Fuzzy evidence question?', 1, 'Cellular respiration releases energy from glucose in the mitochondrion organelle.');
    const w = getWalkthrough(deckId, matId)!;
    expect(w.questions.find((q) => q.id === qid)?.source_page).toBe(3);
    const row = db.prepare('SELECT source_page, attribution FROM questions WHERE id = ?').get(qid) as { source_page: number; attribution: string };
    expect(row.source_page).toBe(3);
    expect(row.attribution).toBe('fuzzy');
  });
});
