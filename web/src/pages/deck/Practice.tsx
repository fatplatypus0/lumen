import { Rich } from '../../components/Rich';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { X, CircleCheck, Crosshair, EyeOff, FileQuestion, Flame, RotateCcw, SlidersHorizontal, Sparkles, Waves, Zap, type LucideIcon } from 'lucide-react';
import { api, isBusy, pct, type Question, type Response, type Reveal } from '../../api';
import { paths } from '../../paths';
import { Button, Empty, Indeterminate, Loading, Select, btn, useToast, askText } from '../../components/ui';
import { QuestionView, isAnswered } from '../../components/QuestionView';
import { useDeck, useScopeOptions } from './DeckLayout';
import { useCountUp } from '../../motion';
import { examInDays, examState } from '../../exam';
import { t as lt, tn, tf } from '../../i18n';

type Mode = 'all' | 'new' | 'mistakes' | 'weak' | 'cram';
type Difficulty = 'mixed' | 'easy' | 'medium' | 'hard';
type FlowInfo = { band: 'easy' | 'medium' | 'hard'; hit: number | null; n: number; step: string; min: number };
type Pool = { total: number; unseen: number; toppingUp: boolean; targets?: string[]; flow?: FlowInfo };

export default function Practice() {
  const { deck, reload } = useDeck();
  const toast = useToast();
  const scope = useScopeOptions();
  const [params, setParams] = useSearchParams();
  const conceptId = Number(params.get('concept')) || 0;
  const materialId = Number(params.get('file')) || 0;
  // ?mode=mistakes etc. lets Overview deep-link straight into "clear your error log"
  const [mode, setMode] = useState<Mode>(() => {
    const m = params.get('mode');
    return m === 'mistakes' || m === 'new' || m === 'weak' || m === 'cram' ? m : 'all';
  });
  const [difficulty, setDifficulty] = useState<Difficulty>('mixed');
  // Flow-state difficulty (opt-in via ?flow=1): the server judges the window straight
  // from the attempt stream — this side only carries the band and the window's opener.
  const flowOn = params.get('flow') === '1';
  const [flowInfo, setFlowInfo] = useState<FlowInfo | null>(null);
  const flowBand = useRef<FlowInfo['band']>('medium');
  const flowSince = useRef<number | null>(null); // attempt id that opened/reset the window
  const lastAttempt = useRef<number | null>(null);
  const [showFilters, setShowFilters] = useState(() => Number(params.get('file')) > 0);

  const [q, setQ] = useState<Question | null>(null);
  const [pool, setPool] = useState<Pool | null>(null);
  const [response, setResponse] = useState<Response | null>(null);
  const [reveal, setReveal] = useState<Reveal | null>(null);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [session, setSession] = useState({ answered: 0, correct: 0, streak: 0 });
  const [summary, setSummary] = useState(false); // end-of-session recap
  const recent = useRef<number[]>([]);
  const lastConcept = useRef<number | null>(null);
  const started = useRef(Date.now());
  const inflight = useRef(false);
  const sessionStart = useRef(Date.now());
  const bestStreak = useRef(0);
  const missedConcepts = useRef(new Map<number, string>()); // concepts answered wrong this session
  useEffect(() => {
    bestStreak.current = Math.max(bestStreak.current, session.streak);
  }, [session.streak]);

  const setParam = (k: string, v: number) => {
    const p = new URLSearchParams(params);
    if (v) p.set(k, String(v));
    else p.delete(k);
    setParams(p, { replace: true });
  };

  const toggleFlow = () => {
    const p = new URLSearchParams(params);
    if (flowOn) {
      p.delete('flow');
      setFlowInfo(null);
      flowBand.current = 'medium';
      flowSince.current = null;
      lastAttempt.current = null;
    } else {
      p.set('flow', '1');
    }
    setParams(p, { replace: true });
  };

  const next = useCallback(async () => {
    setLoading(true);
    try {
      const r = await api<{ question: Question | null; stats: Pool }>(`/decks/${deck.id}/drill/next`, {
        body: {
          materialId: materialId || null,
          conceptId: conceptId || null,
          mode,
          difficulty,
          exclude: recent.current.slice(-6),
          lastConceptId: lastConcept.current,
          ...(flowOn ? { flow: true, flowBand: flowBand.current, flowSince: flowSince.current } : {}),
        },
      });
      setQ(r.question);
      setPool(r.stats);
      setResponse(null);
      setReveal(null);
      started.current = Date.now();
      if (r.stats.flow) {
        const f = r.stats.flow;
        setFlowInfo(f);
        flowBand.current = f.band;
        // The window opens on the first attempt and restarts only on a real step;
        // only this response knows whether the last window just got judged.
        if (flowSince.current === null || f.step === 'up' || f.step === 'down') flowSince.current = lastAttempt.current;
      } else {
        setFlowInfo(null);
      }
      document.querySelector('main')?.scrollTo({ top: 0, behavior: 'smooth' });
    } catch (e) {
      toast((e as Error).message, 'err');
    } finally {
      setLoading(false);
    }
  }, [deck.id, materialId, conceptId, mode, difficulty, flowOn, toast]);

  useEffect(() => {
    void next();
  }, [next]);

  const processing = deck.materials.some(isBusy);
  useEffect(() => {
    if (!q && !loading && (processing || pool?.toppingUp)) {
      const t = setTimeout(() => void next(), 3000);
      return () => clearTimeout(t);
    }
  }, [q, loading, processing, pool, next]);

  const submit = useCallback(
    async (action: 'answer' | 'skip' | 'giveup') => {
      if (!q || reveal || inflight.current) return;
      if (action === 'answer' && !isAnswered(q, response)) return;
      inflight.current = true;
      setSubmitting(true);
      try {
        const r = await api<Reveal>(`/questions/${q.id}/submit`, { body: { action, response, timeMs: Date.now() - started.current } });
        recent.current.push(q.id);
        lastConcept.current = q.concept_id;
        if (action === 'skip') return void next();
        if (r.attemptId) lastAttempt.current = r.attemptId;
        (document.activeElement as HTMLElement | null)?.blur?.();
        setReveal(r);
        setSession((s) => ({ answered: s.answered + 1, correct: s.correct + (r.correct ? 1 : 0), streak: r.correct ? s.streak + 1 : 0 }));
        if (!r.correct && q.concept_id) {
          const name = deck.stats.concepts.find((c) => c.id === q.concept_id)?.name;
          if (name) missedConcepts.current.set(q.concept_id, name);
        }
        void reload();
      } catch (e) {
        toast((e as Error).message, 'err');
      } finally {
        inflight.current = false;
        setSubmitting(false);
      }
    },
    [q, reveal, response, next, reload, toast, deck.stats.concepts],
  );

  const override = async () => {
    if (!reveal?.attemptId) return;
    try {
      await api(`/attempts/${reveal.attemptId}/override`, { body: {} });
      setReveal({ ...reveal, correct: true, score: 1, feedback: 'Marked correct — your progress was updated.' });
      setSession((s) => ({ ...s, correct: s.correct + 1, streak: s.streak + 1 }));
      void reload();
    } catch (e) {
      toast((e as Error).message, 'err');
    }
  };

  const report = async () => {
    if (!q) return;
    const reason = await askText(lt('pr.reportTitle'), { placeholder: lt('pr.reportPlaceholder'), ok: lt('pr.report') });
    if (reason === null) return;
    await api(`/questions/${q.id}/report`, { body: { reason } }).catch(() => {});
    toast(lt('toast.thanks.that.question.wont.appear.again'));
    void next();
  };

  // keyboard: 1–4 / A–D choose, T/F, Enter check/next
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement;
      const typing = ['TEXTAREA', 'INPUT', 'SELECT'].includes(el.tagName);
      if (!q || e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === 'Enter' && !e.shiftKey) {
        if (typing && el.tagName !== 'TEXTAREA') return;
        e.preventDefault();
        if (reveal) void next();
        else void submit('answer');
        return;
      }
      if (typing || reveal) return;
      const k = e.key.toLowerCase();
      let idx = /^[1-8]$/.test(k) ? Number(k) - 1 : 'abcdefgh'.indexOf(k);
      if (q.type === 'tf') {
        if (k === 't') idx = 0;
        if (k === 'f') idx = 1;
        if (idx === 0 || idx === 1) setResponse({ answer: idx === 0 });
        return;
      }
      if (idx < 0 || idx >= (q.options?.length ?? 0)) return;
      if (q.type === 'mc') setResponse({ choice: idx });
      if (q.type === 'multi') {
        const cur = new Set(response?.choices ?? []);
        if (cur.has(idx)) cur.delete(idx);
        else cur.add(idx);
        setResponse({ choices: [...cur].sort() });
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [q, reveal, response, submit, next]);

  useEffect(() => {
    if (q?.type === 'short' && !reveal) setTimeout(() => (document.querySelector('[data-autofocus]') as HTMLTextAreaElement | null)?.focus(), 50);
  }, [q, reveal]);

  const concept = conceptId ? deck.stats.concepts.find((c) => c.id === conceptId) : null;
  const seen = pool ? pool.total - pool.unseen : 0;
  const filtersActive = materialId !== 0 || difficulty !== 'mixed';
  // Chip label: "Flow" → "Flow · 3/6" while warming → "Flow · Medium · 78% ↑" once judged.
  const bandName = (b: FlowInfo['band']) => (b === 'easy' ? lt('pr.bandEasy') : b === 'hard' ? lt('pr.bandHard') : lt('pr.bandMedium'));
  let flowLabel = lt('pr.flow');
  if (flowOn && flowInfo) {
    flowLabel =
      flowInfo.step === 'warm'
        ? tf('pr.flowWarm', { n: flowInfo.n, min: flowInfo.min })
        : tf('pr.flowRun', { band: bandName(flowInfo.band), hit: pct(flowInfo.hit) }) + (flowInfo.step === 'up' ? ' ↑' : flowInfo.step === 'down' ? ' ↓' : '');
  }
  // The "Exam day" mode only surfaces when the exam is actually close (or it's already active).
  const exam = examState(deck.exam_date);
  const examDays = exam.daysLeft; // null ⇔ no exam or exam already passed
  const examSoon = examDays !== null && examDays <= 3;
  const MODES: { value: Mode; label: string; icon: LucideIcon }[] = [
    { value: 'all', label: lt('pr.modeAdaptive'), icon: Sparkles },
    { value: 'new', label: lt('pr.modeUnseen'), icon: EyeOff },
    { value: 'mistakes', label: lt('pr.modeMistakes'), icon: RotateCcw },
    { value: 'weak', label: lt('ov.weakSpots'), icon: Crosshair },
    ...(examSoon || mode === 'cram' ? [{ value: 'cram' as const, label: lt('pr.modeExam'), icon: Zap }] : []),
  ];

  return (
    <div>
      {/* controls: mode + session stats up front; source/difficulty filters fold away */}
      <div className="border-b border-line bg-surface/60">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center gap-x-2 gap-y-2 px-5 py-2.5 md:px-8">
          {/* modes: quiet icon chips; the active one is filled */}
          <div className="flex flex-wrap items-center gap-1" role="group" aria-label={lt('aria.practice.mode')}>
            {MODES.map((m) => {
              const Icon = m.icon;
              const active = mode === m.value;
              return (
                <button
                  key={m.value}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setMode(m.value)}
                  className={`flex h-8 items-center gap-1.5 rounded-full px-3 text-[12.5px] font-medium transition ${active ? 'bg-ink text-on-ink shadow-xs' : 'text-muted hover:bg-sunk hover:text-ink'}`}
                >
                  <Icon className="size-3.5" strokeWidth={2} />
                  {m.label}
                </button>
              );
            })}
          </div>
          <button
            type="button"
            onClick={() => setShowFilters((f) => !f)}
            aria-expanded={showFilters}
            className={`flex h-8 items-center gap-1.5 rounded-full px-3 text-[12.5px] font-medium transition ${showFilters || filtersActive ? 'bg-sunk text-ink' : 'text-muted hover:bg-sunk hover:text-ink'}`}
          >
            <SlidersHorizontal className="size-3.5" strokeWidth={1.75} />
            {lt('pr.filters')}
            {filtersActive && <span aria-hidden className="size-1.5 rounded-full bg-mark-strong" />}
          </button>
          {/* flow-state difficulty: off by default, one chip — it never touches the scheduler */}
          <button
            type="button"
            aria-pressed={flowOn}
            onClick={toggleFlow}
            title={lt('pr.flowTitle')}
            className={`flex h-8 items-center gap-1.5 rounded-full px-3 text-[12.5px] font-medium transition ${flowOn ? 'bg-ink text-on-ink shadow-xs' : 'text-muted hover:bg-sunk hover:text-ink'}`}
          >
            <Waves className="size-3.5" strokeWidth={2} />
            {flowLabel}
          </button>
          {concept && (
            <span className="inline-flex h-8 items-center gap-1.5 rounded-full bg-mark pl-3 pr-1.5 text-[12.5px] font-medium">
              {lt('pr.focus')} <Rich text={concept.name} />
              <button onClick={() => setParam('concept', 0)} className="rounded-full p-0.5 hover:bg-mark-strong" aria-label={lt('aria.clear.focus')}>
                <X className="size-3.5" />
              </button>
            </span>
          )}
          {/* session stats as a glanceable visual: accuracy ring + stacked counts */}
          <div className="ml-auto flex items-center gap-3">
            <AccuracyRing value={session.answered ? Math.round((session.correct / session.answered) * 100) : null} />
            <div className="leading-tight">
              <div className="num text-[13px] font-semibold text-ink">
                {session.answered ? pct(session.correct / session.answered) : '—'} {lt('pr.correct')}
              </div>
              <div className="num text-[11.5px] text-muted">
                {session.answered} {lt('pr.answered')}
              </div>
            </div>
            {session.streak >= 2 && (
              <span className="inline-flex items-center gap-1 text-[12.5px] font-semibold text-mark-strong" title={tf('pr.inARow', { n: session.streak })}>
                <Flame className="size-4" strokeWidth={2} />
                {session.streak}
              </span>
            )}
            {session.answered > 0 && !summary && (
              <>
                <span aria-hidden className="h-6 w-px bg-line" />
                <button type="button" onClick={() => setSummary(true)} className="flex h-8 items-center rounded-full px-3 text-[12.5px] font-medium text-muted transition hover:bg-sunk hover:text-ink">
                  {lt('pr.endSession')}
                </button>
              </>
            )}
          </div>
        </div>
        {showFilters && (
          <div className="rise mx-auto flex max-w-6xl flex-wrap items-center gap-2.5 px-5 pb-3 md:px-8">
            <Select aria-label={lt('aria.source.3')} className="w-48 [&_select]:h-8 [&_select]:text-[12.5px]" value={materialId} onChange={(v) => setParam('file', v)} options={scope} />
            {/* while flow drives difficulty, the manual filter steps aside */}
            {!flowOn && (
              <Select
                aria-label={lt('aria.difficulty')}
                className="w-36 [&_select]:h-8 [&_select]:text-[12.5px]"
                value={difficulty}
                onChange={setDifficulty}
                options={[
                  { value: 'mixed', label: lt('pr.diffAny') },
                  { value: 'easy', label: lt('pr.diffEasier') },
                  { value: 'medium', label: lt('pr.diffMedium') },
                  { value: 'hard', label: lt('pr.diffHarder') },
                ]}
              />
            )}
            {filtersActive && (
              <button
                type="button"
                onClick={() => {
                  setParam('file', 0);
                  setDifficulty('mixed');
                }}
                className="text-[12.5px] font-medium text-muted underline decoration-line underline-offset-2 hover:text-ink"
              >
                {lt('pr.reset')}
              </button>
            )}
          </div>
        )}
        {pool && pool.total > 0 && (
          <div className="h-1.5 w-full bg-sunk" title={tf('pr.seenOf', { seen, total: pool.total })}>
            <div className="h-full bg-mark-strong transition-[width] duration-500" style={{ width: `${(seen / pool.total) * 100}%` }} />
          </div>
        )}
      </div>

      {mode === 'weak' && (pool?.targets?.length ?? 0) > 0 && (
        <div className="border-b border-mark-strong/40 bg-mark/30">
          <p className="mx-auto flex max-w-6xl flex-wrap items-center gap-x-1.5 px-5 py-2 text-[12.5px] text-ink md:px-8">
            <Crosshair aria-hidden className="size-3.5 shrink-0" strokeWidth={2} />
            <b>{lt('practice.weak.spots')}</b> — <span className="text-ink-2">{pool!.targets!.join(' · ')}</span>
          </p>
        </div>
      )}
      {mode === 'cram' && (
        <div className="border-b border-mark-strong/40 bg-mark/30">
          <p className="mx-auto flex max-w-6xl flex-wrap items-center gap-x-1.5 px-5 py-2 text-[12.5px] text-ink md:px-8">
            <Zap aria-hidden className="size-3.5 shrink-0" strokeWidth={2} />
            <b>{lt('practice.exam.day.mode')}</b> {lt('pr.cramTail')}
            {examDays !== null && <span className="text-ink-2">{examInDays(examDays) === 0 ? lt('pr.examToday') : tn('pr.daysToGo', examDays)}</span>}
          </p>
        </div>
      )}

      <div className="mx-auto max-w-[720px] px-5 pb-10 pt-5 md:pt-6">
        {summary ? (
          <SessionSummary
            deckId={deck.id}
            answered={session.answered}
            correct={session.correct}
            bestStreak={bestStreak.current}
            minutes={Math.max(1, Math.round((Date.now() - sessionStart.current) / 60000))}
            missed={[...missedConcepts.current.entries()]}
            onContinue={() => {
              setSummary(false);
              if (!q) void next();
            }}
            onMistakes={() => {
              setSummary(false);
              setMode('mistakes');
            }}
          />
        ) : loading && !q ? (
          <Loading />
        ) : !q ? (
          processing || pool?.toppingUp ? (
            <div className="py-16 text-center">
              <div className="font-serif text-[22px]">{lt('practice.writing.questions')}</div>
              <p className="mt-2 text-[13.5px] text-muted">{lt('practice.writing.help')}</p>
              <Indeterminate className="mx-auto mt-6 max-w-48" />
            </div>
          ) : mode === 'cram' ? (
            <Empty icon={<Zap />} title={lt('title.nothing.to.cram.yet')} action={<Button onClick={() => setMode('all')}>{lt('practice.back')}</Button>}>
              {lt('pr.cramEmpty')}
            </Empty>
          ) : mode === 'mistakes' ? (
            <Empty icon={<CircleCheck />} title={lt('title.no.mistakes.to.review')} action={<Button onClick={() => setMode('all')}>{lt('practice.back')}</Button>}>
              {lt('pr.mistakesEmpty')}
            </Empty>
          ) : mode === 'weak' ? (
            <Empty icon={<Crosshair />} title={lt('title.no.weak.spots.right.now')} action={<Button onClick={() => setMode('all')}>{lt('practice.back')}</Button>}>
              {lt('pr.weakEmpty')}
            </Empty>
          ) : mode === 'new' ? (
            <Empty icon={<CircleCheck />} title={lt('title.you.ve.seen.every.question')} action={<Button onClick={() => setMode('all')}>{lt('practice.keep.going')}</Button>}>
              {lt('pr.newEmpty1')}
              {deck.ai ? lt('pr.newEmpty2') : ''}.
            </Empty>
          ) : (
            <Empty
              icon={<FileQuestion />}
              title={lt('title.no.questions.yet')}
              action={
                <Link to={paths.sources(deck.id)} className={btn('primary')}>
                  {lt('pr.addSource')}
                </Link>
              }
            >
              {lt('pr.noQuestions')}
            </Empty>
          )
        ) : (
          <div key={q.id} className={`rise transition-opacity ${loading ? 'opacity-40' : ''}`}>
            <QuestionView q={q} deckId={deck.id} response={response} onChange={setResponse} reveal={reveal} onOverride={reveal?.attemptId ? override : undefined} onReport={report} animate />

            <div className="mt-5 flex flex-wrap items-center gap-2">
              {!reveal ? (
                <>
                  <Button variant="primary" size="lg" disabled={!isAnswered(q, response)} loading={submitting} onClick={() => submit('answer')}>
                    {lt('pr.checkAnswer')} <span className="kbd ml-1 border-on-ink/25 bg-on-ink/10 text-on-ink/70 shadow-none">↵</span>
                  </Button>
                  <Button variant="ghost" size="lg" onClick={() => submit('giveup')} disabled={submitting}>
                    {lt('pr.dontKnow')}
                  </Button>
                  <Button variant="ghost" size="lg" onClick={() => submit('skip')} disabled={submitting} className="ml-auto text-muted">
                    {lt('action.skip')}
                  </Button>
                </>
              ) : (
                <Button variant="primary" size="lg" onClick={() => next()} loading={loading}>
                  {lt('pr.nextQuestion')} <span className="kbd ml-1 border-on-ink/25 bg-on-ink/10 text-on-ink/70 shadow-none">↵</span>
                </Button>
              )}
            </div>
            {!reveal && q.type !== 'short' && (
              <p className="kbd-hint mt-2.5 text-[12px] text-faint">
                {lt('pr.keys')} <span className="kbd">{q.type === 'tf' ? 'T' : 'A'}</span>
                {q.type === 'tf' ? (
                  <>
                    {' '}
                    <span className="kbd">F</span>
                  </>
                ) : (
                  <>
                    –<span className="kbd">{'ABCDEFGH'[(q.options?.length ?? 4) - 1]}</span>
                  </>
                )}{' '}
                {lt('pr.toChoose')} <span className="kbd">↵</span> {lt('pr.toCheck')}
              </p>
            )}
            {pool?.toppingUp && <p className="mt-6 text-[12px] text-muted">{lt('practice.writing.bg')}</p>}
          </div>
        )}
      </div>
    </div>
  );
}

/** Session accuracy as a small ring — a glance, not a sentence. */
function AccuracyRing({ value }: { value: number | null }) {
  const r = 13;
  const c = 2 * Math.PI * r;
  return (
    <span className="inline-flex size-9 shrink-0 items-center justify-center" role="img" aria-label={value === null ? lt('pr.noAnswersSession') : tf('pr.pctSession', { pct: value })}>
      <svg viewBox="0 0 32 32" className="size-9 -rotate-90" aria-hidden>
        <circle cx="16" cy="16" r={r} fill="none" strokeWidth="3.5" className="stroke-line" />
        <circle
          cx="16"
          cy="16"
          r={r}
          fill="none"
          strokeWidth="3.5"
          strokeLinecap="round"
          strokeDasharray={String(c)}
          strokeDashoffset={value === null ? c : c - (value / 100) * c}
          className="stroke-mark-strong transition-[stroke-dashoffset] duration-500"
        />
      </svg>
    </span>
  );
}

// ---------------------------------------------------------------- session recap
/**
 * The closing ritual: a clear "here's what this sitting was worth" moment instead of
 * practice just... stopping. Performance today ≠ learning (that's normal) — so the recap
 * points at what to do next rather than pretending the number is the achievement.
 */
function SessionSummary({
  deckId,
  answered,
  correct,
  bestStreak,
  minutes,
  missed,
  onContinue,
  onMistakes,
}: {
  deckId: number;
  answered: number;
  correct: number;
  bestStreak: number;
  minutes: number;
  missed: [number, string][];
  onContinue: () => void;
  onMistakes: () => void;
}) {
  const acc = answered ? correct / answered : 0;
  const accShown = useCountUp(Math.round(acc * 100));
  return (
    <div className="rise">
      <div className="eyebrow">{lt('practice.recap')}</div>
      <div className="mt-2 flex flex-wrap items-end gap-x-6 gap-y-2">
        <div className="num font-serif text-[64px] font-[400] leading-[0.9] tracking-[-0.03em]">{accShown}%</div>
        <p className="max-w-sm pb-1.5 text-[14px] leading-snug text-ink-2">
          {answered} {tn('pr.qWord', answered)} {lt('pr.inWord')} {tn('pr.minWord', minutes)}
          {bestStreak >= 3 && <>{tf('pr.bestRun', { n: bestStreak })}</>}.
        </p>
      </div>
      <p className="mt-4 max-w-md text-[13px] leading-relaxed text-muted">{lt('practice.recap.help')}</p>
      {missed.length > 0 && (
        <div className="mt-6 max-w-md border-t border-line">
          {missed.slice(0, 6).map(([cid, name]) => (
            <Link key={cid} to={paths.practice(deckId, { concept: cid })} className="group flex items-center justify-between gap-4 border-b border-line py-2.5 text-[13.5px] hover:text-ink">
              <span className="min-w-0 truncate text-ink-2 group-hover:text-ink">
                <Rich text={name} />
              </span>
              <span className="shrink-0 text-[12.5px] font-medium text-muted group-hover:text-ink">{lt('practice.drill')}</span>
            </Link>
          ))}
        </div>
      )}
      <div className="mt-8 flex flex-wrap gap-2">
        <Button variant="primary" size="lg" onClick={onContinue}>
          {lt('pr.keepPracticing')}
        </Button>
        {missed.length > 0 && (
          <Button size="lg" onClick={onMistakes}>
            {lt('pr.reviewMistakes')}
          </Button>
        )}
        <Link to={paths.deck(deckId)} className={btn('ghost', 'lg')}>
          {lt('pr.doneForNow')}
        </Link>
      </div>
    </div>
  );
}
