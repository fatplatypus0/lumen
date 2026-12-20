import { expect, test } from '@playwright/test';
import { trackErrors } from './helpers';

/**
 * Savant Mode's course screen without an LLM: the outline renders from the API and
 * starting subtopic 1 posts the advance action and lands on the preparing state.
 * Everything is stubbed at the HTTP layer, so this exercises the real UI shell.
 */

const COURSE = {
  id: 9001,
  title: 'Stub chapter',
  status: 'outlining',
  mode: null,
  material_id: 1,
  error: null,
  topics: 2,
  mastered: 0,
  current: null,
  relearn_stage: 0,
  relearn_due: null,
  relearn_is_due: false,
  created_at: '2026-12-19T00:00:00.000Z',
  completed_at: null,
  generator: null,
  material: { id: 1, name: 'Cell Biology — Chapter 4.pdf', page_from: 1, page_to: 10, page_count: 10, kind: 'pdf' },
};

const topic = (id: number, idx: number, title: string, status: string) => ({
  id,
  idx,
  title,
  status,
  phase: 'pretest',
  prep: status === 'current' ? 'ready' : 'none',
  words: 480,
  page_from: 1,
  page_to: 4,
  questions: 6,
  points: 4,
  pointsOk: 0,
  round: 1,
  tested_out: false,
  lesson_seen: false,
  verified: false,
  pointsVerified: 0,
});

const TOPICS = [topic(11, 1, 'Mitochondria structure', 'current'), topic(12, 2, 'The Krebs cycle', 'locked')];

const view = (step: unknown) => ({ course: COURSE, topics: TOPICS, step, answeredToday: 0 });

test('shows the outline and starts subtopic 1', async ({ page }) => {
  const { errors } = trackErrors(page);
  let advanced = false;

  await page.route('**/api/savant/9001/advance', async (route) => {
    advanced = true;
    await route.fulfill({ json: view({ kind: 'preparing', topicId: 11, title: 'Mitochondria structure' }) });
  });
  await page.route('**/api/savant/9001', async (route) => {
    await route.fulfill({ json: view(advanced ? { kind: 'preparing', topicId: 11, title: 'Mitochondria structure' } : { kind: 'outline' }) });
  });

  await page.goto('/deck/1/savant/9001');
  await expect(page.getByText('Step 1 · Check the plan')).toBeVisible();
  // Topic titles are rename-in-place inputs, so match their values.
  await expect(page.locator('input[value="Mitochondria structure"]')).toBeVisible();
  await expect(page.locator('input[value="The Krebs cycle"]')).toBeVisible();

  await page.getByRole('button', { name: /Start subtopic 1/ }).click();
  await expect(page.getByText('Writing your lesson and questions…')).toBeVisible();
  expect(advanced, 'starting a subtopic must POST the advance action').toBe(true);

  expect(errors, 'savant course should log no console errors').toEqual([]);
});
