/**
 * Flow-state difficulty (opt-in): one chip on Practice drives the difficulty filter
 * from the attempt stream. Off by default, no scheduler change — this spec pins the
 * toggle contract (chip ↔ manual filter) and the live warming counter.
 */
import { expect, test, type Page } from '@playwright/test';
import { trackErrors } from './helpers';

async function answerOneQuestion(page: Page) {
  const textarea = page.locator('textarea[data-autofocus]');
  if (await textarea.isVisible().catch(() => false)) {
    await textarea.fill('mitochondria produce ATP');
    return;
  }
  // Keys only register once the fetched question is live — right after "Next
  // question" q is briefly null and early presses are dropped (CI fetches are
  // slower than local) — so cycle keys until one lands, bounded at 5s. The
  // enabled-check runs before every press, so we only ever press while the
  // question is unanswered: any answer answers it, the spec asserts flow
  // state, not correctness.
  const check = page.getByRole('button', { name: /Check answer/ });
  const keys = ['a', 't', 'f', 'b', 'c', 'd'];
  const deadline = Date.now() + 5000;
  let i = 0;
  while (Date.now() < deadline) {
    if (await check.isEnabled().catch(() => false)) return;
    await page.keyboard.press(keys[i++ % keys.length]);
    await page.waitForTimeout(120);
  }
}

test('flow toggle: chip drives difficulty, warming counter ticks, off restores the filter', async ({ page }) => {
  const { errors } = trackErrors(page);
  await page.goto('/deck/1/practice?flow=1');
  await page.waitForLoadState('networkidle');
  await expect(page.locator('h2').first()).toBeVisible();

  const chip = page.getByRole('button', { name: /^Flow/ });
  await expect(chip).toBeVisible();
  await expect(chip).toHaveAttribute('aria-pressed', 'true');
  await expect(chip).toHaveAttribute('title', /70–85%/);

  // flow drives difficulty: the manual filter steps aside entirely
  await page.getByRole('button', { name: 'Filters' }).click();
  await expect(page.locator('select[aria-label="Difficulty"]')).toHaveCount(0);

  // two answers, advancing after each: the window opens on the first attempt and
  // counts the second (1/6) once the next question is fetched
  for (let i = 0; i < 2; i++) {
    await answerOneQuestion(page);
    const check = page.getByRole('button', { name: /Check answer/ });
    await expect(check).toBeEnabled();
    await check.click();
    const next = page.getByRole('button', { name: /Next question/ });
    await expect(next).toBeVisible();
    await next.click();
  }
  await expect(chip).toHaveText(/Flow · 1\/6/);

  // off: manual filter returns, chip goes quiet, session data resets
  await chip.click();
  await expect(chip).toHaveAttribute('aria-pressed', 'false');
  await expect(chip).toHaveText('Flow');
  await expect(page.locator('select[aria-label="Difficulty"]')).toHaveCount(1);

  expect(errors, 'flow practice should log no console errors').toEqual([]);
});
