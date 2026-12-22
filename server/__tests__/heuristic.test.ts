import { describe, expect, it, vi } from 'vitest';
import { findDefinitions, generateOffline, splitSentences } from '../heuristic.ts';
import type { PageText } from '../types.ts';

const PAGES: PageText[] = [
  {
    page_no: 1,
    text: `The cell is the basic structural unit of all living organisms. Osmosis is the diffusion of water across a selectively permeable membrane.
Mitochondria are the organelles that produce most of the cell's ATP through cellular respiration. The nucleus contains the cell's genetic material.
Photosynthesis is the process by which plants convert light energy into chemical energy. Chloroplasts are the organelles where photosynthesis takes place.`,
  },
  {
    page_no: 2,
    text: `Diffusion is the movement of particles from a region of higher concentration to a region of lower concentration. Active transport is the movement of molecules against a concentration gradient using energy.
The cell membrane regulates what enters and leaves the cell. Ribosomes are the structures that synthesise proteins from amino acids.
Enzymes are proteins that speed up chemical reactions without being consumed. The cytoplasm is the jelly-like substance that fills the cell.`,
  },
];

describe('offline generator', () => {
  it('finds definition sentences', () => {
    const defs = findDefinitions(splitSentences(PAGES));
    const terms = defs.map((d) => d.term.toLowerCase());
    expect(terms).toContain('osmosis');
    expect(defs.every((d) => d.page >= 1 && d.page <= 2)).toBe(true);
  });

  it('produces concepts, cards and questions from plain text, with page citations', () => {
    const r = generateOffline(PAGES);
    expect(r.concepts.length).toBeGreaterThan(3);
    expect(r.cards.length).toBeGreaterThan(3);
    expect(r.questions.length).toBeGreaterThan(5);
    for (const q of r.questions) {
      expect(q.stem.length).toBeGreaterThan(5);
      expect(q.explanation.length).toBeGreaterThan(0);
      if (q.page != null) expect([1, 2]).toContain(q.page);
      if (q.type === 'mc') {
        expect(q.options!.length).toBeGreaterThanOrEqual(3);
        expect(q.answer).toBeGreaterThanOrEqual(0);
        expect(q.answer).toBeLessThan(q.options!.length);
        expect(new Set(q.options).size).toBe(q.options!.length); // no duplicate options
      }
      if (q.type === 'tf') expect(typeof q.answer).toBe('boolean');
      if (q.type === 'multi') {
        for (const a of q.answers!) {
          expect(a).toBeGreaterThanOrEqual(0);
          expect(a).toBeLessThan(q.options!.length);
        }
      }
      if (q.type === 'short' || q.type === 'recall') expect(String(q.answer).length).toBeGreaterThan(0);
      if (q.type === 'recall') expect(String(q.stem)).toMatch(/Explain/);
    }
  });

  it('generates a question from a single definition even without distractors', () => {
    const random = vi.spyOn(Math, 'random').mockReturnValue(0.99);
    try {
      const result = generateOffline([{ page_no: 1, text: 'Osmosis is the diffusion of water across a selectively permeable membrane.' }]);
      expect(result.questions).toHaveLength(1);
      expect(['short', 'tf', 'recall']).toContain(result.questions[0].type);
    } finally {
      random.mockRestore();
    }
  });

  it('handles tiny or empty input without crashing', () => {
    expect(generateOffline([{ page_no: 1, text: '' }]).questions).toEqual([]);
    expect(generateOffline([{ page_no: 1, text: 'Short.' }]).questions.length).toBeLessThanOrEqual(2);
  });
});
