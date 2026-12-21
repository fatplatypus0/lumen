import { Suspense, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { Link, NavLink, Outlet, useLocation, useNavigationType } from 'react-router-dom';
import {
  BookOpen,
  BookOpenCheck,
  CalendarCheck,
  ChevronDown,
  ChevronRight,
  Crosshair,
  FileQuestion,
  Files,
  Layers,
  LayoutDashboard,
  Library as LibraryIcon,
  Menu,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  Route as RouteIcon,
  Sword,
  Search,
  Settings as Gear,
  TrendingUp,
  X,
} from 'lucide-react';
import { api, session, type DeckSummary, type Settings } from '../api';
import { tf, useLocale } from '../i18n';
import { paths } from '../paths';
import { deckEmoji, groupDecks, subjectName } from '../subjects';
import { Loading, btn } from './ui';
import { ErrorBoundary } from './ErrorBoundary';
import { ThemeMenu } from './ThemePicker';
import { UnsavedBar } from './Backup';
import { CommandPalette, ShortcutHelp } from './Palette';
import Tour from './Tour';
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
    const target = navType === 'POP' ? (positions.current.get(loc.key) ?? 0) : 0;
    el.scrollTop = target;
    if (navType !== 'POP' || target === 0) return;
    // The page under us usually arrives a beat later (async data), and a scroll position
    // can't be applied to content that isn't tall enough yet — so keep re-applying the
    // saved position until it lands, stopping as soon as the user takes over.
    let frames = 0;
    let stopped = false;
    const stop = () => {
      stopped = true;
    };
    const tick = () => {
      if (stopped || ++frames > 300) return; // ~5s: never fight a user or loop forever
      if (el.scrollHeight >= target + 1) {
        el.scrollTop = target;
        if (Math.abs(el.scrollTop - target) < 1) return; // landed
      }
      requestAnimationFrame(tick);
    };
    el.addEventListener('wheel', stop, { passive: true, once: true });
    el.addEventListener('touchstart', stop, { passive: true, once: true });
    el.addEventListener('keydown', stop);
    requestAnimationFrame(tick);
    return () => {
      stopped = true;
      el.removeEventListener('wheel', stop);
      el.removeEventListener('touchstart', stop);
      el.removeEventListener('keydown', stop);
    };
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

// ---------------------------------------------------------------- sidebar

const DECK_SECTION_LABELS: Record<string, string> = {
  savant: 'navsec.savant',
  practice: 'navsec.practice',
  cards: 'navsec.cards',
  walk: 'navsec.walk',
  tests: 'navsec.tests',
  insights: 'navsec.insights',
  guide: 'navsec.guide',
  sources: 'navsec.sources',
};

function SideItem({
  to,
  label,
  icon: Icon,
  badge,
  end = false,
  forceActive = false,
  collapsed,
  onNavigate,
  tour,
}: {
  to: string;
  label: string;
  icon: typeof CalendarCheck;
  badge?: number;
  end?: boolean;
  forceActive?: boolean;
  collapsed: boolean;
  onNavigate?: () => void;
  tour?: string;
}) {
  const showBadge = !!badge;
  return (
    <NavLink
      to={to}
      end={end}
      onClick={onNavigate}
      data-tour={tour}
      aria-label={collapsed ? `${label}${showBadge ? ` (${badge} waiting)` : ''}` : undefined}
      title={collapsed ? label : undefined}
      className={({ isActive }) => {
        const active = isActive || forceActive;
        return `relative flex items-center gap-2.5 whitespace-nowrap rounded-lg px-2.5 py-2 text-[13px] font-medium transition ${
          active ? 'bg-sunk text-ink shadow-xs' : 'text-muted hover:bg-sunk/70 hover:text-ink'
        } ${collapsed ? 'justify-center px-0' : ''}`;
      }}
    >
      {({ isActive }) => (
        <>
          {(isActive || forceActive) && <span aria-hidden className="absolute left-0 top-1/2 h-5 w-[3px] -translate-y-1/2 rounded-full bg-mark-strong" />}
          <span className="relative shrink-0">
            <Icon className="size-4" strokeWidth={1.75} aria-hidden />
            {collapsed && showBadge && <span aria-hidden className="absolute -right-1.5 -top-1.5 size-2 rounded-full bg-mark-strong ring-2 ring-surface" />}
          </span>
          {!collapsed && <span className="min-w-0 flex-1 truncate">{label}</span>}
          {!collapsed && showBadge && <span className="num ml-auto rounded bg-mark px-1.5 text-[11px] font-semibold text-ink">{badge}</span>}
        </>
      )}
    </NavLink>
  );
}

/** A deck in the quick-switcher (shown when not inside a deck): cover, mastery bar, due badges. */
function DeckRow({ d, collapsed, onNavigate }: { d: DeckSummary; collapsed: boolean; onNavigate?: () => void }) {
  const { t } = useLocale();
  const pct = Math.round((d.mastery ?? 0) * 100);
  const due = d.cardsDue + d.savantDue;
  if (collapsed)
    return (
      <NavLink
        to={paths.deck(d.id)}
        onClick={onNavigate}
        title={d.title}
        aria-label={d.title}
        className="relative mx-auto flex size-10 items-center justify-center rounded-lg text-[17px] transition hover:bg-sunk"
      >
        <span aria-hidden>{deckEmoji(d)}</span>
        {due > 0 && <span aria-hidden className="absolute right-1 top-1 size-2 rounded-full bg-mark-strong ring-2 ring-surface" />}
      </NavLink>
    );
  return (
    <NavLink to={paths.deck(d.id)} onClick={onNavigate} className="group flex items-center gap-2.5 rounded-lg px-2 py-1.5 transition hover:bg-sunk/70">
      <span aria-hidden className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-sunk text-[16px]">
        {deckEmoji(d)}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[13px] font-medium text-ink-2 transition group-hover:text-ink">{d.title}</span>
        <span className="mt-1 flex items-center gap-1.5">
          <span className="h-1 w-14 shrink-0 overflow-hidden rounded-full bg-line" aria-hidden>
            <span className="block h-full rounded-full bg-mark-strong transition-[width] duration-500" style={{ width: `${pct}%` }} />
          </span>
          {d.processing ? (
            <span className="inline-flex items-center gap-1 text-[10.5px] text-faint">
              <span aria-hidden className="size-1.5 animate-pulse rounded-full bg-mark-strong" /> {t('side.preparing')}
            </span>
          ) : (
            <span className="num text-[10.5px] text-faint">{d.questions ? `${pct}%` : t('side.new')}</span>
          )}
          {d.cardsDue > 0 && (
            <span className="num rounded bg-mark px-1 text-[10px] font-semibold text-ink" title={tf('side.cardsDue', { n: d.cardsDue })}>
              {d.cardsDue}
            </span>
          )}
          {d.savantDue > 0 && (
            <span className="num rounded bg-mark px-1 text-[10px] font-semibold text-ink" title={tf('side.savantDue', { n: d.savantDue })}>
              {d.savantDue}
            </span>
          )}
        </span>
      </span>
      <ChevronRight className="size-3.5 shrink-0 text-faint opacity-0 transition group-hover:opacity-100" strokeWidth={2} aria-hidden />
    </NavLink>
  );
}

/** Sidebar contents, shared by the desktop rail and the mobile drawer. */
function SidebarContent({
  collapsed,
  deckId,
  deckSummary,
  deckList,
  settings,
  onNavigate,
  onToggleCollapse,
  onClose,
}: {
  collapsed: boolean;
  deckId: number | null;
  deckSummary: DeckSummary | null;
  deckList: DeckSummary[];
  settings: Settings | null;
  onNavigate?: () => void;
  onToggleCollapse?: () => void;
  onClose?: () => void;
}) {
  const inDeck = deckId !== null;
  const { t } = useLocale(); // re-renders the sidebar on language change
  const deckGroups = groupDecks(deckList);
  const [closedSubjects, setClosedSubjects] = useState<Set<string>>(() => {
    try {
      return new Set(JSON.parse(localStorage.getItem('lumen-subjects-closed') ?? '[]') as string[]);
    } catch {
      return new Set();
    }
  });
  const toggleSubject = (name: string) =>
    setClosedSubjects((prev) => {
      const next = new Set(prev);
      if (next.has(name)) next.delete(name);
      else next.add(name);
      try {
        localStorage.setItem('lumen-subjects-closed', JSON.stringify([...next]));
      } catch {
        /* private mode — collapse choices just won't stick */
      }
      return next;
    });
  const sections =
    deckId !== null
      ? [
          { to: paths.deck(deckId), label: t('nav.overview'), icon: LayoutDashboard, end: true },
          { to: paths.savant(deckId), label: t('nav.savant'), icon: BookOpenCheck, badge: deckSummary?.savantDue ?? 0 },
          { to: paths.practice(deckId), label: t('nav.practice'), icon: Crosshair, tour: 'practice' },
          { to: paths.cards(deckId), label: t('nav.flashcards'), icon: Layers, badge: deckSummary?.cardsDue ?? 0 },
          { to: paths.walkHub(deckId), label: t('nav.walkthrough'), icon: RouteIcon },
          { to: paths.tests(deckId), label: t('nav.tests'), icon: FileQuestion },
          { to: paths.insights(deckId), label: t('nav.insights'), icon: TrendingUp },
          { to: paths.guide(deckId), label: t('nav.guide'), icon: BookOpen },
          { to: paths.sources(deckId), label: t('nav.sources'), icon: Files, badge: deckSummary?.files ?? 0, tour: 'sources' },
        ]
      : [];
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className={`flex h-12 shrink-0 items-center border-b border-line ${collapsed ? 'justify-center px-2' : 'px-4'}`}>
        <Link to={paths.today()} aria-label={t('aria.lumen.home')} onClick={onNavigate} className={`flex min-w-0 items-center gap-2 text-ink ${collapsed ? '' : 'flex-1'}`}>
          <LogoMark className="h-[22px] w-auto shrink-0" />
          {!collapsed && <span className="truncate font-serif text-[20px] font-medium tracking-[-0.01em]">Lumen</span>}
        </Link>
        {onClose && (
          <button type="button" onClick={onClose} aria-label={t('aria.close.menu')} className="shrink-0 rounded-md p-1.5 text-muted transition hover:bg-sunk hover:text-ink">
            <X className="size-4" strokeWidth={1.75} />
          </button>
        )}
      </div>

      <nav className="min-h-0 flex-1 space-y-0.5 overflow-y-auto px-2.5 py-3" aria-label={t('aria.main')}>
        <SideItem to={paths.today()} label={t('nav.today')} icon={CalendarCheck} end collapsed={collapsed} onNavigate={onNavigate} tour="today" />
        <SideItem to={paths.library()} label={t('nav.library')} icon={LibraryIcon} forceActive={inDeck} collapsed={collapsed} onNavigate={onNavigate} tour="library" />
        <div className={collapsed ? 'px-1 py-1.5' : 'px-0.5 py-1.5'}>
          <Link
            to={paths.newDeck()}
            onClick={onNavigate}
            data-tour="new-deck"
            className={btn('primary', 'md', collapsed ? 'w-full justify-center px-0' : 'w-full justify-center')}
            aria-label={t('nav.newDeck')}
            title={collapsed ? t('nav.newDeck') : undefined}
          >
            <Plus className="size-4" strokeWidth={2.5} aria-hidden />
            {!collapsed && t('nav.newDeck')}
          </Link>
        </div>

        {!inDeck && (
          <>
            {collapsed ? (
              <div className="mx-3 my-2 border-t border-line" />
            ) : (
              <div className="flex items-baseline justify-between px-2.5 pb-1 pt-3">
                <span className="text-[11px] font-medium uppercase tracking-[0.09em] text-faint">{t('side.yourDecks')}</span>
                {deckList.length > 0 && <span className="num text-[11px] text-faint">{deckList.length}</span>}
              </div>
            )}
            {deckList.length === 0 ? (
              !collapsed && (
                <div className="px-3 py-5 text-center">
                  <BookOpen className="mx-auto size-5 text-faint" strokeWidth={1.5} aria-hidden />
                  <p className="mt-2 text-[12.5px] font-medium text-muted">{t('side.noDecks')}</p>
                  <p className="mt-0.5 text-[11.5px] leading-snug text-faint">
                    {t('side.createHint1')} <br /> {t('side.createHint2')}
                  </p>
                </div>
              )
            ) : (
              <div className="space-y-0.5">
                {collapsed || deckGroups.length <= 1
                  ? deckList.map((d) => <DeckRow key={d.id} d={d} collapsed={collapsed} onNavigate={onNavigate} />)
                  : deckGroups.map((g) => {
                      const closed = closedSubjects.has(g.subject.name);
                      return (
                        <div key={g.subject.name} className="mb-1.5">
                          <button
                            type="button"
                            onClick={() => toggleSubject(g.subject.name)}
                            aria-expanded={!closed}
                            className="flex w-full items-center gap-1.5 rounded-md px-2 py-1 text-left transition hover:bg-sunk/70"
                          >
                            {closed ? (
                              <ChevronRight className="size-3.5 shrink-0 text-faint" strokeWidth={2} aria-hidden />
                            ) : (
                              <ChevronDown className="size-3.5 shrink-0 text-faint" strokeWidth={2} aria-hidden />
                            )}
                            <span aria-hidden className="text-[13px] leading-none">
                              {g.subject.emoji}
                            </span>
                            <span className="text-[12px] font-semibold text-ink-2">{subjectName(g.subject.name)}</span>
                            <span className="ml-auto flex items-center gap-1.5">
                              {g.due > 0 && (
                                <span className="num rounded bg-mark px-1 text-[10px] font-semibold text-ink" title={tf('side.cardsDueSubject', { n: g.due })}>
                                  {g.due}
                                </span>
                              )}
                              <span className="num text-[10.5px] text-faint">{g.decks.length}</span>
                            </span>
                          </button>
                          {!closed && g.decks.map((d) => <DeckRow key={d.id} d={d} collapsed={collapsed} onNavigate={onNavigate} />)}
                        </div>
                      );
                    })}
              </div>
            )}
          </>
        )}

        {inDeck && (
          <>
            {collapsed ? (
              <div className="mx-3 my-2 border-t border-line" />
            ) : (
              <div className="truncate px-2.5 pb-1 pt-3 text-[11px] font-medium uppercase tracking-[0.09em] text-faint" title={deckSummary?.title}>
                {deckSummary?.title ?? t('side.thisDeck')}
              </div>
            )}
            {sections.map((s) => (
              <SideItem
                key={s.label}
                to={s.to}
                label={s.label}
                icon={s.icon}
                badge={'badge' in s ? s.badge : undefined}
                end={'end' in s}
                collapsed={collapsed}
                onNavigate={onNavigate}
                tour={'tour' in s ? s.tour : undefined}
              />
            ))}
          </>
        )}
      </nav>

      <div className="shrink-0 space-y-0.5 border-t border-line px-2.5 py-2.5">
        {settings && (
          <div
            className={`flex items-center gap-2.5 px-2.5 py-1.5 text-[11.5px] text-faint ${collapsed ? 'justify-center px-0' : ''}`}
            title={
              settings.ai
                ? `AI: ${settings.llm_model}${settings.providers.filter((p) => p.usable).length > 1 ? tf('lay.moreN', { n: settings.providers.filter((p) => p.usable).length - 1 }) : ''}`
                : t('lay.offlineAI')
            }
          >
            <span className={`size-1.5 shrink-0 rounded-full ${settings.ai ? 'bg-good' : 'bg-faint'}`} />
            {!collapsed && <span className="truncate">{settings.ai && settings.llm_model ? tf('status.ai.model', { model: modelFamily(settings.llm_model) }) : t('status.offline.mode')}</span>}
          </div>
        )}
        <SideItem to={paths.cutter()} label={t('nav.katana')} icon={Sword} collapsed={collapsed} onNavigate={onNavigate} />
        <SideItem to={paths.settings()} label={t('nav.settings')} icon={Gear} collapsed={collapsed} onNavigate={onNavigate} tour="settings" />
        {onToggleCollapse && (
          <button
            type="button"
            onClick={onToggleCollapse}
            aria-label={collapsed ? t('nav.expand.sidebar') : t('nav.collapse.sidebar')}
            title={collapsed ? t('nav.expand.sidebar') : t('nav.collapse.sidebar')}
            className={`flex w-full items-center gap-2.5 whitespace-nowrap rounded-lg px-2.5 py-2 text-[13px] font-medium text-muted transition hover:bg-sunk/70 hover:text-ink ${collapsed ? 'justify-center px-0' : ''}`}
          >
            {collapsed ? <PanelLeftOpen className="size-4 shrink-0" strokeWidth={1.75} aria-hidden /> : <PanelLeftClose className="size-4 shrink-0" strokeWidth={1.75} aria-hidden />}
            {!collapsed && t('nav.collapse')}
          </button>
        )}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- layout

export function Layout() {
  const { t } = useLocale();
  const [settings, setSettings] = useState<Settings | null>(null);
  const [deckList, setDeckList] = useState<DeckSummary[]>([]);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [collapsed, setCollapsed] = useState(() => {
    try {
      return localStorage.getItem('lumen-sidebar-collapsed') === '1';
    } catch {
      return false;
    }
  });
  const loc = useLocation();
  const mainRef = useRef<HTMLElement>(null);
  useScrollRestore(mainRef);
  useEffect(() => {
    const load = () => {
      api<Settings>('/settings')
        .then(setSettings)
        .catch(() => {});
      // Deck titles + due counts for the sidebar (refreshed on navigation/focus like settings).
      api<DeckSummary[]>('/decks')
        .then(setDeckList)
        .catch(() => {});
    };
    load();
    window.addEventListener('lumen-settings', load);
    window.addEventListener('focus', load);
    const poll = setInterval(load, 60_000);
    return () => {
      window.removeEventListener('lumen-settings', load);
      window.removeEventListener('focus', load);
      clearInterval(poll);
    };
    // eslint-disable-next-line react/exhaustive-effect-dependencies -- pathname is the intentional trigger: refresh sidebar decks on navigation
  }, [loc.pathname]);
  useEffect(() => {
    if (!drawerOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setDrawerOpen(false);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [drawerOpen]);
  const toggleCollapse = () => {
    setCollapsed((c) => {
      try {
        localStorage.setItem('lumen-sidebar-collapsed', c ? '0' : '1');
      } catch {
        /* ignore */
      }
      return !c;
    });
  };
  const [hiddenFor, setHiddenFor] = useState<string | null>(null);
  const dirty = settings?.backup?.dirtySince ?? null;
  const scrolled = useMainScrolled();

  const deckMatch = /^\/deck\/(\d+)/.exec(loc.pathname);
  const deckId = deckMatch ? Number(deckMatch[1]) : null;
  const deckSummary = deckId !== null ? (deckList.find((d) => d.id === deckId) ?? null) : null;
  const seg = loc.pathname.split('/').filter(Boolean);
  const contextLabel =
    seg[0] === 'deck'
      ? t(DECK_SECTION_LABELS[seg[2] ?? ''] ?? 'nav.overview')
      : seg[0] === 'library'
        ? t('nav.library')
        : seg[0] === 'new'
          ? t('nav.newDeck')
          : seg[0] === 'cutter'
            ? 'Katana'
            : seg[0] === 'settings'
              ? t('nav.settings')
              : t('nav.today');

  const openPalette = () => window.dispatchEvent(new Event('lumen-palette'));

  return (
    <div className="flex h-full">
      <a
        href="#main"
        className="sr-only z-50 rounded-lg bg-ink px-4 py-2 text-[13px] font-medium text-on-ink focus:not-sr-only focus:fixed focus:left-4 focus:top-4"
        onClick={(e) => {
          e.preventDefault();
          mainRef.current?.focus();
        }}
      >
        {t('side.skipToContent')}
      </a>

      {/* Sidebar (desktop) — collapses to an icon rail; on smaller screens it becomes a drawer. */}
      <aside
        aria-label={t('aria.sidebar')}
        className={`no-print hidden shrink-0 flex-col border-r border-line bg-surface transition-[width] duration-200 lg:flex ${collapsed ? 'w-[68px]' : 'w-[216px]'}`}
      >
        <SidebarContent collapsed={collapsed} deckId={deckId} deckSummary={deckSummary} deckList={deckList} settings={settings} onToggleCollapse={toggleCollapse} />
      </aside>
      {drawerOpen && (
        <div className="fixed inset-0 z-50 lg:hidden">
          <button type="button" aria-label={t('aria.close.menu')} className="absolute inset-0 bg-ink/30 backdrop-blur-[2px]" onClick={() => setDrawerOpen(false)} />
          {/* <aside> mirrors the desktop sidebar's landmark: inside the drawer the logo link
              and footer buttons must sit in a landmark too (axe: region, best-practice). */}
          <aside aria-label={t('aria.sidebar')} className="rise absolute inset-y-0 left-0 w-[280px] max-w-[85vw] border-r border-line bg-surface shadow-lg">
            <SidebarContent
              collapsed={false}
              deckId={deckId}
              deckSummary={deckSummary}
              deckList={deckList}
              settings={settings}
              onNavigate={() => setDrawerOpen(false)}
              onClose={() => setDrawerOpen(false)}
            />
          </aside>
        </div>
      )}

      <div className="flex min-w-0 flex-1 flex-col">
        <header className={`no-print shrink-0 border-b border-line bg-paper/90 backdrop-blur transition-shadow duration-300 ${scrolled ? 'shadow-sm' : ''}`}>
          <div className="flex h-12 items-center gap-2 px-3 sm:px-4">
            <button type="button" onClick={() => setDrawerOpen(true)} className="rounded-md p-2 text-muted transition hover:bg-sunk hover:text-ink lg:hidden" aria-label={t('aria.open.menu')}>
              <Menu className="size-4" strokeWidth={1.75} />
            </button>
            <Link to={paths.today()} aria-label={t('aria.lumen.home')} className="lg:hidden">
              <Logo />
            </Link>
            <span className="hidden text-[13px] font-medium text-muted lg:block">{contextLabel}</span>
            <div className="ml-auto flex items-center gap-2">
              {/* visible affordance for the palette — the app's best navigation was hiding behind an icon */}
              <button
                type="button"
                onClick={openPalette}
                className="hidden items-center gap-2 rounded-lg border border-line bg-surface py-1.5 pl-2.5 pr-1.5 text-[12.5px] text-muted shadow-xs transition hover:border-line-strong hover:text-ink md:flex"
                // No aria-label: the visible "Search Ctrl K" IS the accessible name, and a
                // shorter label would violate label-content-name-mismatch (WCAG 2.5.3).
              >
                <Search className="size-3.5" strokeWidth={1.75} />
                {t('palette.search')}
                <kbd className="kbd">{IS_MAC ? '⌘K' : 'Ctrl K'}</kbd>
              </button>
              <button
                type="button"
                onClick={openPalette}
                className="rounded-md p-2 text-muted transition hover:text-ink md:hidden"
                aria-label={t('aria.search.decks.and.actions.ctrl.k')}
                title={t('title.jump.anywhere.ctrl.k')}
              >
                <Search className="size-4" strokeWidth={1.75} />
              </button>
              <ThemeMenu />
              <Link to={paths.newDeck()} className={`${btn('primary', 'sm')} lg:hidden`} aria-label={t('aria.new.deck')}>
                <Plus className="size-3.5" strokeWidth={2.5} />
                <span className="hidden sm:inline">{t('nav.newDeck')}</span>
              </Link>
            </div>
          </div>
          {dirty && hiddenFor !== dirty && <UnsavedBar dirtySince={dirty} onHide={() => setHiddenFor(dirty)} />}
          {session.problems.length > 0 && (
            <div className="no-print border-b border-bad/30 bg-bad-bg px-4 py-2 text-[13px] text-bad md:px-8" role="alert">
              <b>{t('banner.setup.problem')}</b> {session.problems.join(' ')}
            </div>
          )}
        </header>
        <CommandPalette />
        <ShortcutHelp />
        <Tour />
        <main id="main" ref={mainRef} tabIndex={-1} className="min-h-0 min-w-0 flex-1 overflow-auto outline-none">
          <ErrorBoundary resetKey={loc.pathname}>
            <Suspense fallback={<Loading />}>
              <Outlet />
            </Suspense>
          </ErrorBoundary>
        </main>
      </div>
    </div>
  );
}
