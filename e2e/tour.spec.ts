import { expect, test } from '@playwright/test';

/**
 * First-run guided tour: a brand-new visitor (empty storage) gets the coach-mark,
 * walking it persists `lumen-tour-seen`, reloads stay quiet, and Settings can replay
 * it. Every other spec runs with seeded storage (see playwright.config.ts).
 */
test.use({ storageState: 'e2e/fresh-state.json' });

test('first visit shows the tour and completing it persists', async ({ page }) => {
  await page.goto('/');
  const popup = page.getByRole('dialog', { name: 'Welcome tour' });
  await expect(popup).toBeVisible();
  await expect(popup).toContainText('1 / 6');

  for (let i = 1; i < 6; i++) {
    await popup.getByRole('button', { name: 'Next' }).click();
  }
  await expect(popup).toContainText('6 / 6');
  await popup.getByRole('button', { name: 'Done' }).click();
  await expect(popup).toBeHidden();
  expect(await page.evaluate(() => localStorage.getItem('lumen-tour-seen'))).toBe('1');

  // quiet on the next visit
  await page.reload();
  await expect(page.getByRole('dialog', { name: 'Welcome tour' })).toBeHidden();
});

test('back steps, escape and replay from Settings', async ({ page }) => {
  await page.goto('/');
  const popup = page.getByRole('dialog', { name: 'Welcome tour' });
  await expect(popup).toBeVisible();

  await popup.getByRole('button', { name: 'Next' }).click();
  await expect(popup).toContainText('2 / 6');
  await popup.getByRole('button', { name: 'Back' }).click();
  await expect(popup).toContainText('1 / 6');

  await page.keyboard.press('Escape');
  await expect(popup).toBeHidden();
  expect(await page.evaluate(() => localStorage.getItem('lumen-tour-seen'))).toBe('1');

  // replay from Settings
  await page.goto('/settings');
  await page.getByRole('button', { name: 'Replay the tour' }).click();
  await expect(popup).toBeVisible();
  await expect(popup).toContainText('1 / 6');
  await popup.getByRole('button', { name: 'Skip' }).click();
  await expect(popup).toBeHidden();
});
