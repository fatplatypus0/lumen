import { PDFDocument } from 'pdf-lib';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
// The legacy build of pdf.js runs in Node without browser APIs.
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';

const require = createRequire(import.meta.url);
pdfjs.GlobalWorkerOptions.workerSrc = pathToFileURL(require.resolve('pdfjs-dist/legacy/build/pdf.worker.mjs')).href;

/** Extract plain text for each page (index 0 = page 1). */
export async function extractPdfPages(data: Uint8Array): Promise<string[]> {
  const task = pdfjs.getDocument({
    data: new Uint8Array(data),
    useSystemFonts: true,
    disableFontFace: true,
    isEvalSupported: false,
    verbosity: 0,
  });
  const doc = await task.promise;
  const pages: string[] = [];
  try {
    for (let i = 1; i <= doc.numPages; i++) {
      const page = await doc.getPage(i);
      const content = await page.getTextContent();
      let text = '';
      for (const item of content.items as Array<{ str?: string; hasEOL?: boolean }>) {
        if (typeof item.str !== 'string') continue;
        text += item.str;
        if (item.hasEOL) text += '\n';
        else if (item.str && !item.str.endsWith(' ')) text += ' ';
      }
      pages.push(normalizePageText(text));
      page.cleanup();
    }
  } finally {
    await doc.destroy();
  }
  return pages;
}

function normalizePageText(t: string): string {
  return t
    .replace(/\u00ad/g, '')
    .replace(/(\w)-\n(\w)/g, '$1$2') // join hyphenated line breaks
    .replace(/[ \t]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export async function pdfPageCount(data: Uint8Array): Promise<number> {
  const doc = await PDFDocument.load(data, { ignoreEncryption: true, updateMetadata: false });
  return doc.getPageCount();
}

/** Create a new PDF containing only pages [from, to] (1-based, inclusive). */
export async function cutPdf(data: Uint8Array, from: number, to: number): Promise<{ bytes: Uint8Array; pageCount: number }> {
  const src = await PDFDocument.load(data, { ignoreEncryption: true, updateMetadata: false });
  const total = src.getPageCount();
  if (!Number.isInteger(from) || !Number.isInteger(to) || from < 1 || to < from || to > total) {
    throw new HttpError(400, `Invalid page range ${from}–${to}. This PDF has ${total} pages.`);
  }
  const out = await PDFDocument.create();
  const indices = Array.from({ length: to - from + 1 }, (_, i) => from - 1 + i);
  const copied = await out.copyPages(src, indices);
  copied.forEach((p) => out.addPage(p));
  out.setTitle(`${src.getTitle() ?? 'Document'} (pages ${from}-${to})`);
  out.setProducer('Lumen');
  const bytes = await out.save();
  return { bytes, pageCount: copied.length };
}

export class HttpError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}
