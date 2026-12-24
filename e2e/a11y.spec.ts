import { expect, test } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';

/**
 * Automated accessibility audit (axe-core) over every screen a student can reach — not a
 * sample — plus the states that only exist while the UI is open: command palette, deck
 * menu, ask dialog, theme menu, toasts, and the mobile drawer. Tags cover WCAG 2.1 A/AA,
 * WCAG 2.2 AA (target-size) and axe best-practice (landmarks/region); every violation
 * fails the build, so new UI must stay clean too.
 *
 * All nine colour themes get their own pass — contrast tokens are per-theme, so a pair
 * that fails on Sepia can still pass on Paper.
 *
 * (The password sign-in screen only exists on a locked instance; e2e runs open, so it is
 * audited separately against a password-protected server during rating/security passes.)
 */

const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'];

function summary(results: { violations: Array<{ id: string; nodes: Array<{ target: Array<string | number> }> }> }): string[] {
  return results.violations.map(
    (v) =>
      `${v.id} (${v.nodes.length}): ${v.nodes
        .slice(0, 3)
        .map((n) => n.target.join(' '))
        .join(' | ')}`,
  );
}

async function audit(page: import('@playwright/test').Page, label: string, opts: { include?: string; disable?: string[] } = {}): Promise<void> {
  let builder = new AxeBuilder({ page }).withTags(TAGS);
  if (opts.include) builder = builder.include(opts.include);
  if (opts.disable) builder = builder.disableRules(opts.disable);
  // Audit the settled UI: entrance animations (e.g. the palette's `rise` fade) and
  // colour transitions still blend ancestor opacity mid-flight, which axe reads as a
  // colour-contrast failure (fg composited through opacity ~0.96 dips under 4.5:1).
  // Wait for every finite animation/transition to finish; skip infinite ones (spinners).
  await page.evaluate(async () => {
    const finite = document.getAnimations().filter((a) => {
      const timing = a.effect?.getComputedTiming?.();
      return timing && timing.iterations !== Infinity;
    });
    await Promise.all(finite.map((a) => a.finished.catch(() => undefined)));
  });
  const results = await builder.analyze();
  expect(summary(results), `${label} should have no axe violations`).toEqual([]);
}

const PAGES: [string, string][] = [
  ['Today', '/'],
  ['Library', '/library'],
  ['New deck', '/new'],
  ['Settings', '/settings'],
  ['Katana', '/cutter'],
  ['Overview', '/deck/1'],
  ['Practice', '/deck/1/practice'],
  ['Flashcards', '/deck/1/cards'],
  ['Tests', '/deck/1/tests'],
  ['Guide', '/deck/1/guide'],
  ['Insights', '/deck/1/insights'],
  ['Sources', '/deck/1/sources'],
  ['Walkthrough', '/deck/1/walk'],
  ['Savant', '/deck/1/savant'],
  ['Not found', '/no-such-page'],
];

for (const [name, route] of PAGES) {
  test(`${name} has no axe violations`, async ({ page }) => {
    await page.goto(route);
    await page.waitForLoadState('networkidle');
    await audit(page, name);
  });
}

// ---------------------------------------------------------------- interactive states
test('command palette open has no axe violations', async ({ page }) => {
  await page.goto('/deck/1');
  await page.waitForLoadState('networkidle');
  await page.keyboard.press('Control+k');
  await expect(page.getByRole('dialog')).toBeVisible();
  await audit(page, 'open command palette');
});

test('deck options menu open has no axe violations', async ({ page }) => {
  await page.goto('/deck/1');
  await page.waitForLoadState('networkidle');
  await page.getByRole('button', { name: 'Deck options' }).click();
  await expect(page.getByRole('menu')).toBeVisible();
  // The open dropdown deliberately floats over page content (click-outside closes it), so
  // background targets behind it are transiently obscured — WCAG 2.5.8 doesn't apply to
  // them. The menu's own targets are still audited, unobscured, in the second run.
  await audit(page, 'open deck menu (page behind a transient menu)', { disable: ['target-size'] });
  await audit(page, 'open deck menu items', { include: '[role="menu"]' });
});

test('ask dialog open has no axe violations', async ({ page }) => {
  await page.goto('/deck/1');
  await page.waitForLoadState('networkidle');
  await page.getByRole('button', { name: 'Deck options' }).click();
  await page.getByRole('menuitem', { name: 'Delete deck' }).click();
  await expect(page.getByRole('dialog')).toBeVisible(); // delete confirmation — open only, never confirmed
  await audit(page, 'open ask dialog');
});

test('theme menu open has no axe violations', async ({ page }) => {
  await page.goto('/');
  await page.waitForLoadState('networkidle');
  await page.getByRole('button', { name: 'Theme' }).click();
  await page.waitForTimeout(300); // panel transition
  await audit(page, 'open theme menu');
});

test('toast visible has no axe violations', async ({ page }) => {
  await page.goto('/settings');
  await page.waitForLoadState('networkidle');
  await page.locator('#goals').getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('status')).toBeVisible(); // "Daily goals saved" toast
  await audit(page, 'visible toast');
});

test('mobile navigation drawer open has no axe violations', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto('/');
  await page.waitForLoadState('networkidle');
  await page.getByRole('button', { name: 'Open menu' }).click();
  await expect(page.getByRole('navigation', { name: 'Main' })).toBeVisible();
  await audit(page, 'open mobile drawer');
});

// ---------------------------------------------------------------- all nine themes
const THEMES: [mode: 'light' | 'dark', id: string][] = [
  ['light', 'paper'],
  ['light', 'snow'],
  ['light', 'sepia'],
  ['dark', 'gray'],
  ['dark', 'graphite'],
  ['dark', 'midnight'],
  ['dark', 'espresso'],
  ['dark', 'forest'],
  ['dark', 'amoled'],
];

test('every colour theme passes axe on Today, Library and Settings', async ({ page, request }) => {
  const putAppearance = async (prefs: Record<string, string>) => {
    const r = await request.put('/api/appearance', { data: prefs });
    expect(r.ok(), `appearance PUT should succeed (${r.status()})`).toBe(true);
  };
  try {
    for (const [mode, id] of THEMES) {
      // The server-persisted appearance outranks localStorage (see theme.ts), so switch
      // through the real endpoint — the same path the theme menu uses.
      await putAppearance({ mode, light: mode === 'light' ? id : 'paper', dark: mode === 'dark' ? id : 'graphite', pdf: 'original', textSize: 'standard' });
      for (const route of ['/', '/library', '/settings']) {
        await page.goto(route);
        await expect(page.locator('html')).toHaveAttribute('data-theme', id); // prove the theme actually applied
        await expect(page.locator('h1').first()).toBeVisible(); // wait for the lazy page to mount before auditing
        await audit(page, `theme ${id} on ${route}`);
      }
    }
  } finally {
    // Leave the shared server exactly as the defaults would — specs that run after this
    // one (theme, visual) must not inherit a stray theme from this loop.
    await request.put('/api/appearance', { data: { mode: 'system', light: 'paper', dark: 'graphite', pdf: 'original', textSize: 'standard' } }).catch(() => {});
  }
});
