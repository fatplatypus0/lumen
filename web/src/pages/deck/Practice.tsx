import { Rich } from '../../components/Rich';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { X, CircleCheck, Crosshair, EyeOff, FileQuestion, Flame, RotateCcw, SlidersHorizontal, Sparkles, Zap, type LucideIcon } from 'lucide-react';
import { api, isBusy, pct, type Question, type Response, type Reveal } from '../../api';
import { paths } from '../../paths';
import { Button, Empty, Indeterminate, Loading, Select, btn, useToast, askText } from '../../components/ui';
import { QuestionView, isAnswered } from '../../components/QuestionView';
import { useDeck, useScopeOptions } from './DeckLayout';
import { useCountUp } from '../../motion';

type Mode = 'all' | 'new' | 'mistakes' | 'weak' | 'cram';
type Difficulty = 'mixed' | 'easy' | 'medium' | 'hard';
type Pool = { total: number; unseen: number; toppingUp: boolean; targets?: string[] };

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

  const next = useCallback(async () => {
    setLoading(true);
    try {
      const r = await api<{ question: Question | null; stats: Pool }>(`/decks/${deck.id}/drill/next`, {
        body: { materialId: materialId || null, conceptId: conceptId || null, mode, difficulty, exclude: recent.current.slice(-6), lastConceptId: lastConcept.current },
      });
      setQ(r.question);
      setPool(r.stats);
      setResponse(null);
      setReveal(null);
      started.current = Date.now();
      document.querySelector('main')?.scrollTo({ top: 0, behavior: 'smooth' });
    } catch (e) {
      toast((e as Error).message, 'err');
    } finally {
      setLoading(false);
    }
  }, [deck.id, materialId, conceptId, mode, difficulty, toast]);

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
    const reason = await askText('What’s wrong with this question?', { placeholder: 'Optional — e.g. the answer is wrong', ok: 'Report' });
    if (reason === null) return;
    await api(`/questions/${q.id}/report`, { body: { reason } }).catch(() => {});
    toast('Thanks — that question won’t appear again.');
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
  // The "Exam day" mode only surfaces when the exam is actually close (or it's already active).
  const examDays = deck.exam_date ? Math.ceil((new Date(deck.exam_date + 'T23:59:59').getTime() - Date.now()) / 86400000) : null;
  const examSoon = examDays !== null && examDays >= 0 && examDays <= 3;
  const MODES: { value: Mode; label: string; icon: LucideIcon }[] = [
    { value: 'all', label: 'Adaptive', icon: Sparkles },
    { value: 'new', label: 'Unseen', icon: EyeOff },
    { value: 'mistakes', label: 'Mistakes', icon: RotateCcw },
    { value: 'weak', label: 'Weak spots', icon: Crosshair },
    ...(examSoon || mode === 'cram' ? [{ value: 'cram' as const, label: 'Exam day', icon: Zap }] : []),
  ];

  return (
    <div>
      {/* controls: mode + session stats up front; source/difficulty filters fold away */}
      <div className="border-b border-line bg-surface/60">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center gap-x-2 gap-y-2 px-5 py-2.5 md:px-8">
          {/* modes: quiet icon chips; the active one is filled */}
          <div className="flex flex-wrap items-center gap-1" role="group" aria-label="Practice mode">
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
            Filters
            {filtersActive && <span aria-hidden className="size-1.5 rounded-full bg-mark-strong" />}
          </button>
          {concept && (
            <span className="inline-flex h-8 items-center gap-1.5 rounded-full bg-mark pl-3 pr-1.5 text-[12.5px] font-medium">
              Focus: <Rich text={concept.name} />
              <button onClick={() => setParam('concept', 0)} className="rounded-full p-0.5 hover:bg-mark-strong" aria-label="Clear focus">
                <X className="size-3.5" />
              </button>
            </span>
          )}
          {/* session stats as a glanceable visual: accuracy ring + stacked counts */}
          <div className="ml-auto flex items-center gap-3">
            <AccuracyRing value={session.answered ? Math.round((session.correct / session.answered) * 100) : null} />
            <div className="leading-tight">
              <div className="num text-[13px] font-semibold text-ink">{session.answered ? pct(session.correct / session.answered) : '—'} correct</div>
              <div className="num text-[11.5px] text-muted">{session.answered} answered</div>
            </div>
            {session.streak >= 2 && (
              <span className="inline-flex items-center gap-1 text-[12.5px] font-semibold text-mark-strong" title={`${session.streak} in a row`}>
                <Flame className="size-4" strokeWidth={2} />
                {session.streak}
              </span>
            )}
            {session.answered > 0 && !summary && (
              <>
                <span aria-hidden className="h-6 w-px bg-line" />
                <button type="button" onClick={() => setSummary(true)} className="flex h-8 items-center rounded-full px-3 text-[12.5px] font-medium text-muted transition hover:bg-sunk hover:text-ink">
                  End session
                </button>
              </>
            )}
          </div>
        </div>
        {showFilters && (
          <div className="rise mx-auto flex max-w-6xl flex-wrap items-center gap-2.5 px-5 pb-3 md:px-8">
            <Select aria-label="Source" className="w-48 [&_select]:h-8 [&_select]:text-[12.5px]" value={materialId} onChange={(v) => setParam('file', v)} options={scope} />
            <Select
              aria-label="Difficulty"
              className="w-36 [&_select]:h-8 [&_select]:text-[12.5px]"
              value={difficulty}
              onChange={setDifficulty}
              options={[
                { value: 'mixed', label: 'Any difficulty' },
                { value: 'easy', label: 'Easier' },
                { value: 'medium', label: 'Medium' },
                { value: 'hard', label: 'Harder' },
              ]}
            />
            {filtersActive && (
              <button
                type="button"
                onClick={() => {
                  setParam('file', 0);
                  setDifficulty('mixed');
                }}
                className="text-[12.5px] font-medium text-muted underline decoration-line underline-offset-2 hover:text-ink"
              >
                Reset
              </button>
            )}
          </div>
        )}
        {pool && pool.total > 0 && (
          <div className="h-1.5 w-full bg-sunk" title={`${seen} of ${pool.total} questions seen`}>
            <div className="h-full bg-mark-strong transition-[width] duration-500" style={{ width: `${(seen / pool.total) * 100}%` }} />
          </div>
        )}
      </div>

      {mode === 'weak' && (pool?.targets?.length ?? 0) > 0 && (
        <div className="border-b border-mark-strong/40 bg-mark/30">
          <p className="mx-auto flex max-w-6xl flex-wrap items-center gap-x-1.5 px-5 py-2 text-[12.5px] text-ink md:px-8">
            <Crosshair aria-hidden className="size-3.5 shrink-0" strokeWidth={2} />
            <b>Targeting your weak spots</b> — <span className="text-ink-2">{pool!.targets!.join(' · ')}</span>
          </p>
        </div>
      )}
      {mode === 'cram' && (
        <div className="border-b border-mark-strong/40 bg-mark/30">
          <p className="mx-auto flex max-w-6xl flex-wrap items-center gap-x-1.5 px-5 py-2 text-[12.5px] text-ink md:px-8">
            <Zap aria-hidden className="size-3.5 shrink-0" strokeWidth={2} />
            <b>Exam-day mode</b> — your weakest material first, rapid-fire, nothing new.
            {examDays !== null && examDays >= 0 && <span className="text-ink-2">{examDays === 0 ? 'The exam is today.' : `${examDays} day${examDays === 1 ? '' : 's'} to go.`}</span>}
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
              <div className="font-serif text-[22px]">Writing your questions…</div>
              <p className="mt-2 text-[13.5px] text-muted">This usually takes a few seconds. The first question will appear here automatically.</p>
              <Indeterminate className="mx-auto mt-6 max-w-48" />
            </div>
          ) : mode === 'cram' ? (
            <Empty icon={<Zap />} title="Nothing to cram yet" action={<Button onClick={() => setMode('all')}>Back to adaptive practice</Button>}>
              Exam-day mode only replays questions you’ve already practiced — answer some in adaptive mode first, then come back.
            </Empty>
          ) : mode === 'mistakes' ? (
            <Empty icon={<CircleCheck />} title="No mistakes to review" action={<Button onClick={() => setMode('all')}>Back to adaptive practice</Button>}>
              Every question you missed has since been answered correctly.
            </Empty>
          ) : mode === 'weak' ? (
            <Empty icon={<Crosshair />} title="No weak spots right now" action={<Button onClick={() => setMode('all')}>Back to adaptive practice</Button>}>
              Everything you’ve practiced is holding strong. New material doesn’t count as weak — adaptive mode introduces it.
            </Empty>
          ) : mode === 'new' ? (
            <Empty icon={<CircleCheck />} title="You’ve seen every question" action={<Button onClick={() => setMode('all')}>Keep practicing</Button>}>
              Adaptive mode keeps reviewing what you’re weakest on{deck.ai ? ' and writes fresh questions as you go' : ''}.
            </Empty>
          ) : (
            <Empty
              icon={<FileQuestion />}
              title="No questions yet"
              action={
                <Link to={paths.sources(deck.id)} className={btn('primary')}>
                  Add a source
                </Link>
              }
            >
              Questions are generated from your sources.
            </Empty>
          )
        ) : (
          <div key={q.id} className={`rise transition-opacity ${loading ? 'opacity-40' : ''}`}>
            <QuestionView q={q} deckId={deck.id} response={response} onChange={setResponse} reveal={reveal} onOverride={reveal?.attemptId ? override : undefined} onReport={report} animate />

            <div className="mt-5 flex flex-wrap items-center gap-2">
              {!reveal ? (
                <>
                  <Button variant="primary" size="lg" disabled={!isAnswered(q, response)} loading={submitting} onClick={() => submit('answer')}>
                    Check answer <span className="kbd ml-1 border-on-ink/25 bg-on-ink/10 text-on-ink/70 shadow-none">↵</span>
                  </Button>
                  <Button variant="ghost" size="lg" onClick={() => submit('giveup')} disabled={submitting}>
                    I don’t know
                  </Button>
                  <Button variant="ghost" size="lg" onClick={() => submit('skip')} disabled={submitting} className="ml-auto text-muted">
                    Skip
                  </Button>
                </>
              ) : (
                <Button variant="primary" size="lg" onClick={() => next()} loading={loading}>
                  Next question <span className="kbd ml-1 border-on-ink/25 bg-on-ink/10 text-on-ink/70 shadow-none">↵</span>
                </Button>
              )}
            </div>
            {!reveal && q.type !== 'short' && (
              <p className="kbd-hint mt-2.5 text-[12px] text-faint">
                Keys: <span className="kbd">{q.type === 'tf' ? 'T' : 'A'}</span>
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
                to choose, <span className="kbd">↵</span> to check
              </p>
            )}
            {pool?.toppingUp && <p className="mt-6 text-[12px] text-muted">Writing new questions on your weak spots in the background…</p>}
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
    <span className="inline-flex size-9 shrink-0 items-center justify-center" role="img" aria-label={value === null ? 'No answers yet this session' : `${value}% correct this session`}>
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
      <div className="eyebrow">Session recap</div>
      <div className="mt-2 flex flex-wrap items-end gap-x-6 gap-y-2">
        <div className="num font-serif text-[64px] font-[400] leading-[0.9] tracking-[-0.03em]">{accShown}%</div>
        <p className="max-w-sm pb-1.5 text-[14px] leading-snug text-ink-2">
          {answered} question{answered === 1 ? '' : 's'} in {minutes} minute{minutes === 1 ? '' : 's'}
          {bestStreak >= 3 && <> · best run {bestStreak} in a row</>}.
        </p>
      </div>
      <p className="mt-4 max-w-md text-[13px] leading-relaxed text-muted">
        {missed.length === 0
          ? 'A clean sweep. If that felt easy, raise the difficulty — the sweet spot is getting about one in five wrong.'
          : 'The misses below are where this session actually paid off — they come back harder until you own them.'}
      </p>
      {missed.length > 0 && (
        <div className="mt-6 max-w-md border-t border-line">
          {missed.slice(0, 6).map(([cid, name]) => (
            <Link key={cid} to={paths.practice(deckId, { concept: cid })} className="group flex items-center justify-between gap-4 border-b border-line py-2.5 text-[13.5px] hover:text-ink">
              <span className="min-w-0 truncate text-ink-2 group-hover:text-ink">
                <Rich text={name} />
              </span>
              <span className="shrink-0 text-[12.5px] font-medium text-muted group-hover:text-ink">Drill →</span>
            </Link>
          ))}
        </div>
      )}
      <div className="mt-8 flex flex-wrap gap-2">
        <Button variant="primary" size="lg" onClick={onContinue}>
          Keep practicing
        </Button>
        {missed.length > 0 && (
          <Button size="lg" onClick={onMistakes}>
            Review mistakes
          </Button>
        )}
        <Link to={paths.deck(deckId)} className={btn('ghost', 'lg')}>
          Done for now
        </Link>
      </div>
    </div>
  );
}
