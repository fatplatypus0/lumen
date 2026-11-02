import { describe, expect, it } from 'vitest';
import { PDFDocument } from 'pdf-lib';
import { markdownToPdf, parseBlocks } from '../../web/src/docPdf';

const pages = async (bytes: Uint8Array) => (await PDFDocument.load(bytes)).getPageCount();

describe('guide PDF export', () => {
  it('starts every ## section on its own page', async () => {
    const md = '# Guide\n\nAn introduction paragraph.\n\n## First topic\n\nSome content.\n\n## Second topic\n\nMore content.';
    expect(await pages(await markdownToPdf(md))).toBe(3);
  });

  it('keeps a lone title with the first section instead of stranding it', async () => {
    const md = '# Guide\n\n## Only section\n\nContent right under the title.';
    expect(await pages(await markdownToPdf(md))).toBe(1);
  });

  it('does not treat ## inside code fences as a section', async () => {
    const md = '# T\n\nintro\n\n```\n## not a heading\n```\n\ntail';
    expect(await pages(await markdownToPdf(md))).toBe(1);
    const blocks = parseBlocks(md);
    expect(blocks.filter((b) => b.t === 'h')).toHaveLength(1);
    expect(blocks.find((b) => b.t === 'code')).toBeTruthy();
  });

  it('flows a long document across many pages without ever throwing', async () => {
    const bullets = Array.from({ length: 120 }, (_, i) => `- **Term ${i}**: a fairly long explanation line that will need to wrap across the column width of the page, number ${i}.`);
    const md = `# Long guide\n\n## Key concepts\n\n${bullets.join('\n')}\n\n## Wrap-up\n\nDone.`;
    const n = await pages(await markdownToPdf(md));
    expect(n).toBeGreaterThan(4);
  });

  it('survives Unicode the built-in PDF fonts cannot encode', async () => {
    const md = '# Σummary\n\nGreek α, β, γ — arrows → and ⇒, math ≤ ≥ ≠ ≈ √2, emoji 🎉🧬, dash—dash, µmol, H₂O, x² + y³.\n\n## Mixed §ection\n\n- π ≈ 3.14159 → circle\n- ✓ done and ✗ not done';
    const bytes = await markdownToPdf(md);
    expect(await pages(bytes)).toBe(2);
  });

  it('renders inline math as readable text instead of raw TeX', async () => {
    const md = '# M\n\nThe area is $\\frac{a}{b} \\times r^2$ and $x \\le 10$.';
    await expect(markdownToPdf(md)).resolves.toBeTruthy();
    const blocks = parseBlocks(md);
    const para = blocks.find((b) => b.t === 'p');
    const text = para && para.t === 'p' ? para.spans.map((s) => s.text).join('') : '';
    expect(text).toContain('(a)/(b)');
    expect(text).not.toContain('\\frac');
  });

  it('handles tables, quotes, rules and task lists', async () => {
    const md = [
      '# Kitchen sink',
      '',
      '| Col A | Col B |',
      '| --- | --- |',
      '| one | two |',
      '| three | four |',
      '',
      '> A wise quote about studying.',
      '',
      '---',
      '',
      '- [x] reviewed',
      '- [ ] not yet',
      '',
      '1. first',
      '2. second',
    ].join('\n');
    await expect(markdownToPdf(md)).resolves.toBeTruthy();
    const blocks = parseBlocks(md);
    const table = blocks.find((b) => b.t === 'table');
    expect(table && table.t === 'table' ? table.rows : []).toHaveLength(3);
    expect(blocks.some((b) => b.t === 'quote')).toBe(true);
    expect(blocks.some((b) => b.t === 'hr')).toBe(true);
  });

  it('parses nested and numbered lists with the right depth and markers', () => {
    const blocks = parseBlocks('- top\n  - nested\n    - deeper\n1. one\n2) two');
    const lis = blocks.filter((b) => b.t === 'li');
    expect(lis).toHaveLength(5);
    expect(lis.map((l) => (l.t === 'li' ? l.depth : -1))).toEqual([0, 1, 2, 0, 0]);
    expect(lis.map((l) => (l.t === 'li' ? l.marker : ''))).toEqual(['', '', '', '1.', '2.']);
  });

  it('produces a valid PDF with a title set, even for empty content', async () => {
    const bytes = await markdownToPdf('', { title: 'Empty doc' });
    const doc = await PDFDocument.load(bytes);
    expect(doc.getPageCount()).toBe(1);
    expect(doc.getTitle()).toBe('Empty doc');
  });
});
