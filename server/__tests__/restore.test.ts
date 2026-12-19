/** Restoring a lost original PDF onto an existing source (server/store.ts). */
import { readFileSync } from 'node:fs';
import { PDFDocument } from 'pdf-lib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../db.ts';
import { deleteFile } from '../files.ts';
import { restoreMaterialFile } from '../store.ts';
import { pdfPageCount } from '../pdf.ts';

let deckId: number;
let matId: number;
let textMatId: number;
let sample: Uint8Array;
let samplePages: number;
let createdKey: string | null = null;

beforeAll(async () => {
  deckId = Number(db.prepare("INSERT INTO decks(title) VALUES ('Restore deck')").run().lastInsertRowid);
  sample = new Uint8Array(readFileSync(new URL('../../samples/sample-cell-biology.pdf', import.meta.url)));
  samplePages = await pdfPageCount(sample);
  matId = Number(
    db.prepare("INSERT INTO materials(deck_id, kind, name, file_name, page_count, status) VALUES (?, 'pdf', 'Lost.pdf', 'bare-old-name.pdf', ?, 'ready')").run(deckId, samplePages).lastInsertRowid,
  );
  textMatId = Number(db.prepare("INSERT INTO materials(deck_id, kind, name, page_count, status) VALUES (?, 'text', 'Notes', 1, 'ready')").run(deckId).lastInsertRowid);
});

afterAll(async () => {
  if (createdKey) await deleteFile(createdKey).catch(() => undefined);
  db.prepare('DELETE FROM decks WHERE id = ?').run(deckId);
});

describe('restoreMaterialFile', () => {
  it('points the material at the restored file with the same page count', async () => {
    createdKey = await restoreMaterialFile(matId, sample);
    const row = db.prepare('SELECT file_name FROM materials WHERE id = ?').get(matId) as { file_name: string };
    expect(row.file_name).toBe(createdKey);
    expect(createdKey).toMatch(/^[0-9a-f-]{36}\.pdf$/);
  });

  it('rejects a PDF with a different page count', async () => {
    const doc = await PDFDocument.create();
    doc.addPage();
    const wrong = await doc.save();
    await expect(restoreMaterialFile(matId, wrong)).rejects.toThrow(/pages, but this source was made from/);
  });

  it('rejects non-PDF files and non-PDF sources', async () => {
    await expect(restoreMaterialFile(matId, new TextEncoder().encode('not a pdf'))).rejects.toThrow(/could not be read as a PDF/);
    await expect(restoreMaterialFile(textMatId, sample)).rejects.toThrow(/Only PDF sources/);
  });
});
