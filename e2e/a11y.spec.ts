import { expect, test } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';

/**
 * Automated accessibility audit (axe-core, WCAG 2.1 A/AA) over the pages students
 * actually live on. Every violation fails the build — new UI must stay clean too.
 */

const PAGES: [string, string][] = [
  ['Today', '/'],
  ['Library', '/library'],
  ['Settings', '/settings'],
  ['Practice', '/deck/1/practice'],
  ['Flashcards', '/deck/1/cards'],
  ['Sources', '/deck/1/sources'],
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
