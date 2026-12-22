/**
 * examState must stay bit-for-bit aligned with server/study.ts semantics:
 * UTC end-of-day, strict `<` for `exam_past`, inclusive ceil for `days_left`.
 * Every assertion uses explicit UTC epochs, so the suite is timezone-independent.
 */
import { describe, expect, it } from 'vitest';
import { examEndMs, examInDays, examState } from '../../web/src/exam';

const NOW = Date.parse('2026-12-19T12:00:00Z');

describe('examEndMs', () => {
  it('reads a date-only value as 23:59:59 UTC, like the server', () => {
    expect(examEndMs('2026-12-25')).toBe(Date.parse('2026-12-25T23:59:59Z'));
  });

  it('passes full timestamps through, defaulting a missing zone to UTC (server parseUtc)', () => {
    expect(examEndMs('2026-12-25T09:30:00Z')).toBe(Date.parse('2026-12-25T09:30:00Z'));
    expect(examEndMs('2026-12-25T09:30:00')).toBe(Date.parse('2026-12-25T09:30:00Z'));
    expect(examEndMs('2026-12-25T09:30:00+02:00')).toBe(Date.parse('2026-12-25T09:30:00+02:00'));
  });
});

describe('examState', () => {
  it('treats null, empty and unparseable values as no exam', () => {
    for (const iso of [null, '', 'not-a-date']) {
      expect(examState(iso)).toEqual({ set: false, passed: false, daysLeft: null });
    }
  });

  it('ceil-counts the remaining days exactly like server days_left', () => {
    // Dec 19 12:00Z → Dec 25 23:59:59Z = 6d11:59:59 → ceil 7 (the 19th..25th inclusive).
    expect(examState('2026-12-25', NOW)).toEqual({ set: true, passed: false, daysLeft: 7 });
    // Exam day counts as 1, the day before as 2 — the numbers every label remaps from.
    expect(examState('2026-12-25', Date.parse('2026-12-25T10:00:00Z')).daysLeft).toBe(1);
    expect(examState('2026-12-25', Date.parse('2026-12-24T10:00:00Z')).daysLeft).toBe(2);
  });

  it('flags the day after as passed instead of the −0 "0 days to go" edge', () => {
    // The old local ceil produced Math.ceil(−0.58) === −0, which passed every
    // `>= 0` / `=== 0` check and rendered "0 days to go" + the exam-day banner
    // while the API already reported exam_past.
    expect(Object.is(Math.ceil(-0.58), -0)).toBe(true);
    expect(examState('2026-12-25', Date.parse('2026-12-26T10:00:00Z'))).toEqual({ set: true, passed: true, daysLeft: null });
  });

  it('uses a strict < at the exact end instant, like the server', () => {
    const end = Date.parse('2026-12-25T23:59:59Z');
    expect(examState('2026-12-25', end)).toEqual({ set: true, passed: false, daysLeft: 0 });
    expect(examState('2026-12-25', end + 1)).toEqual({ set: true, passed: true, daysLeft: null });
  });
});

describe('examInDays', () => {
  it('converts the inclusive server count into calendar distance', () => {
    expect(examInDays(0)).toBe(0); // exact-ms edge: still "today"
    expect(examInDays(1)).toBe(0); // exam day → today
    expect(examInDays(2)).toBe(1); // day before → tomorrow
    expect(examInDays(4)).toBe(3); // three calendar days out
    expect(examInDays(7)).toBe(6);
  });
});
