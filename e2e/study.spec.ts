import { expect, test } from '@playwright/test';
import { trackErrors } from './helpers';

/**
 * The two core study loops against the real server and the seeded demo deck:
 * answer practice questions (mc/tf/short) and rate flashcards. These flows had no
 * browser coverage at all before P2 — a broken submit or a dead grade button would
 * only ever be found by hand.
 */

async function answerOneQuestion(page: import('@playwright/test').Page) {
  const textarea = page.locator('textarea[data-autofocus]');
  if (await textarea.isVisible().catch(() => false)) {
    await textarea.fill('mitochondria produce ATP');
    return;
  }
  // Multiple choice and true/false answer from the keyboard; fall back through the
  // key options until the Check button lights up.
  await page.keyboard.press('a');
  const check = page.getByRole('button', { name: /Check answer/ });
  if (await check.isDisabled().catch(() => true)) await page.keyboard.press('t');
  if (await check.isDisabled().catch(() => true)) await page.keyboard.press('f');
}

test('answers practice questions end-to-end', async ({ page }) => {
  const { errors } = trackErrors(page);
  await page.goto('/deck/1/practice');
  await page.waitForLoadState('networkidle');

  await expect(page.locator('h2').first()).toBeVisible(); // a question stem is on screen

  for (let i = 0; i < 3; i++) {
    const check = page.getByRole('button', { name: /Check answer/ });
    if (!(await check.isVisible().catch(() => false))) break; // pool exhausted
    await answerOneQuestion(page);
    await expect(check).toBeEnabled();
    await check.click();

    const next = page.getByRole('button', { name: /Next question/ });
    await expect(next).toBeVisible(); // reveal happened: feedback + next are on screen
    await expect(page.getByText(/Correct|Not quite|Wrong|Expected/i).first()).toBeVisible();
    if (i < 2) await next.click();
  }

  expect(errors, 'practice should log no console errors').toEqual([]);
});

test('rates flashcards end-to-end', async ({ page }) => {
  const { errors } = trackErrors(page);
  await page.goto('/deck/1/cards');
  await page.waitForLoadState('networkidle');

  let rated = 0;
  for (let i = 0; i < 3; i++) {
    const show = page.getByRole('button', { name: 'Show answer' });
    if (!(await show.isVisible().catch(() => false))) break; // queue drained
    await show.click();
    // The rate button's accessible name includes its interval ("Good 1d"), so match the prefix.
    await page.getByRole('button', { name: /^Good/ }).click();
    rated++;
    await expect(page.getByTitle(/Undo last rating/)).toBeVisible();
  }
  expect(rated, 'the seeded deck has due cards to rate').toBeGreaterThan(0);

  expect(errors, 'flashcards should log no console errors').toEqual([]);
});
