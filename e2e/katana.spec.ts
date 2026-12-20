import { expect, test } from '@playwright/test';
import fs from 'node:fs';
import { PDFDocument } from 'pdf-lib';
import { trackErrors } from './helpers';

/**
 * Katana standalone cutter (/cutter) — the last browser surface without e2e coverage.
 * Client-side only: pick a PDF, choose a range, cut, and download a file that contains
 * exactly those pages under the "<name> (pp. N–M).pdf" name.
 */
test('cuts a page range and downloads only those pages', async ({ page }) => {
  const { errors } = trackErrors(page);
  await page.goto('/cutter');

  await page.setInputFiles('input[type="file"]', 'e2e/fixtures/cutter-sample.pdf');
  await expect(page.getByRole('heading', { name: 'Choose the pages to keep' })).toBeVisible();

  await page.getByLabel('From page').fill('2');
  await page.getByLabel('To page').fill('3');
  await page.getByRole('button', { name: 'Cut and open' }).click();

  await expect(page.getByText('Cut complete.')).toBeVisible();
  await expect(page.getByText('cutter-sample (pp. 2–3).pdf')).toBeVisible();
  await expect(page.getByText('2 pages · pages 2–3 of cutter-sample.pdf')).toBeVisible();

  const downloaded = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download', exact: true }).click();
  const save = await downloaded;
  // (Blob-URL downloads surface a generic suggestedFilename; the result name shown on
  // the page above is the name downloadBytes passes to a.download.)

  const path = await save.path();
  const bytes = fs.readFileSync(path);
  expect(bytes.subarray(0, 5).toString('latin1')).toBe('%PDF-');
  const doc = await PDFDocument.load(bytes);
  expect(doc.getPageCount()).toBe(2); // pages 2–3 only

  expect(errors).toEqual([]);
});
