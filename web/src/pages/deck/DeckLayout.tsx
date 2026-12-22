import { Suspense, createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { Link, Outlet, useLocation, useNavigate, useParams } from 'react-router-dom';
import { MoreHorizontal, Pencil } from 'lucide-react';
import { api, isBusy, type DeckDetail } from '../../api';
import { paths } from '../../paths';
import { Indeterminate, Loading, Menu, Skeleton, btn, useToast, ask } from '../../components/ui';
import { useTitle } from '../../title';
import { t, tf } from '../../i18n';

const SECTIONS: Record<string, string> = {
  savant: 'Savant',
  practice: 'Practice',
  cards: 'Flashcards',
  tests: 'Tests',
  insights: 'Insights',
  guide: 'Guide',
  sources: 'Sources',
  walk: 'Walkthrough',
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
  // Monotonic token: each reload claims it, only the newest response may write state —
  // a slow read started before a save must never clobber the fresh one (stale reload
  // used to revert a just-picked exam date and resurface "That date has passed.").
  const seq = useRef(0);

  const reload = useCallback(async () => {
    const mine = ++seq.current;
    try {
      const d = await api<DeckDetail>(`/decks/${deckId}`);
      if (mine !== seq.current) return; // a newer reload owns the state
      setDeck(d);
      setError(null);
      clearTimeout(timer.current);
      if (d.materials.some(isBusy)) timer.current = setTimeout(() => void reload(), 2000);
    } catch (e) {
      if (mine !== seq.current) return;
      setError((e as Error).message);
    }
    // eslint-disable-next-line react/memo-dependencies -- reload schedules its own retry timer; its identity tracks deckId
  }, [deckId]);

  useEffect(() => {
    setDeck(null);
    void reload();
    return () => clearTimeout(timer.current);
  }, [reload]);

  useTitle(SECTIONS[loc.pathname.split('/')[3] ?? ''], deck?.title);

  if (error && !deck)
    return (
      <div className="mx-auto max-w-md px-6 py-24 text-center">
        <h1 className="title">{t('deck.notFound')}</h1>
        <p className="mt-3 text-muted">{error}</p>
        <Link to={paths.library()} className={btn('primary', 'md', 'mt-6')}>
          {t('error.back')}
        </Link>
      </div>
    );
  if (!deck)
    return (
      <div className="flex min-h-full flex-col">
        <div className="flex h-11 shrink-0 items-center border-b border-line">
          <div className="mx-auto w-full max-w-6xl px-5 md:px-8">
            <Skeleton className="h-5 w-56 max-w-full" />
          </div>
        </div>
        <Loading />
      </div>
    );

  const busy = deck.materials.filter(isBusy);
  const viewer = /\/(sources|walk)\/\d+/.test(loc.pathname);
  const id = deck.id;
  // Deck sections live in the app sidebar (see Layout); this header is one slim row —
  // title + actions — so studying pages start near the top of the screen.

  const rename = async (title: string) => {
    setRenaming(false);
    if (!title.trim() || title.trim() === deck.title) return;
    try {
      await api(`/decks/${id}`, { method: 'PATCH', body: { title: title.trim() } });
      void reload();
    } catch (e) {
      toast((e as Error).message, 'err');
    }
  };

  return (
    <DeckCtx.Provider value={{ deck, reload }}>
      <div className={`flex flex-col ${viewer ? 'h-full' : 'min-h-full'}`}>
        {!viewer && (
          <div className="no-print shrink-0 border-b border-line">
            <div className="mx-auto flex h-11 w-full max-w-6xl items-center gap-2 px-5 md:px-8">
              <div className="flex min-w-0 flex-1 items-center gap-1">
                {renaming ? (
                  <input
                    autoFocus
                    defaultValue={deck.title}
                    className="w-full max-w-xl rounded-md bg-surface px-1 font-serif text-[17px] font-[450] tracking-[-0.015em] outline-none ring-1 ring-line-strong"
                    onBlur={(e) => rename(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') void rename((e.target as HTMLInputElement).value);
                      if (e.key === 'Escape') setRenaming(false);
                    }}
                  />
                ) : (
                  <>
                    <h1
                      className="min-w-0 cursor-text truncate font-serif text-[17px] font-[470] leading-tight tracking-[-0.015em]"
                      onDoubleClick={() => setRenaming(true)}
                      title={t('title.double.click.to.rename')}
                    >
                      {deck.title}
                    </h1>
                    <button
                      type="button"
                      onClick={() => setRenaming(true)}
                      className="shrink-0 rounded-md p-1.5 text-faint transition hover:bg-sunk hover:text-ink"
                      aria-label={t('aria.rename.deck')}
                      title={t('title.rename.deck')}
                    >
                      <Pencil className="size-3.5" strokeWidth={1.75} />
                    </button>
                  </>
                )}
              </div>
              <Link to={paths.sources(id)} className={btn('secondary', 'sm', 'hidden sm:inline-flex')}>
                {t('title.add.sources')}
              </Link>
              <Menu
                trigger={
                  <button className="rounded-md p-1.5 text-muted hover:bg-sunk hover:text-ink" aria-label={t('aria.deck.options')}>
                    <MoreHorizontal className="size-4" />
                  </button>
                }
                items={[
                  { label: t('action.rename'), onClick: () => setRenaming(true) },
                  {
                    label: t('deck.delete'),
                    danger: true,
                    onClick: async () => {
                      if (
                        !(await ask(tf('action.deleteAsk', { name: deck.title }), {
                          body: t('deck.deleteBody'),
                          ok: t('deck.delete'),
                          danger: true,
                        }))
                      )
                        return;
                      const res = await api<{ ok: boolean; snapshot?: string }>(`/decks/${id}`, { method: 'DELETE' });
                      toast(t('toast.deck.deleted'), 'ok', {
                        action: res.snapshot
                          ? {
                              label: t('toast.deck.undo'),
                              onClick: async () => {
                                try {
                                  await api('/decks/restore', { body: { token: res.snapshot } });
                                  nav(paths.deck(id)); // back into the restored deck — it refetches on mount
                                } catch {
                                  toast(t('toast.deck.undo.failed'), 'err');
                                }
                              },
                            }
                          : undefined,
                      });
                      nav(paths.library());
                    },
                  },
                ]}
              />
            </div>
          </div>
        )}
        {busy.length > 0 && !viewer && (
          <div className="no-print border-b border-line bg-surface">
            <div className="mx-auto flex max-w-6xl items-center gap-3 px-5 py-2.5 text-[12.5px] text-ink-2 md:px-8">
              <span className="font-medium">{t('deck.preparing')}</span>
              <span className="truncate text-muted">
                {busy
                  .map(
                    (m) =>
                      `${m.name} — ${m.status === 'generating' ? tf('deck.writingQ', { pct: Math.round(m.progress * 100) }) : m.status === 'extracting' ? t('deck.readingPages') : t('deck.queued')}`,
                  )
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
  return [{ value: 0, label: t('deck.allSources') }, ...deck.materials.filter((m) => m.study && m.status === 'ready').map((m) => ({ value: m.id, label: m.name }))];
}
