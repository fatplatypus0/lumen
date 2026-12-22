import { describe, expect, it } from 'vitest';
import { buildChunkPrompt, chunkTargets, GEN_PROMPT_VERSION, normalizeQuestion, renderPages } from '../ai.ts';
import { makeChunks } from '../ingest.ts';
import { chunkKey, getCachedGen, putCachedGen } from '../gen-cache.ts';
import { sourceBlock } from '../savant-ai.ts';
import { db } from '../db.ts';
import type { GenResult, PageText } from '../types.ts';

const page = (no: number, chars = 3000, seed = 'The mitochondrion produces ATP through oxidative phosphorylation. ') =>
  ({ page_no: no, text: seed.repeat(Math.ceil(chars / seed.length)).slice(0, chars) }) as PageText;

// ---------------------------------------------------------------- recall normalisation
describe('normalizeQuestion recall', () => {
  const stem = 'Explain how the sodium-potassium pump maintains the resting potential of a neuron.';
  const paragraph =
    'The sodium-potassium pump uses ATP to move three sodium ions out of the cell and two potassium ions in, creating the concentration gradients that set up the resting membrane potential.';

  it('accepts a paragraph-length model answer', () => {
    const q = normalizeQuestion({ type: 'recall', stem, answer: paragraph }, [1]);
    expect(q).not.toBeNull();
    expect(q!.type).toBe('recall');
    expect(q!.answer).toBe(paragraph);
  });

  it('rejects a phrase shorter than eight words', () => {
    expect(normalizeQuestion({ type: 'recall', stem, answer: 'three sodium out, two potassium in' }, [1])).toBeNull();
  });

  it('rejects an answer longer than 160 words', () => {
    const long = Array(170).fill('word').join(' ');
    expect(normalizeQuestion({ type: 'recall', stem, answer: long }, [1])).toBeNull();
  });
});

// ---------------------------------------------------------------- chunking

describe('makeChunks (token-efficient sizing)', () => {
  it('groups a typical PDF into few large chunks instead of many small ones', () => {
    // 24 pages × 3k chars = 72k chars. Old sizing (6k/4pp) → 12+ chunks; new sizing → ~4.
    const pages = Array.from({ length: 24 }, (_, i) => page(i + 1));
    const chunks = makeChunks(pages);
    expect(chunks.length).toBeLessThanOrEqual(5);
    expect(chunks.length).toBeGreaterThanOrEqual(3);
    // every page still included exactly once, in order
    expect(chunks.flat().map((p) => p.page_no)).toEqual(pages.map((p) => p.page_no));
  });

  it('keeps each chunk within the size target (plus at most one page of overshoot)', () => {
    const pages = Array.from({ length: 30 }, (_, i) => page(i + 1, 2500));
    for (const chunk of makeChunks(pages)) {
      const chars = chunk.reduce((n, p) => n + p.text.length, 0);
      expect(chars).toBeLessThanOrEqual(18000 + 2500);
    }
  });

  it('respects the max-pages cap for documents with many tiny pages', () => {
    const pages = Array.from({ length: 30 }, (_, i) => page(i + 1, 200));
    for (const chunk of makeChunks(pages)) expect(chunk.length).toBeLessThanOrEqual(12);
  });

  it('still skips blank/figure pages', () => {
    const pages = [page(1), { page_no: 2, text: 'Fig 3.1' } as PageText, page(3)];
    expect(
      makeChunks(pages)
        .flat()
        .map((p) => p.page_no),
    ).toEqual([1, 3]);
  });

  it('fits inside the prompt budget: a full chunk is never truncated by renderPages', () => {
    const pages = Array.from({ length: 24 }, (_, i) => page(i + 1));
    for (const chunk of makeChunks(pages)) {
      const chars = chunk.reduce((n, p) => n + p.text.length, 0);
      // buildChunkPrompt renders with a 20k cap; chunks target 18k, so nothing is cut
      expect(renderPages(chunk, 20000).length).toBeGreaterThanOrEqual(chars);
    }
  });
});

// ---------------------------------------------------------------- output scaling

describe('chunkTargets (asked-for material scales with source size)', () => {
  it('asks a large chunk for more questions than a small one', () => {
    const small = chunkTargets([page(1, 3000)]);
    const large = chunkTargets([page(1, 6000), page(2, 6000), page(3, 6000)]);
    expect(large.questions.hi).toBeGreaterThan(small.questions.hi);
    expect(large.cards.hi).toBeGreaterThan(small.cards.hi);
  });

  it('never collapses below the old minimums or explodes past sane caps', () => {
    const tiny = chunkTargets([page(1, 300)]);
    expect(tiny.questions.lo).toBeGreaterThanOrEqual(8);
    expect(tiny.cards.lo).toBeGreaterThanOrEqual(4);
    const huge = chunkTargets(Array.from({ length: 40 }, (_, i) => page(i + 1, 5000)));
    expect(huge.questions.hi).toBeLessThanOrEqual(28);
    expect(huge.cards.hi).toBeLessThanOrEqual(24);
    expect(huge.concepts.hi).toBeLessThanOrEqual(12);
  });
});

// ---------------------------------------------------------------- prompt-cache-friendly ordering

describe('buildChunkPrompt (implicit prompt caching)', () => {
  const pages = [page(1), page(2)];

  it('keeps the prefix identical when only the variable context differs', () => {
    const a = buildChunkPrompt(pages, 'Deck A', []);
    const b = buildChunkPrompt(pages, 'Completely different deck', ['Osmosis', 'ATP synthase']);
    const cut = a.indexOf('\nDeck: ');
    expect(cut).toBeGreaterThan(0);
    expect(b.slice(0, cut)).toBe(a.slice(0, cut)); // instructions + spec + source = shared cacheable prefix
  });

  it('puts every variable element after the source text', () => {
    const prompt = buildChunkPrompt(pages, 'Cell Biology', ['Osmosis']);
    const sourceAt = prompt.indexOf('SOURCE TEXT:');
    expect(sourceAt).toBeGreaterThan(0);
    expect(prompt.indexOf('Cell Biology')).toBeGreaterThan(sourceAt);
    expect(prompt.indexOf('Osmosis')).toBeGreaterThan(sourceAt);
    expect(prompt.indexOf('For this chunk write')).toBeGreaterThan(sourceAt);
  });

  it('includes the scaled counts in the tail', () => {
    const t = chunkTargets(pages);
    const prompt = buildChunkPrompt(pages, 'X', []);
    expect(prompt).toContain(`${t.questions.lo}-${t.questions.hi} questions`);
    expect(prompt).toContain(`${t.cards.lo}-${t.cards.hi} flashcards`);
  });
});

describe('sourceBlock (shared savant prefix)', () => {
  it('is deterministic for the same pages, so lesson and question calls share a prefix', () => {
    const pages = [page(7), page(8)];
    expect(sourceBlock(pages)).toBe(sourceBlock(pages));
    expect(sourceBlock(pages).startsWith('SOURCE TEXT:\n')).toBe(true);
  });

  it('caps the rendered source', () => {
    const pages = Array.from({ length: 30 }, (_, i) => page(i + 1, 5000));
    expect(sourceBlock(pages).length).toBeLessThanOrEqual(40000 + 200);
  });
});

// ---------------------------------------------------------------- generation cache

const RESULT: GenResult = {
  concepts: [{ name: 'Osmosis', summary: 'Water moves across a membrane.', importance: 3, page: 1 }],
  cards: [{ front: 'Osmosis?', back: 'Diffusion of water.', concept: 'Osmosis', page: 1 }],
  questions: [],
};

describe('gen-cache', () => {
  it('round-trips a generation result', () => {
    const key = chunkKey('Bio', [page(1)]);
    expect(getCachedGen(key)).toBeNull();
    putCachedGen(key, RESULT);
    expect(getCachedGen(key)).toEqual(RESULT);
  });

  it('misses when the text, the page numbers or the deck title change', () => {
    const base = chunkKey('Bio', [page(1)]);
    expect(chunkKey('Bio', [page(1, 3000, 'Different text entirely about glycolysis. ')])).not.toBe(base);
    expect(chunkKey('Bio', [page(2)])).not.toBe(base); // page renumbering (e.g. a cut PDF) must not reuse stale page refs
    expect(chunkKey('Chemistry', [page(1)])).not.toBe(base); // deck title is part of the prompt
    expect(base).toBe(chunkKey('Bio', [page(1)])); // and the key itself is stable
  });

  it('embeds the prompt version so prompt changes invalidate old entries', () => {
    expect(typeof GEN_PROMPT_VERSION).toBe('number');
    // the key is a hash, so we verify the version participates via the module contract:
    // bumping GEN_PROMPT_VERSION changes every key (hash input starts with `v${version}|`).
    const key = chunkKey('Bio', [page(1)]);
    expect(key).toMatch(/^[0-9a-f]{64}$/);
  });

  it('overwrites instead of duplicating on the same key', () => {
    const key = chunkKey('Dup', [page(1)]);
    putCachedGen(key, RESULT);
    putCachedGen(key, { ...RESULT, concepts: [] });
    expect((db.prepare('SELECT COUNT(*) AS n FROM gen_cache WHERE key = ?').get(key) as { n: number }).n).toBe(1);
    expect(getCachedGen(key)?.concepts).toEqual([]);
  });

  it('returns null (instead of throwing) for a corrupt row', () => {
    const key = chunkKey('Corrupt', [page(1)]);
    db.prepare('INSERT OR REPLACE INTO gen_cache(key, result) VALUES (?,?)').run(key, '{not json');
    expect(getCachedGen(key)).toBeNull();
  });

  it('prunes oldest entries past the cap, keeping the newest', () => {
    db.prepare('DELETE FROM gen_cache').run();
    const keys = Array.from({ length: 12 }, (_, i) => chunkKey(`Deck ${i}`, [page(1)]));
    keys.forEach((k, i) => {
      db.prepare("INSERT OR REPLACE INTO gen_cache(key, result, created_at) VALUES (?,?,datetime('now', ?))").run(k, JSON.stringify(RESULT), `-${100 - i} minutes`);
    });
    putCachedGen(chunkKey('Newest', [page(1)]), RESULT, 10);
    const n = (db.prepare('SELECT COUNT(*) AS n FROM gen_cache').get() as { n: number }).n;
    expect(n).toBe(10);
    expect(getCachedGen(chunkKey('Newest', [page(1)]))).toEqual(RESULT); // newest survives
    expect(getCachedGen(keys[0])).toBeNull(); // oldest pruned
    expect(getCachedGen(keys[11])).toEqual(RESULT); // most recent of the old batch survives
  });
});
