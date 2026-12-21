// @vitest-environment node
/**
 * Deck delete → undo round trip: the snapshot must capture every table that hangs off a
 * deck (including the savant chain and parked PDF files), the restore must put back
 * exactly what was deleted, and a stale/foreign token must fail cleanly.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';

process.env.LUMEN_PASSWORD = 'deck-undo-test-password';

const { db, FILE_DIR, TRASH_DIR } = await import('../db.ts');
const { default: app } = await import('../app.ts');

let srv: Server;
let base = '';
let cookie = '';

function insert(table: string, row: Record<string, unknown>) {
  const cols = Object.keys(row);
  return Number(db.prepare(`INSERT INTO "${table}" (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`).run(...cols.map((c) => row[c])).lastInsertRowid);
}

beforeAll(async () => {
  srv = app.listen(0, '127.0.0.1');
  await new Promise<void>((r) => srv.once('listening', () => r()));
  base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
  const login = await fetch(`${base}/api/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ password: 'deck-undo-test-password' }),
  });
  cookie = (login.headers.get('set-cookie') ?? '').split(';')[0];
});

afterAll(() => srv.close());

async function req(method: string, url: string, body?: unknown) {
  return fetch(`${base}${url}`, {
    method,
    headers: { 'content-type': 'application/json', cookie },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

describe('deck delete with undo', () => {
  it('snapshots every child table, parks the file, and restores the deck exactly', async () => {
    // --- a deck with content in every snapshot table
    const deckId = insert('decks', { title: 'Undo me', emoji: '↩️', exam_date: null, created_at: new Date().toISOString() });
    const matId = insert('materials', {
      deck_id: deckId,
      kind: 'pdf',
      name: 'notes.pdf',
      file_name: 'undo-test-file.pdf',
      page_count: 2,
      study: 1,
      status: 'ready',
      progress: 100,
      created_at: new Date().toISOString(),
    });
    insert('pages', { material_id: matId, page_no: 1, text: 'page one' });
    insert('walk_progress', { material_id: matId, page_no: 1, state: 'read', correct: 0, total: 0, explained: 0, gen_tries: 0, proof_passes: 0, updated_at: new Date().toISOString() });
    const conceptId = insert('concepts', { deck_id: deckId, material_id: matId, name: 'Concept', summary: null, importance: 3, theta: 0.1, attempts: 2, correct: 1, stability: 2.5 });
    const cardId = insert('cards', {
      deck_id: deckId,
      material_id: matId,
      concept_id: conceptId,
      front: 'f',
      back: 'b',
      due: new Date().toISOString(),
      state: 2,
      stability: 2,
      reps: 3,
      enabled: 1,
      created_at: new Date().toISOString(),
    });
    const qId = insert('questions', {
      deck_id: deckId,
      material_id: matId,
      concept_id: conceptId,
      type: 'mcq',
      level: 1,
      payload: '{"stem":"s"}',
      difficulty: 1,
      times_seen: 1,
      times_correct: 1,
      status: 'active',
      created_at: new Date().toISOString(),
    });
    insert('attempts', { question_id: qId, deck_id: deckId, context: 'practice', action: 'answer', correct: 1, score: 1, response: 'a', time_ms: 10, created_at: new Date().toISOString() });
    insert('card_reviews', { card_id: cardId, deck_id: deckId, rating: 3, created_at: new Date().toISOString() });
    insert('docs', { deck_id: deckId, material_id: matId, kind: 'summary', instructions: null, content: 'notes', generator: null, created_at: new Date().toISOString() });
    insert('tests', { deck_id: deckId, config: '{}', question_ids: '[]', time_limit_sec: 60, started_at: new Date().toISOString() });
    const courseId = insert('savant_courses', {
      deck_id: deckId,
      material_id: matId,
      title: 'Course',
      status: 'active',
      session_round: 0,
      relearn_stage: 0,
      cards_added: 0,
      created_at: new Date().toISOString(),
    });
    const topicId = insert('savant_topics', { course_id: courseId, idx: 0, title: 'Topic', words: 100, source: 'notes' });
    const pointId = insert('savant_points', {
      topic_id: topicId,
      idx: 0,
      label: 'Point',
      text: 'text',
      importance: 3,
      state: 0,
      misses: 0,
      corrects: 0,
      shaky: 0,
      reteach_level: 0,
      generating: 0,
      verified: 0,
      hyper: 0,
    });
    insert('savant_items', { course_id: courseId, topic_id: topicId, point_id: pointId, question_id: qId, kind: 'quiz', round: 1, seq: 0, session: 0, created_at: new Date().toISOString() });
    const fileName = path.join(FILE_DIR, 'undo-test-file.pdf');
    fs.writeFileSync(fileName, '%PDF-1.4 undo test');

    // --- delete:200 + token, everything gone, the file parked in the trash
    const del = await req('DELETE', `/api/decks/${deckId}`);
    expect(del.status).toBe(200);
    const { snapshot, ok } = (await del.json()) as { ok: boolean; snapshot: string };
    expect(ok).toBe(true);
    expect(snapshot).toMatch(/^[0-9a-f-]{36}$/);
    expect(db.prepare('SELECT id FROM decks WHERE id = ?').get(deckId)).toBeUndefined();
    expect((db.prepare('SELECT COUNT(*) AS n FROM questions WHERE deck_id = ?').get(deckId) as { n: number }).n).toBe(0);
    expect((db.prepare('SELECT COUNT(*) AS n FROM savant_topics WHERE course_id = ?').get(courseId) as { n: number }).n).toBe(0);
    expect(fs.existsSync(fileName)).toBe(false);
    expect(fs.existsSync(path.join(TRASH_DIR, snapshot, 'undo-test-file.pdf'))).toBe(true);

    // --- restore: same id, same children, file back in place
    const res = await req('POST', '/api/decks/restore', { token: snapshot });
    expect(res.status).toBe(200);
    expect((db.prepare('SELECT title FROM decks WHERE id = ?').get(deckId) as { title: string }).title).toBe('Undo me');
    expect((db.prepare('SELECT COUNT(*) AS n FROM questions WHERE deck_id = ?').get(deckId) as { n: number }).n).toBe(1);
    expect((db.prepare('SELECT COUNT(*) AS n FROM attempts WHERE deck_id = ?').get(deckId) as { n: number }).n).toBe(1);
    expect((db.prepare('SELECT COUNT(*) AS n FROM savant_items WHERE course_id = ?').get(courseId) as { n: number }).n).toBe(1);
    expect((db.prepare('SELECT COUNT(*) AS n FROM pages WHERE material_id = ?').get(matId) as { n: number }).n).toBe(1);
    expect(fs.existsSync(fileName)).toBe(true);
    expect(fs.readFileSync(fileName, 'utf8')).toBe('%PDF-1.4 undo test');
    expect(fs.existsSync(path.join(TRASH_DIR, snapshot))).toBe(false); // consumed

    // --- the token is single-use, and junk tokens are rejected
    const again = await req('POST', '/api/decks/restore', { token: snapshot });
    expect(again.status).toBe(410);
    expect((await req('POST', '/api/decks/restore', { token: '../../etc/passwd' })).status).toBe(400);
    expect((await req('POST', '/api/decks/restore', {})).status).toBe(400);

    // --- a recreated deck with the same id blocks the restore instead of clobbering it
    const del2 = await req('DELETE', `/api/decks/${deckId}`);
    const { snapshot: token2 } = (await del2.json()) as { snapshot: string };
    insert('decks', { id: deckId, title: 'Newcomer', emoji: '🆕', exam_date: null, created_at: new Date().toISOString() });
    const clash = await req('POST', '/api/decks/restore', { token: token2 });
    expect(clash.status).toBe(409);
    expect((db.prepare('SELECT title FROM decks WHERE id = ?').get(deckId) as { title: string }).title).toBe('Newcomer');
    // cleanup so later tests in this file see a tidy library
    await req('DELETE', `/api/decks/${deckId}`);
  });
});
