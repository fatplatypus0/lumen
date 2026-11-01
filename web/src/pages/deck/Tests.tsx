import { useEffect, useState, type CSSProperties } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ArrowRight } from 'lucide-react';
import { api, type QType, type Test } from '../../api';
import { paths } from '../../paths';
import { Button, Select, useToast } from '../../components/ui';
import { useDeck, useScopeOptions } from './DeckLayout';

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
              aria-label="Number of questions"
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
    </div>
  );
}
