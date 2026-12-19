import { createEmptyCard } from 'ts-fsrs';
import { db } from './db.ts';
import { CLOUD_FILES } from './env.ts';
import { CLOUD_KEY, deleteFile, newFileKey, saveFile } from './files.ts';
import { HttpError, pdfPageCount } from './pdf.ts';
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
  const existingStems = (db.prepare(`SELECT json_extract(payload,'$.stem') AS stem FROM questions WHERE ${scope}`).all(scopeArg) as { stem: string }[]).map((r) => r.stem);
  const existingFronts = new Set((db.prepare(`SELECT front FROM cards WHERE ${scope}`).all(scopeArg) as { front: string }[]).map((r) => r.front.toLowerCase().trim()));
  const insQ = db.prepare('INSERT INTO questions(deck_id, material_id, concept_id, type, level, payload, source_page, source_quote, difficulty) VALUES (?,?,?,?,?,?,?,?,?)');
  const insC = db.prepare('INSERT INTO cards(deck_id, material_id, concept_id, front, back, source_page, fsrs, due, state) VALUES (?,?,?,?,?,?,?,?,0)');

  // Page texts for quote-verified attribution (loaded lazily, once per call).
  let matPages: PageTextRow[] | null = null;
  const pagesOf = (): PageTextRow[] => (matPages ??= materialId ? (db.prepare('SELECT page_no, text FROM pages WHERE material_id = ? ORDER BY page_no').all(materialId) as PageTextRow[]) : []);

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
      const verifiedPage = q.quote ? findQuotePage(pagesOf(), q.quote, q.page ?? null) : null;
      insQ.run(deckId, materialId, concepts.ensure(q.concept), q.type, q.level, JSON.stringify(payloadOf(q)), verifiedPage ?? q.page ?? null, q.quote ?? null, (q.level - 3) * 0.6);
      nq++;
    }
  });
  tx();
  return { questions: nq, cards: nc };
}

export interface PageTextRow {
  page_no: number;
  text: string;
}

const normSearchText = (t: string) => t.toLowerCase().replace(/\s+/g, ' ').trim();

/**
 * Which page actually contains this verbatim quote? Generator-claimed page numbers are
 * unreliable (an out-of-range claim gets clamped to the chunk's first page upstream),
 * so the quote — required to be verbatim from the supporting page — is the ground truth.
 * Nearest to the claimed page wins when a quote appears on several pages.
 */
export function findQuotePage(pages: PageTextRow[], quote: string, claimed: number | null): number | null {
  const needle = normSearchText(quote);
  if (needle.length < 12) return null;
  const hits = pages.filter((p) => normSearchText(p.text).includes(needle)).map((p) => p.page_no);
  if (!hits.length) return null;
  if (claimed != null && hits.includes(claimed)) return claimed;
  let best = hits[0];
  for (const h of hits) if (claimed == null || Math.abs(h - claimed) < Math.abs(best - claimed)) best = h;
  return best;
}

function payloadOf(q: GenQuestion) {
  const { stem, options, answer, answers, accept, explanation, option_explanations } = q;
  return { stem, options, answer, answers, accept, explanation, option_explanations };
}

/**
 * Re-attach an original PDF to an existing source whose file was lost (e.g. uploaded
 * before cloud storage was connected, then wiped with the server disk). Questions,
 * cards and progress are untouched — only the stored file bytes are replaced.
 * The replacement must have the same page count as the original upload.
 * `adoptedKey` lets an already-stored cloud upload be reused as-is (no re-save).
 */
export async function restoreMaterialFile(materialId: number, bytes: Uint8Array, adoptedKey?: string | null): Promise<string> {
  const m = db.prepare('SELECT id, kind, page_count, file_name FROM materials WHERE id = ?').get(materialId) as
    { id: number; kind: string; page_count: number | null; file_name: string | null } | undefined;
  if (!m) throw new HttpError(404, 'That source no longer exists.');
  if (m.kind !== 'pdf') throw new HttpError(400, 'Only PDF sources can have their original file restored.');
  let pages: number;
  try {
    pages = await pdfPageCount(bytes);
  } catch {
    throw new HttpError(400, 'That file could not be read as a PDF.');
  }
  if (m.page_count && pages !== m.page_count)
    throw new HttpError(
      400,
      `This PDF has ${pages} pages, but this source was made from a ${m.page_count}-page PDF. Upload the matching file — for a cut source, re-cut the same page range from the full PDF first (Katana can do that).`,
    );
  const adopt = adoptedKey && CLOUD_FILES && CLOUD_KEY.test(adoptedKey) ? adoptedKey : null;
  const key = adopt ?? newFileKey('pdf');
  if (!adopt) await saveFile(key, bytes, 'application/pdf');
  db.prepare('UPDATE materials SET file_name = ? WHERE id = ?').run(key, m.id);
  if (m.file_name && m.file_name !== key) await deleteFile(m.file_name).catch(() => undefined);
  return key;
}
