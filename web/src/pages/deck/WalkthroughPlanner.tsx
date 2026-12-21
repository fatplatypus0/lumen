import { t, tn, tf } from '../../i18n';
import { pageRanges, type PlanningPage } from './walkPlanning';

/** Optional, visit-only goals and honest page-range milestones; these are not inferred chapters. */
export function WalkthroughPlanner({
  pages,
  current,
  goal,
  worked,
  locked,
  onGoal,
  onReset,
  onJump,
  onWeak,
  onResetWalk,
}: {
  pages: PlanningPage[];
  current: number;
  goal: number;
  worked: number;
  locked: boolean;
  onGoal: (goal: number) => void;
  onReset: () => void;
  onJump: (index: number) => void;
  onWeak: () => void;
  onResetWalk: () => void;
}) {
  const ranges = pageRanges(pages);
  const range = ranges.find((r) => current >= r.index && current < r.index + r.total);
  const weak = pages.filter((p) => !p.read_only && (p.state === 'shaky' || (p.state === 'verified' && !p.proof_fresh))).length;
  return (
    <details className="shrink-0 border-b border-line bg-surface px-4 py-2 md:px-5">
      <summary className="cursor-pointer text-[12.5px] font-medium text-ink-2">
        {t('wk.sessionPlan')}
        {worked}/{goal} {t('wk.workedVisit')}
        {weak ? tf('wk.toRevisit', { n: weak }) : ''}
        {worked >= goal ? t('wk.goalReached') : ''}
      </summary>
      <div className="flex flex-wrap items-end gap-x-4 gap-y-3 pb-1 pt-3 text-[12.5px] text-muted">
        <label className="flex flex-col gap-1">
          {t('wk.pagesToWork')}
          <select value={goal} onChange={(e) => onGoal(Number(e.target.value))} className="rounded-md border border-line bg-surface px-2 py-1.5 text-ink">
            {[5, 10, 20].map((n) => (
              <option key={n} value={n}>
                {tn('wk.pagesN', n)}
              </option>
            ))}
          </select>
        </label>
        {ranges.length > 0 && (
          <label className="flex min-w-0 flex-col gap-1">
            {t('wk.pageRange')}
            <select
              value={range?.index ?? 0}
              disabled={locked}
              onChange={(e) => onJump(Number(e.target.value))}
              className="max-w-full rounded-md border border-line bg-surface px-2 py-1.5 text-ink disabled:opacity-40"
            >
              {ranges.map((r) => (
                <option key={r.index} value={r.index}>
                  {t('wk.pagesWord')} {r.start}–{r.end} · {r.passed}/{r.total} {t('wk.passed')} · {r.readOnly} {t('wk.readOnly')}
                </option>
              ))}
            </select>
          </label>
        )}
        <button type="button" disabled={locked || !weak} onClick={onWeak} className="rounded-md border border-line px-2.5 py-1.5 font-medium text-ink disabled:opacity-40">
          {t('wk.reviewWeak')}
          {weak})
        </button>
        <button type="button" onClick={onReset} className="px-1 py-1.5 underline underline-offset-2">
          {t('wk.resetVisit')}
        </button>
        <button type="button" disabled={locked} onClick={onResetWalk} className="px-1 py-1.5 underline underline-offset-2 disabled:opacity-40 md:hidden">
          {t('wk.resetWalkProgress')}
        </button>
        <span className="basis-full">{t('wk.visitBlurb')}</span>
        {worked >= goal && (
          <span className="basis-full font-medium text-good" role="status">
            {t('wk.visitReached')}
          </span>
        )}
      </div>
    </details>
  );
}
