import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { cutPdf, extractPdfPages, HttpError, pdfPageCount } from '../pdf.ts';

const sample = new Uint8Array(fs.readFileSync(path.resolve('samples/sample-cell-biology.pdf')));

describe('pdf', () => {
  it('counts pages', async () => {
    expect(await pdfPageCount(sample)).toBeGreaterThan(1);
  });

  it('extracts selectable text per page', async () => {
    const pages = await extractPdfPages(sample);
    expect(pages.length).toBeGreaterThan(1);
    expect(pages[0].length).toBeGreaterThan(100);
  });

  it('cuts a page range into a standalone PDF', async () => {
    const { bytes, pageCount } = await cutPdf(sample, 1, 2);
    expect(pageCount).toBe(2);
    expect(await pdfPageCount(bytes)).toBe(2);
  });

  it('rejects an impossible range with a 400', async () => {
    const total = await pdfPageCount(sample);
    await expect(cutPdf(sample, 2, 1)).rejects.toSatisfy((e: unknown) => e instanceof HttpError && e.status === 400);
    await expect(cutPdf(sample, 1, total + 5)).rejects.toSatisfy((e: unknown) => e instanceof HttpError && e.status === 400);
    await expect(cutPdf(sample, 0, 1)).rejects.toSatisfy((e: unknown) => e instanceof HttpError && e.status === 400);
  });
});
