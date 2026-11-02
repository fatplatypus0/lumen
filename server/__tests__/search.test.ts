/** FTS5 full-text search (db.ts migration 5 + search.ts) and exam-day cram mode (study.ts). */
import { beforeAll, describe, expect, it } from 'vitest';
import { db, rebuildSearchIndex } from '../db.ts';
import { searchAll } from '../search.ts';
import { nextQuestion } from '../study.ts';

let deckId: number;
let materialId: number;
let cardId: number;

beforeAll(() => {
  deckId = Number(db.prepare("INSERT INTO decks(title) VALUES ('Search deck')").run().lastInsertRowid);
  materialId = Number(db.prepare("INSERT INTO materials(deck_id, kind, name, status) VALUES (?, 'pdf', 'Cell notes', 'ready')").run(deckId).lastInsertRowid);
  db.prepare('INSERT INTO pages(material_id, page_no, text) VALUES (?, 3, ?)').run(materialId, 'The xylophagous mitochondrion is the powerhouse of the cell.');
  cardId = Number(db.prepare("INSERT INTO cards(deck_id, front, back) VALUES (?, 'What is chemiosmosis?', 'Proton gradient drives ATP synthase.')").run(deckId).lastInsertRowid);
  db.prepare("INSERT INTO concepts(deck_id, name, summary) VALUES (?, 'Oxidative phosphorylation', 'Electron transport chain plus chemiosmosis.')").run(deckId);
  db.prepare("INSERT INTO questions(deck_id, type, payload) VALUES (?, 'mc', ?)").run(deckId, JSON.stringify({ stem: 'Where does glycolysis occur?', explanation: 'In the cytosol.' }));
  db.prepare("INSERT INTO docs(deck_id, kind, content) VALUES (?, 'guide', 'Krebs cycle: a sequence of xanthophyll-free reactions.')").run(deckId);
});

describe('searchAll', () => {
  it('finds pages with highlight markers and a page ref', () => {
    const hits = searchAll('xylophagous');
    expect(hits).toHaveLength(1);
    expect(hits[0].kind).toBe('page');
    expect(hits[0].ref).toBe(`${materialId}:3`);
    expect(hits[0].deckId).toBe(deckId);
    expect(hits[0].deckTitle).toBe('Search deck');
    expect(hits[0].snippet).toContain('\u0001xylophagous\u0002');
  });

  it('finds cards, concepts, questions and guides', () => {
    expect(
      searchAll('chemiosmosis')
        .map((h) => h.kind)
        .sort(),
    ).toEqual(['card', 'concept']);
    expect(searchAll('glycolysis')[0]?.kind).toBe('question');
    expect(searchAll('xanthophyll')[0]?.kind).toBe('guide');
  });

  it('prefix-matches and survives FTS5 operator injection', () => {
    expect(searchAll('xyloph').length).toBe(1);
    expect(searchAll('AND OR NOT "unclosed').length).toBe(0); // operators quoted away, no throw
    expect(searchAll('x')).toEqual([]); // too short
  });

  it('follows updates and deletes through triggers', () => {
    db.prepare('UPDATE cards SET front = ? WHERE id = ?').run('What is quixotic chemiosmosis?', cardId);
    expect(searchAll('quixotic')[0]?.kind).toBe('card');
    db.prepare('DELETE FROM cards WHERE id = ?').run(cardId);
    expect(searchAll('quixotic')).toEqual([]);
  });

  it('reindexes page titles when a material is renamed', () => {
    expect(searchAll('xylophagous')[0]?.title).toContain('Cell notes');
    db.prepare('UPDATE materials SET name = ? WHERE id = ?').run('Renamed biology slides', materialId);
    const hit = searchAll('xylophagous')[0];
    expect(hit?.kind).toBe('page');
    expect(hit?.title).toContain('Renamed biology slides');
    expect(hit?.ref).toBe(`${materialId}:3`);
    // searching by the new material name also finds the page now
    expect(searchAll('Renamed biology').some((h) => h.kind === 'page')).toBe(true);
  });

  it('rebuildSearchIndex restores a wiped index from source tables (backup-restore path)', () => {
    db.exec('DELETE FROM search');
    expect(searchAll('xylophagous')).toEqual([]);
    rebuildSearchIndex();
    const hit = searchAll('xylophagous')[0];
    expect(hit?.kind).toBe('page');
    expect(hit?.title).toContain('Renamed biology slides'); // rebuilt with the current material name
  });

  it('cleans up the whole deck on cascade delete', () => {
    const extra = Number(db.prepare("INSERT INTO decks(title) VALUES ('Doomed')").run().lastInsertRowid);
    const m = Number(db.prepare("INSERT INTO materials(deck_id, kind, name, status) VALUES (?, 'pdf', 'Tmp', 'ready')").run(extra).lastInsertRowid);
    db.prepare('INSERT INTO pages(material_id, page_no, text) VALUES (?, 1, ?)').run(m, 'A perissodactyl walked by.');
    expect(searchAll('perissodactyl').length).toBe(1);
    db.prepare('DELETE FROM decks WHERE id = ?').run(extra);
    expect(searchAll('perissodactyl')).toEqual([]);
  });
});

describe('cram mode (exam day)', () => {
  let cramDeck: number;
  beforeAll(() => {
    cramDeck = Number(db.prepare("INSERT INTO decks(title) VALUES ('Cram deck')").run().lastInsertRowid);
    const concept = Number(
      db.prepare("INSERT INTO concepts(deck_id, name, theta, attempts, correct, stability, last_correct) VALUES (?, 'Weak spot', 0.2, 6, 3, 1, datetime('now','-5 days'))").run(cramDeck)
        .lastInsertRowid,
    );
    const add = (type: string, seen: number, lastResult: number | null) =>
      db
        .prepare('INSERT INTO questions(deck_id, concept_id, type, payload, times_seen, last_result) VALUES (?,?,?,?,?,?)')
        .run(cramDeck, concept, type, JSON.stringify({ stem: `${type} q`, explanation: '' }), seen, lastResult);
    add('mc', 2, 0); // seen, missed — should surface first
    add('tf', 1, 1); // seen, correct
    add('short', 3, 0); // seen but short — excluded (no typing on exam day)
    add('mc', 0, null); // never seen — excluded (nothing new)
  });

  it('serves only previously-seen, instantly-gradable questions', () => {
    const types = new Set<string>();
    const ids = new Set<number>();
    for (let i = 0; i < 4; i++) {
      // When every eligible question is excluded the scheduler repeats by design,
      // so count distinct questions rather than iterations.
      const r = nextQuestion(cramDeck, { mode: 'cram', exclude: [...ids] });
      if (!r.question) break;
      types.add(r.question.type);
      ids.add(r.question.id);
    }
    expect(types.has('short')).toBe(false);
    expect([...types].every((t) => ['mc', 'tf', 'multi'].includes(t))).toBe(true);
    expect(ids.size).toBe(2); // exactly the two eligible questions
  });

  it('reports an empty pool when nothing has been practiced', () => {
    const fresh = Number(db.prepare("INSERT INTO decks(title) VALUES ('Fresh deck')").run().lastInsertRowid);
    db.prepare("INSERT INTO questions(deck_id, type, payload) VALUES (?, 'mc', '{}')").run(fresh);
    const r = nextQuestion(fresh, { mode: 'cram' });
    expect(r.question).toBeNull();
    expect(r.stats.total).toBe(0);
  });
});
