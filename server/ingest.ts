import path from 'node:path';
import { db, FILE_DIR } from './db.ts';
import { deleteFile, readFileBytes } from './files.ts';
import { bg, jobClock, STALE_MS } from './bg.ts';
import { extractPdfPages } from './pdf.ts';
import { OCR_PAGE_CHAR_THRESHOLD, ocrImageData, ocrPdfPages, pageNeedsOcr, shutdownOcr } from './ocr.ts';
import { extractDocxPages, extractOfficeImages, extractPptxPages } from './office.ts';
import { aiEnabled, AllProvidersFailedError, FatalLlmError } from './llm.ts';
import { generateFromChunkAI, generateMoreAI } from './ai.ts';
import { critiqueMaterial, maxQuestionId } from './critique.ts';
import { extractFigures, figureHints } from './figures.ts';
import { runEdgePass } from './edges.ts';
import { chunkKey, getCachedGen, putCachedGen } from './gen-cache.ts';
import { generateOffline } from './heuristic.ts';
import { storeGenerated } from './store.ts';
import type { PageText } from './types.ts';

export interface MaterialRow {
  id: number;
  deck_id: number;
  kind: 'pdf' | 'text' | 'docx' | 'pptx';
  name: string;
  file_name: string | null;
  page_count: number | null;
  parent_id: number | null;
  page_from: number | null;
  page_to: number | null;
  study: number;
  status: string;
  progress: number;
  generator: string | null;
  error: string | null;
  created_at: string;
  beat?: number | null;
  chunks_done?: string | null;
}

const MAX_AI_CHUNKS = 40;
const queue: { id: number; done: () => void }[] = [];
const active = new Set<number>(); // queued or running in this process
let busy = false;

/**
 * Queue a material for reading + question generation. Claims it in the database first (`beat`), so two
 * serverless instances never work on the same file; `force` skips the claim check (local boot resume).
 */
export function enqueueMaterial(id: number, force = false) {
  if (active.has(id)) return;
  const now = Date.now();
  const claimed = force
    ? db.prepare('UPDATE materials SET beat = ? WHERE id = ?').run(now, id).changes
    : db.prepare('UPDATE materials SET beat = ? WHERE id = ? AND (beat IS NULL OR beat < ?)').run(now, id, now - STALE_MS).changes;
  if (!claimed && !force) return;
  active.add(id);
  // keep the (serverless) function alive until this file is done
  void bg(new Promise<void>((done) => queue.push({ id, done })));
  void pump();
}

async function pump() {
  if (busy) return;
  busy = true;
  try {
    while (queue.length) {
      const { id, done } = queue.shift()!;
      try {
        await processMaterial(id);
      } catch (e) {
        console.error(`[ingest] material ${id} failed`, e);
        setStatus(id, 'error', { error: e instanceof Error ? e.message : String(e) });
      } finally {
        active.delete(id);
        done();
      }
      // The Tesseract worker is the biggest resident on a memory-tight host: it holds a
      // thread plus ~100 MB of language data for as long as it lives. Give it back after
      // every material — `busy` is still true here, so no other pump can be mid-OCR
      // underneath us — and let the next material that needs OCR pay the ~1 s init again.
      await shutdownOcr().catch(() => undefined);
    }
  } finally {
    busy = false;
  }
}

/** On boot (local server), resume anything that was interrupted. */
export function resumePending() {
  const rows = db.prepare("SELECT id FROM materials WHERE status IN ('pending','extracting','generating')").all() as { id: number }[];
  rows.forEach((r) => enqueueMaterial(r.id, true));
}

/** Serverless: pick up files whose job stopped (time limit) or handed off. Cheap; called on requests. */
export function resumeStaleMaterials() {
  const rows = db.prepare("SELECT id FROM materials WHERE status IN ('pending','extracting','generating') AND (beat IS NULL OR beat < ?)").all(Date.now() - STALE_MS) as { id: number }[];
  rows.forEach((r) => enqueueMaterial(r.id));
}

function setStatus(id: number, status: string, extra: { progress?: number; error?: string | null; generator?: string } = {}) {
  db.prepare('UPDATE materials SET status = ?, progress = COALESCE(?, progress), error = ?, generator = COALESCE(?, generator), beat = ? WHERE id = ?').run(
    status,
    extra.progress ?? null,
    extra.error ?? null,
    extra.generator ?? null,
    Date.now(),
    id,
  );
}

export function materialPath(m: Pick<MaterialRow, 'file_name'>) {
  return path.join(FILE_DIR, m.file_name!);
}

/** Split pasted text into ~3,000 character "pages" so citations still work. */
function textToPages(text: string): string[] {
  const paras = text.replace(/\r/g, '').split(/\n{2,}/);
  const pages: string[] = [];
  let cur = '';
  for (const p of paras) {
    if (cur.length + p.length > 3000 && cur) {
      pages.push(cur.trim());
      cur = '';
    }
    cur += p + '\n\n';
  }
  if (cur.trim()) pages.push(cur.trim());
  return pages.length ? pages : [text];
}

/**
 * Group pages into generation chunks. Modern models handle large contexts easily, so chunks
 * are sized for coherence (whole sections, cross-page questions) and for fewer requests —
 * requests/day is the binding limit on free LLM tiers, not tokens. ~18k chars ≈ 4.5k tokens,
 * comfortably inside even small (16k-context) models.
 */
export function makeChunks(pages: PageText[], target = 18000, maxPages = 12): PageText[][] {
  const chunks: PageText[][] = [];
  let cur: PageText[] = [];
  let len = 0;
  for (const p of pages) {
    if (p.text.trim().length < 80) continue; // blank/figure pages
    if (cur.length && (len + p.text.length > target || cur.length >= maxPages)) {
      chunks.push(cur);
      cur = [];
      len = 0;
    }
    cur.push(p);
    len += p.text.length;
  }
  if (cur.length) chunks.push(cur);
  return chunks;
}

export function getPages(materialId: number): PageText[] {
  return db.prepare('SELECT page_no, text FROM pages WHERE material_id = ? ORDER BY page_no').all(materialId) as PageText[];
}

async function processMaterial(id: number) {
  const m = db.prepare('SELECT * FROM materials WHERE id = ?').get(id) as MaterialRow | undefined;
  if (!m) return;
  const deck = db.prepare('SELECT title FROM decks WHERE id = ?').get(m.deck_id) as { title: string } | undefined;
  if (!deck) return;

  const clock = jobClock();
  // A run that was cut off mid-generation (serverless time limit) continues with the chunks it hadn't done.
  const resuming = m.status === 'generating' && m.chunks_done != null;
  let doneSet = new Set<number>(resuming ? (JSON.parse(m.chunks_done!) as number[]) : []);

  if (!resuming) {
    setStatus(id, 'extracting', { progress: 0.02 });
    if (m.file_name) {
      let raw = await readFileBytes(m.file_name);
      let bytes = new Uint8Array(raw);
      const officeKind = m.kind === 'docx' || m.kind === 'pptx' ? m.kind : null;
      // Pictures inside Office files often carry the content (scanned pages, diagrams):
      // collect them up front — an image-only file has no text runs to extract at all.
      const officeImages = officeKind && m.study ? await extractOfficeImages(bytes, officeKind) : [];
      let texts: string[];
      if (m.kind === 'pdf') texts = await extractPdfPages(bytes);
      else if (officeKind === 'docx') {
        try {
          texts = await extractDocxPages(bytes);
        } catch (e) {
          if (!officeImages.length) throw e; // genuinely broken file, not just image-only
          texts = [];
        }
      } else if (officeKind === 'pptx') {
        try {
          texts = await extractPptxPages(bytes);
        } catch (e) {
          if (!officeImages.length) throw e;
          texts = [];
        }
      } else texts = textToPages(raw.toString('utf8'));

      // Office files are done with the raw bytes once the text is out — but the OCR pass
      // below can run for minutes on a slide deck, so hand those tens of megabytes back
      // before it starts (a memory-tight host would otherwise be at the ceiling with the
      // upload that triggered this ingest still arriving).
      if (officeKind) {
        raw = Buffer.alloc(0);
        bytes = new Uint8Array(0);
      }

      // OCR the pictures that yield real text and append them as extra pages, so a
      // scanned slide or a diagram-only document still becomes studyable.
      if (officeImages.length) {
        let done = 0;
        for (const img of officeImages) {
          const recognized = await ocrImageData(img.data);
          img.data = new Uint8Array(0); // free each picture as soon as it's read
          done++;
          setStatus(id, 'extracting', { progress: 0.02 + (done / officeImages.length) * 0.4 });
          if (recognized.length >= OCR_PAGE_CHAR_THRESHOLD) texts.push(recognized);
        }
      }

      // Scanned pages have no text layer: render them at 150 dpi and OCR before we
      // conclude the document is unreadable. Only studied sources pay this cost, and a
      // failed OCR pass just keeps whatever the text layer gave us (the <200-char
      // guard below still reports a genuinely image-only file).
      if (m.kind === 'pdf' && m.study) {
        const weak = texts.map((t, i) => (pageNeedsOcr(t) ? i : -1)).filter((i) => i >= 0);
        if (weak.length) {
          try {
            const ocr = await ocrPdfPages(
              new Uint8Array(raw),
              weak.map((i) => i + 1),
              (done, total) => setStatus(id, 'extracting', { progress: 0.02 + (done / total) * 0.4 }),
            );
            for (const i of weak) {
              const text = ocr.get(i + 1);
              if (text && text.length > texts[i].trim().length) texts[i] = text;
            }
          } catch (e) {
            console.warn('[ocr] pass failed:', (e as Error).message);
          }
        }
      }

      db.transaction(() => {
        db.prepare('DELETE FROM pages WHERE material_id = ?').run(id);
        db.prepare('DELETE FROM walk_progress WHERE material_id = ?').run(id);
        const ins = db.prepare('INSERT INTO pages(material_id, page_no, text) VALUES (?,?,?)');
        texts.forEach((t, i) => ins.run(id, i + 1, t));
        // Text files always; PDFs too when upload-time counting failed (damaged file).
        if (m.kind === 'text' || m.page_count == null) db.prepare('UPDATE materials SET page_count = ? WHERE id = ?').run(texts.length, id);
      })();
      // Captioned figures are derived from this file: re-extract on every ingest run.
      const staleFigs = db.prepare('SELECT file_key FROM figures WHERE material_id = ?').all(id) as { file_key: string }[];
      if (staleFigs.length) {
        db.prepare('DELETE FROM figures WHERE material_id = ?').run(id);
        for (const f of staleFigs) void deleteFile(f.file_key).catch(() => undefined);
      }
      if (m.kind === 'pdf' && m.study) await extractFigures(id, new Uint8Array(raw));
    } else {
      // Text seeded straight into the database (the demo deck) has no file on disk —
      // the pages table is the source of truth, so there is nothing to re-extract.
      const stored = db.prepare('SELECT COUNT(*) AS n FROM pages WHERE material_id = ?').get(id) as { n: number };
      if (!stored.n) {
        setStatus(id, 'error', { progress: 1, error: 'This source has no stored text left to read from. Delete it and add the file again.' });
        return;
      }
    }
  }

  if (!m.study) {
    setStatus(id, 'stored', { progress: 1 });
    return;
  }
  const pages = getPages(id);
  const totalChars = pages.reduce((n, p) => n + p.text.length, 0);
  if (totalChars < 200) {
    const error =
      m.kind === 'pdf'
        ? "No selectable text found. This PDF may be scanned images, so we can't make questions from it yet. You can still view and cut it."
        : m.kind === 'pptx'
          ? 'Not enough readable text in these slides to make questions from — they may be mostly images.'
          : m.kind === 'docx'
            ? 'Not enough readable text in this document to make questions from.'
            : 'Not enough readable text in this file to make questions from.';
    setStatus(id, 'error', { progress: 1, error });
    return;
  }

  if (!resuming) {
    // Retry-safe: clear anything previously generated from this material.
    const staleFigures = db.prepare('SELECT file_key FROM figures WHERE material_id = ?').all(id) as { file_key: string }[];
    db.transaction(() => {
      db.prepare("DELETE FROM questions WHERE material_id = ? AND status != 'savant'").run(id);
      db.prepare('DELETE FROM cards WHERE material_id = ?').run(id);
      db.prepare('DELETE FROM concepts WHERE material_id = ?').run(id);
      // Fresh questions/pages mean any earlier page standing is stale.
      db.prepare('DELETE FROM walk_progress WHERE material_id = ?').run(id);
      db.prepare('DELETE FROM figures WHERE material_id = ?').run(id);
    })();
    for (const f of staleFigures) void deleteFile(f.file_key).catch(() => undefined);
  }

  let usedAI = false;
  if (aiEnabled()) {
    const chunks = makeChunks(pages).slice(0, MAX_AI_CHUNKS);
    if (!resuming) doneSet = new Set();
    db.prepare('UPDATE materials SET chunks_done = ? WHERE id = ?').run(JSON.stringify([...doneSet]), id);
    setStatus(id, 'generating', { progress: 0.08 + 0.9 * (doneSet.size / Math.max(1, chunks.length)), generator: 'ai' });
    let done = doneSet.size;
    let ok = 0;
    let fatal = false;
    const markDone = (i: number) => {
      doneSet.add(i);
      db.prepare('UPDATE materials SET chunks_done = ? WHERE id = ?').run(JSON.stringify([...doneSet]), id);
    };
    const worker = async (chunk: PageText[], index: number) => {
      if (fatal) return;
      try {
        const known = (db.prepare('SELECT name FROM concepts WHERE deck_id = ?').all(m.deck_id) as { name: string }[]).map((r) => r.name);
        const figs = figureHints(
          id,
          chunk.map((p) => p.page_no),
        );
        // Identical content generated before (retry, re-upload, sample deck)? Reuse it — no LLM call.
        const cacheKey = chunkKey(deck.title, chunk);
        let gen: Awaited<ReturnType<typeof generateFromChunkAI>> | null = getCachedGen(cacheKey);
        const fromCache = !!gen;
        for (let attempt = 0; !gen; attempt++) {
          try {
            gen = await generateFromChunkAI(chunk, deck.title, known, figs);
          } catch (e) {
            const kinds = e instanceof AllProvidersFailedError ? e.attempts.filter((a) => !a.ok).map((a) => a.kind) : [];
            if (kinds.length && kinds.every((k) => k === 'quota')) {
              fatal = true; // every provider's daily quota is used up: don't burn time (or the next day's quota) on the rest
              throw e;
            }
            if (attempt < 2 && kinds.includes('rate_limit')) {
              await new Promise((r) => setTimeout(r, 20_000 * (attempt + 1))); // free tiers allow ~15 requests/min
              continue;
            }
            throw e;
          }
        }
        if (!fromCache) putCachedGen(cacheKey, gen);
        storeGenerated(m.deck_id, id, gen);
        ok++;
      } catch (e) {
        if (e instanceof FatalLlmError) fatal = true;
        console.warn(`[ingest] chunk failed (material ${id}):`, e instanceof Error ? e.message : e);
      } finally {
        if (!fatal) markDone(index);
        done++;
        setStatus(id, 'generating', { progress: 0.08 + 0.9 * (done / chunks.length) });
      }
    };
    // small concurrency pool (2 keeps free-tier keys under their per-minute limits)
    const pool = 2;
    const todo = chunks.map((c, i) => [c, i] as const).filter(([, i]) => !doneSet.has(i));
    let next = 0;
    let handOff = false;
    await Promise.all(
      Array.from({ length: Math.min(pool, todo.length) }, async () => {
        while (next < todo.length) {
          if (clock.expired()) {
            handOff = true; // out of time for this serverless run: save progress, let the next request continue
            return;
          }
          const [chunk, i] = todo[next++];
          await worker(chunk, i);
        }
      }),
    );
    if (handOff && !fatal) {
      db.prepare('UPDATE materials SET beat = 0 WHERE id = ?').run(id);
      console.log(`[ingest] material ${id}: time budget used, ${doneSet.size}/${chunks.length} chunks done; continuing on a later request`);
      return;
    }
    const existing = (db.prepare("SELECT COUNT(*) AS n FROM questions WHERE material_id = ? AND status != 'savant'").get(id) as { n: number }).n;
    usedAI = ok > 0 || existing > 0;
  }

  if (!usedAI) {
    setStatus(id, 'generating', { progress: 0.5, generator: 'offline' });
    const gen = generateOffline(pages);
    storeGenerated(m.deck_id, id, gen);
  } else if (!clock.expired()) {
    setStatus(id, 'generating', { progress: 0.97 });
    await critiqueMaterial(id); // one cheap review call; never fatal
  }
  const count = (db.prepare('SELECT COUNT(*) AS n FROM questions WHERE material_id = ?').get(id) as { n: number }).n;
  db.prepare('UPDATE materials SET chunks_done = NULL WHERE id = ?').run(id);
  if (count === 0) {
    setStatus(id, 'ready', {
      progress: 1,
      error: usedAI ? null : 'Few questions could be generated offline from this text. Add an AI key in Settings for better results.',
    });
  } else setStatus(id, 'ready', { progress: 1 });

  // Cross-material prerequisite graph + synthesis questions on new edges (never fatal;
  // runs for offline ingests too — the lexical builder needs no model).
  void bg(runEdgePass(m.deck_id));
}

// ---------- "never run dry": top up questions when a scope runs low ----------
const toppingUp = new Set<string>();

export function topUpQuestions(deckId: number, materialId: number | null, focusConceptIds: number[] = []) {
  if (!aiEnabled()) return false;
  const key = `${deckId}:${materialId ?? 'all'}`;
  if (toppingUp.has(key)) return true;
  toppingUp.add(key);
  void bg(
    (async () => {
      try {
        const mats = (
          materialId
            ? db.prepare("SELECT id FROM materials WHERE id = ? AND study = 1 AND status = 'ready'").all(materialId)
            : db.prepare("SELECT id FROM materials WHERE deck_id = ? AND study = 1 AND status = 'ready'").all(deckId)
        ) as { id: number }[];
        if (!mats.length) return;
        // Weakest concepts first
        const concepts = (
          focusConceptIds.length
            ? db.prepare(`SELECT * FROM concepts WHERE id IN (${focusConceptIds.map(() => '?').join(',')})`).all(...focusConceptIds)
            : db
                .prepare(`SELECT * FROM concepts WHERE deck_id = ? ${materialId ? 'AND material_id = ?' : ''} ORDER BY theta ASC, importance DESC LIMIT 3`)
                .all(...(materialId ? [deckId, materialId] : [deckId]))
        ) as { id: number; name: string; material_id: number | null; source_page: number | null }[];

        const target = concepts[0];
        const matId = target?.material_id && mats.some((x) => x.id === target.material_id) ? target.material_id : mats[Math.floor(Math.random() * mats.length)].id;
        const pages = getPages(matId);
        let window = pages;
        if (target?.source_page) {
          const i = pages.findIndex((p) => p.page_no === target.source_page);
          window = pages.slice(Math.max(0, i - 1), i + 3);
        } else if (pages.length > 4) {
          const start = Math.floor(Math.random() * (pages.length - 3));
          window = pages.slice(start, start + 4);
        }
        const stems = (
          db.prepare("SELECT json_extract(payload,'$.stem') AS s FROM questions WHERE material_id = ? ORDER BY id DESC LIMIT 60").all(matId) as {
            s: string;
          }[]
        ).map((r) => r.s);
        const qs = await generateMoreAI(
          window,
          concepts.map((c) => c.name),
          stems,
          undefined,
          figureHints(matId),
        );
        const before = maxQuestionId(matId);
        storeGenerated(deckId, matId, { concepts: [], cards: [], questions: qs });
        await critiqueMaterial(matId, before); // second-model pass before the batch ships
      } catch (e) {
        console.warn('[topup] failed', e instanceof Error ? e.message : e);
      } finally {
        toppingUp.delete(key);
      }
    })(),
  );
  return true;
}
