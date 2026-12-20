import { expect, test } from '@playwright/test';
import { trackErrors } from './helpers';

/**
 * Route sweep: every main surface must mount its app shell, stamp a theme on <html>,
 * and log zero console errors / uncaught exceptions. This is the canary for a broken
 * chunk, a bad import, or an API 500 that only shows up in the browser.
 */
const ROUTES: [string, string][] = [
  ['Today', '/'],
  ['Library', '/library'],
  ['New deck', '/new'],
  ['Katana', '/cutter'],
  ['Settings', '/settings'],
  ['Deck overview', '/deck/1'],
  ['Deck practice', '/deck/1/practice'],
  ['Deck flashcards', '/deck/1/cards'],
  ['Deck walkthrough hub', '/deck/1/walk'],
  ['Deck tests', '/deck/1/tests'],
  ['Deck insights', '/deck/1/insights'],
  ['Deck guide', '/deck/1/guide'],
  ['Deck sources', '/deck/1/sources'],
  ['Deck savant', '/deck/1/savant'],
];

for (const [name, route] of ROUTES) {
  test(`renders ${name} without console errors`, async ({ page }) => {
    const { errors } = trackErrors(page);
    await page.goto(route);
    await page.waitForLoadState('networkidle');
    await expect(page.locator('html')).toHaveAttribute('data-theme', /.+/);
    await expect(page.locator('#main')).toBeVisible();
    expect(errors, `${route} should log no console errors`).toEqual([]);
  });
}
