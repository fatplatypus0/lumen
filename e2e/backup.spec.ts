import { expect, test } from '@playwright/test';
import fs from 'node:fs';
import zlib from 'node:zlib';
import { trackErrors } from './helpers';

/**
 * Backup & restore through the real UI — the other surface that had no browser coverage.
 * Download the .lumen file, lose the demo deck, then restore it from that file via the
 * Settings dialog and confirm everything is back.
 */
test('downloads a backup, survives losing a deck, and restores from the file', async ({ page }) => {
  test.slow();
  const { errors } = trackErrors(page);
  await page.goto('/settings');
  await expect(page.locator('#backup')).toBeVisible();

  // 1. Download the backup (a plain link, so the browser saves it).
  const dl = page.waitForEvent('download');
  await page.locator('#backup').getByRole('link', { name: 'Download backup' }).click();
  const save = await dl;
  const file = await save.path();
  const bytes = fs.readFileSync(file);
  // server/backup.ts writes a gzipped stream; gzip magic = 1f 8b, and the payload
  // decompresses to the documented "LUMEN-BACKUP 1" header.
  expect([bytes[0], bytes[1]]).toEqual([0x1f, 0x8b]);
  expect(zlib.gunzipSync(bytes).subarray(0, 14).toString('latin1')).toBe('LUMEN-BACKUP 1');

  // 2. Lose every deck (fresh demo state is one deck).
  const before = (await (await page.request.get('/api/decks')).json()) as { id: number }[];
  expect(before.length).toBeGreaterThan(0);
  for (const d of before) await page.request.delete(`/api/decks/${d.id}`);
  expect((await (await page.request.get('/api/decks')).json()).length).toBe(0);

  // 3. Restore through the Settings dialog (pick file → confirm → app reloads).
  await page.locator('#backup input[type="file"]').setInputFiles(file);
  await expect(page.getByText('Restore', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Restore', exact: true }).click();
  await expect(page.getByText(/Restored \d+ decks?/)).toBeVisible();
  await page.waitForURL('**/');

  // 4. Everything is back.
  const after = (await (await page.request.get('/api/decks')).json()) as { id: number; title: string }[];
  expect(after.length).toBe(before.length);
  expect(after[0].title).toBe(before[0].title);

  expect(errors).toEqual([]);
});
