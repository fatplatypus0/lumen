import { ArrowRight, Check, RotateCcw, Sparkles } from 'lucide-react';
import { Button } from '../../components/ui';
import { WalkPageCheckResult } from './WalkthroughSummary';
import { ExplainBack } from './WalkthroughPanels';
import { dateLabel, meterColor, pageNeedsQuestions, type WalkPage, type WalkQ } from './walkTypes';

/**
 * The right-pane screens of a walkthrough, split out of the orchestrating
 * Walkthrough component: the fill-progress panel, the warm-up intro, the
 * synthesis result, the per-page "done" screen and the read/next screen.
 * Every screen takes its data and callbacks as props — no access to run state.
 */

/** Filling missing pages one at a time; safe to stop and re-run later. */
export function FillProgressScreen({ progress, onStop }: { progress: { done: number; total: number; page: number }; onStop: () => void }) {
  return (
    <div className="rise">
      <div className="eyebrow">Making questions</div>
      <h2 className="mt-2 font-serif text-[24px] font-[450] leading-tight">Filling the missing pages…</h2>
      <p className="mt-2 max-w-md text-[14px] leading-relaxed text-ink-2">
        Page {progress.page} · {progress.done} of {progress.total} done. You can navigate away and run this again later — finished pages are kept.
      </p>
      <div className="mt-4 h-2 max-w-[240px] overflow-hidden rounded-full bg-line" aria-hidden>
        <div className="h-full rounded-full bg-mark-strong transition-[width] duration-500" style={{ width: `${progress.total ? (progress.done / progress.total) * 100 : 0}%` }} />
      </div>
      <Button variant="ghost" size="sm" className="mt-5" onClick={onStop}>
        Stop
      </Button>
    </div>
  );
}

/** The offer to re-run earlier pages before new reading begins. */
export function WarmupIntroScreen({ onStart, onSkip }: { onStart: () => void; onSkip: () => void }) {
  return (
    <div className="rise">
      <span className="flex size-11 items-center justify-center rounded-full bg-mark text-ink" aria-hidden>
        <Sparkles className="size-5" strokeWidth={1.75} />
      </span>
      <h2 className="mt-4 font-serif text-[24px] font-[450] leading-tight">Warm up first</h2>
      <p className="mt-2 max-w-md text-[14px] leading-relaxed text-ink-2">
        Three quick questions from pages you’ve already covered. Pulling them back into mind now is what makes today’s new pages stick tomorrow.
      </p>
      <div className="mt-5 flex flex-wrap gap-2">
        <Button variant="primary" size="lg" onClick={onStart}>
          Start warm-up
        </Button>
        <Button variant="ghost" size="lg" onClick={onSkip}>
          Skip
        </Button>
      </div>
    </div>
  );
}

export interface RecapResult {
  correct: number;
  total: number;
  wrongIds: number[];
  weakPages: number[];
  perPage: { page: number; correct: number; total: number; downgraded: boolean }[];
}

/** The synthesis scorecard: which pages held together and which went shaky. */
export function RecapResultScreen({ result, onBack, onGoToPage }: { result: RecapResult; onBack: () => void; onGoToPage: (page: number) => void }) {
  const pct = result.total ? Math.round((result.correct / result.total) * 100) : 0;
  const weakPages = result.weakPages;
  const markedShaky = result.perPage.filter((p) => p.downgraded).map((p) => p.page);
  return (
    <div className="rise">
      <div className="eyebrow">Synthesis</div>
      <div className="mt-2 flex items-end gap-4">
        <span className="num font-serif text-[52px] font-[400] leading-[0.9] tracking-[-0.02em]">{pct}%</span>
        <p className="pb-1 text-[13.5px] text-ink-2">
          {result.correct} of {result.total} across pages with a passed check.
        </p>
      </div>
      <div className="mt-4 h-2 max-w-[240px] overflow-hidden rounded-full bg-line" aria-hidden>
        <div className={`h-full rounded-full ${meterColor(pct)}`} style={{ width: `${pct}%` }} />
      </div>
      {weakPages.length === 0 ? (
        <p className="mt-6 flex items-center gap-2 text-[13px] font-medium text-good">
          <Check className="size-4 shrink-0" strokeWidth={2} aria-hidden /> Everything held together — no page dropped.
        </p>
      ) : (
        <div className="mt-6">
          <p className="text-[13px] font-medium text-ink-2">
            {markedShaky.length > 0
              ? 'Pages that didn’t hold together — they’re marked shaky. Re-read and check them again; the missed questions will be waiting to retry:'
              : 'Pages that need another look:'}
          </p>
          <div className="mt-2 flex flex-wrap gap-1.5">
            {weakPages.map((pg) => (
              <button
                key={pg}
                type="button"
                onClick={() => onGoToPage(pg)}
                className="inline-flex h-7 items-center rounded-full bg-sunk px-3 text-[12px] font-medium text-ink-2 transition hover:bg-line hover:text-ink"
              >
                Page {pg}
              </button>
            ))}
          </div>
        </div>
      )}
      <div className="mt-6">
        <Button variant="ghost" size="lg" onClick={onBack}>
          Back to the walk
        </Button>
      </div>
    </div>
  );
}

/** After a page's check: the score, say-it-back, missed-synthesis retries and the way forward. */
export function DoneScreen({
  cur,
  questions,
  remediation,
  alternativeResult,
  alternativesBusy,
  synthEligible,
  current,
  pagesLength,
  onStartAlternatives,
  onRedo,
  onNextPage,
  onStartSynthesis,
  onExplained,
  onNotYet,
  onRetryMissed,
}: {
  cur: WalkPage;
  questions: WalkQ[];
  remediation: { runId: string; questionIds: number[] } | null;
  alternativeResult: { correct: number; total: number } | null;
  alternativesBusy: boolean;
  synthEligible: boolean;
  current: number;
  pagesLength: number;
  onStartAlternatives: () => void;
  onRedo: () => void;
  onNextPage: () => void;
  onStartSynthesis: () => void;
  onExplained: () => void;
  onNotYet: () => void;
  onRetryMissed: (ids: number[]) => void;
}) {
  const missedHere = remediation && cur.state === 'verified' ? remediation.questionIds.filter((id) => questions.find((q) => q.id === id)?.source_page === cur.page) : [];
  const hasNext = current < pagesLength - 1;
  return (
    <div className="rise">
      <div className="eyebrow outline-none" tabIndex={-1} data-done-heading>
        Page {cur.page}
      </div>
      {!cur.read_only && cur.total > 0 ? (
        <>
          <WalkPageCheckResult correct={cur.correct} total={cur.total} passed={cur.state === 'verified'} questions={cur.questions} targetQuestions={cur.target_questions} coverage={cur.coverage} />
          {cur.proved_at && <p className="mt-2 text-[12.5px] text-faint">Last passed {dateLabel(cur.proved_at)}</p>}
          {cur.state === 'verified' && cur.next_recheck_at && (
            <p className="mt-1 text-[12.5px] text-faint">Next recheck due {dateLabel(cur.next_recheck_at)} — passing it keeps the tick and pushes the date out</p>
          )}
        </>
      ) : (
        <p className="mt-2 font-serif text-[22px] leading-tight">Read-only — this page has no active questions and is not currently tested.</p>
      )}

      <ExplainBack key={cur.page} page={cur.page} explained={cur.explained === 1} onExplained={onExplained} onNotYet={onNotYet} />

      {missedHere.length > 0 && (
        <div className="mt-5 rounded-xl border border-line bg-surface px-4 py-3.5">
          <p className="text-[13.5px] leading-relaxed text-ink-2">
            You missed {missedHere.length} synthesis question{missedHere.length === 1 ? '' : 's'} from this page. Now that its check is passed again, retry {missedHere.length === 1 ? 'it' : 'them'}{' '}
            from memory to close the loop.
          </p>
          <Button variant="secondary" size="sm" className="mt-3" onClick={() => onRetryMissed(missedHere)}>
            Retry the missed questions
          </Button>
        </div>
      )}

      {!cur.read_only && cur.total > 0 && (
        <p className="mt-4 text-[13px] text-muted">Try different source-matched questions for extra practice. They may test similar ideas, and do not change your page check.</p>
      )}
      {alternativeResult && (
        <p className="mt-4 text-[13px] text-ink-2">
          Alternate practice: {alternativeResult.correct} of {alternativeResult.total} correct. This did not change your page check.
        </p>
      )}
      <div className="mt-6 flex flex-wrap items-center gap-2">
        {!cur.read_only && cur.total > 0 && (
          <Button variant="secondary" size="lg" loading={alternativesBusy} onClick={onStartAlternatives}>
            Try different questions
          </Button>
        )}
        {!cur.read_only && cur.total > 0 && (
          <Button variant="ghost" size="lg" onClick={onRedo}>
            <RotateCcw className="size-4" strokeWidth={2} aria-hidden /> Redo questions
          </Button>
        )}
        {hasNext ? (
          <Button variant="primary" size="lg" onClick={onNextPage}>
            Next page <ArrowRight className="size-4" strokeWidth={2} aria-hidden />
          </Button>
        ) : (
          synthEligible && (
            <Button variant="primary" size="lg" onClick={onStartSynthesis}>
              Finish with a synthesis run <ArrowRight className="size-4" strokeWidth={2} aria-hidden />
            </Button>
          )
        )}
      </div>
    </div>
  );
}

/** The read pane: what this page wants from you, how to get its questions, and how to mark it read. */
export function ReadScreen({
  cur,
  curQuestions,
  pages,
  genBusyPage,
  fillProgress,
  progressBusy,
  onMakeQuestions,
  onFillAll,
  onMarkRead,
  onStartProve,
}: {
  cur: WalkPage;
  curQuestions: WalkQ[];
  pages: WalkPage[];
  genBusyPage: number | null;
  fillProgress: { done: number; total: number; page: number } | null;
  progressBusy: boolean;
  onMakeQuestions: () => void;
  onFillAll: () => void;
  onMarkRead: () => void;
  onStartProve: () => void;
}) {
  const recheckDueHere = cur.state === 'verified' && cur.proof_fresh === false;
  const checkedHere = cur.run_state ? cur.run_state.correctIds.length + cur.run_state.wrongIds.length : 0;
  const missingCount = pages.filter(pageNeedsQuestions).length;
  return (
    <div className="rise">
      <h2 className="font-serif text-[24px] font-[450] leading-tight">
        {cur.run_state ? 'Pick up where you left off' : recheckDueHere ? 'Time to recheck this page' : curQuestions.length > 0 ? 'Read the page, then check it' : 'Just this page to read'}
      </h2>
      <p className="mt-2 max-w-md text-[14px] leading-relaxed text-ink-2">
        {cur.run_state
          ? `You answered ${checkedHere} of ${curQuestions.length} questions on this page. Continue the same run, or reread first.`
          : recheckDueHere
            ? `You passed this page’s check${cur.proved_at ? ` on ${dateLabel(cur.proved_at)}` : ''}. Memory fades with time, so its tick now needs a fresh closed-book run to stay green — you can skim the page first if you like.`
            : curQuestions.length > 0
              ? `${curQuestions.length} question${curQuestions.length === 1 ? '' : 's'} waiting on the right. Answer at least 70% correctly to pass this check. The page closes while you answer; choices may still help you recognize an answer. Questions may not cover every idea.`
              : cur.coverage === 'low_text'
                ? 'This page has almost no readable text, so questions cannot be made from it yet. You can mark it read, but it will remain untested.'
                : 'No questions were made from this page yet. You can mark it read, but it will remain untested.'}
      </p>
      {pageNeedsQuestions(cur) && cur.coverage !== 'low_text' && (
        <div className="mt-4 rounded-xl border border-line bg-surface px-4 py-3.5">
          <p className="text-[13.5px] leading-relaxed text-ink-2">
            This page needs questions ({cur.questions} of {cur.target_questions}).
            {missingCount > 1 ? ` ${missingCount} pages in this source need questions.` : ''}
          </p>
          {cur.gen_tries > 0 && cur.gen_last_note && (
            <p className="mt-2 text-[12.5px] leading-relaxed text-faint">
              Tried to make questions {cur.gen_tries}× — last time: {cur.gen_last_note}
              {cur.gen_tries >= 3 && (cur.questions > 0 ? ' This page seems hard to generate from.' : ' This page may be mostly figures or tables — you can mark it read, but it remains untested.')}
            </p>
          )}
          <div className="mt-3 flex flex-wrap gap-2">
            <Button variant="secondary" size="sm" loading={genBusyPage === cur.page} disabled={fillProgress != null} onClick={onMakeQuestions}>
              Make questions for this page
            </Button>
            {missingCount > 1 && (
              <Button variant="ghost" size="sm" disabled={genBusyPage != null} onClick={onFillAll}>
                Make questions for all missing pages ({missingCount})
              </Button>
            )}
          </div>
        </div>
      )}
      {curQuestions.length > 0 ? (
        <Button variant="primary" size="lg" className="mt-5" onClick={onStartProve}>
          {cur.run_state ? 'Continue questions' : recheckDueHere ? 'Recheck this page' : 'Start questions'}
        </Button>
      ) : (
        <Button variant="primary" size="lg" className="mt-5" loading={progressBusy} disabled={genBusyPage === cur.page} onClick={onMarkRead}>
          Mark page as read
        </Button>
      )}
    </div>
  );
}
