import { Link } from 'react-router-dom';
import { ArrowLeft, Check, ChevronLeft, ChevronRight, ChevronsUp, RotateCcw, Shuffle, SkipForward } from 'lucide-react';
import { paths } from '../../paths';
import { pageComplete, pageStateLabel, type WalkPage } from './walkTypes';
import { t } from '../../i18n';

/** The top bar and per-page progress segments of the split view; counts are derived from the pages themselves. */
export function WalkthroughHeader({
  deckId,
  materialName,
  pages,
  current,
  pageJump,
  onPageJumpChange,
  onCommitPageJump,
  navLocked,
  runLocked,
  progressBusy,
  synthEligible,
  onGoToPage,
  onAttention,
  onToggleChrome,
  onReset,
  onSynthesis,
}: {
  deckId: number;
  materialName: string;
  pages: WalkPage[];
  current: number;
  pageJump: string;
  onPageJumpChange: (value: string) => void;
  onCommitPageJump: (raw: string) => void;
  navLocked: boolean;
  /** A run (prove/warm-up/synthesis/retry) is open — resetting would drop it. */
  runLocked: boolean;
  progressBusy: boolean;
  synthEligible: boolean;
  onGoToPage: (index: number) => void;
  onAttention: () => void;
  onToggleChrome: () => void;
  onReset: () => void;
  onSynthesis: () => void;
}) {
  const passedCount = pages.filter((p) => !p.read_only && p.state === 'verified' && p.proof_fresh !== false).length;
  const recheckDueCount = pages.filter((p) => !p.read_only && p.state === 'verified' && p.proof_fresh === false).length;
  const readCompleteCount = pages.filter((p) => p.read_only && pageComplete(p)).length;
  const shakyCount = pages.filter((p) => !p.read_only && p.state === 'shaky').length;
  return (
    <>
      <>
        {/* header */}
        <div className="flex h-12 shrink-0 items-center gap-3 px-4 md:px-5">
          <Link to={paths.sources(deckId)} className="rounded-md p-1.5 text-muted transition hover:bg-sunk hover:text-ink" aria-label={t('aria.back.to.sources.2')}>
            <ArrowLeft className="size-4" strokeWidth={1.75} aria-hidden />
          </Link>
          <div className="min-w-0 flex-1">
            <span className="block truncate font-serif text-[16px] font-[470] leading-tight">{materialName}</span>
          </div>
          {pages.length > 0 && (
            <span className="num hidden items-center gap-1 text-[12.5px] text-muted sm:flex">
              Page
              <input
                value={pageJump}
                disabled={navLocked}
                onChange={(e) => onPageJumpChange(e.target.value.replace(/[^\d]/g, '').slice(0, 4))}
                onFocus={(e) => e.currentTarget.select()}
                onBlur={() => onCommitPageJump(pageJump)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    onCommitPageJump(pageJump);
                    e.currentTarget.blur();
                  }
                }}
                inputMode="numeric"
                aria-label={t('aria.go.to.page.2')}
                title={t('title.type.a.page.number.and.press.enter')}
                className="w-10 rounded-md bg-sunk px-1 py-0.5 text-center text-[12.5px] text-ink outline-none ring-line transition focus:ring-1 disabled:opacity-40"
              />
              of {pages.length}
            </span>
          )}
          <span
            className="hidden items-center gap-1 text-[12.5px] text-muted md:flex"
            title={`${passedCount} current passed checks · ${readCompleteCount} marked read without questions · ${recheckDueCount} due for recheck · ${shakyCount} need another try`}
          >
            <Check className="size-3.5 text-good" strokeWidth={2.5} aria-hidden />
            <span className="num">
              {passedCount}/{pages.length} passed · {readCompleteCount} read only
            </span>
          </span>
          <div className="flex items-center gap-1">
            <button
              type="button"
              disabled={current <= 0 || navLocked}
              onClick={() => onGoToPage(current - 1)}
              aria-label={t('aria.previous.page.2')}
              className="rounded-md p-1.5 text-muted transition hover:bg-sunk hover:text-ink disabled:pointer-events-none disabled:opacity-30"
            >
              <ChevronLeft className="size-4" strokeWidth={2} aria-hidden />
            </button>
            <button
              type="button"
              disabled={current >= pages.length - 1 || navLocked}
              onClick={() => onGoToPage(current + 1)}
              aria-label={t('aria.next.page.2')}
              className="rounded-md p-1.5 text-muted transition hover:bg-sunk hover:text-ink disabled:pointer-events-none disabled:opacity-30"
            >
              <ChevronRight className="size-4" strokeWidth={2} aria-hidden />
            </button>
          </div>
          <button
            type="button"
            disabled={navLocked}
            onClick={onAttention}
            aria-label={t('aria.next.page.that.needs.attention.n')}
            title={t('title.next.page.that.needs.attention.n')}
            className="rounded-md p-1.5 text-muted transition hover:bg-sunk hover:text-ink disabled:pointer-events-none disabled:opacity-30"
          >
            <SkipForward className="size-4" strokeWidth={2} aria-hidden />
          </button>
          <button
            type="button"
            onClick={onToggleChrome}
            aria-label={t('aria.hide.controls.for.more.reading.space.h')}
            title={t('title.hide.controls.more.room.for.the.page.h')}
            className="hidden rounded-md p-1.5 text-muted transition hover:bg-sunk hover:text-ink md:block"
          >
            <ChevronsUp className="size-4" strokeWidth={2} aria-hidden />
          </button>
          <button
            type="button"
            disabled={runLocked || progressBusy}
            onClick={() => void onReset()}
            aria-label={t('aria.reset.this.walk')}
            title={t('title.reset.this.walk')}
            className="hidden rounded-md p-1.5 text-muted transition hover:bg-sunk hover:text-ink disabled:pointer-events-none disabled:opacity-30 md:block"
          >
            <RotateCcw className="size-4" strokeWidth={2} aria-hidden />
          </button>
          <button
            type="button"
            disabled={!synthEligible || navLocked}
            onClick={() => void onSynthesis()}
            aria-label={t('aria.start.synthesis')}
            title={synthEligible ? 'Mixed questions from pages with a passed check — weak pages get marked for another look' : 'Pass a few page checks first'}
            className="flex h-8 items-center gap-1.5 rounded-full px-1 text-[12.5px] font-medium text-muted transition hover:bg-sunk hover:text-ink disabled:pointer-events-none disabled:opacity-40 md:px-3"
          >
            <Shuffle className="size-4 md:size-3.5" strokeWidth={2} aria-hidden /> <span className="hidden md:inline">Synthesis</span>
          </button>
        </div>

        {/* page progress: one slim, state-colored segment per page */}
        <div role="group" aria-label={t('aria.pages')} className="hidden shrink-0 items-center gap-[3px] border-b border-line px-4 pb-2.5 pt-0.5 md:px-5 md:flex">
          {pages.map((p, i) => (
            <button
              key={p.page}
              type="button"
              disabled={navLocked}
              onClick={() => onGoToPage(i)}
              title={`Page ${p.page} — ${pageStateLabel(p)}`}
              aria-label={`Page ${p.page}, ${pageStateLabel(p)}`}
              aria-current={i === current || undefined}
              className={`flex-1 rounded-full transition-all duration-300 ${i === current ? 'h-2.5 opacity-100' : 'h-1.5 opacity-60 hover:opacity-100'} ${
                p.state === 'verified' && !p.read_only && p.proof_fresh !== false
                  ? 'bg-good'
                  : p.state === 'verified' && !p.read_only
                    ? 'bg-mark-strong'
                    : pageComplete(p)
                      ? 'bg-good/50'
                      : p.state === 'shaky'
                        ? 'bg-bad'
                        : p.run_state || p.state === 'visited'
                          ? 'bg-mark-strong'
                          : 'bg-line'
              }`}
            />
          ))}
          {pages.length === 0 && <span className="text-[12.5px] text-faint">This source has no pages to walk yet.</span>}
        </div>
      </>
    </>
  );
}
