import { expect, test } from '@playwright/test';
import { trackErrors } from './helpers';

/**
 * The full walk loop against the real server: predict gate → read → questions →
 * recall gate → Show the choices → keyboard-only answer → Check → next → run summary.
 *
 * This is the E2E twin of the walk-ui regression that shipped in PR #68: after
 * "Show the choices", letter keys must select an option without any mouse click
 * (the keydown effect used to omit `recallDone` from its deps and swallowed keys).
 * Every question of the seeded page is answered through the keyboard alone.
 */
test.beforeEach(async ({ page }) => {
  // Fresh standing for the demo material so the flow always starts at the predict gate.
  await page.request.post('/api/decks/1/walk/1/progress', { data: { action: 'reset' } });
});

test('walks a page end-to-end with the keyboard', async ({ page }) => {
  test.slow(); // nine questions, each with its own recall gate
  const { errors } = trackErrors(page);
  await page.goto('/deck/1/walk/1');

  // 1. Predict gate — guess before reading (optional), then open the page.
  await expect(page.getByRole('heading', { name: 'Take a guess at this one' })).toBeVisible();
  await page.getByRole('button', { name: /Read the page/ }).click();

  // 2. Read phase: the questions panel sits beside the page on desktop — start the run.
  // (On mobile the same panel sits behind a "Questions & progress" toggle.)
  await page.getByRole('button', { name: 'Start questions' }).click();

  const summary = () => page.getByText(/Page check passed|Needs another look/).first();

  // 3. Answer every question of the run — keyboard only after the recall gate.
  for (let i = 0; i < 12; i++) {
    if (
      await summary()
        .isVisible()
        .catch(() => false)
    )
      break;

    const recall = page.locator('[data-recall]');
    if (await recall.isVisible().catch(() => false)) {
      // Recall gate: type the answer from memory, then open the choices.
      await recall.fill('mitochondria produce ATP');
      await page.getByRole('button', { name: /Show the choices/ }).click();
      await expect(page.getByRole('button', { name: /Check answer/ })).toBeDisabled();
    } else {
      // Short-answer questions skip the recall gate and autofocus their textarea.
      await expect(page.locator('[data-autofocus]')).toBeVisible();
      await page.locator('[data-autofocus]').fill('osmosis');
    }

    // Focus is on the "Show the choices" button (or the textarea) — no mouse from here.
    const tf = await page
      .getByRole('button', { name: /True/ })
      .first()
      .isVisible()
      .catch(() => false);
    await page.keyboard.press(tf ? 't' : 'a');
    await expect(page.getByRole('button', { name: /Check answer/ })).toBeEnabled();
    await page.keyboard.press('Enter'); // check via keyboard
    await expect(page.getByRole('status').first()).toBeVisible(); // verdict announced

    const next = page.getByRole('button', { name: /Next question/ });
    const finish = page.getByRole('button', { name: /Finish/ });
    if (await next.isVisible().catch(() => false)) await next.click();
    else if (await finish.isVisible().catch(() => false)) {
      await finish.click();
      break;
    } else break;
  }

  // 4. Run summary — the loop completed (0% lands on "Needs another look", which still counts).
  await expect(summary()).toBeVisible();
  expect(errors).toEqual([]);
});
