import { Suspense, createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Link, NavLink, Outlet, useLocation, useNavigate, useParams } from 'react-router-dom';
import { MoreHorizontal, Pencil } from 'lucide-react';
import { api, isBusy, type DeckDetail } from '../../api';
import { paths } from '../../paths';
import { Indeterminate, Loading, Menu, Skeleton, btn, useToast, ask } from '../../components/ui';
import { useTitle } from '../../title';

const SECTIONS: Record<string, string> = {
  savant: 'Savant',
  practice: 'Practice',
  cards: 'Flashcards',
  tests: 'Tests',
  insights: 'Insights',
  guide: 'Guide',
  sources: 'Sources',
};

type Ctx = { deck: DeckDetail; reload: () => Promise<void> };
const DeckCtx = createContext<Ctx | null>(null);
export const useDeck = () => {
  const c = useContext(DeckCtx);
  if (!c) throw new Error('useDeck outside DeckLayout');
  return c;
};

export default function DeckLayout() {
  const { deckId } = useParams();
  const [deck, setDeck] = useState<DeckDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [renaming, setRenaming] = useState(false);
  const nav = useNavigate();
  const toast = useToast();
  const loc = useLocation();
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const reload = useCallback(async () => {
    try {
      const d = await api<DeckDetail>(`/decks/${deckId}`);
      setDeck(d);
      setError(null);
      clearTimeout(timer.current);
      if (d.materials.some(isBusy)) timer.current = setTimeout(() => void reload(), 2000);
    } catch (e) {
      setError((e as Error).message);
    }
  }, [deckId]);

  useEffect(() => {
    setDeck(null);
    void reload();
    return () => clearTimeout(timer.current);
  }, [reload]);

  useTitle(SECTIONS[loc.pathname.split('/')[3] ?? ''], deck?.title);

  // Sliding tab underline: one bar that glides between tabs instead of per-tab borders.
  const navRef = useRef<HTMLElement>(null);
  const [bar, setBar] = useState<{ left: number; width: number } | null>(null);
  const seg = loc.pathname.split('/')[3] ?? '';
  const activeIdx = Math.max(0, ['', 'savant', 'practice', 'cards', 'tests', 'insights', 'guide', 'sources'].indexOf(seg));
  useLayoutEffect(() => {
    const measure = () => {
      const el = navRef.current?.querySelectorAll('a')[activeIdx];
      setBar(el ? { left: (el as HTMLElement).offsetLeft, width: (el as HTMLElement).offsetWidth } : null);
    };
    measure();
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, [activeIdx, deck]);

  if (error && !deck)
    return (
      <div className="mx-auto max-w-md px-6 py-24 text-center">
        <h1 className="title">Deck not found</h1>
        <p className="mt-3 text-muted">{error}</p>
        <Link to={paths.library()} className={btn('primary', 'md', 'mt-6')}>
          Back to library
        </Link>
      </div>
    );
  if (!deck)
    return (
      <div className="flex min-h-full flex-col">
        <div className="shrink-0 border-b border-line">
          <div className="mx-auto max-w-6xl px-5 md:px-8">
            <div className="pt-7">
              <div className="text-[12.5px] text-muted">Library /</div>
              <Skeleton className="mt-2 h-9 w-72 max-w-full" />
            </div>
            <div className="mt-5 flex gap-6 pb-2.5">
              {['w-16', 'w-12', 'w-14', 'w-20', 'w-10', 'w-12', 'w-14'].map((w, i) => (
                <Skeleton key={i} className={`h-4 ${w}`} />
              ))}
            </div>
          </div>
        </div>
        <Loading />
      </div>
    );

  const busy = deck.materials.filter(isBusy);
  const viewer = /\/sources\/\d+/.test(loc.pathname);
  const id = deck.id;
  const tabs = [
    { to: paths.deck(id), label: 'Overview', end: true },
    { to: paths.savant(id), label: 'Savant', count: deck.savant_due ?? 0 },
    { to: paths.practice(id), label: 'Practice' },
    { to: paths.cards(id), label: 'Flashcards', count: deck.stats.cards.due },
    { to: paths.tests(id), label: 'Tests' },
    { to: paths.insights(id), label: 'Insights' },
    { to: paths.guide(id), label: 'Guide' },
    { to: paths.sources(id), label: 'Sources', count: deck.materials.length, quiet: true },
  ];

  const rename = async (title: string) => {
    setRenaming(false);
    if (!title.trim() || title.trim() === deck.title) return;
    await api(`/decks/${id}`, { method: 'PATCH', body: { title: title.trim() } });
    void reload();
  };

  return (
    <DeckCtx.Provider value={{ deck, reload }}>
      <div className={`flex flex-col ${viewer ? 'h-full' : 'min-h-full'}`}>
        <div className="no-print shrink-0 border-b border-line">
          <div className={`mx-auto px-5 md:px-8 ${viewer ? '' : 'max-w-6xl'}`}>
            <div className={`flex items-start gap-4 ${viewer ? 'pt-4' : 'pt-7'}`}>
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5 text-[12.5px] text-muted">
                  <Link to={paths.library()} className="hover:text-ink">
                    Library
                  </Link>
                  <span className="text-faint">/</span>
                </div>
                {renaming ? (
                  <input
                    autoFocus
                    defaultValue={deck.title}
                    className={`mt-1 w-full max-w-xl rounded-md bg-surface px-1 font-serif font-[450] tracking-[-0.015em] outline-none ring-1 ring-line-strong ${viewer ? 'text-[22px]' : 'text-[30px]'}`}
                    onBlur={(e) => rename(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') void rename((e.target as HTMLInputElement).value);
                      if (e.key === 'Escape') setRenaming(false);
                    }}
                  />
                ) : (
                  <div className="mt-1 flex min-w-0 items-center gap-1">
                    <h1
                      className={`min-w-0 cursor-text truncate font-serif font-[450] leading-tight tracking-[-0.015em] ${viewer ? 'text-[22px]' : 'text-[30px]'}`}
                      onDoubleClick={() => setRenaming(true)}
                      title="Double-click to rename"
                    >
                      {deck.title}
                    </h1>
                    <button
                      type="button"
                      onClick={() => setRenaming(true)}
                      className="shrink-0 rounded-md p-1.5 text-faint transition hover:bg-sunk hover:text-ink"
                      aria-label="Rename deck"
                      title="Rename deck"
                    >
                      <Pencil className="size-3.5" strokeWidth={1.75} />
                    </button>
                  </div>
                )}
              </div>
              <div className="flex items-center gap-2 pt-5">
                <Link to={paths.sources(id)} className={btn('secondary', 'sm', 'hidden sm:inline-flex')}>
                  Add sources
                </Link>
                <Menu
                  trigger={
                    <button className="rounded-md p-1.5 text-muted hover:bg-sunk hover:text-ink" aria-label="Deck options">
                      <MoreHorizontal className="size-4" />
                    </button>
                  }
                  items={[
                    { label: 'Rename', onClick: () => setRenaming(true) },
                    {
                      label: 'Delete deck',
                      danger: true,
                      onClick: async () => {
                        if (!(await ask(`Delete “${deck.title}”?`, { body: 'All its sources, questions, cards and progress are removed. This can’t be undone.', ok: 'Delete deck', danger: true })))
                          return;
                        await api(`/decks/${id}`, { method: 'DELETE' });
                        toast('Deck deleted');
                        nav(paths.library());
                      },
                    },
                  ]}
                />
              </div>
            </div>
            <nav ref={navRef} className="scroll-fade-x relative -mb-px mt-4 flex gap-6 overflow-x-auto">
              {tabs.map((t) => (
                <NavLink
                  key={t.label}
                  to={t.to}
                  end={t.end}
                  className={({ isActive }) =>
                    `flex shrink-0 items-center gap-1.5 pb-2.5 text-[13.5px] font-medium transition ${isActive || (t.label === 'Sources' && viewer) ? 'text-ink' : 'text-muted hover:text-ink'}`
                  }
                >
                  {t.label}
                  {!!t.count && <span className={`num rounded px-1 text-[11px] ${t.quiet ? 'text-faint' : 'bg-mark font-semibold text-ink'}`}>{t.count}</span>}
                </NavLink>
              ))}
              {bar && <span aria-hidden className="absolute bottom-0 h-0.5 bg-ink transition-[left,width] duration-250 ease-out" style={{ left: bar.left, width: bar.width }} />}
            </nav>
          </div>
        </div>
        {busy.length > 0 && !viewer && (
          <div className="no-print border-b border-line bg-surface">
            <div className="mx-auto flex max-w-6xl items-center gap-3 px-5 py-2.5 text-[12.5px] text-ink-2 md:px-8">
              <span className="font-medium">Preparing your deck</span>
              <span className="truncate text-muted">
                {busy
                  .map((m) => `${m.name} — ${m.status === 'generating' ? `writing questions ${Math.round(m.progress * 100)}%` : m.status === 'extracting' ? 'reading pages' : 'queued'}`)
                  .join(' · ')}
              </span>
            </div>
            <Indeterminate />
          </div>
        )}
        <div className={viewer ? 'min-h-0 flex-1' : ''}>
          <Suspense fallback={<Loading />}>
            <Outlet />
          </Suspense>
        </div>
      </div>
    </DeckCtx.Provider>
  );
}

/** "All sources" + each studied, ready source. */
export function useScopeOptions() {
  const { deck } = useDeck();
  return [{ value: 0, label: 'All sources' }, ...deck.materials.filter((m) => m.study && m.status === 'ready').map((m) => ({ value: m.id, label: m.name }))];
}
