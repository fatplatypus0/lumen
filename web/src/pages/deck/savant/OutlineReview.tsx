import { useState } from 'react';
import { ArrowRight, Merge, Trash2 } from 'lucide-react';
import { api, type SavantView } from '../../../api';
import { Button, useToast, ask as confirmDialog } from '../../../components/ui';
import { LOOP } from '../Savant';
import { OfflineNote, type Ctx } from './shared';
import { t as lt } from '../../../i18n';

export function OutlineReview({ view, ctx }: { view: SavantView; ctx: Ctx }) {
  const toast = useToast();
  const { topics, course } = view;
  const [how, setHow] = useState(false);
  const total = topics.reduce((n, t) => n + t.questions, 0);
  const call = async (path: string, init: { method?: string; body?: unknown }) => {
    try {
      await api(path, init);
      await ctx.load();
    } catch (e) {
      toast((e as Error).message, 'err');
    }
  };
  return (
    <div className="mx-auto max-w-3xl">
      <div className="eyebrow">Step 1 · Check the plan</div>
      <h1 className="mt-2 font-serif text-[32px] font-[450] leading-tight tracking-[-0.015em]">{course.title}</h1>
      <p className="mt-2 max-w-[60ch] text-[14px] leading-relaxed text-ink-2">
        Savant found <b>{topics.length} subtopics</b>. You’ll learn them in this order and unlock each one by getting every point right. Rename, merge or remove any before you start.
      </p>

      <ol className="mt-7 divide-y divide-line rounded-xl border border-line bg-surface">
        {topics.map((t, i) => (
          <li key={t.id} className="group flex items-center gap-3 px-4 py-3">
            <span className="num w-6 shrink-0 font-mono text-[12px] text-faint">{String(i + 1).padStart(2, '0')}</span>
            <div className="min-w-0 flex-1">
              <input
                className="w-full rounded-md bg-transparent px-1.5 py-1 text-[15px] font-medium outline-none hover:bg-sunk focus:bg-paper focus:ring-1 focus:ring-line-strong"
                defaultValue={t.title}
                aria-label={`Subtopic ${i + 1} title`}
                onBlur={(e) => e.target.value.trim() && e.target.value !== t.title && void call(`/savant/topics/${t.id}`, { method: 'PATCH', body: { title: e.target.value } })}
                onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
              />
              <div className="px-1.5 text-[12px] text-muted">
                {t.page_from ? `p. ${t.page_from + ctx.offset}${t.page_to && t.page_to !== t.page_from ? `–${t.page_to + ctx.offset}` : ''} · ` : ''}
                {t.words.toLocaleString()} words · ~{t.questions} questions
              </div>
            </div>
            <div className="flex shrink-0 gap-0.5 opacity-60 transition group-hover:opacity-100">
              {i < topics.length - 1 && (
                <button
                  className="rounded-md p-1.5 text-muted hover:bg-sunk hover:text-ink"
                  title={lt('title.merge.with.the.next.subtopic')}
                  onClick={() => void call(`/savant/topics/${t.id}/merge`, { body: {} })}
                >
                  <Merge className="size-4" />
                </button>
              )}
              {topics.length > 1 && (
                <button
                  className="rounded-md p-1.5 text-muted hover:bg-bad-bg hover:text-bad"
                  title={lt('title.remove.skip.this.content')}
                  onClick={async () => {
                    if (await confirmDialog(`Remove “${t.title}”?`, { body: 'Its pages won’t be taught or tested.', ok: 'Remove', danger: true }))
                      void call(`/savant/topics/${t.id}`, { method: 'DELETE' });
                  }}
                >
                  <Trash2 className="size-4" />
                </button>
              )}
            </div>
          </li>
        ))}
      </ol>

      <div className="mt-6 flex flex-wrap items-center gap-4">
        <Button variant="primary" size="lg" loading={ctx.busy} onClick={() => ctx.act('start')}>
          Start subtopic 1 <ArrowRight className="size-4" />
        </Button>
        <span className="text-[12.5px] text-muted">About {total} questions in first rounds. Progress is saved, so you can stop at any time.</span>
      </div>

      <button className="mt-8 text-[12.5px] font-medium text-muted underline decoration-line-strong underline-offset-2 hover:text-ink" onClick={() => setHow(!how)}>
        {how ? 'Hide' : 'How Savant teaches, and why'}
      </button>
      {how && (
        <ul className="rise mt-3 space-y-2 text-[13px] leading-relaxed text-ink-2">
          {LOOP.map((s) => (
            <li key={s.k}>
              <b>{s.k}.</b> {s.d}
            </li>
          ))}
          <li className="text-muted">
            These steps come from learning research: practice testing, pretesting, mastery learning with corrective re-teaching, confidence-based feedback, interleaving and successive relearning.
          </li>
        </ul>
      )}
      <OfflineNote ctx={ctx} />
    </div>
  );
}
