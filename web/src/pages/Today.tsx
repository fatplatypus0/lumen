import { useLocale } from '../i18n';
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight, BookOpenCheck, Check, ChevronRight, Crosshair, Layers, PencilLine, RotateCcw } from 'lucide-react';
import { api, type TodayDeck, type TodayPlan } from '../api';
import { paths } from '../paths';
import { Cover, Empty, Meter, Skeleton, Spinner, btn } from '../components/ui';
import { useTitle } from '../title';

/** The planner's answer to "what should I do right now": every deck's due work,
 * exam countdowns, and the daily quotas the server computed backwards from exam
 * dates — each line a single click into the right study session. */
export default function Today() {
  const { t } = useLocale();
  useTitle('Today');
  const [plan, setPlan] = useState<TodayPlan | null>(null);

  useEffect(() => {
    let pollTimer: ReturnType<typeof setTimeout>;
    let alive = true;
    const load = () =>
      api<TodayPlan>('/today').then((p) => {
        if (!alive) return;
        setPlan(p);
        if (p.decks.some((d) => d.processing)) pollTimer = setTimeout(load, 2500);
      });
    load().catch(() => setPlan({ date: new Date().toISOString().slice(0, 10), decks: [] }));
    return () => {
      alive = false;
      clearTimeout(pollTimer);
    };
  }, []);

  if (plan === null) return <TodaySkeleton />;
  if (plan.decks.length === 0)
    return (
      <div className="mx-auto max-w-5xl px-5 pb-20 pt-10 md:px-8">
        <Header date={plan.date} />
        <div className="mt-8">
          <Empty
            title={t('title.nothing.planned.yet')}
            action={
              <Link to={paths.newDeck()} className={btn('primary')}>
                Create a deck
              </Link>
            }
          >
            Once you have a deck, this page becomes your daily plan — due cards, exam countdowns, and how much to study each day.
          </Empty>
        </div>
      </div>
    );

  const totals = plan.decks.reduce(
    (a, d) => {
      const pts = deckTasks(d);
      a.remaining += pts.reduce((s, x) => s + x.count, 0);
      a.minutes += pts.reduce((s, x) => s + x.minutes, 0);
      a.done += d.done_reviews + d.done_practice;
      return a;
    },
    { remaining: 0, minutes: 0, done: 0 },
  );
  // Decks arrive sorted by urgency — the first one with work left is where "Start" goes.
  const next = plan.decks.map((d) => ({ d, tasks: deckTasks(d) })).find((x) => x.tasks.length > 0);

  return (
    <div className="mx-auto max-w-5xl px-5 pb-20 pt-10 md:px-8">
      <Header date={plan.date} />

      {next ? (
        <div className="mt-6 flex flex-wrap items-center gap-x-6 gap-y-3 rounded-xl border border-line bg-surface px-5 py-4 shadow-xs">
          <div className="min-w-0 flex-1">
            <div className="eyebrow">{t('today.plan')}</div>
            <p className="num mt-1 text-[13.5px] text-ink-2">
              <b className="text-ink">
                {totals.remaining} item{totals.remaining === 1 ? '' : 's'}
              </b>{' '}
              across {plan.decks.filter((d) => deckTasks(d).length > 0).length} deck{plan.decks.filter((d) => deckTasks(d).length > 0).length === 1 ? '' : 's'} · about{' '}
              {Math.max(1, Math.round(totals.minutes))} min
              {totals.done > 0 && <span className="text-muted"> · {totals.done} done so far</span>}
            </p>
          </div>
          <Link to={next.tasks[0].to} className={btn('primary', 'sm')}>
            Start with {next.d.title.length > 24 ? 'this deck' : next.d.title} <ArrowRight className="size-3.5" />
          </Link>
        </div>
      ) : (
        <div className="mt-6 flex flex-wrap items-center gap-x-5 gap-y-3 rounded-xl border border-line bg-surface px-5 py-5 shadow-xs">
          <span className="pop relative flex size-11 shrink-0 items-center justify-center rounded-full bg-ink text-on-ink shadow-md">
            <span aria-hidden className="halo absolute inset-0 rounded-full border-2 border-mark-strong" />
            <Check className="draw-check size-5" strokeWidth={2.5} />
          </span>
          <div className="rise min-w-0 flex-1" style={{ animationDelay: '0.1s' }}>
            <div className="font-serif text-[22px] leading-tight text-ink">Today’s plan is done.</div>
            <p className="mt-0.5 text-[13px] text-muted">
              {totals.done > 0 ? `${totals.done} reviews and answers in the book. ` : ''}Spaced repetition does the rest — come back tomorrow, or get ahead now.
            </p>
          </div>
          {plan.decks.some((d) => d.questions > 0) && (
            <Link to={paths.practice(plan.decks.find((d) => d.questions > 0)!.id)} className={btn('secondary', 'sm')}>
              Practice anyway
            </Link>
          )}
        </div>
      )}

      <div className="mt-8 space-y-4">
        {plan.decks.map((d) => (
          <DeckPlan key={d.id} d={d} />
        ))}
      </div>
    </div>
  );
}

function Header({ date }: { date: string }) {
  const { t, fmtDate } = useLocale();
  const nice = fmtDate(new Date(date + 'T12:00:00'), { weekday: 'long', month: 'long', day: 'numeric' });
  return (
    <div className="flex flex-wrap items-end justify-between gap-4">
      <div>
        <h1 className="title">{t('today.title')}</h1>
        <p className="mt-2 text-[14px] text-muted">{nice}</p>
      </div>
      <Link to={paths.library()} className={btn('secondary')}>
        Library
      </Link>
    </div>
  );
}

interface Task {
  key: string;
  icon: typeof Layers;
  label: string;
  count: number;
  minutes: number;
  to: string;
}

/** What's left in a deck today, as concrete clickable sessions. The counts are
 * live remainders, so finished tasks simply disappear from the list. */
function deckTasks(d: TodayDeck): Task[] {
  const tasks: Task[] = [];
  if (d.reviews_due + d.new_quota > 0) {
    const bits = [d.reviews_due > 0 ? `${d.reviews_due} due` : '', d.new_quota > 0 ? `${d.new_quota} new` : ''].filter(Boolean).join(' · ');
    tasks.push({
      key: 'cards',
      icon: Layers,
      label: `Flashcards — ${bits}`,
      count: d.reviews_due + d.new_quota,
      minutes: d.reviews_due * 0.4 + d.new_quota * 0.6,
      to: paths.cards(d.id, { new: d.new_quota }),
    });
  }
  if (d.savant_due > 0)
    tasks.push({
      key: 'savant',
      icon: BookOpenCheck,
      label: `${d.savant_due} chapter review${d.savant_due === 1 ? '' : 's'}`,
      count: d.savant_due,
      minutes: d.savant_due * 4,
      to: paths.savant(d.id),
    });
  const practiceLeft = Math.max(0, d.practice_goal - d.done_practice);
  if (practiceLeft > 0)
    tasks.push(
      // When weak spots exist, the day's practice goes straight at them.
      d.weak_spots > 0
        ? {
            key: 'practice',
            icon: Crosshair,
            label: `Target ${d.weak_spots} weak spot${d.weak_spots === 1 ? '' : 's'} — ${practiceLeft} question${practiceLeft === 1 ? '' : 's'}${d.weakest ? ` · ${d.weakest}` : ''}`,
            count: practiceLeft,
            minutes: practiceLeft * 0.5,
            to: paths.practice(d.id, { mode: 'weak' }),
          }
        : {
            key: 'practice',
            icon: PencilLine,
            label: `Practice ${practiceLeft} question${practiceLeft === 1 ? '' : 's'}`,
            count: practiceLeft,
            minutes: practiceLeft * 0.5,
            to: paths.practice(d.id),
          },
    );
  if (d.mistakes > 0)
    tasks.push({
      key: 'mistakes',
      icon: RotateCcw,
      label: `Fix ${d.mistakes} past mistake${d.mistakes === 1 ? '' : 's'}`,
      count: d.mistakes,
      minutes: d.mistakes * 0.5,
      to: paths.practice(d.id, { mode: 'mistakes' }),
    });
  return tasks;
}

function DeckPlan({ d }: { d: TodayDeck }) {
  const tasks = deckTasks(d);
  const done = d.done_reviews + d.done_practice;
  const remaining = tasks.reduce((s, t) => s + t.count, 0);
  const progress = done + remaining === 0 ? 1 : done / (done + remaining);

  return (
    <section className="rounded-xl border border-line bg-surface p-5 shadow-xs">
      <div className="flex items-start gap-4">
        <Cover id={d.id} title={d.title} size="md" />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
            <Link to={paths.deck(d.id)} className="truncate font-serif text-[19px] font-[470] leading-snug tracking-[-0.01em] text-ink hover:underline">
              {d.title}
            </Link>
            {d.days_left !== null &&
              (d.days_left <= 7 ? (
                <span className="rounded-[4px] bg-mark px-1.5 py-px text-[11.5px] font-medium text-ink">{examChip(d.days_left)}</span>
              ) : (
                <span className="text-[12.5px] text-muted">{examChip(d.days_left)}</span>
              ))}
            {d.exam_past && <span className="text-[12.5px] text-faint">exam passed</span>}
          </div>
          <div className="num mt-1 text-[12.5px] text-muted">
            {d.processing ? (
              <span className="inline-flex items-center gap-1.5">
                <Spinner className="size-3" /> Preparing questions…
              </span>
            ) : (
              <>
                {done > 0 ? `${done} done today` : 'nothing done yet'}
                {d.new_remaining > 0 && ` · ${d.new_remaining} card${d.new_remaining === 1 ? '' : 's'} still unseen`}
                {d.days_left !== null && d.new_remaining > 0 && d.new_quota > 0 && ` · ${d.new_quota}/day keeps pace`}
              </>
            )}
          </div>
          <Meter value={progress} className="mt-3" height="h-1" />
        </div>
      </div>

      {tasks.length > 0 ? (
        <ul className="mt-4 space-y-1.5">
          {tasks.map((t) => (
            <li key={t.key}>
              <Link to={t.to} className="group flex items-center gap-3 rounded-lg border border-line bg-paper px-3.5 py-2.5 transition hover:border-line-strong hover:shadow-xs">
                <t.icon aria-hidden className="size-4 shrink-0 text-faint transition group-hover:text-ink" strokeWidth={1.75} />
                <span className="num min-w-0 flex-1 truncate text-[13.5px] text-ink">{t.label}</span>
                <span className="num hidden text-[12px] text-faint sm:block">~{Math.max(1, Math.round(t.minutes))} min</span>
                <ChevronRight className="size-4 shrink-0 text-faint transition group-hover:translate-x-0.5 group-hover:text-ink" />
              </Link>
            </li>
          ))}
        </ul>
      ) : (
        <div className="mt-4 flex items-center gap-2 rounded-lg border border-line bg-paper px-3.5 py-2.5 text-[13px] text-muted">
          <Check className="size-3.5 text-ink" strokeWidth={2.5} />
          {d.cards_total + d.questions === 0 ? (
            <span>
              Nothing to study yet —{' '}
              <Link to={paths.sources(d.id)} className="text-ink underline decoration-line underline-offset-2 hover:decoration-ink">
                add a source
              </Link>
            </span>
          ) : (
            'All clear for today.'
          )}
        </div>
      )}
    </section>
  );
}

const examChip = (days: number) => (days === 0 ? 'exam today' : days === 1 ? 'exam tomorrow' : `exam in ${days}d`);

/** Same shape as the loaded page, so nothing jumps when the data lands. */
function TodaySkeleton() {
  const { t } = useLocale();
  return (
    <div className="mx-auto max-w-5xl px-5 pb-20 pt-10 md:px-8">
      <h1 className="title">{t('today.title')}</h1>
      <Skeleton className="mt-3 h-4 w-56" />
      <Skeleton className="mt-6 h-16 w-full rounded-xl" />
      <div className="mt-8 space-y-4">
        {[0, 1].map((i) => (
          <div key={i} className="rounded-xl border border-line bg-surface p-5 shadow-xs">
            <div className="flex items-start gap-4">
              <Skeleton className="h-14 w-10 rounded-[3px]" />
              <div className="min-w-0 flex-1">
                <Skeleton className="h-5 w-48 max-w-full" />
                <Skeleton className="mt-2 h-3 w-32" />
                <Skeleton className="mt-4 h-3 w-full" />
              </div>
            </div>
            <Skeleton className="mt-4 h-10 w-full rounded-lg" />
          </div>
        ))}
      </div>
    </div>
  );
}
