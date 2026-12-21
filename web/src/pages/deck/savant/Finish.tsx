import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight, Check, Sparkles } from 'lucide-react';
import { api, pct, type RecallFeedback, type SavantView } from '../../../api';
import { paths } from '../../../paths';
import { Button } from '../../../components/ui';
import { relTime } from '../Savant';
import { RecallReport } from './RecallStep';
import { Kbd, REVIEWING, cleanTitle, type Ctx, type StepOf } from './shared';
import { useCountUp } from '../../../motion';
import { t as lt, tn, tf } from '../../../i18n';

export function Mastered({ step, ctx }: { step: StepOf<'mastered'>; ctx: Ctx }) {
  const t = ctx.topics.find((x) => x.id === step.topicId);
  const firstTryShown = useCountUp(Math.round(step.firstTry * 100), 800);
  const answeredShown = useCountUp(step.answered, 800);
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
        {lt('fin.subtopic')} {(t?.idx ?? 0) + 1} {lt('tt.of')} {ctx.topics.length}
      </div>
      <div className="mt-4 flex items-center gap-4">
        <span className="pop relative flex size-12 items-center justify-center rounded-full bg-ink text-on-ink shadow-md">
          <span aria-hidden className="halo absolute inset-0 rounded-full border-2 border-mark-strong" />
          <Check className="draw-check size-6" strokeWidth={2.5} />
        </span>
        <div className="rise" style={{ animationDelay: '0.12s' }}>
          <h1 className="font-serif text-[34px] font-[450] leading-none tracking-[-0.015em]">{lt('fin.masteredDot')}</h1>
          <div className="mt-1.5 text-[14px] text-ink-2">
            {cleanTitle(step.title)}
            {lt('fin.everyPoint')}
          </div>
        </div>
      </div>
      <dl className="mt-8 grid max-w-lg grid-cols-3 gap-px overflow-hidden rounded-xl border border-line bg-line shadow-xs">
        {[
          [lt('fin.firstTry'), `${firstTryShown}%`],
          [lt('fin.rounds'), String(step.rounds)],
          [lt('fin.answered'), String(answeredShown)],
        ].map(([k, v], i) => (
          <div key={k} className="rise bg-surface px-4 py-3" style={{ animationDelay: `${0.2 + i * 0.07}s` }}>
            <dt className="text-[11.5px] text-muted">{k}</dt>
            <dd className="num mt-0.5 font-serif text-[24px]">{v}</dd>
          </div>
        ))}
      </dl>
      <p className="mt-5 max-w-[56ch] text-[13.5px] text-muted">
        {step.testedOut ? lt('fin.testedOut') : step.rounds <= 1 ? lt('fin.perfectRound') : tf('fin.roundsBuilt', { n: step.rounds })} {lt('fin.comesBack')}
      </p>
      <div className="mt-8 flex flex-wrap items-center gap-3">
        <Button variant="primary" size="lg" loading={ctx.busy} onClick={() => ctx.act('next-topic')}>
          {step.next ? lt('fin.nextSubtopic') : lt('fin.startChapterCheck')} <ArrowRight className="size-4" /> <Kbd dark>↵</Kbd>
        </Button>
        {step.next && (
          <span className="text-[13px] text-muted">
            {lt('fin.upNext')} {cleanTitle(step.next.title)}
          </span>
        )}
      </div>
    </div>
  );
}

// ================================================================= done

export function Done({ step, ctx, view }: { step: StepOf<'done'>; ctx: Ctx; view: SavantView }) {
  const rl = step.relearn;
  const more = !!rl.due; // another review session is scheduled
  const stages = rl.total === null ? null : [1, 3, 7, 14, 30, 60].slice(0, rl.total);
  return (
    <div className="py-4">
      <div className="eyebrow">{lt('sv.modeTitle')}</div>
      <h1 className="rise mt-2 font-serif text-[40px] font-[450] leading-none tracking-[-0.015em]">{lt('fin.chapterComplete')}</h1>
      <p className="mt-3 max-w-[60ch] text-[14px] text-ink-2">
        {lt('fin.gotEveryHead')} <b>{view.course.title}</b> {lt('fin.gotEveryTail')}
      </p>
      <dl className="mt-8 grid max-w-2xl grid-cols-2 gap-px overflow-hidden rounded-xl border border-line bg-line shadow-xs sm:grid-cols-4">
        {[
          [lt('fin.subtopics'), String(step.topics)],
          [lt('fin.pointsLearned'), String(step.points)],
          [lt('fin.firstTryAcc'), step.firstTry === null ? '—' : pct(step.firstTry)],
          [lt('sv.chapterCheck'), step.finale ? `${step.finale.correct}/${step.finale.total}` : '—'],
        ].map(([k, v], i) => (
          <div key={k} className="rise bg-surface px-4 py-3" style={{ animationDelay: `${0.12 + i * 0.07}s` }}>
            <dt className="text-[11.5px] text-muted">{k}</dt>
            <dd className="num mt-0.5 font-serif text-[24px]">{v}</dd>
          </div>
        ))}
      </dl>

      <section className="mt-10 max-w-2xl">
        <h2 className="text-[13px] font-semibold">{lt('fin.makeItLast')}</h2>
        <p className="mt-1 text-[13px] text-muted">{rl.openEnded ? tf('fin.makeLast', { date: rl.examDate ? ` (${rl.examDate})` : '' }) : lt('fin.spacedReviews')}</p>
        {step.verified.points > 0 && (
          <p className="mt-2 inline-flex items-center gap-1.5 rounded-full border border-line bg-surface px-2.5 py-1 text-[12px] text-ink-2">
            <Check className="size-3.5 text-good" strokeWidth={2.5} /> {step.verified.points} {lt('tt.of')} {step.verified.total} {lt('fin.verifiedLater')}
          </p>
        )}
        {stages && (
          <ol className="mt-4 grid grid-cols-3 gap-2 sm:grid-cols-6">
            {stages.map((d, i) => {
              const state = i < rl.stage ? 'done' : i === rl.stage && more ? (rl.isDue ? 'due' : 'next') : 'later';
              return (
                <li key={d} className={`rounded-lg border px-3 py-2.5 ${state === 'due' ? 'border-ink bg-mark' : state === 'done' ? 'border-line bg-paper' : 'border-line bg-surface'}`}>
                  <div className="flex items-center gap-1.5 text-[12px] font-semibold">
                    {state === 'done' && <Check className="size-3.5" strokeWidth={2.5} />}#{i + 1}
                  </div>
                  <div className="mt-0.5 text-[11.5px] text-muted">
                    {state === 'done' ? lt('fin.done') : state === 'due' ? lt('fin.dueNow') : state === 'next' ? tf('fin.dueAt', { when: relTime(rl.due) }) : `+${d}d`}
                  </div>
                </li>
              );
            })}
          </ol>
        )}
        {rl.openEnded && more && (
          <p className="mt-3 text-[12.5px] text-muted">
            {tn('fin.reviewsDone', rl.stage)}
            {rl.stage + 1} {lt('fin.due')} {rl.isDue ? lt('fin.now') : relTime(rl.due)}
          </p>
        )}
        {more ? (
          <div className="mt-4 flex flex-wrap items-center gap-3">
            <Button variant={rl.isDue ? 'primary' : 'secondary'} size={rl.isDue ? 'lg' : 'md'} loading={ctx.busy} onClick={() => ctx.act('start-relearn')}>
              {rl.isDue ? tf('fin.startReviewN', { n: rl.stage + 1 }) : lt('fin.reviewEarly')}
            </Button>
            {!rl.isDue && <span className="text-[12px] text-faint">{lt('fin.worksBest')}</span>}
          </div>
        ) : (
          <p className="mt-4 text-[13px] text-ink-2">{rl.openEnded ? lt('fin.examDay') : lt('fin.allReviewsDone')}</p>
        )}
      </section>

      <TeachBack step={step} view={view} ctx={ctx} />

      <section className="mt-10 grid max-w-2xl gap-3 sm:grid-cols-2">
        <Link to={paths.guide(ctx.deckId)} className="panel group p-4 transition hover:border-line-strong">
          <div className="text-[14px] font-semibold group-hover:underline">{lt('fin.chapterNotes')}</div>
          <div className="mt-0.5 text-[12.5px] text-muted">{lt('fin.chapterNotesBlurb')}</div>
        </Link>
        <Link to={paths.cards(ctx.deckId)} className="panel group p-4 transition hover:border-line-strong">
          <div className="text-[14px] font-semibold group-hover:underline">
            {lt('fin.flashcards')}
            {step.cardsAdded ? ` (+${step.cardsAdded})` : ''} →
          </div>
          <div className="mt-0.5 text-[12.5px] text-muted">{step.cardsAdded ? lt('fin.cardEveryPoint') : lt('fin.cardsExist')}</div>
        </Link>
      </section>

      {step.struggled.length > 0 && (
        <section className="mt-8 max-w-2xl">
          <h2 className="text-[13px] font-semibold">{lt('fin.hardestPoints')}</h2>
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

// ================================================================= teach-back

/**
 * Generative step: explain the whole chapter from memory, in your own words, as if to a
 * classmate. The AI grades it against every learning point; correct explanations given on a
 * later day than mastery count as verified.
 */
function TeachBack({ step, view, ctx }: { step: StepOf<'done'>; view: SavantView; ctx: Ctx }) {
  const saved = step.teachback;
  // Explaining a whole chapter is a long write — keep a local draft across refreshes.
  const draftKey = `lumen-teachback-${view.course.id}`;
  const [text, setText] = useState(() => {
    try {
      return saved?.text || localStorage.getItem(draftKey) || '';
    } catch {
      return saved?.text ?? '';
    }
  });
  useEffect(() => {
    try {
      if (text && text !== saved?.text) localStorage.setItem(draftKey, text);
      else localStorage.removeItem(draftKey);
    } catch {
      /* ignore */
    }
  }, [text, saved?.text, draftKey]);
  const [mode, setMode] = useState<'write' | 'checking' | 'result'>(saved ? 'result' : 'write');
  const [feedback, setFeedback] = useState<RecallFeedback | null>(saved);
  const [error, setError] = useState<string | null>(null);
  const words = text.trim().split(/\s+/).filter(Boolean).length;

  const check = async () => {
    if (words < 10 || mode === 'checking') return;
    setError(null);
    setMode('checking');
    try {
      const fb = await api<RecallFeedback>(`/savant/${view.course.id}/teachback`, { body: { text } });
      try {
        localStorage.removeItem(draftKey); // the server has it now
      } catch {
        /* ignore */
      }
      setFeedback(fb);
      setMode('result');
      void ctx.load(); // refresh verified counts
    } catch (e) {
      setError((e as Error).message);
      setMode('write');
    }
  };

  return (
    <section className="mt-10 max-w-2xl">
      <h2 className="text-[13px] font-semibold">{lt('fin.teachBack')}</h2>
      <p className="mt-1 text-[13px] text-muted">{lt('fin.teachBlurb')}</p>
      <textarea
        className={`input mt-4 font-serif text-[16px] leading-relaxed ${mode === 'write' ? 'min-h-44' : 'min-h-24 opacity-80'}`}
        placeholder={lt('ph.start.with.the.big.idea.then.work.through.each.subtopic')}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
            e.preventDefault();
            void check();
          }
        }}
        disabled={mode !== 'write'}
      />
      {error && (
        <div role="alert" className="mt-3 rounded-lg border border-bad/30 bg-bad-bg px-4 py-3 text-[13.5px] leading-relaxed">
          <div className="font-semibold text-bad">{lt('fin.aiCantCheck')}</div>
          <div className="mt-0.5 text-ink-2">{error}</div>
        </div>
      )}
      {mode === 'write' && (
        <div className="mt-3 flex flex-wrap items-center gap-3">
          <Button variant="primary" disabled={words < 10} onClick={() => void check()}>
            <Sparkles className="size-4" /> {lt('fin.checkExplanation')}
          </Button>
          <span className="text-[12px] text-faint">{words < 10 ? lt('fin.fewSentences') : lt('fin.submitHint')}</span>
        </div>
      )}
      {mode === 'checking' && <p className="mt-3 animate-pulse text-[13.5px] text-muted">{lt('fin.readingExplanation')}</p>}
      {mode === 'result' && feedback && (
        <>
          <RecallReport fb={feedback} />
          <div className="mt-4">
            <Button
              variant="secondary"
              onClick={() => {
                setMode('write');
                setFeedback(null);
              }}
            >
              {lt('fin.explainAgain')}
            </Button>
          </div>
        </>
      )}
    </section>
  );
}
