import { useEffect, useRef, useState } from 'react';
import { Sparkles } from 'lucide-react';
import { api, type Response, type Reveal } from '../../api';
import { Button, useToast } from '../../components/ui';
import { QuestionView, isAnswered } from '../../components/QuestionView';
import { Rich } from '../../components/Rich';
import { RecallScoringNotice } from './WalkthroughSummary';
import type { WalkQ, WalkRunState } from './walkTypes';
import { t } from '../../i18n';

/** The closed-book question runner: recall gate, grading, keyboard flow and resumable run snapshots. */

// ---------------------------------------------------------------- quiz runner
export function QuizRunner({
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
  const recallActive = !!q && recallFirst && q.type !== 'short' && q.type !== 'recall' && !recallDone && !reveal;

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
    // recallDone must be listed: without it the listener keeps seeing recallActive=true after
    // "Show the choices" and swallows every key until the next mouse click.
    // eslint-disable-next-line react-hooks/exhaustive-deps -- check/advance close over runner state by design
  }, [q, reveal, response, idx, recallDone]);

  if (!q) return null;
  const pctDone = Math.round((idx / questions.length) * 100);

  return (
    <div>
      <div className="flex items-center gap-3">
        <span className="eyebrow">{title}</span>
        <span className="num text-[12px] text-muted">
          {idx + 1} {t('tt.of')} {questions.length}
        </span>
        <span className="h-1.5 w-24 overflow-hidden rounded-full bg-line" role="progressbar" aria-label={t('aria.questions.answered')} aria-valuemin={0} aria-valuemax={100} aria-valuenow={pctDone}>
          <span className="block h-full rounded-full bg-mark-strong transition-[width] duration-500" style={{ width: `${pctDone}%` }} />
        </span>
        <button type="button" onClick={exit} className="ml-auto text-[12.5px] font-medium text-muted underline decoration-line underline-offset-2 transition hover:text-ink">
          {t('wk.exit')}
        </button>
      </div>
      <div key={q.id} className="rise mt-4">
        {recallActive ? (
          <div>
            <p className="flex items-center gap-2 text-[12px] font-semibold uppercase tracking-[0.09em] text-mark-strong">
              <Sparkles className="size-4" strokeWidth={2} aria-hidden /> {t('wk.fromMemoryFirst')}
            </p>
            <h2 className="mt-3 font-serif text-[25px] font-[430] leading-[1.3] tracking-[-0.01em] text-ink md:text-[27px]">
              <Rich text={q.stem} />
            </h2>
            <p className="mt-2 text-[13.5px] text-muted">{t('wk.sayAnswer')}</p>
            <RecallScoringNotice />
            <textarea
              data-recall
              value={recall}
              onChange={(e) => changeRecall(e.target.value)}
              rows={3}
              placeholder={t('ph.write.what.you.remember')}
              aria-label={t('aria.your.answer.from.memory')}
              className="input mt-4 resize-y text-[15px] leading-relaxed"
            />
            <div className="mt-3 flex flex-wrap items-center gap-3">
              <Button variant="primary" size="lg" disabled={recall.trim().length < 3} onClick={proceedFromRecall}>
                {t('wk.showChoices')}
              </Button>
              <button type="button" onClick={proceedFromRecall} className="text-[12.5px] font-medium text-muted underline decoration-line underline-offset-2 transition hover:text-ink">
                {t('wk.dontKnowChoices')}
              </button>
            </div>
          </div>
        ) : (
          <>
            <QuestionView q={q} deckId={deckId} response={response} onChange={changeResponse} reveal={reveal} animate />
            {reveal && recallFirst && q.type !== 'short' && q.type !== 'recall' && recall.trim() && (
              <p className="mt-3 text-[13px] text-muted">
                {t('wk.ungradedRecall')} <span className="text-ink-2">“{recall}”</span>
              </p>
            )}
          </>
        )}
      </div>
      {onReport && q && (
        <div className="mt-3">
          <button type="button" onClick={() => onReport(q)} className="text-[12px] font-medium text-faint underline decoration-line underline-offset-2 transition hover:text-ink">
            {t('wk.reportQ')}
          </button>
        </div>
      )}
      {!recallActive && (
        <div className="mt-5 flex flex-wrap items-center gap-2">
          {!reveal ? (
            <Button variant="primary" size="lg" disabled={!isAnswered(q, response)} loading={busy} onClick={() => void check()}>
              {t('pr.checkAnswer')}{' '}
              <span aria-hidden className="kbd ml-1 border-on-ink/25 bg-on-ink/10 text-on-ink/70 shadow-none">
                ↵
              </span>
            </Button>
          ) : (
            <Button variant="primary" size="lg" onClick={advance} loading={busy}>
              {idx + 1 < questions.length ? t('pr.nextQuestion') : t('wk.finish')}{' '}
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
