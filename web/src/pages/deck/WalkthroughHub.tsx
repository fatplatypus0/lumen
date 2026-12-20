import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight, BookOpen } from 'lucide-react';
import { WalkProgressSummary } from './WalkthroughSummary';
import { api } from '../../api';
import { paths } from '../../paths';
import { Button, Loading, btn } from '../../components/ui';
import { useDeck } from './DeckLayout';
import { StatusText } from './Sources';
import { useTitle } from '../../title';

/**
 * The Walkthrough tab: every source in this deck with its page-by-page standing —
 * how many pages are verified, where you left off — one click into the split view.
 */
interface HubItem {
  material: { id: number; name: string; kind: string; page_count: number | null };
  totalPages: number;
  questions: number;
  verified: number;
  readOnlyPages: number;
  readComplete: number;
  completePages: number;
  complete: boolean;
  inProgress: number;
  needsQuestions: number;
  lowTextPages: number;
  recheckDue: number;
  hardPages: number;
  visited: number;
  shaky: number;
  currentPage: number | null;
}

export default function WalkthroughHub() {
  const { deck } = useDeck();
  useTitle('Walkthrough', deck.title);
  const [items, setItems] = useState<HubItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let active = true;
    setItems(null);
    setError(null);
    api<HubItem[]>(`/decks/${deck.id}/walk`)
      .then((result) => {
        if (active) setItems(result);
      })
      .catch((e: unknown) => {
        if (active) setError(e instanceof Error && e.message ? e.message : 'Please try again.');
      });
    return () => {
      active = false;
    };
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- `attempt` is the retry nonce: bumping it re-fetches
  }, [deck.id, attempt]);

  if (error) return <HubLoadError message={error} onRetry={() => setAttempt((n) => n + 1)} />;
  if (!items) return <Loading />;
  const byId = new Map(items.map((i) => [i.material.id, i]));
  const ready = deck.materials.filter((m) => m.status === 'ready');
  const busy = deck.materials.filter((m) => m.status !== 'ready');

  return (
    <div className="mx-auto max-w-3xl px-5 pb-24 pt-8 md:px-8">
      <div className="eyebrow">Walkthrough</div>
      <h1 className="mt-1.5 font-serif text-[28px] font-[450] leading-tight tracking-[-0.015em]">Read, check, and revisit.</h1>
      <p className="mt-2 max-w-xl text-[14px] leading-relaxed text-muted">
        Read a source page by page, then check what you remember. A passed check means at least 70% of its questions were answered correctly, not that every idea was tested. Pages without questions
        can be marked read, but remain untested. Passed checks come due for a recheck after a few days.
      </p>

      <div className="mt-8 space-y-3">
        {ready.map((m) => {
          const h = byId.get(m.id);
          const total = h?.totalPages ?? 0;
          const verified = h?.verified ?? 0;
          const readComplete = h?.readComplete ?? 0;
          const completePages = h?.completePages ?? verified + readComplete;
          const visited = h?.visited ?? 0;
          const shaky = h?.shaky ?? 0;
          const inProgress = h?.inProgress ?? 0;
          const needsQuestions = h?.needsQuestions ?? 0;
          const recheckDue = h?.recheckDue ?? 0;
          const hardPages = h?.hardPages ?? 0;
          const freshVerified = Math.max(0, verified - recheckDue);
          const started = verified + readComplete + visited + shaky + inProgress > 0;
          const complete = h?.complete ?? (total > 0 && completePages === total);
          return (
            <div key={m.id} className="flex items-center gap-4 rounded-xl border border-line bg-surface px-5 py-4 shadow-xs">
              <span className="flex size-11 shrink-0 items-center justify-center rounded-lg bg-sunk text-muted" aria-hidden>
                <BookOpen className="size-5" strokeWidth={1.75} />
              </span>
              <div className="min-w-0 flex-1">
                <div className="truncate text-[15px] font-medium">{m.name}</div>
                <div className="num mt-0.5 text-[12.5px] text-muted">
                  {total} page{total === 1 ? '' : 's'}
                  {h && h.questions > 0 ? ` · ${h.questions} questions` : ''}
                  {needsQuestions > 0 && (
                    <span className="text-bad">
                      {' '}
                      · {needsQuestions} page{needsQuestions === 1 ? '' : 's'} need{needsQuestions === 1 ? 's' : ''} questions
                    </span>
                  )}
                  {hardPages > 0 && (
                    <span className="text-mark-strong">
                      {' '}
                      · {hardPages} hard page{hardPages === 1 ? '' : 's'}
                    </span>
                  )}
                </div>
                {h && (
                  <WalkProgressSummary
                    total={total}
                    passed={freshVerified}
                    readOnly={readComplete}
                    recheckDue={recheckDue}
                    shaky={shaky}
                    inProgress={inProgress}
                    currentPage={h.currentPage}
                    complete={complete}
                  />
                )}
              </div>
              <Link to={paths.walk(deck.id, m.id)} className={btn(complete ? 'secondary' : 'primary', 'sm', 'shrink-0')}>
                {complete ? 'Walk again' : started ? 'Continue' : 'Start walk'} <ArrowRight className="size-3.5" strokeWidth={2} aria-hidden />
              </Link>
            </div>
          );
        })}

        {busy.map((m) => (
          <div key={m.id} className="flex items-center gap-4 rounded-xl border border-dashed border-line px-5 py-4 opacity-70">
            <span className="flex size-11 shrink-0 items-center justify-center rounded-lg bg-sunk text-faint" aria-hidden>
              <BookOpen className="size-5" strokeWidth={1.75} />
            </span>
            <div className="min-w-0 flex-1">
              <div className="truncate text-[15px] font-medium text-ink-2">{m.name}</div>
              <div className="mt-0.5 text-[12.5px] text-muted">
                <StatusText m={m} />
              </div>
            </div>
          </div>
        ))}

        {deck.materials.length === 0 && (
          <div className="rounded-xl border border-dashed border-line-strong px-5 py-10 text-center">
            <p className="text-[14px] font-medium text-ink-2">No sources to walk yet</p>
            <p className="mx-auto mt-1 max-w-sm text-[13px] leading-relaxed text-muted">Add a PDF or text source and its pages will be ready to walk here, one by one.</p>
            <Link to={paths.sources(deck.id)} className={btn('primary', 'md', 'mt-4')}>
              Add a source
            </Link>
          </div>
        )}
      </div>
    </div>
  );
}

export function HubLoadError({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <div className="mx-auto max-w-md px-6 py-24 text-center" role="alert">
      <h1 className="title">Couldn’t load walkthroughs</h1>
      <p className="mt-3 text-muted">{message}</p>
      <Button variant="primary" size="md" className="mt-6" onClick={onRetry}>
        Try again
      </Button>
    </div>
  );
}
