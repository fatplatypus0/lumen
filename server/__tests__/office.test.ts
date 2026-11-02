/** DOCX/PPTX text extraction (server/office.ts). Fixtures are real zips built with fflate. */
import { describe, expect, it } from 'vitest';
import { zipSync, strToU8 } from 'fflate';
import { extractDocxPages, extractPptxPages } from '../office.ts';

const docx = (documentXml: string) => zipSync({ 'word/document.xml': strToU8(documentXml), '[Content_Types].xml': strToU8('<Types/>') });
const pptx = (slides: Record<string, string>) => {
  const files: Record<string, Uint8Array> = { '[Content_Types].xml': strToU8('<Types/>') };
  for (const [n, xml] of Object.entries(slides)) files[`ppt/slides/${n}`] = strToU8(xml);
  return zipSync(files);
};

const wp = (...runs: string[]) => `<w:p>${runs.map((r) => `<w:r><w:t xml:space="preserve">${r}</w:t></w:r>`).join('')}</w:p>`;
const ap = (...runs: string[]) => `<a:p>${runs.map((r) => `<a:r><a:t>${r}</a:t></a:r>`).join('')}</a:p>`;

describe('extractDocxPages', () => {
  it('joins runs within a paragraph and splits on rendered page breaks', () => {
    const xml = `<w:document><w:body>${wp('Mito', 'chondria make ATP.')}<w:p><w:r><w:lastRenderedPageBreak/><w:t>Second page text.</w:t></w:r></w:p></w:body></w:document>`;
    const pages = extractDocxPages(docx(xml));
    expect(pages).toHaveLength(2);
    expect(pages[0]).toBe('Mitochondria make ATP.');
    expect(pages[1]).toBe('Second page text.');
  });

  it('decodes XML entities, including numeric ones', () => {
    const pages = extractDocxPages(docx(`<w:document><w:body>${wp('Fish &amp; chips &#8212; &#x2192; done &lt;ok&gt;')}</w:body></w:document>`));
    expect(pages[0]).toBe('Fish & chips — → done <ok>');
  });

  it('chunks long break-free documents instead of returning one giant page', () => {
    const para = wp('x'.repeat(200));
    const pages = extractDocxPages(docx(`<w:document><w:body>${para.repeat(40)}</w:body></w:document>`));
    expect(pages.length).toBeGreaterThan(1);
    expect(Math.max(...pages.map((p) => p.length))).toBeLessThanOrEqual(3300);
  });

  it('rejects zips without a document body and non-zip bytes', () => {
    expect(() => extractDocxPages(zipSync({ 'nope.txt': strToU8('hi') }))).toThrow(/valid \.docx/);
    expect(() => extractDocxPages(strToU8('not a zip at all'))).toThrow(/valid \.docx/);
    expect(() => extractDocxPages(docx('<w:document><w:body><w:p/></w:body></w:document>'))).toThrow(/No readable text/);
  });
});

describe('extractPptxPages', () => {
  it('returns one page per slide in numeric order (slide10 after slide2)', () => {
    const pages = extractPptxPages(
      pptx({
        'slide10.xml': `<p:sld>${ap('Tenth')}</p:sld>`,
        'slide1.xml': `<p:sld>${ap('Photosynthesis') + ap('Light reactions first.')}</p:sld>`,
        'slide2.xml': `<p:sld>${ap('Calvin cycle &amp; stroma')}</p:sld>`,
      }),
    );
    expect(pages).toHaveLength(3);
    expect(pages[1]).toBe('Calvin cycle & stroma');
    expect(pages[2]).toBe('Tenth');
  });

  it('keeps empty slides as empty pages so slide numbers stay aligned', () => {
    const pages = extractPptxPages(pptx({ 'slide1.xml': '<p:sld></p:sld>', 'slide2.xml': `<p:sld>${ap('Only slide two speaks')}</p:sld>` }));
    expect(pages).toHaveLength(2);
    expect(pages[0]).toBe('');
    expect(pages[1]).toBe('Only slide two speaks');
  });

  it('rejects decks with no slides or no text', () => {
    expect(() => extractPptxPages(pptx({}))).toThrow(/valid \.pptx/);
    expect(() => extractPptxPages(strToU8('junk'))).toThrow(/valid \.pptx/);
    expect(() => extractPptxPages(pptx({ 'slide1.xml': '<p:sld></p:sld>' }))).toThrow(/No readable text/);
  });
});
