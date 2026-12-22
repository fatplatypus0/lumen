import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ChevronRight, ArrowRight, Check, Flame } from 'lucide-react';
import { api, pct, session, type DeckSummary } from '../api';
import { paths } from '../paths';
import { Button, Cover, Meter, Skeleton, Spinner, btn, useToast } from '../components/ui';
import { stashFiles } from '../components/UploadList';
import { DownloadBackup, RestoreBackup } from '../components/Backup';
import { useTitle } from '../title';
import { examInDays, examState } from '../exam';
import { t, tf, tn } from '../i18n';

export default function Library() {
  useTitle(t('nav.library'));
  const [decks, setDecks] = useState<DeckSummary[] | null>(null);

  useEffect(() => {
    let pollT: ReturnType<typeof setTimeout>;
    let alive = true;
    const load = () =>
      api<DeckSummary[]>('/decks').then((d) => {
        if (!alive) return;
        setDecks(d);
        if (d.some((x) => x.processing)) pollT = setTimeout(load, 2500);
      });
    load().catch(() => setDecks([]));
    return () => {
      alive = false;
      clearTimeout(pollT);
    };
  }, []);

  if (decks === null) return <LibrarySkeleton />;
  if (decks.length === 0) return <Welcome />;

  // Library is the shelf only. The daily plan (due counts, "start here", all-clear)
  // lives on Today — one surface owns it, so the two pages don't compete.
  return (
    <div className="mx-auto max-w-5xl px-5 pb-20 pt-10 md:px-8">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="title">{t('nav.library')}</h1>
          <p className="mt-2 text-[14px] text-muted">
            {tn('lib.deckCount', decks.length)} ·{' '}
            <Link to={paths.today()} className="font-medium text-ink underline decoration-line-strong underline-offset-[3px] hover:decoration-ink">
              {t('lib.todaysPlan')}
            </Link>
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {session.backups && (
            <>
              <RestoreBackup variant="ghost" label={t('lib.restore')} />
              <DownloadBackup variant="secondary" label={t('lib.back.up')} />
            </>
          )}
          <Link to={paths.cutter()} className={btn('secondary')}>
            {t('lib.cutPdf')}
          </Link>
        </div>
      </div>

      {session.backups && decks.length === 1 && decks[0].title.endsWith('— Sample') && (
        <div className="mt-6 flex flex-wrap items-center gap-x-4 gap-y-2 rounded-xl border border-line bg-surface px-5 py-4 shadow-xs">
          <p className="min-w-0 flex-1 text-[13.5px] leading-relaxed text-ink-2">
            <b className="text-ink">{t('lib.missingDecks')}</b> {t('lib.previewResets')}
          </p>
          <RestoreBackup variant="primary" size="sm" label={t('backup.restore')} />
        </div>
      )}

      <div className="mt-8 grid gap-4 sm:grid-cols-2">
        {decks.map((d) => {
          const exam = examState(d.exam_date);
          const days = exam.daysLeft; // null ⇔ no exam or exam already passed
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
                        <Spinner className="size-3" /> {t('today.preparingQ')}
                      </>
                    ) : (
                      <>
                        <span>
                          {tn('lib.source', d.files)} · {d.questions} {t('lib.questions')}
                        </span>
                        {d.streak > 0 && (
                          <span className="inline-flex items-center gap-1">
                            · <Flame aria-hidden className="size-3 text-mark-strong" strokeWidth={2.25} /> {tf('lib.streak', { n: d.streak })}
                          </span>
                        )}
                        {exam.set &&
                          (exam.passed ? (
                            <span>· {t('exam.passed')}</span>
                          ) : days !== null && days <= 7 ? (
                            <span className="rounded-[4px] bg-mark px-1.5 py-px text-[11.5px] font-medium text-ink">{examLabel(days)}</span>
                          ) : (
                            <span>· {examLabel(days!)}</span>
                          ))}
                      </>
                    )}
                  </div>
                </div>
                <ChevronRight className="mt-1 size-4 shrink-0 text-faint transition group-hover:translate-x-0.5 group-hover:text-ink" />
              </div>
              <div className="mt-5">
                <div className="flex items-baseline justify-between gap-3">
                  <span className="eyebrow">{t('lib.readiness')}</span>
                  <span className="num font-serif text-[24px] leading-none tracking-[-0.01em] text-ink">{pct(d.mastery)}</span>
                </div>
                <Meter value={d.mastery} className="mt-2" height="h-1.5" />
                <div className="num mt-2.5 text-[12.5px]">
                  {waiting > 0 ? (
                    <span className="font-medium text-ink">
                      {d.cardsDue > 0 && tn('lib.dueCards', d.cardsDue)}
                      {d.cardsDue > 0 && d.savantDue > 0 && ' · '}
                      {d.savantDue > 0 && tn('lib.dueReviews', d.savantDue)} {t('lib.due')}
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1 text-faint">
                      <Check className="size-3" strokeWidth={2.5} /> {t('lib.allClear')}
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
      <h1 className="title">{t('nav.library')}</h1>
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

/** Server `days_left` (inclusive ceil) → calendar label: today / tomorrow / in Nd. */
const examLabel = (daysLeft: number) => {
  const d = examInDays(daysLeft);
  return d === 0 ? t('exam.today') : d === 1 ? t('exam.tomorrow') : tf('exam.in', { n: d });
};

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
      <div className="eyebrow">{t('lib.welcome')}</div>
      <h1 className="mt-3 font-serif text-[44px] font-[420] leading-[1.05] tracking-[-0.02em] md:text-[52px]">
        {t('lib.hero.pre')} <span className="hl">{t('lib.hero.hl')}</span>.
      </h1>
      <p className="mt-5 max-w-lg text-[15px] leading-relaxed text-muted">{t('lib.hero.body')}</p>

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
        <div className="text-[15px] font-medium">{t('katana.drop')}</div>
        <div className="mt-1 text-[13px] text-muted">{t('lib.formats')}</div>
        <input ref={input} type="file" multiple accept=".pdf,.txt,.md,.markdown,.csv,.docx,.pptx" className="hidden" onChange={(e) => take(e.target.files)} />
      </div>

      <div className="mt-5 flex flex-wrap items-center gap-x-5 gap-y-3">
        <Button variant="ghost" className="-ml-3" onClick={sample} loading={loadingSample}>
          {t('lib.trySample')} <ArrowRight className="size-3.5" />
        </Button>
        <Link to={paths.cutter()} className="text-[13px] font-medium text-muted hover:text-ink">
          {t('lib.justCut')}
        </Link>
        {session.backups && <RestoreBackup variant="ghost" size="sm" label={t('lib.restore.a.backup')} />}
      </div>

      <div className="mt-16 grid gap-8 border-t border-line pt-8 sm:grid-cols-3">
        {[
          ['Cut', 'Keep only pages 40–62 of a 600-page book. Everything else ignores the rest.'],
          ['Practice', 'Questions adapt to what you keep getting wrong, with the source quoted.'],
          ['Remember', 'Flashcards come back right before you would forget them.'],
        ].map(([head, d]) => (
          <div key={head}>
            <div className="font-serif text-[17px]">{head}</div>
            <p className="mt-1 text-[13px] leading-relaxed text-muted">{d}</p>
          </div>
        ))}
      </div>
    </div>
  );
}
