/**
 * Exam-date math shared by every surface that renders "how long until the exam"
 * (Overview, Practice, Library, Today), so they can never disagree with the API.
 *
 * Mirrors server semantics exactly (server/study.ts + server/memory.ts parseUtc):
 * the exam ends at 23:59:59 **UTC** on its date (full timestamps pass through,
 * a missing zone defaults to UTC), `passed` is a strict `<` against now, and
 * `daysLeft` is the inclusive ceil the sprint/quota logic is pinned to.
 *
 * The old per-page `Math.ceil((new Date(iso + 'T23:59:59') - now) / 86400000)`
 * used the viewer's local timezone (flipping "passed" hours before the server)
 * and collapsed to `-0` the day after the exam, which sailed through every
 * `>= 0` / `=== 0` check and rendered "0 days to go" + the exam-day banner
 * while the API already said `exam_past`.
 */

/** End instant (epoch ms) of an exam date — identical to server `parseUtc` + study.ts. */
export function examEndMs(iso: string): number {
  const s = iso.includes('T') ? iso : `${iso}T23:59:59`;
  return Date.parse(s.endsWith('Z') || s.includes('+') ? s : `${s.replace(' ', 'T')}Z`);
}

export interface ExamState {
  /** An exam date is stored (and parseable). */
  set: boolean;
  /** The exam's end instant has passed — matches the API's `exam_past`. */
  passed: boolean;
  /** Server `days_left`: inclusive ceil while upcoming, null when unset or passed. */
  daysLeft: number | null;
}

export function examState(iso: string | null | undefined, now = Date.now()): ExamState {
  if (!iso) return { set: false, passed: false, daysLeft: null };
  const end = examEndMs(iso);
  if (Number.isNaN(end)) return { set: false, passed: false, daysLeft: null };
  const passed = end < now;
  return { set: true, passed, daysLeft: passed ? null : Math.max(0, Math.ceil((end - now) / 86_400_000)) };
}

/**
 * Server `days_left` → calendar days until the exam (0 = today). The API counts
 * inclusively (exam day = 1, day before = 2, three days out = 4, …) while labels
 * speak in calendar terms ("exam tomorrow", "exam in 3d"), so every label remaps
 * through here: examInDays(1) === 0, examInDays(2) === 1, examInDays(4) === 3.
 */
export function examInDays(daysLeft: number): number {
  return daysLeft <= 1 ? 0 : daysLeft - 1;
}
