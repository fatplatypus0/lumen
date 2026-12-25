/**
 * OCR for scanned PDFs: render text-poor pages at 150 dpi through pdf.js and read them
 * with Tesseract. Two Node-only quirks this module exists to handle (both found
 * empirically against pdfjs-dist 4.10 + @napi-rs/canvas 1.2):
 *
 *  - pdf.js's Node polyfill probes for DOMMatrix/ImageData/Path2D when its module loads.
 *    napi-canvas's classes must be bound to those globals first, or glyph painting
 *    blows up later ("not a valid enum value of type CanvasFillRule" — a foreign
 *    Path2D instance reaching the native fill()).
 *  - `disableFontFace` must stay OFF while rendering in Node. With it on, pdf.js wants
 *    per-glyph path objects from the worker's font pipeline (unavailable headless) and
 *    paints a blank page; with it off it falls back to fillText with system fonts,
 *    which reads perfectly well for OCR. (Text *extraction* in pdf.ts keeps it on —
 *    that path never paints.)
 *
 * The standard-font and cMap directories are plain filesystem paths here: Node's pdf.js
 * fetch reads them with fs.readFile, and rejects file:// URLs.
 */
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const require = createRequire(import.meta.url);
const PDFJS_ROOT = path.dirname(require.resolve('pdfjs-dist/package.json'));
const HERE = path.dirname(fileURLToPath(import.meta.url));
const LANG_PATH = path.join(HERE, '..', 'node_modules', '@tesseract.js-data', 'eng', '4.0.0');
const CORE_PATH = path.join(HERE, '..', 'node_modules', 'tesseract.js-core');

// pdf.js ships its OWN nested copy of @napi-rs/canvas. The addon holds native state
// per copy, so drawing a canvas from one instance into a context of the other
// segfaults — every canvas, context and global below must come from pdf.js's copy.
const pdfjsRequire = createRequire(path.join(PDFJS_ROOT, 'legacy', 'build', 'pdf.mjs'));
const napi = pdfjsRequire('@napi-rs/canvas') as typeof import('@napi-rs/canvas');
const { createCanvas, DOMMatrix, ImageData, Path2D } = napi;
// Shared with figures.ts: every canvas must come from pdf.js's own napi copy (see header).
export { createCanvas };

// pdf.js paints with fillText('"Helvetica",…,sans-serif'). On a box with no matching
// system fonts (CI runners, minimal containers) that silently draws nothing and OCR
// reads a blank page — so register Inter (already a dependency) under the names pdf.js
// asks for, giving every environment the same deterministic rendering.
const FONT_TTF = path.join(HERE, '..', 'node_modules', '@expo-google-fonts', 'inter', '400Regular', 'Inter_400Regular.ttf');
if (require('node:fs').existsSync(FONT_TTF)) {
  napi.GlobalFonts.registerFromPath(FONT_TTF, 'sans-serif');
  napi.GlobalFonts.registerFromPath(FONT_TTF, 'Helvetica');
}

globalThis.DOMMatrix = DOMMatrix as unknown as typeof globalThis.DOMMatrix;
globalThis.ImageData = ImageData as unknown as typeof globalThis.ImageData;
globalThis.Path2D = Path2D as unknown as typeof globalThis.Path2D;

// Imported after the globals above are bound (pdf.js's node polyfill probes at load).
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';

pdfjs.GlobalWorkerOptions.workerSrc = pathToFileURL(path.join(PDFJS_ROOT, 'legacy', 'build', 'pdf.worker.mjs')).href;

const DPI_SCALE = 150 / 72;
/** A page with fewer characters than this has no usable text layer — OCR it. */
export const OCR_PAGE_CHAR_THRESHOLD = 50;

export function pageNeedsOcr(pageText: string): boolean {
  return pageText.trim().length < OCR_PAGE_CHAR_THRESHOLD;
}

type Worker = Awaited<ReturnType<(typeof import('tesseract.js'))['createWorker']>>;
let workerPromise: Promise<Worker> | null = null;

/** One long-lived Tesseract worker shared across imports (first call pays ~1 s init). */
async function getWorker(): Promise<Worker> {
  if (!workerPromise) {
    const { createWorker } = await import('tesseract.js');
    workerPromise = createWorker('eng', 1, {
      langPath: LANG_PATH,
      gzip: true,
      corePath: CORE_PATH,
      cachePath: path.join(require('node:os').tmpdir(), 'lumen-tess-cache'),
    });
    // A failed init must not poison every later OCR: drop the rejected promise so the
    // next call starts over instead of awaiting the same failure forever.
    void workerPromise.catch(() => {
      workerPromise = null;
    });
  }
  return workerPromise;
}

/** Test/diagnostic hook: is the shared Tesseract worker currently resident? */
export function ocrWorkerAlive(): boolean {
  return workerPromise !== null;
}

/**
 * OCR a single picture (PNG/JPEG/GIF/BMP/TIFF/WebP) — the images embedded in Word and
 * PowerPoint files, where the content is often a scanned page or a diagram. Returns ''
 * when Tesseract can't read the image; the caller keeps whatever text it already had.
 */
export async function ocrImageData(data: Uint8Array): Promise<string> {
  try {
    const w = await getWorker();
    const { data: result } = await w.recognize(Buffer.from(data));
    return (result?.text ?? '').trim();
  } catch (e) {
    console.warn('[ocr] image failed:', e instanceof Error ? e.message : e);
    return '';
  }
}

/** Test/shutdown hook: terminate the shared worker (it holds a thread alive). */
export async function shutdownOcr(): Promise<void> {
  if (workerPromise) {
    const w = await workerPromise;
    workerPromise = null;
    await w.terminate();
  }
}

/**
 * OCR the given 1-based page numbers. Returns a map of pageNumber → recognized text;
 * pages that fail individually are simply absent (the caller keeps the text layer).
 */
export async function ocrPdfPages(data: Uint8Array, pageNumbers: number[], onProgress?: (done: number, total: number) => void): Promise<Map<number, string>> {
  const out = new Map<number, string>();
  if (!pageNumbers.length) return out;
  const doc = await pdfjs.getDocument({
    data: new Uint8Array(data),
    password: '',
    useSystemFonts: true,
    disableFontFace: false, // see header: required for painting under Node
    isEvalSupported: false,
    stopAtErrors: false,
    verbosity: 0,
    standardFontDataUrl: path.join(PDFJS_ROOT, 'standard_fonts') + path.sep,
    cMapUrl: path.join(PDFJS_ROOT, 'cmaps') + path.sep,
    cMapPacked: true,
  }).promise;
  const worker = await getWorker();
  let done = 0;
  try {
    for (const n of pageNumbers) {
      try {
        const page = await doc.getPage(n);
        const viewport = page.getViewport({ scale: DPI_SCALE });
        // pdf.js's Node build ships a factory that creates @napi-rs/canvas surfaces
        // itself (NodeCanvasFactory) — render straight onto our own napi context.
        const canvas = createCanvas(Math.ceil(viewport.width), Math.ceil(viewport.height));
        const ctx = canvas.getContext('2d');
        await page.render({ canvasContext: ctx as unknown as CanvasRenderingContext2D, viewport }).promise;
        const { data: result } = await worker.recognize(canvas.toBuffer('image/png'));
        const text = result.text.trim();
        if (text) out.set(n, text);
        page.cleanup();
      } catch (e) {
        console.warn(`[ocr] page ${n} failed:`, (e as Error).message);
      }
      done++;
      onProgress?.(done, pageNumbers.length);
    }
  } finally {
    await doc.destroy();
  }
  return out;
}
