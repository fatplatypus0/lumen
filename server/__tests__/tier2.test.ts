import { describe, expect, it } from 'vitest';
import { modelFor, parseJsonLoose, salvageTruncatedJson, saveProviders, savedProviders, type Provider } from '../llm.ts';
import { buildCritiquePrompt, type CritiqueItem } from '../ai.ts';
import { pickDrops } from '../critique.ts';

// ---------------------------------------------------------------- truncation salvage

const QUESTIONS = Array.from({ length: 6 }, (_, i) => ({
  type: 'mc',
  stem: `Question number ${i + 1} about biology?`,
  options: ['a', 'b', 'c', 'd'],
  answer: i % 4,
  explanation: `Because of reason ${i + 1}.`,
}));
const FULL = JSON.stringify({ questions: QUESTIONS });

describe('salvageTruncatedJson', () => {
  it('rescues every complete item byte-identical when the reply is cut mid-string', () => {
    const cut = FULL.slice(0, FULL.indexOf('Question number 6') + 8); // mid-way through item 6's stem
    const rescued = salvageTruncatedJson(cut);
    expect(rescued).not.toBeNull();
    const parsed = JSON.parse(rescued!) as { questions: Record<string, unknown>[] };
    // items 1-5 are complete and must survive exactly; item 6 may remain as a partial fragment
    expect(parsed.questions.slice(0, 5)).toEqual(QUESTIONS.slice(0, 5));
    for (const extra of parsed.questions.slice(5)) {
      expect(String(extra.stem ?? '')).not.toContain('Question number 6'); // its half-written string is gone
      expect(Object.keys(extra).every((k) => k in QUESTIONS[5])).toBe(true); // strict subset, nothing invented
    }
  });

  it('rescues when the reply is cut right after a key (dangling key dropped)', () => {
    const cut = FULL.slice(0, FULL.lastIndexOf('"explanation"') + '"explanation"'.length);
    const parsed = JSON.parse(salvageTruncatedJson(cut)!) as { questions: { stem: string }[] };
    expect(parsed.questions.length).toBeGreaterThanOrEqual(5);
  });

  it('never keeps a trailing number that might itself be truncated', () => {
    const cut = '{"questions":[{"stem":"ok?","answer":2},{"stem":"next?","answer":12';
    const parsed = JSON.parse(salvageTruncatedJson(cut)!) as { questions: { stem?: string; answer?: number }[] };
    // "12" could really have been "120" — a corrupt number must never survive
    expect(parsed.questions[0]).toEqual({ stem: 'ok?', answer: 2 });
    for (const q of parsed.questions.slice(1)) expect(q.answer).toBeUndefined();
  });

  it('closes deeply nested structures correctly, complete values intact', () => {
    const cut = '{"a":{"b":[{"c":[1,2,{"d":"x"}]},{"c":[3';
    const parsed = JSON.parse(salvageTruncatedJson(cut)!) as { a: { b: { c: unknown[] }[] } };
    expect(parsed.a.b[0]).toEqual({ c: [1, 2, { d: 'x' }] }); // the complete element survives exactly
    for (const el of parsed.a.b.slice(1)) expect(el.c).toEqual([]); // the cut element lost its possibly-truncated 3
  });

  it('returns null for mismatched brackets and for plain prose', () => {
    expect(salvageTruncatedJson('{"a":[1}]')).toBeNull();
    expect(salvageTruncatedJson('no json here at all')).toBeNull();
  });

  it('never invents content: salvage of a complete document is the document', () => {
    expect(JSON.parse(salvageTruncatedJson(FULL)!)).toEqual(JSON.parse(FULL));
  });
});

describe('parseJsonLoose with salvage', () => {
  it('still parses healthy JSON exactly as before', () => {
    expect(parseJsonLoose<{ a: number }>(' {"a": 1} ')).toEqual({ a: 1 });
    expect(parseJsonLoose<{ a: number }>('```json\n{"a":1}\n```')).toEqual({ a: 1 });
  });

  it('recovers a truncated reply instead of throwing (no full-price retry)', () => {
    const cut = FULL.slice(0, Math.floor(FULL.length * 0.8));
    const parsed = parseJsonLoose<{ questions: unknown[] }>(cut);
    expect(parsed.questions.length).toBeGreaterThanOrEqual(3);
  });

  it('recovers a truncated reply wrapped in a markdown fence', () => {
    const cut = '```json\n' + FULL.slice(0, Math.floor(FULL.length * 0.7));
    const parsed = parseJsonLoose<{ questions: unknown[] }>(cut);
    expect(parsed.questions.length).toBeGreaterThanOrEqual(2);
  });

  it('still throws for hopeless garbage', () => {
    expect(() => parseJsonLoose('utterly not json')).toThrow();
  });
});

// ---------------------------------------------------------------- light-model tiering

const prov = (over: Partial<Provider> = {}): Provider => ({
  id: 'p1',
  name: 'Test',
  baseUrl: `https://example-${Math.random()}.com/v1`,
  model: 'main-model',
  apiKey: 'k',
  enabled: true,
  ...over,
});

describe('modelFor', () => {
  it('uses the main model when no light model is configured', () => {
    expect(modelFor(prov(), { tier: 'light' })).toBe('main-model');
  });

  it('uses the light model only for light-tier calls', () => {
    const p = prov({ lightModel: 'cheap-model' });
    expect(modelFor(p, { tier: 'light' })).toBe('cheap-model');
    expect(modelFor(p, {})).toBe('main-model');
  });
});

describe('provider storage round-trips light_model', () => {
  it('persists lightModel through save/load (with key encryption)', () => {
    saveProviders([prov({ lightModel: 'cheap-model', baseUrl: 'https://example.com/v1' })]);
    const loaded = savedProviders();
    expect(loaded[0].lightModel).toBe('cheap-model');
    expect(loaded[0].apiKey).toBe('k');
    saveProviders([]); // clean up for other tests in this file
  });
});

// ---------------------------------------------------------------- critique guardrails

describe('pickDrops', () => {
  const submitted = new Set([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);

  it('keeps only ids that were actually submitted, deduplicated', () => {
    const flagged = [
      { id: 99, reason: 'duplicate' },
      { id: 3, reason: 'ambiguous' },
      { id: 3, reason: 'duplicate' },
    ];
    expect(pickDrops(flagged, submitted, 12)).toEqual([3]);
  });

  it('caps drops at a quarter of the pool even if the model flags everything', () => {
    const flagged = [...submitted].map((id) => ({ id, reason: 'duplicate' }));
    expect(pickDrops(flagged, submitted, 12)).toHaveLength(3); // floor(12 * 0.25)
  });

  it('passes through a reasonable number of flags untouched', () => {
    expect(pickDrops([{ id: 2, reason: 'giveaway' }], submitted, 12)).toEqual([2]);
  });
});

describe('buildCritiquePrompt', () => {
  it('lists every question compactly and defines the drop schema', () => {
    const items: CritiqueItem[] = [
      { id: 7, stem: 'What is ATP?', options: ['energy', 'enzyme', 'lipid', 'gene'], answer: 0 },
      { id: 9, stem: 'Water is polar.', answer: true },
    ];
    const prompt = buildCritiquePrompt(items);
    expect(prompt).toContain('7 | What is ATP? | energy / enzyme / lipid / gene | 0');
    expect(prompt).toContain('9 | Water is polar. | - | true');
    expect(prompt).toContain('"drop"');
    expect(prompt).toContain('When unsure, keep it');
    expect(prompt).toContain('unanswerable'); // third verdict the user-facing review asks about
    expect(prompt).toContain('"unanswerable"'); // and it's a legal reason in the JSON schema
  });
});
