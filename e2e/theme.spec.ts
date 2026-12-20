import { expect, test } from '@playwright/test';
import { trackErrors } from './helpers';

/**
 * Theme switching through the real header menu: AMOLED Black must stamp <html>,
 * persist across a reload (localStorage + server appearance), and log no errors.
 */
test('picks AMOLED Black and keeps it after a reload', async ({ page }) => {
  const { errors } = trackErrors(page);
  await page.goto('/');
  await page.waitForLoadState('networkidle');

  const initial = await page.locator('html').getAttribute('data-theme');
  expect(initial).toBeTruthy();

  await page.getByRole('button', { name: 'Theme' }).click();
  await page.getByRole('button', { name: /AMOLED Black/ }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'amoled');
  await expect(page.locator('html')).toHaveAttribute('data-mode', 'dark');

  await page.reload();
  await page.waitForLoadState('networkidle');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'amoled');
  expect(JSON.parse(await page.evaluate(() => localStorage.getItem('lumen-theme') ?? '{}')).dark).toBe('amoled');
  expect(errors).toEqual([]);
});
