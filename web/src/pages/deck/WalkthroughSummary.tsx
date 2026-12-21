import { t, tn, tf } from '../../i18n';
import { Check } from 'lucide-react';

/** Separate passed checks from pages marked read without a question check. */
export function WalkProgressSummary({
  total,
  passed,
  readOnly,
  recheckDue = 0,
  shaky = 0,
  inProgress = 0,
  currentPage,
  complete,
}: {
  total: number;
  passed: number;
  readOnly: number;
  recheckDue?: number;
  shaky?: number;
  inProgress?: number;
  currentPage?: number | null;
  complete: boolean;
}) {
  const pct = (n: number) => (total ? `${Math.min(100, (n / total) * 100)}%` : '0%');
  return (
    <div className="mt-2.5">
      <div className="flex h-2 max-w-sm overflow-hidden rounded-full bg-line" role="img" aria-label={tf('wk.sumAria', { passed, total, readOnly })}>
        {passed > 0 && <span className="h-full bg-good transition-[width] duration-500" style={{ width: pct(passed) }} />}
        {readOnly > 0 && <span className="h-full bg-good/35 transition-[width] duration-500" style={{ width: pct(readOnly) }} />}
      </div>
      <div className="mt-1.5 flex flex-wrap items-center gap-x-2 text-[12px] text-muted">
        <span className="num">
          <span className="font-semibold text-ink-2">
            {passed}/{total}
          </span>{' '}
          {t('wk.sumPassed')}
        </span>
        <span className="num">
          · {readOnly} {t('wk.sumRead')}
        </span>
        {recheckDue > 0 && (
          <span className="num text-mark-strong">
            · {recheckDue} {t('wk.sumRecheck')}
          </span>
        )}
        {shaky > 0 && (
          <span className="num text-bad">
            · {shaky} {t('wk.sumRetry')}
          </span>
        )}
        {inProgress > 0 && <span>· {t('wk.sumProgress')}</span>}
        {!complete && currentPage != null && (
          <span>
            · {t('wk.sumResumes')} {currentPage}
          </span>
        )}
      </div>
      {complete && (
        <p className="mt-1 inline-flex items-center gap-1 text-[12px] font-medium text-good">
          <Check className="size-3.5" strokeWidth={2.5} aria-hidden /> {readOnly > 0 ? t('wk.sumFinishedRO') : t('wk.sumFinishedAll')}
        </p>
      )}
    </div>
  );
}

export function WalkPageCheckResult({
  correct,
  total,
  passed,
  questions,
  targetQuestions,
  coverage,
}: {
  correct: number;
  total: number;
  passed: boolean;
  questions: number;
  targetQuestions: number;
  coverage: 'covered' | 'few' | 'none' | 'low_text';
}) {
  const pct = total ? Math.floor((correct / total) * 1000) / 10 : 0;
  const color = pct >= 70 ? 'bg-good' : pct >= 40 ? 'bg-mark-strong' : 'bg-bad';
  return (
    <>
      <div className="mt-2 flex items-end gap-4">
        <span className="num font-serif text-[52px] font-[400] leading-[0.9] tracking-[-0.02em]">
          {correct}
          <span className="text-[28px] text-faint">/{total}</span>
        </span>
        <p className="pb-1 text-[13.5px] text-ink-2">
          {passed ? t('wk.sumPassedLabel') : t('wk.sumNeedsLook')} {t('wk.sumLastCheck')} {pct}%
        </p>
      </div>
      <div className="mt-4 h-2 max-w-[240px] overflow-hidden rounded-full bg-line" aria-hidden>
        <div className={`h-full rounded-full ${color}`} style={{ width: `${pct}%` }} />
      </div>
      <p className="mt-2 text-[12.5px] leading-relaxed text-muted">
        {t('wk.sumPassing')} {questions} {tn('wk.sumQWord', questions)} {t('wk.sumOnPage')}
        {coverage === 'low_text' ? t('wk.sumLowText') : `${tf('wk.sumTarget', { n: targetQuestions })}${coverage === 'few' || coverage === 'none' ? t('wk.sumMoreQ') : '.'}`}
        {questions !== total && t('wk.sumChanged')} {t('wk.sumRough')}
      </p>
    </>
  );
}

export function RecallScoringNotice() {
  return <p className="mt-2 text-[13px] leading-relaxed text-muted">{t('wk.recallNotice')}</p>;
}
