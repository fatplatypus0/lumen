// @vitest-environment node
/**
 * Anki import: schema-11 round trips through our own exporter, handcrafted cloze and
 * suspended cards, scheduling carry-over, dedup, and the error surface for bad files.
 */
import { afterEach, describe, expect, it } from 'vitest';
import Database from 'better-sqlite3';
import { strToU8, zipSync } from 'fflate';
import { db } from '../db.ts';
import { buildApkg, toAnkiHtml } from '../anki.ts';
import { clozeCards, importApkg } from '../ankiImport.ts';
import { HttpError } from '../pdf.ts';

const DAY_MS = 86_400_000;
const CRT = Math.floor(Date.now() / 1000) - (30 * DAY_MS) / 1000; // collection created 30 days ago

interface MiniCard {
  flds: string;
  type?: number;
  queue?: number;
  due?: number;
  ivl?: number;
  reps?: number;
}

/** Minimal schema-11 collection with just the tables the importer reads. */
function makeApkg(cards: MiniCard[], crt = CRT): Uint8Array {
  const col = new Database(':memory:');
  col.exec(`
    CREATE TABLE col (id integer primary key, crt integer not null, mod integer not null, scm integer not null, ver integer not null, dty integer not null, usn integer not null, ls integer not null, conf text not null, models text not null, decks text not null, dconf text not null, tags text not null);
    CREATE TABLE notes (id integer primary key, guid text not null, mid integer not null, mod integer not null, usn integer not null, tags text not null, flds text not null, sfld integer not null, csum integer not null, flags integer not null, data text not null);
    CREATE TABLE cards (id integer primary key, nid integer not null, did integer not null, ord integer not null, mod integer not null, usn integer not null, type integer not null, queue integer not null, due integer not null, ivl integer not null, factor integer not null, reps integer not null, lapses integer not null, left integer not null, odue integer not null, odid integer not null, flags integer not null, data text not null);
  `);
  const now = Math.floor(Date.now() / 1000);
  col.prepare("INSERT INTO col VALUES (1,?,?,?,11,0,0,?,'{}','{}','{}','{}','{}')").run(crt, now, now, now);
  const insN = col.prepare("INSERT INTO notes VALUES (?,'g',1,?,-1,'',?,0,0,0,'')");
  const insC = col.prepare("INSERT INTO cards VALUES (?, ?, 1, 0, ?, -1, ?, ?, ?, ?, 2500, ?, 0, 0, 0, 0, 0, '')");
  cards.forEach((c, i) => {
    const nid = 100 + i;
    insN.run(nid, now, c.flds);
    insC.run(200 + i, nid, now, c.type ?? 0, c.queue ?? 0, c.due ?? i + 1, c.ivl ?? 0, c.reps ?? 0);
  });
  const bytes = Buffer.from(zipSync({ 'collection.anki2': new Uint8Array(col.serialize()), media: strToU8('{}') }, { level: 6 }));
  col.close();
  return new Uint8Array(bytes);
}

function newDeck(title: string): number {
  return Number(db.prepare('INSERT INTO decks(title) VALUES (?)').run(title).lastInsertRowid);
}

afterEach(() => {
  db.prepare('DELETE FROM cards').run();
  db.prepare('DELETE FROM questions').run();
  db.prepare('DELETE FROM concepts').run();
  db.prepare('DELETE FROM materials').run();
  db.prepare('DELETE FROM decks').run();
});

describe('clozeCards', () => {
  it('makes one card per ordinal: front blanks it, back reveals all', () => {
    const cards = clozeCards('The {{c1::mitochondria}} makes {{c2::ATP}} in the cell.');
    expect(cards).toHaveLength(2);
    // card 1 blanks mitochondria but reveals ATP, and vice versa — Anki's per-ordinal view
    expect(cards[0].front).toContain('____');
    expect(cards[0].front).not.toContain('mitochondria');
    expect(cards[0].front).toContain('ATP');
    expect(cards[0].back).toContain('mitochondria');
    expect(cards[1].front).toContain('____');
    expect(cards[1].front).not.toContain('ATP');
    expect(cards[1].front).toContain('mitochondria');
    expect(cards[1].back).toContain('ATP');
  });

  it('keeps hints on the blanked side', () => {
    const [c] = clozeCards('Organelle: {{c1::ribosome::protein}}');
    expect(c.front).toContain('protein');
    expect(c.back).toContain('ribosome (protein)');
  });

  it('returns nothing for plain text', () => {
    expect(clozeCards('Just a normal card')).toEqual([]);
  });
});

describe('importApkg', () => {
  it('round-trips a deck through our own exporter with scheduling preserved', () => {
    const src = newDeck('Source');
    const dayStart = new Date();
    dayStart.setHours(4, 0, 0, 0); // Anki's day boundary, same as buildApkg's col.crt
    const dueIn5 = new Date(dayStart.getTime() + 5 * DAY_MS + 12 * 3600 * 1000).toISOString();
    db.prepare('INSERT INTO cards(deck_id, front, back, due, state, stability, reps) VALUES (?,?,?,?,2,5,3)').run(src, 'What is ATP?', 'Energy currency', dueIn5);
    db.prepare('INSERT INTO cards(deck_id, front, back, due, state, stability, reps) VALUES (?,?,?,?,0,0,0)').run(src, 'Fresh card', 'Brand new', null);

    const apkg = buildApkg(src);
    const target = newDeck('Target');
    const r = importApkg(target, new Uint8Array(apkg.bytes));

    expect(r.imported).toBe(2);
    const rows = db.prepare('SELECT front, back, state, stability, reps, due FROM cards WHERE deck_id = ? ORDER BY front').all(target) as {
      front: string;
      back: string;
      state: number;
      stability: number;
      reps: number;
      due: string | null;
    }[];
    expect(rows).toHaveLength(2);
    const review = rows.find((x) => x.front === toAnkiHtml('What is ATP?'))!;
    expect(review.state).toBe(2);
    expect(review.stability).toBe(5);
    expect(review.reps).toBe(3);
    // due day round-trips to the same calendar day
    expect(review.due!.slice(0, 10)).toBe(dueIn5.slice(0, 10));
    const fresh = rows.find((x) => x.front === toAnkiHtml('Fresh card'))!;
    expect(fresh.state).toBe(0);
    expect(fresh.due).toBeNull();
  });

  it('skips duplicates on a second import of the same file', () => {
    const src = newDeck('Source');
    db.prepare('INSERT INTO cards(deck_id, front, back, state) VALUES (?,?,?,0)').run(src, 'Q', 'A');
    const bytes = new Uint8Array(buildApkg(src).bytes);
    const target = newDeck('Target');
    expect(importApkg(target, bytes)).toEqual({ imported: 1, skipped: 0 });
    expect(() => importApkg(target, bytes)).toThrow(HttpError); // everything already there
    expect((db.prepare('SELECT COUNT(*) AS n FROM cards WHERE deck_id = ?').get(target) as { n: number }).n).toBe(1);
  });

  it('imports cloze notes as one card per blank and skips suspended cards', () => {
    const apkg = makeApkg([
      { flds: 'Cells have {{c1::mitochondria}} and {{c2::ribosomes}}.', type: 1, queue: 0, due: 1 },
      { flds: 'Suspended\u001fshould not appear', type: 0, queue: -1, due: 1 },
      { flds: 'Plain\u001fanswer side', type: 0, queue: 0, due: 1 },
    ]);
    const deck = newDeck('Cloze');
    const r = importApkg(deck, apkg);
    expect(r.imported).toBe(3); // two cloze cards + one plain
    expect(r.skipped).toBe(1); // suspended
    const fronts = (db.prepare('SELECT front FROM cards WHERE deck_id = ?').all(deck) as { front: string }[]).map((x) => x.front);
    expect(fronts.some((f) => f.includes('____') && f.includes('ribosomes'))).toBe(true);
    expect(fronts.some((f) => f.includes('Plain'))).toBe(true);
    expect(fronts.some((f) => f.includes('Suspended'))).toBe(false);
  });

  it('carries learning (timestamp) and review (day-ordinal) dues across', () => {
    const learnAt = Math.floor(Date.now() / 1000) + 600; // learning step in 10 minutes
    const apkg = makeApkg([
      { flds: 'Learning card\u001fx', type: 1, queue: 1, due: learnAt },
      { flds: 'Review card\u001fx', type: 2, queue: 2, due: 35, ivl: 10, reps: 4 },
    ]);
    const deck = newDeck('Sched');
    importApkg(deck, apkg);
    const rows = db.prepare('SELECT front, state, due, stability, reps FROM cards WHERE deck_id = ? ORDER BY id').all(deck) as {
      front: string;
      state: number;
      due: string | null;
      stability: number;
      reps: number;
    }[];
    expect(rows[0].state).toBe(1);
    expect(Math.abs(Date.parse(rows[0].due!) - learnAt * 1000)).toBeLessThan(2000);
    expect(rows[1].state).toBe(2);
    expect(rows[1].stability).toBe(10);
    expect(rows[1].reps).toBe(4);
    const expectedDay = new Date((CRT + 35 * 86_400) * 1000).toISOString().slice(0, 10);
    expect(rows[1].due!.slice(0, 10)).toBe(expectedDay);
  });

  it('rejects garbage, zips without a collection, and empty collections', () => {
    const deck = newDeck('Errors');
    expect(() => importApkg(deck, new Uint8Array([1, 2, 3, 4]))).toThrow(/readable \.apkg/);
    const noCol = new Uint8Array(zipSync({ 'readme.txt': strToU8('hi') }));
    expect(() => importApkg(deck, noCol)).toThrow(/collection/);
    expect(() => importApkg(deck, makeApkg([]))).toThrow(/no cards/);
  });
});
