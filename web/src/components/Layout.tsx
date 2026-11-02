import { Suspense, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { Link, NavLink, Outlet, useLocation, useNavigationType } from 'react-router-dom';
import { Plus, Scissors, Search, Settings as Gear } from 'lucide-react';
import { api, session, type Settings } from '../api';
import { paths } from '../paths';
import { Loading, btn } from './ui';
import { ErrorBoundary } from './ErrorBoundary';
import { ThemeMenu } from './ThemePicker';
import { UnsavedBar } from './Backup';
import { CommandPalette, ShortcutHelp } from './Palette';
import { useMainScrolled } from '../motion';

/**
 * <main> is the app's scroll container, and React Router doesn't touch it. Without this,
 * scrolling down one page and clicking a link lands you mid-page on the next one.
 * Forward navigations scroll to the top; Back/Forward restore the position you left.
 */
const IS_MAC = typeof navigator !== 'undefined' && /Mac|iP/.test(navigator.platform);

function useScrollRestore(ref: RefObject<HTMLElement | null>) {
  const loc = useLocation();
  const navType = useNavigationType();
  const positions = useRef(new Map<string, number>());

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const save = () => positions.current.set(loc.key, el.scrollTop);
    el.addEventListener('scroll', save, { passive: true });
    return () => el.removeEventListener('scroll', save);
  }, [ref, loc.key]);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.scrollTop = navType === 'POP' ? (positions.current.get(loc.key) ?? 0) : 0;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- re-run per navigation, not per scroll
  }, [loc.key]);
}

/** The column mark (see web/public/logo.svg). Inline + currentColor so it follows every light/dark theme. */
export function LogoMark({ className = 'h-[24px] w-auto' }: { className?: string }) {
  return (
    <svg viewBox="-4 -4 118 102" className={className} fill="none" aria-hidden>
      <g fill="currentColor">
        <rect x="33" y="0" width="44" height="6" />
        <rect x="20" y="12" width="70" height="6" />
        <rect x="33" y="37" width="6" height="57" />
        <rect x="46" y="37" width="6" height="46" />
        <rect x="58" y="37" width="6" height="46" />
        <rect x="71" y="37" width="6" height="46" />
        <rect x="33" y="88" width="44" height="6" />
      </g>
      <path d="M23 38A10 10 0 1 1 13 28H97A10 10 0 1 1 87 38" stroke="currentColor" strokeWidth="6" />
    </svg>
  );
}

export function Logo() {
  return (
    <span className="flex items-center gap-2 text-ink">
      <LogoMark />
      <span className="hidden font-serif text-[22px] font-medium tracking-[-0.01em] min-[400px]:inline">Lumen</span>
    </span>
  );
}

/** "claude-sonnet-4-5-20250929" → "Claude" — the chip names the family, the tooltip keeps the full id. */
function modelFamily(id: string): string {
  const m = id.toLowerCase();
  for (const [probe, name] of [
    ['claude', 'Claude'],
    ['gpt', 'GPT'],
    ['o1', 'GPT'],
    ['o3', 'GPT'],
    ['gemini', 'Gemini'],
    ['grok', 'Grok'],
    ['llama', 'Llama'],
    ['mistral', 'Mistral'],
    ['mixtral', 'Mistral'],
    ['deepseek', 'DeepSeek'],
    ['qwen', 'Qwen'],
    ['kimi', 'Kimi'],
  ] as const)
    if (m.includes(probe)) return name;
  const tail = id.split('/').pop() ?? id;
  return tail.length > 14 ? `${tail.slice(0, 14)}…` : tail;
}

export function Layout() {
  const [settings, setSettings] = useState<Settings | null>(null);
  const loc = useLocation();
  const mainRef = useRef<HTMLElement>(null);
  useScrollRestore(mainRef);
  useEffect(() => {
    const load = () =>
      api<Settings>('/settings')
        .then(setSettings)
        .catch(() => {});
    load();
    window.addEventListener('lumen-settings', load);
    window.addEventListener('focus', load);
    const t = setInterval(load, 60_000);
    return () => {
      window.removeEventListener('lumen-settings', load);
      window.removeEventListener('focus', load);
      clearInterval(t);
    };
  }, [loc.pathname]);
  const [hiddenFor, setHiddenFor] = useState<string | null>(null);
  const dirty = settings?.backup?.dirtySince ?? null;
  const scrolled = useMainScrolled();

  const item = ({ isActive }: { isActive: boolean }) =>
    `whitespace-nowrap rounded-md px-2 py-1.5 text-[13px] font-medium transition sm:px-2.5 ${isActive ? 'text-ink bg-sunk' : 'text-muted hover:text-ink'}`;
  const inDeck = loc.pathname.startsWith('/deck/');

  return (
    <div className="flex h-full flex-col">
      <a
        href="#main"
        className="sr-only z-50 rounded-lg bg-ink px-4 py-2 text-[13px] font-medium text-on-ink focus:not-sr-only focus:fixed focus:left-4 focus:top-4"
        onClick={(e) => {
          e.preventDefault();
          mainRef.current?.focus();
        }}
      >
        Skip to content
      </a>
      <header className={`no-print sticky top-0 z-30 shrink-0 border-b border-line bg-paper/90 backdrop-blur transition-shadow duration-300 ${scrolled ? 'shadow-sm' : ''}`}>
        <div className="flex h-14 items-center gap-3 px-4 sm:gap-6 md:px-8">
          <Link to={paths.today()} aria-label="Lumen home">
            <Logo />
          </Link>
          <nav className="flex items-center gap-1">
            <NavLink to={paths.today()} end className={(s) => item(s)}>
              Today
            </NavLink>
            <NavLink to={paths.library()} end className={(s) => item({ isActive: s.isActive || inDeck })}>
              Library
            </NavLink>
          </nav>
          <div className="ml-auto flex items-center gap-2">
            {settings && (
              <Link
                to={paths.settings()}
                className="hidden items-center gap-1.5 rounded-md px-2 py-1 text-[11.5px] text-faint transition hover:text-ink lg:flex"
                title={
                  settings.ai
                    ? `AI: ${settings.llm_model}${settings.providers.filter((p) => p.usable).length > 1 ? ` (+${settings.providers.filter((p) => p.usable).length - 1} fallback)` : ''}`
                    : 'Offline generator — add an AI provider in Settings'
                }
              >
                <span className={`size-1.5 rounded-full ${settings.ai ? 'bg-good' : 'bg-faint'}`} />
                {settings.ai && settings.llm_model ? `AI · ${modelFamily(settings.llm_model)}` : 'Offline mode'}
              </Link>
            )}
            {/* visible affordance for the palette — the app's best navigation was hiding behind an icon */}
            <button
              type="button"
              onClick={() => window.dispatchEvent(new Event('lumen-palette'))}
              className="hidden items-center gap-2 rounded-lg border border-line bg-surface py-1.5 pl-2.5 pr-1.5 text-[12.5px] text-muted shadow-xs transition hover:border-line-strong hover:text-ink md:flex"
              aria-label="Search decks and actions (Ctrl+K)"
            >
              <Search className="size-3.5" strokeWidth={1.75} />
              Search
              <kbd className="kbd">{IS_MAC ? '⌘K' : 'Ctrl K'}</kbd>
            </button>
            <button
              type="button"
              onClick={() => window.dispatchEvent(new Event('lumen-palette'))}
              className="rounded-md p-2 text-muted transition hover:text-ink md:hidden"
              aria-label="Search decks and actions (Ctrl+K)"
              title="Jump anywhere · Ctrl+K"
            >
              <Search className="size-4" strokeWidth={1.75} />
            </button>
            <NavLink
              to={paths.cutter()}
              className={({ isActive }) => `rounded-md p-2 transition ${isActive ? 'bg-sunk text-ink' : 'text-muted hover:text-ink'}`}
              aria-label="PDF Cutter"
              title="PDF Cutter — split a big PDF into chapters"
            >
              <Scissors className="size-4" strokeWidth={1.75} />
            </NavLink>
            <ThemeMenu />
            <NavLink to={paths.settings()} className={({ isActive }) => `rounded-md p-2 transition ${isActive ? 'bg-sunk text-ink' : 'text-muted hover:text-ink'}`} aria-label="Settings">
              <Gear className="size-4" strokeWidth={1.75} />
            </NavLink>
            <Link to={paths.newDeck()} className={btn('primary', 'sm')} aria-label="New deck">
              <Plus className="size-3.5" strokeWidth={2.5} />
              <span className="hidden sm:inline">New deck</span>
            </Link>
          </div>
        </div>
        {dirty && hiddenFor !== dirty && <UnsavedBar dirtySince={dirty} onHide={() => setHiddenFor(dirty)} />}
        {session.problems.length > 0 && (
          <div className="no-print border-b border-bad/30 bg-bad-bg px-4 py-2 text-[13px] text-bad md:px-8" role="alert">
            <b>Setup problem:</b> {session.problems.join(' ')}
          </div>
        )}
      </header>
      <CommandPalette />
      <ShortcutHelp />
      <main id="main" ref={mainRef} tabIndex={-1} className="min-h-0 flex-1 overflow-auto outline-none">
        <ErrorBoundary resetKey={loc.pathname}>
          <Suspense fallback={<Loading />}>
            <Outlet />
          </Suspense>
        </ErrorBoundary>
      </main>
    </div>
  );
}
