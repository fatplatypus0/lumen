import { useEffect } from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight, Check } from 'lucide-react';
import { pct, type SavantView } from '../../../api';
import { paths } from '../../../paths';
import { Button } from '../../../components/ui';
import { relTime } from '../Savant';
import { Kbd, REVIEWING, cleanTitle, type Ctx, type StepOf } from './shared';

export function Mastered({ step, ctx }: { step: StepOf<'mastered'>; ctx: Ctx }) {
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

// ================================================================= done

export function Done({ step, ctx, view }: { step: StepOf<'done'>; ctx: Ctx; view: SavantView }) {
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
