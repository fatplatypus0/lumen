/**
 * Concept graph coverage: cross-material lexical edges (direction, cap, never
 * same-chapter), the mastery gate + blocker messages, concept-delete cascade,
 * AI edge validation + caching, and synthesis questions (targeting, levels,
 * dedupe) — the whole Tier-2 feature ③ loop.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const chatJSON = vi.fn();
const aiOn = vi.fn(() => true);
vi.mock('../llm.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../llm.ts')>()),
  aiEnabled: () => aiOn(),
  chatJSON: ((system: string, user: string) => chatJSON(system, user)) as typeof import('../llm.ts').chatJSON,
}));

import { blockerMessage, listEdges, runEdgePass, topicBlockers, topicConceptIds, MASTERY_GATE } from '../edges.ts';
import { masteryOf } from '../grading.ts';
import { db } from '../db.ts';

let deckId = 0;

function seedDeck(): void {
  db.exec('DELETE FROM decks');
  deckId = Number(db.prepare("INSERT INTO decks(title) VALUES ('Graph deck')").run().lastInsertRowid);
}

function seedMaterial(name: string): number {
  return Number(db.prepare('INSERT INTO materials(deck_id, kind, name, page_count, status) VALUES (?, ?, ?, 10, ?)').run(deckId, 'pdf', name, 'ready').lastInsertRowid);
}

function seedConcept(materialId: number, name: string, page: number | null = null, summary: string | null = null): number {
  return Number(
    db.prepare('INSERT INTO concepts(deck_id, material_id, name, summary, source_page, theta, attempts) VALUES (?,?,?,?,?,?,?)').run(deckId, materialId, name, summary, page, 0, 0).lastInsertRowid,
  );
}

beforeEach(() => {
  seedDeck();
  chatJSON.mockReset();
  aiOn.mockImplementation(() => true);
});

describe('lexical edges (offline)', () => {
  it('links similar concepts across chapters, earlier chapter first', async () => {
    const m1 = seedMaterial('Ch1.pdf');
    const m2 = seedMaterial('Ch2.pdf');
    const a = seedConcept(m1, 'Krebs cycle overview', null, 'mitochondrial energy pathway');
    const b = seedConcept(m2, 'Krebs cycle steps', null, 'mitochondrial energy pathway detail');
    // Same-chapter twins must never produce an edge.
    seedConcept(m1, 'Krebs cycle mirror', null, 'mitochondrial energy pathway');

    aiOn.mockImplementation(() => false); // lexical builder must stand alone
    chatJSON.mockRejectedValue(new Error('offline — AI must not be called for lexical-only work'));
    const added = await runEdgePass(deckId);
    // Both Ch1 concepts match the Ch2 one (cross-material ✓) — but never each other.
    expect(added).toBe(2);

    const edges = listEdges(deckId);
    expect(edges).toHaveLength(2);
    expect(edges.every((e) => e.source === 'lexical')).toBe(true);
    expect(edges.every((e) => e.to.id === b && e.from.id !== b)).toBe(true); // material id order: Ch1 → Ch2
    expect(edges.some((e) => e.from.id === a)).toBe(true);
    const sameChapter = edges.filter((e) => e.from.id === a && e.to.id === a);
    expect(sameChapter).toHaveLength(0); // same-chapter pairs are never linked
    expect(chatJSON).not.toHaveBeenCalled();
  });

  it('caps the graph at 15 edges per pass', async () => {
    const m1 = seedMaterial('Ch1.pdf');
    const m2 = seedMaterial('Ch2.pdf');
    for (let i = 0; i < 18; i++) {
      seedConcept(m1, `concept ${i} shared theme alpha`);
      seedConcept(m2, `concept ${i} shared theme alpha extra`);
    }
    aiOn.mockImplementation(() => false); // isolate the lexical builder
    const added = await runEdgePass(deckId);
    expect(added).toBe(15);
    expect(listEdges(deckId)).toHaveLength(15);
  });
});

describe('mastery gate', () => {
  it('reports a blocker until the prerequisite is mastered, then clears', async () => {
    const m1 = seedMaterial('Ch1.pdf');
    const m2 = seedMaterial('Ch2.pdf');
    const a = seedConcept(m1, 'Cell membrane basics');
    const b = seedConcept(m2, 'Membrane transport');
    // High lexical overlap → edge a → b.
    db.prepare('UPDATE concepts SET summary = ? WHERE id IN (?,?)').run('phospholipid bilayer selective barrier', a, b);
    aiOn.mockImplementation(() => false);
    await runEdgePass(deckId);

    const held = topicBlockers([b]);
    expect(held).toHaveLength(1);
    expect(held[0].concept_id).toBe(a);
    expect(held[0].mastery).toBeLessThan(MASTERY_GATE);
    expect(blockerMessage(held)).toContain('Cell membrane basics');
    expect(blockerMessage(held)).toContain('Locked');

    db.prepare('UPDATE concepts SET theta = 3, attempts = 5 WHERE id = ?').run(a);
    expect(masteryOf(3, 5)).toBeGreaterThanOrEqual(MASTERY_GATE);
    expect(topicBlockers([b])).toEqual([]);
    expect(topicBlockers([])).toEqual([]);
    // need(cond, blockerMessage(held)) evaluates the message eagerly — empty must not throw.
    expect(() => blockerMessage([])).not.toThrow();
  });

  it('maps a topic page window to its concepts (null window = no gate)', async () => {
    const m = seedMaterial('Ch1.pdf');
    const inRange = seedConcept(m, 'In range', 5);
    seedConcept(m, 'Out of range', 30);
    expect(topicConceptIds(m, 1, 10)).toEqual([inRange]);
    expect(topicConceptIds(m, null, 10)).toEqual([]);
  });

  it('cascade-deletes edges with their concept (blockers vanish with the source)', async () => {
    const m1 = seedMaterial('Ch1.pdf');
    const m2 = seedMaterial('Ch2.pdf');
    const a = seedConcept(m1, 'Prereq concept x');
    const b = seedConcept(m2, 'Dependent concept x');
    db.prepare('UPDATE concepts SET summary = ? WHERE id IN (?,?)').run('shared wording for overlap test', a, b);
    aiOn.mockImplementation(() => false);
    await runEdgePass(deckId);
    expect(topicBlockers([b])).toHaveLength(1);

    db.prepare('DELETE FROM concepts WHERE id = ?').run(a); // FK cascade
    expect(listEdges(deckId)).toHaveLength(0);
    expect(topicBlockers([b])).toEqual([]);
  });
});

describe('AI edges + synthesis', () => {
  function mockAI(edges: { from: number; to: number }[], questions: unknown[] = []) {
    chatJSON.mockImplementation((system: string) => {
      if (system.includes('prerequisite relationships')) return Promise.resolve({ edges });
      if (system.includes('SYNTHESIS')) return Promise.resolve({ questions });
      throw new Error(`unexpected prompt: ${system.slice(0, 60)}`);
    });
  }

  it('accepts only in-range cross-material indexes and caches against re-ingest', async () => {
    const m1 = seedMaterial('Ch1.pdf');
    const m2 = seedMaterial('Ch2.pdf');
    const a = seedConcept(m1, 'Photosynthesis light reactions');
    const b = seedConcept(m2, 'Calvin cycle carbon fixation');
    const c2 = seedConcept(m2, 'Stomata regulation'); // same material as b → must be rejected

    mockAI([
      { from: 0, to: 1 }, // valid (list order = concept id order)
      { from: 1, to: 2 }, // same material → rejected
      { from: 99, to: 0 }, // invented index → rejected
      { from: 0, to: 0 }, // self → rejected
    ]);
    const added = await runEdgePass(deckId);
    const aiEdges = listEdges(deckId).filter((e) => e.source === 'ai');
    expect(aiEdges).toHaveLength(1);
    expect(aiEdges[0].from.id).toBe(a);
    expect(aiEdges[0].to.id).toBe(b);
    expect(listEdges(deckId).some((e) => e.from.id === c2 || e.to.id === c2)).toBe(false);
    expect(added).toBeGreaterThanOrEqual(1);

    const aiCalls = () => chatJSON.mock.calls.filter(([s]) => String(s).includes('prerequisite relationships')).length;
    expect(aiCalls()).toBe(1);
    await runEdgePass(deckId); // same concept set → cached, no second edge call, nothing new
    expect(aiCalls()).toBe(1);
    expect(chatJSON.mock.calls.filter(([s]) => String(s).includes('SYNTHESIS'))).toHaveLength(1); // only the first pass had fresh edges
  });

  it('stores synthesis questions on the target concept, level 4–5, deduped', async () => {
    const m1 = seedMaterial('Ch1.pdf');
    const m2 = seedMaterial('Ch2.pdf');
    seedConcept(m1, 'Enzyme kinetics basics');
    const b = seedConcept(m2, 'Michaelis-Menten application');
    const stem = 'How do enzyme kinetics basics from chapter one explain the Michaelis-Menten application seen in chapter two?';
    mockAI(
      [{ from: 0, to: 1 }],
      [
        {
          type: 'recall',
          concept: 'Michaelis-Menten application',
          level: 4,
          stem,
          answer: 'The Michaelis-Menten model describes how reaction rate saturates as substrate concentration rises toward Vmax.',
          explanation: 'Connect Km to substrate levels.',
        },
        { type: 'mc', concept: 'Enzyme kinetics basics', level: 4, stem: "Wrong target — must be the edge's B concept.", options: ['a', 'b', 'c', 'd'], answer: 0 }, // wrong concept → dropped
        { type: 'recall', concept: 'Michaelis-Menten application', level: 2, stem: 'Too easy level two synthesis stem here.', explanation: 'x' }, // level → dropped
      ],
    );
    await runEdgePass(deckId);

    const rows = db.prepare("SELECT concept_id, material_id, level, json_extract(payload,'$.stem') AS stem FROM questions WHERE deck_id = ?").all(deckId) as {
      concept_id: number;
      material_id: number;
      level: number;
      stem: string;
    }[];
    expect(rows).toHaveLength(1);
    expect(rows[0].concept_id).toBe(b);
    expect(rows[0].material_id).toBe(m2);
    expect(rows[0].level).toBe(4);
    expect(rows[0].stem).toBe(stem);

    // Same stem already in the bank → no duplicate ships.
    db.prepare('DELETE FROM questions WHERE deck_id = ?').run(deckId);
    db.prepare("INSERT INTO questions(deck_id, material_id, concept_id, type, level, payload, status) VALUES (?,?,?,?,?,?, 'active')").run(deckId, m2, b, 'recall', 4, JSON.stringify({ stem }));
    mockAI([{ from: 0, to: 1 }], [{ type: 'recall', concept: 'Michaelis-Menten application', level: 5, stem, explanation: 'dup' }]);
    // Force a fresh edge by removing it first (cache would otherwise short-circuit).
    db.prepare('DELETE FROM concept_edges').run();
    await runEdgePass(deckId);
    const after = db.prepare('SELECT COUNT(*) AS n FROM questions WHERE deck_id = ?').get(deckId) as { n: number };
    expect(after.n).toBe(1); // the dup was skipped, nothing else added
  });

  it('never throws and spends nothing when offline', async () => {
    seedMaterial('Ch1.pdf');
    seedMaterial('Ch2.pdf');
    aiOn.mockImplementation(() => false);
    chatJSON.mockRejectedValue(new Error('must not be called'));
    await expect(runEdgePass(deckId)).resolves.toBe(0);
    expect(chatJSON).not.toHaveBeenCalled();
  });
});
