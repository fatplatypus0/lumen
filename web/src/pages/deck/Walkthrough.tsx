import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { ArrowLeft, ArrowRight, Check, ChevronLeft, ChevronRight, ChevronsDown, ChevronsUp, EyeOff, Maximize, Minus, Plus, RotateCcw, Shuffle, SkipForward, Sparkles } from 'lucide-react';
import { api, fileIsMissing, pickFile, restoreOriginalFile, type Question, type Response, type Reveal } from '../../api';
import { paths } from '../../paths';
import { Button, Loading, ask, askText, btn, useToast } from '../../components/ui';
import { QuestionView, isAnswered } from '../../components/QuestionView';
import { Rich } from '../../components/Rich';
import { PdfPageView } from '../../components/PdfPage';
import { useDeck } from './DeckLayout';
import { useTitle } from '../../title';
import { RecallScoringNotice, WalkPageCheckResult } from './WalkthroughSummary';
import { WalkthroughPlanner } from './WalkthroughPlanner';
import { nextWeakPageIndex } from './walkPlanning';

/**
 * Walkthrough: guided page-by-page reading, with a desktop split view and
 * a mobile page/questions switcher. Built on the science of retrieval
 * practice: predict (guess before reading) → read → prove (answer with the page closed)
 * → honest per-page ticks, synthesis runs that expose weak pages, and warm-up recalls. A page only counts as
 * verified once its questions have been answered; reading alone leaves it pale.
 */
type WalkState = 'visited' | 'verified' | 'shaky';
interface WalkRunState {
  runId: string;
  page: number;
  questionIds: number[];
  idx: number;
  response: Response | null;
  reveal: Reveal | null;
  correctIds: number[];
  wrongIds: number[];
  recall?: string | null;
  recallDone?: boolean;
  updatedAt?: string;
}
interface WalkPage {
  page: number;
  questions: number;
  state: WalkState | null;
  correct: number;
  total: number;
  explained: number;
  proved_at: string | null;
  last_attempt_at: string | null;
  next_recheck_at: string | null;
  proof_fresh: boolean;
  gen_tries: number;
  gen_last_at: string | null;
  gen_last_note: string | null;
  text_chars: number;
  target_questions: number;
  coverage: 'covered' | 'few' | 'none' | 'low_text';
  complete: boolean;
  read_only: boolean;
  in_progress: boolean;
  run_state: WalkRunState | null;
}
type WalkQ = Question & { source_page: number | null };
interface WalkData {
  material: { id: number; name: string; kind: string; file_name: string | null; page_count: number | null; page_from: number | null; page_to: number | null; status: string };
  pages: WalkPage[];
  questions: WalkQ[];
}
type Phase = 'predict' | 'read' | 'prove' | 'done';

const TEXT_SIZES = [15, 16, 17, 18, 20];
const STATE_LABEL: Record<WalkState, string> = { visited: 'read, not checked yet', verified: 'page check passed', shaky: 'check not passed — revisit advised' };
const pageComplete = (p: WalkPage) => p.complete ?? (p.read_only ? p.state === 'visited' || p.state === 'verified' : p.state === 'verified' && p.proof_fresh !== false);
const pageNeedsQuestions = (p: WalkPage) => p.coverage === 'none' || p.coverage === 'few';
const pageStateLabel = (p: WalkPage) => {
  if (p.run_state) return `questions in progress — ${p.run_state.correctIds.length + p.run_state.wrongIds.length} of ${p.questions} answered`;
  if (p.read_only) return p.state ? 'marked read — not tested (no questions)' : 'not visited yet — no questions';
  const base = p.state === 'verified' && p.proof_fresh === false ? 'check passed earlier — recheck due' : p.state ? STATE_LABEL[p.state] : 'not visited yet';
  const score = p.total > 0 && (p.state === 'verified' || p.state === 'shaky') ? ` — last score ${p.correct}/${p.total}` : '';
  const coverage = p.coverage === 'few' ? ` — ${p.questions} of ${p.target_questions} suggested questions` : p.coverage === 'low_text' ? ' — little readable text; coverage unknown' : '';
  const recheck = p.state === 'verified' && p.proof_fresh !== false && p.next_recheck_at ? ` — next recheck ${dateLabel(p.next_recheck_at)}` : '';
  return `${base}${score}${coverage}${recheck}`;
};
const dateLabel = (iso: string | null) => {
  if (!iso) return '';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
};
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
  const passedCount = pages.filter((p) => !p.read_only && p.state === 'verified' && p.proof_fresh !== false).length;
  const recheckDueCount = pages.filter((p) => !p.read_only && p.state === 'verified' && p.proof_fresh === false).length;
  const readCompleteCount = pages.filter((p) => p.read_only && pageComplete(p)).length;
  const shakyCount = pages.filter((p) => !p.read_only && p.state === 'shaky').length;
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
          toast('Couldn’t save where you stopped. Stay on this page and try Exit again.', 'err');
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
    if (fillCancelRef.current) toast('Stopped — run it again any time to fill the rest.', 'err');
    else if (made > 0) toast(`Questions made for ${made} page${made === 1 ? '' : 's'}${failed ? ` · ${failed} could not be filled` : ''}`);
    else toast('No new questions could be made. Try again in a bit.', 'err');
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
      setSynthRunId(null);
      setSynthQuestions([]);
      setRemediation(null);
      setRemed(null);
      setData((d) => {
        if (d?.pages[0]) setPhase(initialPhase({ ...d.pages[0], state: null, run_state: null, complete: false }));
        return d;
      });
      toast('Walk reset');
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
      toast('Nothing waiting — page checks are current and pages without questions are marked read.');
      return;
    }
    if (next === current) {
      toast('This page is the one waiting.');
      return;
    }
    goToPage(next);
  }, [pages, current, goToPage, toast]);

  const goToWeakPage = useCallback(() => {
    const next = nextWeakPageIndex(pages, current);
    if (next < 0) return;
    if (next === current) {
      toast('This page is the one to revisit.');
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

  useEffect(() => {
    setAlternativeResult(null);
  }, [current]);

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
      toast('This run could not be saved. Please answer the page again.', 'err');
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
        toast('That run doesn’t count — you showed the page. Read it again, then answer from memory.');
      } catch (e) {
        toast((e as Error).message, 'err');
      }
    } else {
      toast('Run ended — read the page, then answer from memory.');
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
    toast('Taken out — it won’t appear again.');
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
    toast('Taken out — it won’t appear again.');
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

  const closedKind: 'predict' | 'prove' | 'warmup' | 'recap' | 'remed' | 'extra' | 'explain' | null = alternatives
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
          title="Alternate practice"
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
    if (fillProgress)
      return (
        <div className="rise">
          <div className="eyebrow">Making questions</div>
          <h2 className="mt-2 font-serif text-[24px] font-[450] leading-tight">Filling the missing pages…</h2>
          <p className="mt-2 max-w-md text-[14px] leading-relaxed text-ink-2">
            Page {fillProgress.page} · {fillProgress.done} of {fillProgress.total} done. You can navigate away and run this again later — finished pages are kept.
          </p>
          <div className="mt-4 h-2 max-w-[240px] overflow-hidden rounded-full bg-line" aria-hidden>
            <div className="h-full rounded-full bg-mark-strong transition-[width] duration-500" style={{ width: `${fillProgress.total ? (fillProgress.done / fillProgress.total) * 100 : 0}%` }} />
          </div>
          <Button
            variant="ghost"
            size="sm"
            className="mt-5"
            onClick={() => {
              fillCancelRef.current = true;
            }}
          >
            Stop
          </Button>
        </div>
      );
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
      return <QuizRunner recallFirst deckId={deckId} title="Warm-up" questions={warmupPool} afterSubmit={() => void reload()} onDone={() => setWarmup('done')} onExit={() => setWarmup('done')} />;
    if (recap === 'run')
      return (
        <QuizRunner
          key={synthRunId ?? 'synthesis'}
          recallFirst
          runContext={synthRunId ? `walk-synth:${materialId}:${synthRunId}` : undefined}
          deckId={deckId}
          title="Synthesis"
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
    if (recap === 'done' && recapResult) {
      const pct = recapResult.total ? Math.round((recapResult.correct / recapResult.total) * 100) : 0;
      const weakPages = recapResult.weakPages;
      const markedShaky = recapResult.perPage.filter((p) => p.downgraded).map((p) => p.page);
      return (
        <div className="rise">
          <div className="eyebrow">Synthesis</div>
          <div className="mt-2 flex items-end gap-4">
            <span className="num font-serif text-[52px] font-[400] leading-[0.9] tracking-[-0.02em]">{pct}%</span>
            <p className="pb-1 text-[13.5px] text-ink-2">
              {recapResult.correct} of {recapResult.total} across pages with a passed check.
            </p>
          </div>
          <div className="mt-4 h-2 max-w-[240px] overflow-hidden rounded-full bg-line" aria-hidden>
            <div className={`h-full rounded-full ${meterColor(pct)}`} style={{ width: `${pct}%` }} />
          </div>
          {weakPages.length === 0 ? (
            <p className="mt-6 flex items-center gap-2 text-[13px] font-medium text-good">
              <Check className="size-4 shrink-0" strokeWidth={2} aria-hidden /> Everything held together — no page dropped.
            </p>
          ) : (
            <div className="mt-6">
              <p className="text-[13px] font-medium text-ink-2">
                {markedShaky.length > 0
                  ? 'Pages that didn’t hold together — they’re marked shaky. Re-read and check them again; the missed questions will be waiting to retry:'
                  : 'Pages that need another look:'}
              </p>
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
            toast('Missed questions retried — that page is closed out.');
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

    if (phase === 'done') {
      const missedHere = remediation && cur.state === 'verified' ? remediation.questionIds.filter((id) => data.questions.find((q) => q.id === id)?.source_page === cur.page) : [];
      const hasNext = current < pages.length - 1;
      return (
        <div className="rise">
          <div className="eyebrow outline-none" tabIndex={-1} data-done-heading>
            Page {cur.page}
          </div>
          {!cur.read_only && cur.total > 0 ? (
            <>
              <WalkPageCheckResult correct={cur.correct} total={cur.total} passed={cur.state === 'verified'} questions={cur.questions} targetQuestions={cur.target_questions} coverage={cur.coverage} />
              {cur.proved_at && <p className="mt-2 text-[12.5px] text-faint">Last passed {dateLabel(cur.proved_at)}</p>}
              {cur.state === 'verified' && cur.next_recheck_at && (
                <p className="mt-1 text-[12.5px] text-faint">Next recheck due {dateLabel(cur.next_recheck_at)} — passing it keeps the tick and pushes the date out</p>
              )}
            </>
          ) : (
            <p className="mt-2 font-serif text-[22px] leading-tight">Read-only — this page has no active questions and is not currently tested.</p>
          )}

          <ExplainBack
            key={cur.page}
            page={cur.page}
            explained={cur.explained === 1}
            onExplained={() => void saveExplained(cur.page)}
            onNotYet={() => {
              setPhase('read');
              leftRef.current?.scrollTo({ top: 0, behavior: 'smooth' });
            }}
          />

          {missedHere.length > 0 && (
            <div className="mt-5 rounded-xl border border-line bg-surface px-4 py-3.5">
              <p className="text-[13.5px] leading-relaxed text-ink-2">
                You missed {missedHere.length} synthesis question{missedHere.length === 1 ? '' : 's'} from this page. Now that its check is passed again, retry{' '}
                {missedHere.length === 1 ? 'it' : 'them'} from memory to close the loop.
              </p>
              <Button variant="secondary" size="sm" className="mt-3" onClick={() => setRemed({ ids: missedHere })}>
                Retry the missed questions
              </Button>
            </div>
          )}

          {!cur.read_only && cur.total > 0 && (
            <p className="mt-4 text-[13px] text-muted">Try different source-matched questions for extra practice. They may test similar ideas, and do not change your page check.</p>
          )}
          {alternativeResult && (
            <p className="mt-4 text-[13px] text-ink-2">
              Alternate practice: {alternativeResult.correct} of {alternativeResult.total} correct. This did not change your page check.
            </p>
          )}
          <div className="mt-6 flex flex-wrap items-center gap-2">
            {!cur.read_only && cur.total > 0 && (
              <Button variant="secondary" size="lg" loading={alternativesBusy} onClick={() => void startAlternatives()}>
                Try different questions
              </Button>
            )}
            {!cur.read_only && cur.total > 0 && (
              <Button
                variant="ghost"
                size="lg"
                onClick={() => {
                  runnerVoidRef.current = false;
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
              synthEligible && (
                <Button variant="primary" size="lg" onClick={() => void startSynthesis()}>
                  Finish with a synthesis run <ArrowRight className="size-4" strokeWidth={2} aria-hidden />
                </Button>
              )
            )}
          </div>
        </div>
      );
    }

    // read phase
    const recheckDueHere = cur.state === 'verified' && cur.proof_fresh === false;
    const checkedHere = cur.run_state ? cur.run_state.correctIds.length + cur.run_state.wrongIds.length : 0;
    const missingCount = pages.filter(pageNeedsQuestions).length;
    return (
      <div className="rise">
        <h2 className="font-serif text-[24px] font-[450] leading-tight">
          {cur.run_state ? 'Pick up where you left off' : recheckDueHere ? 'Time to recheck this page' : curQuestions.length > 0 ? 'Read the page, then check it' : 'Just this page to read'}
        </h2>
        <p className="mt-2 max-w-md text-[14px] leading-relaxed text-ink-2">
          {cur.run_state
            ? `You answered ${checkedHere} of ${curQuestions.length} questions on this page. Continue the same run, or reread first.`
            : recheckDueHere
              ? `You passed this page’s check${cur.proved_at ? ` on ${dateLabel(cur.proved_at)}` : ''}. Memory fades with time, so its tick now needs a fresh closed-book run to stay green — you can skim the page first if you like.`
              : curQuestions.length > 0
                ? `${curQuestions.length} question${curQuestions.length === 1 ? '' : 's'} waiting on the right. Answer at least 70% correctly to pass this check. The page closes while you answer; choices may still help you recognize an answer. Questions may not cover every idea.`
                : cur.coverage === 'low_text'
                  ? 'This page has almost no readable text, so questions cannot be made from it yet. You can mark it read, but it will remain untested.'
                  : 'No questions were made from this page yet. You can mark it read, but it will remain untested.'}
        </p>
        {pageNeedsQuestions(cur) && cur.coverage !== 'low_text' && (
          <div className="mt-4 rounded-xl border border-line bg-surface px-4 py-3.5">
            <p className="text-[13.5px] leading-relaxed text-ink-2">
              This page needs questions ({cur.questions} of {cur.target_questions}).
              {missingCount > 1 ? ` ${missingCount} pages in this source need questions.` : ''}
            </p>
            {cur.gen_tries > 0 && cur.gen_last_note && (
              <p className="mt-2 text-[12.5px] leading-relaxed text-faint">
                Tried to make questions {cur.gen_tries}× — last time: {cur.gen_last_note}
                {cur.gen_tries >= 3 && (cur.questions > 0 ? ' This page seems hard to generate from.' : ' This page may be mostly figures or tables — you can mark it read, but it remains untested.')}
              </p>
            )}
            <div className="mt-3 flex flex-wrap gap-2">
              <Button variant="secondary" size="sm" loading={genBusyPage === cur.page} disabled={fillProgress != null} onClick={() => void makeQuestionsForPage(cur.page)}>
                Make questions for this page
              </Button>
              {missingCount > 1 && (
                <Button variant="ghost" size="sm" disabled={genBusyPage != null} onClick={() => void fillMissingPages()}>
                  Make questions for all missing pages ({missingCount})
                </Button>
              )}
            </div>
          </div>
        )}
        {curQuestions.length > 0 ? (
          <Button
            variant="primary"
            size="lg"
            className="mt-5"
            onClick={() => {
              runnerVoidRef.current = false;
              setPhase('prove');
            }}
          >
            {cur.run_state ? 'Continue questions' : recheckDueHere ? 'Recheck this page' : 'Start questions'}
          </Button>
        ) : (
          <Button
            variant="primary"
            size="lg"
            className="mt-5"
            loading={progressBusy}
            disabled={genBusyPage === cur.page}
            onClick={() =>
              void (async () => {
                if (await markPageRead(cur.page)) setPhase('done');
              })()
            }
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
            {pages.length > 0 && (
              <span className="num hidden items-center gap-1 text-[12.5px] text-muted sm:flex">
                Page
                <input
                  value={pageJump}
                  disabled={navLocked}
                  onChange={(e) => setPageJump(e.target.value.replace(/[^\d]/g, '').slice(0, 4))}
                  onFocus={(e) => e.currentTarget.select()}
                  onBlur={() => commitPageJump(pageJump)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      commitPageJump(pageJump);
                      e.currentTarget.blur();
                    }
                  }}
                  inputMode="numeric"
                  aria-label="Go to page"
                  title="Type a page number and press Enter"
                  className="w-10 rounded-md bg-sunk px-1 py-0.5 text-center text-[12.5px] text-ink outline-none ring-line transition focus:ring-1 disabled:opacity-40"
                />
                of {pages.length}
              </span>
            )}
            <span
              className="hidden items-center gap-1 text-[12.5px] text-muted md:flex"
              title={`${passedCount} current passed checks · ${readCompleteCount} marked read without questions · ${recheckDueCount} due for recheck · ${shakyCount} need another try`}
            >
              <Check className="size-3.5 text-good" strokeWidth={2.5} aria-hidden />
              <span className="num">
                {passedCount}/{pages.length} passed · {readCompleteCount} read only
              </span>
            </span>
            <div className="flex items-center gap-1">
              <button
                type="button"
                disabled={current <= 0 || navLocked}
                onClick={() => goToPage(current - 1)}
                aria-label="Previous page"
                className="rounded-md p-1.5 text-muted transition hover:bg-sunk hover:text-ink disabled:pointer-events-none disabled:opacity-30"
              >
                <ChevronLeft className="size-4" strokeWidth={2} aria-hidden />
              </button>
              <button
                type="button"
                disabled={current >= pages.length - 1 || navLocked}
                onClick={() => goToPage(current + 1)}
                aria-label="Next page"
                className="rounded-md p-1.5 text-muted transition hover:bg-sunk hover:text-ink disabled:pointer-events-none disabled:opacity-30"
              >
                <ChevronRight className="size-4" strokeWidth={2} aria-hidden />
              </button>
            </div>
            <button
              type="button"
              disabled={navLocked}
              onClick={goToNextAttention}
              aria-label="Next page that needs attention (N)"
              title="Next page that needs attention (N)"
              className="rounded-md p-1.5 text-muted transition hover:bg-sunk hover:text-ink disabled:pointer-events-none disabled:opacity-30"
            >
              <SkipForward className="size-4" strokeWidth={2} aria-hidden />
            </button>
            <button
              type="button"
              onClick={toggleChrome}
              aria-label="Hide controls for more reading space (H)"
              title="Hide controls — more room for the page (H)"
              className="hidden rounded-md p-1.5 text-muted transition hover:bg-sunk hover:text-ink md:block"
            >
              <ChevronsUp className="size-4" strokeWidth={2} aria-hidden />
            </button>
            <button
              type="button"
              disabled={phase === 'prove' || warmup === 'run' || recap === 'run' || !!remed || progressBusy}
              onClick={() => void resetWalk()}
              aria-label="Reset this walk"
              title="Reset this walk"
              className="hidden rounded-md p-1.5 text-muted transition hover:bg-sunk hover:text-ink disabled:pointer-events-none disabled:opacity-30 md:block"
            >
              <RotateCcw className="size-4" strokeWidth={2} aria-hidden />
            </button>
            <button
              type="button"
              disabled={!synthEligible || navLocked}
              onClick={() => void startSynthesis()}
              aria-label="Start synthesis"
              title={synthEligible ? 'Mixed questions from pages with a passed check — weak pages get marked for another look' : 'Pass a few page checks first'}
              className="flex h-8 items-center gap-1.5 rounded-full px-1 text-[12.5px] font-medium text-muted transition hover:bg-sunk hover:text-ink disabled:pointer-events-none disabled:opacity-40 md:px-3"
            >
              <Shuffle className="size-4 md:size-3.5" strokeWidth={2} aria-hidden /> <span className="hidden md:inline">Synthesis</span>
            </button>
          </div>

          {/* page progress: one slim, state-colored segment per page */}
          <div role="group" aria-label="Pages" className="hidden shrink-0 items-center gap-[3px] border-b border-line px-4 pb-2.5 pt-0.5 md:px-5 md:flex">
            {pages.map((p, i) => (
              <button
                key={p.page}
                type="button"
                disabled={navLocked}
                onClick={() => goToPage(i)}
                title={`Page ${p.page} — ${pageStateLabel(p)}`}
                aria-label={`Page ${p.page}, ${pageStateLabel(p)}`}
                aria-current={i === current || undefined}
                className={`flex-1 rounded-full transition-all duration-300 ${i === current ? 'h-2.5 opacity-100' : 'h-1.5 opacity-60 hover:opacity-100'} ${
                  p.state === 'verified' && !p.read_only && p.proof_fresh !== false
                    ? 'bg-good'
                    : p.state === 'verified' && !p.read_only
                      ? 'bg-mark-strong'
                      : pageComplete(p)
                        ? 'bg-good/50'
                        : p.state === 'shaky'
                          ? 'bg-bad'
                          : p.run_state || p.state === 'visited'
                            ? 'bg-mark-strong'
                            : 'bg-line'
                }`}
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
      <div className="flex shrink-0 border-b border-line bg-surface px-4 md:hidden" role="group" aria-label="Walkthrough view">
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
          <div className={`relative min-h-0 flex-1 md:block ${mobilePane === 'page' ? 'block' : 'hidden'}`}>
            <section key={cur?.page ?? 'none'} ref={leftRef} className="h-full min-h-0 overflow-y-auto bg-paper px-6 py-6 xl:px-10" aria-label={`Page ${cur?.page ?? ''}`}>
              {cur &&
                (closedKind ? (
                  <ClosedBookPanel kind={closedKind} page={cur.page} onPeek={closedKind === 'explain' ? undefined : onPeekClosed} />
                ) : pdfMode ? (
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
                      <div className="mt-4 whitespace-pre-wrap font-serif leading-[1.8] text-ink-2" style={{ fontSize: TEXT_SIZES[textSizeIdx] }}>
                        {leftText ?? 'Loading page…'}
                      </div>
                    )}
                  </div>
                ))}
              {cur && !closedKind && current < pages.length - 1 && (
                <div className="mx-auto mt-5 max-w-[68ch] text-center">
                  <button type="button" onClick={() => goToPage(current + 1)} className="text-[13px] font-medium text-muted underline decoration-line underline-offset-4 transition hover:text-ink">
                    Next page →
                  </button>
                </div>
              )}
            </section>
            {!pdfMode && cur && !closedKind && (
              <div className="absolute right-3 top-3 z-10 flex items-center gap-0.5 rounded-full bg-surface/95 py-0.5 pl-1 pr-2 text-muted opacity-100 shadow-md md:opacity-0 ring-1 ring-line backdrop-blur transition-opacity duration-200 hover:opacity-100 focus-within:opacity-100">
                <button
                  type="button"
                  aria-label="Smaller text"
                  title="Smaller text (-)"
                  disabled={textSizeIdx <= 0}
                  onClick={() => stepReading(-1)}
                  className="rounded-full p-1 transition hover:bg-sunk hover:text-ink disabled:opacity-35"
                >
                  <Minus className="size-3.5" strokeWidth={2} aria-hidden />
                </button>
                <span className="num w-10 text-center text-[11px]">{Math.round((TEXT_SIZES[textSizeIdx] / 16) * 100)}%</span>
                <button
                  type="button"
                  aria-label="Larger text"
                  title="Larger text (+)"
                  disabled={textSizeIdx >= TEXT_SIZES.length - 1}
                  onClick={() => stepReading(1)}
                  className="rounded-full p-1 transition hover:bg-sunk hover:text-ink disabled:opacity-35"
                >
                  <Plus className="size-3.5" strokeWidth={2} aria-hidden />
                </button>
              </div>
            )}
            {pdfMode && cur && !closedKind && (
              <div className="absolute right-3 top-3 z-10 flex items-center gap-0.5 rounded-full bg-surface/95 py-0.5 pl-3 pr-1 text-muted opacity-100 shadow-md md:opacity-0 ring-1 ring-line backdrop-blur transition-opacity duration-200 hover:opacity-100 focus-within:opacity-100">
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
          <aside
            className={`min-h-0 flex-1 overflow-y-auto bg-surface/40 px-4 py-5 md:block md:border-l md:border-line md:px-5 xl:px-8 ${mobilePane === 'work' ? 'block' : 'hidden'}`}
            aria-label="Questions"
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

type ClosedKind = 'predict' | 'prove' | 'warmup' | 'recap' | 'remed' | 'extra' | 'explain';

/**
 * The left half while the book is shut (predict, prove, warm-up, recap, say-it-back):
 * the page is not rendered at all, so answers can only come from memory. Showing the
 * page is allowed but ends the run — proving only counts when it was closed-book.
 */
function ClosedBookPanel({ kind, page, onPeek }: { kind: ClosedKind; page: number; onPeek?: () => void }) {
  const copy: Record<ClosedKind, { title: string; body: string; peek?: string }> = {
    predict: {
      title: 'Guess first',
      body: 'Try the question on the right from what you already know. A wrong guess is fine — it helps the real answer stick when you read.',
      peek: 'Show the page',
    },
    prove: {
      title: 'Answer from memory',
      body: 'The page stays shut while you answer. Showing it ends this run — you’ll read the page again and start the questions over.',
      peek: 'Show the page — end this run',
    },
    warmup: {
      title: 'From memory',
      body: 'These warm-up questions come from pages you already covered — the page stays shut for them too.',
      peek: 'Show the page — end the warm-up',
    },
    recap: {
      title: 'From memory',
      body: 'Mixed questions from pages with a passed check, answered with the book shut.',
      peek: 'Show the page — end the recap',
    },
    remed: {
      title: 'From memory',
      body: 'Retry the missed questions with the page shut — showing it just ends the retry.',
      peek: 'Show the page — end retry',
    },
    extra: { title: 'From memory', body: 'The page stays shut during alternate practice. This does not change your page check.', peek: 'Show the page — end practice' },
    explain: {
      title: 'Say it back first',
      body: 'Explain this page in your own words while it’s still shut — then the page opens so you can check yourself against it.',
    },
  };
  const c = copy[kind];
  return (
    <div className="flex h-full flex-col items-center justify-center px-8 py-10 text-center">
      <span className="flex size-12 items-center justify-center rounded-full bg-sunk text-muted" aria-hidden>
        <EyeOff className="size-6" strokeWidth={1.5} aria-hidden />
      </span>
      <p className="eyebrow mt-5">{kind === 'warmup' || kind === 'recap' || kind === 'remed' ? 'Book closed' : `Page ${page} closed`}</p>
      <h2 className="mt-2 font-serif text-[24px] font-[450] leading-tight">{c.title}</h2>
      <p className="mt-2 max-w-[420px] text-[14px] leading-relaxed text-ink-2">{c.body}</p>
      {onPeek && c.peek && (
        <button type="button" onClick={onPeek} className="mt-5 text-[12.5px] font-medium text-muted underline decoration-line underline-offset-2 transition hover:text-ink">
          {c.peek}
        </button>
      )}
    </div>
  );
}

function modeState(recap: string, warmup: string): 'walk' | 'warmup' | 'recap' {
  if (recap === 'run' || recap === 'done') return 'recap';
  if (warmup === 'run') return 'warmup';
  return 'walk';
}

/** "Say it back" — self-explanation prompt after proving a page. Self-rated in the MVP. */
function ExplainBack({ page, explained, onExplained, onNotYet }: { page: number; explained: boolean; onExplained: () => void | Promise<unknown>; onNotYet: () => void }) {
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
function PredictCard({ q, deckId, onDone, onReport }: { q: WalkQ; deckId: number; onDone: () => void; onReport?: (q: WalkQ) => void }) {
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
        {onReport && (
          <button type="button" onClick={() => onReport(q)} className="mt-3 text-[12px] font-medium text-faint underline decoration-line underline-offset-2 transition hover:text-ink">
            Report this question
          </button>
        )}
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
  materialId,
  page,
  initialRun,
  onSnapshot,
  recallFirst = false,
  runContext,
  onReport,
  voidRef,
  onRunId,
  title,
  afterSubmit,
  onDone,
  onExit,
}: {
  questions: WalkQ[];
  deckId: number;
  materialId?: number;
  /** Closed-book gate: the user says the answer from memory before the choices appear. */
  recallFirst?: boolean;
  /** Explicit attempt context for non-page runs (synthesis, remediation retry). */
  runContext?: string;
  /** Report-and-retire action for the current question (prove runs only). */
  onReport?: (q: WalkQ) => void;
  /** Set by the parent when the page was shown mid-run: this run must not persist. */
  voidRef?: { current: boolean };
  onRunId?: (runId: string) => void;
  page?: number;
  initialRun?: WalkRunState | null;
  onSnapshot?: (snapshot: WalkRunState | null) => Promise<boolean> | boolean | void;
  title: string;
  afterSubmit: () => void;
  onDone: (r: { correct: number; total: number; wrongIds: number[]; runId?: string }) => void;
  onExit?: (snapshot?: WalkRunState | null) => void | Promise<void>;
}) {
  const toast = useToast();
  const persistRun = materialId != null && page != null && typeof onSnapshot === 'function';
  const initial = persistRun && initialRun && initialRun.questionIds.join(',') === questions.map((q) => q.id).join(',') ? initialRun : null;
  const [runId] = useState(() => initial?.runId ?? globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`);
  const [idx, setIdx] = useState(initial?.idx ?? 0);
  const [response, setResponse] = useState<Response | null>(initial?.response ?? null);
  const [reveal, setReveal] = useState<Reveal | null>(initial?.reveal ?? null);
  const [recall, setRecall] = useState(initial?.recall ?? '');
  const [recallDone, setRecallDone] = useState(() => initial?.reveal != null || initial?.recallDone === true);
  const [busy, setBusy] = useState(false);
  const correctRef = useRef(initial?.correctIds.length ?? 0);
  const correctIdsRef = useRef<number[]>(initial?.correctIds ?? []);
  const wrongRef = useRef<number[]>(initial?.wrongIds ?? []);
  const started = useRef(Date.now());
  const finishedRef = useRef(false);
  const snapshotTimerRef = useRef<number | null>(null);
  const latestSnapshotRef = useRef<WalkRunState | null>(null);
  const q = questions[idx];
  const recallActive = !!q && recallFirst && q.type !== 'short' && !recallDone && !reveal;

  // Tell the parent this run's id once, so showing the page can void it server-side.
  useEffect(() => {
    onRunId?.(runId);
    // mount-only by design
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const buildSnapshot = (overrides: Partial<WalkRunState> = {}): WalkRunState | null => {
    if (materialId == null || page == null) return null;
    return {
      runId,
      page,
      questionIds: questions.map((x) => x.id),
      idx: overrides.idx ?? idx,
      response: overrides.response !== undefined ? overrides.response : response,
      reveal: overrides.reveal !== undefined ? overrides.reveal : reveal,
      correctIds: overrides.correctIds ? [...overrides.correctIds] : [...correctIdsRef.current],
      wrongIds: overrides.wrongIds ? [...overrides.wrongIds] : [...wrongRef.current],
      recall: (overrides.recall !== undefined ? overrides.recall : recall) || null,
      recallDone: overrides.recallDone !== undefined ? overrides.recallDone : recallDone,
      updatedAt: new Date().toISOString(),
    };
  };
  latestSnapshotRef.current = buildSnapshot();

  const queueSnapshot = (overrides: Partial<WalkRunState> = {}) => {
    if (!persistRun || finishedRef.current) return;
    if (snapshotTimerRef.current != null) window.clearTimeout(snapshotTimerRef.current);
    snapshotTimerRef.current = window.setTimeout(() => {
      snapshotTimerRef.current = null;
      const snap = buildSnapshot(overrides);
      latestSnapshotRef.current = snap;
      void onSnapshot?.(snap);
    }, 350);
  };

  const changeResponse = (next: Response | null) => {
    setResponse(next);
    queueSnapshot({ response: next });
  };

  const changeRecall = (next: string) => {
    setRecall(next);
    queueSnapshot({ recall: next || null });
  };

  const proceedFromRecall = () => {
    setRecallDone(true);
    queueSnapshot({ recall: recall || null, recallDone: true });
  };

  // Leaving by any route (Exit button, page jump, unmount) keeps the latest snapshot.
  useEffect(
    () => () => {
      if (snapshotTimerRef.current != null) window.clearTimeout(snapshotTimerRef.current);
      if (!finishedRef.current && persistRun && !voidRef?.current) {
        const snap = latestSnapshotRef.current;
        if (snap) void onSnapshot?.(snap);
      }
    },
    // mount-only by design: cleanup uses the latest snapshot ref
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  const advance = () => {
    if (idx + 1 < questions.length) {
      const nextIdx = idx + 1;
      setIdx(nextIdx);
      setResponse(null);
      setReveal(null);
      setRecall('');
      setRecallDone(false);
      started.current = Date.now();
      queueSnapshot({ idx: nextIdx, response: null, reveal: null, recall: null, recallDone: false });
    } else {
      finishedRef.current = true;
      if (snapshotTimerRef.current != null) window.clearTimeout(snapshotTimerRef.current);
      onDone({
        correct: correctRef.current,
        total: questions.length,
        wrongIds: [...wrongRef.current],
        runId: persistRun ? runId : undefined,
      });
    }
  };

  const check = async () => {
    if (!q || reveal || busy || recallActive || !isAnswered(q, response)) return;
    setBusy(true);
    try {
      const context = runContext ?? (materialId != null && page != null ? `walk:${materialId}:${page}:${runId}` : undefined);
      const r = await api<Reveal>(`/questions/${q.id}/submit`, {
        body: { action: 'answer', response, timeMs: Date.now() - started.current, ...(context ? { context } : {}) },
      });
      (document.activeElement as HTMLElement | null)?.blur?.();
      setReveal(r);
      const nextCorrectIds = [...correctIdsRef.current];
      const nextWrongIds = [...wrongRef.current];
      if (r.correct) {
        correctRef.current += 1;
        nextCorrectIds.push(q.id);
      } else {
        nextWrongIds.push(q.id);
      }
      correctIdsRef.current = nextCorrectIds;
      wrongRef.current = nextWrongIds;
      queueSnapshot({ reveal: r, correctIds: nextCorrectIds, wrongIds: nextWrongIds });
      afterSubmit();
    } catch (e) {
      toast((e as Error).message, 'err');
    } finally {
      setBusy(false);
    }
  };

  const exit = () => {
    if (snapshotTimerRef.current != null) window.clearTimeout(snapshotTimerRef.current);
    snapshotTimerRef.current = null;
    const snap = buildSnapshot();
    latestSnapshotRef.current = snap;
    void onExit?.(snap);
  };

  useEffect(() => {
    if (recallActive) setTimeout(() => (document.querySelector('[data-recall]') as HTMLTextAreaElement | null)?.focus(), 50);
    else if (q?.type === 'short' && !reveal) setTimeout(() => (document.querySelector('[data-autofocus]') as HTMLTextAreaElement | null)?.focus(), 50);
  }, [q, reveal, recallActive]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement;
      const typing = ['TEXTAREA', 'INPUT', 'SELECT'].includes(el.tagName);
      if (!q || e.metaKey || e.ctrlKey || e.altKey) return;
      if (recallActive) return;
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
        if (k === 't') changeResponse({ answer: true });
        if (k === 'f') changeResponse({ answer: false });
        return;
      }
      if (i < 0 || i >= (q.options?.length ?? 0)) return;
      if (q.type === 'mc') changeResponse({ choice: i });
      if (q.type === 'multi') {
        const cur = new Set(response?.choices ?? []);
        if (cur.has(i)) cur.delete(i);
        else cur.add(i);
        changeResponse({ choices: [...cur].sort() });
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
        <span className="h-1.5 w-24 overflow-hidden rounded-full bg-line" role="progressbar" aria-label="Questions answered" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pctDone}>
          <span className="block h-full rounded-full bg-mark-strong transition-[width] duration-500" style={{ width: `${pctDone}%` }} />
        </span>
        <button type="button" onClick={exit} className="ml-auto text-[12.5px] font-medium text-muted underline decoration-line underline-offset-2 transition hover:text-ink">
          Exit
        </button>
      </div>
      <div key={q.id} className="rise mt-4">
        {recallActive ? (
          <div>
            <p className="flex items-center gap-2 text-[12px] font-semibold uppercase tracking-[0.09em] text-mark-strong">
              <Sparkles className="size-4" strokeWidth={2} aria-hidden /> From memory first
            </p>
            <h2 className="mt-3 font-serif text-[25px] font-[430] leading-[1.3] tracking-[-0.01em] text-ink md:text-[27px]">
              <Rich text={q.stem} />
            </h2>
            <p className="mt-2 text-[13.5px] text-muted">Say the answer in your own words before you see the choices.</p>
            <RecallScoringNotice />
            <textarea
              data-recall
              value={recall}
              onChange={(e) => changeRecall(e.target.value)}
              rows={3}
              placeholder="Write what you remember…"
              aria-label="Your answer from memory"
              className="input mt-4 resize-y text-[15px] leading-relaxed"
            />
            <div className="mt-3 flex flex-wrap items-center gap-3">
              <Button variant="primary" size="lg" disabled={recall.trim().length < 3} onClick={proceedFromRecall}>
                Show the choices
              </Button>
              <button type="button" onClick={proceedFromRecall} className="text-[12.5px] font-medium text-muted underline decoration-line underline-offset-2 transition hover:text-ink">
                I don’t know — show choices
              </button>
            </div>
          </div>
        ) : (
          <>
            <QuestionView q={q} deckId={deckId} response={response} onChange={changeResponse} reveal={reveal} animate />
            {reveal && recallFirst && q.type !== 'short' && recall.trim() && (
              <p className="mt-3 text-[13px] text-muted">
                Your ungraded recall: <span className="text-ink-2">“{recall}”</span>
              </p>
            )}
          </>
        )}
      </div>
      {onReport && q && (
        <div className="mt-3">
          <button type="button" onClick={() => onReport(q)} className="text-[12px] font-medium text-faint underline decoration-line underline-offset-2 transition hover:text-ink">
            Report this question
          </button>
        </div>
      )}
      {!recallActive && (
        <div className="mt-5 flex flex-wrap items-center gap-2">
          {!reveal ? (
            <Button variant="primary" size="lg" disabled={!isAnswered(q, response)} loading={busy} onClick={() => void check()}>
              Check answer{' '}
              <span aria-hidden className="kbd ml-1 border-on-ink/25 bg-on-ink/10 text-on-ink/70 shadow-none">
                ↵
              </span>
            </Button>
          ) : (
            <Button variant="primary" size="lg" onClick={advance} loading={busy}>
              {idx + 1 < questions.length ? 'Next question' : 'Finish'}{' '}
              <span aria-hidden className="kbd ml-1 border-on-ink/25 bg-on-ink/10 text-on-ink/70 shadow-none">
                ↵
              </span>
            </Button>
          )}
        </div>
      )}
    </div>
  );
}
