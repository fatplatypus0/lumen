/**
 * Concept graph: cross-material prerequisite edges + the mastery gate that holds
 * a locked subtopic until its prerequisites are known.
 *
 * Design notes:
 * - Edges are CROSS-MATERIAL ONLY (same-chapter links add noise: a chapter's own
 *   concepts unlock in syllabus order anyway). Single-material decks → zero edges,
 *   zero gating.
 * - Direction follows materials.id order: the earlier chapter is the prerequisite.
 * - Two builders run per ingest: lexical (offline, token jaccard on name+summary)
 *   and AI (one indexed-list chatJSON call, results cached against re-ingest).
 * - The gate: a locked topic whose concepts have an incoming edge from a concept
 *   with mastery < MASTERY_GATE cannot start/advance. Concept deletion cascades
 *   (FK ON DELETE CASCADE), so blockers disappear with their source.
 * - New edges spark synthesis questions: AI-only, cross-material reasoning
 *   ("How does Ch.A's X explain Ch.B's Y?"), critiqued before shipping like every
 *   other generated batch.
 */
import { createHash } from 'node:crypto';
import { db } from './db.ts';
import { masteryOf } from './grading.ts';
import { aiEnabled, chatJSON } from './llm.ts';
import { critiqueMaterial, maxQuestionId } from './critique.ts';
import { normalizeQuestion } from './ai.ts';
import { storeGenerated } from './store.ts';
import type { GenQuestion } from './types.ts';

/** Prerequisites below this mastery keep the dependent subtopic locked. */
export const MASTERY_GATE = 0.6;
/** Cap per builder per pass — a graph you can read beats a hairball. */
const EDGE_CAP = 15;
const JACCARD_MIN = 0.45;
const EDGE_PROMPT_VERSION = 1;

interface ConceptRow {
  id: number;
  material_id: number | null;
  name: string;
  summary: string | null;
  theta: number;
  attempts: number;
}

export interface Blocker {
  concept_id: number;
  name: string;
  mastery: number;
}

export interface EdgeInfo {
  id: number;
  kind: string;
  source: string;
  from: { id: number; name: string; mastery: number; material: string | null };
  to: { id: number; name: string; mastery: number; material: string | null };
}

function deckConcepts(deckId: number): ConceptRow[] {
  return db.prepare('SELECT id, material_id, name, summary, theta, attempts FROM concepts WHERE deck_id = ? AND material_id IS NOT NULL ORDER BY id').all(deckId) as ConceptRow[];
}

function tokens(row: { name: string; summary: string | null }): Set<string> {
  return new Set(`${row.name} ${row.summary ?? ''}`.toLowerCase().match(/[a-z0-9]+/g) ?? []);
}

function jaccard(a: Set<string>, b: Set<string>): number {
  if (!a.size || !b.size) return 0;
  let shared = 0;
  for (const t of a) if (b.has(t)) shared++;
  return shared / (a.size + b.size - shared);
}

// ---------------------------------------------------------------- gating

/** Concepts of a material that were sourced inside the topic's page window. */
export function topicConceptIds(materialId: number, pageFrom: number | null, pageTo: number | null): number[] {
  if (pageFrom == null || pageTo == null) return [];
  return (db.prepare('SELECT id FROM concepts WHERE material_id = ? AND source_page BETWEEN ? AND ?').all(materialId, pageFrom, pageTo) as { id: number }[]).map((r) => r.id);
}

/** Incoming prerequisite concepts not yet mastered (empty = open gate). */
export function topicBlockers(conceptIds: number[]): Blocker[] {
  if (!conceptIds.length) return [];
  const rows = db
    .prepare(
      `SELECT c.id, c.name, c.theta, c.attempts FROM concept_edges e
       JOIN concepts c ON c.id = e.from_concept
       WHERE e.to_concept IN (${conceptIds.map(() => '?').join(',')})`,
    )
    .all(...conceptIds) as { id: number; name: string; theta: number; attempts: number }[];
  return rows
    .map((r) => ({ concept_id: r.id, name: r.name, mastery: masteryOf(r.theta, r.attempts) }))
    .filter((b) => b.mastery < MASTERY_GATE)
    .sort((a, b) => a.mastery - b.mastery);
}

/** 409 message for a held start/advance. */
export function blockerMessage(blockers: Blocker[]): string {
  if (!blockers.length) return 'That step isn’t available right now.'; // callers may build the message eagerly
  const first = blockers[0].name;
  const extra = blockers.length - 1;
  return `Locked: master “${first}”${extra > 0 ? ` (and ${extra} more)` : ''} first.`;
}

// ---------------------------------------------------------------- building

function insertEdges(pairs: { from: number; to: number }[], source: string): number {
  const ins = db.prepare('INSERT OR IGNORE INTO concept_edges(from_concept, to_concept, kind, source) VALUES (?,?,?,?)');
  let added = 0;
  db.transaction(() => {
    for (const p of pairs) added += ins.run(p.from, p.to, 'prereq', source).changes;
  })();
  return added;
}

/** Offline builder: similar concepts across chapters, direction = ingest order. */
function lexicalEdges(concepts: ConceptRow[]): { from: number; to: number }[] {
  const scored: { pair: { from: number; to: number }; score: number }[] = [];
  for (let i = 0; i < concepts.length; i++) {
    for (let j = i + 1; j < concepts.length; j++) {
      const a = concepts[i];
      const b = concepts[j];
      if (a.material_id === b.material_id) continue; // cross-material only
      const score = jaccard(tokens(a), tokens(b));
      if (score < JACCARD_MIN) continue;
      // Earlier chapter is the prerequisite.
      const [from, to] = a.material_id! < b.material_id! ? [a, b] : [b, a];
      scored.push({ pair: { from: from.id, to: to.id }, score });
    }
  }
  scored.sort((x, y) => y.score - x.score);
  return scored.slice(0, EDGE_CAP).map((s) => s.pair);
}

function cacheGet<T>(key: string): T | null {
  const row = db.prepare('SELECT result FROM gen_cache WHERE key = ?').get(key) as { result: string } | undefined;
  if (!row) return null;
  try {
    return JSON.parse(row.result) as T;
  } catch {
    return null;
  }
}

function cachePut(key: string, value: unknown): void {
  db.prepare('INSERT OR REPLACE INTO gen_cache(key, result) VALUES (?,?)').run(key, JSON.stringify(value));
  const n = (db.prepare('SELECT COUNT(*) AS n FROM gen_cache').get() as { n: number }).n;
  if (n > 2000) db.prepare('DELETE FROM gen_cache WHERE key IN (SELECT key FROM gen_cache ORDER BY created_at ASC, key ASC LIMIT ?)').run(n - 2000);
}

/** AI builder: one indexed-list call; cached on the concept set so re-ingests cost nothing. */
async function aiEdges(deckId: number, concepts: ConceptRow[]): Promise<{ from: number; to: number }[]> {
  const list = concepts.map((c, i) => ({ i, name: c.name, summary: c.summary ?? '', material: c.material_id }));
  const fingerprint = createHash('sha256')
    .update(`v${EDGE_PROMPT_VERSION}|${deckId}|` + list.map((c) => `${c.i}:${c.name}:${c.summary.length}`).join('|'))
    .digest('hex');
  const key = `edges:${fingerprint}`;
  const cached = cacheGet<{ from: number; to: number }[]>(key);
  if (cached) {
    const live = new Set(concepts.map((c) => c.id));
    return cached.filter((p) => live.has(p.from) && live.has(p.to)); // concept ids may have churned
  }

  const raw = await chatJSON<{ edges: { from: number; to: number }[] }>(
    'You map prerequisite relationships between study concepts. "A edges to B" means A must be understood before B. Only relate concepts from DIFFERENT materials/chapters. Return JSON: {"edges":[{"from":<index>,"to":<index>}]} — at most 15, indexes into the provided list, no explanation.',
    JSON.stringify({ concepts: list }),
  );
  const byIndex = new Map(list.map((c) => [c.i, c]));
  const seen = new Set<string>();
  const out: { from: number; to: number }[] = [];
  for (const e of Array.isArray(raw?.edges) ? raw.edges : []) {
    const a = byIndex.get(Number(e.from));
    const b = byIndex.get(Number(e.to));
    if (!a || !b || a.i === b.i) continue; // invented or self index
    if (a.material === b.material) continue; // cross-material only, server-enforced
    const k = `${a.i}->${b.i}`;
    if (seen.has(k)) continue;
    seen.add(k);
    out.push({ from: a.i, to: b.i });
    if (out.length >= EDGE_CAP) break;
  }
  const resolved = out.map((e) => ({ from: concepts[e.from].id, to: concepts[e.to].id }));
  cachePut(key, resolved);
  return resolved;
}

// ---------------------------------------------------------------- synthesis

async function synthesisQuestions(deckId: number, newPairs: { from: number; to: number }[]): Promise<void> {
  if (!newPairs.length || !aiEnabled()) return;
  const concepts = new Map(deckConcepts(deckId).map((c) => [c.id, c]));
  const edges = newPairs
    .map((p) => ({ a: concepts.get(p.from), b: concepts.get(p.to) }))
    .filter((e): e is { a: ConceptRow; b: ConceptRow } => !!e.a && !!e.b)
    .slice(0, 8);
  if (!edges.length) return;

  const before = new Map<number, number>();
  for (const e of edges) if (!before.has(e.b.material_id!)) before.set(e.b.material_id!, maxQuestionId(e.b.material_id!));

  const allowed = new Set(edges.map((e) => e.b.name));
  const raw = await chatJSON<{ questions: GenQuestion[] }>(
    'You write SYNTHESIS exam questions that force cross-chapter reasoning: "How does concept A (chapter 1) explain or cause concept B (chapter 2)?". One question per given pair. Levels must be 4 or 5 (hard). Return JSON: {"questions":[{"type":"recall"|"mc"|"tf","concept":"<exact B name>","level":4|5,"stem":"...","options":[...4]?, "answer":<option index> or "<8-160 word model answer for recall>","explanation":"..."}]}. Use each concept name EXACTLY as given.',
    JSON.stringify({ pairs: edges.map((e) => ({ from: { name: e.a.name, summary: e.a.summary }, to: { name: e.b.name, summary: e.b.summary } })) }),
  );

  const existing = new Set(
    (db.prepare("SELECT json_extract(payload,'$.stem') AS s FROM questions WHERE deck_id = ?").all(deckId) as { s: string | null }[]).map((r) => (r.s ?? '').trim().toLowerCase()),
  );
  const kept: GenQuestion[] = [];
  for (const q of Array.isArray(raw?.questions) ? raw.questions : []) {
    if (!q || typeof q.stem !== 'string' || q.stem.trim().length < 20) continue;
    if (typeof q.concept !== 'string' || !allowed.has(q.concept)) continue; // must target the edge's B concept
    const level = Number(q.level);
    if (!(level >= 4 && level <= 5)) continue;
    const norm = normalizeQuestion({ ...q, level }, [], undefined);
    if (!norm) continue;
    const stemKey = norm.stem.trim().toLowerCase();
    if (existing.has(stemKey)) continue; // dedupe against the bank and within the batch
    existing.add(stemKey);
    kept.push({ ...norm, level });
  }
  if (!kept.length) return;

  const byMaterial = new Map<number, GenQuestion[]>();
  for (const q of kept) {
    const mat = edges.find((e) => e.b.name === q.concept)!.b.material_id!;
    (byMaterial.get(mat) ?? byMaterial.set(mat, []).get(mat)!).push(q);
  }
  for (const [mat, questions] of byMaterial) {
    storeGenerated(deckId, mat, { concepts: [], cards: [], questions });
    await critiqueMaterial(mat, before.get(mat) ?? maxQuestionId(mat)); // quality pass before the bank ships
  }
}

// ---------------------------------------------------------------- entry point

/**
 * Rebuild the graph for a deck (lexical always, AI when configured) and generate
 * synthesis questions for edges that are NEW this call. Idempotent; never throws.
 * Returns the number of edges added.
 */
export async function runEdgePass(deckId: number): Promise<number> {
  try {
    const concepts = deckConcepts(deckId);
    if (concepts.length < 2) return 0;

    const before = new Set((db.prepare("SELECT from_concept || '>' || to_concept AS k FROM concept_edges").all() as { k: string }[]).map((r) => r.k));
    let added = insertEdges(lexicalEdges(concepts), 'lexical');
    if (aiEnabled()) added += insertEdges(await aiEdges(deckId, concepts), 'ai');
    if (added && aiEnabled()) {
      // Fresh this pass (either builder) → one synthesis batch; nothing new → no tokens.
      const fresh = (db.prepare('SELECT from_concept AS f, to_concept AS t FROM concept_edges').all() as { f: number; t: number }[])
        .filter((r) => !before.has(`${r.f}>${r.t}`))
        .map((r) => ({ from: r.f, to: r.t }));
      await synthesisQuestions(deckId, fresh);
    }
    if (added) console.log(`[edges] deck ${deckId}: +${added} prerequisite edge(s)`);
    return added;
  } catch (e) {
    console.warn('[edges] pass failed (non-fatal):', e instanceof Error ? e.message : e);
    return 0;
  }
}

/** Insights payload: every edge with both endpoints' mastery and material. */
export function listEdges(deckId: number): EdgeInfo[] {
  const rows = db
    .prepare(
      `SELECT e.id, e.kind, e.source,
              f.id AS f_id, f.name AS f_name, f.theta AS f_theta, f.attempts AS f_att, mf.name AS f_mat,
              t.id AS t_id, t.name AS t_name, t.theta AS t_theta, t.attempts AS t_att, mt.name AS t_mat
       FROM concept_edges e
       JOIN concepts f ON f.id = e.from_concept
       JOIN concepts t ON t.id = e.to_concept
       LEFT JOIN materials mf ON mf.id = f.material_id
       LEFT JOIN materials mt ON mt.id = t.material_id
       WHERE f.deck_id = ? ORDER BY e.id`,
    )
    .all(deckId) as Record<string, number | string | null>[];
  return rows.map((r) => ({
    id: Number(r.id),
    kind: String(r.kind),
    source: String(r.source),
    from: { id: Number(r.f_id), name: String(r.f_name), mastery: masteryOf(Number(r.f_theta), Number(r.f_att)), material: r.f_mat == null ? null : String(r.f_mat) },
    to: { id: Number(r.t_id), name: String(r.t_name), mastery: masteryOf(Number(r.t_theta), Number(r.t_att)), material: r.t_mat == null ? null : String(r.t_mat) },
  }));
}
