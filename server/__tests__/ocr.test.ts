// @vitest-environment node
/**
 * OCR: the page-threshold helper, and a real render→Tesseract pass over page 3 of the
 * sample cell-biology PDF (the same pipeline ingest.ts runs for scanned pages — text
 * extracted from the image, not from a text layer).
 */
import { afterAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ocrPdfPages, pageNeedsOcr, shutdownOcr } from '../ocr.ts';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const SAMPLE = path.join(ROOT, 'samples', 'sample-cell-biology.pdf');

afterAll(async () => {
  await shutdownOcr();
});

describe('pageNeedsOcr', () => {
  it('flags text-poor pages and leaves real text alone', () => {
    expect(pageNeedsOcr('')).toBe(true);
    expect(pageNeedsOcr('   \n ')).toBe(true);
    expect(pageNeedsOcr('Title')).toBe(true); // 5 chars — nothing to study
    expect(pageNeedsOcr('The nucleus is the organelle that contains the genetic material of the cell.')).toBe(false);
  });
});

describe('ocrPdfPages', () => {
  it('reads a rendered sample page into real text', async () => {
    const bytes = new Uint8Array(fs.readFileSync(SAMPLE));
    const progress: [number, number][] = [];
    const out = await ocrPdfPages(bytes, [3], (done, total) => progress.push([done, total]));
    const text = out.get(3) ?? '';
    // The diagnostic matters: length≈0 with a non-zero page means the render came out
    // blank (fonts) rather than Tesseract failing to read visible text.
    expect(text.length, `OCR returned ${text.length} chars — blank render or recognition failure`).toBeGreaterThan(200);
    expect(text).toMatch(/organelle/i);
    expect(text).toMatch(/mitochondria/i);
    expect(progress).toEqual([[1, 1]]);
  }, 60_000);

  it('returns nothing for an empty page list without spinning up work', async () => {
    const out = await ocrPdfPages(new Uint8Array([1, 2, 3]), []);
    expect(out.size).toBe(0);
  });

  // Regression: pdf.js keeps a nested @napi-rs/canvas copy, and drawing its canvas into
  // a context from the root copy segfaulted the server on image-only pages. Building a
  // scanned-style PDF (PNG on an otherwise blank page) exercises that exact path.
  it('reads an image-only page (the cross-instance drawImage crash path)', async () => {
    const { createCanvas } = await import('@napi-rs/canvas');
    const { PDFDocument } = await import('pdf-lib');
    const c = createCanvas(612, 200);
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, 612, 200);
    ctx.fillStyle = '#000000';
    ctx.font = '28px sans-serif';
    ctx.fillText('Chemosynthesis feeds the vent worms.', 24, 100);
    const doc = await PDFDocument.create();
    const page = doc.addPage([612, 200]);
    page.drawImage(await doc.embedPng(c.toBuffer('image/png')), { x: 0, y: 0, width: 612, height: 200 });
    const bytes = new Uint8Array(await doc.save());

    const out = await ocrPdfPages(bytes, [1]);
    const text = out.get(1) ?? '';
    expect(text).toMatch(/Chemosynthesis/i);
    expect(text).toMatch(/vent worms/i);
  }, 60_000);
});
