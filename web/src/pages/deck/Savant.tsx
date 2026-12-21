import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ArrowRight, Check, MoreHorizontal } from 'lucide-react';
import { api, type SavantCourseSummary } from '../../api';
import { paths } from '../../paths';
import { Button, Loading, Menu, Meter, Select, useToast, ask } from '../../components/ui';
import { useDeck } from './DeckLayout';
import { t as lt } from '../../i18n';

export const LOOP = [
  { k: 'Guess', d: 'Two or three questions before the lesson. Guessing first, even wrongly, makes the lesson stick.' },
  { k: 'Learn', d: 'Key terms first, then short sections you go through at your own pace, then a worked example.' },
  { k: 'Recall', d: 'Write down what you remember, then compare it with the summary.' },
  { k: 'Master', d: 'Rounds of questions. Anything you miss comes back as a new question until every point is right.' },
  { k: 'Keep', d: 'A chapter check, then spaced reviews — starting tomorrow, timed to your exam — so it lasts.' },
];

export function relTime(iso: string | null) {
  if (!iso) return '';
  const d = Date.parse(iso) - Date.now();
  const days = Math.round(d / 86_400_000);
  if (d <= 0) return 'now';
  if (days <= 0) return `in ${Math.max(1, Math.round(d / 3_600_000))} h`;
  if (days === 1) return 'tomorrow';
  return `in ${days} days`;
}

function statusLine(c: SavantCourseSummary) {
  switch (c.status) {
    case 'outlining':
      return 'Finding subtopics…';
    case 'review':
      return 'Outline ready — review and start';
    case 'error':
      return c.error ?? 'Something went wrong';
    case 'active':
      return c.current ? `Subtopic ${Math.min(c.topics, c.mastered + 1)} of ${c.topics} · ${c.current}` : `${c.mastered} of ${c.topics} mastered`;
    case 'finale':
      return 'Chapter check';
    case 'done':
      if (c.mode?.startsWith('relearn')) return 'Review session in progress';
      if (c.relearn_is_due) return `Review ${c.relearn_stage + 1} is due`;
      if (c.relearn_due) return `Complete · next review ${relTime(c.relearn_due)}`;
      return 'Complete · all reviews done';
  }
}

export default function Savant() {
  const { deck } = useDeck();
  const nav = useNavigate();
  const toast = useToast();
  const [courses, setCourses] = useState<SavantCourseSummary[] | null>(null);
  const files = useMemo(() => deck.materials.filter((m) => m.status === 'ready' || m.status === 'stored'), [deck.materials]);
  const [fileId, setFileId] = useState<number>(0);
  const file = files.find((f) => f.id === fileId) ?? files[0];
  const [from, setFrom] = useState('1');
  const [to, setTo] = useState('');
  const [title, setTitle] = useState('');
  const [busy, setBusy] = useState(false);

  const load = () =>
    api<SavantCourseSummary[]>(`/decks/${deck.id}/savant`)
      .then(setCourses)
      .catch((e) => toast((e as Error).message, 'err'));
  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [deck.id]);
  useEffect(() => {
    if (courses?.some((c) => c.status === 'outlining')) {
      const t = setTimeout(load, 2000);
      return () => clearTimeout(t);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [courses]);
  useEffect(() => {
    if (file) {
      setFrom('1');
      setTo(String(file.page_count ?? 1));
    }
  }, [file?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const pc = file?.page_count ?? 1;
  const f = parseInt(from, 10);
  const t = parseInt(to, 10);
  const rangeOk = !file || file.kind !== 'pdf' || (f >= 1 && t >= f && t <= pc);
  const off = (file?.page_from ?? 1) - 1;

  const start = async () => {
    if (!file || !rangeOk) return;
    setBusy(true);
    try {
      const c = await api<SavantCourseSummary>(`/decks/${deck.id}/savant`, {
        body: { materialId: file.id, ...(file.kind === 'pdf' ? { from: f, to: t } : {}), title: title.trim() || undefined },
      });
      nav(paths.savantCourse(deck.id, c.id));
    } catch (e) {
      toast((e as Error).message, 'err');
      setBusy(false);
    }
  };

  const remove = async (c: SavantCourseSummary) => {
    if (!(await ask(`Delete “${c.title}”?`, { body: 'All its Savant progress is removed.', ok: 'Delete', danger: true }))) return;
    await api(`/savant/${c.id}`, { method: 'DELETE' });
    void load();
  };

  return (
    <div className="mx-auto max-w-6xl px-5 pb-10 pt-5 md:px-8">
      <div className="grid gap-10 lg:grid-cols-[minmax(0,1fr)_380px]">
        <div className="min-w-0">
          <div className="eyebrow">Savant Mode</div>
          <h2 className="mt-2 max-w-[22ch] font-serif text-[34px] font-[450] leading-[1.1] tracking-[-0.015em]">
            One subtopic at a time. <span className="hl">Move on only when it’s all right.</span>
          </h2>
          <p className="mt-3 max-w-[58ch] text-[14px] leading-relaxed text-ink-2">
            Give Savant a chapter. It breaks the chapter into subtopics, teaches each one, and quizzes you until you’ve got every point right. Then the next one unlocks.
          </p>

          <ol className="mt-7 grid gap-px overflow-hidden rounded-xl border border-line bg-line shadow-xs sm:grid-cols-5">
            {LOOP.map((s, i) => (
              <li key={s.k} className="bg-surface p-4">
                <div className="num font-mono text-[11px] text-faint">0{i + 1}</div>
                <div className="mt-1 text-[14px] font-semibold">{s.k}</div>
                <p className="mt-1 text-[12.5px] leading-snug text-muted">{s.d}</p>
              </li>
            ))}
          </ol>

          <div className="mt-10">
            <div className="flex items-baseline justify-between border-b border-line pb-2">
              <h3 className="text-[13px] font-semibold">Your chapters</h3>
              <Link to={paths.guide(deck.id)} className="text-[12px] text-muted hover:text-ink">
                Chapter notes live in Guide →
              </Link>
            </div>
            {!courses ? (
              <Loading />
            ) : courses.length === 0 ? (
              <div className="rounded-xl border border-dashed border-line-strong px-5 py-10 text-center text-[13px] leading-relaxed text-muted">
                No chapters yet. Pick a page range on the right — Savant walks you through it step by step until you can explain it back.
              </div>
            ) : (
              <ul className="divide-y divide-line">
                {courses.map((c) => (
                  <li key={c.id} className="group flex items-center gap-4 py-4">
                    <div className="flex size-9 shrink-0 items-center justify-center rounded-full border border-line-strong">
                      {c.status === 'done' ? (
                        <Check className="size-4" strokeWidth={2.5} />
                      ) : (
                        <span className="num font-mono text-[11px] text-muted">{c.topics ? `${c.mastered}/${c.topics}` : '…'}</span>
                      )}
                    </div>
                    <Link to={paths.savantCourse(deck.id, c.id)} className="min-w-0 flex-1">
                      <div className="truncate text-[15px] font-medium group-hover:underline">{c.title}</div>
                      <div className={`mt-0.5 truncate text-[12.5px] ${c.status === 'error' ? 'text-bad' : c.relearn_is_due ? 'font-medium text-ink' : 'text-muted'}`}>
                        {c.relearn_is_due && <span className="mr-1.5 inline-block size-1.5 -translate-y-px rounded-full bg-mark-strong align-middle" />}
                        {statusLine(c)}
                      </div>
                      {c.topics > 0 && c.status !== 'done' && <Meter value={c.mastered / c.topics} className="mt-2 max-w-64" tone="mark" />}
                    </Link>
                    <Link to={paths.savantCourse(deck.id, c.id)} className="hidden text-muted transition group-hover:text-ink sm:block" aria-label={lt('aria.open')}>
                      <ArrowRight className="size-4" />
                    </Link>
                    <Menu
                      trigger={
                        <button className="rounded-md p-1.5 text-faint hover:bg-sunk hover:text-ink" aria-label={lt('aria.chapter.options')}>
                          <MoreHorizontal className="size-4" />
                        </button>
                      }
                      items={[{ label: 'Delete', danger: true, onClick: () => void remove(c) }]}
                    />
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>

        <aside aria-label={lt('aria.sv.chapter')} className="lg:pt-1">
          <div className="panel p-5 lg:sticky lg:top-6">
            <div className="text-[15px] font-semibold">Start a chapter</div>
            <p className="mt-1 text-[12.5px] leading-snug text-muted">Choose a file and the pages for one unit or chapter. Smaller is better: one chapter at a time.</p>
            {files.length === 0 ? (
              <div className="mt-5 rounded-lg bg-paper p-4 text-[13px] text-ink-2">
                Add a PDF or some text first.{' '}
                <Link to={paths.sources(deck.id)} className="link">
                  Go to Sources
                </Link>
              </div>
            ) : (
              <div className="mt-5 space-y-4">
                <Select label="File" value={file?.id ?? 0} onChange={(v) => setFileId(v)} options={files.map((m) => ({ value: m.id, label: m.name }))} />
                {file?.kind === 'pdf' && (
                  <div>
                    <span className="eyebrow mb-1.5 block">Pages</span>
                    <div className="flex items-center gap-2">
                      <input
                        className="input num !w-[72px] text-center"
                        inputMode="numeric"
                        value={from}
                        onChange={(e) => setFrom(e.target.value.replace(/\D/g, ''))}
                        aria-label={lt('aria.from.page.3')}
                      />
                      <span className="text-muted">to</span>
                      <input className="input num !w-[72px] text-center" inputMode="numeric" value={to} onChange={(e) => setTo(e.target.value.replace(/\D/g, ''))} aria-label={lt('aria.to.page.3')} />
                      <span className="whitespace-nowrap text-[12px] text-muted">of {pc}</span>
                    </div>
                    <p className={`mt-1.5 text-[12px] ${rangeOk ? 'text-faint' : 'text-bad'}`}>
                      {!rangeOk
                        ? `Choose pages between 1 and ${pc}.`
                        : off > 0
                          ? `Original pages ${f + off}–${t + off}. `
                          : f !== 1 || t !== pc
                            ? 'Savant will cut these pages into their own file. '
                            : 'The whole file. '}
                      {rangeOk && t - f + 1 > 40 ? 'That’s a lot of pages; one chapter works best.' : ''}
                    </p>
                  </div>
                )}
                <label className="block">
                  <span className="eyebrow mb-1.5 block">Name (optional)</span>
                  <input className="input" placeholder={file ? file.name.replace(/\.pdf$/i, '') : ''} value={title} onChange={(e) => setTitle(e.target.value)} />
                </label>
                <Button variant="primary" size="lg" className="w-full" disabled={!file || !rangeOk} loading={busy} onClick={start}>
                  Find the subtopics
                </Button>
                <p className="text-[11.5px] leading-snug text-faint">You’ll see the outline and can rename, merge or remove subtopics before you begin.</p>
              </div>
            )}
          </div>
        </aside>
      </div>
    </div>
  );
}
