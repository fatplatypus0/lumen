/**
 * Anki export: build a .apkg for a deck's flashcards.
 *
 * A .apkg is a zip holding `collection.anki2` — an SQLite database in Anki's schema 11 —
 * plus a `media` manifest. The database is assembled in memory (better-sqlite3 `:memory:`
 * + serialize()), so this works the same locally and on serverless.
 *
 * Scheduling carries over approximately: learning state maps to a review card whose
 * interval comes from the FSRS stability, so Anki continues roughly where Lumen left off
 * instead of resetting everything to new.
 */
import Database from 'better-sqlite3';
import crypto from 'node:crypto';
import { zipSync, strToU8 } from 'fflate';
import { db } from './db.ts';
import { HttpError } from './pdf.ts';

interface ExportCard {
  front: string;
  back: string;
  due: string | null;
  state: number;
  stability: number;
  reps: number;
}

const DAY_MS = 86400000;

const SCHEMA = `
CREATE TABLE col (id integer primary key, crt integer not null, mod integer not null, scm integer not null, ver integer not null, dty integer not null, usn integer not null, ls integer not null, conf text not null, models text not null, decks text not null, dconf text not null, tags text not null);
CREATE TABLE notes (id integer primary key, guid text not null, mid integer not null, mod integer not null, usn integer not null, tags text not null, flds text not null, sfld integer not null, csum integer not null, flags integer not null, data text not null);
CREATE TABLE cards (id integer primary key, nid integer not null, did integer not null, ord integer not null, mod integer not null, usn integer not null, type integer not null, queue integer not null, due integer not null, ivl integer not null, factor integer not null, reps integer not null, lapses integer not null, left integer not null, odue integer not null, odid integer not null, flags integer not null, data text not null);
CREATE TABLE revlog (id integer primary key, cid integer not null, usn integer not null, ease integer not null, ivl integer not null, lastIvl integer not null, factor integer not null, time integer not null, type integer not null);
CREATE TABLE graves (usn integer not null, oid integer not null, type integer not null);
CREATE INDEX ix_notes_usn on notes (usn);
CREATE INDEX ix_cards_usn on cards (usn);
CREATE INDEX ix_revlog_usn on revlog (usn);
CREATE INDEX ix_cards_nid on cards (nid);
CREATE INDEX ix_cards_sched on cards (did, queue, due);
CREATE INDEX ix_revlog_cid on revlog (cid);
CREATE INDEX ix_notes_csum on notes (csum);
`;

const escapeHtml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** Lumen card text → Anki note HTML: escape, then turn $…$ / $$…$$ into MathJax \(…\) / \[…\].
 *  Escaping first is correct: the HTML parser decodes entities before MathJax reads the text. */
export function toAnkiHtml(text: string): string {
  const esc = escapeHtml(text.trim());
  return esc
    .replace(/\$\$([\s\S]+?)\$\$/g, (_, tex: string) => `\\[${tex}\\]`)
    .replace(/\$([^$\n]+?)\$/g, (_, tex: string) => `\\(${tex}\\)`)
    .replace(/\n/g, '<br>');
}

/** Field checksum Anki uses for duplicate detection: first 8 hex digits of sha1(first field, tags stripped). */
export function fieldChecksum(front: string): number {
  const stripped = front.replace(/<[^>]+>/g, '');
  return parseInt(crypto.createHash('sha1').update(stripped).digest('hex').slice(0, 8), 16);
}

const CSS = '.card { font-family: arial; font-size: 20px; text-align: center; color: black; background-color: white; }';

export function buildApkg(deckId: number): { fileName: string; bytes: Buffer } {
  const deck = db.prepare('SELECT id, title FROM decks WHERE id = ?').get(deckId) as { id: number; title: string } | undefined;
  if (!deck) throw new HttpError(404, 'Deck not found');
  const cards = db.prepare('SELECT front, back, due, state, stability, reps FROM cards WHERE deck_id = ? AND enabled = 1 ORDER BY id').all(deckId) as ExportCard[];
  if (!cards.length) throw new HttpError(400, 'This deck has no flashcards to export yet.');

  const now = Date.now();
  const nowSec = Math.floor(now / 1000);
  const crt = Math.floor(new Date(new Date(now).setHours(4, 0, 0, 0)).getTime() / 1000); // Anki's day starts at 4am
  const mid = now; // model id
  const did = now + 1; // deck id

  const model = {
    id: mid,
    name: 'Lumen Basic',
    type: 0,
    mod: nowSec,
    usn: -1,
    sortf: 0,
    did,
    tmpls: [{ name: 'Card 1', ord: 0, qfmt: '{{Front}}', afmt: '{{FrontSide}}<hr id=answer>{{Back}}', did: null, bqfmt: '', bafmt: '' }],
    flds: [
      { name: 'Front', ord: 0, sticky: false, rtl: false, font: 'Arial', size: 20, media: [] },
      { name: 'Back', ord: 1, sticky: false, rtl: false, font: 'Arial', size: 20, media: [] },
    ],
    css: CSS,
    latexPre:
      '\\documentclass[12pt]{article}\n\\special{papersize=3in,5in}\n\\usepackage[utf8]{inputenc}\n\\usepackage{amssymb,amsmath}\n\\pagestyle{empty}\n\\setlength{\\parindent}{0in}\n\\begin{document}\n',
    latexPost: '\\end{document}',
    latexsvg: false,
    req: [[0, 'any', [0]]],
  };
  const deckJson = (id: number, name: string) => ({
    id,
    name,
    mod: nowSec,
    usn: -1,
    lrnToday: [0, 0],
    revToday: [0, 0],
    newToday: [0, 0],
    timeToday: [0, 0],
    collapsed: false,
    browserCollapsed: false,
    desc: '',
    dyn: 0,
    conf: 1,
    extendNew: 10,
    extendRev: 50,
  });
  const conf = {
    nextPos: 1,
    estTimes: true,
    activeDecks: [did],
    sortType: 'noteFld',
    timeLim: 0,
    sortBackwards: false,
    addToCur: true,
    curDeck: did,
    newBury: true,
    newSpread: 0,
    dueCounts: true,
    curModel: String(mid),
    collapseTime: 1200,
  };
  const dconf = {
    1: {
      id: 1,
      name: 'Default',
      replayq: true,
      lapse: { delays: [10], leechAction: 0, leechFails: 8, minInt: 1, mult: 0 },
      rev: { bury: false, ease4: 1.3, fuzz: 0.05, ivlFct: 1, maxIvl: 36500, perDay: 200, hardFactor: 1.2 },
      new: { bury: false, delays: [1, 10], initialFactor: 2500, ints: [1, 4, 0], order: 1, perDay: 20 },
      timer: 0,
      maxTaken: 60,
      autoplay: true,
      mod: 0,
      usn: -1,
    },
  };

  const col = new Database(':memory:');
  try {
    col.exec(SCHEMA);
    col
      .prepare('INSERT INTO col VALUES (1, ?, ?, ?, 11, 0, 0, 0, ?, ?, ?, ?, ?)')
      .run(crt, now, now, JSON.stringify(conf), JSON.stringify({ [mid]: model }), JSON.stringify({ 1: deckJson(1, 'Default'), [did]: deckJson(did, deck.title) }), JSON.stringify(dconf), '{}');

    const insNote = col.prepare('INSERT INTO notes VALUES (?,?,?,?,-1,?,?,?,?,0,?)');
    const insCard = col.prepare('INSERT INTO cards VALUES (?,?,?,0,?,-1,?,?,?,?,?,?,0,0,0,0,0,?)');
    let newPos = 0;
    cards.forEach((c, i) => {
      const front = toAnkiHtml(c.front);
      const back = toAnkiHtml(c.back);
      const nid = now + i * 2;
      const cid = now + i * 2 + 1;
      const guid = crypto.randomBytes(9).toString('base64');
      insNote.run(nid, guid, mid, nowSec, '', `${front}\u001f${back}`, front, fieldChecksum(front), '');
      if (c.state === 0 || !c.due) {
        insCard.run(cid, nid, did, nowSec, 0, 0, ++newPos, 0, 0, 0, '');
      } else {
        // Learned card: a review card due on the right day, interval from FSRS stability.
        const dueDay = Math.max(0, Math.floor((Date.parse(c.due) - crt * 1000) / DAY_MS)); // floor: the anki day-ordinal (4am boundary); round would drift +1 day after 16:00
        const ivl = Math.max(1, Math.round(c.stability || 1));
        insCard.run(cid, nid, did, nowSec, 2, 2, dueDay, ivl, 2500, Math.max(1, c.reps), '');
      }
    });

    const bytes = Buffer.from(zipSync({ 'collection.anki2': new Uint8Array(col.serialize()), media: strToU8('{}') }, { level: 6 }));
    const safe = deck.title.replace(/[^\p{L}\p{N} _-]+/gu, '').trim() || 'lumen-deck';
    return { fileName: `${safe}.apkg`, bytes };
  } finally {
    col.close();
  }
}
