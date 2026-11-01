import { PDFDocument } from 'pdf-lib';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
// The legacy build of pdf.js runs in Node without browser APIs.
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';

const require = createRequire(import.meta.url);
pdfjs.GlobalWorkerOptions.workerSrc = pathToFileURL(require.resolve('pdfjs-dist/legacy/build/pdf.worker.mjs')).href;

/**
 * PDFs in the wild are frequently broken: truncated xref tables, bogus object streams,
 * "encrypted" files whose user password is empty, generators that violate the spec.
 * Everything here is therefore layered — pdf.js (which rebuilds damaged files) first,
 * pdf-lib as a repair/re-save pass, and a raw byte scan as the last resort — so a messy
 * file degrades to "best effort" instead of a hard failure.
 */

function openPdf(data: Uint8Array) {
  return pdfjs.getDocument({
    data: new Uint8Array(data),
    password: '', // files encrypted with only an owner password open fine
    useSystemFonts: true,
    disableFontFace: true,
    isEvalSupported: false,
    stopAtErrors: false, // keep going past broken objects
    verbosity: 0,
  }).promise;
}

/** Re-save through pdf-lib: normalizes the xref and strips ignorable encryption. */
async function repairPdf(data: Uint8Array): Promise<Uint8Array> {
  const doc = await PDFDocument.load(data, { ignoreEncryption: true, updateMetadata: false, throwOnInvalidObject: false });
  return doc.save();
}

/** Extract plain text for each page (index 0 = page 1). Unreadable pages become empty strings. */
export async function extractPdfPages(data: Uint8Array): Promise<string[]> {
  let doc: Awaited<ReturnType<typeof openPdf>>;
  try {
    doc = await openPdf(data);
  } catch {
    // pdf.js could not open it at all — try a pdf-lib repair pass, then retry once.
    try {
      doc = await openPdf(await repairPdf(data));
    } catch {
      throw new HttpError(400, 'This PDF could not be opened. It may be password-protected or badly damaged — try re-saving or printing it to a new PDF.');
    }
  }
  const pages: string[] = [];
  try {
    for (let i = 1; i <= doc.numPages; i++) {
      try {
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
      } catch {
        pages.push(''); // one broken page shouldn't sink the document
      }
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

/** Last-resort page count: scan the raw bytes for page objects (misses compressed object streams). */
export function scanPageCount(data: Uint8Array): number | null {
  const text = Buffer.from(data).toString('latin1');
  const n = (text.match(/\/Type\s*\/Page[^s]/g) ?? []).length;
  return n > 0 ? n : null;
}

/** Strict count (kept for callers that need a throw on failure). */
export async function pdfPageCount(data: Uint8Array): Promise<number> {
  const doc = await PDFDocument.load(data, { ignoreEncryption: true, updateMetadata: false, throwOnInvalidObject: false });
  return doc.getPageCount();
}

/** Count pages, trying every parser we have. Returns null instead of throwing when all fail. */
export async function safePdfPageCount(data: Uint8Array): Promise<number | null> {
  try {
    return await pdfPageCount(data);
  } catch {
    /* fall through */
  }
  try {
    const doc = await openPdf(data);
    const n = doc.numPages;
    await doc.destroy();
    return n;
  } catch {
    /* fall through */
  }
  return scanPageCount(data);
}

/** Create a new PDF containing only pages [from, to] (1-based, inclusive). */
export async function cutPdf(data: Uint8Array, from: number, to: number): Promise<{ bytes: Uint8Array; pageCount: number }> {
  let src: PDFDocument;
  try {
    src = await PDFDocument.load(data, { ignoreEncryption: true, updateMetadata: false, throwOnInvalidObject: false });
  } catch {
    throw new HttpError(400, 'This PDF is too damaged to cut pages from. The whole file can still be used.');
  }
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
