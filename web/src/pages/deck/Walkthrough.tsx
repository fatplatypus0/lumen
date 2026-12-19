import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { ArrowLeft, ArrowRight, Check, ChevronLeft, ChevronRight, ChevronsDown, ChevronsUp, Maximize, Minus, Monitor, Plus, RotateCcw, Shuffle, Sparkles } from 'lucide-react';
import { api, fileIsMissing, pickFile, restoreOriginalFile, type Question, type Response, type Reveal } from '../../api';
import { paths } from '../../paths';
import { Button, Loading, btn, useToast } from '../../components/ui';
import { QuestionView, isAnswered } from '../../components/QuestionView';
import { PdfPageView } from '../../components/PdfPage';
import { useDeck } from './DeckLayout';
import { useTitle } from '../../title';

/**
 * Walkthrough: guided page-by-page reading of one source in a desktop split view —
 * the page on the left, its questions on the right. Built on the science of retrieval
 * practice: predict (guess before reading) → read → prove (answer with the page closed)
 * → honest per-page ticks, mixed recaps, and warm-up recalls. A page only counts as
 * verified once its questions have been answered; reading alone leaves it pale.
 */
type WalkState = 'visited' | 'verified' | 'shaky';
interface WalkPage {
  page: number;
  questions: number;
  state: WalkState | null;
  correct: number;
  total: number;
  explained: number;
}
type WalkQ = Question & { source_page: number | null };
interface WalkData {
  material: { id: number; name: string; kind: string; file_name: string | null; page_count: number | null; page_from: number | null; page_to: number | null; status: string };
  pages: WalkPage[];
  questions: WalkQ[];
}
type Phase = 'predict' | 'read' | 'prove' | 'done';

const STATE_LABEL: Record<WalkState, string> = { visited: 'read, not proven yet', verified: 'verified', shaky: 'shaky — revisit advised' };
const meterColor = (pct: number) => (pct >= 70 ? 'bg-good' : pct >= 40 ? 'bg-mark-strong' : 'bg-bad');
const shuffle = <T,>(arr: T[]) => {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
};

export default function Walkthrough() {
  const { deckId: deckIdStr, materialId: midStr } = useParams();
  const deckId = Number(deckIdStr);
  const materialId = Number(midStr);
  const { deck, reload } = useDeck();
  useTitle('Walkthrough', deck.title);

  const [data, setData] = useState<WalkData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pageTexts, setPageTexts] = useState<Record<number, string>>({});
  const [textsLoaded, setTextsLoaded] = useState(false);
  const toast = useToast();
  const [chromeOpen, setChromeOpen] = useState(() => {
    try {
      return localStorage.getItem('lumen-walk-chrome') !== 'closed';
    } catch {
      return true;
    }
  });
  const toggleChrome = useCallback(
    () =>
      setChromeOpen((open) => {
        const next = !open;
        try {
          localStorage.setItem('lumen-walk-chrome', next ? 'open' : 'closed');
        } catch {
          /* private mode — the choice just won't stick */
        }
        return next;
      }),
    [],
  );
  const [fitPage, setFitPage] = useState(() => {
    try {
      return localStorage.getItem('lumen-walk-fitpage') === '1';
    } catch {
      return false;
    }
  });
  const toggleFitPage = useCallback(
    () =>
      setFitPage((v) => {
        const next = !v;
        try {
          localStorage.setItem('lumen-walk-fitpage', next ? '1' : '0');
        } catch {
          /* private mode */
        }
        return next;
      }),
    [],
  );
  const [pdfZoom, setPdfZoom] = useState(1);
  const [pdfFailed, setPdfFailed] = useState(false);
  const onPdfError = useCallback(() => setPdfFailed(true), []);
  const [current, setCurrent] = useState(0);
  const [phase, setPhase] = useState<Phase>('read');
  const [redoNonce, setRedoNonce] = useState(0);
  const [warmup, setWarmup] = useState<'off' | 'intro' | 'run' | 'done'>('off');
  const [recap, setRecap] = useState<'idle' | 'run' | 'done'>('idle');
  const [recapResult, setRecapResult] = useState<{ correct: number; total: number; wrongIds: number[] } | null>(null);
  const leftRef = useRef<HTMLDivElement>(null);

  const predKey = `lumen-walk-predict-${materialId}`;
  const predictedSet = useCallback(() => {
    try {
      return new Set<number>(JSON.parse(localStorage.getItem(predKey) ?? '[]') as number[]);
    } catch {
      return new Set<number>();
    }
  }, [predKey]);
  const markPredicted = useCallback(
    (page: number) => {
      const s = predictedSet();
      s.add(page);
      try {
        localStorage.setItem(predKey, JSON.stringify([...s]));
      } catch {
        /* private mode — the guess just won't be remembered */
      }
    },
    [predKey, predictedSet],
  );

  const initialPhase = useCallback(
    (p: WalkPage | undefined): Phase => {
      if (!p) return 'read';
      if (p.state === 'verified' || p.state === 'shaky') return 'done';
      if (p.questions > 0 && p.state === null && !predictedSet().has(p.page)) return 'predict';
      return 'read';
    },
    [predictedSet],
  );

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const w = await api<WalkData>(`/decks/${deckId}/walk/${materialId}`);
        if (!alive) return;
        setData(w);
        const resume = w.pages.findIndex((p) => p.state !== 'verified');
        const start = resume === -1 ? 0 : resume;
        setCurrent(start);
        setPhase(initialPhase(w.pages[start]));
        const earlier = w.pages.slice(0, start).filter((p) => p.questions > 0);
        if (start > 0 && earlier.length > 0) setWarmup('intro');
        const pt = await api<{ pages: { page_no: number; text: string }[] }>(`/materials/${materialId}/pages`);
        if (!alive) return;
        setPageTexts(Object.fromEntries(pt.pages.map((p) => [p.page_no, p.text])));
        setTextsLoaded(true);
      } catch (e) {
        if (alive) setError((e as Error).message);
      }
    })();
    return () => {
      alive = false;
    };
  }, [deckId, materialId, initialPhase]);

  const pages = useMemo(() => data?.pages ?? [], [data]);
  const pageQ = useMemo(() => {
    const m = new Map<number, WalkQ[]>();
    if (!data) return m;
    const first = data.pages[0]?.page ?? 1;
    for (const q of data.questions) {
      const pg = q.source_page ?? first;
      m.set(pg, [...(m.get(pg) ?? []), q]);
    }
    return m;
  }, [data]);

  const cur = pages[current];
  const curQuestions = cur ? (pageQ.get(cur.page) ?? []) : [];
  const verifiedCount = pages.filter((p) => p.state === 'verified').length;
  const recapPool = useMemo(() => shuffle(data?.questions.filter((q) => pages.find((p) => p.page === (q.source_page ?? pages[0]?.page))?.state === 'verified') ?? []).slice(0, 8), [data, pages]);
  const warmupPool = useMemo(
    () =>
      shuffle(
        data?.questions.filter(
          (q) =>
            (q.source_page ?? pages[0]?.page) !== undefined &&
            pages.findIndex((p) => p.page === (q.source_page ?? pages[0]?.page)) < current &&
            pages.findIndex((p) => p.page === (q.source_page ?? pages[0]?.page)) >= 0,
        ) ?? [],
      ).slice(0, 3),
    [data, pages, current],
  );

  const saveProgress = useCallback(
    (page: number, state: WalkState, correct: number, total: number, explained = false) => {
      setData((d) => (d ? { ...d, pages: d.pages.map((p) => (p.page === page ? { ...p, state, correct, total, explained: explained ? 1 : p.explained } : p)) } : d));
      void api(`/decks/${deckId}/walk/${materialId}/progress`, { body: { page, state, correct, total, explained } }).catch(() => {});
    },
    [deckId, materialId],
  );

  const goToPage = useCallback(
    (idx: number) => {
      const clamped = Math.max(0, Math.min(idx, pages.length - 1));
      setCurrent(clamped);
      setPdfFailed(false);
      setRecap('idle');
      setRecapResult(null);
      setPhase(initialPhase(pages[clamped]));
    },
    [pages, initialPhase],
  );
  const mode = modeState(recap, warmup);

  // ←/→ turn pages (but never while proving, or typing)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement;
      if (['TEXTAREA', 'INPUT', 'SELECT'].includes(el.tagName) || e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key.toLowerCase() === 'h') {
        toggleChrome();
        return;
      }
      if (e.key.toLowerCase() === 'f') {
        toggleFitPage();
        return;
      }
      if (mode !== 'walk' || phase === 'prove' || warmup === 'run' || recap === 'run') return;
      if (e.key === 'ArrowRight' && current < pages.length - 1) goToPage(current + 1);
      if (e.key === 'ArrowLeft' && current > 0) goToPage(current - 1);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [current, pages.length, phase, mode, warmup, recap, goToPage, toggleChrome, toggleFitPage]);

  if (error)
    return (
      <div className="mx-auto max-w-md px-6 py-24 text-center">
        <h1 className="title">Couldn’t open this walkthrough</h1>
        <p className="mt-3 text-muted">{error}</p>
        <Link to={paths.sources(deckId)} className={btn('primary', 'md', 'mt-6')}>
          Back to sources
        </Link>
      </div>
    );
  if (!data) return <Loading />;

  const finishPage = (r: { correct: number; total: number }) => {
    const state: WalkState = r.total === 0 ? 'visited' : r.correct / r.total >= 0.7 ? 'verified' : 'shaky';
    saveProgress(cur.page, state, r.correct, r.total);
    setPhase('done');
  };

  const startRecap = () => {
    setRecapResult(null);
    setRecap('run');
  };

  const renderRight = () => {
    if (warmup === 'intro')
      return (
        <div className="rise">
          <span className="flex size-11 items-center justify-center rounded-full bg-mark text-ink" aria-hidden>
            <Sparkles className="size-5" strokeWidth={1.75} />
          </span>
          <h2 className="mt-4 font-serif text-[24px] font-[450] leading-tight">Warm up first</h2>
          <p className="mt-2 max-w-md text-[14px] leading-relaxed text-ink-2">
            Three quick questions from pages you’ve already covered. Pulling them back into mind now is what makes today’s new pages stick tomorrow.
          </p>
          <div className="mt-5 flex flex-wrap gap-2">
            <Button variant="primary" size="lg" onClick={() => setWarmup('run')}>
              Start warm-up
            </Button>
            <Button variant="ghost" size="lg" onClick={() => setWarmup('done')}>
              Skip
            </Button>
          </div>
        </div>
      );
    if (warmup === 'run')
      return <QuizRunner deckId={deckId} title="Warm-up" questions={warmupPool} afterSubmit={() => void reload()} onDone={() => setWarmup('done')} onExit={() => setWarmup('done')} />;
    if (recap === 'run')
      return (
        <QuizRunner
          deckId={deckId}
          title="Mixed recap"
          questions={recapPool}
          afterSubmit={() => void reload()}
          onDone={(r) => {
            setRecapResult(r);
            setRecap('done');
          }}
          onExit={() => setRecap('idle')}
        />
      );
    if (recap === 'done' && recapResult) {
      const pct = recapResult.total ? Math.round((recapResult.correct / recapResult.total) * 100) : 0;
      const weakPages = [...new Set(recapResult.wrongIds.map((qid) => data.questions.find((q) => q.id === qid)?.source_page ?? pages[0]?.page))].filter((n): n is number => n !== undefined);
      return (
        <div className="rise">
          <div className="eyebrow">Mixed recap</div>
          <div className="mt-2 flex items-end gap-4">
            <span className="num font-serif text-[52px] font-[400] leading-[0.9] tracking-[-0.02em]">{pct}%</span>
            <p className="pb-1 text-[13.5px] text-ink-2">
              {recapResult.correct} of {recapResult.total} across your verified pages.
            </p>
          </div>
          <div className="mt-4 h-2 max-w-[240px] overflow-hidden rounded-full bg-line" aria-hidden>
            <div className={`h-full rounded-full ${meterColor(pct)}`} style={{ width: `${pct}%` }} />
          </div>
          {weakPages.length > 0 && (
            <div className="mt-6">
              <p className="text-[13px] font-medium text-ink-2">Pages that need another look:</p>
              <div className="mt-2 flex flex-wrap gap-1.5">
                {weakPages.map((pg) => (
                  <button
                    key={pg}
                    type="button"
                    onClick={() => goToPage(pages.findIndex((p) => p.page === pg))}
                    className="inline-flex h-7 items-center rounded-full bg-sunk px-3 text-[12px] font-medium text-ink-2 transition hover:bg-line hover:text-ink"
                  >
                    Page {pg}
                  </button>
                ))}
              </div>
            </div>
          )}
          <div className="mt-6">
            <Button variant="ghost" size="lg" onClick={() => setRecap('idle')}>
              Back to the walk
            </Button>
          </div>
        </div>
      );
    }

    if (phase === 'predict' && curQuestions.length > 0)
      return (
        <PredictCard
          key={curQuestions[0].id}
          q={curQuestions[0]}
          deckId={deckId}
          onDone={() => {
            markPredicted(cur.page);
            setPhase('read');
          }}
        />
      );

    if (phase === 'prove')
      return (
        <QuizRunner
          key={`${cur.page}-${redoNonce}`}
          deckId={deckId}
          title={`Page ${cur.page}`}
          questions={curQuestions}
          afterSubmit={() => void reload()}
          onDone={finishPage}
          onExit={() => setPhase('read')}
        />
      );

    if (phase === 'done') {
      const pct = cur.total ? Math.round((cur.correct / cur.total) * 100) : 0;
      const hasNext = current < pages.length - 1;
      return (
        <div className="rise">
          <div className="eyebrow">Page {cur.page}</div>
          {cur.total > 0 ? (
            <>
              <div className="mt-2 flex items-end gap-4">
                <span className="num font-serif text-[52px] font-[400] leading-[0.9] tracking-[-0.02em]">
                  {cur.correct}
                  <span className="text-[28px] text-faint">/{cur.total}</span>
                </span>
                <p className="pb-1 text-[13.5px] text-ink-2">{cur.state === 'verified' ? 'Verified — you proved this page.' : 'Shaky — worth a re-read of the highlighted sentences, then retry.'}</p>
              </div>
              <div className="mt-4 h-2 max-w-[240px] overflow-hidden rounded-full bg-line" aria-hidden>
                <div className={`h-full rounded-full ${meterColor(pct)}`} style={{ width: `${pct}%` }} />
              </div>
            </>
          ) : (
            <p className="mt-2 font-serif text-[22px] leading-tight">Read — no questions live on this page yet.</p>
          )}

          <ExplainBack
            key={cur.page}
            page={cur.page}
            explained={cur.explained === 1}
            onExplained={() => saveProgress(cur.page, cur.state ?? 'visited', cur.correct, cur.total, true)}
            onNotYet={() => {
              setPhase('read');
              leftRef.current?.scrollTo({ top: 0, behavior: 'smooth' });
            }}
          />

          <div className="mt-6 flex flex-wrap items-center gap-2">
            {cur.total > 0 && (
              <Button
                variant="ghost"
                size="lg"
                onClick={() => {
                  setRedoNonce((n) => n + 1);
                  setPhase('prove');
                }}
              >
                <RotateCcw className="size-4" strokeWidth={2} aria-hidden /> Redo questions
              </Button>
            )}
            {hasNext ? (
              <Button variant="primary" size="lg" onClick={() => goToPage(current + 1)}>
                Next page <ArrowRight className="size-4" strokeWidth={2} aria-hidden />
              </Button>
            ) : (
              recapPool.length > 0 && (
                <Button variant="primary" size="lg" onClick={startRecap}>
                  Finish with a mixed recap <ArrowRight className="size-4" strokeWidth={2} aria-hidden />
                </Button>
              )
            )}
          </div>
        </div>
      );
    }

    // read phase
    return (
      <div className="rise">
        <h2 className="font-serif text-[24px] font-[450] leading-tight">{curQuestions.length > 0 ? 'Read the page, then prove it' : 'Just this page to read'}</h2>
        <p className="mt-2 max-w-md text-[14px] leading-relaxed text-ink-2">
          {curQuestions.length > 0
            ? `${curQuestions.length} question${curQuestions.length === 1 ? '' : 's'} waiting on the right. The tick for this page only turns green when you can answer them — reading alone leaves it pale.`
            : 'No questions were made from this page yet. Reading still counts — mark it read and move on.'}
        </p>
        {curQuestions.length > 0 ? (
          <Button variant="primary" size="lg" className="mt-5" onClick={() => setPhase('prove')}>
            Start questions
          </Button>
        ) : (
          <Button
            variant="primary"
            size="lg"
            className="mt-5"
            onClick={() => {
              saveProgress(cur.page, 'visited', 0, 0);
              setPhase('done');
            }}
          >
            Mark page as read
          </Button>
        )}
      </div>
    );
  };

  const leftText = cur ? pageTexts[cur.page] : undefined;
  const pdfMode = data?.material.kind === 'pdf' && !pdfFailed;
  const pdfUrl = `/api/materials/${materialId}/file`;

  return (
    <div className="relative flex h-full min-h-0 flex-col">
      {chromeOpen && (
        <>
          {/* header */}
          <div className="flex h-12 shrink-0 items-center gap-3 px-4 md:px-5">
            <Link to={paths.sources(deckId)} className="rounded-md p-1.5 text-muted transition hover:bg-sunk hover:text-ink" aria-label="Back to sources">
              <ArrowLeft className="size-4" strokeWidth={1.75} aria-hidden />
            </Link>
            <div className="min-w-0 flex-1">
              <span className="block truncate font-serif text-[16px] font-[470] leading-tight">{data.material.name}</span>
            </div>
            <span className="num hidden text-[12.5px] text-muted sm:block">{pages.length ? `Page ${cur?.page ?? '–'} of ${pages.length}` : ''}</span>
            <span className="hidden items-center gap-1 text-[12.5px] text-muted md:flex" title={`${verifiedCount} of ${pages.length} pages verified`}>
              <Check className="size-3.5 text-good" strokeWidth={2.5} aria-hidden />
              <span className="num">
                {verifiedCount}/{pages.length}
              </span>
            </span>
            <div className="flex items-center gap-1">
              <button
                type="button"
                disabled={current <= 0}
                onClick={() => goToPage(current - 1)}
                aria-label="Previous page"
                className="rounded-md p-1.5 text-muted transition hover:bg-sunk hover:text-ink disabled:pointer-events-none disabled:opacity-30"
              >
                <ChevronLeft className="size-4" strokeWidth={2} aria-hidden />
              </button>
              <button
                type="button"
                disabled={current >= pages.length - 1}
                onClick={() => goToPage(current + 1)}
                aria-label="Next page"
                className="rounded-md p-1.5 text-muted transition hover:bg-sunk hover:text-ink disabled:pointer-events-none disabled:opacity-30"
              >
                <ChevronRight className="size-4" strokeWidth={2} aria-hidden />
              </button>
            </div>
            <button
              type="button"
              onClick={toggleChrome}
              aria-label="Hide controls for more reading space (H)"
              title="Hide controls — more room for the page (H)"
              className="rounded-md p-1.5 text-muted transition hover:bg-sunk hover:text-ink"
            >
              <ChevronsUp className="size-4" strokeWidth={2} aria-hidden />
            </button>
            <button
              type="button"
              disabled={recapPool.length === 0}
              onClick={startRecap}
              title={recapPool.length === 0 ? 'Verify at least one page first' : 'Mixed questions from verified pages'}
              className="hidden h-8 items-center gap-1.5 rounded-full px-3 text-[12.5px] font-medium text-muted transition hover:bg-sunk hover:text-ink disabled:pointer-events-none disabled:opacity-40 lg:flex"
            >
              <Shuffle className="size-3.5" strokeWidth={2} aria-hidden /> Mixed recap
            </button>
          </div>

          {/* page progress: one slim, state-colored segment per page */}
          <div role="group" aria-label="Pages" className="hidden shrink-0 items-center gap-[3px] border-b border-line px-4 pb-2.5 pt-0.5 md:px-5 lg:flex">
            {pages.map((p, i) => (
              <button
                key={p.page}
                type="button"
                onClick={() => goToPage(i)}
                title={`Page ${p.page} — ${p.state ? STATE_LABEL[p.state] : 'not visited yet'}`}
                aria-label={`Page ${p.page}, ${p.state ? STATE_LABEL[p.state] : 'not visited yet'}`}
                aria-current={i === current || undefined}
                className={`flex-1 rounded-full transition-all duration-300 ${
                  i === current ? 'h-2.5 opacity-100' : 'h-1.5 opacity-60 hover:opacity-100'
                } ${p.state === 'verified' ? 'bg-good' : p.state === 'shaky' ? 'bg-bad' : p.state === 'visited' ? 'bg-mark-strong' : 'bg-line'}`}
              />
            ))}
            {pages.length === 0 && <span className="text-[12.5px] text-faint">This source has no pages to walk yet.</span>}
          </div>
        </>
      )}
      {!chromeOpen && (
        <button
          type="button"
          onClick={toggleChrome}
          aria-label="Show controls (H)"
          title="Show controls (H)"
          className="absolute left-3 top-2 z-20 flex items-center gap-1 rounded-full bg-surface/85 py-1 pl-2 pr-3 text-[11.5px] font-medium text-muted opacity-0 shadow-md ring-1 ring-line backdrop-blur transition-opacity duration-200 hover:opacity-100 focus-visible:opacity-100"
        >
          <ChevronsDown className="size-3.5" strokeWidth={2} aria-hidden /> Controls
        </button>
      )}

      {/* mobile: honest notice instead of a cramped split */}
      <div className="flex flex-1 items-center justify-center px-6 lg:hidden">
        <div className="max-w-sm text-center">
          <span className="mx-auto flex size-12 items-center justify-center rounded-full bg-sunk text-muted" aria-hidden>
            <Monitor className="size-6" strokeWidth={1.5} />
          </span>
          <h2 className="mt-4 font-serif text-[22px] font-[450]">Walkthrough needs a wider screen</h2>
          <p className="mt-2 text-[14px] leading-relaxed text-muted">It’s a side-by-side reading mode, so it’s designed for desktop. On this device, open the source and use Practice instead.</p>
          <Link to={paths.file(deckId, materialId)} className={btn('primary', 'md', 'mt-5')}>
            Open this source
          </Link>
        </div>
      </div>

      {/* desktop split view */}
      <div className="hidden min-h-0 flex-1 flex-col lg:flex">
        <div className="grid min-h-0 flex-1 grid-cols-[minmax(0,7fr)_minmax(360px,5fr)]">
          {/* left: the page */}
          <div className="relative min-h-0">
            <section key={cur?.page ?? 'none'} ref={leftRef} className="h-full min-h-0 overflow-y-auto bg-paper px-6 py-6 xl:px-10" aria-label={`Page ${cur?.page ?? ''}`}>
              {cur &&
                (pdfMode ? (
                  <div className="mx-auto max-w-[780px]">
                    <PdfPageView url={pdfUrl} page={cur.page} zoom={pdfZoom} fitPage={fitPage} onError={onPdfError} />
                  </div>
                ) : (
                  <div className="mx-auto max-w-[68ch] rounded-xl border border-line bg-surface px-7 py-7 shadow-xs xl:px-10 xl:py-9">
                    <div className="eyebrow">
                      Page {cur.page}
                      {data.material.page_from && data.material.page_from !== 1 ? ` · original p. ${data.material.page_from + cur.page - 1}` : ''}
                    </div>
                    {data.material.kind === 'pdf' && pdfFailed && (
                      <div className="mt-3 rounded-md bg-sunk px-3 py-2 text-[12.5px] leading-relaxed text-muted">
                        <p>The original PDF isn't available right now, so you're seeing the page text instead.</p>
                        {fileIsMissing(data.material) && (
                          <button
                            type="button"
                            className="mt-1.5 font-medium text-ink underline underline-offset-2"
                            onClick={async () => {
                              const f = await pickFile('application/pdf');
                              if (!f) return;
                              try {
                                await restoreOriginalFile(materialId, f);
                                setPdfFailed(false);
                                toast('Original file restored');
                              } catch (e) {
                                toast((e as Error).message, 'err');
                              }
                            }}
                          >
                            Restore the original PDF
                          </button>
                        )}
                      </div>
                    )}
                    {textsLoaded && leftText === undefined ? (
                      <p className="mt-4 text-[14px] text-muted">
                        No extracted text for this page.{' '}
                        <Link to={paths.file(deckId, materialId)} className="font-medium text-ink underline underline-offset-2">
                          Open the original
                        </Link>
                      </p>
                    ) : (
                      <div className="mt-4 whitespace-pre-wrap font-serif text-[16px] leading-[1.8] text-ink-2">{leftText ?? 'Loading page…'}</div>
                    )}
                  </div>
                ))}
              {cur && current < pages.length - 1 && (
                <div className="mx-auto mt-5 max-w-[68ch] text-center">
                  <button type="button" onClick={() => goToPage(current + 1)} className="text-[13px] font-medium text-muted underline decoration-line underline-offset-4 transition hover:text-ink">
                    Next page →
                  </button>
                </div>
              )}
            </section>
            {pdfMode && cur && (
              <div className="absolute right-3 top-3 z-10 flex items-center gap-0.5 rounded-full bg-surface/95 py-0.5 pl-3 pr-1 text-muted opacity-0 shadow-md ring-1 ring-line backdrop-blur transition-opacity duration-200 hover:opacity-100 focus-within:opacity-100">
                {data.material.page_from && data.material.page_from !== 1 ? <span className="num mr-1 text-[11px]">original p. {data.material.page_from + cur.page - 1}</span> : null}
                <button
                  type="button"
                  onClick={toggleFitPage}
                  aria-pressed={fitPage}
                  aria-label={fitPage ? 'Fit to width' : 'Fit whole page on screen (F)'}
                  title={fitPage ? 'Fit to width' : 'Fit whole page on screen (F)'}
                  className={`rounded-full p-1 transition hover:bg-sunk hover:text-ink ${fitPage ? 'bg-sunk text-ink' : ''}`}
                >
                  <Maximize className="size-3.5" strokeWidth={2} aria-hidden />
                </button>
                <button
                  type="button"
                  aria-label="Zoom out"
                  disabled={fitPage || pdfZoom <= 0.75}
                  onClick={() => setPdfZoom((z) => Math.max(0.75, +(z - 0.05).toFixed(2)))}
                  className="rounded-full p-1 transition hover:bg-sunk hover:text-ink disabled:opacity-35"
                >
                  <Minus className="size-3.5" strokeWidth={2} aria-hidden />
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setFitPage(false);
                    setPdfZoom(1);
                  }}
                  title="Fit to width"
                  className="num w-10 rounded-full py-0.5 text-center text-[11.5px] transition hover:bg-sunk hover:text-ink"
                >
                  {Math.round(pdfZoom * 100)}%
                </button>
                <button
                  type="button"
                  aria-label="Zoom in"
                  disabled={fitPage || pdfZoom >= 2}
                  onClick={() => setPdfZoom((z) => Math.min(2, +(z + 0.05).toFixed(2)))}
                  className="rounded-full p-1 transition hover:bg-sunk hover:text-ink disabled:opacity-35"
                >
                  <Plus className="size-3.5" strokeWidth={2} aria-hidden />
                </button>
              </div>
            )}
          </div>

          {/* right: the work */}
          <aside className="min-h-0 overflow-y-auto border-l border-line bg-surface/40 px-6 py-6 xl:px-8" aria-label="Questions">
            {pages.length === 0 ? (
              <p className="text-[14px] leading-relaxed text-muted">This source has no pages to walk yet. Once it finishes processing, its pages and questions will appear here.</p>
            ) : (
              <div className="mx-auto max-w-[600px]">{renderRight()}</div>
            )}
          </aside>
        </div>
      </div>
    </div>
  );
}

function modeState(recap: string, warmup: string): 'walk' | 'warmup' | 'recap' {
  if (recap === 'run' || recap === 'done') return 'recap';
  if (warmup === 'run') return 'warmup';
  return 'walk';
}

/** "Say it back" — self-explanation prompt after proving a page. Self-rated in the MVP. */
function ExplainBack({ page, explained, onExplained, onNotYet }: { page: number; explained: boolean; onExplained: () => void; onNotYet: () => void }) {
  const [text, setText] = useState('');
  if (explained)
    return (
      <p className="mt-6 flex items-center gap-2 text-[13px] font-medium text-good">
        <Sparkles className="size-4 shrink-0" strokeWidth={2} aria-hidden /> You explained this page back ✓
      </p>
    );
  return (
    <div className="mt-7 rounded-xl border border-line bg-surface px-4 py-3.5">
      <label htmlFor={`explain-${page}`} className="flex items-center gap-2 text-[13px] font-medium text-ink">
        <Sparkles className="size-4 text-mark-strong" strokeWidth={2} aria-hidden /> Say this page back, in your own words
      </label>
      <textarea
        id={`explain-${page}`}
        value={text}
        onChange={(e) => setText(e.target.value)}
        rows={3}
        placeholder="No peeking — write what the page was really about…"
        className="input mt-2.5 resize-y text-[14px] leading-relaxed"
      />
      <div className="mt-2.5 flex flex-wrap items-center gap-2">
        <Button size="sm" disabled={text.trim().length < 12} onClick={onExplained}>
          I covered the main ideas
        </Button>
        <button type="button" onClick={onNotYet} className="text-[12.5px] font-medium text-muted underline decoration-line underline-offset-2 transition hover:text-ink">
          Not yet — reread the page
        </button>
      </div>
    </div>
  );
}

/** The pretest prime: guess at the page's first question before reading. Local only — never submitted. */
function PredictCard({ q, deckId, onDone }: { q: WalkQ; deckId: number; onDone: () => void }) {
  const [response, setResponse] = useState<Response | null>(null);
  return (
    <div className="rise">
      <div className="flex items-center gap-2 text-mark-strong">
        <Sparkles className="size-4" strokeWidth={2} aria-hidden />
        <span className="text-[12px] font-semibold uppercase tracking-[0.09em]">Before you read</span>
      </div>
      <h2 className="mt-2 font-serif text-[22px] font-[450] leading-tight">Take a guess at this one</h2>
      <p className="mt-1.5 max-w-md text-[13.5px] leading-relaxed text-muted">Wrong guesses are fine — trying first makes your brain spot the answer while reading. This one doesn’t count.</p>
      <div className="mt-5 max-w-[560px]">
        <QuestionView q={q} deckId={deckId} response={response} onChange={setResponse} reveal={null} />
      </div>
      <Button variant="primary" size="lg" className="mt-5" onClick={onDone}>
        Read the page <ArrowRight className="size-4" strokeWidth={2} aria-hidden />
      </Button>
    </div>
  );
}

// ---------------------------------------------------------------- quiz runner
function QuizRunner({
  questions,
  deckId,
  title,
  afterSubmit,
  onDone,
  onExit,
}: {
  questions: WalkQ[];
  deckId: number;
  title: string;
  afterSubmit: () => void;
  onDone: (r: { correct: number; total: number; wrongIds: number[] }) => void;
  onExit: () => void;
}) {
  const toast = useToast();
  const [idx, setIdx] = useState(0);
  const [response, setResponse] = useState<Response | null>(null);
  const [reveal, setReveal] = useState<Reveal | null>(null);
  const [busy, setBusy] = useState(false);
  const correctRef = useRef(0);
  const wrongRef = useRef<number[]>([]);
  const started = useRef(Date.now());
  const q = questions[idx];

  const advance = () => {
    if (idx + 1 < questions.length) {
      setIdx(idx + 1);
      setResponse(null);
      setReveal(null);
      started.current = Date.now();
    } else {
      onDone({ correct: correctRef.current, total: questions.length, wrongIds: wrongRef.current });
    }
  };

  const check = async () => {
    if (!q || reveal || busy || !isAnswered(q, response)) return;
    setBusy(true);
    try {
      const r = await api<Reveal>(`/questions/${q.id}/submit`, { body: { action: 'answer', response, timeMs: Date.now() - started.current } });
      (document.activeElement as HTMLElement | null)?.blur?.();
      setReveal(r);
      if (r.correct) correctRef.current += 1;
      else wrongRef.current.push(q.id);
      afterSubmit();
    } catch (e) {
      toast((e as Error).message, 'err');
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    if (q?.type === 'short' && !reveal) setTimeout(() => (document.querySelector('[data-autofocus]') as HTMLTextAreaElement | null)?.focus(), 50);
  }, [q, reveal]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement;
      const typing = ['TEXTAREA', 'INPUT', 'SELECT'].includes(el.tagName);
      if (!q || e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === 'Enter' && !e.shiftKey) {
        if (typing && el.tagName !== 'TEXTAREA') return;
        e.preventDefault();
        if (reveal) advance();
        else void check();
        return;
      }
      if (typing || reveal) return;
      const k = e.key.toLowerCase();
      let i = /^[1-8]$/.test(k) ? Number(k) - 1 : 'abcdefgh'.indexOf(k);
      if (q.type === 'tf') {
        if (k === 't') setResponse({ answer: true });
        if (k === 'f') setResponse({ answer: false });
        return;
      }
      if (i < 0 || i >= (q.options?.length ?? 0)) return;
      if (q.type === 'mc') setResponse({ choice: i });
      if (q.type === 'multi') {
        const cur = new Set(response?.choices ?? []);
        if (cur.has(i)) cur.delete(i);
        else cur.add(i);
        setResponse({ choices: [...cur].sort() });
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- check/advance close over runner state by design
  }, [q, reveal, response, idx]);

  if (!q) return null;
  const pctDone = Math.round((idx / questions.length) * 100);

  return (
    <div>
      <div className="flex items-center gap-3">
        <span className="eyebrow">{title}</span>
        <span className="num text-[12px] text-muted">
          {idx + 1} of {questions.length}
        </span>
        <span className="h-1.5 w-24 overflow-hidden rounded-full bg-line" aria-hidden>
          <span className="block h-full rounded-full bg-mark-strong transition-[width] duration-500" style={{ width: `${pctDone}%` }} />
        </span>
        <button type="button" onClick={onExit} className="ml-auto text-[12.5px] font-medium text-muted underline decoration-line underline-offset-2 transition hover:text-ink">
          Exit
        </button>
      </div>
      <div key={q.id} className="rise mt-4">
        <QuestionView q={q} deckId={deckId} response={response} onChange={setResponse} reveal={reveal} animate />
      </div>
      <div className="mt-5 flex flex-wrap items-center gap-2">
        {!reveal ? (
          <Button variant="primary" size="lg" disabled={!isAnswered(q, response)} loading={busy} onClick={() => void check()}>
            Check answer <span className="kbd ml-1 border-on-ink/25 bg-on-ink/10 text-on-ink/70 shadow-none">↵</span>
          </Button>
        ) : (
          <Button variant="primary" size="lg" onClick={advance} loading={busy}>
            {idx + 1 < questions.length ? 'Next question' : 'Finish'} <span className="kbd ml-1 border-on-ink/25 bg-on-ink/10 text-on-ink/70 shadow-none">↵</span>
          </Button>
        )}
      </div>
    </div>
  );
}
