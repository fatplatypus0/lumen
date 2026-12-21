import { t, tn, tf } from '../../i18n';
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
      <div className="eyebrow">{t('wk.makingQ')}</div>
      <h2 className="mt-2 font-serif text-[24px] font-[450] leading-tight">{t('wk.fillingPages')}</h2>
      <p className="mt-2 max-w-md text-[14px] leading-relaxed text-ink-2">
        {t('wk.page')} · {progress.done} {t('tt.of')} {progress.total} {t('wk.fillNote')}
      </p>
      <div className="mt-4 h-2 max-w-[240px] overflow-hidden rounded-full bg-line" aria-hidden>
        <div className="h-full rounded-full bg-mark-strong transition-[width] duration-500" style={{ width: `${progress.total ? (progress.done / progress.total) * 100 : 0}%` }} />
      </div>
      <Button variant="ghost" size="sm" className="mt-5" onClick={onStop}>
        {t('wk.stop')}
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
      <h2 className="mt-4 font-serif text-[24px] font-[450] leading-tight">{t('wk.warmupTitle')}</h2>
      <p className="mt-2 max-w-md text-[14px] leading-relaxed text-ink-2">{t('wk.warmupBlurb')}</p>
      <div className="mt-5 flex flex-wrap gap-2">
        <Button variant="primary" size="lg" onClick={onStart}>
          {t('wk.startWarmup')}
        </Button>
        <Button variant="ghost" size="lg" onClick={onSkip}>
          {t('action.skip')}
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
      <div className="eyebrow">{t('wk.synthesis')}</div>
      <div className="mt-2 flex items-end gap-4">
        <span className="num font-serif text-[52px] font-[400] leading-[0.9] tracking-[-0.02em]">{pct}%</span>
        <p className="pb-1 text-[13.5px] text-ink-2">
          {result.correct} {t('tt.of')} {result.total} {t('wk.synthAcross')}
        </p>
      </div>
      <div className="mt-4 h-2 max-w-[240px] overflow-hidden rounded-full bg-line" aria-hidden>
        <div className={`h-full rounded-full ${meterColor(pct)}`} style={{ width: `${pct}%` }} />
      </div>
      {weakPages.length === 0 ? (
        <p className="mt-6 flex items-center gap-2 text-[13px] font-medium text-good">
          <Check className="size-4 shrink-0" strokeWidth={2} aria-hidden /> {t('wk.heldTogether')}
        </p>
      ) : (
        <div className="mt-6">
          <p className="text-[13px] font-medium text-ink-2">{markedShaky.length > 0 ? t('wk.weakShaky') : t('wk.weakNeed')}</p>
          <div className="mt-2 flex flex-wrap gap-1.5">
            {weakPages.map((pg) => (
              <button
                key={pg}
                type="button"
                onClick={() => onGoToPage(pg)}
                className="inline-flex h-7 items-center rounded-full bg-sunk px-3 text-[12px] font-medium text-ink-2 transition hover:bg-line hover:text-ink"
              >
                {t('wk.page')} {pg}
              </button>
            ))}
          </div>
        </div>
      )}
      <div className="mt-6">
        <Button variant="ghost" size="lg" onClick={onBack}>
          {t('wk.backToWalk')}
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
        {t('wk.page')} {cur.page}
      </div>
      {!cur.read_only && cur.total > 0 ? (
        <>
          <WalkPageCheckResult correct={cur.correct} total={cur.total} passed={cur.state === 'verified'} questions={cur.questions} targetQuestions={cur.target_questions} coverage={cur.coverage} />
          {cur.proved_at && (
            <p className="mt-2 text-[12.5px] text-faint">
              {t('wk.lastPassed')} {dateLabel(cur.proved_at)}
            </p>
          )}
          {cur.state === 'verified' && cur.next_recheck_at && (
            <p className="mt-1 text-[12.5px] text-faint">
              {t('wk.nextRecheck')} {dateLabel(cur.next_recheck_at)} {t('wk.recheckTail')}
            </p>
          )}
        </>
      ) : (
        <p className="mt-2 font-serif text-[22px] leading-tight">{t('wk.readOnlyPage')}</p>
      )}

      <ExplainBack key={cur.page} page={cur.page} explained={cur.explained === 1} onExplained={onExplained} onNotYet={onNotYet} />

      {missedHere.length > 0 && (
        <div className="mt-5 rounded-xl border border-line bg-surface px-4 py-3.5">
          <p className="text-[13.5px] leading-relaxed text-ink-2">
            {tn('wk.missedHead', missedHere.length)} {tf('wk.missedTail', { pronoun: missedHere.length === 1 ? t('wk.it') : t('wk.them') })}
          </p>
          <Button variant="secondary" size="sm" className="mt-3" onClick={() => onRetryMissed(missedHere)}>
            {t('wk.retryMissed')}
          </Button>
        </div>
      )}

      {!cur.read_only && cur.total > 0 && <p className="mt-4 text-[13px] text-muted">{t('wk.altBlurb')}</p>}
      {alternativeResult && (
        <p className="mt-4 text-[13px] text-ink-2">
          {t('wk.altPractice')} {alternativeResult.correct} {t('tt.of')} {alternativeResult.total} {t('wk.altResult')}
        </p>
      )}
      <div className="mt-6 flex flex-wrap items-center gap-2">
        {!cur.read_only && cur.total > 0 && (
          <Button variant="secondary" size="lg" loading={alternativesBusy} onClick={onStartAlternatives}>
            {t('wk.tryDifferent')}
          </Button>
        )}
        {!cur.read_only && cur.total > 0 && (
          <Button variant="ghost" size="lg" onClick={onRedo}>
            <RotateCcw className="size-4" strokeWidth={2} aria-hidden /> {t('wk.redoQuestions')}
          </Button>
        )}
        {hasNext ? (
          <Button variant="primary" size="lg" onClick={onNextPage}>
            {t('wk.nextPage')} <ArrowRight className="size-4" strokeWidth={2} aria-hidden />
          </Button>
        ) : (
          synthEligible && (
            <Button variant="primary" size="lg" onClick={onStartSynthesis}>
              {t('wk.finishSynth')} <ArrowRight className="size-4" strokeWidth={2} aria-hidden />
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
        {cur.run_state ? t('wk.pickup') : recheckDueHere ? t('wk.recheckDue') : curQuestions.length > 0 ? t('wk.readThenCheck') : t('wk.justRead')}
      </h2>
      <p className="mt-2 max-w-md text-[14px] leading-relaxed text-ink-2">
        {cur.run_state
          ? tf('wk.answeredRun', { n: checkedHere, total: curQuestions.length })
          : recheckDueHere
            ? cur.proved_at
              ? tf('wk.recheckPassed', { date: dateLabel(cur.proved_at) })
              : t('wk.recheckPassedNoDate')
            : curQuestions.length > 0
              ? tf('wk.waitingLine', { n: curQuestions.length })
              : cur.coverage === 'low_text'
                ? t('wk.lowText')
                : t('wk.noQuestionsYet')}
      </p>
      {pageNeedsQuestions(cur) && cur.coverage !== 'low_text' && (
        <div className="mt-4 rounded-xl border border-line bg-surface px-4 py-3.5">
          <p className="text-[13.5px] leading-relaxed text-ink-2">
            {t('wk.needsQ')}
            {cur.questions} {t('tt.of')} {cur.target_questions}).
            {missingCount > 1 ? tf('wk.missingPages', { n: missingCount }) : ''}
          </p>
          {cur.gen_tries > 0 && cur.gen_last_note && (
            <p className="mt-2 text-[12.5px] leading-relaxed text-faint">
              {t('wk.triedMake')} {cur.gen_tries}
              {t('wk.lastTime')} {cur.gen_last_note}
              {cur.gen_tries >= 3 && (cur.questions > 0 ? t('wk.hardGen') : t('wk.figuresTables'))}
            </p>
          )}
          <div className="mt-3 flex flex-wrap gap-2">
            <Button variant="secondary" size="sm" loading={genBusyPage === cur.page} disabled={fillProgress != null} onClick={onMakeQuestions}>
              {t('wk.makeQPage')}
            </Button>
            {missingCount > 1 && (
              <Button variant="ghost" size="sm" disabled={genBusyPage != null} onClick={onFillAll}>
                {t('wk.makeQAll')}
                {missingCount})
              </Button>
            )}
          </div>
        </div>
      )}
      {curQuestions.length > 0 ? (
        <Button variant="primary" size="lg" className="mt-5" onClick={onStartProve}>
          {cur.run_state ? t('wk.continueQ') : recheckDueHere ? t('wk.recheckPage') : t('wk.startQ')}
        </Button>
      ) : (
        <Button variant="primary" size="lg" className="mt-5" loading={progressBusy} disabled={genBusyPage === cur.page} onClick={onMarkRead}>
          {t('wk.markRead')}
        </Button>
      )}
    </div>
  );
}
