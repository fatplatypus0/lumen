/**
 * Text extraction for Office files. DOCX and PPTX are zip archives of XML; the text lives in
 * well-known parts (word/document.xml, ppt/slides/slideN.xml) as runs of <w:t>/<a:t> elements.
 * A full XML parser buys nothing here — the runs are plain character data — so extraction is
 * a tag strip with entity decoding, which also survives files written by non-Microsoft tools.
 */
import { unzip, strFromU8 } from 'fflate';

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const decodeEntities = (s: string) =>
  s.replace(/&(#x?[0-9a-fA-F]+|[a-z]+);/g, (whole, body: string) => {
    if (body[0] !== '#') return ENTITIES[body] ?? whole;
    const code = body[1] === 'x' || body[1] === 'X' ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
    return Number.isFinite(code) ? String.fromCodePoint(code) : whole;
  });

/** Collect the text of every <tag>…</tag> run, joining runs within a paragraph element. */
function runsToText(xml: string, runTag: string, paraTag: string): string {
  const paras = xml.split(new RegExp(`</${paraTag}>`));
  const runRe = new RegExp(`<${runTag}(?:\\s[^>]*)?>([^<]*)</${runTag}>`, 'g');
  const out: string[] = [];
  for (const p of paras) {
    const parts: string[] = [];
    for (let m = runRe.exec(p); m; m = runRe.exec(p)) parts.push(decodeEntities(m[1]));
    const line = parts.join('').trim();
    if (line) out.push(line);
  }
  return out.join('\n');
}

/** Same ~3,000-character chunking as pasted text, so page citations stay usable. */
function chunkText(text: string): string[] {
  const paras = text.replace(/\r/g, '').split(/\n+/);
  const pages: string[] = [];
  let cur = '';
  for (const p of paras) {
    if (cur.length + p.length > 3000 && cur) {
      pages.push(cur.trim());
      cur = '';
    }
    cur += p + '\n';
  }
  if (cur.trim()) pages.push(cur.trim());
  return pages.length ? pages : [text.trim()];
}

/**
 * Async, filtered unzip. `unzipSync` inflated the whole archive on the main thread —
 * ~0.5 s per pass and two passes per file — freezing the event loop long enough that a
 * concurrently arriving upload sat unread at "Uploading… 0%". fflate's async `unzip`
 * only inflates the entries `keep` accepts and yields between chunks, so a 20 MB slide
 * deck no longer blocks the server.
 */
function openZipAsync(bytes: Uint8Array, what: string, keep: (name: string) => boolean): Promise<Record<string, Uint8Array>> {
  return new Promise((resolve, reject) => {
    const fail = () => reject(new Error(`This doesn’t look like a valid ${what} file.`));
    try {
      unzip(bytes, { filter: (f) => keep(f.name) }, (err, data) => (err ? fail() : resolve(data)));
    } catch {
      fail();
    }
  });
}

/** Word document → "pages". Word marks where it last rendered page breaks; when those exist
 *  (any file saved by Word) they give real page numbers, otherwise text is chunked. */
export async function extractDocxPages(bytes: Uint8Array): Promise<string[]> {
  const zip = await openZipAsync(bytes, '.docx', (name) => name === 'word/document.xml');
  const doc = zip['word/document.xml'];
  if (!doc) throw new Error('This doesn’t look like a valid .docx file (no document body).');
  const xml = strFromU8(doc);
  const segments = xml.split(/<w:lastRenderedPageBreak\s*\/>/);
  const pages = (segments.length > 1 ? segments : [xml]).map((seg) => runsToText(seg, 'w:t', 'w:p')).filter((t) => t.length > 0);
  if (!pages.length) throw new Error('No readable text found in this Word document.');
  return segments.length > 1 ? pages : chunkText(pages.join('\n'));
}

const IMAGE_RE = /\.(png|jpe?g|gif|bmp|tiff?|webp)$/i;

/**
 * Pictures embedded in an Office file (`word/media/…` or `ppt/media/…`): scanned pages,
 * diagrams and charts. Returned in natural order (image2 before image10) so page
 * citations stay stable.
 */
export async function extractOfficeImages(bytes: Uint8Array, kind: 'docx' | 'pptx'): Promise<{ name: string; data: Uint8Array }[]> {
  const prefix = kind === 'docx' ? 'word/media/' : 'ppt/media/';
  const zip = await openZipAsync(bytes, kind === 'docx' ? '.docx' : '.pptx', (name) => name.startsWith(prefix) && IMAGE_RE.test(name));
  return Object.entries(zip)
    .filter(([name, data]) => name.startsWith(prefix) && IMAGE_RE.test(name) && data.length > 0)
    .sort((a, b) => a[0].localeCompare(b[0], undefined, { numeric: true }))
    .map(([name, data]) => ({ name, data }));
}

/** Presentation → one "page" per slide (slide numbers match what the student sees). */
export async function extractPptxPages(bytes: Uint8Array): Promise<string[]> {
  const zip = await openZipAsync(bytes, '.pptx', (name) => /^ppt\/slides\/slide\d+\.xml$/.test(name));
  const slides = Object.keys(zip)
    .map((name) => ({ name, no: /^ppt\/slides\/slide(\d+)\.xml$/.exec(name)?.[1] }))
    .filter((s): s is { name: string; no: string } => s.no !== undefined)
    .sort((a, b) => Number(a.no) - Number(b.no));
  if (!slides.length) throw new Error('This doesn’t look like a valid .pptx file (no slides).');
  const pages = slides.map((s) => runsToText(strFromU8(zip[s.name]), 'a:t', 'a:p'));
  if (!pages.some((p) => p.trim().length > 0)) throw new Error('No readable text found in this presentation.');
  return pages;
}
