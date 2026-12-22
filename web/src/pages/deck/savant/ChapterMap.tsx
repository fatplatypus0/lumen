import { type ReactNode } from 'react';
import { Check, Lock, Sparkles } from 'lucide-react';
import { type SavantTopic, type SavantView } from '../../../api';
import { Meter } from '../../../components/ui';
import { PHASES, cleanTitle, phaseIndex, type Ctx } from './shared';
import { t as lt, tf } from '../../../i18n';

export function ChapterMap({ view, ctx }: { view: SavantView; ctx: Ctx }) {
  const { course, topics } = view;
  const mastered = topics.filter((t) => t.status === 'mastered').length;
  const finale = course.status === 'finale' || course.status === 'done';
  const pages = (t: SavantTopic) => (t.page_from ? `p. ${t.page_from + ctx.offset}${t.page_to && t.page_to !== t.page_from ? `–${t.page_to + ctx.offset}` : ''}` : '');
  const phaseLabel = (t: SavantTopic) =>
    t.phase === 'pretest'
      ? lt('cm.guessFirst')
      : t.phase === 'lesson'
        ? lt('sv.phase.lesson')
        : t.phase === 'recall'
          ? lt('sv.phase.recall')
          : t.phase === 'review'
            ? tf('cm.roundReview', { n: t.round })
            : tf('cm.roundN', { n: Math.max(1, t.round) });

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
          {mastered} {lt('tt.of')} {topics.length} {lt('cm.subtopicsMastered')}
        </div>
      </div>

      <nav className="hidden lg:block" aria-label={lt('aria.chapter.map')}>
        <div className="sticky top-6">
          <div className="eyebrow">{lt('cm.chapterMap')}</div>
          <div className="mt-2 flex items-baseline justify-between text-[12.5px]">
            <span className="text-ink-2">
              <span className="num font-semibold text-ink">{mastered}</span> / {topics.length} {lt('cm.masteredWord')}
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
                    className={`relative z-[1] mt-px flex size-[23px] shrink-0 items-center justify-center rounded-full border text-[11px] font-semibold ${
                      t.status === 'mastered' ? 'border-ink bg-ink text-on-ink' : isCur ? 'border-ink bg-mark text-ink' : 'border-line-strong bg-paper text-faint'
                    }`}
                  >
                    {t.status === 'mastered' ? <Check className="size-3" strokeWidth={2.5} /> : t.status === 'locked' ? <Lock className="size-2.5" /> : t.idx + 1}
                  </span>
                  <div className="min-w-0 flex-1">
                    {(t.status === 'mastered' || (isCur && ctx.review)) && !ctx.finale ? (
                      <button
                        type="button"
                        className={`text-left text-[13px] leading-snug underline-offset-2 hover:underline ${isCur ? 'font-semibold text-ink' : ctx.review?.topicId === t.id ? 'font-semibold text-ink' : 'text-ink-2'}`}
                        title={isCur ? lt('cm.backToWhere') : lt('cm.lookBackThis')}
                        onClick={() => ctx.openReview(isCur ? null : { topicId: t.id, tab: 1 })}
                      >
                        {t.title}
                      </button>
                    ) : (
                      <div className={`text-[13px] leading-snug ${isCur ? 'font-semibold text-ink' : t.status === 'mastered' ? 'text-ink-2' : 'text-muted'}`}>{t.title}</div>
                    )}
                    {t.status === 'locked' && (t.blockers?.length ?? 0) > 0 && (
                      <div className="mt-0.5 text-[11.5px] text-mark-strong">
                        {tf('cm.requires', {
                          names:
                            (t.blockers ?? [])
                              .slice(0, 2)
                              .map((b) => b.name)
                              .join(', ') + ((t.blockers?.length ?? 0) > 2 ? ` ${tf('cm.requiresExtra', { n: t.blockers.length - 2 })}` : ''),
                        })}
                      </div>
                    )}
                    <div className="mt-0.5 text-[11.5px] text-faint">
                      {isCur ? (
                        <span className="text-ink-2">
                          {phaseLabel(t)}
                          {t.points > 0 && t.round > 0 ? tf('cm.pointsLine', { ok: t.pointsOk, total: t.points }) : ''}
                        </span>
                      ) : t.status === 'mastered' ? (
                        t.verified ? (
                          <span className="inline-flex items-center gap-1 text-good">
                            <Check className="size-3" strokeWidth={2.5} /> {lt('cm.verifiedLater')}
                          </span>
                        ) : (
                          `${lt('cm.masteredWord2')}${t.round > 1 ? tf('cm.inNRounds', { n: t.round }) : ''} ${lt('cm.verifyTomorrow')}`
                        )
                      ) : (
                        tf('cm.pagesQuestions', { pages: pages(t), n: t.questions })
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
                {course.status === 'done' ? <Check className="size-3" strokeWidth={2.5} /> : <Sparkles className="size-2.5" />}
              </span>
              <div className={`text-[13px] ${finale ? 'font-semibold text-ink' : 'text-muted'}`}>
                {lt('sv.chapterCheck')}
                <div className="mt-0.5 text-[11.5px] font-normal text-faint">{lt('cm.mixedBlurb')}</div>
              </div>
            </li>
          </ol>
        </div>
      </nav>
    </>
  );
}

// ================================================================= header for subtopic steps
export function TopicHeader({ ctx, topic, right }: { ctx: Ctx; topic?: SavantTopic; right?: ReactNode }) {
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
          {lt('fin.subtopic')} {t.idx + 1} {lt('tt.of')} {ctx.topics.length}
        </div>
        <div className="ml-auto">{right}</div>
      </div>
      <h1 className="mt-1.5 font-serif text-[30px] font-[450] leading-[1.15] tracking-[-0.015em]">{cleanTitle(t.title)}</h1>
      <nav aria-label={lt('aria.subtopic.steps')}>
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
                  title={
                    ahead
                      ? tf('cm.finishFirst', { phase: lt('sv.phase.' + PHASES[liveTab].id) })
                      : isLive && viewing !== null
                        ? lt('cm.backToWhere')
                        : back && i !== selected
                          ? tf('cm.lookBackAt', { phase: lt('sv.phase.' + p.id) })
                          : undefined
                  }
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
                  {lt('sv.phase.' + p.id)}
                  {isLive && viewing !== null && <span className="ml-0.5 size-1.5 rounded-full bg-mark-strong" aria-label={lt('aria.you.are.here')} />}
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
