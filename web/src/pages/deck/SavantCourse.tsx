import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { Link, useParams } from 'react-router-dom';
import { Md, Rich } from '../../components/Rich';
import { ArrowLeft, ArrowRight, BookOpen, Check, CornerDownRight, History, Lock, Merge, RotateCcw, Sparkles, Trash2, X } from 'lucide-react';
import {
  api,
  pct,
  type Question,
  type RecallFeedback,
  type RecallStatus,
  type SavantReview,
  type Response,
  type Reveal,
  type SavantAnswer,
  type SavantItem,
  type SavantStep,
  type SavantTopic,
  type SavantView,
} from '../../api';
import { paths } from '../../paths';
import { Button, Indeterminate, Loading, Meter, Modal, btn, useToast, ask as confirmDialog } from '../../components/ui';
import { QuestionView, isAnswered } from '../../components/QuestionView';
import { useDeck } from './DeckLayout';
import { LOOP, relTime } from './Savant';

type Act = (action: string, extra?: Record<string, unknown>) => Promise<void>;
type StepOf<K extends SavantStep['kind']> = Extract<SavantStep, { kind: K }>;

const PHASES = [
  { id: 'pretest', label: 'Guess' },
  { id: 'lesson', label: 'Learn' },
  { id: 'recall', label: 'Recall' },
  { id: 'quiz', label: 'Master' },
] as const;
/** True while the learner looks back at a finished step: the live step stays mounted (hidden) so nothing typed is lost, but its keys are off. */
const REVIEWING = { current: false };
type Review = { topicId: number; tab: 0 | 1 | 2 };
const phaseIndex = (p: SavantTopic['phase']) => (p === 'pretest' ? 0 : p === 'lesson' ? 1 : p === 'recall' ? 2 : p === 'done' ? 4 : 3);
const cleanTitle = (t: string) => t.replace(/^\d+(\.\d+)*\.?\s+/, '');
const md = (s: string) => <Md components={{ a: ({ children }) => <span>{children}</span> }}>{s}</Md>;

export default function SavantCourse() {
  const { deck, reload: reloadDeck } = useDeck();
  const { courseId } = useParams();
  const toast = useToast();
  const [view, setView] = useState<SavantView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [review, setReview] = useState<Review | null>(null);
  REVIEWING.current = !!review;
  const top = useRef<HTMLDivElement>(null);

  const load = useCallback(async () => {
    try {
      setView(await api<SavantView>(`/savant/${courseId}`));
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    }
  }, [courseId]);

  useEffect(() => {
    void load();
  }, [load]);

  const kind = view?.step.kind;
  useEffect(() => {
    if (kind === 'outlining' || kind === 'preparing') {
      const t = setTimeout(load, 1500);
      return () => clearTimeout(t);
    }
  }, [kind, view, load]);

  const stepKey = view ? keyOf(view.step) : '';
  useEffect(() => {
    setReview(null); // progress moved on: always show the live step
    top.current?.scrollIntoView({ block: 'start', behavior: 'smooth' });
  }, [stepKey]);
  const reviewKey = review ? `${review.topicId}-${review.tab}` : '';
  useEffect(() => {
    if (reviewKey) top.current?.scrollIntoView({ block: 'start', behavior: 'smooth' });
  }, [reviewKey]);
  useEffect(() => () => void (REVIEWING.current = false), []);

  const act: Act = useCallback(
    async (action, extra = {}) => {
      setBusy(true);
      try {
        setView(await api<SavantView>(`/savant/${courseId}/advance`, { body: { action, ...extra } }));
        if (action === 'fixup' || action === 'start-relearn' || action === 'next-topic') void reloadDeck();
      } catch (e) {
        toast((e as Error).message, 'err');
      } finally {
        setBusy(false);
      }
    },
    [courseId, toast, reloadDeck],
  );

  if (error && !view)
    return (
      <div className="mx-auto max-w-md px-6 py-24 text-center">
        <h1 className="title">Chapter not found</h1>
        <p className="mt-3 text-muted">{error}</p>
        <Link to={paths.savant(deck.id)} className={btn('primary', 'md', 'mt-6')}>
          Back to Savant
        </Link>
      </div>
    );
  if (!view) return <Loading />;

  const { course, topics, step } = view;
  const current = topics.find((t) => t.status === 'current') ?? null;
  const offset = (course.material?.page_from ?? 1) - 1;
  const finale = course.mode === 'finale';
  const ctx: Ctx = {
    deckId: deck.id,
    materialId: course.material_id,
    offset,
    act,
    busy,
    load,
    topics,
    current,
    offline: course.generator === 'offline',
    review: finale ? null : review,
    openReview: setReview,
    finale,
  };
  const showMap = !['outlining', 'outline', 'error'].includes(step.kind);

  return (
    <div className="mx-auto max-w-6xl px-5 pb-28 pt-6 md:px-8" ref={top}>
      <div className="mb-6 flex items-center gap-2 text-[12.5px] text-muted">
        <Link to={paths.savant(deck.id)} className="hover:text-ink">
          Savant
        </Link>
        <span className="text-faint">/</span>
        <span className="truncate text-ink-2">{course.title}</span>
      </div>
      <div className={showMap ? 'grid gap-10 lg:grid-cols-[250px_minmax(0,1fr)]' : ''}>
        {showMap && <ChapterMap view={view} ctx={ctx} />}
        <main key={stepKey} className="rise min-w-0">
          {ctx.review && <TopicReview key={ctx.review.topicId} ctx={ctx} review={ctx.review} />}
          <div hidden={!!ctx.review}>
            <StepView step={step} ctx={ctx} view={view} />
          </div>
        </main>
      </div>
    </div>
  );
}

interface Ctx {
  deckId: number;
  materialId: number;
  offset: number;
  act: Act;
  busy: boolean;
  load: () => Promise<void>;
  topics: SavantTopic[];
  current: SavantTopic | null;
  offline: boolean;
  review: Review | null; // looking back at a finished step
  openReview: (r: Review | null) => void;
  finale: boolean; // chapter check running: no looking back
}

function keyOf(s: SavantStep): string {
  switch (s.kind) {
    case 'pretest':
    case 'finale-question':
      return `${s.kind}-${s.item.id}`;
    case 'question':
      return `q-${s.item.id}`;
    case 'reteach':
      return `rt-${s.pointId}-${s.misses}`;
    case 'round-review':
      return `rr-${s.mode}-${s.round}`;
    case 'lesson':
    case 'recall':
    case 'preparing':
    case 'mastered':
      return `${s.kind}-${s.topicId}`;
    default:
      return s.kind;
  }
}

// ================================================================= chapter map
function ChapterMap({ view, ctx }: { view: SavantView; ctx: Ctx }) {
  const { course, topics } = view;
  const mastered = topics.filter((t) => t.status === 'mastered').length;
  const finale = course.status === 'finale' || course.status === 'done';
  const pages = (t: SavantTopic) => (t.page_from ? `p. ${t.page_from + ctx.offset}${t.page_to && t.page_to !== t.page_from ? `–${t.page_to + ctx.offset}` : ''}` : '');
  const phaseLabel = (t: SavantTopic) =>
    t.phase === 'pretest' ? 'Guess first' : t.phase === 'lesson' ? 'Lesson' : t.phase === 'recall' ? 'Recall' : t.phase === 'review' ? `Round ${t.round} review` : `Round ${Math.max(1, t.round)}`;

  return (
    <>
      {/* compact strip on small screens */}
      <div className="lg:hidden">
        <div className="flex gap-1">
          {topics.map((t) => (
            <div key={t.id} className={`h-1.5 flex-1 rounded-full ${t.status === 'mastered' ? 'bg-ink' : t.status === 'current' ? 'bg-mark-strong' : 'bg-sunk'}`} title={t.title} />
          ))}
        </div>
        <div className="mt-2 text-[12px] text-muted">
          {mastered} of {topics.length} subtopics mastered
        </div>
      </div>

      <nav className="hidden lg:block" aria-label="Chapter map">
        <div className="sticky top-6">
          <div className="eyebrow">Chapter map</div>
          <div className="mt-2 flex items-baseline justify-between text-[12.5px]">
            <span className="text-ink-2">
              <span className="num font-semibold text-ink">{mastered}</span> / {topics.length} mastered
            </span>
          </div>
          <Meter value={mastered / Math.max(1, topics.length)} className="mt-2" />
          <ol className="relative mt-5">
            <span className="absolute bottom-3 left-[11px] top-3 w-px bg-line" aria-hidden />
            {topics.map((t) => {
              const isCur = t.status === 'current';
              return (
                <li key={t.id} className="relative flex gap-3 py-2">
                  <span
                    className={`relative z-[1] mt-px flex size-[23px] shrink-0 items-center justify-center rounded-full border text-[10.5px] font-semibold ${
                      t.status === 'mastered' ? 'border-ink bg-ink text-on-ink' : isCur ? 'border-ink bg-mark text-ink' : 'border-line-strong bg-paper text-faint'
                    }`}
                  >
                    {t.status === 'mastered' ? <Check className="size-3" strokeWidth={3} /> : t.status === 'locked' ? <Lock className="size-2.5" /> : t.idx + 1}
                  </span>
                  <div className="min-w-0 flex-1">
                    {(t.status === 'mastered' || (isCur && ctx.review)) && !ctx.finale ? (
                      <button
                        type="button"
                        className={`text-left text-[13px] leading-snug underline-offset-2 hover:underline ${isCur ? 'font-semibold text-ink' : ctx.review?.topicId === t.id ? 'font-semibold text-ink' : 'text-ink-2'}`}
                        title={isCur ? 'Back to where you are' : 'Look back at this subtopic'}
                        onClick={() => ctx.openReview(isCur ? null : { topicId: t.id, tab: 1 })}
                      >
                        {t.title}
                      </button>
                    ) : (
                      <div className={`text-[13px] leading-snug ${isCur ? 'font-semibold text-ink' : t.status === 'mastered' ? 'text-ink-2' : 'text-muted'}`}>{t.title}</div>
                    )}
                    <div className="mt-0.5 text-[11.5px] text-faint">
                      {isCur ? (
                        <span className="text-ink-2">
                          {phaseLabel(t)}
                          {t.points > 0 && t.round > 0 ? ` · ${t.pointsOk}/${t.points} points` : ''}
                        </span>
                      ) : t.status === 'mastered' ? (
                        `Mastered${t.round > 1 ? ` in ${t.round} rounds` : ''}`
                      ) : (
                        `${pages(t)} · ~${t.questions} questions`
                      )}
                    </div>
                    {isCur && t.points > 0 && t.round > 0 && <Meter value={t.pointsOk / t.points} className="mt-1.5" tone="mark" />}
                  </div>
                </li>
              );
            })}
            <li className="relative flex gap-3 py-2">
              <span
                className={`relative z-[1] mt-px flex size-[23px] shrink-0 items-center justify-center rounded-full border ${
                  course.status === 'done' ? 'border-ink bg-ink text-on-ink' : finale ? 'border-ink bg-mark' : 'border-dashed border-line-strong bg-paper text-faint'
                }`}
              >
                {course.status === 'done' ? <Check className="size-3" strokeWidth={3} /> : <Sparkles className="size-2.5" />}
              </span>
              <div className={`text-[13px] ${finale ? 'font-semibold text-ink' : 'text-muted'}`}>
                Chapter check
                <div className="mt-0.5 text-[11.5px] font-normal text-faint">Mixed questions, then reviews after 1 · 3 · 7 days</div>
              </div>
            </li>
          </ol>
        </div>
      </nav>
    </>
  );
}

// ================================================================= header for subtopic steps
function TopicHeader({ ctx, topic, right }: { ctx: Ctx; topic?: SavantTopic; right?: ReactNode }) {
  const t = topic ?? ctx.current;
  if (!t) return null;
  const mastered = t.status === 'mastered';
  const live = mastered ? 4 : phaseIndex(t.phase); // how far this subtopic has got (4 = all done)
  const liveTab = Math.min(live, 3);
  const viewing = ctx.review?.topicId === t.id ? ctx.review.tab : null;
  const selected = viewing ?? (mastered ? -1 : liveTab);
  const lessonClosed = t.tested_out && !t.lesson_seen && !mastered; // test-out running: Learn/Recall stay closed
  const canLookBack = (i: number) => !ctx.finale && i < 3 && i < live && !(lessonClosed && i > 0);
  return (
    <header className="mb-8">
      <div className="flex items-center gap-3">
        <div className="eyebrow">
          Subtopic {t.idx + 1} of {ctx.topics.length}
        </div>
        <div className="ml-auto">{right}</div>
      </div>
      <h1 className="mt-1.5 font-serif text-[30px] font-[450] leading-[1.15] tracking-[-0.015em]">{cleanTitle(t.title)}</h1>
      <nav aria-label="Subtopic steps">
        <ol className="mt-4 flex flex-wrap items-center gap-1.5 text-[12px]">
          {PHASES.map((p, i) => {
            const isLive = !mastered && i === liveTab;
            const back = canLookBack(i);
            const clickable = back || (isLive && viewing !== null);
            const done = i < live;
            const ahead = !mastered && i > liveTab;
            const struck = t.tested_out && i <= 2 && live === 3 && !back;
            return (
              <li key={p.id} className="flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={!clickable}
                  aria-current={i === selected ? 'step' : undefined}
                  title={ahead ? `Finish ${PHASES[liveTab].label} first` : isLive && viewing !== null ? 'Back to where you are' : back && i !== selected ? `Look back at ${p.label}` : undefined}
                  onClick={() => ctx.openReview(isLive ? null : { topicId: t.id, tab: i as 0 | 1 | 2 })}
                  className={`relative inline-flex h-7 items-center gap-1 rounded-full px-3 font-medium transition-colors disabled:cursor-default ${
                    i === selected
                      ? 'bg-ink text-on-ink'
                      : isLive
                        ? 'text-ink ring-1 ring-ink hover:bg-sunk'
                        : clickable
                          ? 'text-ink-2 hover:bg-sunk hover:text-ink'
                          : done
                            ? 'text-ink-2'
                            : 'text-faint'
                  } ${struck ? 'line-through decoration-faint' : ''}`}
                >
                  {done && !isLive && <Check className="size-3" strokeWidth={2.5} />}
                  {ahead && <Lock className="size-2.5" />}
                  {p.label}
                  {isLive && viewing !== null && <span className="ml-0.5 size-1.5 rounded-full bg-mark-strong" aria-label="you are here" />}
                </button>
                {i < PHASES.length - 1 && <span className="h-px w-3 bg-line-strong" />}
              </li>
            );
          })}
        </ol>
      </nav>
    </header>
  );
}

// ================================================================= step switch
function StepView({ step, ctx, view }: { step: SavantStep; ctx: Ctx; view: SavantView }) {
  switch (step.kind) {
    case 'outlining':
      return (
        <Center title="Reading the chapter…">
          Finding its natural subtopics so you can learn them one at a time.
          <Indeterminate className="mx-auto mt-6 max-w-48" />
        </Center>
      );
    case 'error':
      return (
        <Center title={step.ai ? 'The AI couldn’t read this chapter.' : 'Savant couldn’t build this chapter.'}>
          <span className="text-bad">{step.message}</span>
          {step.ai && <span className="mt-2 block">Nothing was made with the offline generator. Savant only uses your AI provider.</span>}
          <div className="mt-6 flex flex-wrap justify-center gap-2">
            {step.ai && (
              <Button variant="primary" loading={ctx.busy} onClick={() => ctx.act('retry-outline')}>
                <RotateCcw className="size-3.5" /> Try again
              </Button>
            )}
            {step.ai && (
              <Link to={paths.settings()} className={btn('secondary')}>
                AI settings
              </Link>
            )}
            <Link to={paths.savant(ctx.deckId)} className={btn(step.ai ? 'ghost' : 'primary')}>
              Back to Savant
            </Link>
          </div>
        </Center>
      );
    case 'outline':
      return <OutlineReview view={view} ctx={ctx} />;
    case 'preparing':
      return (
        <>
          <TopicHeader ctx={ctx} />
          <div className="panel px-6 py-10 text-center">
            <div className="font-serif text-[21px]">Writing your lesson and questions…</div>
            <p className="mt-2 text-[13.5px] text-muted">Only from these pages. This usually takes 10–40 seconds, and the next subtopic is prepared while you study.</p>
            <Indeterminate className="mx-auto mt-6 max-w-48" />
          </div>
        </>
      );
    case 'prep-error':
      return (
        <>
          <TopicHeader ctx={ctx} />
          <div className="panel px-6 py-8">
            <div className="font-serif text-[20px]">{step.ai ? 'The AI couldn’t write this lesson.' : 'This subtopic couldn’t be prepared.'}</div>
            <p className="mt-2 text-[13.5px] text-bad">{step.message}</p>
            {step.ai && <p className="mt-2 text-[13px] text-muted">Savant didn’t switch to the offline generator, so you won’t get a low-quality lesson without knowing it.</p>}
            <div className="mt-5 flex flex-wrap gap-2">
              <Button variant="primary" loading={ctx.busy} onClick={() => ctx.act('retry-prep')}>
                <RotateCcw className="size-3.5" /> Try again
              </Button>
              {step.ai && (
                <Link to={paths.settings()} className={btn('secondary')}>
                  AI settings
                </Link>
              )}
              {step.empty && (
                <Button variant="ghost" onClick={() => ctx.act('skip-empty')} disabled={ctx.busy}>
                  Nothing to learn here, continue
                </Button>
              )}
            </div>
          </div>
        </>
      );
    case 'pretest':
      return <PretestStep step={step} ctx={ctx} />;
    case 'lesson':
      return <LessonStep step={step} ctx={ctx} />;
    case 'recall':
      return <RecallStep step={step} ctx={ctx} />;
    case 'question':
      return <QuestionStep step={step} ctx={ctx} />;
    case 'reteach':
      return <ReteachStep step={step} ctx={ctx} />;
    case 'round-review':
      return <RoundReview step={step} ctx={ctx} />;
    case 'mastered':
      return <Mastered step={step} ctx={ctx} />;
    case 'finale-question':
      return <FinaleQuestion step={step} ctx={ctx} />;
    case 'finale-results':
      return <FinaleResults step={step} ctx={ctx} />;
    case 'done':
      return <Done step={step} ctx={ctx} view={view} />;
  }
}

function Center({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="mx-auto max-w-lg py-20 text-center">
      <div className="font-serif text-[26px] leading-tight">{title}</div>
      <div className="mt-3 text-[14px] leading-relaxed text-muted">{children}</div>
    </div>
  );
}

function OfflineNote({ ctx }: { ctx: Ctx }) {
  if (!ctx.offline) return null;
  return (
    <p className="mt-6 text-[12px] text-faint">
      Made with the offline generator (no AI provider was available).{' '}
      <Link to={paths.settings()} className="underline hover:text-ink">
        Add an AI provider
      </Link>{' '}
      for written lessons and better questions.
    </p>
  );
}

// ================================================================= outline review
function OutlineReview({ view, ctx }: { view: SavantView; ctx: Ctx }) {
  const toast = useToast();
  const { topics, course } = view;
  const [how, setHow] = useState(false);
  const total = topics.reduce((n, t) => n + t.questions, 0);
  const call = async (path: string, init: { method?: string; body?: unknown }) => {
    try {
      await api(path, init);
      await ctx.load();
    } catch (e) {
      toast((e as Error).message, 'err');
    }
  };
  return (
    <div className="mx-auto max-w-3xl">
      <div className="eyebrow">Step 1 · Check the plan</div>
      <h1 className="mt-2 font-serif text-[32px] font-[450] leading-tight tracking-[-0.015em]">{course.title}</h1>
      <p className="mt-2 max-w-[60ch] text-[14px] leading-relaxed text-ink-2">
        Savant found <b>{topics.length} subtopics</b>. You’ll learn them in this order and unlock each one by getting every point right. Rename, merge or remove any before you start.
      </p>

      <ol className="mt-7 divide-y divide-line rounded-xl border border-line bg-surface">
        {topics.map((t, i) => (
          <li key={t.id} className="group flex items-center gap-3 px-4 py-3">
            <span className="num w-6 shrink-0 font-mono text-[12px] text-faint">{String(i + 1).padStart(2, '0')}</span>
            <div className="min-w-0 flex-1">
              <input
                className="w-full rounded-md bg-transparent px-1.5 py-1 text-[15px] font-medium outline-none hover:bg-sunk focus:bg-paper focus:ring-1 focus:ring-line-strong"
                defaultValue={t.title}
                aria-label={`Subtopic ${i + 1} title`}
                onBlur={(e) => e.target.value.trim() && e.target.value !== t.title && void call(`/savant/topics/${t.id}`, { method: 'PATCH', body: { title: e.target.value } })}
                onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
              />
              <div className="px-1.5 text-[12px] text-muted">
                {t.page_from ? `p. ${t.page_from + ctx.offset}${t.page_to && t.page_to !== t.page_from ? `–${t.page_to + ctx.offset}` : ''} · ` : ''}
                {t.words.toLocaleString()} words · ~{t.questions} questions
              </div>
            </div>
            <div className="flex shrink-0 gap-0.5 opacity-60 transition group-hover:opacity-100">
              {i < topics.length - 1 && (
                <button
                  className="rounded-md p-1.5 text-muted hover:bg-sunk hover:text-ink"
                  title="Merge with the next subtopic"
                  onClick={() => void call(`/savant/topics/${t.id}/merge`, { body: {} })}
                >
                  <Merge className="size-4" />
                </button>
              )}
              {topics.length > 1 && (
                <button
                  className="rounded-md p-1.5 text-muted hover:bg-bad-bg hover:text-bad"
                  title="Remove (skip this content)"
                  onClick={async () => {
                    if (await confirmDialog(`Remove “${t.title}”?`, { body: 'Its pages won’t be taught or tested.', ok: 'Remove', danger: true }))
                      void call(`/savant/topics/${t.id}`, { method: 'DELETE' });
                  }}
                >
                  <Trash2 className="size-4" />
                </button>
              )}
            </div>
          </li>
        ))}
      </ol>

      <div className="mt-6 flex flex-wrap items-center gap-4">
        <Button variant="primary" size="lg" loading={ctx.busy} onClick={() => ctx.act('start')}>
          Start subtopic 1 <ArrowRight className="size-4" />
        </Button>
        <span className="text-[12.5px] text-muted">About {total} questions in first rounds. Progress is saved, so you can stop at any time.</span>
      </div>

      <button className="mt-8 text-[12.5px] font-medium text-muted underline decoration-line-strong underline-offset-2 hover:text-ink" onClick={() => setHow(!how)}>
        {how ? 'Hide' : 'How Savant teaches, and why'}
      </button>
      {how && (
        <ul className="rise mt-3 space-y-2 text-[13px] leading-relaxed text-ink-2">
          {LOOP.map((s) => (
            <li key={s.k}>
              <b>{s.k}.</b> {s.d}
            </li>
          ))}
          <li className="text-muted">
            These steps come from learning research: practice testing, pretesting, mastery learning with corrective re-teaching, confidence-based feedback, interleaving and successive relearning.
          </li>
        </ul>
      )}
      <OfflineNote ctx={ctx} />
    </div>
  );
}

// ================================================================= answering helpers
function useQuestionKeys(o: { q: Question | null; response: Response | null; setResponse: (r: Response) => void; revealed: boolean; onEnter: () => void; onShiftEnter?: () => void }) {
  const ref = useRef(o);
  ref.current = o;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (REVIEWING.current) return;
      const { q, response, setResponse, revealed, onEnter, onShiftEnter } = ref.current;
      if (!q || e.metaKey || e.ctrlKey || e.altKey) return;
      const el = e.target as HTMLElement;
      const typing = ['TEXTAREA', 'INPUT', 'SELECT'].includes(el.tagName);
      if (el.tagName === 'BUTTON' && e.key === 'Enter') return; // let focused buttons work normally
      if (e.key === 'Enter') {
        if (typing && el.tagName !== 'TEXTAREA') return;
        if (e.shiftKey && el.tagName === 'TEXTAREA') return; // new line
        e.preventDefault();
        if (e.shiftKey && onShiftEnter && !revealed) onShiftEnter();
        else onEnter();
        return;
      }
      if (typing || revealed) return;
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
  }, []);
  useEffect(() => {
    if (o.q?.type === 'short' && !o.revealed) setTimeout(() => (document.querySelector('[data-autofocus]') as HTMLTextAreaElement | null)?.focus(), 60);
  }, [o.q, o.revealed]);
}

const Kbd = ({ children, dark }: { children: ReactNode; dark?: boolean }) => <span className={`kbd ml-1 ${dark ? 'border-on-ink/25 bg-on-ink/10 text-on-ink/70 shadow-none' : ''}`}>{children}</span>;

function useAnswer(item: SavantItem) {
  const toast = useToast();
  const [response, setResponse] = useState<Response | null>(null);
  const [reveal, setReveal] = useState<SavantAnswer | null>(null);
  const [sending, setSending] = useState(false);
  const started = useRef(Date.now());
  const inflight = useRef(false);
  const submit = async (opts: { confidence?: 'sure' | 'unsure'; giveUp?: boolean } = {}) => {
    if (reveal || inflight.current) return null;
    if (!opts.giveUp && !isAnswered(item.question, response)) return null;
    inflight.current = true;
    setSending(true);
    try {
      const r = await api<SavantAnswer & { recorded?: boolean }>(`/savant/items/${item.id}/answer`, {
        body: { response: opts.giveUp ? null : response, confidence: opts.confidence ?? 'sure', giveUp: !!opts.giveUp, timeMs: Date.now() - started.current },
      });
      (document.activeElement as HTMLElement | null)?.blur?.();
      if (!r.recorded) setReveal(r);
      return r;
    } catch (e) {
      toast((e as Error).message, 'err');
      return null;
    } finally {
      inflight.current = false;
      setSending(false);
    }
  };
  return { response, setResponse, reveal, submit, sending };
}

// ================================================================= pretest
function PretestStep({ step, ctx }: { step: StepOf<'pretest'>; ctx: Ctx }) {
  const a = useAnswer(step.item);
  const last = step.index + 1 >= step.total;
  const next = () => void ctx.load();
  useQuestionKeys({ q: step.item.question, response: a.response, setResponse: a.setResponse, revealed: !!a.reveal, onEnter: () => (a.reveal ? next() : void a.submit()) });
  return (
    <>
      <TopicHeader ctx={ctx} />
      {step.index === 0 && !a.reveal && (
        <div className="mb-7 flex flex-wrap items-start gap-4 rounded-xl bg-paper px-5 py-4">
          <div className="min-w-0 flex-1">
            <div className="text-[14px] font-semibold">Guess first.</div>
            <p className="mt-0.5 max-w-[56ch] text-[13px] leading-snug text-ink-2">
              {step.total} quick questions before the lesson. They don’t count, so wrong guesses are fine. Trying first makes the lesson stick better.
            </p>
          </div>
          <Button variant="secondary" size="sm" onClick={() => ctx.act('test-out')} disabled={ctx.busy}>
            I already know this, test me
          </Button>
        </div>
      )}
      <div className="mb-3 text-[12px] text-muted">
        Guess {step.index + 1} of {step.total}
      </div>
      <QuestionView q={step.item.question} deckId={ctx.deckId} response={a.response} onChange={a.setResponse} reveal={a.reveal} />
      {a.reveal && !a.reveal.correct && <p className="mt-3 text-[13px] text-muted">Good, that’s exactly what the lesson will clear up.</p>}
      <div className="mt-8 flex flex-wrap items-center gap-2">
        {!a.reveal ? (
          <>
            <Button variant="primary" size="lg" disabled={!isAnswered(step.item.question, a.response)} loading={a.sending} onClick={() => a.submit()}>
              Check my guess <Kbd dark>↵</Kbd>
            </Button>
            <Button variant="ghost" size="lg" onClick={() => a.submit({ giveUp: true })} disabled={a.sending}>
              No idea
            </Button>
          </>
        ) : (
          <Button variant="primary" size="lg" onClick={next}>
            {last ? 'Start the lesson' : 'Next guess'} <Kbd dark>↵</Kbd>
          </Button>
        )}
      </div>
    </>
  );
}

// ================================================================= lesson (segmented, learner-paced)
type Lesson = StepOf<'lesson'>['lesson'];
function lessonSegments(L: Lesson, ctx: Ctx): { key: string; node: ReactNode }[] {
  const segments: { key: string; node: ReactNode }[] = [];
  if (L.hook || L.key_terms.length)
    segments.push({
      key: 'intro',
      node: (
        <section>
          {L.hook && (
            <p className="font-serif text-[19px] leading-relaxed text-ink">
              <Rich text={L.hook} />
            </p>
          )}
          {L.key_terms.length > 0 && (
            <div className={L.hook ? 'mt-6' : ''}>
              <div className="eyebrow">Key terms first</div>
              <dl className="mt-3 grid gap-x-6 gap-y-3 sm:grid-cols-2">
                {L.key_terms.map((k) => (
                  <div key={k.term} className="border-l-2 border-mark-strong pl-3">
                    <dt className="text-[14px] font-semibold">
                      <Rich text={k.term} />
                    </dt>
                    <dd className="mt-0.5 text-[13.5px] leading-snug text-ink-2">
                      <Rich text={k.meaning} />
                    </dd>
                  </div>
                ))}
              </dl>
            </div>
          )}
        </section>
      ),
    });
  L.sections.forEach((s, i) =>
    segments.push({
      key: `s${i}`,
      node: <Section s={s} n={i + 1} ctx={ctx} />,
    }),
  );
  if (L.example || L.mistakes.length)
    segments.push({
      key: 'extra',
      node: (
        <section className="space-y-5">
          {L.example && (
            <div className="rounded-xl border border-line bg-surface p-5">
              <div className="eyebrow">Worked example</div>
              <div className="mt-1 text-[15px] font-semibold">
                <Rich text={L.example.title} />
              </div>
              <div className="prose-doc mt-2 !text-[16px]">{md(L.example.body)}</div>
            </div>
          )}
          {L.mistakes.length > 0 && (
            <div>
              <div className="eyebrow">Watch out for</div>
              <ul className="mt-2 space-y-2">
                {L.mistakes.map((m) => (
                  <li key={m} className="flex gap-2.5 text-[14px] leading-snug text-ink-2">
                    <X className="mt-0.5 size-4 shrink-0 text-bad" />
                    <span>
                      <Rich text={m} />
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </section>
      ),
    });

  return segments;
}

function LessonStep({ step, ctx }: { step: StepOf<'lesson'>; ctx: Ctx }) {
  const segments = lessonSegments(step.lesson, ctx);
  const [shown, setShown] = useState(1);
  const [explain, setExplain] = useState<{ title: string; md: string | null } | null>(null);
  const endRef = useRef<HTMLDivElement>(null);
  const done = shown >= segments.length;
  const more = () => {
    setShown((n) => Math.min(segments.length, n + 1));
    setTimeout(() => endRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' }), 60);
  };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (REVIEWING.current) return;
      const el = e.target as HTMLElement;
      if (e.key !== 'Enter' || ['TEXTAREA', 'INPUT', 'BUTTON'].includes(el.tagName) || explain) return;
      e.preventDefault();
      if (!done) more();
      else void ctx.act('lesson-done');
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });
  const ask = async (style: 'simpler' | 'example') => {
    setExplain({ title: style === 'simpler' ? 'Explained more simply' : 'Another example', md: null });
    try {
      const r = await api<{ markdown: string }>(`/savant/topics/${step.topicId}/explain`, { body: { style } });
      setExplain({ title: style === 'simpler' ? 'Explained more simply' : 'Another example', md: r.markdown });
    } catch (e) {
      setExplain({ title: 'Couldn’t explain', md: (e as Error).message });
    }
  };
  const multi = !!step.page_to && step.page_to !== step.page_from;
  const pages = step.page_from ? `${multi ? 'pp.' : 'p.'} ${step.page_from + ctx.offset}${multi ? `–${step.page_to! + ctx.offset}` : ''}` : '';

  return (
    <>
      <TopicHeader
        ctx={ctx}
        right={
          step.page_from ? (
            <Link to={paths.file(ctx.deckId, ctx.materialId, { page: step.page_from })} className="inline-flex items-center gap-1.5 text-[12.5px] text-muted hover:text-ink">
              <BookOpen className="size-3.5" /> Source {pages}
            </Link>
          ) : null
        }
      />
      {step.testedOut && (
        <p className="mb-6 rounded-lg bg-paper px-4 py-3 text-[13px] text-ink-2">
          You missed something in the test-out, so here’s the lesson first. Then you’ll get fresh questions on what you missed.
        </p>
      )}
      <div className="space-y-10">
        {segments.slice(0, shown).map((s, i) => (
          <div key={s.key} className={i === shown - 1 ? 'rise' : ''}>
            {s.node}
          </div>
        ))}
      </div>
      <div ref={endRef} className="mt-10 flex flex-wrap items-center gap-2 border-t border-line pt-6">
        {!done ? (
          <Button variant="primary" size="lg" onClick={more}>
            Continue <Kbd dark>↵</Kbd>
          </Button>
        ) : (
          <Button variant="primary" size="lg" loading={ctx.busy} onClick={() => ctx.act('lesson-done')}>
            Done reading, now recall it <Kbd dark>↵</Kbd>
          </Button>
        )}
        <span className="num ml-1 text-[12px] text-faint">
          {Math.min(shown, segments.length)} / {segments.length}
        </span>
        <div className="ml-auto flex gap-1">
          <Button variant="ghost" size="sm" onClick={() => ask('simpler')}>
            Explain more simply
          </Button>
          <Button variant="ghost" size="sm" onClick={() => ask('example')}>
            Another example
          </Button>
        </div>
      </div>
      <div className="mt-4 flex flex-wrap items-center gap-x-3 gap-y-1 text-[12px] text-faint">
        {step.model && (
          <span>
            Written by {step.model}
            {pages ? `, only from ${pages}` : ''}
          </span>
        )}
        <button
          type="button"
          className="underline underline-offset-2 hover:text-ink"
          disabled={ctx.busy}
          onClick={async () => {
            if (await confirmDialog('Rewrite this lesson?', { body: 'The lesson and its questions are written again from scratch. Your progress on this subtopic restarts.', ok: 'Rewrite' }))
              void ctx.act('regenerate');
          }}
        >
          Rewrite this lesson
        </button>
      </div>
      <OfflineNote ctx={ctx} />
      <Modal open={!!explain} onClose={() => setExplain(null)} title={explain?.title}>
        <div className="prose-doc px-6 py-5 !text-[16px]">{explain?.md ? md(explain.md) : <Loading label="Thinking…" />}</div>
      </Modal>
    </>
  );
}

function Section({ s, n, ctx }: { s: StepOf<'lesson'>['lesson']['sections'][number]; n: number; ctx: Ctx }) {
  const [writing, setWriting] = useState(false);
  return (
    <section>
      <div className="flex items-baseline gap-3">
        <span className="num font-mono text-[12px] text-faint">{String(n).padStart(2, '0')}</span>
        <h2 className="text-[17px] font-semibold tracking-[-0.005em]">
          <Rich text={s.heading} />
        </h2>
        {s.page && (
          <Link to={paths.file(ctx.deckId, ctx.materialId, { page: s.page })} className="ml-auto text-[11.5px] text-faint hover:text-ink">
            p. {s.page + ctx.offset}
          </Link>
        )}
      </div>
      <div className="prose-doc mt-2 !text-[16.5px] [&_p]:my-2">{md(s.body)}</div>
      {s.why && (
        <div className="mt-4 rounded-lg border-l-2 border-mark-strong bg-paper px-4 py-3">
          <div className="flex items-start gap-3">
            <div className="min-w-0 flex-1">
              <div className="text-[11px] font-semibold uppercase tracking-[0.08em] text-muted">Explain it to yourself</div>
              <div className="mt-1 text-[14.5px] text-ink">
                <Rich text={s.why} />
              </div>
            </div>
            {!writing && (
              <button className="shrink-0 text-[12px] font-medium text-muted hover:text-ink" onClick={() => setWriting(true)}>
                Write it
              </button>
            )}
          </div>
          {writing && <textarea autoFocus className="input mt-3 min-h-20 text-[14px]" placeholder="In your own words… (just for you)" />}
        </div>
      )}
    </section>
  );
}

// ================================================================= recall
function RecallStep({ step, ctx }: { step: StepOf<'recall'>; ctx: Ctx }) {
  const [text, setText] = useState(step.draft);
  const saved = step.feedback && step.feedback.text === step.draft ? step.feedback : null;
  const [mode, setMode] = useState<'write' | 'checking' | 'result' | 'summary'>(saved ? 'result' : 'write');
  const [feedback, setFeedback] = useState<RecallFeedback | null>(saved);
  const [error, setError] = useState<string | null>(null);
  const words = text.trim().split(/\s+/).filter(Boolean).length;
  const canCheck = step.aiAvailable && words >= 3;

  const check = async () => {
    if (!canCheck || mode === 'checking') return;
    setError(null);
    setMode('checking');
    try {
      const fb = await api<RecallFeedback>(`/savant/topics/${step.topicId}/recall-check`, { body: { text } });
      setFeedback(fb);
      setMode('result');
    } catch (e) {
      setError((e as Error).message);
      setMode('write');
    }
  };

  return (
    <>
      <TopicHeader ctx={ctx} />
      <h2 className="font-serif text-[22px]">Without looking back, what do you remember?</h2>
      <p className="mt-1 text-[13.5px] text-muted">
        Write down everything you can: terms, ideas, how they connect. Pulling it from memory is what makes it stick.
        {step.aiAvailable ? ' Then the AI checks it against the lesson and shows you exactly where the holes are.' : ' Then compare with the summary.'}
      </p>
      <textarea
        className={`input mt-5 font-serif text-[16.5px] leading-relaxed ${mode === 'write' ? 'min-h-40' : 'min-h-24 opacity-80'}`}
        placeholder="Brain dump…"
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
            e.preventDefault();
            void check();
          }
        }}
        disabled={mode !== 'write'}
        autoFocus
      />

      {mode === 'write' && (
        <>
          {error && (
            <div role="alert" className="mt-4 rounded-lg border border-bad/30 bg-bad-bg px-4 py-3 text-[13.5px] leading-relaxed">
              <div className="font-semibold text-bad">The AI couldn’t check your recall.</div>
              <div className="mt-0.5 text-ink-2">{error}</div>
            </div>
          )}
          <div className="mt-5 flex flex-wrap items-center gap-2">
            {canCheck ? (
              <>
                <Button variant="primary" size="lg" onClick={() => void check()}>
                  <Sparkles className="size-4" /> {error ? 'Try again' : feedback ? 'Re-check my recall' : 'Check my recall'}
                </Button>
                {feedback && !error ? (
                  <Button variant="ghost" size="lg" onClick={() => setMode('result')}>
                    Back to my feedback
                  </Button>
                ) : (
                  <Button variant="ghost" size="lg" onClick={() => setMode('summary')}>
                    {error ? 'Show the summary instead' : 'Just show the summary'}
                  </Button>
                )}
                <span className="ml-1 hidden text-[12px] text-faint sm:inline">Ctrl+Enter to check</span>
              </>
            ) : (
              <Button variant="primary" size="lg" onClick={() => setMode('summary')}>
                {text.trim() ? 'Compare with the summary' : 'Show the summary'}
              </Button>
            )}
          </div>
          {step.aiAvailable && words > 0 && words < 3 && <p className="mt-2 text-[12.5px] text-muted">Write a little more to get AI feedback on it.</p>}
          {!step.aiAvailable && <p className="mt-2 text-[12.5px] text-muted">AI feedback on your recall needs an AI provider: add your Gemini key in Settings → AI.</p>}
        </>
      )}

      {mode === 'checking' && (
        <div className="mt-6 rounded-xl border border-line bg-surface">
          <Loading label="Checking what you remembered against the lesson… (usually 10–30 seconds)" />
        </div>
      )}

      {mode === 'result' && feedback && <RecallReport fb={feedback} />}

      {(mode === 'result' || mode === 'summary') && (
        <div className="rise mt-8">
          {mode === 'result' ? (
            <details className="group rounded-xl border border-line bg-surface px-5 py-4">
              <summary className="cursor-pointer select-none text-[13px] font-semibold text-ink-2">Full summary · what you must remember</summary>
              <SummaryList items={step.summary} />
            </details>
          ) : (
            <>
              <div className="eyebrow">Summary · what you must remember</div>
              <SummaryList items={step.summary} />
            </>
          )}
          <p className="mt-5 text-[13px] text-muted">
            The quiz checks {step.points.length} points
            {mode === 'result' && feedback && feedback.counts.correct < feedback.points.length
              ? ', including everything marked above as missing or wrong.'
              : `: ${step.points.slice(0, 6).join(', ')}${step.points.length > 6 ? '…' : '.'}`}
          </p>
          <div className="mt-6 flex flex-wrap gap-2">
            <Button variant="primary" size="lg" loading={ctx.busy} onClick={() => ctx.act('recall-done', { text })}>
              Start the quiz <ArrowRight className="size-4" />
            </Button>
            {step.aiAvailable && (
              <Button variant="secondary" size="lg" onClick={() => setMode('write')}>
                {mode === 'result' ? 'Add more & re-check' : 'Back to my answer'}
              </Button>
            )}
          </div>
        </div>
      )}
    </>
  );
}

function SummaryList({ items }: { items: string[] }) {
  return (
    <ul className="mt-3 space-y-2.5">
      {items.map((s, i) => (
        <li key={i} className="flex gap-3 text-[15.5px] leading-snug text-ink">
          <CornerDownRight className="mt-1 size-3.5 shrink-0 text-faint" />
          <span>
            <Rich text={s} />
          </span>
        </li>
      ))}
    </ul>
  );
}

const STATUS: Record<RecallStatus, { label: string; bar: string; pill: string; title: string }> = {
  wrong: { label: 'Wrong', bar: 'bg-bad', pill: 'bg-bad-bg text-bad', title: 'Got wrong' },
  missing: { label: 'Missing', bar: 'bg-line-strong', pill: 'bg-sunk text-ink-2', title: 'Left out' },
  partial: { label: 'Partly', bar: 'bg-mark-strong', pill: 'bg-mark text-ink', title: 'Partly there' },
  correct: { label: 'Right', bar: 'bg-good', pill: 'bg-good-bg text-good', title: 'Got right' },
};
const ORDER: RecallStatus[] = ['wrong', 'missing', 'partial', 'correct'];

function RecallReport({ fb }: { fb: RecallFeedback }) {
  const total = fb.points.length || 1;
  const recalled = fb.counts.correct + fb.counts.partial;
  return (
    <div className="rise mt-8 space-y-6">
      <section className="rounded-xl border border-line bg-surface p-5">
        <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
          <div className="font-serif text-[24px] leading-tight">{fb.counts.correct === fb.points.length ? 'You remembered everything.' : `You recalled ${recalled} of ${fb.points.length} points`}</div>
          <div className="num font-mono text-[13px] text-muted">{pct(fb.score)}</div>
        </div>
        <div className="mt-3 flex h-2 overflow-hidden rounded-full bg-sunk" aria-hidden>
          {ORDER.slice()
            .reverse()
            .map((k) => (fb.counts[k] ? <div key={k} className={STATUS[k].bar} style={{ width: `${(fb.counts[k] / total) * 100}%` }} /> : null))}
        </div>
        <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-[12px] text-muted">
          {ORDER.slice()
            .reverse()
            .filter((k) => fb.counts[k])
            .map((k) => (
              <span key={k} className="inline-flex items-center gap-1.5">
                <span className={`size-2 rounded-full ${STATUS[k].bar}`} /> {fb.counts[k]} {STATUS[k].label.toLowerCase()}
              </span>
            ))}
        </div>
        {fb.overall && (
          <p className="mt-4 text-[15px] leading-relaxed text-ink-2">
            <Rich text={fb.overall} />
          </p>
        )}
        <div className="mt-3 text-[11.5px] text-faint">Checked by {fb.model}</div>
      </section>

      {fb.errors.length > 0 && (
        <section>
          <div className="eyebrow">Mistakes in what you wrote</div>
          <ul className="mt-3 space-y-3">
            {fb.errors.map((e, i) => (
              <li key={i} className="rounded-xl border border-bad/25 bg-surface p-4">
                <div className="text-[13px] text-muted">You wrote</div>
                <div className="mt-0.5 font-serif text-[16px] leading-snug text-bad line-through decoration-bad/40">
                  “<Rich text={e.you_wrote} />”
                </div>
                <div className="mt-2.5 flex gap-2 text-[15px] leading-snug text-ink">
                  <Check className="mt-0.5 size-4 shrink-0 text-good" strokeWidth={2.5} />
                  <span>
                    <Rich text={e.correction} />
                  </span>
                </div>
                {e.why && (
                  <p className="mt-2 text-[13.5px] leading-relaxed text-muted">
                    <Rich text={e.why} />
                  </p>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}

      <section>
        <div className="eyebrow">Point by point</div>
        <ul className="mt-3 divide-y divide-line overflow-hidden rounded-xl border border-line bg-surface">
          {ORDER.flatMap((k) => fb.points.filter((p) => p.status === k)).map((p) => (
            <li key={p.pointId} className="flex gap-3 px-4 py-3.5">
              <span className={`mt-0.5 h-fit w-[58px] shrink-0 rounded py-0.5 text-center text-[11px] font-semibold ${STATUS[p.status].pill}`}>{STATUS[p.status].label}</span>
              <div className="min-w-0">
                <div className="text-[14px] font-semibold text-ink">
                  <Rich text={p.label} />
                </div>
                <div className={`mt-0.5 text-[14px] leading-relaxed ${p.status === 'correct' ? 'text-muted' : 'text-ink-2'}`}>
                  <Rich text={p.note} />
                </div>
              </div>
            </li>
          ))}
        </ul>
      </section>

      {fb.focus && (
        <section className="rounded-xl border-l-2 border-mark-strong bg-paper px-5 py-4">
          <div className="text-[11px] font-semibold uppercase tracking-[0.08em] text-muted">Before the quiz, focus on</div>
          <p className="mt-1 text-[15px] leading-relaxed text-ink">
            <Rich text={fb.focus} />
          </p>
        </section>
      )}
    </div>
  );
}

// ================================================================= mastery question (topic quiz, fix-up, relearning)
function QuestionStep({ step, ctx }: { step: StepOf<'question'>; ctx: Ctx }) {
  const it = step.item;
  const a = useAnswer(it);
  const r = a.reveal;
  const next = () => void ctx.load();
  useQuestionKeys({
    q: it.question,
    response: a.response,
    setResponse: a.setResponse,
    revealed: !!r,
    onEnter: () => (r ? next() : void a.submit({ confidence: 'sure' })),
    onShiftEnter: () => void a.submit({ confidence: 'unsure' }),
  });
  const title = step.mode === 'quiz' ? null : step.mode === 'fixup' ? 'Chapter check · fix-up' : 'Review session';
  const answered = step.answered + (r ? 1 : 0);
  return (
    <>
      {step.mode === 'quiz' ? (
        <TopicHeader ctx={ctx} />
      ) : (
        <header className="mb-8">
          <div className="eyebrow">{title}</div>
          <h1 className="mt-1.5 font-serif text-[28px] font-[450] leading-tight">{step.mode === 'fixup' ? 'Fix what you missed' : 'Keep it fresh'}</h1>
          <p className="mt-1 text-[13px] text-muted">
            {step.mode === 'fixup' ? 'A new question on each point you missed, until all are right.' : 'One question per point. Anything you miss comes back until it’s right.'}
          </p>
        </header>
      )}

      <div className="mb-6">
        <div className="flex items-center gap-3 text-[12.5px]">
          <span className="font-semibold">Round {step.round}</span>
          <span className="num text-muted">
            {Math.min(answered + (r ? 0 : 1), step.total)} of {step.total}
          </span>
          {step.mode === 'quiz' && step.points > 0 && (
            <span className="num ml-auto text-muted">
              <span className="text-ink">{step.pointsOk}</span>/{step.points} points secure
            </span>
          )}
        </div>
        <Meter value={answered / step.total} className="mt-2" tone="mark" />
      </div>

      {(it.fromEarlier || (step.mode !== 'quiz' && it.topicTitle)) && (
        <div className="mb-4 inline-flex items-center gap-1.5 rounded-full border border-line bg-surface px-2.5 py-1 text-[11.5px] text-muted">
          <RotateCcw className="size-3" /> {it.fromEarlier ? `From earlier · ${cleanTitle(it.fromEarlier)}` : cleanTitle(it.topicTitle ?? '')}
        </div>
      )}
      {it.hint && !r && (
        <div className="mb-5 flex items-center gap-3 rounded-lg border border-mark-strong/50 bg-mark/40 px-4 py-2.5 text-[13px]">
          <span className="min-w-0 flex-1">This point has been tricky ({it.point.misses} misses). Have a look at the source first if you like.</span>
          {it.hint.page && (
            <Link to={paths.file(ctx.deckId, it.hint.materialId, { page: it.hint.page })} className="shrink-0 font-medium underline underline-offset-2" target="_blank">
              Open p. {it.hint.page + ctx.offset}
            </Link>
          )}
        </div>
      )}

      <QuestionView q={it.question} deckId={ctx.deckId} response={a.response} onChange={a.setResponse} reveal={r} />
      {r && (
        <div className="mt-5 space-y-2">
          {r?.confidentMiss && (
            <div className="rise rounded-lg bg-bad-bg px-4 py-3 text-[13.5px] text-ink-2">
              <b className="text-bad">Confident miss.</b> These are worth slowing down for: read the explanation once more. Mistakes you were sure about tend to stick once corrected.
            </div>
          )}
          {r?.luckyGuess && (
            <div className="rise rounded-lg bg-paper px-4 py-3 text-[13.5px] text-ink-2">
              <b>Right, but you weren’t sure.</b> This point will come back for a quick check later so it’s solid.
            </div>
          )}
          {r && !r.correct && (
            <p className="text-[13px] text-muted">
              You’ll get a <b className="text-ink-2">new question</b> on “{r.point.label}” in the next round.{r.point.misses >= 2 ? ' Savant will explain it a different way first.' : ''}
            </p>
          )}
        </div>
      )}

      <div className="mt-8 flex flex-wrap items-center gap-2">
        {!r ? (
          <>
            <Button variant="primary" size="lg" disabled={!isAnswered(it.question, a.response)} loading={a.sending} onClick={() => a.submit({ confidence: 'sure' })}>
              Check, I’m sure <Kbd dark>↵</Kbd>
            </Button>
            <Button variant="secondary" size="lg" disabled={!isAnswered(it.question, a.response) || a.sending} onClick={() => a.submit({ confidence: 'unsure' })}>
              Check, not sure
            </Button>
            <Button variant="ghost" size="lg" onClick={() => a.submit({ giveUp: true })} disabled={a.sending} className="ml-auto text-muted">
              I don’t know
            </Button>
          </>
        ) : (
          <Button variant="primary" size="lg" onClick={next}>
            {r.roundComplete ? (r.roundPassed ? (step.mode === 'quiz' ? 'Finish subtopic' : 'Finish') : 'See round results') : 'Next question'} <Kbd dark>↵</Kbd>
          </Button>
        )}
      </div>
      {!r && it.question.type !== 'short' && (
        <p className="kbd-hint mt-4 text-[12px] text-faint">
          Keys: <span className="kbd">{it.question.type === 'tf' ? 'T' : 'A'}</span>
          {it.question.type === 'tf' ? (
            <>
              {' '}
              <span className="kbd">F</span>
            </>
          ) : (
            <>
              –<span className="kbd">{'ABCDEFGH'[(it.question.options?.length ?? 4) - 1]}</span>
            </>
          )}{' '}
          to choose · <span className="kbd">↵</span> sure · <span className="kbd">⇧↵</span> not sure
        </p>
      )}
    </>
  );
}

// ================================================================= re-teach
function ReteachStep({ step, ctx }: { step: StepOf<'reteach'>; ctx: Ctx }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (REVIEWING.current) return;
      if (e.key === 'Enter' && !['TEXTAREA', 'INPUT', 'BUTTON'].includes((e.target as HTMLElement).tagName)) {
        e.preventDefault();
        void ctx.act('reteach-done', { pointId: step.pointId });
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });
  return (
    <>
      {ctx.current && <TopicHeader ctx={ctx} />}
      <div className="rounded-xl border border-line bg-surface p-6">
        <div className="eyebrow">Let’s look at this differently</div>
        <div className="mt-1.5 text-[15px] font-semibold">{step.label}</div>
        <div className="mt-0.5 text-[12.5px] text-muted">Missed {step.misses} times. Here’s a fresh explanation before your next try.</div>
        <div className="prose-doc mt-4 !text-[16.5px] [&_p]:my-2.5">{md(step.markdown)}</div>
        {step.page && (
          <Link to={paths.file(ctx.deckId, step.materialId, { page: step.page })} className="mt-3 inline-flex items-center gap-1.5 text-[12.5px] font-medium text-muted hover:text-ink" target="_blank">
            <BookOpen className="size-3.5" /> Open the source, p. {step.page + ctx.offset}
          </Link>
        )}
      </div>
      <Button variant="primary" size="lg" className="mt-6" loading={ctx.busy} onClick={() => ctx.act('reteach-done', { pointId: step.pointId })}>
        Got it, try a new question <Kbd dark>↵</Kbd>
      </Button>
    </>
  );
}

// ================================================================= round review
function RoundReview({ step, ctx }: { step: StepOf<'round-review'>; ctx: Ctx }) {
  const toLesson = step.toLesson;
  const pts = new Set(step.missed.map((m) => m.label)).size;
  return (
    <>
      {step.mode === 'quiz' ? <TopicHeader ctx={ctx} /> : <div className="eyebrow mb-6">{step.mode === 'fixup' ? 'Chapter check · fix-up' : 'Review session'}</div>}
      <div className="flex items-baseline gap-3">
        <h2 className="font-serif text-[28px] leading-tight">
          Round {step.round}: <span className="num">{step.correct}</span> of <span className="num">{step.total}</span>
        </h2>
      </div>
      <p className="mt-1.5 text-[14px] text-ink-2">
        Not yet. {pts} point{pts === 1 ? '' : 's'} to go. Read why below; next round you’ll get a <b>new</b> question on each.
        {step.unsure > 0 ? ` Plus a quick re-check of ${step.unsure} you weren’t sure about.` : ''}
      </p>
      <ul className="mt-6 space-y-3">
        {step.missed.map((m, i) => (
          <li key={i} className="rounded-xl border border-line bg-surface p-5">
            <div className="flex items-center gap-2">
              <span className="rounded bg-mark px-1.5 py-0.5 text-[11.5px] font-semibold">{m.label}</span>
              {m.misses >= 2 && <span className="text-[11.5px] text-muted">missed {m.misses}×, a fresh explanation comes first</span>}
            </div>
            <div className="mt-2.5 font-serif text-[17px] leading-snug">
              <Rich text={m.stem} />
            </div>
            <div className="mt-3 grid gap-1 text-[13.5px]">
              {m.yours && (
                <div>
                  <span className="text-muted">You: </span>
                  <span className="text-bad line-through decoration-bad/40">
                    <Rich text={m.yours} />
                  </span>
                </div>
              )}
              <div>
                <span className="text-muted">Answer: </span>
                <span className="font-medium text-good">
                  <Rich text={m.answer} />
                </span>
              </div>
            </div>
            <p className="mt-2 text-[14px] leading-relaxed text-ink-2">
              <Rich text={m.explanation} />
            </p>
            {m.page && (
              <Link to={paths.file(ctx.deckId, step.materialId, { page: m.page })} className="mt-2 inline-block text-[12px] text-muted hover:text-ink">
                Source p. {m.page + ctx.offset} →
              </Link>
            )}
          </li>
        ))}
      </ul>
      <Button variant="primary" size="lg" className="mt-7" loading={ctx.busy} onClick={() => ctx.act('next-round')}>
        {toLesson ? 'Read the lesson' : `Start round ${step.round + 1}`} <ArrowRight className="size-4" />
      </Button>
    </>
  );
}

// ================================================================= mastered
function Mastered({ step, ctx }: { step: StepOf<'mastered'>; ctx: Ctx }) {
  const t = ctx.topics.find((x) => x.id === step.topicId);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (REVIEWING.current) return;
      if (e.key === 'Enter' && !['TEXTAREA', 'INPUT', 'BUTTON'].includes((e.target as HTMLElement).tagName)) {
        e.preventDefault();
        void ctx.act('next-topic');
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });
  return (
    <div className="py-6">
      <div className="eyebrow">
        Subtopic {(t?.idx ?? 0) + 1} of {ctx.topics.length}
      </div>
      <div className="mt-4 flex items-center gap-4">
        <span className="flex size-12 items-center justify-center rounded-full bg-ink text-on-ink">
          <Check className="size-6" strokeWidth={2.5} />
        </span>
        <div>
          <h1 className="font-serif text-[36px] font-[450] leading-none tracking-[-0.015em]">Mastered.</h1>
          <div className="mt-1.5 text-[14px] text-ink-2">{cleanTitle(step.title)}: every point right.</div>
        </div>
      </div>
      <dl className="mt-8 grid max-w-lg grid-cols-3 gap-px overflow-hidden rounded-xl border border-line bg-line">
        {[
          ['First try', pct(step.firstTry)],
          ['Rounds', String(step.rounds)],
          ['Answered', String(step.answered)],
        ].map(([k, v]) => (
          <div key={k} className="bg-surface px-4 py-3">
            <dt className="text-[11.5px] text-muted">{k}</dt>
            <dd className="num mt-0.5 font-serif text-[24px]">{v}</dd>
          </div>
        ))}
      </dl>
      <p className="mt-5 max-w-[56ch] text-[13.5px] text-muted">
        {step.testedOut
          ? 'Tested out: you already knew it.'
          : step.rounds <= 1
            ? 'A perfect first round.'
            : `${step.rounds} rounds. Each miss was fixed with a new question, which is how mastery is built.`}{' '}
        It will come back in later quizzes and reviews so it stays fresh.
      </p>
      <div className="mt-8 flex flex-wrap items-center gap-3">
        <Button variant="primary" size="lg" loading={ctx.busy} onClick={() => ctx.act('next-topic')}>
          {step.next ? 'Next subtopic' : 'Start the chapter check'} <ArrowRight className="size-4" /> <Kbd dark>↵</Kbd>
        </Button>
        {step.next && <span className="text-[13px] text-muted">Up next: {cleanTitle(step.next.title)}</span>}
      </div>
    </div>
  );
}

// ================================================================= finale
function FinaleQuestion({ step, ctx }: { step: StepOf<'finale-question'>; ctx: Ctx }) {
  const a = useAnswer(step.item);
  const send = async () => {
    const r = await a.submit();
    if (r) void ctx.load();
  };
  useQuestionKeys({ q: step.item.question, response: a.response, setResponse: a.setResponse, revealed: false, onEnter: () => void send() });
  return (
    <>
      <header className="mb-8">
        <div className="eyebrow">Chapter check</div>
        <h1 className="mt-1.5 font-serif text-[28px] font-[450] leading-tight">Everything, mixed together</h1>
        <p className="mt-1 max-w-[60ch] text-[13px] text-muted">
          Like a real test: no feedback until the end, and questions from every subtopic in mixed order. Anything you miss gets fixed afterwards.
        </p>
      </header>
      <div className="mb-6">
        <div className="flex text-[12.5px]">
          <span className="num text-muted">
            {step.index + 1} of {step.total}
          </span>
        </div>
        <Meter value={step.index / step.total} className="mt-2" />
      </div>
      <QuestionView q={step.item.question} deckId={ctx.deckId} response={a.response} onChange={a.setResponse} reveal={null} />
      <div className="mt-8 flex items-center gap-2">
        <Button variant="primary" size="lg" disabled={!isAnswered(step.item.question, a.response)} loading={a.sending} onClick={send}>
          {step.index + 1 >= step.total ? 'Submit and see results' : 'Submit answer'} <Kbd dark>↵</Kbd>
        </Button>
        <Button variant="ghost" size="lg" className="ml-auto text-muted" disabled={a.sending} onClick={async () => (await a.submit({ giveUp: true })) && void ctx.load()}>
          I don’t know
        </Button>
      </div>
    </>
  );
}

function FinaleResults({ step, ctx }: { step: StepOf<'finale-results'>; ctx: Ctx }) {
  const missed = step.total - step.correct;
  const [filter, setFilter] = useState<'missed' | 'all'>(missed ? 'missed' : 'all');
  const list = step.results.filter((r) => filter === 'all' || !r.reveal.correct);
  return (
    <>
      <div className="eyebrow">Chapter check · results</div>
      <div className="mt-3 flex items-end gap-4">
        <div className="num font-serif text-[56px] leading-none">
          {step.correct}
          <span className="text-faint">/{step.total}</span>
        </div>
        <div className="pb-1.5 text-[14px] text-ink-2">{missed ? `${missed} to fix, then the chapter is done.` : 'Perfect. You know this chapter.'}</div>
      </div>
      <div className="mt-6 flex flex-wrap items-center gap-3">
        <Button variant="primary" size="lg" loading={ctx.busy} onClick={() => ctx.act('fixup')}>
          {missed ? `Fix the ${missed} I missed` : 'Finish the chapter'} <ArrowRight className="size-4" />
        </Button>
        {missed > 0 && (
          <button className="text-[12.5px] text-muted underline decoration-line-strong underline-offset-2 hover:text-ink" onClick={() => setFilter(filter === 'all' ? 'missed' : 'all')}>
            {filter === 'all' ? 'Show only missed' : 'Show all answers'}
          </button>
        )}
      </div>
      <div className="mt-8 space-y-6">
        {list.map((r, i) => (
          <div key={r.itemId} className="rounded-xl border border-line bg-surface p-5">
            <div className="mb-2 text-[11.5px] text-faint">{cleanTitle(r.topic)}</div>
            <QuestionView q={r.question} deckId={ctx.deckId} response={r.response} onChange={() => {}} reveal={r.reveal as Reveal} size="md" number={i + 1} />
          </div>
        ))}
      </div>
    </>
  );
}

// ================================================================= done
function Done({ step, ctx, view }: { step: StepOf<'done'>; ctx: Ctx; view: SavantView }) {
  const stages = [1, 3, 7];
  const rl = step.relearn;
  return (
    <div className="py-4">
      <div className="eyebrow">Savant Mode</div>
      <h1 className="mt-2 font-serif text-[40px] font-[450] leading-none tracking-[-0.015em]">Chapter complete.</h1>
      <p className="mt-3 max-w-[60ch] text-[14.5px] text-ink-2">
        You got every point in <b>{view.course.title}</b> right, subtopic by subtopic, then all together.
      </p>
      <dl className="mt-8 grid max-w-2xl grid-cols-2 gap-px overflow-hidden rounded-xl border border-line bg-line sm:grid-cols-4">
        {[
          ['Subtopics', String(step.topics)],
          ['Points learned', String(step.points)],
          ['First-try accuracy', step.firstTry === null ? '—' : pct(step.firstTry)],
          ['Chapter check', step.finale ? `${step.finale.correct}/${step.finale.total}` : '—'],
        ].map(([k, v]) => (
          <div key={k} className="bg-surface px-4 py-3">
            <dt className="text-[11.5px] text-muted">{k}</dt>
            <dd className="num mt-0.5 font-serif text-[24px]">{v}</dd>
          </div>
        ))}
      </dl>

      <section className="mt-10 max-w-2xl">
        <h2 className="text-[13px] font-semibold">Make it last</h2>
        <p className="mt-1 text-[13px] text-muted">Short reviews spread over the next week are what turn “I know it today” into “I still know it next month”. Each one is quick, and gets quicker.</p>
        <ol className="mt-4 grid grid-cols-3 gap-2">
          {stages.map((d, i) => {
            const state = i < rl.stage ? 'done' : i === rl.stage ? (rl.isDue ? 'due' : 'next') : 'later';
            return (
              <li key={d} className={`rounded-lg border px-3.5 py-3 ${state === 'due' ? 'border-ink bg-mark' : state === 'done' ? 'border-line bg-paper' : 'border-line bg-surface'}`}>
                <div className="flex items-center gap-1.5 text-[12.5px] font-semibold">
                  {state === 'done' && <Check className="size-3.5" strokeWidth={2.5} />}Review {i + 1}
                </div>
                <div className="mt-0.5 text-[12px] text-muted">
                  {state === 'done' ? 'Done' : state === 'due' ? 'Due now' : state === 'next' ? `Due ${relTime(rl.due)}` : `${d} days after the last`}
                </div>
              </li>
            );
          })}
        </ol>
        {rl.stage < rl.total ? (
          <div className="mt-4 flex flex-wrap items-center gap-3">
            <Button variant={rl.isDue ? 'primary' : 'secondary'} size={rl.isDue ? 'lg' : 'md'} loading={ctx.busy} onClick={() => ctx.act('start-relearn')}>
              {rl.isDue ? `Start review ${rl.stage + 1}` : 'Review early'}
            </Button>
            {!rl.isDue && <span className="text-[12px] text-faint">Works best when it’s due, after a little forgetting.</span>}
          </div>
        ) : (
          <p className="mt-4 text-[13px] text-ink-2">All three reviews done. Your flashcards keep it going from here.</p>
        )}
      </section>

      <section className="mt-10 grid max-w-2xl gap-3 sm:grid-cols-2">
        <Link to={paths.guide(ctx.deckId)} className="panel group p-4 transition hover:border-line-strong">
          <div className="text-[14px] font-semibold group-hover:underline">Chapter notes →</div>
          <div className="mt-0.5 text-[12.5px] text-muted">Every subtopic’s summary and key terms, saved in Guide.</div>
        </Link>
        <Link to={paths.cards(ctx.deckId)} className="panel group p-4 transition hover:border-line-strong">
          <div className="text-[14px] font-semibold group-hover:underline">Flashcards{step.cardsAdded ? ` (+${step.cardsAdded})` : ''} →</div>
          <div className="mt-0.5 text-[12.5px] text-muted">{step.cardsAdded ? 'Cards for the points you found hardest, on a spaced schedule.' : 'Nothing was hard enough to need a card.'}</div>
        </Link>
      </section>

      {step.struggled.length > 0 && (
        <section className="mt-8 max-w-2xl">
          <h2 className="text-[13px] font-semibold">Hardest points</h2>
          <div className="mt-2 flex flex-wrap gap-1.5">
            {step.struggled.map((s) => (
              <span key={s.label} className="rounded-full border border-line bg-surface px-2.5 py-1 text-[12px]">
                {s.label} <span className="text-faint">· {s.misses}×</span>
              </span>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}

// ================================================================= look back at a finished step (read-only)
function TopicReview({ ctx, review }: { ctx: Ctx; review: Review }) {
  const topic = ctx.topics.find((t) => t.id === review.topicId) ?? null;
  const [data, setData] = useState<SavantReview | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    let on = true;
    api<SavantReview>(`/savant/topics/${review.topicId}/review`)
      .then((d) => on && setData(d))
      .catch((e: Error) => on && setErr(e.message));
    return () => {
      on = false;
    };
  }, [review.topicId]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !document.querySelector('[role="dialog"]')) ctx.openReview(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [ctx]);
  if (!topic) return null;

  const isCurrent = topic.status === 'current';
  const liveLabel = PHASES[Math.min(phaseIndex(topic.phase), 3)].label;
  const backLabel = isCurrent ? `Back to ${liveLabel}` : ctx.current ? `Back to ${cleanTitle(ctx.current.title)}` : 'Back';
  const tab = review.tab;
  const avail = (i: number) => !!data && (i === 0 ? data.guesses !== null : i === 1 ? !!data.lesson : !!data.recall);
  const prev = tab > 0 && avail(tab - 1) ? ((tab - 1) as 0 | 1) : null;
  const next = tab < 2 && avail(tab + 1) ? ((tab + 1) as 1 | 2) : null;
  const multi = !!data?.page_to && data.page_to !== data.page_from;
  const pages = data?.page_from ? `${multi ? 'pp.' : 'p.'} ${data.page_from + ctx.offset}${multi ? `–${data.page_to! + ctx.offset}` : ''}` : '';

  return (
    <>
      <TopicHeader
        ctx={ctx}
        topic={topic}
        right={
          data?.page_from ? (
            <Link to={paths.file(ctx.deckId, ctx.materialId, { page: data.page_from })} className="inline-flex items-center gap-1.5 text-[12.5px] text-muted hover:text-ink">
              <BookOpen className="size-3.5" /> Source {pages}
            </Link>
          ) : null
        }
      />
      <div className="mb-8 flex flex-wrap items-center gap-x-4 gap-y-3 rounded-xl border border-line bg-paper px-4 py-3">
        <History className="size-4 shrink-0 text-muted" />
        <p className="min-w-0 flex-1 text-[13px] leading-snug text-ink-2">
          <span className="font-semibold text-ink">Looking back at {PHASES[tab].label}.</span>{' '}
          {isCurrent ? `Your place in ${liveLabel} is saved, including anything you’d typed.` : 'You’ve mastered this subtopic. This is just for review.'}
        </p>
        <Button variant="primary" size="sm" onClick={() => ctx.openReview(null)}>
          {backLabel} <ArrowRight className="size-3.5" />
        </Button>
      </div>

      {err ? (
        <p className="rounded-lg bg-bad-bg px-4 py-3 text-[13.5px] text-bad">{err}</p>
      ) : !data ? (
        <Loading />
      ) : tab === 0 ? (
        <GuessReview data={data} ctx={ctx} />
      ) : tab === 1 ? (
        data.lesson ? (
          <>
            <div className="space-y-10">
              {lessonSegments(data.lesson, ctx).map((sg) => (
                <div key={sg.key}>{sg.node}</div>
              ))}
            </div>
            {data.model && (
              <p className="mt-8 text-[12px] text-faint">
                Written by {data.model}
                {pages ? `, only from ${pages}` : ''}
              </p>
            )}
          </>
        ) : (
          <ReviewEmpty>{data.testedOut ? 'You’re testing out of this subtopic, so the lesson opens only if you miss something.' : 'There’s no lesson to show yet.'}</ReviewEmpty>
        )
      ) : data.recall ? (
        <RecallLookBack recall={data.recall} />
      ) : (
        <ReviewEmpty>You haven’t done the recall step for this subtopic.</ReviewEmpty>
      )}

      {data && (
        <div className="mt-10 flex flex-wrap items-center gap-2 border-t border-line pt-6">
          {prev !== null && (
            <Button variant="ghost" onClick={() => ctx.openReview({ topicId: topic.id, tab: prev })}>
              <ArrowLeft className="size-3.5" /> {PHASES[prev].label}
            </Button>
          )}
          {next !== null && (
            <Button variant="secondary" onClick={() => ctx.openReview({ topicId: topic.id, tab: next })}>
              {PHASES[next].label} <ArrowRight className="size-3.5" />
            </Button>
          )}
          <Button variant="primary" className="ml-auto" onClick={() => ctx.openReview(null)}>
            {backLabel} <ArrowRight className="size-3.5" />
          </Button>
        </div>
      )}
    </>
  );
}

function ReviewEmpty({ children }: { children: ReactNode }) {
  return <div className="rounded-xl border border-dashed border-line-strong px-6 py-10 text-center text-[14px] text-muted">{children}</div>;
}

function GuessReview({ data, ctx }: { data: SavantReview; ctx: Ctx }) {
  const g = data.guesses ?? [];
  if (!g.length) return <ReviewEmpty>{data.testedOut ? 'No guesses here: you chose “I already know this, test me”.' : 'No guesses were saved for this subtopic.'}</ReviewEmpty>;
  const right = g.filter((x) => x.reveal.correct).length;
  return (
    <>
      <h2 className="font-serif text-[22px]">Your guesses before the lesson</h2>
      <p className="mt-1 text-[13.5px] text-muted">
        {right} of {g.length} right. These never counted. Compare what you guessed with what you know now.
      </p>
      <div className="mt-6 space-y-6">
        {g.map((x, i) => (
          <div key={x.itemId} className="rounded-xl border border-line bg-surface p-5">
            <QuestionView q={x.question} deckId={ctx.deckId} response={x.response} onChange={() => {}} reveal={x.reveal} size="md" number={i + 1} />
          </div>
        ))}
      </div>
    </>
  );
}

function RecallLookBack({ recall }: { recall: NonNullable<SavantReview['recall']> }) {
  const fb = recall.feedback && recall.feedback.text === recall.text ? recall.feedback : null;
  return (
    <>
      <h2 className="font-serif text-[22px]">What you remembered</h2>
      {recall.text ? (
        <blockquote className="mt-4 whitespace-pre-wrap rounded-xl border border-line bg-surface px-5 py-4 font-serif text-[16px] leading-relaxed text-ink-2">{recall.text}</blockquote>
      ) : (
        <p className="mt-2 text-[13.5px] text-muted">You didn’t write anything down for this one.</p>
      )}
      {fb && <RecallReport fb={fb} />}
      <div className="mt-8">
        <div className="eyebrow">Summary · what you must remember</div>
        <SummaryList items={recall.summary} />
      </div>
    </>
  );
}
