/** Anki .apkg export (server/anki.ts): round-trips the zip and reopens collection.anki2. */
import Database from 'better-sqlite3';
import { beforeAll, describe, expect, it } from 'vitest';
import { unzipSync, strFromU8 } from 'fflate';
import { db } from '../db.ts';
import { buildApkg, fieldChecksum, toAnkiHtml } from '../anki.ts';

let deckId: number;

beforeAll(() => {
  deckId = Number(db.prepare("INSERT INTO decks(title) VALUES ('Anki Export: Bio/Chem?')").run().lastInsertRowid);
  const ins = db.prepare('INSERT INTO cards(deck_id, front, back, due, state, stability, reps, enabled) VALUES (?,?,?,?,?,?,?,?)');
  ins.run(deckId, 'What is osmosis?', 'Diffusion of water\nacross a membrane.', null, 0, 0, 0, 1); // new
  ins.run(deckId, 'Energy formula with $E = mc^2$ & more', 'Display: $$\\int x\\,dx$$', new Date(Date.now() + 5 * 86400000).toISOString(), 2, 12.4, 7, 1); // learned
  ins.run(deckId, 'Disabled card', 'Should not export', null, 0, 0, 0, 0); // excluded
});

function openExport() {
  const { fileName, bytes } = buildApkg(deckId);
  const files = unzipSync(new Uint8Array(bytes));
  const col = new Database(Buffer.from(files['collection.anki2']));
  return { fileName, files, col };
}

describe('buildApkg', () => {
  it('produces a zip with collection.anki2 + media and a sanitized file name', () => {
    const { fileName, files } = openExport();
    expect(fileName).toBe('Anki Export BioChem.apkg');
    expect(strFromU8(files['media'])).toBe('{}');
    expect(files['collection.anki2'].length).toBeGreaterThan(0);
  });

  it('writes a valid schema-11 collection with model and deck JSON', () => {
    const { col } = openExport();
    const colRow = col.prepare('SELECT * FROM col').get() as Record<string, unknown>;
    expect(colRow.ver).toBe(11);
    const models = JSON.parse(String(colRow.models)) as Record<string, { flds: { name: string }[] }>;
    expect(Object.values(models)[0].flds.map((f) => f.name)).toEqual(['Front', 'Back']);
    const decks = JSON.parse(String(colRow.decks)) as Record<string, { name: string }>;
    expect(Object.values(decks).map((d) => d.name)).toContain('Anki Export: Bio/Chem?');
  });

  it('exports enabled cards only, with HTML + MathJax conversion and correct checksums', () => {
    const { col } = openExport();
    const notes = col.prepare('SELECT * FROM notes ORDER BY id').all() as { flds: string; sfld: string; csum: number }[];
    expect(notes).toHaveLength(2);
    const [plain, math] = notes;
    expect(plain.flds).toBe('What is osmosis?\u001fDiffusion of water<br>across a membrane.');
    expect(plain.csum).toBe(fieldChecksum('What is osmosis?'));
    expect(math.flds).toContain('\\(E = mc^2\\)');
    expect(math.flds).toContain('&amp; more');
    expect(math.flds).toContain('\\[\\int x\\,dx\\]');
  });

  it('maps scheduling: new stays new, learned becomes a review card with FSRS-derived interval', () => {
    const { col } = openExport();
    const cards = col.prepare('SELECT * FROM cards ORDER BY id').all() as { type: number; queue: number; due: number; ivl: number; reps: number; factor: number }[];
    expect(cards).toHaveLength(2);
    expect([cards[0].type, cards[0].queue, cards[0].ivl]).toEqual([0, 0, 0]);
    expect([cards[1].type, cards[1].queue]).toEqual([2, 2]);
    expect(cards[1].ivl).toBe(12); // round(stability 12.4)
    expect(cards[1].due).toBeGreaterThanOrEqual(4); // ~5 days out, measured in Anki day numbers
    expect(cards[1].due).toBeLessThanOrEqual(6);
    expect(cards[1].reps).toBe(7);
    expect(cards[1].factor).toBe(2500);
  });

  it('refuses decks without exportable cards', () => {
    const empty = Number(db.prepare("INSERT INTO decks(title) VALUES ('No cards')").run().lastInsertRowid);
    expect(() => buildApkg(empty)).toThrow(/no flashcards/);
    expect(() => buildApkg(999999)).toThrow(/not found/i);
  });
});

describe('toAnkiHtml', () => {
  it('escapes HTML outside math and preserves TeX inside', () => {
    expect(toAnkiHtml('a < b & $x<y$')).toBe('a &lt; b &amp; \\(x&lt;y\\)');
    expect(toAnkiHtml('plain text')).toBe('plain text');
  });
});
