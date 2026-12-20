import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { Rich } from '../../../components/Rich';
import { BookOpen, X } from 'lucide-react';
import { api } from '../../../api';
import { paths } from '../../../paths';
import { Button, Loading, Modal, ask as confirmDialog } from '../../../components/ui';
import { Kbd, OfflineNote, REVIEWING, md, type Ctx, type StepOf } from './shared';
import { TopicHeader } from './ChapterMap';
import { t } from '../../../i18n';

export type Lesson = StepOf<'lesson'>['lesson'];
export function lessonSegments(L: Lesson, ctx: Ctx): { key: string; node: ReactNode }[] {
  const segments: { key: string; node: ReactNode }[] = [];
  if (L.hook || L.key_terms.length)
    segments.push({
      key: 'intro',
      node: (
        <section>
          {L.hook && (
            <p className="font-serif text-[20px] leading-relaxed text-ink">
              <Rich text={L.hook} />
            </p>
          )}
          {L.key_terms.length > 0 && (
            <div className={L.hook ? 'mt-6' : ''}>
              <div className="eyebrow">Key terms first</div>
              <dl className="mt-3 grid gap-x-6 gap-y-3 sm:grid-cols-2">
                {L.key_terms.map((k) => (
                  <div key={k.term} className="border-l-2 border-mark-strong pl-3">
                    <dt className="text-[14px] font-semibold">
                      <Rich text={k.term} />
                    </dt>
                    <dd className="mt-0.5 text-[13.5px] leading-snug text-ink-2">
                      <Rich text={k.meaning} />
                    </dd>
                  </div>
                ))}
              </dl>
            </div>
          )}
        </section>
      ),
    });
  L.sections.forEach((s, i) =>
    segments.push({
      key: `s${i}`,
      node: <Section s={s} n={i + 1} ctx={ctx} />,
    }),
  );
  if (L.example || L.mistakes.length)
    segments.push({
      key: 'extra',
      node: (
        <section className="space-y-5">
          {L.example && (
            <div className="rounded-xl border border-line bg-surface p-5">
              <div className="eyebrow">Worked example</div>
              <div className="mt-1 text-[15px] font-semibold">
                <Rich text={L.example.title} />
              </div>
              <div className="prose-doc mt-2 !text-[16px]">{md(L.example.body)}</div>
              {L.example.your_turn && <YourTurn yt={L.example.your_turn} />}
            </div>
          )}
          {L.mistakes.length > 0 && (
            <div>
              <div className="eyebrow">Watch out for</div>
              <ul className="mt-2 space-y-2">
                {L.mistakes.map((m) => (
                  <li key={m} className="flex gap-2.5 text-[14px] leading-snug text-ink-2">
                    <X className="mt-0.5 size-4 shrink-0 text-bad" />
                    <span>
                      <Rich text={m} />
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </section>
      ),
    });

  return segments;
}

export function LessonStep({ step, ctx }: { step: StepOf<'lesson'>; ctx: Ctx }) {
  const segments = lessonSegments(step.lesson, ctx);
  const [shown, setShown] = useState(1);
  const [explain, setExplain] = useState<{ title: string; md: string | null } | null>(null);
  const endRef = useRef<HTMLDivElement>(null);
  const done = shown >= segments.length;
  const more = () => {
    setShown((n) => Math.min(segments.length, n + 1));
    setTimeout(() => endRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' }), 60);
  };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (REVIEWING.current) return;
      const el = e.target as HTMLElement;
      if (e.key !== 'Enter' || ['TEXTAREA', 'INPUT', 'BUTTON'].includes(el.tagName) || explain) return;
      e.preventDefault();
      if (!done) more();
      else void ctx.act('lesson-done');
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });
  const ask = async (style: 'simpler' | 'example') => {
    setExplain({ title: style === 'simpler' ? 'Explained more simply' : 'Another example', md: null });
    try {
      const r = await api<{ markdown: string }>(`/savant/topics/${step.topicId}/explain`, { body: { style } });
      setExplain({ title: style === 'simpler' ? 'Explained more simply' : 'Another example', md: r.markdown });
    } catch (e) {
      setExplain({ title: 'Couldn’t explain', md: (e as Error).message });
    }
  };
  const multi = !!step.page_to && step.page_to !== step.page_from;
  const pages = step.page_from ? `${multi ? 'pp.' : 'p.'} ${step.page_from + ctx.offset}${multi ? `–${step.page_to! + ctx.offset}` : ''}` : '';

  return (
    <>
      <TopicHeader
        ctx={ctx}
        right={
          step.page_from ? (
            <Link to={paths.file(ctx.deckId, ctx.materialId, { page: step.page_from })} className="inline-flex items-center gap-1.5 text-[12.5px] text-muted hover:text-ink">
              <BookOpen className="size-3.5" /> Source {pages}
            </Link>
          ) : null
        }
      />
      {step.testedOut && (
        <p className="mb-6 rounded-lg border border-line bg-surface px-4 py-3 text-[13px] text-ink-2 shadow-xs">
          You missed something in the test-out, so here’s the lesson first. Then you’ll get fresh questions on what you missed.
        </p>
      )}
      <div className="space-y-10">
        {segments.slice(0, shown).map((s, i) => (
          <div key={s.key} className={i === shown - 1 ? 'rise' : ''}>
            {s.node}
          </div>
        ))}
      </div>
      <div ref={endRef} className="mt-10 flex flex-wrap items-center gap-2 border-t border-line pt-6">
        {!done ? (
          <Button variant="primary" size="lg" onClick={more}>
            Continue <Kbd dark>↵</Kbd>
          </Button>
        ) : (
          <Button variant="primary" size="lg" loading={ctx.busy} onClick={() => ctx.act('lesson-done')}>
            Done reading, now recall it <Kbd dark>↵</Kbd>
          </Button>
        )}
        <span className="num ml-1 text-[12px] text-faint">
          {Math.min(shown, segments.length)} / {segments.length}
        </span>
        <div className="ml-auto flex gap-1">
          <Button variant="ghost" size="sm" onClick={() => ask('simpler')}>
            Explain more simply
          </Button>
          <Button variant="ghost" size="sm" onClick={() => ask('example')}>
            Another example
          </Button>
        </div>
      </div>
      <div className="mt-4 flex flex-wrap items-center gap-x-3 gap-y-1 text-[12px] text-faint">
        {step.model && (
          <span>
            Written by {step.model}
            {pages ? `, only from ${pages}` : ''}
          </span>
        )}
        <button
          type="button"
          className="underline underline-offset-2 hover:text-ink"
          disabled={ctx.busy}
          onClick={async () => {
            if (await confirmDialog('Rewrite this lesson?', { body: 'The lesson and its questions are written again from scratch. Your progress on this subtopic restarts.', ok: 'Rewrite' }))
              void ctx.act('regenerate');
          }}
        >
          Rewrite this lesson
        </button>
      </div>
      <OfflineNote ctx={ctx} />
      <Modal open={!!explain} onClose={() => setExplain(null)} title={explain?.title}>
        <div className="prose-doc px-6 py-5 !text-[16px]">{explain?.md ? md(explain.md) : <Loading label="Thinking…" />}</div>
      </Modal>
    </>
  );
}

export function Section({ s, n, ctx }: { s: StepOf<'lesson'>['lesson']['sections'][number]; n: number; ctx: Ctx }) {
  const [writing, setWriting] = useState(false);
  return (
    <section>
      <div className="flex items-baseline gap-3">
        <span className="num font-mono text-[12px] text-faint">{String(n).padStart(2, '0')}</span>
        <h2 className="text-[17px] font-semibold tracking-[-0.005em]">
          <Rich text={s.heading} />
        </h2>
        {s.page && (
          <Link to={paths.file(ctx.deckId, ctx.materialId, { page: s.page })} className="ml-auto text-[11.5px] text-faint hover:text-ink">
            p. {s.page + ctx.offset}
          </Link>
        )}
      </div>
      <div className="prose-doc mt-2 !text-[16px] [&_p]:my-2">{md(s.body)}</div>
      {s.mnemonic && (
        <div className="mt-3 rounded-lg border border-dashed border-line-strong bg-surface px-4 py-2.5 text-[13.5px]">
          <span className="mr-2 text-[11px] font-semibold uppercase tracking-[0.08em] text-muted">Memory hook</span>
          <span className="text-ink-2">
            <Rich text={s.mnemonic} />
          </span>
        </div>
      )}
      {s.why && (
        <div className="mt-4 rounded-lg border border-line border-l-2 border-l-mark-strong bg-surface px-4 py-3 shadow-xs">
          <div className="flex items-start gap-3">
            <div className="min-w-0 flex-1">
              <div className="text-[11px] font-semibold uppercase tracking-[0.08em] text-muted">Explain it to yourself</div>
              <div className="mt-1 text-[14px] text-ink">
                <Rich text={s.why} />
              </div>
            </div>
            {!writing && (
              <button className="shrink-0 text-[12px] font-medium text-muted hover:text-ink" onClick={() => setWriting(true)}>
                Write it
              </button>
            )}
          </div>
          {writing && <textarea autoFocus className="input mt-3 min-h-20 text-[14px]" placeholder={t('ph.in.your.own.words.just.for.you')} />}
        </div>
      )}
    </section>
  );
}

/** Transfer practice inside the lesson: a fresh scenario to apply the idea to, with a hidden expected answer. */
function YourTurn({ yt }: { yt: { prompt: string; answer: string } }) {
  const [revealed, setRevealed] = useState(false);
  return (
    <div className="mt-4 rounded-lg border border-line border-l-2 border-l-mark-strong bg-surface px-4 py-3 shadow-xs">
      <div className="text-[11px] font-semibold uppercase tracking-[0.08em] text-muted">Your turn — new scenario</div>
      <div className="mt-1 text-[14px] text-ink">
        <Rich text={yt.prompt} />
      </div>
      {revealed ? (
        <div className="rise mt-2.5 border-t border-line pt-2.5 text-[14px] text-ink-2">
          <Rich text={yt.answer} />
        </div>
      ) : (
        <button className="mt-2.5 text-[12.5px] font-medium text-muted underline underline-offset-2 hover:text-ink" onClick={() => setRevealed(true)}>
          Think first, then reveal the answer
        </button>
      )}
    </div>
  );
}
