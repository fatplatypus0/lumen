import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { CalendarDays, ChevronLeft, ChevronRight } from 'lucide-react';
import { useLocale } from '../i18n';

/**
 * Click-to-pick calendar for date fields (replaces raw <input type="date">, whose
 * picker affordance varies by browser). Controlled as YYYY-MM-DD strings so it drops
 * straight into the existing exam-date handlers; onChange('') clears.
 */
export interface DatePickerProps {
  value: string | null;
  onChange: (value: string) => void;
  ariaLabel: string;
  placeholder?: string;
  /** Optional DOM id when a <label htmlFor> should target the trigger. */
  id?: string;
  /** 'right' aligns the popover to the trigger's right edge (near viewport edges). */
  align?: 'left' | 'right';
  className?: string;
}

const pad = (n: number) => String(n).padStart(2, '0');
const isoOf = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const parseIso = (s: string | null | undefined): Date | null => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s ?? '');
  return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : null;
};

/** ISO weekInfo firstDay (1=Mon…7=Sun) → JS getDay (0=Sun…6=Sat), defaulting to Monday. */
function firstWeekday(locale: string): number {
  try {
    const info = (new Intl.Locale(locale) as Intl.Locale & { weekInfo?: { firstDay: number } }).weekInfo;
    if (info?.firstDay) return info.firstDay === 7 ? 0 : info.firstDay;
  } catch {
    /* older engines: fall through */
  }
  return 1;
}

export function DatePicker({ value, onChange, ariaLabel, placeholder, id, align = 'left', className = '' }: DatePickerProps) {
  const { t, fmtDate, locale } = useLocale();
  const [open, setOpen] = useState(false);
  const [cursor, setCursor] = useState<Date>(() => parseIso(value) ?? new Date());
  const [focusIso, setFocusIso] = useState<string | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const gridRef = useRef<HTMLDivElement>(null);

  // Follow the controlled value when it changes from outside (clear, reload, API).
  useEffect(() => {
    const d = parseIso(value);
    if (d) {
      setCursor(d);
      setFocusIso(null);
    }
  }, [value]);

  // Close on outside press or Escape (returning focus to the trigger).
  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpen(false);
        triggerRef.current?.focus();
      }
    };
    document.addEventListener('pointerdown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const selected = parseIso(value);
  // Visible trigger text — also folded into the accessible name so axe's
  // label-content-name-mismatch rule sees the name contain what's on screen.
  const display = selected ? fmtDate(selected, { dateStyle: 'medium' }) : (placeholder ?? t('dp.placeholder'));
  const todayIso = isoOf(new Date());

  // Move DOM focus to a day after keyboard navigation re-renders the grid.
  const focusDay = (d: Date) => {
    const key = isoOf(d);
    setFocusIso(key);
    requestAnimationFrame(() => gridRef.current?.querySelector<HTMLElement>(`[data-iso="${key}"]`)?.focus());
  };

  // Opening lands on the selected day, else today.
  useEffect(() => {
    if (!open) return;
    const key = selected ? isoOf(selected) : todayIso;
    const target = gridRef.current?.querySelector<HTMLElement>(`[data-iso="${key}"]`) ?? gridRef.current?.querySelector<HTMLElement>('[data-iso]') ?? null;
    setFocusIso(target?.dataset.iso ?? null);
    target?.focus();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const openCalendar = () => {
    const d = parseIso(value) ?? new Date();
    setCursor(d);
    setOpen(true);
  };

  const pick = (d: Date) => {
    onChange(isoOf(d));
    setOpen(false);
    triggerRef.current?.focus();
  };

  const onGridKeyDown = (e: ReactKeyboardEvent) => {
    const base = parseIso(focusIso) ?? selected ?? new Date();
    let next: Date | null = null;
    switch (e.key) {
      case 'ArrowLeft':
        next = new Date(base.getFullYear(), base.getMonth(), base.getDate() - 1);
        break;
      case 'ArrowRight':
        next = new Date(base.getFullYear(), base.getMonth(), base.getDate() + 1);
        break;
      case 'ArrowUp':
        next = new Date(base.getFullYear(), base.getMonth(), base.getDate() - 7);
        break;
      case 'ArrowDown':
        next = new Date(base.getFullYear(), base.getMonth(), base.getDate() + 7);
        break;
      case 'PageUp':
        next = new Date(base.getFullYear(), base.getMonth() - 1, base.getDate());
        break;
      case 'PageDown':
        next = new Date(base.getFullYear(), base.getMonth() + 1, base.getDate());
        break;
      case 'Home':
        next = new Date(base);
        next.setDate(base.getDate() - ((base.getDay() - firstWeekday(locale) + 7) % 7));
        break;
      case 'End': {
        next = new Date(base);
        const back = (base.getDay() - firstWeekday(locale) + 7) % 7;
        next.setDate(base.getDate() + (6 - back));
        break;
      }
      default:
        return;
    }
    e.preventDefault();
    setCursor(new Date(next.getFullYear(), next.getMonth(), 1));
    focusDay(next);
  };

  // Six stable weeks so the popover never jumps height between months.
  const monthStart = new Date(cursor.getFullYear(), cursor.getMonth(), 1);
  const offset = (monthStart.getDay() - firstWeekday(locale) + 7) % 7;
  const gridStart = new Date(cursor.getFullYear(), cursor.getMonth(), 1 - offset);
  const weeks: Date[][] = [];
  for (let w = 0; w < 6; w++) {
    const row: Date[] = [];
    for (let d = 0; d < 7; d++) row.push(new Date(gridStart.getFullYear(), gridStart.getMonth(), gridStart.getDate() + w * 7 + d));
    weeks.push(row);
  }

  return (
    <div ref={rootRef} className={`relative ${className}`}>
      <button
        ref={triggerRef}
        type="button"
        id={id}
        className="input flex w-full items-center gap-2 text-left"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={ariaLabel ? `${ariaLabel}: ${display}` : undefined}
        onClick={() => (open ? setOpen(false) : openCalendar())}
      >
        <CalendarDays className="size-4 shrink-0 text-muted" strokeWidth={1.75} aria-hidden />
        <span className={selected ? 'text-ink' : 'text-faint'}>{display}</span>
      </button>

      {open && (
        <div
          role="dialog"
          aria-label={t('dp.calendar')}
          className={`absolute top-full z-40 mt-1.5 w-72 rounded-xl border border-line bg-surface p-3 shadow-lg ${align === 'right' ? 'right-0' : 'left-0'}`}
        >
          <div className="mb-2 flex items-center justify-between">
            <button
              type="button"
              className="rounded p-1 text-muted hover:bg-sunk hover:text-ink"
              aria-label={t('dp.prevMonth')}
              onClick={() => setCursor(new Date(cursor.getFullYear(), cursor.getMonth() - 1, 1))}
            >
              <ChevronLeft className="size-4" strokeWidth={1.75} />
            </button>
            <span className="text-[13px] font-medium" aria-live="polite">
              {fmtDate(cursor, { month: 'long', year: 'numeric' })}
            </span>
            <button
              type="button"
              className="rounded p-1 text-muted hover:bg-sunk hover:text-ink"
              aria-label={t('dp.nextMonth')}
              onClick={() => setCursor(new Date(cursor.getFullYear(), cursor.getMonth() + 1, 1))}
            >
              <ChevronRight className="size-4" strokeWidth={1.75} />
            </button>
          </div>

          <div ref={gridRef} role="grid" aria-label={fmtDate(cursor, { month: 'long', year: 'numeric' })} className="grid grid-cols-7 gap-y-1" onKeyDown={onGridKeyDown}>
            {weeks.map((row, wi) => (
              <div key={wi} role="row" className="contents">
                {row.map((d) => {
                  const key = isoOf(d);
                  const inMonth = d.getMonth() === cursor.getMonth();
                  const isSel = !!selected && key === isoOf(selected);
                  const isToday = key === todayIso;
                  return (
                    <div key={key} role="gridcell" aria-selected={isSel} className="flex justify-center">
                      <button
                        type="button"
                        data-iso={key}
                        data-day=""
                        tabIndex={focusIso === key ? 0 : -1}
                        aria-label={fmtDate(d, { dateStyle: 'full' })}
                        aria-current={isToday ? 'date' : undefined}
                        className={`size-8 rounded-md text-[12.5px] transition ${
                          isSel ? 'bg-ink text-paper' : isToday ? 'font-semibold ring-1 ring-ink' : 'hover:bg-sunk'
                        } ${inMonth ? 'text-ink' : 'text-faint'}`}
                        onClick={() => pick(d)}
                      >
                        {d.getDate()}
                      </button>
                    </div>
                  );
                })}
              </div>
            ))}
          </div>

          <div className="mt-2.5 flex items-center justify-between border-t border-line pt-2.5">
            <button type="button" className="rounded px-2 py-1 text-[12.5px] text-muted hover:bg-sunk hover:text-ink" onClick={() => pick(new Date())}>
              {t('dp.today')}
            </button>
            {value && (
              <button
                type="button"
                className="rounded px-2 py-1 text-[12.5px] text-muted hover:bg-sunk hover:text-ink"
                onClick={() => {
                  onChange('');
                  setOpen(false);
                  triggerRef.current?.focus();
                }}
              >
                {t('action.clear')}
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
