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
        Session plan · {worked}/{goal} pages worked this visit{weak ? ` · ${weak} to revisit` : ''}
        {worked >= goal ? ' · goal reached' : ''}
      </summary>
      <div className="flex flex-wrap items-end gap-x-4 gap-y-3 pb-1 pt-3 text-[12.5px] text-muted">
        <label className="flex flex-col gap-1">
          Pages to work this visit
          <select value={goal} onChange={(e) => onGoal(Number(e.target.value))} className="rounded-md border border-line bg-surface px-2 py-1.5 text-ink">
            {[5, 10, 20].map((n) => (
              <option key={n} value={n}>
                {n} pages
              </option>
            ))}
          </select>
        </label>
        {ranges.length > 0 && (
          <label className="flex min-w-0 flex-col gap-1">
            Page range (not chapters)
            <select
              value={range?.index ?? 0}
              disabled={locked}
              onChange={(e) => onJump(Number(e.target.value))}
              className="max-w-full rounded-md border border-line bg-surface px-2 py-1.5 text-ink disabled:opacity-40"
            >
              {ranges.map((r) => (
                <option key={r.index} value={r.index}>
                  Pages {r.start}–{r.end} · {r.passed}/{r.total} passed · {r.readOnly} read only
                </option>
              ))}
            </select>
          </label>
        )}
        <button type="button" disabled={locked || !weak} onClick={onWeak} className="rounded-md border border-line px-2.5 py-1.5 font-medium text-ink disabled:opacity-40">
          Review weak pages ({weak})
        </button>
        <button type="button" onClick={onReset} className="px-1 py-1.5 underline underline-offset-2">
          Reset visit count
        </button>
        <button type="button" disabled={locked} onClick={onResetWalk} className="px-1 py-1.5 underline underline-offset-2 disabled:opacity-40 md:hidden">
          Reset walk progress
        </button>
        <span className="basis-full">
          A page counts once after a check is finished or a question-free page is marked read. This visit count resets when you leave; saved page progress is unchanged.
        </span>
        {worked >= goal && (
          <span className="basis-full font-medium text-good" role="status">
            Visit goal reached — you can stop or keep going.
          </span>
        )}
      </div>
    </details>
  );
}
