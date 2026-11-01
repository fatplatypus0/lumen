import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { cutPdf, extractPdfPages, HttpError, pdfPageCount, safePdfPageCount, scanPageCount } from '../pdf.ts';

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

describe('damaged and awkward PDFs', () => {
  /** The sample with its xref table scribbled over — pdf-lib refuses it, pdf.js rebuilds it. */
  function corruptXref(src: Uint8Array): Uint8Array {
    const bytes = new Uint8Array(src);
    const text = Buffer.from(bytes).toString('latin1');
    const at = text.lastIndexOf('xref');
    expect(at).toBeGreaterThan(0);
    for (let i = at; i < Math.min(at + 40, bytes.length); i++) bytes[i] = 0x20;
    return bytes;
  }

  it('safePdfPageCount matches the strict count on a healthy file', async () => {
    expect(await safePdfPageCount(sample)).toBe(await pdfPageCount(sample));
  });

  it('safePdfPageCount survives a corrupted xref table', async () => {
    const broken = corruptXref(sample);
    expect(await safePdfPageCount(broken)).toBe(await pdfPageCount(sample));
  });

  it('safePdfPageCount returns null (not a throw) for a hopeless file', async () => {
    const junk = new Uint8Array(Buffer.from('%PDF-1.4\nthis is not really a pdf at all'));
    expect(await safePdfPageCount(junk)).toBeNull();
  });

  it('extractPdfPages still reads text from a corrupted-xref file', async () => {
    const pages = await extractPdfPages(corruptXref(sample));
    expect(pages.length).toBeGreaterThan(1);
    expect(pages[0].length).toBeGreaterThan(100);
  });

  it('extractPdfPages reports a hopeless file as a 400, not a crash', async () => {
    const junk = new Uint8Array(Buffer.from('%PDF-1.4\ngarbage'));
    await expect(extractPdfPages(junk)).rejects.toSatisfy((e: unknown) => e instanceof HttpError && e.status === 400);
  });

  it('scanPageCount finds page objects in raw bytes', () => {
    const raw = new Uint8Array(Buffer.from('%PDF-1.4\n1 0 obj << /Type /Page >> endobj\n2 0 obj << /Type /Page >> endobj\n3 0 obj << /Type /Pages >> endobj'));
    expect(scanPageCount(raw)).toBe(2);
    expect(scanPageCount(new Uint8Array(Buffer.from('no pdf here')))).toBeNull();
  });
});
