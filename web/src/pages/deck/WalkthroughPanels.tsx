import { useState } from 'react';
import { ArrowRight, EyeOff, Sparkles } from 'lucide-react';
import type { Response } from '../../api';
import { Button } from '../../components/ui';
import { QuestionView } from '../../components/QuestionView';
import type { ClosedKind, WalkQ } from './walkTypes';
import { t } from '../../i18n';

/**
 * The left half while the book is shut (predict, prove, warm-up, recap, say-it-back):
 * the page is not rendered at all, so answers can only come from memory. Showing the
 * page is allowed but ends the run — proving only counts when it was closed-book.
 */
export function ClosedBookPanel({ kind, page, onPeek }: { kind: ClosedKind; page: number; onPeek?: () => void }) {
  const copy: Record<ClosedKind, { title: string; body: string; peek?: string }> = {
    predict: {
      title: 'Guess first',
      body: 'Try the question on the right from what you already know. A wrong guess is fine — it helps the real answer stick when you read.',
      peek: 'Show the page',
    },
    prove: {
      title: 'Answer from memory',
      body: 'The page stays shut while you answer. Showing it ends this run — you’ll read the page again and start the questions over.',
      peek: 'Show the page — end this run',
    },
    warmup: {
      title: 'From memory',
      body: 'These warm-up questions come from pages you already covered — the page stays shut for them too.',
      peek: 'Show the page — end the warm-up',
    },
    recap: {
      title: 'From memory',
      body: 'Mixed questions from pages with a passed check, answered with the book shut.',
      peek: 'Show the page — end the recap',
    },
    remed: {
      title: 'From memory',
      body: 'Retry the missed questions with the page shut — showing it just ends the retry.',
      peek: 'Show the page — end retry',
    },
    extra: { title: 'From memory', body: 'The page stays shut during alternate practice. This does not change your page check.', peek: 'Show the page — end practice' },
    explain: {
      title: 'Say it back first',
      body: 'Explain this page in your own words while it’s still shut — then the page opens so you can check yourself against it.',
    },
  };
  const c = copy[kind];
  return (
    <div className="flex h-full flex-col items-center justify-center px-8 py-10 text-center">
      <span className="flex size-12 items-center justify-center rounded-full bg-sunk text-muted" aria-hidden>
        <EyeOff className="size-6" strokeWidth={1.5} aria-hidden />
      </span>
      <p className="eyebrow mt-5">{kind === 'warmup' || kind === 'recap' || kind === 'remed' ? 'Book closed' : `Page ${page} closed`}</p>
      <h2 className="mt-2 font-serif text-[24px] font-[450] leading-tight">{c.title}</h2>
      <p className="mt-2 max-w-[420px] text-[14px] leading-relaxed text-ink-2">{c.body}</p>
      {onPeek && c.peek && (
        <button type="button" onClick={onPeek} className="mt-5 text-[12.5px] font-medium text-muted underline decoration-line underline-offset-2 transition hover:text-ink">
          {c.peek}
        </button>
      )}
    </div>
  );
}

/** "Say it back" — self-explanation prompt after proving a page. Self-rated in the MVP. */
export function ExplainBack({ page, explained, onExplained, onNotYet }: { page: number; explained: boolean; onExplained: () => void | Promise<unknown>; onNotYet: () => void }) {
  const [text, setText] = useState('');
  if (explained)
    return (
      <p className="mt-6 flex items-center gap-2 text-[13px] font-medium text-good">
        <Sparkles className="size-4 shrink-0" strokeWidth={2} aria-hidden /> You explained this page back ✓
      </p>
    );
  return (
    <div className="mt-7 rounded-xl border border-line bg-surface px-4 py-3.5">
      <label htmlFor={`explain-${page}`} className="flex items-center gap-2 text-[13px] font-medium text-ink">
        <Sparkles className="size-4 text-mark-strong" strokeWidth={2} aria-hidden /> Say this page back, in your own words
      </label>
      <textarea
        id={`explain-${page}`}
        value={text}
        onChange={(e) => setText(e.target.value)}
        rows={3}
        placeholder={t('ph.no.peeking.write.what.the.page.was.really.about')}
        className="input mt-2.5 resize-y text-[14px] leading-relaxed"
      />
      <div className="mt-2.5 flex flex-wrap items-center gap-2">
        <Button size="sm" disabled={text.trim().length < 12} onClick={onExplained}>
          I covered the main ideas
        </Button>
        <button type="button" onClick={onNotYet} className="text-[12.5px] font-medium text-muted underline decoration-line underline-offset-2 transition hover:text-ink">
          Not yet — reread the page
        </button>
      </div>
    </div>
  );
}

/** The pretest prime: guess at the page's first question before reading. Local only — never submitted. */
export function PredictCard({ q, deckId, onDone, onReport }: { q: WalkQ; deckId: number; onDone: () => void; onReport?: (q: WalkQ) => void }) {
  const [response, setResponse] = useState<Response | null>(null);
  return (
    <div className="rise">
      <div className="flex items-center gap-2 text-mark-strong">
        <Sparkles className="size-4" strokeWidth={2} aria-hidden />
        <span className="text-[12px] font-semibold uppercase tracking-[0.09em]">Before you read</span>
      </div>
      <h2 className="mt-2 font-serif text-[22px] font-[450] leading-tight">Take a guess at this one</h2>
      <p className="mt-1.5 max-w-md text-[13.5px] leading-relaxed text-muted">Wrong guesses are fine — trying first makes your brain spot the answer while reading. This one doesn’t count.</p>
      <div className="mt-5 max-w-[560px]">
        <QuestionView q={q} deckId={deckId} response={response} onChange={setResponse} reveal={null} />
        {onReport && (
          <button type="button" onClick={() => onReport(q)} className="mt-3 text-[12px] font-medium text-faint underline decoration-line underline-offset-2 transition hover:text-ink">
            Report this question
          </button>
        )}
      </div>
      <Button variant="primary" size="lg" className="mt-5" onClick={onDone}>
        Read the page <ArrowRight className="size-4" strokeWidth={2} aria-hidden />
      </Button>
    </div>
  );
}
