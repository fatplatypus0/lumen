import { expect, test, type Page } from '@playwright/test';
import { trackErrors } from './helpers';

/**
 * Exam date on the deck Overview: click-to-pick only (never a native date input),
 * a future date saves and persists with a countdown and never claims "That date
 * has passed.", a past date — including the day-after edge where the old local
 * ceil collapsed to −0 — reads as passed, and a failed PATCH toasts and reverts
 * instead of leaving a false claim on screen.
 */
const pad = (n: number) => String(n).padStart(2, '0');
const isoOf = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const utcIsoOf = (d: Date) => `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

const trigger = (page: Page) => page.locator('button[aria-label^="Exam date"]');
const panel = (page: Page) => page.locator('aside[aria-label="Exam date"]');
const HELPER = 'Set a date and Lumen will suggest how much to practice each day.';

async function openPicker(page: Page) {
  await trigger(page).click();
  await expect(page.locator('[role="dialog"]')).toBeVisible();
}

/** Click day `iso` inside the open popover, flipping months as needed. */
async function pickDay(page: Page, iso: string) {
  const target = new Date(`${iso}T00:00:00Z`);
  for (let i = 0; i < 4; i++) {
    if (
      await page
        .locator(`[data-iso="${iso}"]`)
        .isVisible()
        .catch(() => false)
    )
      break;
    const label = ((await page.locator('[role="dialog"] [aria-live="polite"]').textContent()) ?? '').trim();
    const m = /^(\w+) (\d{4})$/.exec(label);
    if (!m) break;
    const diff = (target.getUTCFullYear() - Number(m[2])) * 12 + (target.getUTCMonth() - MONTHS.indexOf(m[1]));
    if (diff === 0) break;
    await page.locator(`[role="dialog"] [aria-label="${diff < 0 ? 'Previous month' : 'Next month'}"]`).click();
  }
  await page.locator(`[data-iso="${iso}"]`).click();
}

test('future exam date saves from the calendar, persists, and clears', async ({ page }) => {
  const { errors } = trackErrors(page);
  await page.goto('/deck/1');
  await page.waitForLoadState('networkidle');
  await expect(page.locator('input[type="date"]')).toHaveCount(0);

  const future = isoOf(new Date(Date.now() + 10 * 86_400_000));
  await openPicker(page);
  await pickDay(page, future);

  // Saved: success toast, countdown visible, no false "passed".
  await expect(page.getByRole('status').getByText('Exam date saved — sprint updated')).toBeVisible();
  await expect(panel(page)).toContainText(/days? to go/);
  await expect(panel(page)).not.toContainText('That date has passed.');
  const expected = new Date(`${future}T00:00:00`).toLocaleDateString('en-US', { dateStyle: 'medium' });
  await expect(trigger(page)).toHaveAttribute('aria-label', `Exam date: ${expected}`);

  // The PATCH really landed: survives a reload.
  await page.reload();
  await page.waitForLoadState('networkidle');
  await expect(panel(page)).toContainText(/days? to go/);
  await expect(panel(page)).not.toContainText('That date has passed.');
  await expect(trigger(page)).toHaveAttribute('aria-label', `Exam date: ${expected}`);

  // Clearing returns to the helper text and confirms it.
  await page.getByRole('button', { name: 'Clear', exact: true }).click();
  await expect(panel(page)).toContainText(HELPER);
  await expect(page.getByRole('status').getByText('Exam date cleared')).toBeVisible();

  expect(errors).toEqual([]);
});

test('past exam date reads as passed — including the day-after −0 edge', async ({ page }) => {
  const { errors } = trackErrors(page);
  await page.goto('/deck/1');
  await page.waitForLoadState('networkidle');

  // UTC yesterday: end = yesterday 23:59:59Z while now is already today. The old
  // local ceil produced Math.ceil(−fraction) === −0 here and rendered "0 days to
  // go" plus the "Exam day is here." banner while the API said exam_past.
  const past = utcIsoOf(new Date(Date.now() - 86_400_000));
  await openPicker(page);
  await pickDay(page, past);

  await expect(panel(page)).toContainText('That date has passed.');
  await expect(panel(page)).not.toContainText(/days? to go/);
  await expect(page.getByText('Exam day is here.')).toHaveCount(0);

  await page.getByRole('button', { name: 'Clear', exact: true }).click();
  await expect(panel(page)).toContainText(HELPER);

  expect(errors).toEqual([]);
});

test('a failed save toasts and reverts instead of leaving a false claim', async ({ page }) => {
  const { errors } = trackErrors(page);
  await page.goto('/deck/1');
  await page.waitForLoadState('networkidle');

  // Start from a clean slate (a crashed earlier run may have left a date set).
  const clear = page.getByRole('button', { name: 'Clear', exact: true });
  if (await clear.isVisible().catch(() => false)) {
    await clear.click();
    await expect(panel(page)).toContainText(HELPER);
  }

  await page.route('**/api/decks/1', async (route) => {
    if (route.request().method() === 'PATCH') await route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: 'Save failed' }) });
    else await route.continue();
  });

  const future = isoOf(new Date(Date.now() + 10 * 86_400_000));
  await openPicker(page);
  await pickDay(page, future);

  // The failure surfaces, and the UI reverts to the stored value — no silent
  // "picked a future date, message says passed" mismatch, no unhandled rejection.
  await expect(page.getByRole('status').getByText('Save failed')).toBeVisible();
  await expect(trigger(page)).toHaveAttribute('aria-label', 'Exam date: Pick a date');
  await expect(panel(page)).toContainText(HELPER);
  await expect(panel(page)).not.toContainText('That date has passed.');

  // Chromium logs every non-2xx fetch to the console; that line is our own mock.
  // Anything else here — a pageerror or an app console.error (e.g. an unhandled
  // rejection from an uncaught setExam) — still fails the test.
  expect(errors.filter((e) => !e.includes('status of 500'))).toEqual([]);
});
