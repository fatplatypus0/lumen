import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Minus, Plus, ChevronUp, ChevronDown } from 'lucide-react';
import { TextLayer } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { renderPage, usePdf, type PdfDoc, type PdfSource } from '../pdf';
import { Spinner } from './ui';
import { t as lt, tf } from '../i18n';

/** Lazily rendered page canvas (renders only near the viewport). With textLayer, a pdf.js
 *  text layer sits over the canvas so page text is selectable and readable by screen
 *  readers (the canvas itself is hidden from assistive tech). Cutter thumbnails opt out. */
export function PdfPage({
  doc,
  pageNo,
  width,
  aspect,
  rootMargin = '600px',
  className = '',
  textLayer = false,
}: {
  doc: PdfDoc;
  pageNo: number;
  width: number;
  aspect: number;
  rootMargin?: string;
  className?: string;
  textLayer?: boolean;
}) {
  const wrap = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const layerBox = useRef<HTMLDivElement>(null);
  const [near, setNear] = useState(false);
  const [ready, setReady] = useState(false);
  const [own, setOwn] = useState<number | null>(null);

  useEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const io = new IntersectionObserver(([e]) => setNear(e.isIntersecting), { rootMargin });
    io.observe(el);
    return () => io.disconnect();
  }, [rootMargin]);

  useEffect(() => {
    if (!near || !canvas.current || width < 20) return;
    let cancel = () => {};
    const t = setTimeout(() => {
      const job = renderPage(doc, pageNo, canvas.current!, width);
      cancel = job.cancel;
      job.promise
        .then((a) => {
          if (a) setOwn(a);
          setReady(true);
        })
        .catch(() => {});
    }, 30);
    return () => {
      clearTimeout(t);
      cancel();
    };
  }, [near, doc, pageNo, width]);

  // Text layer over the canvas, aligned to the same CSS width. Rebuilt on zoom/resize;
  // failures (scanned-image PDFs have no text items) simply leave the canvas as-is.
  useEffect(() => {
    if (!textLayer || !near || !layerBox.current || width < 20) return;
    let cancelled = false;
    let layer: TextLayer | null = null;
    const box = layerBox.current;
    (async () => {
      const page = await doc.getPage(pageNo);
      if (cancelled || !box.isConnected) return;
      const base = page.getViewport({ scale: 1 });
      const viewport = page.getViewport({ scale: width / base.width });
      box.replaceChildren();
      layer = new TextLayer({ textContentSource: page.streamTextContent(), container: box, viewport });
      await layer.render();
    })().catch(() => {});
    return () => {
      cancelled = true;
      layer?.cancel();
      box.replaceChildren();
    };
  }, [textLayer, near, doc, pageNo, width]);

  return (
    <div ref={wrap} className={`pdf-page relative overflow-hidden bg-white ${className}`} style={{ width, height: Math.round(width * (own ?? aspect)) }}>
      <canvas ref={canvas} aria-hidden="true" className={`block transition-opacity duration-300 ${ready ? 'opacity-100' : 'opacity-0'}`} />
      {textLayer && <div ref={layerBox} className="pdf-text-layer" role="group" aria-label={tf('aria.pageText', { page: pageNo })} />}
    </div>
  );
}

export function PdfViewer({
  src,
  initialPage,
  page,
  pageLabel,
  onPageChange,
  toolbarExtra,
  className = '',
}: {
  src: PdfSource;
  initialPage?: number;
  /** Controlled page target (e.g. the tutor panel's stepper): scrolls there when it changes. */
  page?: number;
  pageLabel?: (n: number) => string;
  /** Reports the page under the viewport (and any controlled jump) back to the parent. */
  onPageChange?: (n: number) => void;
  toolbarExtra?: ReactNode;
  className?: string;
}) {
  const { doc, error, loading } = usePdf(src);
  const scroller = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(800);
  const [zoom, setZoom] = useState(1);
  const [aspect, setAspect] = useState(Math.SQRT2);
  const [current, setCurrent] = useState(1);
  const [jump, setJump] = useState('');
  const refs = useRef<(HTMLDivElement | null)[]>([]);
  const ratios = useRef(new Map<number, number>());
  const jumped = useRef(false);

  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setW(el.clientWidth));
    ro.observe(el);
    setW(el.clientWidth);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    if (!doc) return;
    doc.getPage(1).then((p) => {
      const v = p.getViewport({ scale: 1 });
      setAspect(v.height / v.width);
    });
  }, [doc]);

  useEffect(() => {
    if (!doc || !scroller.current) return;
    const io = new IntersectionObserver(
      (entries) => {
        for (const e of entries) ratios.current.set(Number((e.target as HTMLElement).dataset.page), e.intersectionRatio);
        let best = 1;
        let r = -1;
        for (const [p, x] of ratios.current) if (x > r) [best, r] = [p, x];
        setCurrent(best);
        onPageChange?.(best);
      },
      { root: scroller.current, threshold: [0, 0.25, 0.5, 0.75, 1] },
    );
    refs.current.forEach((el) => el && io.observe(el));
    return () => io.disconnect();
  }, [doc, onPageChange]);

  const pageW = Math.max(220, Math.round(Math.min(w - 64, 860) * zoom));
  const goTo = (n: number, smooth = true) => {
    if (!doc) return;
    refs.current[Math.min(doc.numPages, Math.max(1, n)) - 1]?.scrollIntoView({ behavior: smooth ? 'smooth' : 'auto', block: 'start' });
  };

  useEffect(() => {
    if (doc && initialPage && !jumped.current) {
      jumped.current = true;
      setTimeout(() => goTo(initialPage, false), 80);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [doc, initialPage]);

  // Controlled page target: scroll there; the observer above reports it back through
  // onPageChange, so parent state and this viewer stay in agreement (no feedback loop —
  // once `current` catches up the guard below is false).
  useEffect(() => {
    if (doc && page && page !== current) goTo(page);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [page, doc]);

  const iconBtn = 'rounded-md p-1.5 text-muted hover:bg-sunk hover:text-ink disabled:opacity-30';
  return (
    <div className={`flex min-h-0 flex-col ${className}`}>
      <div className="no-print flex h-11 shrink-0 items-center gap-3 border-b border-line bg-surface px-3">
        <div className="flex items-center gap-0.5">
          <button className={iconBtn} onClick={() => goTo(current - 1)} disabled={current <= 1} aria-label={lt('aria.previous.page')}>
            <ChevronUp className="size-4" />
          </button>
          <button className={iconBtn} onClick={() => goTo(current + 1)} disabled={!doc || current >= doc.numPages} aria-label={lt('aria.next.page')}>
            <ChevronDown className="size-4" />
          </button>
        </div>
        <form
          className="flex items-center gap-1.5 text-[12.5px] text-muted"
          onSubmit={(e) => {
            e.preventDefault();
            const n = parseInt(jump, 10);
            if (n) goTo(n);
            setJump('');
          }}
        >
          <input
            className="num h-7 w-11 rounded-md border border-line-strong bg-surface text-center font-mono text-[12px] text-ink outline-none focus:border-ink"
            value={jump}
            placeholder={String(current)}
            onChange={(e) => setJump(e.target.value.replace(/\D/g, ''))}
            aria-label={lt('aria.go.to.page')}
          />
          <span className="num">
            {lt('cutter.of')} {doc?.numPages ?? '–'}
          </span>
          {pageLabel && doc && <span className="hidden text-faint sm:inline">· {pageLabel(current)}</span>}
        </form>
        <div className="flex items-center gap-0.5 border-l border-line pl-3">
          <button className={iconBtn} onClick={() => setZoom((z) => Math.max(0.4, +(z - 0.15).toFixed(2)))} aria-label={lt('aria.zoom.out')}>
            <Minus className="size-3.5" />
          </button>
          <button className="num w-12 rounded-md py-1 text-center font-mono text-[11.5px] text-muted hover:bg-sunk" onClick={() => setZoom(1)} title={lt('title.fit.width')}>
            {Math.round(zoom * 100)}%
          </button>
          <button className={iconBtn} onClick={() => setZoom((z) => Math.min(2.5, +(z + 0.15).toFixed(2)))} aria-label={lt('aria.zoom.in')}>
            <Plus className="size-3.5" />
          </button>
        </div>
        <div className="ml-auto flex items-center gap-2">{toolbarExtra}</div>
      </div>
      <div ref={scroller} className="min-h-0 flex-1 overflow-auto bg-canvas">
        {loading && (
          <div className="flex h-64 items-center justify-center">
            <Spinner className="size-5" />
          </div>
        )}
        {error && (
          <div className="p-10 text-center text-[13px] text-bad">
            {lt('pdf.cantOpen')} {error}
          </div>
        )}
        {doc && (
          <div className="flex flex-col items-center gap-6 px-8 py-8">
            {Array.from({ length: doc.numPages }, (_, i) => (
              <div key={i} ref={(el) => void (refs.current[i] = el)} data-page={i + 1} className="flex scroll-mt-6 flex-col items-center gap-2">
                <PdfPage
                  doc={doc}
                  pageNo={i + 1}
                  width={pageW}
                  aspect={aspect}
                  textLayer
                  className="shadow-[0_1px_2px_rgba(var(--sh),calc(0.08*var(--sh-k))),0_8px_24px_-8px_rgba(var(--sh),calc(0.18*var(--sh-k)))]"
                />
                <div className="num font-mono text-[11px] text-muted">
                  {i + 1}
                  {pageLabel ? ` · ${pageLabel(i + 1)}` : ''}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
