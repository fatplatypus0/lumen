import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Check, Monitor, Moon, Sun } from 'lucide-react';
import { THEMES, chooseTheme, setPrefs, useTheme, type Mode, type PdfLook, type TextSize, type ThemeId } from '../theme';
import { paths } from '../paths';
import { Segmented } from './ui';
import { t as lt } from '../i18n';

/** A miniature Lumen screen rendered in the given theme (via data attributes, so it's always accurate). */
export function ThemePreview({ id, mode, className = '' }: { id: ThemeId; mode: Mode; className?: string }) {
  return (
    <div data-theme={id} data-mode={mode} className={`overflow-hidden bg-paper ${className}`} aria-hidden>
      <div className="flex h-[18%] items-center gap-[6%] border-b border-line px-[7%]">
        <span className="size-[9px] rounded-[2px] bg-ink" />
        <span className="h-[3px] w-[18%] rounded-full bg-faint/70" />
        <span className="ml-auto h-[9px] w-[16%] rounded-[3px] bg-ink" />
      </div>
      <div className="px-[7%] pt-[8%]">
        <div className="h-[5px] w-[56%] rounded-full bg-ink" />
        <div className="mt-[6%] h-[3px] w-[78%] rounded-full bg-muted/60" />
        <div className="mt-[4%] h-[3px] w-[64%] rounded-full bg-muted/60" />
        <div className="mt-[9%] flex gap-[5%]">
          <div className="flex h-[22px] flex-1 items-center gap-[8%] rounded-[4px] border border-good bg-good-bg px-[6%]">
            <span className="size-[6px] rounded-full bg-good" />
            <span className="h-[3px] flex-1 rounded-full bg-ink-2/60" />
          </div>
          <div className="flex h-[22px] flex-1 items-center rounded-[4px] border border-line bg-surface px-[6%]">
            <span className="h-[3px] w-[70%] rounded-full bg-muted/50" />
          </div>
        </div>
        <div className="mt-[8%] h-[4px] w-[46%] bg-mark" />
      </div>
    </div>
  );
}

const MODE_OPTIONS = [
  {
    value: 'light' as const,
    label: (
      <span className="flex items-center gap-1.5">
        <Sun className="size-3.5" /> {lt('theme.mode.light')}
      </span>
    ),
  },
  {
    value: 'dark' as const,
    label: (
      <span className="flex items-center gap-1.5">
        <Moon className="size-3.5" /> {lt('theme.mode.dark')}
      </span>
    ),
  },
  {
    value: 'system' as const,
    label: (
      <span className="flex items-center gap-1.5">
        <Monitor className="size-3.5" /> {lt('theme.mode.system')}
      </span>
    ),
  },
];

function ThemeCard({ id, selected, active }: { id: ThemeId; selected: boolean; active: boolean }) {
  const t = THEMES.find((x) => x.id === id)!;
  return (
    <button
      onClick={() => chooseTheme(id)}
      aria-pressed={selected}
      // No aria-label: the card's own visible text (name, note, "In use") IS the
      // accessible name — a shorter label would violate label-content-name-mismatch.
      className={`group rounded-xl border p-1.5 text-left transition ${selected ? 'border-ink ring-1 ring-ink' : 'border-line hover:border-line-strong'}`}
    >
      <ThemePreview id={id} mode={t.mode} className="aspect-[16/10] rounded-lg border border-line/60" />
      <div className="flex items-center gap-2 px-1.5 pb-1 pt-2">
        <span className="text-[13px] font-medium">{lt(`theme.name.${t.id}`)}</span>
        {selected && <Check className="size-3.5" strokeWidth={2.5} />}
        {selected && active && <span className="ml-auto text-[11px] text-muted">{lt('theme.inUse')}</span>}
      </div>
      <div className="px-1.5 pb-1 text-[12px] text-muted">{lt(`theme.note.${t.id}`)}</div>
    </button>
  );
}

/** Full appearance controls — used on the Settings page. */
export function AppearanceSettings() {
  const { prefs, mode } = useTheme();
  return (
    <div className="space-y-7">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Segmented value={prefs.mode} onChange={(m) => setPrefs({ mode: m })} options={MODE_OPTIONS} />
        {prefs.mode === 'system' && (
          <span className="text-[12.5px] text-muted">
            {lt('theme.following')} {mode}.
          </span>
        )}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="text-[13.5px] font-medium">{lt('theme.textSize')}</div>
          <div className="mt-1 text-[12.5px] leading-relaxed text-muted">{lt('theme.textSize.hint')}</div>
        </div>
        <Segmented<TextSize>
          value={prefs.textSize}
          onChange={(v) => setPrefs({ textSize: v })}
          options={[
            { value: 'standard', label: lt('theme.size.standard') },
            { value: 'large', label: lt('theme.size.large') },
            { value: 'xlarge', label: lt('theme.size.xlarge') },
          ]}
        />
      </div>

      {(['dark', 'light'] as const).map((m) => (
        <div key={m}>
          <div className="mb-3 flex items-baseline justify-between">
            <span className="text-[13.5px] font-medium">{m === 'dark' ? lt('theme.group.dark') : lt('theme.group.light')}</span>
            <span className="text-[12px] text-muted">{m === 'dark' ? lt('theme.usedDark') : lt('theme.usedLight')}</span>
          </div>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
            {THEMES.filter((t) => t.mode === m).map((t) => (
              <ThemeCard key={t.id} id={t.id} selected={prefs[m] === t.id} active={mode === m} />
            ))}
          </div>
        </div>
      ))}

      <div className="grid gap-3 border-t border-line pt-6 md:grid-cols-[220px_1fr] md:gap-8">
        <div>
          <div className="text-[13.5px] font-medium">{lt('theme.pdf.dark')}</div>
          <div className="mt-1 text-[12.5px] leading-relaxed text-muted">{lt('theme.pdf.hint')}</div>
        </div>
        <div>
          <Segmented<PdfLook>
            value={prefs.pdf}
            onChange={(v) => setPrefs({ pdf: v })}
            options={[
              { value: 'original', label: lt('theme.pdf.original') },
              { value: 'dim', label: lt('theme.pdf.dim') },
              { value: 'invert', label: lt('theme.pdf.invert') },
            ]}
          />
          <div className="mt-3 flex gap-2" aria-hidden>
            {(['original', 'dim', 'invert'] as const).map((v) => (
              <div key={v} className={`w-14 rounded-md p-0.5 ${prefs.pdf === v ? 'ring-1 ring-ink' : ''}`}>
                <PdfSample look={v} />
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

/** tiny fake page for the PDF look preview (styled to match the canvas filters) */
function PdfSample({ look }: { look: PdfLook }) {
  const filter = look === 'dim' ? 'brightness(0.82) contrast(0.96) sepia(0.08)' : look === 'invert' ? 'invert(0.88) hue-rotate(180deg) contrast(0.95)' : 'none';
  return (
    <div className="space-y-1 bg-white p-1.5" style={{ filter }}>
      <div className="h-[3px] w-3/4 rounded-full bg-[#222]" />
      <div className="h-[2px] rounded-full bg-[#888]" />
      <div className="h-[2px] rounded-full bg-[#888]" />
      <div className="h-[2px] w-2/3 rounded-full bg-[#888]" />
      <div className="h-[2px] rounded-full bg-[#888]" />
    </div>
  );
}

/** Header button: click toggles light/dark; the caret menu offers quick theme picks. */
export function ThemeMenu() {
  const { prefs, mode, theme } = useTheme();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent | KeyboardEvent) => {
      if (e instanceof KeyboardEvent ? e.key === 'Escape' : !ref.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', close);
    return () => {
      document.removeEventListener('mousedown', close);
      document.removeEventListener('keydown', close);
    };
  }, [open]);

  return (
    <div ref={ref} className="relative">
      <button onClick={() => setOpen((o) => !o)} aria-label={lt('aria.theme')} aria-expanded={open} className={`rounded-md p-2 transition ${open ? 'bg-sunk text-ink' : 'text-muted hover:text-ink'}`}>
        {mode === 'dark' ? <Moon className="size-4" strokeWidth={1.75} /> : <Sun className="size-4" strokeWidth={1.75} />}
      </button>
      {open && (
        <div className="rise absolute right-0 top-full z-50 mt-2 w-[272px] rounded-xl border border-line bg-surface p-3 shadow-md">
          <Segmented size="sm" value={prefs.mode} onChange={(m) => setPrefs({ mode: m })} options={MODE_OPTIONS} />
          {(['dark', 'light'] as const).map((m) => (
            <div key={m} className="mt-3">
              <div className="eyebrow mb-1.5">{m === 'dark' ? lt('tp.dark') : lt('tp.light')}</div>
              <div className="grid grid-cols-3 gap-1.5">
                {THEMES.filter((t) => t.mode === m).map((t) => {
                  const on = theme === t.id;
                  return (
                    <button
                      key={t.id}
                      onClick={() => chooseTheme(t.id)}
                      aria-pressed={on}
                      title={lt(`theme.note.${t.id}`)}
                      className={`rounded-lg border p-1 text-left transition ${on ? 'border-ink ring-1 ring-ink' : prefs[m] === t.id ? 'border-line-strong' : 'border-line hover:border-line-strong'}`}
                    >
                      <ThemePreview id={t.id} mode={t.mode} className="aspect-[16/10] rounded-[5px]" />
                      <div className="px-0.5 pt-1 text-[11.5px] font-medium">{lt(`theme.name.${t.id}`)}</div>
                    </button>
                  );
                })}
              </div>
            </div>
          ))}
          <Link to={paths.settings()} onClick={() => setOpen(false)} className="mt-3 block border-t border-line pt-2.5 text-[12px] text-muted hover:text-ink">
            {lt('theme.moreOptions')}
          </Link>
        </div>
      )}
    </div>
  );
}
