import { useEffect, useRef, useState } from 'react';
import { TextLayer } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { loadPdf, type PdfDoc } from '../pdf';

/**
 * Renders one exact page of a PDF (the material's own file) to a canvas —
 * figures, layout and all — instead of extracted text. Fits the pane width,
 * scales with `zoom`, and reports failure via `onError` (missing file,
 * out-of-range page, load problem) so the caller can fall back to page text.
 *
 * Quality details:
 * - Supersampled: the canvas is rendered above CSS resolution (device pixels
 *   × headroom, capped) so glyphs stay crisp at any zoom or display scaling.
 * - A PDF.js text layer sits over the canvas (same pattern as the reader):
 *   text is selectable/copyable while the canvas shows the true glyphs.
 *   Scanned-image PDFs simply have no text items and stay canvas-only.
 */
let cached: { url: string; promise: Promise<PdfDoc> } | null = null;
function loadDoc(url: string): Promise<PdfDoc> {
  if (cached?.url === url) return cached.promise;
  const prev = cached?.promise;
  const promise = loadPdf(url);
  cached = { url, promise };
  prev?.then((d) => void d.destroy()).catch(() => undefined);
  return promise;
}

export function PdfPageView({
  url,
  page,
  zoom = 1,
  fitPage = false,
  onError,
}: {
  url: string;
  page: number; // 1-based page in this PDF file
  zoom?: number; // 1 = fit pane width (ignored while fitPage)
  fitPage?: boolean; // true = whole page visible, scaled to the pane height too
  onError: () => void;
}) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const layerRef = useRef<HTMLDivElement>(null);
  const errRef = useRef(onError);
  errRef.current = onError;
  const [fitW, setFitW] = useState(0);
  const [availH, setAvailH] = useState(0);
  const [sheetW, setSheetW] = useState(0);
  const [readyPage, setReadyPage] = useState(0);
  const ready = readyPage === page;

  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const section = el.closest('section');
    const read = () => {
      setFitW(el.clientWidth);
      // Pane height minus section padding/breathing room — for fit-page sizing.
      if (section) setAvailH(Math.max(200, section.clientHeight - 60));
    };
    read();
    const ro = new ResizeObserver(read);
    ro.observe(el);
    if (section) ro.observe(section);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    if (!fitW || !canvasRef.current) return;
    let cancelled = false;
    let rendered = false;
    let task: ReturnType<Awaited<ReturnType<PdfDoc['getPage']>>['render']> | null = null;
    let layer: TextLayer | null = null;
    const box = layerRef.current;
    (async () => {
      try {
        const doc = await loadDoc(url);
        if (cancelled) return;
        if (page < 1 || page > doc.numPages) {
          errRef.current();
          return;
        }
        const pg = await doc.getPage(page);
        const canvas = canvasRef.current;
        if (cancelled || !canvas) return;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          errRef.current();
          return;
        }
        const base = pg.getViewport({ scale: 1 });
        const targetW = fitPage && availH > 0 ? Math.min(fitW, (availH * base.width) / base.height) : fitW * zoom;
        setSheetW(targetW);
        const cssScale = targetW / base.width;
        // Supersample hard: render well beyond CSS pixels (device pixels ×2
        // headroom, canvas size capped for memory) so the browser's downscale
        // keeps edges crisp at any zoom or display scaling.
        const dpr = Math.min(window.devicePixelRatio || 1, 3);
        const maxScale = Math.min(6144 / base.width, 6144 / base.height, Math.sqrt(36e6 / (base.width * base.height)));
        const pxScale = Math.min(cssScale * dpr * 2, maxScale);
        const viewport = pg.getViewport({ scale: pxScale });
        canvas.width = Math.max(1, Math.floor(viewport.width));
        canvas.height = Math.max(1, Math.floor(viewport.height));
        canvas.style.width = `${Math.round(targetW)}px`;
        canvas.style.height = `${Math.round(targetW * (base.height / base.width))}px`;
        task = pg.render({ canvasContext: ctx, viewport });
        await task.promise;
        if (cancelled) return;
        setReadyPage(page);
        rendered = true;
        // Selectable text over the canvas (best-effort: image-only pages skip it).
        if (box?.isConnected) {
          box.replaceChildren();
          layer = new TextLayer({ textContentSource: pg.streamTextContent(), container: box, viewport: pg.getViewport({ scale: cssScale }) });
          await layer.render();
        }
      } catch {
        // Once the canvas is on screen, later failures (e.g. text layer on an
        // image-only page) must not trigger the text fallback.
        if (!cancelled && !rendered) errRef.current();
      }
    })();
    return () => {
      cancelled = true;
      task?.cancel();
      layer?.cancel();
      box?.replaceChildren();
    };
  }, [url, page, zoom, fitW, fitPage, availH]);

  return (
    <div ref={wrapRef} className="relative">
      {!ready && <div className="aspect-[1/1.3] w-full animate-pulse rounded-md bg-sunk" aria-hidden />}
      <div
        style={{
          width: sheetW ? `${Math.round(sheetW)}px` : '100%',
          // Integer-pixel centering: a half-pixel offset makes the browser
          // composite the sheet softly ("fuzzy" text) even when the canvas is sharp.
          marginLeft: sheetW && fitW > sheetW ? `${Math.round((fitW - sheetW) / 2)}px` : undefined,
        }}
        className={ready ? 'relative overflow-hidden rounded-md bg-white shadow-[0_2px_18px_rgba(30,25,15,0.16)] ring-1 ring-line' : 'hidden'}
      >
        <canvas ref={canvasRef} className="block" aria-label={`PDF page ${page}`} />
        <div ref={layerRef} className="pdf-text-layer" role="group" aria-label={`Page ${page} text`} />
      </div>
    </div>
  );
}
