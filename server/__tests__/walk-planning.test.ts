import { describe, expect, it } from 'vitest';
import { nextWeakPageIndex, pageRanges, type PlanningPage } from '../../web/src/pages/deck/walkPlanning';

const page = (pageNo: number, state: PlanningPage['state'] = null, proofFresh = true, readOnly = false): PlanningPage => ({
  page: pageNo,
  state,
  proof_fresh: proofFresh,
  read_only: readOnly,
});

describe('walkthrough planning', () => {
  it('prioritizes shaky pages, then overdue checks, cycling around the source', () => {
    const pages = [page(1, 'verified', false), page(2), page(3, 'shaky'), page(4, 'shaky')];
    expect(nextWeakPageIndex(pages, 2)).toBe(3);
    expect(nextWeakPageIndex(pages, 3)).toBe(2);
    expect(nextWeakPageIndex([page(1, 'verified', false), page(2)], 1)).toBe(0);
    expect(nextWeakPageIndex([page(1, 'visited', true, true)], 0)).toBe(-1);
    expect(nextWeakPageIndex([], 0)).toBe(-1);
  });

  it('creates page ranges by position and keeps read-only progress separate', () => {
    const pages = Array.from({ length: 12 }, (_, i) => page(i + 5));
    pages[0] = page(5, 'verified');
    pages[1] = page(6, 'verified', false);
    pages[2] = page(7, 'visited', true, true);
    expect(pageRanges(pages)).toEqual([
      { start: 5, end: 14, index: 0, passed: 1, readOnly: 1, total: 10 },
      { start: 15, end: 16, index: 10, passed: 0, readOnly: 0, total: 2 },
    ]);
    expect(pageRanges([])).toEqual([]);
    expect(pageRanges(pages, 0)).toEqual([]);
  });
});
