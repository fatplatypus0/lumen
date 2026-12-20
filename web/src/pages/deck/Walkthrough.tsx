import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { ChevronsDown } from 'lucide-react';
import { api } from '../../api';
import { paths } from '../../paths';
import { Loading, ask, askText, btn, useToast } from '../../components/ui';
import { useDeck } from './DeckLayout';
import { useTitle } from '../../title';
import { WalkthroughPlanner } from './WalkthroughPlanner';
import { WalkthroughHeader } from './WalkthroughHeader';
import { WalkthroughPagePane } from './WalkthroughPagePane';
import { QuizRunner } from './WalkthroughRunner';
import { PredictCard } from './WalkthroughPanels';
import { DoneScreen, FillProgressScreen, ReadScreen, RecapResultScreen, WarmupIntroScreen } from './WalkthroughScreens';
import { nextWeakPageIndex } from './walkPlanning';
import { TEXT_SIZES, modeState, pageComplete, pageNeedsQuestions, shuffle, type ClosedKind, type Phase, type WalkData, type WalkPage, type WalkQ, type WalkRunState } from './walkTypes';
import { t, tn, tf } from '../../i18n';

/**
 * Walkthrough: guided page-by-page reading, with a desktop split view and
 * a mobile page/questions switcher. Built on the science of retrieval
 * practice: predict (guess before reading) → read → prove (answer with the page closed)
 * → honest per-page ticks, synthesis runs that expose weak pages, and warm-up recalls. A page only counts as
 * verified once its questions have been answered; reading alone leaves it pale.
 */

export default function Walkthrough() {
  const { deckId: deckIdStr, materialId: midStr } = useParams();
  const deckId = Number(deckIdStr);
  const materialId = Number(midStr);
  const { deck, reload } = useDeck();
  useTitle('Walkthrough', deck.title);

  const [data, setData] = useState<WalkData | null>(null);
  const [alternatives, setAlternatives] = useState<WalkQ[] | null>(null);
  const [alternativesBusy, setAlternativesBusy] = useState(false);
  const [alternativeResult, setAlternativeResult] = useState<{ correct: number; total: number } | null>(null);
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
  const [textSizeIdx, setTextSizeIdx] = useState(() => {
    try {
      const i = TEXT_SIZES.indexOf(Number(localStorage.getItem('lumen-walk-textsize')));
      return i >= 0 ? i : 1;
    } catch {
      return 1;
    }
  });
  useEffect(() => {
    try {
      localStorage.setItem('lumen-walk-textsize', String(TEXT_SIZES[textSizeIdx]));
    } catch {
      /* private mode — the choice just won't stick */
    }
  }, [textSizeIdx]);
  const [pageJump, setPageJump] = useState('');
  const [pdfFailed, setPdfFailed] = useState(false);
  const onPdfError = useCallback(() => setPdfFailed(true), []);
  const [current, setCurrent] = useState(0);
  const [phase, setPhase] = useState<Phase>('read');
  const [mobilePane, setMobilePane] = useState<'page' | 'work'>('page');
  const [visitGoal, setVisitGoal] = useState(5);
  const [workedPages, setWorkedPages] = useState<number[]>([]);
  const [redoNonce, setRedoNonce] = useState(0);
  const [warmup, setWarmup] = useState<'off' | 'intro' | 'run' | 'done'>('off');
  const [recap, setRecap] = useState<'idle' | 'run' | 'done'>('idle');
  const [recapResult, setRecapResult] = useState<{
    correct: number;
    total: number;
    wrongIds: number[];
    weakPages: number[];
    perPage: { page: number; correct: number; total: number; downgraded: boolean }[];
  } | null>(null);
  const [synthRunId, setSynthRunId] = useState<string | null>(null);
  const [synthQuestions, setSynthQuestions] = useState<WalkQ[]>([]);
  const [remediation, setRemediation] = useState<{ runId: string; questionIds: number[] } | null>(null);
  const [remed, setRemed] = useState<{ ids: number[] } | null>(null);
  const [progressBusy, setProgressBusy] = useState(false);
  const [genBusyPage, setGenBusyPage] = useState<number | null>(null);
  const [fillProgress, setFillProgress] = useState<{ done: number; total: number; page: number } | null>(null);
  // A visit is deliberately ephemeral; permanent page progress remains on the server.
  const recordWorked = useCallback((page: number) => {
    setWorkedPages((prior) => (prior.includes(page) ? prior : [...prior, page]));
  }, []);

  const partialFailedRef = useRef(false);
  const runnerVoidRef = useRef(false);
  const activeRunRef = useRef<string | null>(null);
  const fillCancelRef = useRef(false);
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
      if (p.run_state) return 'read'; // offer Continue questions rather than forcing the run open
      if (p.state === 'shaky') return 'done';
      if (p.state === 'verified') return p.proof_fresh !== false ? 'done' : 'read'; // an expired proof reopens as a recheck, not a trophy page
      if (p.questions > 0 && p.state === null && !predictedSet().has(p.page)) return 'predict';
      return 'read';
    },
    [predictedSet],
  );

  useEffect(() => {
    let alive = true;
    setWorkedPages([]);
    (async () => {
      try {
        const w = await api<WalkData>(`/decks/${deckId}/walk/${materialId}`);
        if (!alive) return;
        setData(w);
        const resume = w.pages.findIndex((p) => !pageComplete(p));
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
  useEffect(() => {
    setPageJump(cur?.page != null ? String(cur.page) : '');
  }, [cur?.page]);
  const curQuestions = cur ? (pageQ.get(cur.page) ?? []) : [];
  const synthEligible = useMemo(() => {
    const verifiedPages = new Set(pages.filter((p) => p.state === 'verified').map((p) => p.page));
    return (data?.questions ?? []).filter((q) => q.source_page != null && verifiedPages.has(q.source_page)).length >= 3;
  }, [data, pages]);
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

  const applyWalkPage = useCallback((row: WalkPage) => {
    setData((d) => (d ? { ...d, pages: d.pages.map((p) => (p.page === row.page ? row : p)) } : d));
  }, []);

  const postWalkProgress = useCallback(
    async (body: Record<string, unknown>) => {
      const res = await api<{ ok: true; page: WalkPage }>(`/decks/${deckId}/walk/${materialId}/progress`, { body });
      applyWalkPage(res.page);
      return res.page;
    },
    [deckId, materialId, applyWalkPage],
  );

  /** Persist a partial prove run. Failures are shown once per run, not swallowed. */
  const savePartial = useCallback(
    async (snapshot: WalkRunState | null) => {
      if (!snapshot) return true;
      setData((d) => (d ? { ...d, pages: d.pages.map((p) => (p.page === snapshot.page ? { ...p, in_progress: true, run_state: snapshot } : p)) } : d));
      try {
        await api(`/decks/${deckId}/walk/${materialId}/progress`, { body: { action: 'partial', page: snapshot.page, snapshot } });
        partialFailedRef.current = false;
        return true;
      } catch {
        if (!partialFailedRef.current) {
          partialFailedRef.current = true;
          toast(t('toast.couldnt.save.where.you.stopped.stay.on.this.page.and.try.exit.again'), 'err');
        }
        return false;
      }
    },
    [deckId, materialId, toast],
  );

  const markPageRead = useCallback(
    async (page: number) => {
      setProgressBusy(true);
      try {
        await postWalkProgress({ action: 'read', page });
        recordWorked(page);
        return true;
      } catch (e) {
        toast((e as Error).message, 'err');
        return false;
      } finally {
        setProgressBusy(false);
      }
    },
    [postWalkProgress, recordWorked, toast],
  );

  const saveExplained = useCallback(
    async (page: number) => {
      try {
        await postWalkProgress({ action: 'explain', page });
      } catch (e) {
        toast((e as Error).message, 'err');
      }
    },
    [postWalkProgress, toast],
  );

  const refreshWalk = useCallback(async () => {
    const w = await api<WalkData>(`/decks/${deckId}/walk/${materialId}`);
    setData(w);
    return w;
  }, [deckId, materialId]);

  const makeQuestionsForPage = useCallback(
    async (pageNo: number) => {
      setGenBusyPage(pageNo);
      try {
        const res = await api<{ ok: true; added: number; page: WalkPage; message?: string }>(`/decks/${deckId}/walk/${materialId}/pages/${pageNo}/questions`, { body: {} });
        await refreshWalk();
        toast(
          res.added > 0 ? `Made ${res.added} question${res.added === 1 ? '' : 's'} for page ${pageNo}` : (res.message ?? 'No new questions could be added to this page.'),
          res.added > 0 ? 'ok' : 'err',
        );
        return res.added;
      } catch (e) {
        await refreshWalk().catch(() => undefined);
        toast((e as Error).message, 'err');
        return 0;
      } finally {
        setGenBusyPage(null);
      }
    },
    [deckId, materialId, refreshWalk, toast],
  );

  /** Fill every none/few page one at a time; safe to run again for whatever remains. */
  const fillMissingPages = useCallback(async () => {
    const targets = pages.filter(pageNeedsQuestions).map((p) => p.page);
    if (!targets.length) return;
    fillCancelRef.current = false;
    let made = 0;
    let failed = 0;
    for (let i = 0; i < targets.length; i++) {
      if (fillCancelRef.current) break;
      const pageNo = targets[i];
      setFillProgress({ done: i, total: targets.length, page: pageNo });
      setGenBusyPage(pageNo);
      try {
        const res = await api<{ added: number }>(`/decks/${deckId}/walk/${materialId}/pages/${pageNo}/questions`, { body: {} });
        if (res.added > 0) made++;
        else failed++;
      } catch {
        failed++;
      } finally {
        setGenBusyPage(null);
      }
    }
    setFillProgress(null);
    await refreshWalk().catch(() => undefined);
    if (fillCancelRef.current) toast(t('toast.stopped.run.it.again.any.time.to.fill.the.rest'), 'err');
    else if (made > 0) toast(tn('toast.made', made) + (failed ? tf('toast.made.failed', { m: failed }) : ''));
    else toast(t('toast.no.new.questions.could.be.made.try.again.in.a.bit'), 'err');
  }, [deckId, materialId, pages, refreshWalk, toast]);

  useEffect(
    () => () => {
      fillCancelRef.current = true;
    },
    [],
  );

  const resetWalk = useCallback(async () => {
    const ok = await ask('Reset this walk?', {
      body: 'This clears every page tick and any half-finished question run for this source. Your answers in Practice and your cards stay.',
      ok: 'Reset walk',
      danger: true,
    });
    if (!ok) return;
    setProgressBusy(true);
    try {
      await api(`/decks/${deckId}/walk/${materialId}/progress`, { body: { action: 'reset' } });
      setData((d) =>
        d
          ? {
              ...d,
              pages: d.pages.map((p) => ({
                ...p,
                state: null,
                correct: 0,
                total: p.questions,
                explained: 0,
                proved_at: null,
                last_attempt_at: null,
                complete: false,
                in_progress: false,
                run_state: null,
              })),
            }
          : d,
      );
      setRedoNonce(0);
      setCurrent(0);
      setWarmup('off');
      setRecap('idle');
      setRecapResult(null);
      setAlternativeResult(null);
      setSynthRunId(null);
      setSynthQuestions([]);
      setRemediation(null);
      setRemed(null);
      setData((d) => {
        if (d?.pages[0]) setPhase(initialPhase({ ...d.pages[0], state: null, run_state: null, complete: false }));
        return d;
      });
      toast(t('toast.walk.reset'));
    } catch (e) {
      toast((e as Error).message, 'err');
    } finally {
      setProgressBusy(false);
    }
  }, [deckId, materialId, toast, initialPhase]);

  const goToPage = useCallback(
    (idx: number) => {
      const clamped = Math.max(0, Math.min(idx, pages.length - 1));
      setCurrent(clamped);
      setRedoNonce(0);
      setPdfFailed(false);
      setRecap('idle');
      setRecapResult(null);
      setAlternativeResult(null);
      const nextPhase = initialPhase(pages[clamped]);
      setPhase(nextPhase);
      setMobilePane(nextPhase === 'read' ? 'page' : 'work');
    },
    [pages, initialPhase],
  );
  /** Type-ahead page jump: accepts a page number, or a position when numbers are offset (cut sources). */
  const commitPageJump = useCallback(
    (raw: string) => {
      const n = parseInt(raw, 10);
      if (!Number.isFinite(n) || !pages.length) {
        setPageJump(cur?.page != null ? String(cur.page) : '');
        return;
      }
      const byNumber = pages.findIndex((pg) => pg.page === n);
      goToPage(byNumber >= 0 ? byNumber : Math.max(0, Math.min(n - 1, pages.length - 1)));
    },
    [pages, cur, goToPage],
  );

  /** Jump to the next page still needing attention: unproved, shaky, in progress, or recheck overdue. */
  const goToNextAttention = useCallback(() => {
    if (!pages.length) return;
    const needs = (pg: WalkPage) => !pageComplete(pg);
    let next = pages.findIndex((pg, i) => i > current && needs(pg));
    if (next < 0) next = pages.findIndex(needs);
    if (next < 0) {
      toast(t('toast.nothing.waiting.page.checks.are.current.and.pages.without.questions.are.marked.read'));
      return;
    }
    if (next === current) {
      toast(t('toast.this.page.is.the.one.waiting'));
      return;
    }
    goToPage(next);
  }, [pages, current, goToPage, toast]);

  const goToWeakPage = useCallback(() => {
    const next = nextWeakPageIndex(pages, current);
    if (next < 0) return;
    if (next === current) {
      toast(t('toast.this.page.is.the.one.to.revisit'));
      return;
    }
    goToPage(next);
  }, [pages, current, goToPage, toast]);

  // On a narrow screen follow the workflow: read the source, then show the
  // question or result. Switching panes never opens a closed-book source.
  const makingQuestions = fillProgress !== null;
  useEffect(() => {
    const showWork = phase !== 'read' || warmup === 'intro' || warmup === 'run' || recap !== 'idle' || !!remed || !!alternatives || makingQuestions;
    setMobilePane(showWork ? 'work' : 'page');
  }, [phase, warmup, recap, remed, alternatives, makingQuestions]);

  /** +/- reading size: PDF zoom in PDF mode, text size in extracted-text mode. */
  const stepReading = useCallback(
    (dir: 1 | -1) => {
      if (data?.material.kind === 'pdf' && !pdfFailed) setPdfZoom((z) => Math.min(2, Math.max(0.75, +(z + dir * 0.05).toFixed(2))));
      else setTextSizeIdx((i) => Math.max(0, Math.min(TEXT_SIZES.length - 1, i + dir)));
    },
    [data?.material.kind, pdfFailed],
  );

  const mode = modeState(recap, warmup);

  // Page keys (but never while proving/retrying, or typing): ←/→ or PgUp/PgDn turn,
  // Home/End jump to the ends, N finds the next page needing attention, +/- resize.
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
      if (mode !== 'walk' || phase === 'prove' || warmup === 'run' || recap === 'run' || remed || alternatives || alternativesBusy) return;
      if (e.key === 'ArrowRight' || e.key === 'PageDown') {
        if (current < pages.length - 1) {
          e.preventDefault();
          goToPage(current + 1);
        }
        return;
      }
      if (e.key === 'ArrowLeft' || e.key === 'PageUp') {
        if (current > 0) {
          e.preventDefault();
          goToPage(current - 1);
        }
        return;
      }
      if (e.key === 'Home') {
        e.preventDefault();
        goToPage(0);
        return;
      }
      if (e.key === 'End') {
        e.preventDefault();
        goToPage(pages.length - 1);
        return;
      }
      if (e.key.toLowerCase() === 'n') {
        goToNextAttention();
        return;
      }
      if (e.key === '+' || e.key === '=') {
        stepReading(1);
        return;
      }
      if (e.key === '-') {
        stepReading(-1);
        return;
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [current, pages.length, phase, mode, warmup, recap, remed, alternatives, alternativesBusy, goToPage, goToNextAttention, stepReading, toggleChrome, toggleFitPage]);

  const doneFocusKeyRef = useRef('');
  useEffect(() => {
    if (phase !== 'done') {
      doneFocusKeyRef.current = '';
      return;
    }
    const key = String(cur?.page ?? '');
    if (!key || doneFocusKeyRef.current === key) return;
    doneFocusKeyRef.current = key;
    document.querySelector<HTMLElement>('[data-done-heading]')?.focus({ preventScroll: true });
  }, [phase, cur]);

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

  const finishPage = async (r: { correct: number; total: number; wrongIds: number[]; runId?: string }) => {
    if (!r.runId) {
      toast(t('toast.this.run.could.not.be.saved.please.answer.the.page.again'), 'err');
      return;
    }
    setProgressBusy(true);
    try {
      await postWalkProgress({ action: 'finish', page: cur.page, runId: r.runId });
      recordWorked(cur.page);
      activeRunRef.current = null;
      setPhase('done');
    } catch (e) {
      toast((e as Error).message, 'err');
    } finally {
      setProgressBusy(false);
    }
  };

  /** Synthesis: the server picks a mixed set from verified pages (bridge questions first) and scores the finish. */
  const startSynthesis = async () => {
    try {
      const res = await api<{ runId: string; questionIds: number[] }>(`/decks/${deckId}/walk/${materialId}/synthesis`, { body: { action: 'start' } });
      const byId = new Map((data?.questions ?? []).map((q) => [q.id, q]));
      const qs = res.questionIds.map((id) => byId.get(id)).filter((q): q is WalkQ => !!q);
      if (!qs.length) throw new Error('No questions to mix yet — pass a few page checks first.');
      setSynthRunId(res.runId);
      setSynthQuestions(qs);
      setRecapResult(null);
      setRemediation(null);
      setRemed(null);
      setRecap('run');
    } catch (e) {
      toast((e as Error).message, 'err');
    }
  };

  /** Showing the page mid-prove voids the run: clear it server-side (attempts included) and reopen the page. */
  const peekAbandonRun = async () => {
    runnerVoidRef.current = true;
    const runId = activeRunRef.current;
    activeRunRef.current = null;
    setPhase('read');
    if (runId && cur) {
      try {
        await postWalkProgress({ action: 'abandon', page: cur.page, runId });
        toast(t('toast.that.run.doesnt.count.you.showed.the.page.read.it.again.then.answer.from.memory'));
      } catch (e) {
        toast((e as Error).message, 'err');
      }
    } else {
      toast(t('toast.run.ended.read.the.page.then.answer.from.memory'));
    }
  };

  /** Ask what's wrong, then take the question out for good. Shared by prove + predict reporting. */
  const retireWalkQuestion = async (q: WalkQ): Promise<boolean> => {
    const reason = await askText('What’s wrong with this question?', { placeholder: 'Optional — e.g. the answer is wrong', ok: 'Take it out' });
    if (reason === null) return false;
    try {
      await api(`/questions/${q.id}/report`, { body: { reason } });
      return true;
    } catch (e) {
      toast((e as Error).message, 'err');
      return false;
    }
  };

  const maybeReplaceQuestion = async (pageNo: number) => {
    const w = await refreshWalk().catch(() => null);
    const pg = w?.pages.find((p) => p.page === pageNo);
    if (pg && pageNeedsQuestions(pg) && pg.coverage !== 'low_text') await makeQuestionsForPage(pageNo);
  };

  /** Reporting mid-prove restarts the run on the page's remaining questions (the set changed). */
  const reportWalkQuestion = async (q: WalkQ) => {
    if (!(await retireWalkQuestion(q))) return;
    toast(t('toast.taken.out.it.wont.appear.again'));
    const pageNo = cur?.page ?? q.source_page ?? 1;
    runnerVoidRef.current = true;
    activeRunRef.current = null;
    setRedoNonce((n) => n + 1);
    await maybeReplaceQuestion(pageNo);
    const w = await refreshWalk().catch(() => null);
    const pg = w?.pages.find((p) => p.page === pageNo);
    setPhase(pg && pg.questions > 0 ? 'prove' : initialPhase(pg));
  };

  const reportPredictQuestion = async (q: WalkQ) => {
    if (!(await retireWalkQuestion(q))) return;
    toast(t('toast.taken.out.it.wont.appear.again'));
    const pageNo = cur?.page ?? q.source_page ?? 1;
    await maybeReplaceQuestion(pageNo);
    const w = await refreshWalk().catch(() => null);
    setPhase(initialPhase(w?.pages.find((p) => p.page === pageNo)));
  };

  // Results are local to the page where the practice took place.
  // The question attempts are still stored for feedback/history.
  const startAlternatives = async () => {
    if (!cur || alternativesBusy) return;
    setAlternativesBusy(true);
    try {
      const result = await api<{ questions: WalkQ[]; message: string | null }>(`/decks/${deckId}/walk/${materialId}/pages/${cur.page}/alternatives`, { body: {} });
      if (!result.questions.length) toast(result.message ?? 'No new alternatives could be made.', 'err');
      else {
        setAlternativeResult(null);
        setAlternatives(result.questions);
      }
    } catch (e) {
      toast((e as Error).message, 'err');
    } finally {
      setAlternativesBusy(false);
    }
  };

  const closedKind: ClosedKind | null = alternatives
    ? 'extra'
    : recap === 'run'
      ? 'recap'
      : remed
        ? 'remed'
        : warmup === 'run'
          ? 'warmup'
          : phase === 'prove'
            ? 'prove'
            : phase === 'predict'
              ? 'predict'
              : phase === 'done' && !!cur && cur.explained !== 1
                ? 'explain'
                : null;
  const navLocked = phase === 'prove' || warmup === 'run' || recap === 'run' || !!remed || !!alternatives || alternativesBusy;
  const onPeekClosed = () => {
    if (closedKind === 'extra') setAlternatives(null);
    else if (closedKind === 'prove') void peekAbandonRun();
    else if (closedKind === 'predict') {
      if (cur) markPredicted(cur.page);
      setPhase('read');
    } else if (closedKind === 'remed') {
      setRemed(null);
      setPhase('done');
    } else if (closedKind === 'warmup') setWarmup('done');
    else if (closedKind === 'recap') setRecap('idle');
  };

  const renderRight = () => {
    if (alternativesBusy)
      return (
        <div role="status" className="rise text-sm text-muted">
          Making alternate questions for this page…
        </div>
      );
    if (alternatives)
      return (
        <QuizRunner
          recallFirst
          deckId={deckId}
          title={t('title.alternate.practice')}
          questions={alternatives}
          runContext="walk-extra"
          afterSubmit={() => void reload()}
          onDone={(r) => {
            setAlternativeResult({ correct: r.correct, total: r.total });
            setAlternatives(null);
          }}
          onExit={() => setAlternatives(null)}
        />
      );
    if (fillProgress) return <FillProgressScreen progress={fillProgress} onStop={() => (fillCancelRef.current = true)} />;
    if (warmup === 'intro') return <WarmupIntroScreen onStart={() => setWarmup('run')} onSkip={() => setWarmup('done')} />;
    if (warmup === 'run')
      return (
        <QuizRunner recallFirst deckId={deckId} title={t('title.warm.up')} questions={warmupPool} afterSubmit={() => void reload()} onDone={() => setWarmup('done')} onExit={() => setWarmup('done')} />
      );
    if (recap === 'run')
      return (
        <QuizRunner
          key={synthRunId ?? 'synthesis'}
          recallFirst
          runContext={synthRunId ? `walk-synth:${materialId}:${synthRunId}` : undefined}
          deckId={deckId}
          title={t('title.synthesis')}
          questions={synthQuestions}
          afterSubmit={() => void reload()}
          onDone={async (r) => {
            try {
              const fin = await api<{
                correct: number;
                total: number;
                wrongIds: number[];
                weakPages: number[];
                perPage: { page: number; correct: number; total: number; downgraded: boolean }[];
              }>(`/decks/${deckId}/walk/${materialId}/synthesis`, { body: { action: 'finish', runId: synthRunId, questionIds: synthQuestions.map((q) => q.id) } });
              setRecapResult(fin);
              setRemediation(fin.wrongIds.length ? { runId: synthRunId ?? r.runId ?? '', questionIds: fin.wrongIds } : null);
              setRecap('done');
              void refreshWalk().catch(() => undefined);
            } catch (e) {
              toast((e as Error).message, 'err');
              setRecap('idle');
            }
          }}
          onExit={() => setRecap('idle')}
        />
      );
    if (recap === 'done' && recapResult) return <RecapResultScreen result={recapResult} onBack={() => setRecap('idle')} onGoToPage={(pg) => goToPage(pages.findIndex((p) => p.page === pg))} />;

    if (remed) {
      const remedQs = remed.ids.map((id) => data.questions.find((q) => q.id === id)).filter((q): q is WalkQ => !!q);
      const remedPage = remedQs[0]?.source_page ?? cur?.page ?? 1;
      return (
        <QuizRunner
          key={`remed-${remediation?.runId ?? 'x'}-${remed.ids.join(',')}`}
          recallFirst
          runContext={remediation ? `walk-remed:${materialId}:${remediation.runId}:${remedPage}` : undefined}
          deckId={deckId}
          title={`Page ${remedPage} — retry`}
          questions={remedQs}
          afterSubmit={() => void reload()}
          onDone={() => {
            setRemediation((prev) => (prev ? { ...prev, questionIds: prev.questionIds.filter((id) => !remed.ids.includes(id)) } : prev));
            setRemed(null);
            setPhase('done');
            toast(t('toast.missed.questions.retried.that.page.is.closed.out'));
          }}
          onExit={() => {
            setRemed(null);
            setPhase('done');
          }}
        />
      );
    }

    if (phase === 'predict' && curQuestions.length > 0)
      return (
        <PredictCard
          onReport={reportPredictQuestion}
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
          recallFirst
          voidRef={runnerVoidRef}
          onRunId={(id) => {
            activeRunRef.current = id;
            runnerVoidRef.current = false;
          }}
          onReport={reportWalkQuestion}
          deckId={deckId}
          title={`Page ${cur.page}`}
          questions={curQuestions}
          materialId={materialId}
          page={cur.page}
          initialRun={redoNonce === 0 ? cur.run_state : null}
          onSnapshot={savePartial}
          afterSubmit={() => void reload()}
          onDone={finishPage}
          onExit={async (snapshot) => {
            if (snapshot) {
              const ok = await savePartial(snapshot);
              if (!ok) return;
            }
            setRedoNonce(0);
            setPhase('read');
          }}
        />
      );

    if (phase === 'done')
      return (
        <DoneScreen
          cur={cur}
          questions={data.questions}
          remediation={remediation}
          alternativeResult={alternativeResult}
          alternativesBusy={alternativesBusy}
          synthEligible={synthEligible}
          current={current}
          pagesLength={pages.length}
          onStartAlternatives={() => void startAlternatives()}
          onRedo={() => {
            runnerVoidRef.current = false;
            setRedoNonce((n) => n + 1);
            setPhase('prove');
          }}
          onNextPage={() => goToPage(current + 1)}
          onStartSynthesis={() => void startSynthesis()}
          onExplained={() => void saveExplained(cur.page)}
          onNotYet={() => {
            setPhase('read');
            leftRef.current?.scrollTo({ top: 0, behavior: 'smooth' });
          }}
          onRetryMissed={(ids) => setRemed({ ids })}
        />
      );

    return (
      <ReadScreen
        cur={cur}
        curQuestions={curQuestions}
        pages={pages}
        genBusyPage={genBusyPage}
        fillProgress={fillProgress}
        progressBusy={progressBusy}
        onMakeQuestions={() => void makeQuestionsForPage(cur.page)}
        onFillAll={() => void fillMissingPages()}
        onMarkRead={() =>
          void (async () => {
            if (await markPageRead(cur.page)) setPhase('done');
          })()
        }
        onStartProve={() => {
          runnerVoidRef.current = false;
          setPhase('prove');
        }}
      />
    );
  };

  return (
    <div className="relative flex h-full min-h-0 flex-col">
      {chromeOpen && (
        <WalkthroughHeader
          deckId={deckId}
          materialName={data.material.name}
          pages={pages}
          current={current}
          pageJump={pageJump}
          onPageJumpChange={setPageJump}
          onCommitPageJump={commitPageJump}
          navLocked={navLocked}
          runLocked={phase === 'prove' || warmup === 'run' || recap === 'run' || !!remed}
          progressBusy={progressBusy}
          synthEligible={synthEligible}
          onGoToPage={goToPage}
          onAttention={goToNextAttention}
          onToggleChrome={toggleChrome}
          onReset={() => void resetWalk()}
          onSynthesis={() => void startSynthesis()}
        />
      )}
      {!chromeOpen && (
        <button
          type="button"
          onClick={toggleChrome}
          aria-label={t('aria.show.controls.h')}
          title={t('title.show.controls.h')}
          className="absolute left-3 top-2 z-20 flex items-center gap-1 rounded-full bg-surface/85 py-1 pl-2 pr-3 text-[11.5px] font-medium text-muted opacity-100 shadow-md md:opacity-0 ring-1 ring-line backdrop-blur transition-opacity duration-200 hover:opacity-100 focus-visible:opacity-100"
        >
          <ChevronsDown className="size-3.5" strokeWidth={2} aria-hidden /> Controls
        </button>
      )}

      <WalkthroughPlanner
        pages={pages}
        current={current}
        goal={visitGoal}
        worked={workedPages.length}
        locked={navLocked}
        onGoal={setVisitGoal}
        onReset={() => setWorkedPages([])}
        onJump={goToPage}
        onWeak={goToWeakPage}
        onResetWalk={() => void resetWalk()}
      />
      <div className="flex shrink-0 border-b border-line bg-surface px-4 md:hidden" role="group" aria-label={t('aria.walkthrough.view')}>
        <button
          type="button"
          aria-pressed={mobilePane === 'page'}
          onClick={() => setMobilePane('page')}
          className={`flex-1 border-b-2 px-3 py-3 text-sm font-medium ${mobilePane === 'page' ? 'border-ink text-ink' : 'border-transparent text-muted'}`}
        >
          Page {cur?.page ?? ''}
          {closedKind ? ' (closed)' : ''}
        </button>
        <button
          type="button"
          aria-pressed={mobilePane === 'work'}
          onClick={() => setMobilePane('work')}
          className={`flex-1 border-b-2 px-3 py-3 text-sm font-medium ${mobilePane === 'work' ? 'border-ink text-ink' : 'border-transparent text-muted'}`}
        >
          Questions & progress
        </button>
      </div>

      {/* One shared workflow: a switcher on phones and a split view on wider screens. */}
      <div className="flex min-h-0 flex-1 flex-col">
        <div className="flex min-h-0 flex-1 flex-col md:grid md:grid-cols-[minmax(0,7fr)_minmax(290px,4fr)] xl:grid-cols-[minmax(0,7fr)_minmax(360px,5fr)]">
          {/* left: the page */}
          <WalkthroughPagePane
            mobilePane={mobilePane}
            deckId={deckId}
            materialId={materialId}
            material={data.material}
            cur={cur}
            pageTexts={pageTexts}
            textsLoaded={textsLoaded}
            closedKind={closedKind}
            onPeekClosed={onPeekClosed}
            pdfFailed={pdfFailed}
            onPdfError={onPdfError}
            onPdfRestored={() => setPdfFailed(false)}
            pdfZoom={pdfZoom}
            setPdfZoom={setPdfZoom}
            fitPage={fitPage}
            toggleFitPage={toggleFitPage}
            onFitWidth={() => {
              setFitPage(false);
              setPdfZoom(1);
            }}
            textSizeIdx={textSizeIdx}
            stepReading={stepReading}
            current={current}
            pagesLength={pages.length}
            onNextPage={() => goToPage(current + 1)}
            scrollRef={leftRef}
          />

          {/* right: the work */}
          <aside
            className={`min-h-0 flex-1 overflow-y-auto bg-surface/40 px-4 py-5 md:block md:border-l md:border-line md:px-5 xl:px-8 ${mobilePane === 'work' ? 'block' : 'hidden'}`}
            aria-label={t('aria.questions')}
          >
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
