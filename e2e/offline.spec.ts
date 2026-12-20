import { expect, test } from '@playwright/test';

/**
 * The offline promise from the README, exercised end to end: visit once online (service
 * worker installs, AuthGate caches the session), then cut the network and reload. The
 * app must open on the cached shell + session — not the "Can't reach Lumen" error screen.
 * Runs against the production build (e2e builds first), where the service worker registers.
 */

test('after one online visit, the app reopens with no connection', async ({ page, context }) => {
  await page.goto('/');
  await page.waitForLoadState('networkidle');

  // Service worker installed, activated, and controlling this page (it caches '/' on install).
  await page.evaluate(async () => {
    const reg = await navigator.serviceWorker.ready;
    if (!navigator.serviceWorker.controller) {
      await new Promise<void>((resolve) => {
        navigator.serviceWorker.addEventListener('controllerchange', () => resolve(), { once: true });
      });
    }
    return !!reg.active;
  });
  await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller), { timeout: 15_000 }).toBe(true);
  // AuthGate must have cached the session by now (it saves on every successful load).
  await expect.poll(() => page.evaluate(() => localStorage.getItem('lumen-session') !== null)).toBe(true);

  await context.setOffline(true);
  try {
    await page.reload();

    // The shell boots: no error screen, the real app renders.
    await expect(page.getByRole('heading', { name: /can’t reach lumen/i })).toHaveCount(0);
    await expect(page.getByRole('heading', { name: 'Today', exact: true })).toBeVisible();
    await expect(page.locator('#main')).toBeVisible();
  } finally {
    await context.setOffline(false);
  }
});
