import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Rich } from '../../../components/Rich';
import { ArrowRight, BookOpen, RotateCcw } from 'lucide-react';
import { type Reveal } from '../../../api';
import { paths } from '../../../paths';
import { Button, Meter } from '../../../components/ui';
import { QuestionView, isAnswered } from '../../../components/QuestionView';
import { Kbd, REVIEWING, cleanTitle, md, useAnswer, useQuestionKeys, type Ctx, type StepOf } from './shared';
import { TopicHeader } from './ChapterMap';

export function PretestStep({ step, ctx }: { step: StepOf<'pretest'>; ctx: Ctx }) {
  const a = useAnswer(step.item);
  const last = step.index + 1 >= step.total;
  const next = () => void ctx.load();
  useQuestionKeys({ q: step.item.question, response: a.response, setResponse: a.setResponse, revealed: !!a.reveal, onEnter: () => (a.reveal ? next() : void a.submit()) });
  return (
    <>
      <TopicHeader ctx={ctx} />
      {step.index === 0 && !a.reveal && (
        <div className="mb-7 flex flex-wrap items-start gap-4 rounded-xl border border-line bg-surface px-5 py-4 shadow-xs">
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

// ================================================================= mastery question (topic quiz, fix-up, relearning)

export function QuestionStep({ step, ctx }: { step: StepOf<'question'>; ctx: Ctx }) {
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
            <div className="rise rounded-lg border border-line bg-surface px-4 py-3 text-[13.5px] text-ink-2 shadow-xs">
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
export function ReteachStep({ step, ctx }: { step: StepOf<'reteach'>; ctx: Ctx }) {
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
        <div className="prose-doc mt-4 !text-[16px] [&_p]:my-2.5">{md(step.markdown)}</div>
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
export function RoundReview({ step, ctx }: { step: StepOf<'round-review'>; ctx: Ctx }) {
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

// ================================================================= finale

export function FinaleQuestion({ step, ctx }: { step: StepOf<'finale-question'>; ctx: Ctx }) {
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

export function FinaleResults({ step, ctx }: { step: StepOf<'finale-results'>; ctx: Ctx }) {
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
