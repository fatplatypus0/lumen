// @vitest-environment node
/**
 * Exam-Sprint: null plans without/behind an exam, the day walk with real scheduled
 * reviews, deckToday-mirrored quotas (parity assertions against the live formula),
 * exam-day no-new rule, and the practice ramp.
 */
import { describe, expect, it } from 'vitest';
import { sprintPlan, type SprintInput } from '../sprint.ts';

const NOW = Date.parse('2026-12-20T07:00:00Z'); // a Sunday, five days before the exam

function base(over: Partial<SprintInput> = {}): SprintInput {
  return { examDate: '2026-12-25', now: NOW, overdue: 12, fresh: 40, scheduled: [], practiceTotal: 30, ...over };
}

describe('sprintPlan', () => {
  it('returns null with no exam date or a past exam', () => {
    expect(sprintPlan(base({ examDate: '' }))).toBeNull();
    expect(sprintPlan(base({ examDate: '2026-12-01' }))).toBeNull();
    expect(sprintPlan(base({ now: Date.parse('2026-12-26T01:00:00Z') }))).toBeNull();
    expect(sprintPlan(base({ examDate: 'not-a-date' }))).toBeNull();
  });

  it('walks every calendar day from today to the exam, inclusive', () => {
    const plan = sprintPlan(base())!;
    expect(plan.days.map((d) => d.date)).toEqual(['2026-12-20', '2026-12-21', '2026-12-22', '2026-12-23', '2026-12-24', '2026-12-25']);
    expect(plan.days[5].exam).toBe(true);
    expect(plan.days.slice(0, 5).every((d) => !d.exam)).toBe(true);
  });

  it('puts overdue reviews on today and scheduled reviews on their own day', () => {
    const plan = sprintPlan(
      base({
        scheduled: [
          { day: '2026-12-22', n: 7 },
          { day: '2026-12-25', n: 3 },
        ],
      }),
    )!;
    expect(plan.days[0].reviews).toBe(12); // overdue lands today
    expect(plan.days[2].reviews).toBe(7);
    expect(plan.days[5].reviews).toBe(3);
    expect(plan.days[1].reviews).toBe(0);
    expect(plan.totals.reviews).toBe(22);
  });

  it('spreads fresh cards across the days before the exam and stops on exam day', () => {
    const plan = sprintPlan(base({ fresh: 40 }))!;
    const before = plan.days.filter((d) => !d.exam);
    expect(before.every((d) => d.newCards > 0)).toBe(true);
    expect(plan.days[5].newCards).toBe(0); // review, don't cram
    expect(plan.totals.newCards).toBe(40); // everything scheduled before the exam
    expect(before.reduce((n, d) => n + d.newCards, 0)).toBe(40);
    // quota mirrors deckToday: min(remaining, max(5, ceil(remaining / (daysLeft - 1))), 40)
    const first = plan.days[0];
    expect(first.newCards).toBe(Math.min(40, Math.max(5, Math.ceil(40 / Math.max(1, first.daysLeft - 1))), 40));
  });

  it('honors explicit daily goals instead of the automatic ramp (exam day still wins)', () => {
    const plan = sprintPlan(base({ goals: { newPerDay: 7, practicePerDay: 3 } }))!;
    expect(plan.days[0].newCards).toBe(7);
    expect(plan.days[1].newCards).toBe(7);
    expect(plan.days.every((d) => d.practice === 3)).toBe(true); // override beats the ramp even near the exam
    expect(plan.days[5].newCards).toBe(0); // exam day: review, don't cram
  });

  it('goals of zero mean no new cards and no practice at all', () => {
    const plan = sprintPlan(base({ goals: { newPerDay: 0, practicePerDay: 0 } }))!;
    expect(plan.totals.newCards).toBe(0);
    expect(plan.totals.practice).toBe(0);
    expect(plan.totals.reviews).toBeGreaterThan(0); // reviews are never capped by goals
  });

  it('finishes a small backlog within a couple of days (the 5/day floor)', () => {
    const plan = sprintPlan(base({ fresh: 8 }))!;
    expect(plan.totals.newCards).toBe(8);
    expect(plan.days[0].newCards).toBe(5); // deckToday floors the ramp at 5/day
    expect(plan.days[1].newCards).toBe(3);
    expect(plan.days.slice(2).every((d) => d.newCards === 0)).toBe(true);
  });

  it('ramps practice by days left with deckToday thresholds', () => {
    const plan = sprintPlan(base())!;
    const byDate = Object.fromEntries(plan.days.map((d) => [d.date, d.practice]));
    expect(byDate['2026-12-20']).toBe(15); // 5 days out → 15
    expect(byDate['2026-12-24']).toBe(20); // 1 day out → 20
    expect(byDate['2026-12-25']).toBe(20); // exam day → 20
    expect(sprintPlan(base({ practiceTotal: 0 }))!.days.every((d) => d.practice === 0)).toBe(true);
  });

  it('marks every third day before the exam as a mock-exam day (never exam day)', () => {
    const plan = sprintPlan(base())!; // ceil semantics → daysLeft 6,5,4,3,2,1 across the window
    const mocks = plan.days.filter((d) => d.mock).map((d) => d.date);
    expect(mocks).toEqual(['2026-12-20', '2026-12-23']); // daysLeft 6 and 3 qualify
    expect(plan.days[5].mock).toBe(false); // exam day itself never mocks
    expect(plan.totals.mocks).toBe(2);
  });

  it('schedules no mocks when the deck has no questions', () => {
    const plan = sprintPlan(base({ practiceTotal: 0 }))!;
    expect(plan.days.every((d) => !d.mock)).toBe(true);
    expect(plan.totals.mocks).toBe(0);
  });

  it('mocks land on every third days-left in a longer sprint', () => {
    const plan = sprintPlan(base({ examDate: '2026-12-31' }))!; // ceil → 12 days left today
    const mockDays = plan.days.filter((d) => d.mock);
    expect(mockDays.map((d) => d.daysLeft)).toEqual([12, 9, 6, 3]);
    expect(mockDays.every((d) => !d.exam)).toBe(true);
  });

  it('reports daysLeft that matches deckToday’s ceil formula at noon', () => {
    const plan = sprintPlan(base())!;
    // deckToday: ceil((examEnd - now) / DAY) — at noon on the 20th with exam end 25th 23:59:59
    const examEnd = Date.parse('2026-12-25T23:59:59Z');
    const noon20 = Date.parse('2026-12-20T12:00:00Z');
    expect(plan.days[0].daysLeft).toBe(Math.ceil((examEnd - noon20) / 86_400_000));
    expect(plan.daysLeft).toBe(plan.days[0].daysLeft);
  });
});
