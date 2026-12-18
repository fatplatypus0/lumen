import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ChevronRight, ArrowRight, Check, Flame } from 'lucide-react';
import { api, pct, session, type DeckSummary } from '../api';
import { paths } from '../paths';
import { Button, Cover, Meter, Skeleton, Spinner, btn, useToast } from '../components/ui';
import { stashFiles } from '../components/UploadList';
import { DownloadBackup, RestoreBackup } from '../components/Backup';
import { useTitle } from '../title';

export default function Library() {
  useTitle('Library');
  const [decks, setDecks] = useState<DeckSummary[] | null>(null);

  useEffect(() => {
    let t: ReturnType<typeof setTimeout>;
    let alive = true;
    const load = () =>
      api<DeckSummary[]>('/decks').then((d) => {
        if (!alive) return;
        setDecks(d);
        if (d.some((x) => x.processing)) t = setTimeout(load, 2500);
      });
    load().catch(() => setDecks([]));
    return () => {
      alive = false;
      clearTimeout(t);
    };
  }, []);

  if (decks === null) return <LibrarySkeleton />;
  if (decks.length === 0) return <Welcome />;

  const due = decks.reduce((a, d) => a + d.cardsDue, 0);
  const reviews = decks.reduce((a, d) => a + d.savantDue, 0);
  const allClear = due === 0 && reviews === 0;
  // The deck with the most waiting work is where "Start reviewing" sends you.
  const busiest = decks.reduce((a, d) => (d.cardsDue + d.savantDue > a.cardsDue + a.savantDue ? d : a), decks[0]);
  const minutes = Math.max(1, Math.round(due * 0.4 + reviews * 4));
  return (
    <div className="mx-auto max-w-5xl px-5 pb-20 pt-10 md:px-8">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="title">Library</h1>
          <p className="mt-2 text-[14px] text-muted">
            {decks.length} deck{decks.length === 1 ? '' : 's'}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {session.backups && (
            <>
              <RestoreBackup variant="ghost" label="Restore" />
              <DownloadBackup variant="secondary" label="Back up" />
            </>
          )}
          <Link to={paths.cutter()} className={btn('secondary')}>
            Cut a PDF
          </Link>
        </div>
      </div>

      {/* the day's plan, promoted to a real object: what's due, roughly how long, one way in */}
      {!allClear && (
        <div className="mt-6 flex flex-wrap items-center gap-x-6 gap-y-3 rounded-xl border border-line bg-surface px-5 py-4 shadow-xs">
          <div className="min-w-0 flex-1">
            <div className="eyebrow">Today</div>
            <p className="mt-1 text-[13.5px] text-ink-2">
              {due > 0 && (
                <b className="text-ink">
                  {due} card{due === 1 ? '' : 's'}
                </b>
              )}
              {due > 0 && reviews > 0 && ' and '}
              {reviews > 0 && (
                <b className="text-ink">
                  {reviews} chapter review{reviews === 1 ? '' : 's'}
                </b>
              )}{' '}
              waiting · about {minutes} min
            </p>
          </div>
          <Link to={busiest.cardsDue > 0 ? paths.cards(busiest.id) : paths.savant(busiest.id)} className={btn('primary', 'sm')}>
            Start reviewing <ArrowRight className="size-3.5" />
          </Link>
        </div>
      )}
      {/* the day's reward, promoted to a real moment: the loop closed, say so properly */}
      {allClear && decks.some((d) => d.questions > 0) && (
        <div className="mt-6 flex flex-wrap items-center gap-x-5 gap-y-3 rounded-xl border border-line bg-surface px-5 py-5 shadow-xs">
          <span className="pop relative flex size-11 shrink-0 items-center justify-center rounded-full bg-ink text-on-ink shadow-md">
            <span aria-hidden className="halo absolute inset-0 rounded-full border-2 border-mark-strong" />
            <Check className="draw-check size-5" strokeWidth={2.5} />
          </span>
          <div className="rise min-w-0 flex-1" style={{ animationDelay: '0.1s' }}>
            <div className="font-serif text-[22px] leading-tight text-ink">All clear for today.</div>
            <p className="mt-0.5 text-[13px] text-muted">Every card and review is done. Spaced repetition does the rest — come back tomorrow, or get ahead now.</p>
          </div>
          <Link to={paths.practice(busiest.id)} className={btn('secondary', 'sm')}>
            Practice anyway
          </Link>
        </div>
      )}
      {session.backups && decks.length === 1 && decks[0].title.endsWith('— Sample') && (
        <div className="mt-6 flex flex-wrap items-center gap-x-4 gap-y-2 rounded-xl border border-line bg-surface px-5 py-4 shadow-xs">
          <p className="min-w-0 flex-1 text-[13.5px] leading-relaxed text-ink-2">
            <b className="text-ink">Missing your decks?</b> The preview resets sometimes. If you downloaded a backup, restore it and everything comes back.
          </p>
          <RestoreBackup variant="primary" size="sm" label="Restore backup" />
        </div>
      )}

      <div className="mt-8 grid gap-4 sm:grid-cols-2">
        {decks.map((d) => {
          const days = daysToExam(d.exam_date);
          const waiting = d.cardsDue + d.savantDue;
          return (
            <Link key={d.id} to={paths.deck(d.id)} className="group flex flex-col rounded-xl border border-line bg-surface p-5 shadow-xs transition hover:border-line-strong hover:shadow-sm">
              <div className="flex items-start gap-4">
                <Cover id={d.id} title={d.title} size="lg" />
                <div className="min-w-0 flex-1">
                  <div className="truncate font-serif text-[19px] font-[470] leading-snug tracking-[-0.01em] text-ink">{d.title}</div>
                  <div className="mt-1 flex flex-wrap items-center gap-x-1.5 gap-y-1 text-[12.5px] text-muted">
                    {d.processing ? (
                      <>
                        <Spinner className="size-3" /> Preparing questions…
                      </>
                    ) : (
                      <>
                        <span>
                          {d.files} source{d.files === 1 ? '' : 's'} · {d.questions} questions
                        </span>
                        {d.streak > 0 && (
                          <span className="inline-flex items-center gap-1">
                            · <Flame aria-hidden className="size-3 text-mark-strong" strokeWidth={2.25} /> {d.streak}-day streak
                          </span>
                        )}
                        {days !== null &&
                          (days >= 0 && days <= 7 ? (
                            <span className="rounded-[4px] bg-mark px-1.5 py-px text-[11.5px] font-medium text-ink">{examLabel(days)}</span>
                          ) : (
                            <span>· {examLabel(days)}</span>
                          ))}
                      </>
                    )}
                  </div>
                </div>
                <ChevronRight className="mt-1 size-4 shrink-0 text-faint transition group-hover:translate-x-0.5 group-hover:text-ink" />
              </div>
              <div className="mt-5">
                <div className="flex items-baseline justify-between gap-3">
                  <span className="eyebrow">Readiness</span>
                  <span className="num font-serif text-[24px] leading-none tracking-[-0.01em] text-ink">{pct(d.mastery)}</span>
                </div>
                <Meter value={d.mastery} className="mt-2" height="h-1.5" />
                <div className="num mt-2.5 text-[12.5px]">
                  {waiting > 0 ? (
                    <span className="font-medium text-ink">
                      {d.cardsDue > 0 && `${d.cardsDue} card${d.cardsDue === 1 ? '' : 's'}`}
                      {d.cardsDue > 0 && d.savantDue > 0 && ' · '}
                      {d.savantDue > 0 && `${d.savantDue} review${d.savantDue === 1 ? '' : 's'}`} due
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1 text-faint">
                      <Check className="size-3" strokeWidth={2.5} /> all clear
                    </span>
                  )}
                </div>
              </div>
            </Link>
          );
        })}
      </div>
    </div>
  );
}

/** Same shape as the loaded page, so nothing jumps when the data lands. */
function LibrarySkeleton() {
  return (
    <div className="mx-auto max-w-5xl px-5 pb-20 pt-10 md:px-8">
      <h1 className="title">Library</h1>
      <Skeleton className="mt-3 h-4 w-56" />
      <div className="mt-8 grid gap-4 sm:grid-cols-2">
        {[0, 1].map((i) => (
          <div key={i} className="rounded-xl border border-line bg-surface p-5 shadow-xs">
            <div className="flex items-start gap-4">
              <Skeleton className="h-16 w-12 rounded-[3px]" />
              <div className="min-w-0 flex-1">
                <Skeleton className="h-5 w-48 max-w-full" />
                <Skeleton className="mt-2 h-3 w-32" />
              </div>
            </div>
            <div className="mt-5">
              <Skeleton className="h-3 w-full" />
              <Skeleton className="mt-3 h-3 w-24" />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

const daysToExam = (iso: string | null) => (iso ? Math.ceil((new Date(iso + 'T23:59:59').getTime() - Date.now()) / 86400000) : null);
const examLabel = (d: number) => (d < 0 ? 'exam passed' : d === 0 ? 'exam today' : d === 1 ? 'exam tomorrow' : `exam in ${d}d`);

function Welcome() {
  const nav = useNavigate();
  const toast = useToast();
  const input = useRef<HTMLInputElement>(null);
  const [drag, setDrag] = useState(false);
  const [loadingSample, setLoadingSample] = useState(false);

  const take = (files: FileList | null) => {
    if (!files?.length) return;
    stashFiles(Array.from(files));
    nav(paths.newDeck());
  };

  const sample = async () => {
    setLoadingSample(true);
    try {
      const d = await api<DeckSummary>('/sample', { body: {} });
      nav(paths.deck(d.id));
    } catch (e) {
      toast((e as Error).message, 'err');
      setLoadingSample(false);
    }
  };

  return (
    <div className="mx-auto max-w-2xl px-5 pb-20 pt-16 md:pt-24">
      <div className="eyebrow">Welcome</div>
      <h1 className="mt-3 font-serif text-[44px] font-[420] leading-[1.05] tracking-[-0.02em] md:text-[52px]">
        Study the pages that <span className="hl">matter</span>.
      </h1>
      <p className="mt-5 max-w-lg text-[15px] leading-relaxed text-muted">
        Drop in a textbook chapter, lecture slides or notes — PDF, PowerPoint or Word. Lumen cuts it to the pages you need, then builds practice questions, flashcards and a study guide, each linked
        back to its source page.
      </p>

      <div
        onDragOver={(e) => {
          e.preventDefault();
          setDrag(true);
        }}
        onDragLeave={() => setDrag(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDrag(false);
          take(e.dataTransfer.files);
        }}
        onClick={() => input.current?.click()}
        role="button"
        tabIndex={0}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            input.current?.click();
          }
        }}
        className={`mt-10 cursor-pointer rounded-xl border border-dashed px-6 py-12 text-center transition ${drag ? 'border-ink bg-surface' : 'border-line-strong bg-surface/60 hover:border-faint hover:bg-surface'}`}
      >
        <div className="text-[15px] font-medium">Drop a PDF here, or click to choose</div>
        <div className="mt-1 text-[13px] text-muted">PDF, TXT or Markdown, up to 200 MB</div>
        <input ref={input} type="file" multiple accept=".pdf,.txt,.md,.markdown,.csv,.docx,.pptx" className="hidden" onChange={(e) => take(e.target.files)} />
      </div>

      <div className="mt-5 flex flex-wrap items-center gap-x-5 gap-y-3">
        <Button variant="ghost" className="-ml-3" onClick={sample} loading={loadingSample}>
          Try it with a sample chapter <ArrowRight className="size-3.5" />
        </Button>
        <Link to={paths.cutter()} className="text-[13px] font-medium text-muted hover:text-ink">
          Just need to cut a PDF?
        </Link>
        {session.backups && <RestoreBackup variant="ghost" size="sm" label="Restore a backup" />}
      </div>

      <div className="mt-16 grid gap-8 border-t border-line pt-8 sm:grid-cols-3">
        {[
          ['Cut', 'Keep only pages 40–62 of a 600-page book. Everything else ignores the rest.'],
          ['Practice', 'Questions adapt to what you keep getting wrong, with the source quoted.'],
          ['Remember', 'Flashcards come back right before you would forget them.'],
        ].map(([t, d]) => (
          <div key={t}>
            <div className="font-serif text-[17px]">{t}</div>
            <p className="mt-1 text-[13px] leading-relaxed text-muted">{d}</p>
          </div>
        ))}
      </div>
    </div>
  );
}
