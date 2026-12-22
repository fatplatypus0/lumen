/**
 * Figure pipeline coverage: a captioned diagram in a synthetic PDF becomes a stored
 * PNG crop with its caption, grounding flows (prompt block, normalize, store) attach
 * it to questions and cards — and unknown figure ids never stick.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';

// Figure extraction only runs when a model is configured (its only consumer is grounded generation).
vi.mock('../llm.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../llm.ts')>()),
  aiEnabled: () => true,
}));

import { extractFigures, figureHints } from '../figures.ts';
import { buildChunkPrompt, GEN_PROMPT_VERSION, normalizeQuestion } from '../ai.ts';
import { storeGenerated } from '../store.ts';
import { publicQuestion, type QuestionRow } from '../study.ts';
import { db } from '../db.ts';
import { readFileBytes } from '../files.ts';

let deckId = 0;
let matId = 0;

function seedMaterial(): void {
  db.exec('DELETE FROM decks');
  deckId = Number(db.prepare("INSERT INTO decks(title) VALUES ('Figures deck')").run().lastInsertRowid);
  matId = Number(db.prepare("INSERT INTO materials(deck_id, kind, name, page_count, status) VALUES (?, 'pdf', 'Notes.pdf', 2, 'ready')").run(deckId).lastInsertRowid);
}

function seedFigure(caption = 'Figure 2: Membrane transport', pageNo = 1): number {
  return Number(db.prepare('INSERT INTO figures(material_id, page_no, caption, file_key) VALUES (?,?,?,?)').run(matId, pageNo, caption, 'dummy.png').lastInsertRowid);
}

/** One page: sentence line (bounds) → rectangle (the figure) → caption. */
async function syntheticPdf(withCaption: boolean): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([612, 792]);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  page.drawText('This sentence carries at least five words to bound the figure above it.', { x: 72, y: 640, size: 11, font, color: rgb(0, 0, 0) });
  page.drawRectangle({ x: 150, y: 420, width: 300, height: 160, borderColor: rgb(0, 0, 0), borderWidth: 3 });
  page.drawLine({ start: { x: 170, y: 440 }, end: { x: 430, y: 560 }, thickness: 2, color: rgb(0, 0, 0) });
  if (withCaption) page.drawText('Figure 1: A test diagram', { x: 72, y: 390, size: 11, font, color: rgb(0, 0, 0) });
  return new Uint8Array(await doc.save());
}

beforeEach(() => {
  seedMaterial();
});

describe('extractFigures', () => {
  it('stores a captioned figure as a PNG crop on the captioned page', async () => {
    const n = await extractFigures(matId, await syntheticPdf(true));
    expect(n).toBe(1);

    const row = db.prepare('SELECT * FROM figures WHERE material_id = ?').get(matId) as { page_no: number; caption: string; file_key: string; ocr_text: string | null };
    expect(row.page_no).toBe(1);
    expect(row.caption).toBe('Figure 1: A test diagram');
    const bytes = await readFileBytes(row.file_key);
    expect(bytes.length).toBeGreaterThan(500);
    expect(Buffer.from(bytes.subarray(0, 8)).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))).toBe(true); // PNG magic
    expect(row.ocr_text === null || typeof row.ocr_text === 'string').toBe(true); // labels are best-effort
  }, 20_000);

  it('finds nothing on a page without a caption, then the captioned version', async () => {
    expect(await extractFigures(matId, await syntheticPdf(false))).toBe(0);
    expect((db.prepare('SELECT COUNT(*) AS n FROM figures WHERE material_id = ?').get(matId) as { n: number }).n).toBe(0);
    // Replacement of stale rows on re-ingest is ingest's job (it clears before calling);
    // extraction itself only appends.
    expect(await extractFigures(matId, await syntheticPdf(true))).toBe(1);
    expect((db.prepare('SELECT COUNT(*) AS n FROM figures WHERE material_id = ?').get(matId) as { n: number }).n).toBe(1);
  }, 20_000);
});

describe('figureHints', () => {
  it('maps stored figures to prompt grounding, optionally per page', () => {
    seedFigure('Figure 1: Alpha', 1);
    seedFigure('Figure 2: Beta', 3);
    const all = figureHints(matId);
    expect(all.map((f) => f.caption)).toEqual(['Figure 1: Alpha', 'Figure 2: Beta']);
    expect(figureHints(matId, [3])).toEqual([{ id: all[1].id, page: 3, caption: 'Figure 2: Beta', labels: null }]);
    expect(figureHints(matId, [9])).toEqual([]);
  });
});

describe('generation grounding', () => {
  it('buildChunkPrompt embeds the FIGURES block with ids, captions and labels', () => {
    const prompt = buildChunkPrompt([{ page_no: 1, text: 'Source text.' }], 'Deck', [], [{ id: 7, page: 1, caption: 'Figure 1: Pump', labels: 'A B Na' }]);
    expect(prompt).toContain('FIGURES from this source');
    expect(prompt).toContain('id 7 (p.1): Figure 1: Pump');
    expect(prompt).toContain('readable text: A B Na');
    expect(prompt).toContain('GEN_PROMPT_VERSION'.length > 0 ? '"figureId"' : ''); // attachment instruction present
    expect(GEN_PROMPT_VERSION).toBeGreaterThanOrEqual(5); // figures changed the prompt → cache must miss
  });

  it('buildChunkPrompt without figures adds no phantom block', () => {
    const prompt = buildChunkPrompt([{ page_no: 1, text: 'Source text.' }], 'Deck', []);
    expect(prompt).not.toContain('FIGURES from this source');
  });

  it('normalizeQuestion keeps a figureId the prompt offered and drops invented ones', () => {
    const stem = 'Which labeled part moves solutes against the gradient?';
    const kept = normalizeQuestion({ type: 'mc', stem, level: 3, options: ['A', 'B', 'C', 'D'], answer: 0, figureId: 7 }, [1], [7]);
    expect(kept?.figureId).toBe(7);
    const invented = normalizeQuestion({ type: 'mc', stem, level: 3, options: ['A', 'B', 'C', 'D'], answer: 0, figureId: 99 }, [1], [7]);
    expect(invented).not.toBeNull();
    expect(invented?.figureId).toBeUndefined(); // question kept, image dropped
    const noContext = normalizeQuestion({ type: 'mc', stem, level: 3, options: ['A', 'B', 'C', 'D'], answer: 0, figureId: 7 }, [1]);
    expect(noContext?.figureId).toBeUndefined();
  });
});

describe('storeGenerated with figures', () => {
  it('attaches a known figure to the question payload and column, cards too', () => {
    const figId = seedFigure('Figure 3: Channel');
    storeGenerated(deckId, matId, {
      concepts: [],
      cards: [{ front: 'What does Figure 3 show?', back: 'A channel', figureId: figId }],
      questions: [
        {
          type: 'mc',
          level: 3,
          stem: 'Which part is Figure 3 marking?',
          options: ['A', 'B', 'C', 'D'],
          answer: 1,
          explanation: 'It marks the channel.',
          figureId: figId,
        },
      ],
    });

    const q = db.prepare('SELECT figure_id, payload FROM questions WHERE material_id = ?').get(matId) as { figure_id: number; payload: string };
    expect(q.figure_id).toBe(figId);
    const payload = JSON.parse(q.payload) as { figure?: { id: number; caption: string } };
    expect(payload.figure).toEqual({ id: figId, caption: 'Figure 3: Channel' });

    const c = db.prepare('SELECT figure_id FROM cards WHERE material_id = ?').get(matId) as { figure_id: number };
    expect(c.figure_id).toBe(figId);

    // …and it rides out through publicQuestion
    const row = db.prepare('SELECT * FROM questions WHERE material_id = ?').get(matId) as QuestionRow;
    expect(publicQuestion(row, null).figure).toEqual({ id: figId, caption: 'Figure 3: Channel' });
  });

  it('drops an unknown figureId instead of inventing a link', () => {
    storeGenerated(deckId, matId, {
      concepts: [],
      cards: [],
      questions: [
        {
          type: 'mc',
          level: 3,
          stem: 'Which part is Figure 9 marking?',
          options: ['A', 'B', 'C', 'D'],
          answer: 1,
          explanation: 'It marks the channel.',
          figureId: 999,
        },
      ],
    });
    const q = db.prepare('SELECT figure_id, payload FROM questions WHERE material_id = ?').get(matId) as { figure_id: number | null; payload: string };
    expect(q.figure_id).toBeNull();
    expect(JSON.parse(q.payload).figure).toBeUndefined();
  });
});
