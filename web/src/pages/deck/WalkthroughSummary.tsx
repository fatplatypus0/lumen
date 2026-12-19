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
      <div
        className="flex h-2 max-w-sm overflow-hidden rounded-full bg-line"
        role="img"
        aria-label={`${passed} of ${total} pages have a current passed check; ${readOnly} marked read without questions`}
      >
        {passed > 0 && <span className="h-full bg-good transition-[width] duration-500" style={{ width: pct(passed) }} />}
        {readOnly > 0 && <span className="h-full bg-good/35 transition-[width] duration-500" style={{ width: pct(readOnly) }} />}
      </div>
      <div className="mt-1.5 flex flex-wrap items-center gap-x-2 text-[12px] text-muted">
        <span className="num">
          <span className="font-semibold text-ink-2">
            {passed}/{total}
          </span>{' '}
          pages passed a current check
        </span>
        <span className="num">· {readOnly} marked read without questions</span>
        {recheckDue > 0 && <span className="num text-mark-strong">· {recheckDue} due for a recheck</span>}
        {shaky > 0 && <span className="num text-bad">· {shaky} need another try</span>}
        {inProgress > 0 && <span>· questions in progress</span>}
        {!complete && currentPage != null && <span>· resumes at page {currentPage}</span>}
      </div>
      {complete && (
        <p className="mt-1 inline-flex items-center gap-1 text-[12px] font-medium text-good">
          <Check className="size-3.5" strokeWidth={2.5} aria-hidden /> {readOnly > 0 ? 'Walk finished — read-only pages have not been tested' : 'Walk finished — all pages have a current passed check'}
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
          {passed ? 'Page check passed' : 'Needs another look'} · last page check {pct}%
        </p>
      </div>
      <div className="mt-4 h-2 max-w-[240px] overflow-hidden rounded-full bg-line" aria-hidden>
        <div className={`h-full rounded-full ${color}`} style={{ width: `${pct}%` }} />
      </div>
      <p className="mt-2 text-[12.5px] leading-relaxed text-muted">
        Passing requires at least 70% correct. {questions} question{questions === 1 ? '' : 's'} on this page
        {coverage === 'low_text'
          ? '; too little readable text to estimate a question target.'
          : `; suggested target ${targetQuestions} based on text length${coverage === 'few' || coverage === 'none' ? ' — more questions needed.' : '.'}`}{' '}
        {questions !== total && ' The number of active questions has changed since this check.'} Question count is only a rough guide and doesn’t guarantee every idea was tested.
      </p>
    </>
  );
}

export function RecallScoringNotice() {
  return (
    <p className="mt-2 text-[13px] leading-relaxed text-muted">
      Your written recall is for practice and is not graded. Your selected answer determines the score; you can skip to the choices if unsure.
    </p>
  );
}
