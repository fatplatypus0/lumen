import { useEffect, useState } from 'react';
import { Rich } from '../../../components/Rich';
import { ArrowRight, Check, Sparkles } from 'lucide-react';
import { api, pct, type RecallFeedback, type RecallStatus } from '../../../api';
import { Button, Loading } from '../../../components/ui';
import { SummaryList, type Ctx, type StepOf } from './shared';
import { TopicHeader } from './ChapterMap';
import { t } from '../../../i18n';

export function RecallStep({ step, ctx }: { step: StepOf<'recall'>; ctx: Ctx }) {
  // A brain dump is minutes of typing — keep a local draft so a refresh doesn't eat it.
  // The server copy (step.draft, saved on check) wins over the local one when present.
  const draftKey = `lumen-recall-${step.topicId}`;
  const [text, setText] = useState(() => {
    try {
      return step.draft || localStorage.getItem(draftKey) || '';
    } catch {
      return step.draft;
    }
  });
  useEffect(() => {
    try {
      if (text && text !== step.draft) localStorage.setItem(draftKey, text);
      else localStorage.removeItem(draftKey);
    } catch {
      /* storage full/blocked — typing still works */
    }
  }, [text, step.draft, draftKey]);
  const saved = step.feedback && step.feedback.text === step.draft ? step.feedback : null;
  const [mode, setMode] = useState<'write' | 'checking' | 'result' | 'summary'>(saved ? 'result' : 'write');
  const [feedback, setFeedback] = useState<RecallFeedback | null>(saved);
  const [error, setError] = useState<string | null>(null);
  const words = text.trim().split(/\s+/).filter(Boolean).length;
  const canCheck = step.aiAvailable && words >= 3;

  const check = async () => {
    if (!canCheck || mode === 'checking') return;
    setError(null);
    setMode('checking');
    try {
      const fb = await api<RecallFeedback>(`/savant/topics/${step.topicId}/recall-check`, { body: { text } });
      try {
        localStorage.removeItem(draftKey); // the server has it now
      } catch {
        /* ignore */
      }
      setFeedback(fb);
      setMode('result');
    } catch (e) {
      setError((e as Error).message);
      setMode('write');
    }
  };

  return (
    <>
      <TopicHeader ctx={ctx} />
      <h2 className="font-serif text-[22px]">Without looking back, what do you remember?</h2>
      <p className="mt-1 text-[13.5px] text-muted">
        Write down everything you can: terms, ideas, how they connect. Pulling it from memory is what makes it stick.
        {step.aiAvailable ? ' Then the AI checks it against the lesson and shows you exactly where the holes are.' : ' Then compare with the summary.'}
      </p>
      <textarea
        className={`input mt-5 font-serif text-[16px] leading-relaxed ${mode === 'write' ? 'min-h-40' : 'min-h-24 opacity-80'}`}
        placeholder={t('ph.brain.dump')}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
            e.preventDefault();
            void check();
          }
        }}
        disabled={mode !== 'write'}
        autoFocus
      />

      {mode === 'write' && (
        <>
          {error && (
            <div role="alert" className="mt-4 rounded-lg border border-bad/30 bg-bad-bg px-4 py-3 text-[13.5px] leading-relaxed">
              <div className="font-semibold text-bad">The AI couldn’t check your recall.</div>
              <div className="mt-0.5 text-ink-2">{error}</div>
            </div>
          )}
          <div className="mt-5 flex flex-wrap items-center gap-2">
            {canCheck ? (
              <>
                <Button variant="primary" size="lg" onClick={() => void check()}>
                  <Sparkles className="size-4" /> {error ? 'Try again' : feedback ? 'Re-check my recall' : 'Check my recall'}
                </Button>
                {feedback && !error ? (
                  <Button variant="ghost" size="lg" onClick={() => setMode('result')}>
                    Back to my feedback
                  </Button>
                ) : (
                  <Button variant="ghost" size="lg" onClick={() => setMode('summary')}>
                    {error ? 'Show the summary instead' : 'Just show the summary'}
                  </Button>
                )}
                <span className="ml-1 hidden text-[12px] text-faint sm:inline">Ctrl+Enter to check</span>
              </>
            ) : (
              <Button variant="primary" size="lg" onClick={() => setMode('summary')}>
                {text.trim() ? 'Compare with the summary' : 'Show the summary'}
              </Button>
            )}
          </div>
          {step.aiAvailable && words > 0 && words < 3 && <p className="mt-2 text-[12.5px] text-muted">Write a little more to get AI feedback on it.</p>}
          {!step.aiAvailable && <p className="mt-2 text-[12.5px] text-muted">AI feedback on your recall needs an AI provider: add one in Settings → AI providers.</p>}
        </>
      )}

      {mode === 'checking' && (
        <div className="mt-6 rounded-xl border border-line bg-surface">
          <Loading label="Checking what you remembered against the lesson… (usually 10–30 seconds)" />
        </div>
      )}

      {mode === 'result' && feedback && <RecallReport fb={feedback} />}

      {(mode === 'result' || mode === 'summary') && (
        <div className="rise mt-8">
          {mode === 'result' ? (
            <details className="group rounded-xl border border-line bg-surface px-5 py-4">
              <summary className="cursor-pointer select-none text-[13px] font-semibold text-ink-2">Full summary · what you must remember</summary>
              <SummaryList items={step.summary} />
            </details>
          ) : (
            <>
              <div className="eyebrow">Summary · what you must remember</div>
              <SummaryList items={step.summary} />
            </>
          )}
          <p className="mt-5 text-[13px] text-muted">
            The quiz checks {step.points.length} points
            {mode === 'result' && feedback && feedback.counts.correct < feedback.points.length
              ? ', including everything marked above as missing or wrong.'
              : `: ${step.points.slice(0, 6).join(', ')}${step.points.length > 6 ? '…' : '.'}`}
          </p>
          <div className="mt-6 flex flex-wrap gap-2">
            <Button variant="primary" size="lg" loading={ctx.busy} onClick={() => ctx.act('recall-done', { text })}>
              Start the quiz <ArrowRight className="size-4" />
            </Button>
            {step.aiAvailable && (
              <Button variant="secondary" size="lg" onClick={() => setMode('write')}>
                {mode === 'result' ? 'Add more & re-check' : 'Back to my answer'}
              </Button>
            )}
          </div>
        </div>
      )}
    </>
  );
}

export const STATUS: Record<RecallStatus, { label: string; bar: string; pill: string; title: string }> = {
  wrong: { label: 'Wrong', bar: 'bg-bad', pill: 'bg-bad-bg text-bad', title: 'Got wrong' },
  missing: { label: 'Missing', bar: 'bg-line-strong', pill: 'bg-sunk text-ink-2', title: 'Left out' },
  partial: { label: 'Partly', bar: 'bg-mark-strong', pill: 'bg-mark text-ink', title: 'Partly there' },
  correct: { label: 'Right', bar: 'bg-good', pill: 'bg-good-bg text-good', title: 'Got right' },
};
export const ORDER: RecallStatus[] = ['wrong', 'missing', 'partial', 'correct'];

export function RecallReport({ fb }: { fb: RecallFeedback }) {
  const total = fb.points.length || 1;
  const recalled = fb.counts.correct + fb.counts.partial;
  return (
    <div className="rise mt-8 space-y-6">
      <section className="rounded-xl border border-line bg-surface p-5">
        <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
          <div className="font-serif text-[24px] leading-tight">{fb.counts.correct === fb.points.length ? 'You remembered everything.' : `You recalled ${recalled} of ${fb.points.length} points`}</div>
          <div className="num font-mono text-[13px] text-muted">{pct(fb.score)}</div>
        </div>
        <div className="mt-3 flex h-2 overflow-hidden rounded-full bg-sunk" aria-hidden>
          {ORDER.slice()
            .reverse()
            .map((k) => (fb.counts[k] ? <div key={k} className={STATUS[k].bar} style={{ width: `${(fb.counts[k] / total) * 100}%` }} /> : null))}
        </div>
        <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-[12px] text-muted">
          {ORDER.slice()
            .reverse()
            .filter((k) => fb.counts[k])
            .map((k) => (
              <span key={k} className="inline-flex items-center gap-1.5">
                <span className={`size-2 rounded-full ${STATUS[k].bar}`} /> {fb.counts[k]} {STATUS[k].label.toLowerCase()}
              </span>
            ))}
        </div>
        {fb.overall && (
          <p className="mt-4 text-[15px] leading-relaxed text-ink-2">
            <Rich text={fb.overall} />
          </p>
        )}
        <div className="mt-3 text-[11.5px] text-faint">Checked by {fb.model}</div>
      </section>

      {fb.errors.length > 0 && (
        <section>
          <div className="eyebrow">Mistakes in what you wrote</div>
          <ul className="mt-3 space-y-3">
            {fb.errors.map((e, i) => (
              <li key={i} className="rounded-xl border border-bad/25 bg-surface p-4">
                <div className="text-[13px] text-muted">You wrote</div>
                <div className="mt-0.5 font-serif text-[16px] leading-snug text-bad line-through decoration-bad/40">
                  “<Rich text={e.you_wrote} />”
                </div>
                <div className="mt-2.5 flex gap-2 text-[15px] leading-snug text-ink">
                  <Check className="mt-0.5 size-4 shrink-0 text-good" strokeWidth={2.5} />
                  <span>
                    <Rich text={e.correction} />
                  </span>
                </div>
                {e.why && (
                  <p className="mt-2 text-[13.5px] leading-relaxed text-muted">
                    <Rich text={e.why} />
                  </p>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}

      <section>
        <div className="eyebrow">Point by point</div>
        <ul className="mt-3 divide-y divide-line overflow-hidden rounded-xl border border-line bg-surface">
          {ORDER.flatMap((k) => fb.points.filter((p) => p.status === k)).map((p) => (
            <li key={p.pointId} className="flex gap-3 px-4 py-3.5">
              <span className={`mt-0.5 h-fit w-[58px] shrink-0 rounded py-0.5 text-center text-[11px] font-semibold ${STATUS[p.status].pill}`}>{STATUS[p.status].label}</span>
              <div className="min-w-0">
                <div className="text-[14px] font-semibold text-ink">
                  <Rich text={p.label} />
                </div>
                <div className={`mt-0.5 text-[14px] leading-relaxed ${p.status === 'correct' ? 'text-muted' : 'text-ink-2'}`}>
                  <Rich text={p.note} />
                </div>
              </div>
            </li>
          ))}
        </ul>
      </section>

      {fb.focus && (
        <section className="rounded-xl border border-line border-l-2 border-l-mark-strong bg-surface px-5 py-4 shadow-xs">
          <div className="text-[11px] font-semibold uppercase tracking-[0.08em] text-muted">Before the quiz, focus on</div>
          <p className="mt-1 text-[15px] leading-relaxed text-ink">
            <Rich text={fb.focus} />
          </p>
        </section>
      )}
    </div>
  );
}
