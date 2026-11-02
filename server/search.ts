/**
 * Full-text search over the FTS5 `search` table (see db.ts migration 5).
 *
 * The index holds source pages, flashcards, questions, concepts and generated guides,
 * kept in sync by triggers. Snippets wrap matched terms in \u0001…\u0002 markers so the
 * client can render highlights without ever treating stored text as HTML.
 */
import { db } from './db.ts';

export interface SearchHit {
  kind: 'page' | 'card' | 'question' | 'concept' | 'guide';
  ref: string; // row id, or "materialId:pageNo" for pages
  deckId: number;
  deckTitle: string;
  title: string; // snippet over the title column (may contain \u0001…\u0002 markers)
  snippet: string; // snippet over the body column
}

const PER_KIND_CAP = 8; // pages would otherwise drown out everything else

export function searchAll(raw: string, limit = 20): SearchHit[] {
  const tokens = raw
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean)
    .slice(0, 8);
  if (!tokens.length || tokens.join('').length < 2) return [];
  // Each token quoted (so FTS5 operators in user input are inert) and prefix-matched.
  const match = tokens.map((t) => `"${t.replaceAll('"', '""')}"*`).join(' ');

  let rows: SearchHit[];
  try {
    rows = db
      .prepare(
        `SELECT search.kind AS kind, search.ref AS ref, CAST(search.deck_id AS INTEGER) AS deckId, d.title AS deckTitle,
                snippet(search, 0, '\u0001', '\u0002', '…', 12) AS title,
                snippet(search, 1, '\u0001', '\u0002', ' … ', 16) AS snippet
         FROM search JOIN decks d ON d.id = search.deck_id
         WHERE search MATCH ?
         ORDER BY bm25(search, 3.0, 1.0) LIMIT ?`,
      )
      .all(match, limit * 3) as SearchHit[];
  } catch {
    return []; // a query FTS5 cannot parse should read as "no results", never a 500
  }

  const perKind = new Map<string, number>();
  const out: SearchHit[] = [];
  for (const r of rows) {
    const n = perKind.get(r.kind) ?? 0;
    if (n >= PER_KIND_CAP) continue;
    perKind.set(r.kind, n + 1);
    out.push(r);
    if (out.length >= limit) break;
  }
  return out;
}
