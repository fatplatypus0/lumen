/**
 * Anki import: read a .apkg (zip → collection SQLite) and land its cards in a Lumen deck.
 *
 * Both supported schemas share the tables we read: schema 11 (collection.anki2) and
 * schema 18 (collection.anki21) differ only in `graves` — `col.crt`, `notes.flds` and
 * the `cards` scheduling columns are identical (verified against anki's
 * rslib/src/storage/upgrades/schema18_upgrade.sql), so one query serves both.
 *
 * Scheduling carries over approximately, mirroring the export direction in anki.ts:
 * new → New, learning/relearning → Learning/Relearning (due at Anki's timestamp),
 * review → Review on the same day, with the interval seeding FSRS stability.
 * Suspended cards (queue < 0) are skipped; duplicate front/back pairs are skipped.
 * Cloze notes become one card per cloze ordinal: front blanks the answer, back shows it.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import Database from 'better-sqlite3';
import os from 'node:os';
import path from 'node:path';
import { unzipSync } from 'fflate';
import { db } from './db.ts';
import { HttpError } from './pdf.ts';

const FIELD_SEP = '\u001f';
const CLOZE_RE = /\{\{c(\d+)::([\s\S]+?)(?:::([\s\S]+?))?\}\}/g;
const DAY_MS = 86_400_000;

interface RawCard {
  type: number;
  queue: number;
  due: number;
  ivl: number;
  reps: number;
  flds: string;
}

/** One card per cloze ordinal: the front blanks that ordinal, the back reveals everything. */
export function clozeCards(text: string): { front: string; back: string }[] {
  const ords = new Set<number>();
  for (const m of text.matchAll(CLOZE_RE)) ords.add(Number(m[1]));
  if (!ords.size) return [];
  const reveal = (s: string) => s.replace(CLOZE_RE, (_m, _n, inner: string, hint?: string) => (hint ? `${inner} (${hint})` : inner));
  const back = reveal(text).trim();
  return [...ords]
    .sort((a, b) => a - b)
    .map((ord) => ({
      // this ordinal is blanked; every other ordinal is shown, as Anki does
      front: text.replace(CLOZE_RE, (_m, n, inner: string, hint?: string) => (Number(n) === ord ? hint || '____' : hint ? `${inner} (${hint})` : inner)).trim(),
      back,
    }));
}

/** Anki due → ISO date: epoch seconds for learning steps, else day-ordinal since col.crt. */
function dueIso(due: number, crt: number): string {
  const ms = due > 1_000_000_000 ? due * 1000 : crt * 1000 + due * DAY_MS;
  return new Date(ms).toISOString();
}

function schedule(c: RawCard, crt: number): { state: number; due: string | null; stability: number; reps: number } {
  if (c.type === 0 && c.queue === 0) return { state: 0, due: null, stability: 0, reps: 0 };
  if (c.type === 1) return { state: 1, due: dueIso(c.due, crt), stability: 0.1, reps: c.reps };
  if (c.type === 3) return { state: 3, due: dueIso(c.due, crt), stability: 0.1, reps: c.reps };
  return { state: 2, due: dueIso(c.due, crt), stability: Math.max(1, c.ivl || 1), reps: c.reps };
}

export function importApkg(deckId: number, bytes: Uint8Array): { imported: number; skipped: number } {
  let zip: Record<string, Uint8Array>;
  try {
    zip = unzipSync(bytes);
  } catch {
    throw new HttpError(400, 'That file isn’t a readable .apkg archive.');
  }
  const entry = zip['collection.anki2'] ?? zip['collection.anki21'];
  if (!entry) throw new HttpError(400, 'That archive doesn’t contain an Anki collection (collection.anki2).');

  const tmp = path.join(os.tmpdir(), `lumen-apkg-${crypto.randomUUID()}.anki2`);
  fs.writeFileSync(tmp, Buffer.from(entry));
  let raw: RawCard[];
  let crt: number;
  try {
    const col = new Database(tmp, { readonly: true, fileMustExist: true });
    try {
      crt = (col.prepare('SELECT crt FROM col').get() as { crt: number }).crt;
      raw = col
        .prepare(
          `SELECT c.type AS type, c.queue AS queue, c.due AS due, c.ivl AS ivl, c.reps AS reps, n.flds AS flds
           FROM cards c JOIN notes n ON n.id = c.nid`,
        )
        .all() as RawCard[];
    } finally {
      col.close();
    }
  } catch (e) {
    if (e instanceof HttpError) throw e;
    throw new HttpError(400, 'The Anki collection inside this file couldn’t be read.');
  } finally {
    fs.rmSync(tmp, { force: true });
  }
  if (!raw.some((c) => c.queue >= 0)) throw new HttpError(400, 'This .apkg has no cards to import (suspended cards are skipped).');

  const existing = new Set((db.prepare('SELECT front, back FROM cards WHERE deck_id = ?').all(deckId) as { front: string; back: string }[]).map((c) => `${c.front}\u0000${c.back}`));
  const ins = db.prepare('INSERT INTO cards(deck_id, front, back, due, state, stability, reps) VALUES (?,?,?,?,?,?,?)');
  let imported = 0;
  let skipped = 0;
  const tx = db.transaction(() => {
    for (const c of raw) {
      if (c.queue < 0) {
        skipped++; // suspended / buried in Anki
        continue;
      }
      const fields = c.flds.split(FIELD_SEP);
      const first = (fields[0] ?? '').trim();
      if (!first) {
        skipped++;
        continue;
      }
      const pairs = /\{\{c\d+::/.test(first)
        ? clozeCards(first)
        : [
            {
              front: first,
              back:
                fields
                  .slice(1)
                  .map((f) => f.trim())
                  .filter(Boolean)
                  .join('<br>') || first,
            },
          ];
      const s = schedule(c, crt);
      for (const p of pairs) {
        const key = `${p.front}\u0000${p.back}`;
        if (!p.front || existing.has(key)) {
          skipped++;
          continue;
        }
        existing.add(key);
        ins.run(deckId, p.front, p.back, s.due, s.state, s.stability, s.reps);
        imported++;
      }
    }
  });
  tx();
  if (!imported) throw new HttpError(400, 'Every card in that file is already in this deck.');
  return { imported, skipped };
}
