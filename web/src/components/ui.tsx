import type * as React from 'react';
import { cloneElement, createContext, isValidElement, useCallback, useContext, useEffect, useId, useLayoutEffect, useRef, useState, type ButtonHTMLAttributes, type ReactNode } from 'react';
import { X, Loader2, Check, CircleAlert } from 'lucide-react';
import { t as lt } from '../i18n';

// ---------------------------------------------------------------- Button
type Variant = 'primary' | 'secondary' | 'ghost' | 'danger' | 'mark';
const V: Record<Variant, string> = {
  primary: 'bg-ink text-on-ink shadow-xs hover:bg-ink-2 disabled:bg-ink/40 disabled:shadow-none',
  secondary: 'bg-surface text-ink border border-line-strong shadow-xs hover:bg-sunk hover:border-faint disabled:shadow-none',
  ghost: 'text-ink-2 hover:bg-sunk hover:text-ink',
  danger: 'text-bad hover:bg-bad-bg',
  mark: 'bg-mark text-ink shadow-xs hover:bg-mark-strong disabled:shadow-none',
};
const S = { sm: 'h-8 px-2.5 text-[12.5px] gap-1.5', md: 'h-9 px-3.5 text-[13px] gap-2', lg: 'h-11 px-5 text-[14px] gap-2' };
/** Shared button chrome: color transitions + a subtle press (scale) with a quick return. */
const BTN_BASE =
  'inline-flex shrink-0 select-none items-center justify-center rounded-lg font-medium whitespace-nowrap transition-[color,background-color,border-color,box-shadow,transform] duration-150 active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-50 disabled:active:scale-100';

export function Button({
  variant = 'secondary',
  size = 'md',
  loading,
  className = '',
  children,
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant; size?: keyof typeof S; loading?: boolean }) {
  return (
    <button {...rest} disabled={rest.disabled || loading} className={`${BTN_BASE} ${V[variant]} ${S[size]} ${className}`}>
      {loading && <Loader2 className="size-3.5 animate-spin" />}
      {children}
    </button>
  );
}

/** Same look as Button, for router links / anchors. */
export const btn = (variant: Variant = 'secondary', size: keyof typeof S = 'md', extra = '') => `${BTN_BASE} ${V[variant]} ${S[size]} ${extra}`;

export const Spinner = ({ className = 'size-4' }: { className?: string }) => <Loader2 className={`animate-spin text-muted ${className}`} />;

export function Loading({ label }: { label?: string }) {
  return (
    <div className="flex h-56 flex-col items-center justify-center gap-3 text-[13px] text-muted">
      <Spinner className="size-5" />
      {label}
    </div>
  );
}

// ---------------------------------------------------------------- Meter
export function Meter({
  value,
  className = '',
  tone = 'ink',
  height = 'h-1',
  label,
}: {
  value: number;
  className?: string;
  tone?: 'ink' | 'good' | 'mark' | 'bad';
  height?: string;
  /** Announced to screen readers. Omit when the bar only repeats an adjacent visible number. */
  label?: string;
}) {
  const c = tone === 'good' ? 'bg-good' : tone === 'mark' ? 'bg-mark-strong' : tone === 'bad' ? 'bg-bad/70' : 'bg-ink';
  const pct = Math.max(0, Math.min(1, value || 0)) * 100;
  // Render at 0 for one frame so the bar visibly fills to its value on mount.
  const [armed, setArmed] = useState(false);
  useEffect(() => {
    const raf = requestAnimationFrame(() => setArmed(true));
    return () => cancelAnimationFrame(raf);
  }, []);
  const aria = label ? ({ role: 'progressbar', 'aria-label': label, 'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-valuenow': Math.round(pct) } as const) : ({ 'aria-hidden': true } as const);
  return (
    <div {...aria} className={`w-full overflow-hidden rounded-full bg-sunk ${height} ${className}`}>
      <div className={`h-full rounded-full transition-[width] duration-500 ease-out ${c}`} style={{ width: `${armed ? pct : 0}%` }} />
    </div>
  );
}

export function Indeterminate({ className = '', label = lt('ui.working') }: { className?: string; label?: string }) {
  return (
    <div role="progressbar" aria-label={label} className={`relative h-0.5 w-full overflow-hidden bg-sunk ${className}`}>
      <div className="indet absolute inset-y-0 w-1/3 bg-ink/60" />
    </div>
  );
}

// ---------------------------------------------------------------- Mastery status
export const STATUS: Record<string, string> = { New: 'bg-line-strong', Learning: 'bg-bad/70', Reviewing: 'bg-mark-strong', Known: 'bg-good/60', Mastered: 'bg-good' };
/** Meter tone matching the STATUS dot for a stage, so dot and bar always agree. */
export const stageTone = (label: string): 'ink' | 'bad' | 'mark' | 'good' =>
  label === 'Learning' ? 'bad' : label === 'Reviewing' ? 'mark' : label === 'Known' || label === 'Mastered' ? 'good' : 'ink';
export function Status({ label, className = '' }: { label: string; className?: string }) {
  return (
    <span className={`inline-flex items-center gap-1.5 text-[12px] text-ink-2 ${className}`}>
      <span className={`size-1.5 rounded-full ${STATUS[label] ?? 'bg-line-strong'}`} />
      {STATUS[label] ? lt('stage.' + label) : label}
    </span>
  );
}

// ---------------------------------------------------------------- Deck cover
const COVERS = [
  ['#dfe7df', '#3d5a45'],
  ['#ebe1cf', '#6b5432'],
  ['#dde3ec', '#3c4e6b'],
  ['#ecdcd6', '#7a3f2e'],
  ['#e4ddeb', '#56406f'],
  ['#e5e4cc', '#5b5a2c'],
];
export function Cover({ id, title, size = 'md' }: { id: number; title: string; size?: 'sm' | 'md' | 'lg' }) {
  const [bg, fg] = COVERS[id % COVERS.length];
  const letters = title
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]!.toUpperCase())
    .join('');
  const dims = size === 'sm' ? 'h-9 w-7 text-[13px]' : size === 'lg' ? 'h-16 w-12 text-[22px]' : 'h-12 w-9 text-[16px]';
  return (
    <div
      className={`cover relative flex shrink-0 items-center justify-center overflow-hidden rounded-[3px] font-serif font-medium ${dims}`}
      style={{ '--cv-bg': bg, '--cv-fg': fg } as React.CSSProperties}
    >
      <span className="absolute inset-y-0 left-0 w-[3px] bg-current opacity-20" />
      {letters || '·'}
    </div>
  );
}

// ---------------------------------------------------------------- Modal
const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

export function Modal({ open, onClose, title, children, size = 'md' }: { open: boolean; onClose: () => void; title?: ReactNode; children: ReactNode; size?: 'md' | 'xl' }) {
  const panelRef = useRef<HTMLDivElement>(null);
  const titleId = useId();
  // Ref so an inline onClose lambda doesn't re-run the focus effect every render.
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    if (!open) return;
    const prev = document.activeElement as HTMLElement | null;
    const panel = panelRef.current;
    // Initial focus: whatever autoFocus already claimed, else the first control, else the panel.
    if (panel && !panel.contains(document.activeElement)) {
      const first = panel.querySelector<HTMLElement>('[autofocus]') ?? Array.from(panel.querySelectorAll<HTMLElement>(FOCUSABLE)).find((el) => el.getAttribute('aria-label') !== 'Close');
      (first ?? panel).focus();
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') return closeRef.current();
      // Trap Tab inside the dialog so keyboard and screen-reader users can't wander behind it.
      if (e.key === 'Tab' && panel) {
        const items = Array.from(panel.querySelectorAll<HTMLElement>(FOCUSABLE)).filter((el) => el.offsetParent !== null || el === document.activeElement);
        if (items.length === 0) return;
        const first = items[0];
        const last = items[items.length - 1];
        if (e.shiftKey && (document.activeElement === first || !panel.contains(document.activeElement))) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && (document.activeElement === last || !panel.contains(document.activeElement))) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    document.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('keydown', onKey, true);
      prev?.focus?.();
    };
  }, [open]);
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-ink/25 p-4 backdrop-blur-[2px]" onMouseDown={onClose}>
      <div
        ref={panelRef}
        tabIndex={-1}
        className={`rise flex max-h-[92vh] w-full flex-col overflow-hidden rounded-xl border border-line bg-surface shadow-lg outline-none ${size === 'xl' ? 'max-w-6xl' : 'max-w-lg'}`}
        onMouseDown={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-labelledby={title ? titleId : undefined}
      >
        <div className="flex h-12 shrink-0 items-center justify-between border-b border-line pl-5 pr-2">
          <div id={titleId} className="text-[14px] font-semibold">
            {title}
          </div>
          <button type="button" className="rounded-md p-1.5 text-muted hover:bg-sunk hover:text-ink" onClick={onClose} aria-label={lt('aria.close')}>
            <X className="size-4" />
          </button>
        </div>
        <div className="min-h-0 flex-1 overflow-auto">{children}</div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- Menu (overflow)
export function Menu({ trigger, items }: { trigger: ReactNode; items: { label: string; onClick: () => void; danger?: boolean }[] }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const close = useCallback((refocus: boolean) => {
    setOpen(false);
    if (refocus) ref.current?.querySelector<HTMLElement>('button, [href], [tabindex]')?.focus();
  }, []);
  useEffect(() => {
    if (!open) return;
    listRef.current?.querySelector('button')?.focus();
    const onMouse = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') return close(true);
      if (e.key === 'Tab') return setOpen(false);
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'Home' || e.key === 'End') {
        e.preventDefault();
        const btns = Array.from(listRef.current?.querySelectorAll('button') ?? []);
        if (btns.length === 0) return;
        const cur = btns.indexOf(document.activeElement as HTMLButtonElement);
        const next = e.key === 'Home' ? 0 : e.key === 'End' ? btns.length - 1 : (cur + (e.key === 'ArrowDown' ? 1 : -1) + btns.length) % btns.length;
        btns[next].focus();
      }
    };
    window.addEventListener('mousedown', onMouse);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onMouse);
      window.removeEventListener('keydown', onKey);
    };
  }, [open, close]);
  const triggerNode = isValidElement<Record<string, unknown>>(trigger) ? cloneElement(trigger, { 'aria-haspopup': 'menu', 'aria-expanded': open }) : trigger;
  return (
    <div className="relative" ref={ref}>
      <div onClick={() => setOpen(!open)}>{triggerNode}</div>
      {open && (
        <div ref={listRef} role="menu" className="rise absolute right-0 z-40 mt-1 min-w-44 rounded-lg border border-line bg-surface p-1 shadow-md">
          {items.map((it) => (
            <button
              key={it.label}
              type="button"
              role="menuitem"
              onClick={() => {
                close(true);
                it.onClick();
              }}
              className={`block w-full rounded-md px-2.5 py-1.5 text-left text-[13px] ${it.danger ? 'text-bad hover:bg-bad-bg' : 'text-ink-2 hover:bg-sunk'}`}
            >
              {it.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- Toasts
type ToastOpts = { action?: { label: string; onClick: () => void }; duration?: number };
type Toast = { id: number; text: string; tone: 'ok' | 'err'; action?: ToastOpts['action'] };
const ToastCtx = createContext<(text: string, tone?: 'ok' | 'err', opts?: ToastOpts) => void>(() => {});
export const useToast = () => useContext(ToastCtx);

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  // The dismiss timer must not run while someone is reading or reaching for a toast:
  // hovering it or focusing a button inside pauses the countdown (and only resumes with
  // the time that was left) — otherwise the Undo button vanishes mid-click.
  const timers = useRef(new Map<number, { timer: ReturnType<typeof setTimeout>; deadline: number; pausedAt: number | null; hover: boolean; focus: boolean }>());
  const dismiss = useCallback((id: number) => {
    const entry = timers.current.get(id);
    if (entry) {
      clearTimeout(entry.timer);
      timers.current.delete(id);
    }
    setToasts((list) => list.filter((x) => x.id !== id));
  }, []);
  const sync = useCallback(
    (id: number) => {
      const entry = timers.current.get(id);
      if (!entry) return;
      clearTimeout(entry.timer);
      const reading = entry.hover || entry.focus;
      if (reading) {
        if (entry.pausedAt == null) entry.pausedAt = Date.now();
        return;
      }
      if (entry.pausedAt != null) {
        entry.deadline += Date.now() - entry.pausedAt; // hold the remaining time, don't burn it
        entry.pausedAt = null;
      }
      entry.timer = setTimeout(() => dismiss(id), Math.max(0, entry.deadline - Date.now()));
    },
    [dismiss],
  );
  const push = useCallback(
    (text: string, tone: 'ok' | 'err' = 'ok', opts: ToastOpts = {}) => {
      const id = Date.now() + Math.random();
      // Toasts with an action (e.g. Undo) stay longer; errors longer than successes.
      const ms = opts.duration ?? (opts.action ? 8000 : tone === 'err' ? 6000 : 3500);
      timers.current.set(id, { timer: setTimeout(() => dismiss(id), ms), deadline: Date.now() + ms, pausedAt: null, hover: false, focus: false });
      setToasts((t) => [...t.slice(-2), { id, text, tone, action: opts.action }]);
    },
    [dismiss],
  );
  const hover = (id: number, on: boolean) => {
    const entry = timers.current.get(id);
    if (entry) entry.hover = on;
    sync(id);
  };
  const focus = (id: number, on: boolean) => {
    const entry = timers.current.get(id);
    if (entry) entry.focus = on;
    sync(id);
  };
  return (
    <ToastCtx.Provider value={push}>
      {children}
      <AskHost />
      {/* aria-live so screen readers announce "Deck deleted", "Time's up", etc. */}
      <div aria-live="polite" className="no-print pointer-events-none fixed inset-x-0 bottom-5 z-[60] flex flex-col items-center gap-2 px-4" style={{ paddingBottom: 'env(safe-area-inset-bottom)' }}>
        {toasts.map((t) => (
          <div
            key={t.id}
            role="status"
            className="rise pointer-events-auto flex max-w-md items-center gap-2.5 rounded-lg bg-ink py-2.5 pl-4 pr-2 text-[13px] text-on-ink shadow-lg"
            onPointerEnter={() => hover(t.id, true)}
            onPointerLeave={() => hover(t.id, false)}
            onFocus={() => focus(t.id, true)}
            onBlur={() => focus(t.id, false)}
          >
            {t.tone === 'ok' ? <Check className="size-3.5 shrink-0 text-mark" strokeWidth={2.5} /> : <CircleAlert className="size-3.5 shrink-0 text-[#ff7a5c]" strokeWidth={2.5} />}
            {t.text}
            {t.action && (
              <button
                type="button"
                className="shrink-0 rounded-md px-2 py-1 font-semibold text-mark hover:bg-on-ink/10"
                onClick={() => {
                  dismiss(t.id);
                  t.action!.onClick();
                }}
              >
                {t.action.label}
              </button>
            )}
            <button type="button" className="shrink-0 rounded-md p-1 text-on-ink/60 hover:bg-on-ink/10 hover:text-on-ink" onClick={() => dismiss(t.id)} aria-label={lt('aria.dismiss')}>
              <X className="size-3.5" />
            </button>
          </div>
        ))}
      </div>
    </ToastCtx.Provider>
  );
}

// ---------------------------------------------------------------- Confirm / prompt
// In-app replacements for window.confirm/prompt, which embedded previews (sandboxed iframes) silently block.
type Ask = { title: string; body?: ReactNode; ok?: string; danger?: boolean; input?: { placeholder?: string }; resolve: (v: string | null) => void };
let pushAsk: ((a: Ask) => void) | null = null;

/** Ask a yes/no question in an in-app dialog. Resolves true if confirmed. */
export function ask(title: string, opts: { body?: ReactNode; ok?: string; danger?: boolean } = {}): Promise<boolean> {
  return new Promise((res) => {
    if (!pushAsk) return res(window.confirm(title));
    pushAsk({ title, ...opts, resolve: (v) => res(v !== null) });
  });
}

/** Ask for a line of text. Resolves null if cancelled. */
export function askText(title: string, opts: { placeholder?: string; ok?: string } = {}): Promise<string | null> {
  return new Promise((res) => {
    if (!pushAsk) return res(window.prompt(title));
    pushAsk({ title, ok: opts.ok, input: { placeholder: opts.placeholder }, resolve: res });
  });
}

function AskHost() {
  const [cur, setCur] = useState<Ask | null>(null);
  const [text, setText] = useState('');
  useEffect(() => {
    pushAsk = (a) => {
      setText('');
      setCur(a);
    };
    return () => {
      pushAsk = null;
    };
  }, []);
  const done = useCallback(
    (v: string | null) => {
      cur?.resolve(v);
      setCur(null);
    },
    [cur],
  );
  const cancel = useCallback(() => done(null), [done]);
  return (
    <Modal open={!!cur} onClose={cancel} title={cur?.title}>
      {cur && (
        <form
          className="space-y-4 p-5"
          onSubmit={(e) => {
            e.preventDefault();
            done(text);
          }}
        >
          {cur.body && <div className="text-[13.5px] leading-relaxed text-ink-2">{cur.body}</div>}
          {cur.input && (
            <input
              autoFocus
              aria-label={cur.title}
              value={text}
              onChange={(e) => setText(e.target.value)}
              placeholder={cur.input.placeholder}
              className="h-10 w-full rounded-md border border-line-strong bg-surface px-3 text-[14px] outline-none focus:border-ink"
            />
          )}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" onClick={cancel}>
              {lt('action.cancel')}
            </Button>
            <Button type="submit" variant={cur.danger ? 'danger' : 'primary'} className={cur.danger ? 'border border-bad/40' : ''}>
              {cur.ok ?? lt('action.ok')}
            </Button>
          </div>
        </form>
      )}
    </Modal>
  );
}

// ---------------------------------------------------------------- Form bits
export function Select<T extends string | number>({
  value,
  onChange,
  options,
  className = '',
  label,
  'aria-label': ariaLabel,
}: {
  value: T;
  onChange: (v: T) => void;
  options: { value: T; label: string }[];
  className?: string;
  label?: string;
  'aria-label'?: string;
}) {
  return (
    <label className={`block min-w-0 ${className}`}>
      {label && <span className="eyebrow mb-1.5 block">{label}</span>}
      <select
        className="input truncate"
        aria-label={ariaLabel ?? label}
        value={String(value)}
        onChange={(e) => {
          const opt = options.find((o) => String(o.value) === e.target.value);
          if (opt) onChange(opt.value);
        }}
      >
        {options.map((o) => (
          <option key={String(o.value)} value={String(o.value)}>
            {o.label}
          </option>
        ))}
      </select>
    </label>
  );
}

export function Segmented<T extends string>({
  value,
  onChange,
  options,
  size = 'md',
  label,
}: {
  value: T;
  onChange: (v: T) => void;
  options: { value: T; label: ReactNode }[];
  size?: 'sm' | 'md';
  label?: string;
}) {
  // The raised "active" chip is a single thumb that slides between segments.
  const wrap = useRef<HTMLDivElement>(null);
  const [thumb, setThumb] = useState<{ left: number; width: number } | null>(null);
  const idx = options.findIndex((o) => o.value === value);
  useLayoutEffect(() => {
    const measure = () => {
      const el = wrap.current?.querySelectorAll('button')[idx];
      setThumb(el ? { left: (el as HTMLElement).offsetLeft, width: (el as HTMLElement).offsetWidth } : null);
    };
    measure();
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
    // eslint-disable-next-line react/exhaustive-effect-dependencies -- options/size change the control layout; re-measure is the point
  }, [idx, options.length, size]);
  return (
    <div ref={wrap} role="group" aria-label={label} className="relative inline-flex rounded-lg border border-line bg-sunk/70 p-0.5">
      {thumb && (
        <span
          aria-hidden
          className="absolute top-0.5 bottom-0.5 rounded-[6px] bg-surface ring-1 ring-line transition-[left,width] duration-200 ease-out"
          style={{ left: thumb.left, width: thumb.width, boxShadow: 'var(--shadow-xs)' }}
        />
      )}
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          aria-pressed={value === o.value}
          onClick={() => onChange(o.value)}
          className={`relative z-[1] rounded-[6px] font-medium transition-colors ${size === 'sm' ? 'px-2.5 py-1 text-[12px]' : 'px-3 py-1.5 text-[13px]'} ${
            value === o.value ? 'text-ink' : 'text-muted hover:text-ink'
          }`}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function Toggle({ checked, onChange, label }: { checked: boolean; onChange: (v: boolean) => void; label?: ReactNode }) {
  return (
    <label className="inline-flex cursor-pointer select-none items-center gap-2 text-[13px] text-ink-2">
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        onClick={() => onChange(!checked)}
        className={`switch-btn relative h-[18px] w-8 shrink-0 rounded-full transition ${checked ? 'bg-ink' : 'bg-line-strong'}`}
      >
        <span className={`absolute top-[2px] size-[14px] rounded-full bg-surface shadow transition-all ${checked ? 'left-[16px]' : 'left-[2px]'}`} />
      </button>
      {label}
    </label>
  );
}

// ---------------------------------------------------------------- Skeleton
/** Pulsing placeholder block for skeleton screens — keeps the page shape while data loads. */
export function Skeleton({ className = '' }: { className?: string }) {
  return <div aria-hidden className={`animate-pulse rounded-md bg-sunk ${className}`} />;
}

// ---------------------------------------------------------------- Info popover
/** Small ⓘ next to a stat: tap/click for a plain-words explanation. Works on touch (no hover needed). */
export function Info({ children, label = lt('ui.whatDoes') }: { children: ReactNode; label?: string }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!open) return;
    const onMouse = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    window.addEventListener('mousedown', onMouse);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onMouse);
      window.removeEventListener('keydown', onKey);
    };
  }, [open]);
  return (
    <span className="relative inline-flex" ref={ref}>
      <button
        type="button"
        aria-label={label}
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        className={`info-btn inline-flex size-[18px] items-center justify-center rounded-full text-[11px] font-semibold transition ${open ? 'bg-ink text-on-ink' : 'bg-sunk text-muted hover:text-ink'}`}
      >
        ?
      </button>
      {open && (
        <span
          role="note"
          className="rise absolute left-1/2 top-[26px] z-40 w-64 -translate-x-1/2 rounded-lg border border-line bg-surface p-3 text-left text-[12.5px] font-normal normal-case leading-relaxed tracking-normal text-ink-2 shadow-md"
        >
          {children}
        </span>
      )}
    </span>
  );
}

export function Empty({ title, children, action, icon }: { title: string; children?: ReactNode; action?: ReactNode; icon?: ReactNode }) {
  return (
    <div className="flex flex-col items-center justify-center px-6 py-16 text-center">
      {icon && <span className="mb-4 flex size-12 items-center justify-center rounded-full border border-line bg-sunk text-muted [&>svg]:size-5 [&>svg]:stroke-[1.75]">{icon}</span>}
      <div className="font-serif text-[22px] text-ink">{title}</div>
      {children && <div className="mt-2 max-w-sm text-[13.5px] leading-relaxed text-muted">{children}</div>}
      {action && <div className="mt-5 flex flex-wrap justify-center gap-2">{action}</div>}
    </div>
  );
}
