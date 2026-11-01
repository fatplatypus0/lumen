/**
 * Content-addressed cache for AI chunk generation.
 *
 * Re-ingesting the same material (retries after a quota day, re-uploads, page-range overlaps,
 * and especially the sample deck every new user creates) used to regenerate everything from
 * scratch. Results are keyed on a hash of the exact chunk content (text + page numbers), the
 * deck title (it appears in the prompt) and GEN_PROMPT_VERSION — bumping the version after a
 * prompt change invalidates stale entries automatically.
 */
import { createHash } from 'node:crypto';
import { db } from './db.ts';
import { GEN_PROMPT_VERSION } from './ai.ts';
import type { GenResult, PageText } from './types.ts';

export function chunkKey(deckTitle: string, pages: PageText[]): string {
  const h = createHash('sha256');
  h.update(`v${GEN_PROMPT_VERSION}|${deckTitle}`);
  for (const p of pages) h.update(`|${p.page_no}|`).update(p.text);
  return h.digest('hex');
}

export function getCachedGen(key: string): GenResult | null {
  const row = db.prepare('SELECT result FROM gen_cache WHERE key = ?').get(key) as { result: string } | undefined;
  if (!row) return null;
  try {
    return JSON.parse(row.result) as GenResult;
  } catch {
    return null;
  }
}

export function putCachedGen(key: string, result: GenResult, maxRows = 2000): void {
  db.prepare('INSERT OR REPLACE INTO gen_cache(key, result) VALUES (?,?)').run(key, JSON.stringify(result));
  const n = (db.prepare('SELECT COUNT(*) AS n FROM gen_cache').get() as { n: number }).n;
  if (n > maxRows) db.prepare('DELETE FROM gen_cache WHERE key IN (SELECT key FROM gen_cache ORDER BY created_at ASC, key ASC LIMIT ?)').run(n - maxRows);
}
