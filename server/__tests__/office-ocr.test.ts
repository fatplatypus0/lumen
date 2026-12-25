// @vitest-environment node
/**
 * Scanned Office files: a DOCX/PPTX whose content lives in pictures (no text runs at all,
 * or text plus scanned diagrams) must still become studyable — the embedded images go
 * through Tesseract and land as extra pages, feeding the usual question generation.
 */
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { strToU8, zipSync } from 'fflate';
import { FILE_DIR, db } from '../db.ts';
import { enqueueMaterial } from '../ingest.ts';
import { extractDocxPages, extractOfficeImages } from '../office.ts';
import { shutdownOcr } from '../ocr.ts';

const require = createRequire(import.meta.url);
const napi = require('@napi-rs/canvas') as typeof import('@napi-rs/canvas');
const FONT_TTF = path.join(process.cwd(), 'node_modules', '@expo-google-fonts', 'inter', '400Regular', 'Inter_400Regular.ttf');
napi.GlobalFonts.registerFromPath(FONT_TTF, 'sans-serif'); // harmless if already registered

/** A clean white PNG with big black text — what a scanned slide looks like to OCR.
 *  The canvas must be wide enough that no line is clipped: a cut-off word both breaks
 *  OCR matches and starves the offline question generator of full sentences. */
function textPng(lines: string[]): Uint8Array {
  const canvas = napi.createCanvas(1500, 40 + lines.length * 64);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = '#000000';
  ctx.font = '40px sans-serif';
  ctx.textBaseline = 'top';
  lines.forEach((line, i) => ctx.fillText(line, 24, 24 + i * 64));
  return new Uint8Array(canvas.toBuffer('image/png'));
}

/** Definition-shaped sentences ("X is Y") so the offline generator has real material.
 *  Trailing periods matter: the sentence splitter treats short punctuation-less lines
 *  as headings and would otherwise throw every line away. */
const SCANNED_LINES = [
  'MITOCHONDRIA IS THE POWERHOUSE OF THE CELL.',
  'GLYCOLYSIS IS THE FIRST STEP OF CELLULAR RESPIRATION.',
  'ATP IS THE ENERGY CURRENCY OF EVERY LIVING CELL.',
  'OXYGEN IS THE FINAL ELECTRON ACCEPTOR IN THE CHAIN.',
  'NADH IS AN ELECTRON CARRIER MADE IN THE KREBS CYCLE.',
  'ENZYMES ARE BIOLOGICAL CATALYSTS THAT SPEED UP REACTIONS.',
  'FERMENTATION IS AN ANAEROBIC PROCESS THAT REGENERATES NAD PLUS.',
  'THE PLASMA MEMBRANE IS SELECTIVELY PERMEABLE TO IONS.',
  'DNA IS THE GENETIC MATERIAL THAT STORES CELL INSTRUCTIONS.',
  'RIBOSOMES ARE THE SITES WHERE PROTEINS ARE SYNTHESIZED.',
];

const docx = (documentXml: string, images: Record<string, Uint8Array> = {}) => zipSync({ 'word/document.xml': strToU8(documentXml), ...images });

const pptx = (slideXml: string, images: Record<string, Uint8Array> = {}) => zipSync({ 'ppt/slides/slide1.xml': strToU8(slideXml), ...images });

const wDoc = (text: string) =>
  `<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:body></w:document>`;
const aSlide = (text: string) =>
  `<?xml version="1.0" encoding="UTF-8"?><p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"><p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>${text}</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>`;

async function settle(id: number, ms = 60_000): Promise<{ status: string; error: string | null }> {
  const started = Date.now();
  for (;;) {
    const row = db.prepare('SELECT status, error FROM materials WHERE id = ?').get(id) as { status: string; error: string | null };
    if (row.status === 'ready' || row.status === 'error') return row;
    if (Date.now() - started > ms) throw new Error(`material ${id} never settled (status=${row.status})`);
    await new Promise((r) => setTimeout(r, 100));
  }
}

const addMaterial = (kind: 'docx' | 'pptx', fileName: string, bytes: Uint8Array) => {
  const deckId = Number(db.prepare("INSERT INTO decks(title) VALUES ('OCR deck')").run().lastInsertRowid);
  fs.writeFileSync(path.join(FILE_DIR, fileName), bytes);
  const materialId = Number(db.prepare("INSERT INTO materials(deck_id, kind, name, file_name, study, status) VALUES (?,?,?,?,1,'pending')").run(deckId, kind, fileName, fileName).lastInsertRowid);
  return { deckId, materialId };
};

afterAll(async () => {
  await shutdownOcr(); // the shared Tesseract worker holds a thread open
});

afterEach(() => {
  for (const t of ['walk_progress', 'questions', 'cards', 'concepts', 'pages', 'materials', 'decks']) db.prepare(`DELETE FROM ${t}`).run();
});

describe('extractOfficeImages', () => {
  it('finds embedded pictures in natural order and ignores everything else', async () => {
    const png = textPng(['HI']);
    const zip = docx(wDoc('hello'), {
      'word/media/image10.png': png,
      'word/media/image2.png': png,
      'word/embeddings/spreadsheet.xml': strToU8('<x/>'),
      'docProps/thumbnail.jpeg': png, // outside word/media: not a content picture
    });
    const imgs = await extractOfficeImages(zip, 'docx');
    expect(imgs.map((i) => i.name)).toEqual(['word/media/image2.png', 'word/media/image10.png']); // numeric order
    expect(imgs[0].data.length).toBeGreaterThan(0);
    expect(await extractOfficeImages(pptx(aSlide('s'), { 'ppt/media/pic.jpeg': png }), 'pptx')).toHaveLength(1);
  });

  it('image-only DOCX has no text runs to extract (the OCR path takes over)', async () => {
    const zip = docx(wDoc(''), { 'word/media/image1.png': textPng(SCANNED_LINES) });
    await expect(extractDocxPages(zip)).rejects.toThrow(/No readable text/);
  });
});

describe('ingesting Office files with scanned pictures', () => {
  it('turns an image-only DOCX into ready pages of OCR text and generated questions', async () => {
    const { materialId } = addMaterial('docx', 'image-only.docx', docx(wDoc(''), { 'word/media/scan.png': textPng(SCANNED_LINES) }));
    enqueueMaterial(materialId, true);
    const row = await settle(materialId);
    expect(row.error).toBeNull();
    expect(row.status).toBe('ready');
    const pages = db.prepare('SELECT text FROM pages WHERE material_id = ? ORDER BY page_no').all(materialId) as { text: string }[];
    const all = pages.map((p) => p.text).join('\n');
    expect(all).toMatch(/MITOCHONDRI/i); // Tesseract read the scanned picture
    expect(all.length).toBeGreaterThan(200); // clears the ingest floor
    const questions = db.prepare("SELECT COUNT(*) AS n FROM questions WHERE material_id = ? AND status != 'savant'").get(materialId) as { n: number };
    expect(questions.n).toBeGreaterThan(0); // the usual generator ran on the OCR text
  }, 90_000);

  it('appends OCR text as an extra page when a DOCX already has a text layer', async () => {
    const { materialId } = addMaterial(
      'docx',
      'text-plus-image.docx',
      docx(wDoc('Photosynthesis converts light energy into chemical energy stored in glucose.'), { 'word/media/scan.png': textPng(SCANNED_LINES) }),
    );
    enqueueMaterial(materialId, true);
    const row = await settle(materialId);
    expect(row.status).toBe('ready');
    const pages = db.prepare('SELECT text FROM pages WHERE material_id = ? ORDER BY page_no').all(materialId) as { text: string }[];
    expect(pages.length).toBeGreaterThanOrEqual(2); // the paragraph page + the scanned picture page
    expect(pages[0].text).toContain('Photosynthesis');
    expect(pages.some((p) => /MITOCHONDRI/i.test(p.text))).toBe(true);
    const questions = db.prepare("SELECT COUNT(*) AS n FROM questions WHERE material_id = ? AND status != 'savant'").get(materialId) as { n: number };
    expect(questions.n).toBeGreaterThan(0);
  }, 90_000);

  it('reads an image-only PPTX the same way', async () => {
    const { materialId } = addMaterial('pptx', 'scanned.pptx', pptx(aSlide(''), { 'ppt/media/scan.png': textPng(SCANNED_LINES) }));
    enqueueMaterial(materialId, true);
    const row = await settle(materialId);
    expect(row.status).toBe('ready');
    const all = (db.prepare('SELECT text FROM pages WHERE material_id = ?').all(materialId) as { text: string }[]).map((p) => p.text).join('\n');
    expect(all).toMatch(/KREBS/i);
    const questions = db.prepare("SELECT COUNT(*) AS n FROM questions WHERE material_id = ? AND status != 'savant'").get(materialId) as { n: number };
    expect(questions.n).toBeGreaterThan(0);
  }, 90_000);
});
