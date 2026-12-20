import type { Page } from '@playwright/test';

/**
 * Collect uncaught exceptions and console errors for a page. Tests assert the list is
 * empty at the end — a "renders fine" page that spams the console still fails.
 */
export function trackErrors(page: Page): { errors: string[] } {
  const errors: string[] = [];
  page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`));
  page.on('console', (msg) => {
    if (msg.type() === 'error') errors.push(`console.error: ${msg.text()}`);
  });
  return { errors };
}
