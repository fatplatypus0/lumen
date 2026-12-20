import { expect, test } from '@playwright/test';
import { trackErrors } from './helpers';

/**
 * Mobile-viewport smoke (the `mobile` Playwright project, 375×812): the drawer is the
 * only navigation on a phone, so open it, hop to another page, and confirm the app
 * shell still renders with a clean console. Run by CI alongside the desktop project.
 */

test('navigates through the mobile drawer', async ({ page }) => {
  const { errors } = trackErrors(page);
  await page.goto('/');
  await expect(page.locator('#main')).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('data-theme', /.+/);

  await page.getByRole('button', { name: 'Open menu' }).click();
  const nav = page.getByRole('navigation', { name: 'Main' });
  await expect(nav).toBeVisible();

  await nav.getByRole('link', { name: 'Library' }).click();
  await expect(page).toHaveURL(/\/library/);
  await expect(page.locator('#main')).toBeVisible();
  await expect(page.getByRole('heading', { name: /Library|Decks/i }).first()).toBeVisible();

  expect(errors, 'mobile navigation should log no console errors').toEqual([]);
});

test('study pages fit a phone viewport without horizontal scroll', async ({ page }) => {
  const { errors } = trackErrors(page);
  for (const route of ['/', '/library', '/new', '/settings', '/cutter', '/deck/1', '/deck/1/practice', '/deck/1/cards', '/no-such-page']) {
    await page.goto(route);
    await page.waitForLoadState('networkidle');
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow, `${route} should not scroll horizontally on a phone`).toBeLessThanOrEqual(1);
  }
  expect(errors).toEqual([]);
});
