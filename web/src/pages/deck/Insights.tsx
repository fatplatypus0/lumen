import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { Flame, TrendingUp } from 'lucide-react';
import { api, type ConceptEdge } from '../../api';
import { paths } from '../../paths';
import { Empty, Skeleton, btn, useToast } from '../../components/ui';
import { useCountUp } from '../../motion';
import { useDeck } from './DeckLayout';
import { t, tn, tf } from '../../i18n';

interface InsightsData {
  activity: { d: string; answers: number; reviews: number }[];
  forecast: { d: string; due: number }[];
  accuracy: { d: string; n: number; c: number | null }[];
  projection: number[] | null;
  examInDays: number | null;
  totals: { answers: number; reviews: number; studyDays: number; longestStreak: number; firstDay: string | null; busiestDay: { d: string; n: number } | null };
}

const DAY_MS = 86400000;
const fmt = (d: string) => new Date(`${d}T00:00:00`).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });

// ---------------------------------------------------------------- activity calendar
/** GitHub-style heatmap: ~17 weeks, Monday-first columns, intensity in the brand mark. */
function Calendar({ activity }: { activity: InsightsData['activity'] }) {
  const { weeks, max } = useMemo(() => {
    const byDay = new Map(activity.map((a) => [a.d, a.answers + a.reviews]));
    const start = new Date();
    start.setDate(start.getDate() - 118);
    while (start.getDay() !== 1) start.setDate(start.getDate() - 1); // align to Monday
    const days: { d: string; total: number }[] = [];
    const nDays = Math.floor((Date.now() - start.getTime()) / DAY_MS) + 1;
    for (let i = 0; i < nDays; i++) {
      const c = new Date(start);
      c.setDate(start.getDate() + i); // setDate (not +ms) so DST can't skew the day grid
      const d = `${c.getFullYear()}-${String(c.getMonth() + 1).padStart(2, '0')}-${String(c.getDate()).padStart(2, '0')}`;
      days.push({ d, total: byDay.get(d) ?? 0 });
    }
    const cols: { d: string; total: number }[][] = [];
    for (let i = 0; i < days.length; i += 7) cols.push(days.slice(i, i + 7));
    return { weeks: cols, max: Math.max(1, ...days.map((x) => x.total)) };
  }, [activity]);

  const level = (n: number) => (n === 0 ? 'bg-sunk' : ['bg-mark/40', 'bg-mark/70', 'bg-mark', 'bg-mark-strong'][Math.min(3, Math.ceil((n / max) * 4) - 1)]);
  let prevMonth = -1;

  return (
    <div role="img" aria-label={t('aria.study.activity.for.the.last.four.months')}>
      <div className="flex gap-[3px] overflow-x-auto pb-1">
        {weeks.map((week, i) => {
          const m = new Date(`${week[0].d}T00:00:00`).getMonth();
          const label = m !== prevMonth && i > 0 ? new Date(`${week[0].d}T00:00:00`).toLocaleDateString(undefined, { month: 'short' }) : '';
          prevMonth = m;
          return (
            <div key={week[0].d} className="flex shrink-0 flex-col gap-[3px]">
              <div className="h-3.5 text-[9.5px] leading-[14px] text-faint">{label}</div>
              {week.map((day) => (
                <div
                  key={day.d}
                  className={`size-[13px] rounded-[3px] ${level(day.total)}`}
                  title={day.total ? `${tn('in.calAnswers', day.total)} · ${fmt(day.d)}` : tf('in.nothingTitle', { date: fmt(day.d) })}
                />
              ))}
            </div>
          );
        })}
      </div>
      <div className="mt-2 flex items-center gap-1.5 text-[11px] text-faint">
        {t('in.less')}
        {['bg-sunk', 'bg-mark/40', 'bg-mark/70', 'bg-mark', 'bg-mark-strong'].map((c) => (
          <span key={c} className={`size-[11px] rounded-[3px] ${c}`} />
        ))}
        {t('in.more')}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- review forecast
/** The next two weeks of scheduled flashcard load — the cost of what you've learned so far. */
function Forecast({ forecast }: { forecast: InsightsData['forecast'] }) {
  const max = Math.max(1, ...forecast.map((f) => f.due));
  const total = forecast.reduce((n, f) => n + f.due, 0);
  if (total === 0) return <p className="text-[13px] text-muted">{t('in.forecastEmpty')}</p>;
  return (
    <div>
      <div className="flex items-end gap-1.5" role="img" aria-label={tf('in.forecastAria', { n: total })}>
        {forecast.map((f, i) => (
          <div key={f.d} className="flex min-w-0 flex-1 flex-col items-center gap-1" title={i === 0 ? tf('in.dueToday', { n: f.due }) : tf('in.dueOn', { n: f.due, date: fmt(f.d) })}>
            <span className={`num text-[10.5px] leading-none ${f.due ? 'text-ink-2' : 'text-transparent'}`}>{f.due || 0}</span>
            <div className={`w-full rounded-t-[3px] ${i === 0 ? 'bg-mark-strong' : 'bg-ink/25'}`} style={{ height: `${f.due ? Math.max(4, (f.due / max) * 64) : 2}px` }} />
            <span className={`text-[10px] ${i === 0 ? 'font-semibold text-ink' : 'text-faint'}`}>{i === 0 ? t('in.now') : 'SMTWTFS'[new Date(`${f.d}T00:00:00`).getDay()]}</span>
          </div>
        ))}
      </div>
      <p className="mt-3 text-[12.5px] text-muted">
        <b className="num text-ink-2">{total}</b> {t('in.forecastFootnote')}
      </p>
    </div>
  );
}

// ---------------------------------------------------------------- weekly accuracy
function AccuracyTrend({ accuracy }: { accuracy: InsightsData['accuracy'] }) {
  const weeks = useMemo(() => {
    const buckets = new Map<string, { n: number; c: number }>();
    for (const row of accuracy) {
      const date = new Date(`${row.d}T00:00:00`);
      date.setDate(date.getDate() - ((date.getDay() + 6) % 7)); // back to Monday
      const key = date.toISOString().slice(0, 10);
      const b = buckets.get(key) ?? { n: 0, c: 0 };
      b.n += row.n;
      b.c += row.c ?? 0;
      buckets.set(key, b);
    }
    return [...buckets.entries()]
      .filter(([, b]) => b.n >= 3)
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .slice(-8)
      .map(([d, b]) => ({ d, pct: Math.round((b.c / b.n) * 100), n: b.n }));
  }, [accuracy]);

  if (weeks.length < 2) return <p className="text-[13px] text-muted">{t('in.trendEmpty')}</p>;

  const W = 560;
  const H = 150;
  const x = (i: number) => 24 + (i * (W - 48)) / Math.max(1, weeks.length - 1);
  const y = (pct: number) => 12 + (100 - Math.max(50, pct)) * ((H - 42) / 50);
  const line = weeks.map((w, i) => `${i ? 'L' : 'M'}${x(i)},${y(w.pct)}`).join(' ');
  return (
    <div>
      <svg viewBox={`0 0 ${W} ${H}`} className="w-full" role="img" aria-label={t('aria.weekly.practice.accuracy')}>
        {[100, 75, 50].map((g) => (
          <g key={g}>
            <line x1="24" x2={W - 24} y1={y(g)} y2={y(g)} stroke="var(--color-line)" strokeWidth="1" />
            <text x="0" y={y(g) + 3.5} fontSize="10" fill="var(--color-faint)" className="num">
              {g}%
            </text>
          </g>
        ))}
        <path d={`${line} L${x(weeks.length - 1)},${y(50)} L${x(0)},${y(50)} Z`} fill="var(--color-mark)" opacity="0.3" />
        <path d={line} fill="none" stroke="var(--color-ink)" strokeWidth="1.8" />
        {weeks.map((w, i) => (
          <g key={w.d}>
            <circle cx={x(i)} cy={y(w.pct)} r="3" fill="var(--color-surface)" stroke="var(--color-ink)" strokeWidth="1.6" />
            <text x={x(i)} y={y(w.pct) - 8} fontSize="10.5" textAnchor="middle" fill="var(--color-ink-2)" className="num">
              {w.pct}%
            </text>
            <text x={x(i)} y={H - 4} fontSize="9.5" textAnchor="middle" fill="var(--color-faint)" className="num">
              {fmt(w.d)}
            </text>
          </g>
        ))}
      </svg>
      <p className="mt-2 text-[12.5px] text-muted">{t('in.sweetSpot')}</p>
    </div>
  );
}

// ---------------------------------------------------------------- retention projection
function Projection({ projection, examInDays }: { projection: number[]; examInDays: number | null }) {
  const W = 560;
  const H = 150;
  const x = (day: number) => 24 + (day * (W - 48)) / 30;
  const y = (r: number) => 12 + (1 - r) * (H - 42);
  const line = projection.map((r, day) => `${day ? 'L' : 'M'}${x(day)},${y(r)}`).join(' ');
  const exam = examInDays !== null && examInDays <= 30 ? examInDays : null;
  return (
    <div>
      <svg viewBox={`0 0 ${W} ${H}`} className="w-full" role="img" aria-label={t('aria.how.much.you.would.remember.over.the.next.30.days.without.further.study')}>
        {[1, 0.5, 0].map((g) => (
          <g key={g}>
            <line x1="24" x2={W - 24} y1={y(g)} y2={y(g)} stroke="var(--color-line)" strokeWidth="1" />
            <text x="0" y={y(g) + 3.5} fontSize="10" fill="var(--color-faint)" className="num">
              {g * 100}%
            </text>
          </g>
        ))}
        <path d={`${line} L${x(30)},${y(0)} L${x(0)},${y(0)} Z`} fill="var(--color-mark)" opacity="0.3" />
        <path d={line} fill="none" stroke="var(--color-ink)" strokeWidth="1.8" />
        {exam !== null && (
          <g>
            <line x1={x(exam)} x2={x(exam)} y1={y(1)} y2={y(0)} stroke="var(--color-bad)" strokeWidth="1.2" strokeDasharray="3 3" opacity="0.7" />
            <text x={x(exam)} y={y(1) - 2} fontSize="10" textAnchor="middle" fill="var(--color-bad)" fontWeight="600">
              {t('in.exam')}
            </text>
          </g>
        )}
        <text x={x(0)} y={y(projection[0]) - 8} fontSize="11" fontWeight="600" fill="var(--color-ink)" className="num">
          {Math.round(projection[0] * 100)}%
        </text>
        <text x={x(30)} y={y(projection[30]) - 8} fontSize="11" textAnchor="end" fill="var(--color-ink-2)" className="num">
          {Math.round(projection[30] * 100)}%
        </text>
        {[0, 7, 14, 21, 30].map((d) => (
          <text key={d} x={x(d)} y={H - 4} fontSize="9.5" textAnchor={d === 0 ? 'start' : d === 30 ? 'end' : 'middle'} fill="var(--color-faint)" className="num">
            {d === 0 ? t('in.today') : `+${d}d`}
          </text>
        ))}
      </svg>
      <p className="mt-2 text-[12.5px] text-muted">{t('in.projectionFootnote')}</p>
    </div>
  );
}

// ---------------------------------------------------------------- page
/** The cross-chapter prerequisite graph: who unlocks whom, and whether it's held. */
function PrereqGraph({ deckId }: { deckId: number }) {
  const [edges, setEdges] = useState<ConceptEdge[] | null>(null);
  useEffect(() => {
    api<ConceptEdge[]>(`/decks/${deckId}/edges`)
      .then(setEdges)
      .catch(() => setEdges([])); // graph is supplementary — never block Insights
  }, [deckId]);
  if (edges === null) return <Skeleton className="h-24" />;
  if (!edges.length) return <p className="text-[13.5px] text-muted">{t('edges.none')}</p>;
  return (
    <ul className="divide-y divide-line">
      {edges.map((e) => (
        <li key={e.id} className="py-2.5">
          <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
            <span className="text-[13.5px]">
              <span className="font-medium">{e.from.name}</span>
              <span className="mx-1.5 text-faint" aria-hidden>
                →
              </span>
              <span className="font-medium">{e.to.name}</span>
            </span>
            <span className="text-[12px] text-muted">{e.from.material && e.to.material && e.from.material !== e.to.material ? `${e.from.material} → ${e.to.material}` : ''}</span>
          </div>
          <div className="mt-0.5 text-[11.5px] text-faint">
            {tf('edges.prereqMastery', { pct: Math.round(e.from.mastery * 100) })} · {e.source === 'ai' ? t('edges.ai') : t('edges.lexical')}
          </div>
        </li>
      ))}
    </ul>
  );
}

export default function Insights() {
  const { deck } = useDeck();
  const toast = useToast();
  const [data, setData] = useState<InsightsData | null>(null);

  useEffect(() => {
    api<InsightsData>(`/decks/${deck.id}/insights`)
      .then(setData)
      .catch((e) => toast((e as Error).message, 'err'));
  }, [deck.id, toast]);

  const answers = useCountUp(data?.totals.answers ?? 0);
  const reviews = useCountUp(data?.totals.reviews ?? 0);
  const studyDays = useCountUp(data?.totals.studyDays ?? 0);
  const longestStreak = useCountUp(data?.totals.longestStreak ?? 0);

  if (!data)
    return (
      <div className="mx-auto max-w-4xl px-5 pb-20 pt-8 md:px-8">
        <Skeleton className="h-8 w-64" />
        <div className="mt-8 grid grid-cols-2 gap-px md:grid-cols-4">
          {[0, 1, 2, 3].map((i) => (
            <Skeleton key={i} className="h-20" />
          ))}
        </div>
        <Skeleton className="mt-10 h-36 w-full" />
        <Skeleton className="mt-10 h-36 w-full" />
      </div>
    );

  if (data.totals.answers + data.totals.reviews === 0)
    return (
      <Empty
        icon={<TrendingUp />}
        title={t('title.no.history.yet')}
        action={
          <Link to={paths.practice(deck.id)} className={btn('primary')}>
            {t('in.startPracticing')}
          </Link>
        }
      >
        {t('in.emptyBlurb')}
      </Empty>
    );

  const sinceLine = [
    data.totals.firstDay ? tf('in.since', { date: fmt(data.totals.firstDay) }) : null,
    data.totals.busiestDay ? tf('in.busiest', { date: fmt(data.totals.busiestDay.d), n: data.totals.busiestDay.n }) : null,
  ]
    .filter(Boolean)
    .join(' · ');

  return (
    <div className="mx-auto max-w-4xl px-5 pb-20 pt-8 md:px-8">
      <div className="eyebrow">{t('in.title')}</div>
      <h2 className="mt-1.5 font-serif text-[28px] leading-tight">{t('in.subtitle')}</h2>
      {sinceLine && <p className="mt-2 text-[13.5px] text-muted">{sinceLine}.</p>}

      {/* lifetime numbers */}
      <div className="mt-8 grid grid-cols-2 border-y border-line md:grid-cols-4">
        {(
          [
            [t('in.qAnswered'), answers, ''],
            [t('in.cardReviews'), reviews, ''],
            [t('in.studyDays'), studyDays, ''],
            [t('in.longestStreak'), longestStreak, tn('ov.streakDay', longestStreak)],
          ] as const
        ).map(([label, value, unit], i) => (
          <div key={label} className={`px-5 py-5 ${i % 2 ? 'border-l border-line' : ''} ${i >= 2 ? 'border-t border-line md:border-t-0' : ''} ${i === 2 ? 'md:border-l' : ''}`}>
            <div className="eyebrow">{label}</div>
            <div className="mt-2 flex items-baseline gap-1.5">
              {label === t('in.longestStreak') && data.totals.longestStreak > 0 && <Flame aria-hidden className="size-[18px] self-center text-mark-strong" strokeWidth={2} />}
              <span className="num font-serif text-[28px] font-[500] leading-none tracking-[-0.015em]">{value}</span>
              {unit && <span className="text-[12.5px] text-muted">{unit}</span>}
            </div>
          </div>
        ))}
      </div>

      <section className="mt-10">
        <div className="eyebrow">{t('in.activity')}</div>
        <div className="mt-4">
          <Calendar activity={data.activity} />
        </div>
      </section>

      <section className="mt-10">
        <div className="eyebrow">{t('in.forecast')}</div>
        <div className="mt-4">
          <Forecast forecast={data.forecast} />
        </div>
      </section>

      <section className="mt-10">
        <div className="eyebrow">{t('in.accuracy')}</div>
        <div className="mt-4">
          <AccuracyTrend accuracy={data.accuracy} />
        </div>
      </section>

      {data.projection && (
        <section className="mt-10">
          <div className="eyebrow">{t('in.projection')}</div>
          <div className="mt-4">
            <Projection projection={data.projection} examInDays={data.examInDays} />
          </div>
        </section>
      )}

      <section className="mt-10">
        <div className="eyebrow">{t('edges.title')}</div>
        <div className="mt-1.5 text-[13px] text-muted">{t('edges.blurb')}</div>
        <div className="mt-3">
          <PrereqGraph deckId={deck.id} />
        </div>
      </section>
    </div>
  );
}
