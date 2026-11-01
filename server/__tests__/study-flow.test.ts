/** Integration: deck → question → adaptive drill → answer → Elo update, on a real (temp) database. */
import { beforeAll, describe, expect, it } from 'vitest';
import { db } from '../db.ts';
import { nextQuestion, submitAnswer, deckStats } from '../study.ts';

let deckId: number;
let conceptId: number;
let qid: number;

beforeAll(() => {
  deckId = Number(db.prepare("INSERT INTO decks(title) VALUES ('Test deck')").run().lastInsertRowid);
  conceptId = Number(db.prepare('INSERT INTO concepts(deck_id, name, importance) VALUES (?,?,4)').run(deckId, 'Osmosis').lastInsertRowid);
  const payload = JSON.stringify({
    stem: 'Water moves across a membrane by…',
    options: ['Osmosis', 'Active transport', 'Endocytosis', 'Translation'],
    answer: 0,
    explanation: 'Osmosis is passive water movement.',
  });
  qid = Number(db.prepare('INSERT INTO questions(deck_id, concept_id, type, level, payload, source_page) VALUES (?,?,?,2,?,3)').run(deckId, conceptId, 'mc', payload).lastInsertRowid);
});

describe('adaptive drill', () => {
  it('serves the question without leaking the answer', () => {
    const { question } = nextQuestion(deckId, {});
    expect(question?.id).toBe(qid);
    expect(question).not.toHaveProperty('answer');
    expect(JSON.stringify(question)).not.toContain('explanation');
    expect(question?.concept).toBe('Osmosis');
  });

  it('grades a correct answer, reveals the source and raises concept mastery', async () => {
    const before = db.prepare('SELECT theta, attempts, stability FROM concepts WHERE id = ?').get(conceptId) as { theta: number; attempts: number; stability: number };
    const out = await submitAnswer(qid, { action: 'answer', response: { choice: 0 } });
    expect(out).toMatchObject({ correct: true, score: 1, answer: 0 });
    expect((out as { source: { page: number } }).source.page).toBe(3);
    const after = db.prepare('SELECT theta, attempts, stability, last_correct FROM concepts WHERE id = ?').get(conceptId) as {
      theta: number;
      attempts: number;
      stability: number;
      last_correct: string | null;
    };
    expect(after.theta).toBeGreaterThan(before.theta);
    expect(after.attempts).toBe(before.attempts + 1);
    // memory model: a successful retrieval establishes stability and stamps last_correct
    expect(after.stability).toBeGreaterThan(before.stability);
    expect(after.last_correct).toBeTruthy();
  });

  it('lowers mastery on a wrong answer and counts the attempt', async () => {
    const before = (db.prepare('SELECT theta FROM concepts WHERE id = ?').get(conceptId) as { theta: number }).theta;
    const out = await submitAnswer(qid, { action: 'answer', response: { choice: 2 } });
    expect(out).toMatchObject({ correct: false, score: 0 });
    const after = (db.prepare('SELECT theta FROM concepts WHERE id = ?').get(conceptId) as { theta: number }).theta;
    expect(after).toBeLessThan(before);
    const q = db.prepare('SELECT times_seen, times_correct, last_result FROM questions WHERE id = ?').get(qid) as { times_seen: number; times_correct: number; last_result: number };
    expect(q).toMatchObject({ times_seen: 2, times_correct: 1, last_result: 0 });
  });

  it('a "giveup" is punished like a wrong answer', async () => {
    const before = (db.prepare('SELECT theta FROM concepts WHERE id = ?').get(conceptId) as { theta: number }).theta;
    await submitAnswer(qid, { action: 'giveup' });
    const after = (db.prepare('SELECT theta FROM concepts WHERE id = ?').get(conceptId) as { theta: number }).theta;
    expect(after).toBeLessThan(before);
  });

  it('a failed retrieval halves memory stability (with a floor)', async () => {
    db.prepare('UPDATE concepts SET stability = 4 WHERE id = ?').run(conceptId); // as if well-learned
    await submitAnswer(qid, { action: 'answer', response: { choice: 1 } });
    const after = (db.prepare('SELECT stability FROM concepts WHERE id = ?').get(conceptId) as { stability: number }).stability;
    expect(after).toBe(2);
  });

  it('deck stats aggregate concepts, retention and readiness', () => {
    const s = deckStats(deckId);
    expect(s.concepts).toHaveLength(1);
    expect(s.concepts[0]).toMatchObject({ name: 'Osmosis', attempts: 4 });
    expect(s.concepts[0].retention).toBeGreaterThan(0.9); // answered correctly moments ago
    expect(s.mastery).toBeGreaterThanOrEqual(0);
    expect(s.mastery).toBeLessThan(1);
    expect(s.readiness.now).toBeGreaterThan(0);
    expect(s.readiness.at_exam).toBeNull(); // no exam date set
    expect(s.calibration.n).toBe(0); // no savant answers in this deck
    expect(s.questions.retired).toBe(0);
    expect(s.questions.mistakes).toBe(1); // the question's last attempt was wrong → in the error log
  });

  it('auto-retires a question failed 3/4+ times by someone who knows the concept', async () => {
    // a second question on the (now known) concept that the student always gets wrong
    const payload = JSON.stringify({ stem: 'Badly worded item', options: ['A', 'B', 'C', 'D'], answer: 0, explanation: 'x' });
    const badQ = Number(db.prepare('INSERT INTO questions(deck_id, concept_id, type, level, payload) VALUES (?,?,?,2,?)').run(deckId, conceptId, 'mc', payload).lastInsertRowid);
    // make the concept clearly known first
    db.prepare('UPDATE concepts SET theta = 2, attempts = 10 WHERE id = ?').run(conceptId);
    for (let i = 0; i < 4; i++) await submitAnswer(badQ, { action: 'answer', response: { choice: 1 } });
    const status = (db.prepare('SELECT status FROM questions WHERE id = ?').get(badQ) as { status: string }).status;
    expect(status).toBe('retired');
    expect(deckStats(deckId).questions.retired).toBe(1);
  });
});
