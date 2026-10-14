import { createEmptyCard } from 'ts-fsrs';
import { db } from './db.ts';
import type { GenQuestion, GenResult } from './types.ts';

const tokenSet = (s: string) => new Set(s.toLowerCase().match(/[a-z0-9]+/g) ?? []);
export function jaccard(a: string, b: string): number {
  const A = tokenSet(a);
  const B = tokenSet(b);
  if (!A.size || !B.size) return 0;
  let inter = 0;
  for (const x of A) if (B.has(x)) inter++;
  return inter / (A.size + B.size - inter);
}

function conceptResolver(deckId: number, materialId: number | null) {
  const existing = db.prepare('SELECT id, name FROM concepts WHERE deck_id = ?').all(deckId) as { id: number; name: string }[];
  const byName = new Map(existing.map((c) => [c.name.toLowerCase(), c.id]));
  const insert = db.prepare('INSERT INTO concepts(deck_id, material_id, name, summary, importance, source_page) VALUES (?,?,?,?,?,?)');
  return {
    ensure(name: string | undefined, summary?: string, importance = 3, page?: number): number | null {
      if (!name) return null;
      const key = name.toLowerCase().trim();
      const hit = byName.get(key);
      if (hit) return hit;
      // fuzzy match to an existing concept
      for (const [n, id] of byName) if (jaccard(n, key) >= 0.75) return id;
      const id = Number(insert.run(deckId, materialId, name.trim(), summary ?? null, importance, page ?? null).lastInsertRowid);
      byName.set(key, id);
      return id;
    },
  };
}

/** Insert generated concepts, cards and questions. Skips near-duplicates. Returns counts. */
export function storeGenerated(deckId: number, materialId: number | null, gen: GenResult) {
  const concepts = conceptResolver(deckId, materialId);
  // De-duplicate within the same file (a cut copy of a file still gets its own questions).
  const scope = materialId ? 'material_id = ?' : 'deck_id = ? AND material_id IS NULL';
  const scopeArg = materialId ?? deckId;
  const existingStems = (db.prepare(`SELECT json_extract(payload,'$.stem') AS stem FROM questions WHERE ${scope}`).all(scopeArg) as { stem: string }[]).map(
    (r) => r.stem,
  );
  const existingFronts = new Set(
    (db.prepare(`SELECT front FROM cards WHERE ${scope}`).all(scopeArg) as { front: string }[]).map((r) => r.front.toLowerCase().trim()),
  );
  const insQ = db.prepare(
    'INSERT INTO questions(deck_id, material_id, concept_id, type, level, payload, source_page, source_quote, difficulty) VALUES (?,?,?,?,?,?,?,?,?)',
  );
  const insC = db.prepare('INSERT INTO cards(deck_id, material_id, concept_id, front, back, source_page, fsrs, due, state) VALUES (?,?,?,?,?,?,?,?,0)');

  let nq = 0;
  let nc = 0;
  const tx = db.transaction(() => {
    for (const c of gen.concepts) concepts.ensure(c.name, c.summary, c.importance, c.page);
    for (const card of gen.cards) {
      const key = card.front.toLowerCase().trim();
      if (existingFronts.has(key)) continue;
      existingFronts.add(key);
      const fsrs = createEmptyCard(new Date());
      insC.run(deckId, materialId, concepts.ensure(card.concept), card.front, card.back, card.page ?? null, JSON.stringify(fsrs), new Date().toISOString());
      nc++;
    }
    for (const q of gen.questions) {
      if (existingStems.some((s) => s && jaccard(s, q.stem) >= 0.82)) continue;
      existingStems.push(q.stem);
      insQ.run(
        deckId,
        materialId,
        concepts.ensure(q.concept),
        q.type,
        q.level,
        JSON.stringify(payloadOf(q)),
        q.page ?? null,
        q.quote ?? null,
        (q.level - 3) * 0.6,
      );
      nq++;
    }
  });
  tx();
  return { questions: nq, cards: nc };
}

function payloadOf(q: GenQuestion) {
  const { stem, options, answer, answers, accept, explanation, option_explanations } = q;
  return { stem, options, answer, answers, accept, explanation, option_explanations };
}
