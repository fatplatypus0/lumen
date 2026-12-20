import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { RotateCcw } from 'lucide-react';
import { api, type SavantStep, type SavantView } from '../../api';
import { paths } from '../../paths';
import { Button, Indeterminate, Loading, btn, useToast } from '../../components/ui';
import { useDeck } from './DeckLayout';
import { Center, REVIEWING, keyOf, type Act, type Ctx, type Review } from './savant/shared';
import { ChapterMap, TopicHeader } from './savant/ChapterMap';
import { OutlineReview } from './savant/OutlineReview';
import { LessonStep } from './savant/LessonStep';
import { RecallStep } from './savant/RecallStep';
import { FinaleQuestion, FinaleResults, PretestStep, QuestionStep, ReteachStep, RoundReview } from './savant/QuestionSteps';
import { Done, Mastered } from './savant/Finish';
import { TopicReview } from './savant/TopicReview';
import { t as lt } from '../../i18n';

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

  useEffect(() => {
    const kind = view?.step.kind;
    if (kind === 'outlining' || kind === 'preparing') {
      const t = setTimeout(load, 1500);
      return () => clearTimeout(t);
    }
  }, [view, load]);

  const stepKey = view ? keyOf(view.step) : '';
  useEffect(() => {
    setReview(null); // progress moved on: always show the live step
    top.current?.scrollIntoView({ block: 'start', behavior: 'smooth' });
    // eslint-disable-next-line react/exhaustive-effect-dependencies -- stepKey is the intentional trigger: reset review + scroll to the live step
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
          <BreakBanner answered={view.answeredToday} />
          {ctx.review && <TopicReview key={ctx.review.topicId} ctx={ctx} review={ctx.review} />}
          <div hidden={!!ctx.review}>
            <StepView step={step} ctx={ctx} view={view} />
          </div>
        </main>
      </div>
    </div>
  );
}

function StepView({ step, ctx, view }: { step: SavantStep; ctx: Ctx; view: SavantView }) {
  switch (step.kind) {
    case 'outlining':
      return (
        <Center title={lt('title.reading.the.chapter')}>
          Finding its natural subtopics so you can learn them one at a time.
          <Indeterminate className="mx-auto mt-6 max-w-48" />
        </Center>
      );
    case 'error':
      return (
        <Center title={step.ai ? 'The AI couldn’t read this chapter.' : 'Savant couldn’t build this chapter.'}>
          <span className="text-bad">{step.message}</span>
          {step.ai && <span className="mt-2 block">Nothing was made offline. Savant only uses your AI provider.</span>}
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
            <div className="font-serif text-[22px]">Writing your lesson and questions…</div>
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
            {step.ai && <p className="mt-2 text-[13px] text-muted">Savant needs an AI provider for this step, so you won’t get a lower-quality lesson without knowing it.</p>}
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

/**
 * Session hygiene: learning quality drops sharply in long marathon sessions, and spacing beats
 * massing — after 40 answered questions in one day, suggest coming back tomorrow (dismissable).
 */
function BreakBanner({ answered }: { answered: number }) {
  const [dismissed, setDismissed] = useState(false);
  if (answered < 40 || dismissed) return null;
  return (
    <div className="mb-6 flex items-start gap-3 rounded-xl border border-line bg-paper px-4 py-3 text-[13px] leading-relaxed">
      <span aria-hidden className="mt-0.5">
        ☕
      </span>
      <div className="min-w-0 flex-1 text-ink-2">
        <b>{answered} questions today — a break would do more than more questions.</b> What you learned needs sleep to consolidate, and tomorrow’s review will teach you more than pushing on tonight.
      </div>
      <button type="button" className="shrink-0 text-[12px] font-medium text-muted hover:text-ink" onClick={() => setDismissed(true)}>
        Keep going
      </button>
    </div>
  );
}
