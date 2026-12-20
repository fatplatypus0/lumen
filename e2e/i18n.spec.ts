import { expect, test } from '@playwright/test';

/**
 * i18n through the real UI, in CI: the language picker is the only way a student
 * switches locales, so drive it and assert the navigation, heading, and <html lang>
 * actually follow. Guards the Spanish strings from silently going stale or unwired.
 */

test('switching to Spanish translates the interface and back', async ({ page }) => {
  await page.goto('/settings');
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');

  await page.locator('#language').getByRole('button', { name: 'Español' }).click();
  await expect(page.locator('html')).toHaveAttribute('lang', 'es');

  // Sidebar + page heading follow the locale (nav.* and today.* keys).
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Hoy', exact: true })).toBeVisible();
  await expect(page.getByRole('navigation', { name: 'Principal' }).getByRole('link', { name: 'Biblioteca' })).toBeVisible(); // aria.main follows the locale

  // Settings section eyebrows follow too (settings.* keys), including the ones wired in batch 2.
  await page.goto('/settings');
  await expect(page.getByRole('heading', { name: 'Copia de seguridad', exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Ajustes', exact: true })).toBeVisible(); // settings.title h1
  await expect(page.getByRole('heading', { name: 'Recordatorios', exact: true })).toBeVisible(); // settings.reminders eyebrow
  await expect(page.getByRole('heading', { name: 'Proveedores de IA', exact: true })).toBeVisible();

  // aria-labels follow the locale too (aria.* keys on the sidebar's collapse control — desktop-visible).
  await expect(page.getByRole('button', { name: 'Contraer barra lateral' })).toBeVisible();

  // And English comes back.
  await page.locator('#language').getByRole('button', { name: 'English' }).click();
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
  await expect(page.getByRole('heading', { name: 'Backup', exact: true })).toBeVisible();
});
