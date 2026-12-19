import { useEffect, useRef, useState } from 'react';
import { loadPdf, renderPage, type PdfDoc } from '../pdf';

/**
 * Renders one exact page of a PDF (the material's own file) to a canvas —
 * figures, layout and all — instead of extracted text. Fits the pane width,
 * scales with `zoom`, and reports failure via `onError` (missing file,
 * out-of-range page, load problem) so the caller can fall back to page text.
 * Built on the app's shared pdf.ts loader/renderer (same worker setup as the
 * reader and Katana).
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
  onError,
}: {
  url: string;
  page: number; // 1-based page in this PDF file
  zoom?: number; // 1 = fit pane width
  onError: () => void;
}) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const errRef = useRef(onError);
  errRef.current = onError;
  const [fitW, setFitW] = useState(0);
  const [readyPage, setReadyPage] = useState(0);
  const ready = readyPage === page;

  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    setFitW(el.clientWidth);
    const ro = new ResizeObserver(() => setFitW(el.clientWidth));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    if (!fitW || !canvasRef.current) return;
    let cancelled = false;
    let cancelRender = () => {};
    (async () => {
      try {
        const doc = await loadDoc(url);
        if (cancelled) return;
        if (page < 1 || page > doc.numPages) {
          errRef.current();
          return;
        }
        const job = renderPage(doc, page, canvasRef.current!, fitW * zoom);
        cancelRender = job.cancel;
        await job.promise;
        if (!cancelled) setReadyPage(page);
      } catch {
        if (!cancelled) errRef.current();
      }
    })();
    return () => {
      cancelled = true;
      cancelRender();
    };
  }, [url, page, zoom, fitW]);

  return (
    <div ref={wrapRef} className="relative">
      {!ready && <div className="aspect-[1/1.3] w-full animate-pulse rounded-md bg-sunk" aria-hidden />}
      <div
        style={{ width: fitW ? `${Math.round(fitW * zoom)}px` : '100%' }}
        className={ready ? 'mx-auto overflow-hidden rounded-md bg-white shadow-[0_2px_18px_rgba(30,25,15,0.16)] ring-1 ring-line' : 'hidden'}
      >
        <canvas ref={canvasRef} className="block h-auto w-full" aria-label={`PDF page ${page}`} />
      </div>
    </div>
  );
}
