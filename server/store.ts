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
  const insert = db.prepare('INSERT INTO concepts(deck_id, material_id, name, summary, importance, source_page, attribution, attribution_confidence) VALUES (?,?,?,?,?,?,?,?)');
  return {
    ensure(name: string | undefined, summary?: string, importance = 3, page?: number): number | null {
      if (!name) return null;
      const key = name.toLowerCase().trim();
      const hit = byName.get(key);
      if (hit) return hit;
      // fuzzy match to an existing concept
      for (const [n, id] of byName) if (jaccard(n, key) >= 0.75) return id;
      const id = Number(insert.run(deckId, materialId, name.trim(), summary ?? null, importance, page ?? null, page != null ? 'claimed' : null, page != null ? 0.4 : null).lastInsertRowid);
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
  const insQ = db.prepare(
    'INSERT INTO questions(deck_id, material_id, concept_id, type, level, payload, source_page, source_quote, attribution, attribution_confidence, evidence_offset, difficulty, figure_id) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)',
  );
  const insC = db.prepare(
    'INSERT INTO cards(deck_id, material_id, concept_id, front, back, source_page, attribution, attribution_confidence, fsrs, due, state, figure_id) VALUES (?,?,?,?,?,?,?,?,?,?,0,?)',
  );

  // Stored figures for this material (loaded lazily): gen-time figureId → id + caption.
  let figMap: Map<number, string> | null = null;
  const figsOf = (): Map<number, string> =>
    (figMap ??= new Map((materialId ? (db.prepare('SELECT id, caption FROM figures WHERE material_id = ?').all(materialId) as { id: number; caption: string }[]) : []).map((f) => [f.id, f.caption])));
  const figureOf = (figureId?: number) => {
    if (figureId == null) return null;
    const caption = figsOf().get(figureId);
    return caption != null ? { id: figureId, caption } : null; // unknown/stale id → no image, keep the item
  };

  // Page texts for quote-verified attribution (loaded lazily, once per call).
  let matPages: PageTextRow[] | null = null;
  const pagesOf = (): PageTextRow[] => (matPages ??= materialId ? (db.prepare('SELECT page_no, text FROM pages WHERE material_id = ? ORDER BY page_no').all(materialId) as PageTextRow[]) : []);
  let matPrep: PreparedPages | null = null;
  const prepOf = (): PreparedPages => (matPrep ??= preparePages(pagesOf()));

  let nq = 0;
  let nc = 0;
  const tx = db.transaction(() => {
    for (const c of gen.concepts) concepts.ensure(c.name, c.summary, c.importance, c.page);
    for (const card of gen.cards) {
      const key = card.front.toLowerCase().trim();
      if (existingFronts.has(key)) continue;
      existingFronts.add(key);
      const fsrs = createEmptyCard(new Date());
      const cardAttr = bestTokenPage(pagesOf(), `${card.front} ${card.back}`, card.page ?? null, prepOf());
      const cardPage = cardAttr?.page ?? card.page ?? null;
      const cardFig = figureOf(card.figureId);
      insC.run(
        deckId,
        materialId,
        concepts.ensure(card.concept),
        card.front,
        card.back,
        cardPage,
        cardAttr ? 'fuzzy' : card.page != null ? 'claimed' : null,
        cardAttr ? cardAttr.confidence : card.page != null ? 0.4 : null,
        JSON.stringify(fsrs),
        new Date().toISOString(),
        cardFig?.id ?? null,
      );
      nc++;
    }
    for (const q of gen.questions) {
      if (existingStems.some((s) => s && jaccard(s, q.stem) >= 0.82)) continue;
      existingStems.push(q.stem);
      const attr = q.quote ? findQuoteAttributionPrepared(prepOf(), q.quote, q.page ?? null) : null;
      const qFig = figureOf(q.figureId);
      insQ.run(
        deckId,
        materialId,
        concepts.ensure(q.concept),
        q.type,
        q.level,
        JSON.stringify(payloadOf(q, qFig)),
        attr?.page ?? q.page ?? null,
        q.quote ?? null,
        attr?.method ?? (q.page != null ? 'claimed' : null),
        attr?.confidence ?? (q.page != null ? 0.4 : null),
        attr?.offset ?? null,
        (q.level - 3) * 0.6,
        qFig?.id ?? null,
      );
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

/**
 * Search normalization for quote matching. Beyond case/whitespace it folds the
 * formatting differences PDF extraction and model quotes routinely introduce:
 * ligatures and other compatibility characters (NFKC), curly quotes, dash
 * variants, soft hyphens, zero-width characters, and hyphenated line breaks.
 */
const normSearchText = (t: string) =>
  t
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\u2018\u2019\u02BC]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2010-\u2015]/g, '-')
    .replace(/\u00AD/g, '')
    .replace(/(\w)-\s+(\w)/g, '$1$2')
    .replace(/[\s\u200B-\u200D\uFEFF]+/g, ' ')
    .trim();

/** Punctuation-insensitive form for the loose exact stage. */
const stripSearchText = (t: string) =>
  normSearchText(t)
    .replace(/[^\p{L}\p{N} ]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();

interface Tok {
  text: string;
  index: number;
}

const toksWithOffsets = (s: string): Tok[] => [...s.matchAll(/[\p{L}\p{N}]+/gu)].map((m) => ({ text: m[0].toLowerCase(), index: m.index ?? 0 }));

export type AttributionMethod = 'exact' | 'exact_loose' | 'fuzzy' | 'claimed' | 'concept' | 'unresolved';

export interface QuoteAttribution {
  page: number;
  method: 'exact' | 'exact_loose' | 'fuzzy';
  confidence: number;
  /** Char offset in the matching normalized page text (window start for fuzzy). */
  offset: number;
}

function pickHit<T extends { page: number }>(hits: T[], claimed: number | null, hintPage: number | null): T {
  const byPage = new Map(hits.map((h) => [h.page, h]));
  if (claimed != null && byPage.has(claimed)) return byPage.get(claimed)!;
  const pref = claimed ?? hintPage;
  if (pref != null) {
    let best = hits[0];
    for (const h of hits) if (Math.abs(h.page - pref) < Math.abs(best.page - pref)) best = h;
    return best;
  }
  return hits[0];
}

/**
 * Which page actually contains this quote, with how much confidence?
 * Generator-claimed page numbers are unreliable (an out-of-range claim gets
 * clamped to the chunk's first page upstream), so the quote — required to be
 * verbatim from the supporting page — is the ground truth. Stages, strongest
 * first: exact (normalized) → punctuation-insensitive exact → fuzzy token
 * window (>=75% of the quote's tokens, in order, inside one page window).
 * `hintPage` (e.g. the question's concept page) only breaks ties/ambiguity.
 */
export interface PreparedPages {
  /** Per page: fuzzy-stage tokens and containment token set, computed once. */
  list: { page: number; toks: Tok[]; tokenSet: Set<string> }[];
  /** All pages' normalized text joined with a sentinel; bounds map offsets back to pages. */
  joinedNorm: string;
  normBounds: { page: number; start: number; end: number }[];
  /** Same join for the punctuation-insensitive (loose) stage. */
  joinedLoose: string;
  looseBounds: { page: number; start: number; end: number }[];
  pageSet: Set<number>;
}

const PAGE_SEP = '\u0001';

const joinPages = (pages: PageTextRow[], texts: string[]) => {
  let joined = '';
  const bounds: PreparedPages['normBounds'] = [];
  texts.forEach((t, i) => {
    if (i > 0) joined += PAGE_SEP;
    const start = joined.length;
    joined += t;
    bounds.push({ page: pages[i].page_no, start, end: joined.length });
  });
  return { joined, bounds };
};

/** First hit per page for `needle` in the joined text; hits spanning a page boundary don't count. */
function findInJoined(joined: string, bounds: PreparedPages['normBounds'], needle: string): { page: number; offset: number }[] {
  const firstHit = new Map<number, number>();
  let pos = 0;
  while (firstHit.size < bounds.length) {
    const idx = joined.indexOf(needle, pos);
    if (idx < 0) break;
    let lo = 0;
    let hi = bounds.length - 1;
    let b: { page: number; start: number; end: number } | null = null;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const cand = bounds[mid];
      if (idx < cand.start) hi = mid - 1;
      else if (idx >= cand.end) lo = mid + 1;
      else {
        b = cand;
        break;
      }
    }
    if (b && idx + needle.length <= b.end) {
      if (!firstHit.has(b.page)) firstHit.set(b.page, idx - b.start);
      pos = b.end + PAGE_SEP.length; // continue from the next page
    } else {
      pos = idx + 1;
    }
  }
  return bounds.flatMap((bd) => (firstHit.has(bd.page) ? [{ page: bd.page, offset: firstHit.get(bd.page)! }] : []));
}

export function findQuoteAttributionPrepared(prep: PreparedPages, quote: string, claimed: number | null, hintPage: number | null = null): QuoteAttribution | null {
  const needle = normSearchText(quote);
  if (needle.length < 12 || !prep.list.length) return null;
  const exactHits = findInJoined(prep.joinedNorm, prep.normBounds, needle).map((h) => ({ ...h, method: 'exact' as const, confidence: 1 }));
  if (exactHits.length) return pickHit(exactHits, claimed, hintPage);

  const looseNeedle = stripSearchText(quote);
  if (looseNeedle.length >= 12) {
    const looseHits = findInJoined(prep.joinedLoose, prep.looseBounds, looseNeedle).map((h) => ({ ...h, method: 'exact_loose' as const, confidence: 0.9 }));
    if (looseHits.length) return pickHit(looseHits, claimed, hintPage);
  }

  const needleToks = toksWithOffsets(needle).map((t) => t.text);
  if (needleToks.length < 4) return null;
  const need = new Map<string, number>();
  for (const t of needleToks) need.set(t, (need.get(t) ?? 0) + 1);
  const m = needleToks.length;
  const candidates: QuoteAttribution[] = [];
  for (const p of prep.list) {
    const toks = p.toks;
    if (toks.length < m) continue;
    const win = new Map<string, number>();
    let matches = 0;
    const add = (tok: string, delta: 1 | -1) => {
      const c = win.get(tok) ?? 0;
      const nd = need.get(tok) ?? 0;
      if (delta > 0) {
        if (c < nd) matches++;
        win.set(tok, c + 1);
      } else {
        if (c <= nd) matches--;
        if (c <= 1) win.delete(tok);
        else win.set(tok, c - 1);
      }
    };
    for (let i = 0; i < m; i++) add(toks[i].text, 1);
    let bestScore = matches / m;
    let bestStart = 0;
    for (let i = m; i < toks.length; i++) {
      add(toks[i - m].text, -1);
      add(toks[i].text, 1);
      const score = matches / m;
      if (score > bestScore) {
        bestScore = score;
        bestStart = i - m + 1;
      }
    }
    if (bestScore >= 0.75) candidates.push({ page: p.page, method: 'fuzzy', confidence: Math.round(bestScore * 100) / 100, offset: toks[bestStart].index });
  }
  if (!candidates.length) return null;
  const maxScore = Math.max(...candidates.map((c) => c.confidence));
  return pickHit(
    candidates.filter((c) => c.confidence >= maxScore - 0.03),
    claimed,
    hintPage,
  );
}

export function findQuoteAttribution(pages: PageTextRow[], quote: string, claimed: number | null, hintPage: number | null = null): QuoteAttribution | null {
  if (!pages.length) return null;
  return findQuoteAttributionPrepared(preparePages(pages), quote, claimed, hintPage);
}

/** Page-only convenience wrapper (which page contains the quote, if any). */
export function findQuotePage(pages: PageTextRow[], quote: string, claimed: number | null, hintPage: number | null = null): number | null {
  return findQuoteAttribution(pages, quote, claimed, hintPage)?.page ?? null;
}

const tokenSetUnicode = (text: string) =>
  new Set(
    (text
      .normalize('NFKC')
      .toLowerCase()
      .match(/[\p{L}\p{N}]+/gu) ?? []) as string[],
  );

/**
 * Precompute everything quote resolution needs, once per walk load: normalized
 * page texts joined into single searchable strings (bounds map a match back to
 * its page), per-page tokens for fuzzy windows, and token sets for quote-less
 * containment. Resolving hundreds of questions then costs ~one indexOf per
 * question instead of re-normalizing the whole book per question.
 */
export function preparePages(pages: PageTextRow[]): PreparedPages {
  const norms = pages.map((p) => normSearchText(p.text));
  const list = pages.map((p, i) => ({ page: p.page_no, toks: toksWithOffsets(norms[i]), tokenSet: tokenSetUnicode(p.text) }));
  const norm = joinPages(pages, norms);
  const loose = joinPages(
    pages,
    pages.map((p) => stripSearchText(p.text)),
  );
  return {
    list,
    joinedNorm: norm.joined,
    normBounds: norm.bounds,
    joinedLoose: loose.joined,
    looseBounds: loose.bounds,
    pageSet: new Set(pages.map((p) => p.page_no)),
  };
}

function pageTokenContainmentPrepared(prep: PreparedPages, text: string): Map<number, number> {
  const toks = tokenSetUnicode(text);
  const out = new Map<number, number>();
  if (!toks.size) return out;
  for (const p of prep.list) {
    let hit = 0;
    for (const t of toks) if (p.tokenSet.has(t)) hit++;
    out.set(p.page, hit / toks.size);
  }
  return out;
}

/** Fraction of the text's distinct tokens present on each page (cards/concepts have no verbatim quote). */
function pageTokenContainment(pages: PageTextRow[], text: string): Map<number, number> {
  return pageTokenContainmentPrepared(preparePages(pages), text);
}

/** Conservative token-evidence page for quote-less items: only wins when it clearly beats the claim. */
function bestTokenPage(pages: PageTextRow[], text: string, claimed: number | null, prep?: PreparedPages): { page: number; confidence: number } | null {
  if (!pages.length) return null;
  const scores = prep ? pageTokenContainmentPrepared(prep, text) : pageTokenContainment(pages, text);
  let bestPage: number | null = null;
  let bestScore = 0;
  for (const [pg, sc] of scores)
    if (sc > bestScore) {
      bestScore = sc;
      bestPage = pg;
    }
  if (bestPage == null || bestScore < 0.65) return null;
  const claimedValid = claimed != null && (prep ? prep.pageSet.has(claimed) : pages.some((p) => p.page_no === claimed));
  const claimedScore = claimed != null ? (scores.get(claimed) ?? 0) : 0;
  if (claimedValid && bestPage !== claimed && bestScore < claimedScore + 0.15) return null;
  return { page: bestPage, confidence: Math.round(bestScore * 100) / 100 };
}

export interface AttributionCounts {
  exact: number;
  exact_loose: number;
  fuzzy: number;
  claimed: number;
  concept: number;
  unresolved: number;
}

const emptyAttributionCounts = (): AttributionCounts => ({ exact: 0, exact_loose: 0, fuzzy: 0, claimed: 0, concept: 0, unresolved: 0 });

export interface AttributionRepairSummary {
  questions: AttributionCounts;
  cards: AttributionCounts;
  concepts: AttributionCounts;
}

/**
 * Re-derive page attribution for one material's questions, cards, and concepts.
 * Questions with a quote are re-verified against the page texts (exact → loose
 * → fuzzy); cards/concepts (no verbatim quote) only move when token evidence
 * clearly contradicts the claimed page. Everything else is marked with how it
 * was decided (claimed/concept/unresolved) so gaps are measurable, not hidden.
 * Already-verified rows (exact/fuzzy with a still-valid page) are kept as-is.
 */
export function repairMaterialAttribution(materialId: number): AttributionRepairSummary {
  const summary: AttributionRepairSummary = { questions: emptyAttributionCounts(), cards: emptyAttributionCounts(), concepts: emptyAttributionCounts() };
  const pages = db.prepare('SELECT page_no, text FROM pages WHERE material_id = ? ORDER BY page_no').all(materialId) as PageTextRow[];
  if (!pages.length) return summary;
  // Prepared once, only if some row actually needs re-verification.
  let prepCache: PreparedPages | null = null;
  const prepOf = (): PreparedPages => (prepCache ??= preparePages(pages));
  const validPage = (n: number | null | undefined) => n != null && pages.some((p) => p.page_no === n);
  const conceptPageById = new Map(
    (db.prepare('SELECT id, source_page FROM concepts WHERE material_id = ?').all(materialId) as { id: number; source_page: number | null }[]).map((c) => [c.id, c.source_page]),
  );

  const qs = db.prepare('SELECT id, source_page, source_quote, concept_id, attribution FROM questions WHERE material_id = ?').all(materialId) as {
    id: number;
    source_page: number | null;
    source_quote: string | null;
    concept_id: number | null;
    attribution: string | null;
  }[];
  const updQ = db.prepare('UPDATE questions SET source_page = ?, attribution = ?, attribution_confidence = ?, evidence_offset = ? WHERE id = ?');
  for (const q of qs) {
    if ((q.attribution === 'exact' || q.attribution === 'exact_loose' || q.attribution === 'fuzzy') && validPage(q.source_page)) {
      summary.questions[q.attribution as keyof AttributionCounts]++;
      continue;
    }
    const conceptPage = q.concept_id ? (conceptPageById.get(q.concept_id) ?? null) : null;
    const found = q.source_quote ? findQuoteAttributionPrepared(prepOf(), q.source_quote, q.source_page, validPage(conceptPage) ? conceptPage : null) : null;
    if (found) {
      updQ.run(found.page, found.method, found.confidence, found.offset, q.id);
      summary.questions[found.method]++;
    } else if (validPage(q.source_page)) {
      updQ.run(q.source_page, 'claimed', 0.4, null, q.id);
      summary.questions.claimed++;
    } else if (validPage(conceptPage)) {
      updQ.run(conceptPage, 'concept', 0.3, null, q.id);
      summary.questions.concept++;
    } else {
      updQ.run(q.source_page, 'unresolved', 0, null, q.id);
      summary.questions.unresolved++;
    }
  }

  const repairLoose = (
    rows: { id: number; source_page: number | null; attribution: string | null; text: string }[],
    upd: (page: number | null, method: string, conf: number, id: number) => void,
    counts: AttributionCounts,
  ) => {
    for (const r of rows) {
      if (r.attribution === 'fuzzy' && validPage(r.source_page)) {
        counts.fuzzy++;
        continue;
      }
      const scores = pageTokenContainmentPrepared(prepOf(), r.text);
      let bestPage: number | null = null;
      let bestScore = 0;
      for (const [pg, sc] of scores)
        if (sc > bestScore) {
          bestScore = sc;
          bestPage = pg;
        }
      const claimedScore = r.source_page != null ? (scores.get(r.source_page) ?? 0) : 0;
      if (bestPage != null && bestScore >= 0.65 && (r.source_page == null || !validPage(r.source_page) || bestScore >= claimedScore + 0.15)) {
        upd(bestPage, 'fuzzy', Math.round(bestScore * 100) / 100, r.id);
        counts.fuzzy++;
      } else if (validPage(r.source_page)) {
        upd(r.source_page, 'claimed', 0.4, r.id);
        counts.claimed++;
      } else if (bestPage != null && bestScore >= 0.5) {
        upd(bestPage, 'fuzzy', Math.round(bestScore * 100) / 100, r.id);
        counts.fuzzy++;
      } else {
        upd(r.source_page, 'unresolved', 0, r.id);
        counts.unresolved++;
      }
    }
  };

  const cards = db.prepare('SELECT id, front, back, source_page, attribution FROM cards WHERE material_id = ?').all(materialId) as {
    id: number;
    front: string;
    back: string;
    source_page: number | null;
    attribution: string | null;
  }[];
  repairLoose(
    cards.map((c) => ({ id: c.id, source_page: c.source_page, attribution: c.attribution, text: `${c.front} ${c.back}` })),
    (page, method, conf, id) => void db.prepare('UPDATE cards SET source_page = ?, attribution = ?, attribution_confidence = ? WHERE id = ?').run(page, method, conf, id),
    summary.cards,
  );

  const concepts = db.prepare('SELECT id, name, summary, source_page, attribution FROM concepts WHERE material_id = ?').all(materialId) as {
    id: number;
    name: string;
    summary: string | null;
    source_page: number | null;
    attribution: string | null;
  }[];
  repairLoose(
    concepts.map((c) => ({ id: c.id, source_page: c.source_page, attribution: c.attribution, text: `${c.name} ${c.summary ?? ''}` })),
    (page, method, conf, id) => void db.prepare('UPDATE concepts SET source_page = ?, attribution = ?, attribution_confidence = ? WHERE id = ?').run(page, method, conf, id),
    summary.concepts,
  );

  return summary;
}

/**
 * One-time repair for rows that predate attribution tracking: every material
 * with pending (untracked or unresolved) rows. Safe to call on every boot —
 * already-verified rows are kept, so steady-state cost is one small query.
 */
export function repairAllAttribution(): { materials: number; questions: AttributionCounts; cards: AttributionCounts; concepts: AttributionCounts } {
  const mats = db
    .prepare(
      `SELECT material_id FROM (
         SELECT material_id FROM questions WHERE material_id IS NOT NULL AND (attribution IS NULL OR attribution = 'unresolved')
         UNION SELECT material_id FROM cards WHERE material_id IS NOT NULL AND (attribution IS NULL OR attribution = 'unresolved')
         UNION SELECT material_id FROM concepts WHERE material_id IS NOT NULL AND (attribution IS NULL OR attribution = 'unresolved')
       )`,
    )
    .all() as { material_id: number }[];
  const total: { materials: number; questions: AttributionCounts; cards: AttributionCounts; concepts: AttributionCounts } = {
    materials: mats.length,
    questions: emptyAttributionCounts(),
    cards: emptyAttributionCounts(),
    concepts: emptyAttributionCounts(),
  };
  for (const m of mats) {
    const s = repairMaterialAttribution(m.material_id);
    (Object.keys(total.questions) as (keyof AttributionCounts)[]).forEach((k) => {
      total.questions[k] += s.questions[k];
      total.cards[k] += s.cards[k];
      total.concepts[k] += s.concepts[k];
    });
  }
  return total;
}

function payloadOf(q: GenQuestion, figure?: { id: number; caption: string } | null) {
  const { stem, options, answer, answers, accept, explanation, option_explanations } = q;
  return { stem, options, answer, answers, accept, explanation, option_explanations, ...(figure ? { figure } : {}) };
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
