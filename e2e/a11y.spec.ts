import { expect, test } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';

/**
 * Automated accessibility audit (axe-core, WCAG 2.1 A/AA) over every screen a student
 * can reach — not a sample. Every violation fails the build; new UI must stay clean too.
 * (The password sign-in screen only exists on a locked instance; e2e runs open, so it is
 * audited separately against a password-protected server during rating/security passes.)
 */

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
    const results = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
    const summary = results.violations.map(
      (v) =>
        `${v.id} (${v.nodes.length}): ${v.nodes
          .slice(0, 3)
          .map((n) => n.target.join(' '))
          .join(' | ')}`,
    );
    expect(summary, `${name} should have no axe violations`).toEqual([]);
  });
}
