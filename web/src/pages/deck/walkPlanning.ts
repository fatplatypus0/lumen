export interface PlanningPage {
  page: number;
  state: 'visited' | 'verified' | 'shaky' | null;
  read_only: boolean;
  proof_fresh: boolean;
}

/** Prefer shaky pages, then expired checks; cycle forward from the current page. */
export function nextWeakPageIndex(pages: PlanningPage[], current: number): number {
  const order = pages.map((_, i) => (current + i + 1) % pages.length);
  const shaky = order.find((i) => !pages[i].read_only && pages[i].state === 'shaky');
  if (shaky !== undefined) return shaky;
  return order.find((i) => !pages[i].read_only && pages[i].state === 'verified' && !pages[i].proof_fresh) ?? -1;
}

/** Groups by position, not by inferred chapters. Page numbers need not start at one. */
export function pageRanges(pages: PlanningPage[], size = 10) {
  const ranges: { start: number; end: number; index: number; passed: number; readOnly: number; total: number }[] = [];
  if (size < 1) return ranges;
  for (let i = 0; i < pages.length; i += size) {
    const group = pages.slice(i, i + size);
    ranges.push({
      start: group[0].page,
      end: group[group.length - 1].page,
      index: i,
      passed: group.filter((p) => !p.read_only && p.state === 'verified' && p.proof_fresh).length,
      readOnly: group.filter((p) => p.read_only && (p.state === 'visited' || p.state === 'verified')).length,
      total: group.length,
    });
  }
  return ranges;
}
