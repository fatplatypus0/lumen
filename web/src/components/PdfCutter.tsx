import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { PdfDoc } from '../pdf';
import { PdfPage } from './PdfViewer';
import { Button } from './ui';
import { t as lt, tf, tn } from '../i18n';

/** Two-handle slider over 1..total. */
function RangeSlider({ total, from, to, onChange }: { total: number; from: number; to: number; onChange: (a: number, b: number) => void }) {
  const track = useRef<HTMLDivElement>(null);
  const drag = useRef<'from' | 'to' | null>(null);
  const span = Math.max(1, total - 1);
  const pos = (n: number) => ((n - 1) / span) * 100;

  const pageAt = (clientX: number) => {
    const r = track.current!.getBoundingClientRect();
    const t = Math.min(1, Math.max(0, (clientX - r.left) / r.width));
    return Math.round(t * span) + 1;
  };
  const move = (clientX: number) => {
    const n = pageAt(clientX);
    if (drag.current === 'from') onChange(Math.min(n, to), to);
    else if (drag.current === 'to') onChange(from, Math.max(n, from));
  };
  const key = (which: 'from' | 'to') => (e: React.KeyboardEvent) => {
    const d = e.key === 'ArrowLeft' || e.key === 'ArrowDown' ? -1 : e.key === 'ArrowRight' || e.key === 'ArrowUp' ? 1 : 0;
    if (!d) return;
    e.preventDefault();
    if (which === 'from') onChange(Math.min(to, Math.max(1, from + d)), to);
    else onChange(from, Math.max(from, Math.min(total, to + d)));
  };

  if (total < 2) return null;
  return (
    <div className="select-none py-3">
      <div
        ref={track}
        className="relative h-1.5 cursor-pointer rounded-full bg-sunk"
        onPointerDown={(e) => {
          const n = pageAt(e.clientX);
          drag.current = Math.abs(n - from) <= Math.abs(n - to) ? 'from' : 'to';
          if (n < from) drag.current = 'from';
          if (n > to) drag.current = 'to';
          (e.target as HTMLElement).setPointerCapture?.(e.pointerId);
          move(e.clientX);
        }}
        onPointerMove={(e) => drag.current && move(e.clientX)}
        onPointerUp={() => (drag.current = null)}
      >
        <div className="absolute inset-y-0 rounded-full bg-mark-strong" style={{ left: `${pos(from)}%`, right: `${100 - pos(to)}%` }} />
        {(['from', 'to'] as const).map((w) => (
          <button
            key={w}
            type="button"
            role="slider"
            aria-label={w === 'from' ? lt('pc.startPage') : lt('pc.endPage')}
            aria-valuemin={1}
            aria-valuemax={total}
            aria-valuenow={w === 'from' ? from : to}
            onKeyDown={key(w)}
            className="absolute top-1/2 size-[18px] -translate-x-1/2 -translate-y-1/2 cursor-grab rounded-full border-2 border-ink bg-surface shadow-sm active:cursor-grabbing"
            style={{ left: `${pos(w === 'from' ? from : to)}%`, zIndex: w === 'to' && from === to ? 2 : 1 }}
          />
        ))}
      </div>
      <div className="num mt-2.5 flex justify-between font-mono text-[11px] text-faint">
        <span>1</span>
        <span>{total}</span>
      </div>
    </div>
  );
}

/**
 * Choose "from page __ to page __" with live thumbnails and hand the range back.
 * The caller performs the cut and shows the resulting file on its own.
 */
export function PdfCutter({
  doc,
  initialFrom = 1,
  initialTo,
  onConfirm,
  confirmLabel = lt('cutter.cutAndOpen'),
  busy,
  pageLabel,
  heading = lt('cutter.heading'),
  children,
}: {
  doc: PdfDoc;
  initialFrom?: number;
  initialTo?: number;
  onConfirm: (from: number, to: number) => void | Promise<void>;
  confirmLabel?: string;
  busy?: boolean;
  pageLabel?: (n: number) => string;
  heading?: string;
  children?: ReactNode;
}) {
  const total = doc.numPages;
  const clamp = (n: number) => Math.min(total, Math.max(1, n));
  const [fromText, setFromText] = useState(String(clamp(initialFrom)));
  const [toText, setToText] = useState(String(clamp(initialTo ?? total)));
  const [range, setRange] = useState({ from: clamp(initialFrom), to: clamp(initialTo ?? total) });
  const [anchor, setAnchor] = useState<number | null>(null);
  const [aspect, setAspect] = useState(Math.SQRT2);
  const thumbs = useRef<(HTMLButtonElement | null)[]>([]);

  useEffect(() => {
    doc.getPage(1).then((p) => {
      const v = p.getViewport({ scale: 1 });
      setAspect(v.height / v.width);
    });
  }, [doc]);

  const apply = useCallback(
    (a: number, b: number) => {
      const lo = clamp(Math.min(a, b));
      const hi = clamp(Math.max(a, b));
      setRange({ from: lo, to: hi });
      setFromText(String(lo));
      setToText(String(hi));
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [total],
  );

  const f = parseInt(fromText, 10);
  const t = parseInt(toText, 10);
  const error = useMemo(() => {
    if (!fromText || !toText) return lt('pc.errBoth');
    if (f < 1) return lt('pc.errStart1');
    if (t > total || f > total) return tf('pc.errCount', { n: total });
    if (f > t) return lt('pc.errOrder');
    return null;
  }, [fromText, toText, f, t, total]);

  useEffect(() => {
    if (!error) setRange({ from: f, to: t });
  }, [error, f, t]);

  const { from, to } = range;
  const count = to - from + 1;

  const onThumb = (n: number, shift: boolean) => {
    if (shift) {
      apply(from, n);
      setAnchor(null);
    } else if (anchor === null) {
      apply(n, n);
      setAnchor(n);
    } else {
      apply(anchor, n);
      setAnchor(null);
    }
  };

  const presets = [
    { label: lt('cutter.all'), a: 1, b: total },
    ...(total > 1
      ? [
          { label: lt('cutter.firstHalf'), a: 1, b: Math.ceil(total / 2) },
          { label: lt('cutter.secondHalf'), a: Math.ceil(total / 2) + 1, b: total },
        ]
      : []),
  ];

  const scrollTo = (n: number) => thumbs.current[n - 1]?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });

  return (
    <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
      <aside aria-label={lt('aria.cutter.panel')} className="flex shrink-0 flex-col border-b border-line bg-surface lg:w-[340px] lg:border-b-0 lg:border-r">
        <div className="flex-1 overflow-auto p-6">
          <div className="eyebrow">{lt('cutter.cutPages')}</div>
          <h2 className="mt-1.5 font-serif text-[24px] leading-tight">{heading}</h2>

          <div className="mt-6 grid grid-cols-[1fr_auto_1fr] items-end gap-3">
            <label>
              <span className="mb-1.5 block text-[12px] text-muted">{lt('cutter.fromPage')}</span>
              <input
                className="input num h-12 text-center font-mono text-[20px]"
                inputMode="numeric"
                value={fromText}
                onChange={(e) => setFromText(e.target.value.replace(/\D/g, ''))}
                onBlur={() => !error && scrollTo(from)}
                aria-label={lt('aria.from.page')}
              />
            </label>
            <span className="pb-3.5 text-[13px] text-faint">{lt('cutter.to')}</span>
            <label>
              <span className="mb-1.5 block text-[12px] text-muted">{lt('cutter.toPage')}</span>
              <input
                className="input num h-12 text-center font-mono text-[20px]"
                inputMode="numeric"
                value={toText}
                onChange={(e) => setToText(e.target.value.replace(/\D/g, ''))}
                onBlur={() => !error && scrollTo(to)}
                aria-label={lt('aria.to.page')}
              />
            </label>
          </div>

          <RangeSlider total={total} from={from} to={to} onChange={apply} />

          <div className="min-h-[40px] text-[13px]" aria-live="polite">
            {error ? (
              <span className="text-bad">{error}</span>
            ) : (
              <span className="text-ink-2">
                {lt('cutter.keeping')}{' '}
                <span className="hl num font-semibold text-ink">
                  {count} {lt('cutter.of')} {total}
                </span>{' '}
                {tn('cutter.page', total)}
                {pageLabel && (
                  <span className="text-muted">
                    {' '}
                    ({pageLabel(from)} – {pageLabel(to).replace(/^original /, '')})
                  </span>
                )}
                .
              </span>
            )}
          </div>

          <div className="mt-2 flex flex-wrap gap-1.5">
            {presets.map((p) => {
              const on = !error && from === p.a && to === p.b;
              return (
                <button
                  key={p.label}
                  onClick={() => apply(p.a, p.b)}
                  className={`rounded-md border px-2.5 py-1 text-[12px] font-medium transition ${on ? 'border-ink bg-ink text-on-ink' : 'border-line-strong text-ink-2 hover:bg-sunk'}`}
                >
                  {p.label}
                </button>
              );
            })}
          </div>

          <p className="mt-5 text-[12.5px] leading-relaxed text-muted">{anchor !== null ? <span className="text-ink">{tf('cutter.anchorSet', { anchor })}</span> : <>{lt('cutter.hint')}</>}</p>

          {children && <div className="mt-6 space-y-4 border-t border-line pt-5">{children}</div>}
        </div>
        <div className="border-t border-line p-4">
          <Button variant="primary" size="lg" className="w-full" disabled={!!error} loading={busy} onClick={() => onConfirm(from, to)}>
            {confirmLabel}
            {!error && (
              <span className="num font-normal text-on-ink/55">
                pp. {from}–{to}
              </span>
            )}
          </Button>
        </div>
      </aside>

      <div className="min-h-0 flex-1 overflow-auto bg-sunk/60 p-6">
        <div className="grid gap-x-4 gap-y-5" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(124px, 1fr))' }}>
          {Array.from({ length: total }, (_, i) => {
            const n = i + 1;
            const inRange = !error && n >= from && n <= to;
            const edge = inRange && (n === from || n === to);
            return (
              <button
                key={n}
                ref={(el) => void (thumbs.current[i] = el)}
                onClick={(e) => onThumb(n, e.shiftKey)}
                className="group flex flex-col items-center gap-2 outline-offset-4"
                title={tf('cutter.pageN', { n })}
                aria-pressed={inRange}
              >
                <div className={`relative rounded-[3px] transition ${inRange ? 'ring-[3px] ring-mark-strong' : 'opacity-40 grayscale group-hover:opacity-75'} ${anchor === n ? 'ring-ink' : ''}`}>
                  <PdfPage doc={doc} pageNo={n} width={108} aspect={aspect} rootMargin="400px" className="rounded-[3px] shadow-[0_1px_3px_rgba(var(--sh),calc(0.15*var(--sh-k)))]" />
                  {edge && (
                    <span className="absolute -top-2.5 left-1/2 -translate-x-1/2 rounded bg-ink px-1.5 py-px text-[10px] font-semibold uppercase tracking-wider text-on-ink">
                      {from === to ? lt('cutter.badge.only') : n === from ? lt('cutter.badge.start') : lt('cutter.badge.end')}
                    </span>
                  )}
                </div>
                <span className={`num text-[11.5px] ${inRange ? 'font-semibold text-ink' : 'text-faint'}`}>
                  {n}
                  {pageLabel && <span className="font-normal text-faint"> · p.{pageLabel(n).replace(/\D+/g, '')}</span>}
                </span>
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}
