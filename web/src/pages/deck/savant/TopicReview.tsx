import { t as lt, tf } from '../../../i18n';
import { useEffect, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { ArrowLeft, ArrowRight, BookOpen, History } from 'lucide-react';
import { api, type SavantReview } from '../../../api';
import { paths } from '../../../paths';
import { Button, Loading } from '../../../components/ui';
import { QuestionView } from '../../../components/QuestionView';
import { PHASES, SummaryList, cleanTitle, phaseIndex, type Ctx, type Review } from './shared';
import { RecallReport } from './RecallStep';
import { TopicHeader } from './ChapterMap';
import { lessonSegments } from './LessonStep';

export function TopicReview({ ctx, review }: { ctx: Ctx; review: Review }) {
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
  const liveLabel = lt('sv.phase.' + PHASES[Math.min(phaseIndex(topic.phase), 3)].id);
  const backLabel = isCurrent ? tf('tr.backToPhase', { phase: liveLabel }) : ctx.current ? tf('tr.backToTitle', { title: cleanTitle(ctx.current.title) }) : lt('action.back');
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
              <BookOpen className="size-3.5" /> {lt('ls.source')} {pages}
            </Link>
          ) : null
        }
      />
      <div className="mb-8 flex flex-wrap items-center gap-x-4 gap-y-3 rounded-xl border border-line bg-surface px-4 py-3 shadow-xs">
        <History className="size-4 shrink-0 text-muted" />
        <p className="min-w-0 flex-1 text-[13px] leading-snug text-ink-2">
          <span className="font-semibold text-ink">
            {lt('tr.lookingBackAt')} {lt('sv.phase.' + PHASES[tab].id)}.
          </span>{' '}
          {isCurrent ? tf('tr.placeSaved', { phase: liveLabel }) : lt('tr.masteredReview')}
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
                {lt('ls.writtenBy')} {data.model}
                {pages ? tf('ls.onlyFrom', { pages }) : ''}
              </p>
            )}
          </>
        ) : (
          <ReviewEmpty>{data.testedOut ? lt('tr.testingOut') : lt('tr.noLesson')}</ReviewEmpty>
        )
      ) : data.recall ? (
        <RecallLookBack recall={data.recall} />
      ) : (
        <ReviewEmpty>{lt('tr.noRecall')}</ReviewEmpty>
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

export function ReviewEmpty({ children }: { children: ReactNode }) {
  return <div className="rounded-xl border border-dashed border-line-strong px-6 py-10 text-center text-[14px] text-muted">{children}</div>;
}

export function GuessReview({ data, ctx }: { data: SavantReview; ctx: Ctx }) {
  const g = data.guesses ?? [];
  if (!g.length) return <ReviewEmpty>{data.testedOut ? lt('tr.noGuessesTested') : lt('tr.noGuessesSaved')}</ReviewEmpty>;
  const right = g.filter((x) => x.reveal.correct).length;
  return (
    <>
      <h2 className="font-serif text-[22px]">{lt('tr.guessesBefore')}</h2>
      <p className="mt-1 text-[13.5px] text-muted">
        {right} {lt('tt.of')} {g.length} {lt('tr.neverCounted')}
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

export function RecallLookBack({ recall }: { recall: NonNullable<SavantReview['recall']> }) {
  const fb = recall.feedback && recall.feedback.text === recall.text ? recall.feedback : null;
  return (
    <>
      <h2 className="font-serif text-[22px]">{lt('tr.whatRemembered')}</h2>
      {recall.text ? (
        <blockquote className="mt-4 whitespace-pre-wrap rounded-xl border border-line bg-surface px-5 py-4 font-serif text-[16px] leading-relaxed text-ink-2">{recall.text}</blockquote>
      ) : (
        <p className="mt-2 text-[13.5px] text-muted">{lt('tr.nothingWritten')}</p>
      )}
      {fb && <RecallReport fb={fb} />}
      <div className="mt-8">
        <div className="eyebrow">{lt('rc.summaryMust')}</div>
        <SummaryList items={recall.summary} />
      </div>
    </>
  );
}
