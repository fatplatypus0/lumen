/**
 * Figure & diagram extraction: pull captioned figures out of PDF pages so question
 * generation can ground visual questions ("which labeled part…") in the real image.
 *
 * Caption-driven and render-based: a line like "Figure 3: …" anchors the crop; the
 * region on that side of the caption that contains no *sentence* text (paragraph
 * lines bound it; short diagram labels inside the figure do not) is rendered from
 * the page canvas and tight-cropped to its ink. Vector drawings and embedded images
 * both come through the page render — no PDF image-object guessing.
 *
 * Runs only when a model is configured (grounded generation is its only consumer)
 * and never fails an ingest: pages that don't yield a clean figure are skipped.
 */
import path from 'node:path';
import { createRequire } from 'node:module';
import type { Canvas as NapiCanvas } from '@napi-rs/canvas';
import type { FigureHint } from './types.ts';
import { aiEnabled } from './llm.ts';
import { db } from './db.ts';
import { newFileKey, saveFile } from './files.ts';
// Must come first: binds DOMMatrix/ImageData/Path2D to pdf.js's napi-canvas copy
// and registers the fonts, before anything below paints.
import { createCanvas, ocrImageData } from './ocr.ts';
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';

const PDFJS_ROOT = path.dirname(createRequire(import.meta.url).resolve('pdfjs-dist/package.json'));
const DPI_SCALE = 150 / 72;
/** "Figure 3:", "Fig 2.", "Diagram 1 —" … the anchors textbooks actually use. */
const CAPTION_RE = /^\s*(?:figure|fig\.?|diagram|schematic|illustration|exhibit)\s*\.?\s*\d+\s*[:.\-–—]?\s*\S/i;
/** A bounding text line is a sentence: ≥5 words or terminal punctuation. Labels inside a figure are not. */
const SENTENCE_RE = /[.!?;:]$/;
const MAX_FIGURES = 12;
const MIN_CROP_PX = 60;
const PAD_PX = 8;
/** Never crop more than this share of the page height. */
const MAX_REGION_SHARE = 0.75;
/** Ink = clearly non-white pixel (anti-aliased grays still count). */
const isInk = (r: number, g: number, b: number) => (r + g + b) / 3 < 245;

interface TextLine {
  text: string;
  yTop: number; // user space, y-up: baseline + font size
  yBottom: number; // user space, y-up: baseline − descent
  xStart: number;
  xEnd: number;
}

function linesOf(content: { items: unknown[] }): TextLine[] {
  const items = content.items.filter(
    (i): i is { str: string; transform: number[]; width?: number } =>
      !!i && typeof i === 'object' && !!(i as { str?: unknown }).str?.toString().trim() && Array.isArray((i as { transform?: unknown }).transform),
  );
  const rows = new Map<number, { y: number; parts: { s: string; x: number; w: number; size: number }[] }>();
  for (const it of items) {
    const [a, , , d, e, f] = it.transform;
    const str = String(it.str);
    const size = Math.abs(d) || Math.abs(a) || 10;
    const key = Math.round(f / 3); // group within 3pt: one visual line
    const row = rows.get(key) ?? { y: f, parts: [] };
    row.parts.push({ s: str, x: e, w: it.width ?? 0, size });
    rows.set(key, row);
  }
  return [...rows.values()]
    .sort((a, b) => b.y - a.y)
    .map((row) => {
      const parts = row.parts.sort((a, b) => a.x - b.x);
      const size = Math.max(...parts.map((p) => p.size));
      const xs = parts.map((p) => p.x);
      const xe = parts.map((p) => p.x + p.w);
      return {
        text: parts
          .map((p) => p.s)
          .join(' ')
          .replace(/\s+/g, ' ')
          .trim(),
        yTop: row.y + size * 0.85,
        yBottom: row.y - size * 0.25,
        xStart: Math.min(...xs),
        xEnd: Math.max(...xe),
      };
    })
    .filter((l) => l.text.length > 0);
}

const isSentence = (l: TextLine) => l.text.split(/\s+/).length >= 5 || SENTENCE_RE.test(l.text);

/**
 * The region on `side` of the caption that holds the figure: bounded by the nearest
 * sentence-text line (diagram labels are short and don't bound), clamped to the page.
 * Returns user-space y-up `[bottom, top]`.
 */
function regionAround(lines: TextLine[], caption: TextLine, side: 'above' | 'below', pageW: number, pageH: number): [number, number] | null {
  const others = lines.filter((l) => l !== caption && isSentence(l));
  if (side === 'above') {
    const nearest = others.filter((l) => l.yBottom > caption.yTop).sort((a, b) => a.yBottom - b.yBottom)[0];
    const top = nearest ? nearest.yBottom - 2 : pageH - 36;
    const bottom = caption.yTop + 4;
    return top - bottom > 20 ? [bottom, Math.min(top, bottom + pageH * MAX_REGION_SHARE)] : null;
  }
  const nearest = others.filter((l) => l.yTop < caption.yBottom).sort((a, b) => b.yTop - a.yTop)[0];
  const bottom = nearest ? nearest.yTop + 2 : 36;
  const top = caption.yBottom - 4;
  return top - bottom > 20 ? [Math.max(bottom, top - pageH * MAX_REGION_SHARE), top] : null;
}

interface Crop {
  png: Uint8Array;
}

/** Tight ink-bounded crop of `region` from a rendered page canvas. Null when there's no real figure. */
function cropRegion(canvas: NapiCanvas, region: [number, number], viewport: { convertToViewportPoint(x: number, y: number): number[]; width: number; height: number }, pageW: number): Crop | null {
  const [gx0, gy1] = viewport.convertToViewportPoint(36, region[1]) as [number, number]; // left, top (pixels)
  const [gx1, gy0] = viewport.convertToViewportPoint(pageW - 36, region[0]) as [number, number]; // right, bottom
  const x0 = Math.max(0, Math.floor(Math.min(gx0, gx1)));
  const x1 = Math.min(canvas.width, Math.ceil(Math.max(gx0, gx1)));
  const y0 = Math.max(0, Math.floor(Math.min(gy0, gy1)));
  const y1 = Math.min(canvas.height, Math.ceil(Math.max(gy0, gy1)));
  const w = x1 - x0;
  const h = y1 - y0;
  if (w < MIN_CROP_PX || h < MIN_CROP_PX) return null;

  const data = canvas.getContext('2d').getImageData(x0, y0, w, h).data;
  let minX = w;
  let maxX = -1;
  let minY = h;
  let maxY = -1;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      if (isInk(data[i], data[i + 1], data[i + 2])) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (maxX < 0 || maxX - minX + 1 < MIN_CROP_PX || maxY - minY + 1 < MIN_CROP_PX) return null;

  const bx = Math.max(0, minX - PAD_PX);
  const by = Math.max(0, minY - PAD_PX);
  const bw = Math.min(w - bx, maxX - minX + 1 + PAD_PX * 2);
  const bh = Math.min(h - by, maxY - minY + 1 + PAD_PX * 2);
  const out: NapiCanvas = createCanvas(bw, bh);
  out.getContext('2d').drawImage(canvas, x0 + bx, y0 + by, bw, bh, 0, 0, bw, bh);
  return { png: new Uint8Array(out.toBuffer('image/png')) };
}

/** Figure grounding for generation prompts — optionally only the given 1-based pages. */
export function figureHints(materialId: number, pageNos?: number[]): FigureHint[] {
  const rows = (
    pageNos?.length
      ? db.prepare(`SELECT id, page_no, caption, ocr_text FROM figures WHERE material_id = ? AND page_no IN (${pageNos.map(() => '?').join(',')}) ORDER BY page_no`).all(materialId, ...pageNos)
      : db.prepare('SELECT id, page_no, caption, ocr_text FROM figures WHERE material_id = ? ORDER BY page_no').all(materialId)
  ) as { id: number; page_no: number; caption: string; ocr_text: string | null }[];
  return rows.map((r) => ({ id: r.id, page: r.page_no, caption: r.caption, labels: r.ocr_text }));
}

/**
 * Extract up to {@link MAX_FIGURES} captioned figures for a material. Returns how many
 * were stored; any failure degrades to 0 without throwing (ingest must never die here).
 */
export async function extractFigures(materialId: number, bytes: Uint8Array): Promise<number> {
  if (!aiEnabled()) return 0; // offline copies never spend CPU on images nothing will read
  try {
    const doc = await pdfjs.getDocument({
      data: new Uint8Array(bytes),
      password: '',
      useSystemFonts: true,
      disableFontFace: false, // painting under Node — see ocr.ts header
      isEvalSupported: false,
      stopAtErrors: false,
      verbosity: 0,
      standardFontDataUrl: path.join(PDFJS_ROOT, 'standard_fonts') + path.sep,
      cMapUrl: path.join(PDFJS_ROOT, 'cmaps') + path.sep,
      cMapPacked: true,
    }).promise;
    let stored = 0;
    try {
      for (let pageNo = 1; pageNo <= doc.numPages && stored < MAX_FIGURES; pageNo++) {
        try {
          const page = await doc.getPage(pageNo);
          const lines = linesOf(await page.getTextContent());
          const captions = lines.filter((l) => CAPTION_RE.test(l.text));
          if (!captions.length) {
            page.cleanup();
            continue; // no caption, no figure — pages render only when anchored
          }
          const viewport = page.getViewport({ scale: DPI_SCALE });
          const canvas = createCanvas(Math.ceil(viewport.width), Math.ceil(viewport.height));
          await page.render({ canvasContext: canvas.getContext('2d') as unknown as CanvasRenderingContext2D, viewport }).promise;
          const pageW = viewport.viewBox[2];
          const pageH = viewport.viewBox[3];

          for (const caption of captions) {
            if (stored >= MAX_FIGURES) break;
            const region = regionAround(lines, caption, 'above', pageW, pageH) ?? null;
            let crop = region ? cropRegion(canvas, region, viewport, pageW) : null;
            if (!crop) {
              const below = regionAround(lines, caption, 'below', pageW, pageH);
              crop = below ? cropRegion(canvas, below, viewport, pageW) : null;
            }
            if (!crop) continue; // caption without a real figure above/below it

            const key = newFileKey('png');
            await saveFile(key, crop.png, 'image/png');
            // Labels off the crop ground the AI's wording; local OCR, no tokens. Capped with the figure budget.
            let ocrText: string | null = null;
            try {
              ocrText = (await ocrImageData(crop.png)).replace(/\s+/g, ' ').trim().slice(0, 500) || null;
            } catch {
              /* labels are a bonus, never a blocker */
            }
            db.prepare('INSERT INTO figures(material_id, page_no, caption, file_key, ocr_text) VALUES (?,?,?,?,?)').run(materialId, pageNo, caption.text.slice(0, 300), key, ocrText);
            stored++;
          }
          page.cleanup();
        } catch (e) {
          console.warn(`[figures] page ${pageNo} failed:`, e instanceof Error ? e.message : e);
        }
      }
    } finally {
      await doc.destroy();
    }
    if (stored) console.log(`[figures] stored ${stored} figure(s) for material ${materialId}`);
    return stored;
  } catch (e) {
    console.warn('[figures] extraction skipped:', e instanceof Error ? e.message : e);
    return 0;
  }
}
