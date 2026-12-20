import { useEffect, useState, type CSSProperties } from 'react';

import { Link, useNavigate } from 'react-router-dom';
import { ArrowRight } from 'lucide-react';
import { api, type QType, type Test } from '../../api';
import { paths } from '../../paths';
import { Button, Select, useToast } from '../../components/ui';
import { useDeck, useScopeOptions } from './DeckLayout';
import { t as lt } from '../../i18n';

interface TestListItem {
  id: number;
  config: Test['config'];
  score: number | null;
  started_at: string;
  submitted_at: string | null;
}

const TYPES: { value: QType; label: string }[] = [
  { value: 'mc', label: 'Multiple choice' },
  { value: 'tf', label: 'True / false' },
  { value: 'multi', label: 'Select all' },
  { value: 'short', label: 'Short answer' },
];

const when = (s: string) => new Date(s.includes('T') ? s : s.replace(' ', 'T') + 'Z');

interface SprintDay {
  date: string;
  daysLeft: number;
  newCards: number;
  reviews: number;
  practice: number;
  exam: boolean;
}

interface SprintRes {
  exam_date: string | null;
  exam_past: boolean;
  days_left: number | null;
  plan: { examDate: string; daysLeft: number; days: SprintDay[]; totals: { newCards: number; reviews: number; practice: number } } | null;
}

/** Exam-Sprint: set the date, get the day-by-day plan (see server/sprint.ts). */
function SprintPanel() {
  const { deck, reload } = useDeck();
  const toast = useToast();
  const [date, setDate] = useState(deck.exam_date ?? '');
  const [busy, setBusy] = useState(false);
  const [sprint, setSprint] = useState<SprintRes | null>(null);
  const todayStr = new Date().toISOString().slice(0, 10);

  useEffect(() => {
    let cancelled = false;
    api<SprintRes>(`/decks/${deck.id}/sprint`)
      .then((r) => {
        if (!cancelled) setSprint(r);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- refetch when the exam date changes, not just the deck
  }, [deck.id, deck.exam_date]);

  const save = async () => {
    setBusy(true);
    try {
      await api(`/decks/${deck.id}`, { method: 'PATCH', body: { exam_date: date } });
      toast(date ? 'Exam date saved — sprint updated' : 'Exam date cleared');
      await reload();
    } catch (e) {
      toast((e as Error).message, 'err');
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="lg:col-span-2">
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-ink pb-2">
        <div>
          <h2 className="font-serif text-[22px]">Exam sprint</h2>
          <p className="mt-1 text-[13px] text-muted">Every day until the exam: reviews already scheduled, new cards ramped down, practice ramped up.</p>
        </div>
        <div className="flex items-center gap-2">
          <label className="text-[12.5px] text-muted" htmlFor="exam-date">
            Exam date
          </label>
          <input id="exam-date" type="date" className="input num h-9 w-40 px-2.5 text-[13px]" value={date} onChange={(e) => setDate(e.target.value)} />
          <Button size="sm" loading={busy} disabled={date === (deck.exam_date ?? '')} onClick={() => void save()}>
            {deck.exam_date ? 'Update' : 'Set'}
          </Button>
        </div>
      </div>

      {!deck.exam_date && (
        <div className="mt-4 rounded-xl border border-dashed border-line-strong px-5 py-8 text-center text-[13px] leading-relaxed text-muted">
          Set an exam date and Lumen lays out every day until it — how many new cards to add, which reviews land when, and how much practice each day.
        </div>
      )}
      {deck.exam_date && sprint?.exam_past && (
        <div className="mt-4 rounded-xl border border-line bg-surface px-5 py-6 text-[13px] text-muted">That exam date has passed — pick a new one above to plan the next sprint.</div>
      )}
      {sprint?.plan && (
        <div className="mt-4 overflow-x-auto">
          <table className="w-full text-[13.5px]">
            <thead>
              <tr className="border-b border-line text-left text-[11.5px] tracking-[0.06em] text-faint uppercase">
                <th className="py-2 pr-4 font-medium">{lt('tests.col.day')}</th>
                <th className="py-2 pr-4 text-right font-medium">{lt('tests.col.new')}</th>
                <th className="py-2 pr-4 text-right font-medium">{lt('tests.col.reviews')}</th>
                <th className="py-2 text-right font-medium">{lt('tests.col.practice')}</th>
              </tr>
            </thead>
            <tbody>
              {sprint.plan.days.map((d) => (
                <tr key={d.date} className={`border-b border-line ${d.exam ? 'bg-mark/10 font-medium' : ''}`}>
                  <td className="py-2 pr-4">
                    {new Date(`${d.date}T00:00:00Z`).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' })}
                    {/* Contrast: bg-mark takes the theme ink (dark on light themes, light on dark olive);
                        bg-mark-strong is bright gold in every theme, so it always needs dark text. */}
                    {d.date === todayStr && <span className="ml-2 rounded bg-mark px-1.5 py-0.5 text-[10.5px] text-ink">Today</span>}
                    {d.exam && <span className="ml-2 rounded bg-mark-strong px-1.5 py-0.5 text-[10.5px] text-[#161514]">Exam day</span>}
                  </td>
                  <td className="num py-2 pr-4 text-right">{d.newCards || '—'}</td>
                  <td className="num py-2 pr-4 text-right">{d.reviews || '—'}</td>
                  <td className="num py-2 text-right">{d.practice || '—'}</td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr className="text-[12.5px] text-muted">
                <td className="py-2 pr-4">
                  Total · {sprint.plan.days.length} days · {sprint.plan.daysLeft} left
                </td>
                <td className="num py-2 pr-4 text-right">{sprint.plan.totals.newCards}</td>
                <td className="num py-2 pr-4 text-right">{sprint.plan.totals.reviews}</td>
                <td className="num py-2 text-right">{sprint.plan.totals.practice}</td>
              </tr>
            </tfoot>
          </table>
          <p className="mt-2 text-[12px] text-faint">Reviews are cards already scheduled on that day. New cards stop on exam day — review, don’t cram.</p>
        </div>
      )}
    </section>
  );
}

export default function Tests() {
  const { deck } = useDeck();
  const nav = useNavigate();
  const toast = useToast();
  const scope = useScopeOptions();
  const available = deck.stats.questions.total;
  const [count, setCount] = useState(Math.min(15, Math.max(1, available)));
  const [types, setTypes] = useState<QType[]>(['mc', 'tf', 'multi', 'short']);
  const [time, setTime] = useState(0);
  const [materialId, setMaterialId] = useState(0);
  const [difficulty, setDifficulty] = useState('mixed');
  const [busy, setBusy] = useState(false);
  const [list, setList] = useState<TestListItem[]>([]);

  useEffect(() => {
    api<TestListItem[]>(`/decks/${deck.id}/tests`)
      .then(setList)
      .catch(() => {});
  }, [deck.id]);

  const start = async () => {
    setBusy(true);
    try {
      const t = await api<Test>(`/decks/${deck.id}/tests`, { body: { count, types, timeLimitMin: time || null, materialId: materialId || null, difficulty } });
      nav(paths.test(deck.id, t.id));
    } catch (e) {
      toast((e as Error).message, 'err');
      setBusy(false);
    }
  };

  return (
    <div className="mx-auto grid max-w-6xl gap-12 px-5 pb-24 pt-10 md:px-8 lg:grid-cols-[1fr_360px] [&>*]:min-w-0">
      <section className="max-w-xl">
        <div className="eyebrow">New test</div>
        <h2 className="mt-1.5 font-serif text-[28px] leading-tight">Simulate the exam.</h2>
        <p className="mt-2 text-[14px] text-muted">No hints and no feedback until you submit. Questions are spread across every concept.</p>

        <button
          type="button"
          className="group mt-5 block w-full overflow-hidden rounded-xl border border-line bg-surface text-left shadow-xs transition hover:border-line-strong hover:shadow-sm disabled:opacity-60"
          onClick={() => {
            // Cumulative final: everything, every type, every source, timed — chapters you studied weeks ago included.
            setCount(Math.max(1, Math.min(60, available)));
            setTypes(['mc', 'tf', 'multi', 'short']);
            setMaterialId(0);
            setDifficulty('mixed');
            setTime(available >= 40 ? 60 : available >= 20 ? 30 : 20);
          }}
          disabled={!available}
        >
          <span aria-hidden className="block h-[2.5px] bg-mark-strong" />
          <span className="block p-5">
            <span className="flex items-center justify-between gap-4">
              <span className="font-serif text-[20px] font-[450] tracking-[-0.01em]">
                The <span className="hl">cumulative final</span>
              </span>
              <ArrowRight className="size-4 shrink-0 text-faint transition group-hover:translate-x-0.5 group-hover:text-ink" />
            </span>
            <span className="mt-1.5 block text-[12.5px] leading-relaxed text-muted">The chapters you finished weeks ago are the ones worth testing. One click sets everything up:</span>
            <span className="mt-3 flex flex-wrap gap-1.5">
              {['Every source', 'All question types', 'Mixed difficulty', `Timed · ${available >= 40 ? 60 : available >= 20 ? 30 : 20} min`].map((c) => (
                <span key={c} className="rounded-full border border-line bg-paper px-2.5 py-0.5 text-[11.5px] text-ink-2">
                  {c}
                </span>
              ))}
            </span>
          </span>
        </button>

        <div className="mt-8 space-y-7">
          <div>
            <div className="flex items-baseline justify-between">
              <span className="text-[13px] font-medium">Number of questions</span>
              <span className="num font-mono text-[15px]">{count}</span>
            </div>
            <input
              type="range"
              min={1}
              max={Math.max(1, Math.min(60, available))}
              value={count}
              onChange={(e) => setCount(+e.target.value)}
              className="range mt-3 w-full"
              style={{ '--range-fill': `${(Math.max(0, count - 1) / Math.max(1, Math.max(1, Math.min(60, available)) - 1)) * 100}%` } as CSSProperties}
              disabled={!available}
              aria-label={lt('aria.number.of.questions')}
            />
            <div className="num text-[12px] text-faint">{available} available</div>
          </div>

          <div>
            <span className="text-[13px] font-medium">Question types</span>
            <div className="mt-2 flex flex-wrap gap-1.5">
              {TYPES.map((t) => {
                const on = types.includes(t.value);
                return (
                  <button
                    key={t.value}
                    onClick={() => setTypes(on ? types.filter((x) => x !== t.value) : [...types, t.value])}
                    aria-pressed={on}
                    className={`rounded-md border px-3 py-1.5 text-[12.5px] font-medium transition ${on ? 'border-ink bg-ink text-on-ink' : 'border-line-strong text-ink-2 hover:bg-sunk'}`}
                  >
                    {t.label}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="grid gap-4 sm:grid-cols-3">
            <Select
              label="Time limit"
              value={time}
              onChange={setTime}
              options={[
                { value: 0, label: 'None' },
                { value: 5, label: '5 min' },
                { value: 10, label: '10 min' },
                { value: 20, label: '20 min' },
                { value: 30, label: '30 min' },
                { value: 60, label: '60 min' },
              ]}
            />
            <Select
              label="Difficulty"
              value={difficulty}
              onChange={setDifficulty}
              options={[
                { value: 'mixed', label: 'Mixed' },
                { value: 'easy', label: 'Easier' },
                { value: 'hard', label: 'Harder' },
              ]}
            />
            <Select label="Source" value={materialId} onChange={setMaterialId} options={scope} />
          </div>

          <Button variant="primary" size="lg" disabled={!types.length || !available} loading={busy} onClick={start}>
            Start test
          </Button>
        </div>
      </section>

      <section>
        <h2 className="font-serif text-[22px]">Past tests</h2>
        {list.length === 0 ? (
          <div className="mt-4 rounded-xl border border-dashed border-line-strong px-5 py-8 text-center text-[13px] leading-relaxed text-muted">
            No tests taken yet. Build one above — scores and full reviews of every answer will live here.
          </div>
        ) : (
          <div className="mt-4 border-t border-line">
            {list.map((t) => (
              <Link key={t.id} to={paths.test(deck.id, t.id)} className="flex items-center gap-4 border-b border-line py-3 transition hover:bg-surface">
                <span className={`num w-14 font-serif text-[22px] ${t.score === null ? 'text-faint' : t.score >= 80 ? 'text-good' : t.score >= 60 ? 'text-ink' : 'text-bad'}`}>
                  {t.score === null ? '—' : `${Math.round(t.score)}%`}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block text-[13.5px]">{t.config.count} questions</span>
                  <span className="block text-[12px] text-muted">
                    {when(t.started_at).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}
                    {t.config.timeLimitMin ? ` · ${t.config.timeLimitMin} min` : ''}
                    {!t.submitted_at && ' · in progress'}
                  </span>
                </span>
                <span className="text-[12px] text-faint">→</span>
              </Link>
            ))}
          </div>
        )}
      </section>

      <SprintPanel />
    </div>
  );
}
