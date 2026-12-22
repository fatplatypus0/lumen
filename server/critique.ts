/**
 * The second-model quality pass every generated question faces before it ships:
 * a light LLM reviews a batch and flags duplicate / ambiguous / unanswerable /
 * giveaway stems, and flagged ids are deleted (capped at a quarter of the batch —
 * a model that flags everything is wrong by definition).
 *
 * Callers pass a `sinceId` watermark for incremental batches (top-ups, walkthrough
 * backfills, Savant preparation); `null` reviews a whole material's non-Savant bank.
 * Never fatal, and a no-op without a configured model — offline copies skip it.
 */
import { db } from './db.ts';
import { aiEnabled } from './llm.ts';
import { critiqueAI } from './ai.ts';

/**
 * Enforce the critique guardrails: only ids we actually submitted, never more than a quarter
 * of the pool (a model that flags everything is wrong by definition), first-come order.
 */
export function pickDrops(flagged: { id: number; reason: string }[], submitted: Set<number>, total: number): number[] {
  const cap = Math.floor(total * 0.25);
  const seen = new Set<number>();
  const out: number[] = [];
  for (const f of flagged) {
    if (!submitted.has(f.id) || seen.has(f.id)) continue;
    seen.add(f.id);
    if (out.length < cap) out.push(f.id);
  }
  return out;
}

/** Watermark for incremental critique batches: the highest question id of a material. */
export function maxQuestionId(materialId: number): number {
  return (db.prepare('SELECT COALESCE(MAX(id), 0) AS m FROM questions WHERE material_id = ?').get(materialId) as { m: number }).m;
}

const UNTOUCHED = `NOT EXISTS (SELECT 1 FROM attempts a WHERE a.question_id = questions.id)
                   AND NOT EXISTS (SELECT 1 FROM savant_items i WHERE i.question_id = questions.id)`;

/** Review `questions.id > sinceId` (or the whole material when sinceId is null) and drop the defective ones. */
export async function critiqueMaterial(materialId: number, sinceId: number | null = null): Promise<void> {
  if (!aiEnabled()) return;
  try {
    const rows = (
      sinceId !== null
        ? db.prepare(`SELECT id, payload FROM questions WHERE material_id = ? AND id > ? AND ${UNTOUCHED} ORDER BY id LIMIT 120`).all(materialId, sinceId)
        : db
            .prepare(
              `SELECT id, payload FROM questions WHERE material_id = ? AND status != 'savant'
               AND NOT EXISTS (SELECT 1 FROM attempts a WHERE a.question_id = questions.id)
               ORDER BY id LIMIT 120`,
            )
            .all(materialId)
    ) as { id: number; payload: string }[];
    // Small incremental batches still get reviewed; the legacy full-material pass keeps its bar.
    if (rows.length < (sinceId !== null ? 3 : 8)) return;
    const items = rows.map((r) => {
      const p = JSON.parse(r.payload) as { stem?: string; options?: string[]; answer?: unknown };
      return { id: r.id, stem: String(p.stem ?? '').slice(0, 200), options: p.options?.map((o) => o.slice(0, 80)), answer: p.answer };
    });
    const drops = pickDrops(await critiqueAI(items), new Set(items.map((i) => i.id)), items.length);
    if (!drops.length) return;
    const del = db.prepare(`DELETE FROM questions WHERE id = ? AND material_id = ? AND ${UNTOUCHED}`);
    db.transaction(() => drops.forEach((qid) => del.run(qid, materialId)))();
    console.log(`[critique] dropped ${drops.length}/${items.length} defective questions (material ${materialId})`);
  } catch (e) {
    console.warn('[critique] pass skipped:', e instanceof Error ? e.message : e); // never fatal
  }
}
