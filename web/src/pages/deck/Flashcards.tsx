import { Rich } from '../../components/Rich';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Search, Layers, CalendarCheck, Check, CloudOff, Download } from 'lucide-react';
import { api, type Flashcard } from '../../api';
import { paths } from '../../paths';
import { Button, Empty, Loading, STATUS, Segmented, Select, Status, btn, useToast } from '../../components/ui';
import { useDeck, useScopeOptions } from './DeckLayout';
import { SYNC_EVENT, cacheQueue, cachedQueue, flushPending, isOffline, pendingCount, queueReview } from '../../offline';
import { t as lt, tn, tf } from '../../i18n';

type Tab = 'review' | 'browse' | 'match';
const STAGES = ['New', 'Learning', 'Reviewing', 'Known', 'Mastered'] as const;

export default function Flashcards() {
  const { deck, reload } = useDeck();
  const scope = useScopeOptions();
  const toast = useToast();
  const [tab, setTab] = useState<Tab>('review');
  const [materialId, setMaterialId] = useState(0);
  const [all, setAll] = useState<Flashcard[] | null>(null);

  const loadAll = useCallback(async () => {
    try {
      setAll(await api<Flashcard[]>(`/decks/${deck.id}/cards?mode=all${materialId ? `&materialId=${materialId}` : ''}`));
    } catch (e) {
      setAll((prev) => prev ?? []); // show the page instead of an endless spinner
      toast((e as Error).message, 'err');
    }
  }, [deck.id, materialId, toast]);
  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const counts = useMemo(() => {
    const c: Record<string, number> = {};
    (all ?? []).forEach((x) => (c[x.stage] = (c[x.stage] ?? 0) + 1));
    return c;
  }, [all]);

  return (
    <div>
      <div className="border-b border-line bg-surface/60">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center gap-2.5 px-5 py-3 md:px-8">
          <Segmented
            size="sm"
            value={tab}
            onChange={setTab}
            options={[
              { value: 'review', label: lt('fc.tabReview') },
              { value: 'browse', label: lt('fc.tabAll') },
              { value: 'match', label: lt('fc.tabMatch') },
            ]}
          />
          <Select aria-label={lt('aria.source')} className="w-48 [&_select]:h-8 [&_select]:text-[12.5px]" value={materialId} onChange={setMaterialId} options={scope} />
          {all && all.length > 0 && (
            <a href={`/api/decks/${deck.id}/export/anki`} className={btn('ghost', 'sm')} title={lt('title.download.these.cards.as.a.apkg.file.for.anki')} download>
              <Download className="size-3.5" strokeWidth={1.75} />
              Anki
            </a>
          )}
          {all && all.length > 0 && (
            <a href={`/api/decks/${deck.id}/export/csv`} className={btn('ghost', 'sm')} title={lt('title.download.these.cards.as.a.csv.file.front.back.scheduling')} download>
              <Download className="size-3.5" strokeWidth={1.75} />
              CSV
            </a>
          )}
          {all && all.length > 0 && (
            <div className="ml-auto flex flex-wrap items-center gap-x-4 gap-y-1">
              {STAGES.map((s) => (
                <span key={s} className="num flex items-center gap-1.5">
                  <Status label={s} className="text-muted" />
                  <span className="text-[12px] text-ink">{counts[s] ?? 0}</span>
                </span>
              ))}
            </div>
          )}
        </div>
      </div>
      <div className="mx-auto max-w-6xl px-5 pb-10 pt-6 md:px-8">
        {all === null ? (
          <Loading />
        ) : tab === 'review' ? (
          <Review
            deckId={deck.id}
            materialId={materialId}
            empty={all.length === 0}
            onReviewed={() => {
              void loadAll();
              void reload();
            }}
          />
        ) : tab === 'browse' ? (
          <Browse deckId={deck.id} cards={all} onChange={loadAll} />
        ) : (
          <Match deckId={deck.id} materialId={materialId} enough={all.filter((c) => c.enabled).length >= 3} />
        )}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- Review
function Review({ deckId, materialId, empty, onReviewed }: { deckId: number; materialId: number; empty: boolean; onReviewed: () => void }) {
  const toast = useToast();
  const [params] = useSearchParams();
  const newLimit = params.get('new'); // today's new-card quota, when arriving from the planner
  const [queue, setQueue] = useState<Flashcard[] | null>(null);
  const [flipped, setFlipped] = useState(false);
  const [done, setDone] = useState(0);
  const [practice, setPractice] = useState(false);
  const [undoId, setUndoId] = useState<number | null>(null); // last rated card — one level of undo, like Anki
  const [offline, setOffline] = useState(false);
  const [pending, setPending] = useState(() => pendingCount());

  const load = useCallback(
    async (everything = false) => {
      setQueue(null);
      setDone(0);
      setFlipped(false);
      setUndoId(null);
      setPractice(everything);
      try {
        if (pendingCount() > 0) await flushPending(); // replay offline ratings before fetching, so the queue is current
        const cards = await api<Flashcard[]>(
          `/decks/${deckId}/cards?mode=${everything ? 'all' : 'due'}${materialId ? `&materialId=${materialId}` : ''}${!everything && newLimit !== null ? `&new=${encodeURIComponent(newLimit)}` : ''}`,
        );
        setOffline(false);
        if (!everything && !materialId) cacheQueue(deckId, cards); // so a session can start with no connection
        setQueue(everything ? cards.filter((c) => c.enabled).sort(() => Math.random() - 0.5) : cards);
      } catch (e) {
        const cached = isOffline(e) && !everything ? cachedQueue<Flashcard>(deckId) : null;
        if (cached) {
          setOffline(true);
          setQueue(materialId ? cached.filter((c) => c.material_id === materialId) : cached);
          return;
        }
        setQueue([]);
        toast((e as Error).message, 'err');
      }
    },
    [deckId, materialId, newLimit, toast],
  );
  useEffect(() => {
    void load();
  }, [load]);

  // Queued ratings replay automatically when the connection returns (see offline.ts).
  useEffect(() => {
    const onSync = (e: Event) => {
      const d = (e as CustomEvent).detail as { pending: number; synced: number };
      setPending(d.pending);
      if (d.synced > 0) {
        toast(tn('toast.synced', d.synced));
        if (d.pending === 0) setOffline(false);
        onReviewed();
      }
    };
    window.addEventListener(SYNC_EVENT, onSync);
    return () => window.removeEventListener(SYNC_EVENT, onSync);
  }, [toast, onReviewed]);

  const card = queue?.[0];
  const rate = useCallback(
    async (rating: 1 | 2 | 3 | 4) => {
      if (!card) return;
      try {
        const updated = await api<Flashcard>(`/cards/${card.id}/review`, { body: { rating } });
        setFlipped(false);
        setDone((d) => d + 1);
        setUndoId(card.id);
        setQueue((q) => {
          if (!q) return q;
          const rest = q.slice(1);
          if (updated.suspendedAsLeech) return rest; // pulled from rotation, don't requeue
          const soon = new Date(updated.due).getTime() - Date.now() < 15 * 60 * 1000;
          return soon ? [...rest, updated] : rest;
        });
        if (updated.suspendedAsLeech) toast(tf('toast.leech', { n: updated.lapses }));
        onReviewed();
      } catch (e) {
        if (isOffline(e)) {
          // No connection: keep going. The rating is queued with its timestamp and replayed later.
          queueReview(card.id, rating);
          if (!offline) toast(lt('toast.youre.offline.ratings.are.saved.and.will.sync.automatically'));
          setOffline(true);
          setPending(pendingCount());
          setFlipped(false);
          setDone((d) => d + 1);
          setUndoId(null); // undo is server-side; not available for queued ratings
          setQueue((q) => (q ? q.slice(1) : q));
          return;
        }
        toast((e as Error).message, 'err');
      }
    },
    [card, offline, onReviewed, toast],
  );

  // A mis-tapped rating shouldn't wreck a card's schedule: restore the previous state
  // server-side and put the card back on top of the queue.
  const undo = useCallback(async () => {
    if (!undoId) return;
    try {
      const restored = await api<Flashcard>(`/cards/${undoId}/unreview`, { body: {} });
      setQueue((q) => [restored, ...(q ?? []).filter((c) => c.id !== restored.id)]);
      setDone((d) => Math.max(0, d - 1));
      setFlipped(false);
      setUndoId(null);
      onReviewed();
    } catch (e) {
      toast((e as Error).message, 'err');
    }
  }, [undoId, onReviewed, toast]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (['INPUT', 'TEXTAREA', 'SELECT'].includes((e.target as HTMLElement).tagName)) return;
      if (e.code === 'Space') {
        // The focused card surface handles Space itself (see its onKeyDown) — don't toggle twice.
        if ((e.target as HTMLElement).dataset?.flipCard !== undefined) return;
        e.preventDefault();
        setFlipped((f) => !f);
        return;
      }
      if (e.key.toLowerCase() === 'u') return void undo();
      if (flipped && ['1', '2', '3', '4'].includes(e.key)) void rate(Number(e.key) as 1 | 2 | 3 | 4);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [flipped, rate, undo]);

  // ---- swipe to rate (touch-first; works with a mouse too). Right = Good, left = Again.
  // The gesture only arms on the answer side — you can't fairly rate a card you haven't seen.
  const [dx, setDx] = useState(0);
  const dragFrom = useRef<{ x: number; y: number; id: number } | null>(null);
  const dragging = useRef(false);
  const suppressClick = useRef(false);
  const onPointerDown = (e: React.PointerEvent) => {
    if (!flipped || (e.pointerType === 'mouse' && e.button !== 0)) return;
    dragFrom.current = { x: e.clientX, y: e.clientY, id: e.pointerId };
  };
  const onPointerMove = (e: React.PointerEvent) => {
    const from = dragFrom.current;
    if (!from || e.pointerId !== from.id) return;
    const ddx = e.clientX - from.x;
    if (!dragging.current) {
      if (Math.abs(ddx) < 12 || Math.abs(ddx) < Math.abs(e.clientY - from.y)) return; // vertical intent = scroll
      dragging.current = true;
      e.currentTarget.setPointerCapture?.(e.pointerId);
    }
    setDx(ddx);
  };
  const onPointerEnd = (e: React.PointerEvent) => {
    const from = dragFrom.current;
    if (!from || e.pointerId !== from.id) return;
    const ddx = e.clientX - from.x;
    dragFrom.current = null;
    if (!dragging.current) return;
    dragging.current = false;
    suppressClick.current = true; // the click that follows pointerup must not flip the card back
    setTimeout(() => (suppressClick.current = false), 60);
    setDx(0);
    if (Math.abs(ddx) > 90) void rate(ddx > 0 ? 3 : 1);
  };

  if (empty)
    return (
      <Empty icon={<Layers />} title={lt('title.no.flashcards.yet')}>
        {lt('fc.emptyBlurb')}
      </Empty>
    );
  if (!queue) return <Loading />;
  if (!card) {
    const actions = (
      <>
        <Button onClick={() => load(true)}>{lt('fc.practiceAll')}</Button>
        <Link to={paths.practice(deckId)} className={btn('primary')}>
          {lt('fc.goPractice')}
        </Link>
        {undoId && (
          <Button variant="ghost" onClick={() => void undo()}>
            {lt('fc.undoLast')}
          </Button>
        )}
      </>
    );
    // Finishing the queue is the payoff of the whole loop — give it a real moment, not a sentence.
    if (done)
      return (
        <div className="flex flex-col items-center justify-center px-6 py-16 text-center">
          <span className="pop relative flex size-12 items-center justify-center rounded-full bg-ink text-on-ink shadow-md">
            <span aria-hidden className="halo absolute inset-0 rounded-full border-2 border-mark-strong" />
            <Check className="draw-check size-6" strokeWidth={2.5} />
          </span>
          <div className="rise mt-5 font-serif text-[26px] leading-tight text-ink" style={{ animationDelay: '0.12s' }}>
            {tn('fc.done', done)}
          </div>
          <p className="rise mt-2 max-w-sm text-[13.5px] leading-relaxed text-muted" style={{ animationDelay: '0.2s' }}>
            {lt('fc.doneBlurb')}
          </p>
          <div className="mt-6 flex flex-wrap justify-center gap-2">{actions}</div>
        </div>
      );
    return (
      <Empty icon={<CalendarCheck />} title={lt('title.nothing.due.right.now')} action={actions}>
        {lt('fc.noDueBlurb')}
      </Empty>
    );
  }

  const ratings: { r: 1 | 2 | 3 | 4; label: string; iv: string; cls: string; hov: string }[] = [
    { r: 1, label: lt('fc.again'), iv: card.intervals.again, cls: 'text-bad', hov: 'hover:border-bad/40 hover:bg-bad-bg' },
    { r: 2, label: lt('fc.hard'), iv: card.intervals.hard, cls: 'text-ink-2', hov: 'hover:border-line-strong hover:bg-sunk' },
    { r: 3, label: lt('fc.good'), iv: card.intervals.good, cls: 'text-good', hov: 'hover:border-good/40 hover:bg-good-bg' },
    { r: 4, label: lt('fc.easy'), iv: card.intervals.easy, cls: 'text-ink', hov: 'hover:border-mark-strong hover:bg-mark/25' },
  ];
  const stageBg = STATUS[card.stage] ?? 'bg-line-strong';

  return (
    <div className="mx-auto max-w-[640px]">
      <div className="num mb-4 flex items-center justify-between text-[12.5px] text-muted">
        <span>
          {practice ? lt('fc.practiceRound') : lt('fc.dueToday')} · <span className="text-ink">{queue.length}</span> {lt('fc.left')}
          {done > 0 && (
            <>
              {' '}
              · {done} {lt('fc.doneWord')}
            </>
          )}
          {undoId && (
            <>
              {' · '}
              <button type="button" onClick={() => void undo()} className="font-medium text-muted underline decoration-line underline-offset-2 hover:text-ink" title={lt('title.undo.last.rating.u')}>
                {lt('fc.undo')}
              </button>
            </>
          )}
        </span>
        <span className="flex items-center gap-3">
          {(offline || pending > 0) && (
            <span
              className="inline-flex items-center gap-1.5 rounded-full border border-line bg-surface px-2 py-0.5 text-[11px] font-medium text-ink-2"
              title={lt('title.ratings.are.saved.on.this.device.and.sync.when.you.re.back.online')}
            >
              <CloudOff className="size-3 text-muted" />
              {pending > 0 ? tf('fc.toSync', { n: pending }) : lt('settings.offline')}
            </span>
          )}
          <Status label={card.stage} />
        </span>
      </div>

      <div
        className="flip relative cursor-pointer select-none touch-pan-y"
        role="button"
        tabIndex={0}
        data-flip-card=""
        aria-describedby="flashcard-hint"
        style={dx ? { transform: `translateX(${dx}px) rotate(${dx / 22}deg)` } : { transition: 'transform 0.25s cubic-bezier(0.2, 0.7, 0.2, 1)' }}
        onClick={() => {
          if (suppressClick.current) return;
          setFlipped((f) => !f);
        }}
        onKeyDown={(e) => {
          // Only when the surface itself is focused — keys from the source-page link inside must not flip.
          if (e.target !== e.currentTarget) return;
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            setFlipped((f) => !f);
          }
        }}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerEnd}
        onPointerCancel={onPointerEnd}
      >
        {dx !== 0 && (
          <>
            <span
              aria-hidden
              className="pointer-events-none absolute left-4 top-4 z-10 rounded-md bg-good px-2.5 py-1 text-[13px] font-semibold text-on-ink"
              style={{ opacity: Math.min(1, Math.max(0, dx / 90)) }}
            >
              {lt('fc.good')}
            </span>
            <span
              aria-hidden
              className="pointer-events-none absolute right-4 top-4 z-10 rounded-md bg-bad px-2.5 py-1 text-[13px] font-semibold text-on-ink"
              style={{ opacity: Math.min(1, Math.max(0, -dx / 90)) }}
            >
              {lt('fc.again')}
            </span>
          </>
        )}
        <div className={`flip-inner relative h-[340px] ${flipped ? 'flipped' : ''}`}>
          <div className="flip-face absolute inset-0 flex flex-col overflow-hidden rounded-xl border border-line bg-surface p-8 shadow-md" inert={flipped} aria-hidden={flipped || undefined}>
            <span aria-hidden className={`absolute inset-x-0 top-0 h-[2.5px] ${stageBg}`} />
            <span className="eyebrow">{lt('fc.term')}</span>
            <div className="flex flex-1 flex-col items-center justify-center gap-3 text-center font-serif text-[32px] font-[430] leading-tight tracking-[-0.01em]">
              {card.figure && (
                <img
                  src={`/api/decks/${deckId}/figures/${card.figure.id}/image`}
                  alt={card.figure.caption ?? ''}
                  loading="lazy"
                  className="max-h-40 rounded-lg border border-line bg-surface object-contain"
                />
              )}
              <span>
                <Rich text={card.front} />
              </span>
            </div>
            <span id="flashcard-hint" className="text-center text-[12px] text-faint">
              {lt('fc.flipPre')} <span className="kbd">Space</span> {lt('fc.flipPost')}
            </span>
          </div>
          <div
            className="flip-face flip-back absolute inset-0 flex flex-col overflow-hidden rounded-xl border border-line bg-surface p-8 shadow-md"
            inert={!flipped}
            aria-hidden={!flipped || undefined}
          >
            <span aria-hidden className={`absolute inset-x-0 top-0 h-[2.5px] ${stageBg}`} />
            <div className="flex items-center justify-between">
              <span className="eyebrow">
                <Rich text={card.front} />
              </span>
              {card.material_id && card.source_page && (
                <Link onClick={(e) => e.stopPropagation()} to={paths.file(deckId, card.material_id, { page: card.source_page })} className="num text-[12px] text-muted hover:text-ink">
                  p. {card.source_page} →
                </Link>
              )}
            </div>
            <div className="flex flex-1 items-center justify-center overflow-auto text-center font-serif text-[22px] leading-relaxed text-ink-2">
              <span>
                <Rich text={card.back} />
              </span>
            </div>
          </div>
        </div>
      </div>

      <div className="mt-5 h-[60px]">
        {!flipped ? (
          <Button variant="primary" size="lg" className="w-full" onClick={() => setFlipped(true)}>
            {lt('fc.showAnswer')}
          </Button>
        ) : (
          <div className="grid grid-cols-4 gap-2">
            {ratings.map((b) => (
              <button
                key={b.r}
                onClick={() => rate(b.r)}
                title={tf('fc.nextIn', { label: b.label, iv: b.iv, r: b.r })}
                className={`group relative flex flex-col items-center gap-0.5 rounded-lg border border-line bg-surface py-2 shadow-xs transition-[color,background-color,border-color,box-shadow,transform] active:scale-[0.96] ${b.hov}`}
              >
                <span aria-hidden className="kbd absolute right-1.5 top-1.5 hidden px-1 py-0 text-[10px] opacity-0 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100 sm:block">
                  {b.r}
                </span>
                <span className={`text-[13px] font-semibold ${b.cls}`}>{b.label}</span>
                <span className="num text-[11px] text-muted">{b.iv}</span>
              </button>
            ))}
          </div>
        )}
      </div>
      {flipped && <div className="touch-hint mt-3 text-center text-[11px] text-faint">{lt('fc.swipeHint')}</div>}
    </div>
  );
}

// ---------------------------------------------------------------- Browse
function Browse({ deckId, cards, onChange }: { deckId: number; cards: Flashcard[]; onChange: () => Promise<void> }) {
  const toast = useToast();
  const [query, setQuery] = useState('');
  const [front, setFront] = useState('');
  const [back, setBack] = useState('');
  const [editing, setEditing] = useState<number | null>(null);
  const [draft, setDraft] = useState({ front: '', back: '' });
  const shown = cards.filter((c) => !query || `${c.front} ${c.back}`.toLowerCase().includes(query.toLowerCase()));

  const add = async () => {
    try {
      await api(`/decks/${deckId}/cards`, { body: { front, back } });
      setFront('');
      setBack('');
      await onChange();
      toast(lt('toast.card.added'));
    } catch (e) {
      toast((e as Error).message, 'err');
    }
  };
  const patch = async (id: number, body: object) => {
    await api(`/cards/${id}`, { method: 'PATCH', body });
    await onChange();
  };

  return (
    <div className="mx-auto max-w-4xl">
      <div className="grid gap-2 sm:grid-cols-[1fr_1.6fr_auto]">
        <input className="input" placeholder={lt('ph.term')} value={front} onChange={(e) => setFront(e.target.value)} />
        <input
          className="input"
          placeholder={lt('ph.definition')}
          value={back}
          onChange={(e) => setBack(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && front.trim() && back.trim() && add()}
        />
        <Button variant="primary" onClick={add} disabled={!front.trim() || !back.trim()}>
          {lt('fc.addCard')}
        </Button>
      </div>

      <div className="relative mt-6">
        <Search className="pointer-events-none absolute left-3 top-1/2 size-3.5 -translate-y-1/2 text-faint" />
        <input className="input pl-8" placeholder={tf('fc.searchCards', { n: cards.length })} value={query} onChange={(e) => setQuery(e.target.value)} />
      </div>

      <div className="mt-3 border-t border-line">
        {shown.length === 0 && <p className="py-10 text-center text-[13px] text-muted">{lt('fc.noMatch')}</p>}
        {shown.map((c) => (
          <div key={c.id} className={`group grid gap-x-6 gap-y-1 border-b border-line py-3.5 sm:grid-cols-[1fr_1.6fr_auto] ${c.enabled ? '' : 'opacity-45'}`}>
            {editing === c.id ? (
              <>
                <input className="input" value={draft.front} onChange={(e) => setDraft({ ...draft, front: e.target.value })} />
                <textarea className="input min-h-16" value={draft.back} onChange={(e) => setDraft({ ...draft, back: e.target.value })} />
                <div className="flex items-start gap-1">
                  <Button
                    size="sm"
                    variant="primary"
                    onClick={async () => {
                      await patch(c.id, draft);
                      setEditing(null);
                    }}
                  >
                    {lt('action.save')}
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => setEditing(null)}>
                    {lt('action.cancel')}
                  </Button>
                </div>
              </>
            ) : (
              <>
                <div className="text-[14px] font-medium">
                  {c.figure && (
                    <img
                      src={`/api/decks/${deckId}/figures/${c.figure.id}/image`}
                      alt={c.figure.caption ?? ''}
                      loading="lazy"
                      className="mb-1.5 max-h-24 rounded border border-line bg-surface object-contain"
                    />
                  )}
                  <Rich text={c.front} />
                </div>
                <div className="text-[13.5px] leading-relaxed text-ink-2">
                  <Rich text={c.back} />
                </div>
                <div className="flex items-center gap-3 text-[12px]">
                  <Status label={c.stage} className="w-20" />
                  {c.leech && (
                    <span className="rounded-full border border-bad/30 bg-bad-bg px-2 py-0.5 text-[11px] font-medium text-bad" title={tn('fc.leechTitle', c.lapses)}>
                      {lt('fc.leech')}
                    </span>
                  )}
                  <span className="flex gap-2 opacity-100 transition sm:opacity-0 sm:group-focus-within:opacity-100 sm:group-hover:opacity-100">
                    <button
                      className="text-muted hover:text-ink"
                      onClick={() => {
                        setEditing(c.id);
                        setDraft({ front: c.front, back: c.back });
                      }}
                    >
                      {lt('fc.edit')}
                    </button>
                    <button className="text-muted hover:text-ink" onClick={() => patch(c.id, { enabled: !c.enabled })}>
                      {c.enabled ? lt('fc.suspend') : lt('fc.resume')}
                    </button>
                    <button
                      className="text-muted hover:text-bad"
                      onClick={async () => {
                        await api(`/cards/${c.id}`, { method: 'DELETE' });
                        await onChange();
                      }}
                    >
                      {lt('action.delete')}
                    </button>
                  </span>
                </div>
              </>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- Match
type Tile = { key: string; pair: number; text: string; side: 'front' | 'back' };

function Match({ deckId, materialId, enough }: { deckId: number; materialId: number; enough: boolean }) {
  const [tiles, setTiles] = useState<Tile[] | null>(null);
  const [selected, setSelected] = useState<Tile | null>(null);
  const [matched, setMatched] = useState<Set<number>>(new Set());
  const [wrong, setWrong] = useState<string[]>([]);
  const [start, setStart] = useState(0);
  const [now, setNow] = useState(0);
  const [mistakes, setMistakes] = useState(0);
  const bestKey = `lumen-match-best-${deckId}`;
  const [best, setBest] = useState<number | null>(() => Number(localStorage.getItem(bestKey)) || null);
  const [newBest, setNewBest] = useState(false);

  const newGame = useCallback(async () => {
    setTiles(null);
    const cards = await api<{ id: number; front: string; back: string }[]>(`/decks/${deckId}/match${materialId ? `?materialId=${materialId}` : ''}`);
    const t: Tile[] = cards.flatMap((c) => [
      { key: `f${c.id}`, pair: c.id, text: c.front, side: 'front' as const },
      { key: `b${c.id}`, pair: c.id, text: c.back, side: 'back' as const },
    ]);
    setTiles(t.sort(() => Math.random() - 0.5));
    setMatched(new Set());
    setSelected(null);
    setMistakes(0);
    setNewBest(false);
    setStart(Date.now());
    setNow(Date.now());
  }, [deckId, materialId]);

  useEffect(() => {
    if (enough) void newGame();
  }, [newGame, enough]);

  const finished = !!tiles && tiles.length > 0 && matched.size * 2 === tiles.length;
  useEffect(() => {
    if (finished || !tiles) return;
    const t = setInterval(() => setNow(Date.now()), 100);
    return () => clearInterval(t);
  }, [finished, tiles]);
  useEffect(() => {
    if (!finished) return;
    const time = (Date.now() - start) / 1000 + mistakes;
    if (!best || time < best) {
      setBest(time);
      setNewBest(true);
      localStorage.setItem(bestKey, String(time));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [finished]);

  if (!enough)
    return (
      <Empty icon={<Layers />} title={lt('title.match.needs.at.least.3.cards')}>
        {lt('fc.matchIntro')}
      </Empty>
    );
  if (!tiles) return <Loading />;

  const click = (t: Tile) => {
    if (matched.has(t.pair) || finished) return;
    if (!selected) return setSelected(t);
    if (selected.key === t.key) return setSelected(null);
    if (selected.pair === t.pair && selected.side !== t.side) {
      setMatched(new Set([...matched, t.pair]));
      setSelected(null);
    } else {
      setWrong([selected.key, t.key]);
      setMistakes((m) => m + 1);
      setSelected(null);
      setTimeout(() => setWrong([]), 450);
    }
  };
  const elapsed = (now - start) / 1000;

  return (
    <div>
      <div className="num mb-5 flex items-center gap-5 text-[12.5px] text-muted">
        <span className="font-mono text-[22px] font-medium text-ink">{(elapsed + mistakes).toFixed(1)}s</span>
        {mistakes > 0 && (
          <span className="text-bad">
            +{mistakes}
            {lt('fc.penalty')}
          </span>
        )}
        {best && (
          <span>
            {lt('fc.best')} {best.toFixed(1)}s
          </span>
        )}
        <Button size="sm" variant="ghost" className="ml-auto" onClick={newGame}>
          {lt('fc.newRound')}
        </Button>
      </div>
      {finished ? (
        <Empty
          title={`${(elapsed + mistakes).toFixed(1)} seconds`}
          action={
            <Button variant="primary" onClick={newGame}>
              {lt('fc.playAgain')}
            </Button>
          }
        >
          {newBest ? lt('fc.newBest') : tf('fc.yourBest', { s: best?.toFixed(1) ?? '' })}
        </Empty>
      ) : (
        <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-4">
          {tiles.map((t) => {
            const done = matched.has(t.pair);
            return (
              <button
                key={t.key}
                onClick={() => click(t)}
                disabled={done}
                className={`flex min-h-[104px] items-center justify-center rounded-lg border p-3 text-center transition ${
                  done ? 'invisible' : wrong.includes(t.key) ? 'shake border-bad/50 bg-bad-bg' : selected?.key === t.key ? 'border-ink bg-mark/50' : 'border-line bg-surface hover:border-line-strong'
                } ${t.side === 'front' ? 'font-serif text-[17px]' : 'text-[13px] leading-snug text-ink-2'}`}
              >
                {t.text}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
