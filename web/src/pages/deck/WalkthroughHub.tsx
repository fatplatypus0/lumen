import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight, BookOpen, Check } from 'lucide-react';
import { api } from '../../api';
import { paths } from '../../paths';
import { Loading, btn } from '../../components/ui';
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

  useEffect(() => {
    api<HubItem[]>(`/decks/${deck.id}/walk`)
      .then(setItems)
      .catch(() => setItems([]));
  }, [deck.id]);

  if (!items) return <Loading />;
  const byId = new Map(items.map((i) => [i.material.id, i]));
  const ready = deck.materials.filter((m) => m.status === 'ready');
  const busy = deck.materials.filter((m) => m.status !== 'ready');

  return (
    <div className="mx-auto max-w-3xl px-5 pb-24 pt-8 md:px-8">
      <div className="eyebrow">Walkthrough</div>
      <h1 className="mt-1.5 font-serif text-[28px] font-[450] leading-tight tracking-[-0.015em]">Every page, proven.</h1>
      <p className="mt-2 max-w-xl text-[14px] leading-relaxed text-muted">
        Read a source page by page and answer its questions before moving on — so nothing slips through untested. A green tick means you proved that page (and proved it recently — ticks come up for a
        fresh recheck after a few days); pages with no questions count complete once read. Practice and Savant keep cycling the material afterwards.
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
          const pct = (n: number) => (total ? `${Math.round((n / total) * 100)}%` : '0%');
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
                {started && (
                  <>
                    <div className="mt-2.5 flex h-2 max-w-sm overflow-hidden rounded-full bg-line" role="img" aria-label={`${completePages} of ${total} pages complete`}>
                      {freshVerified > 0 && <span className="h-full bg-good transition-[width] duration-500" style={{ width: pct(freshVerified) }} />}
                      {readComplete > 0 && <span className="h-full bg-good/35 transition-[width] duration-500" style={{ width: pct(readComplete) }} />}
                      {visited + recheckDue > 0 && <span className="h-full bg-mark-strong transition-[width] duration-500" style={{ width: pct(visited + recheckDue) }} />}
                      {shaky > 0 && <span className="h-full bg-bad transition-[width] duration-500" style={{ width: pct(shaky) }} />}
                    </div>
                    <div className="mt-1.5 flex flex-wrap items-center gap-x-2 text-[12px] text-muted">
                      {complete ? (
                        <span className="inline-flex items-center gap-1 font-medium text-good">
                          <Check className="size-3.5" strokeWidth={2.5} aria-hidden /> Complete — every page proved or read
                        </span>
                      ) : (
                        <>
                          <span>
                            <span className="num font-semibold text-ink-2">{completePages}</span> of {total} complete
                          </span>
                          <span className="num">
                            · {verified} verified
                            {readComplete > 0 ? ` · ${readComplete} read-only` : ''}
                            {visited > 0 ? ` · ${visited} read` : ''}
                          </span>
                          {recheckDue > 0 && <span className="num text-mark-strong">· {recheckDue} due for a recheck</span>}
                          {shaky > 0 && <span className="num text-bad">· {shaky} shaky</span>}
                          {inProgress > 0 && <span>· questions in progress</span>}
                          {h?.currentPage != null && <span>· resumes at page {h.currentPage}</span>}
                        </>
                      )}
                    </div>
                  </>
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
