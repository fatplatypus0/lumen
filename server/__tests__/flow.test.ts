/** Flow-state difficulty: the pure controller, the attempt-stream reader, and the
 * drill protocol end to end (open the window → judge → step → re-judge fresh). */
import { beforeAll, describe, expect, it } from 'vitest';
import { db } from '../db.ts';
import { FLOW_HIGH, FLOW_LOW, FLOW_MIN, FLOW_WINDOW, flowState, flowStep } from '../flow.ts';
import { nextQuestion, submitAnswer } from '../study.ts';

// ---------------------------------------------------------------- pure controller
describe('flowStep', () => {
  it('stays warm until the window has FLOW_MIN outcomes (reporting the partial hit)', () => {
    expect(flowStep('medium', [])).toMatchObject({ band: 'medium', hit: null, n: 0, step: 'warm', min: FLOW_MIN });
    const partial = flowStep('medium', [true, false, true, false, true]); // 3/5, still warming
    expect(partial).toMatchObject({ band: 'medium', n: 5, step: 'warm' });
    expect(partial.hit).toBeCloseTo(0.6);
  });

  it('steps up above 85% and down below 70%, one band at a time', () => {
    expect(flowStep('medium', Array(6).fill(true))).toMatchObject({ band: 'hard', step: 'up' }); // 100%
    expect(flowStep('easy', Array(6).fill(true))).toMatchObject({ band: 'medium', step: 'up' }); // never jumps two
    expect(flowStep('medium', [true, true, true, true, true, false])).toMatchObject({ band: 'medium', step: 'hold' }); // 5/6 ≈ 83%
    expect(flowStep('medium', [true, true, true, true, false, false])).toMatchObject({ band: 'easy', step: 'down' }); // 4/6 ≈ 67%
    expect(flowStep('hard', Array(6).fill(false))).toMatchObject({ band: 'medium', step: 'down' });
  });

  it('treats the band edges as inside the band (70% and 85% both hold)', () => {
    expect(
      flowStep(
        'medium',
        Array(10)
          .fill(true)
          .map((v, i) => (i < 8 ? v : false)),
      ),
    ).toMatchObject({ step: 'hold' }); // 8/10 = 80%
    expect(
      flowStep(
        'medium',
        Array(20)
          .fill(true)
          .map((v, i) => (i < 17 ? v : false)),
      ),
    ).toMatchObject({ step: 'hold' }); // 17/20 = 85% exactly
    expect(
      flowStep(
        'medium',
        Array(10)
          .fill(true)
          .map((v, i) => (i < 7 ? v : false)),
      ),
    ).toMatchObject({ step: 'hold' }); // 7/10 = 70% exactly
    expect(
      flowStep(
        'medium',
        Array(20)
          .fill(true)
          .map((v, i) => (i < 18 ? v : false)),
      ),
    ).toMatchObject({ step: 'up' }); // 90% > 85%
    expect(
      flowStep(
        'medium',
        Array(10)
          .fill(true)
          .map((v, i) => (i < 6 ? v : false)),
      ),
    ).toMatchObject({ step: 'down' }); // 60% < 70%
    expect(FLOW_LOW).toBe(0.7);
    expect(FLOW_HIGH).toBe(0.85);
  });

  it('clamps at both ends of the ladder instead of running away', () => {
    expect(flowStep('hard', Array(6).fill(true))).toMatchObject({ band: 'hard', step: 'ceiling' });
    expect(flowStep('easy', Array(6).fill(false))).toMatchObject({ band: 'easy', step: 'floor' });
  });
});

// ---------------------------------------------------------------- the stream
describe('flowState (attempt stream)', () => {
  let deckA: number;
  let deckB: number;
  let q: number;

  beforeAll(() => {
    deckA = Number(db.prepare("INSERT INTO decks(title) VALUES ('Flow A')").run().lastInsertRowid);
    deckB = Number(db.prepare("INSERT INTO decks(title) VALUES ('Flow B')").run().lastInsertRowid);
    const payload = JSON.stringify({ stem: 'x?', options: ['a', 'b'], answer: 0, explanation: 'e' });
    q = Number(db.prepare('INSERT INTO questions(deck_id, type, level, payload) VALUES (?,?,?,?)').run(deckA, 'mc', 2, payload).lastInsertRowid);
    const qB = Number(db.prepare('INSERT INTO questions(deck_id, type, level, payload) VALUES (?,?,?,?)').run(deckB, 'mc', 2, payload).lastInsertRowid);
    // nine scored drill attempts on deck A (all wrong) + one skipped row (correct IS NULL)
    for (let i = 0; i < 9; i++) db.prepare('INSERT INTO attempts(question_id, deck_id, context, action, correct) VALUES (?,?,?,?,0)').run(q, deckA, 'drill', 'answer');
    db.prepare('INSERT INTO attempts(question_id, deck_id, context, action, correct) VALUES (?,?,?,?,NULL)').run(q, deckA, 'drill', 'skip');
    // another deck's attempt must never leak into this deck's window
    db.prepare('INSERT INTO attempts(question_id, deck_id, context, action, correct) VALUES (?,?,?,?,1)').run(qB, deckB, 'drill', 'answer');
    // a Savant attempt on deck A: different flow, not drill
    db.prepare('INSERT INTO attempts(question_id, deck_id, context, action, correct) VALUES (?,?,?,?,1)').run(q, deckA, 'savant', 'answer');
  });

  it('judges nothing while the window has not opened, however rich the history', () => {
    expect(flowState(deckA, 'medium', null)).toMatchObject({ band: 'medium', hit: null, n: 0, step: 'warm' });
  });

  it('counts only scored drill attempts of this deck, capped to the rolling window', () => {
    const s = flowState(deckA, 'medium', 0); // id > 0: everything
    expect(s.n).toBe(9); // 9 wrong drill answers — skip, savant and deck B excluded
    expect(s.hit).toBe(0);
    expect(s.step).toBe('down');
    expect(s.band).toBe('easy');
  });

  it('caps the window at FLOW_WINDOW newest outcomes', () => {
    const payload = JSON.stringify({ stem: 'y?', options: ['a', 'b'], answer: 0, explanation: 'e' });
    const q2 = Number(db.prepare('INSERT INTO questions(deck_id, type, level, payload) VALUES (?,?,?,?)').run(deckA, 'mc', 2, payload).lastInsertRowid);
    for (let i = 0; i < FLOW_WINDOW + 5; i++) db.prepare('INSERT INTO attempts(question_id, deck_id, context, action, correct) VALUES (?,?,?,?,1)').run(q2, deckA, 'drill', 'answer');
    const s = flowState(deckA, 'hard', 0);
    expect(s.n).toBe(FLOW_WINDOW);
    expect(s.hit).toBe(1);
  });

  it('restarts empty right after a step (id > last attempt)', () => {
    const last = Number(db.prepare('SELECT MAX(id) AS id FROM attempts WHERE deck_id = ?').get(deckA) as { id: number });
    expect(flowState(deckA, 'hard', last)).toMatchObject({ n: 0, step: 'warm' });
  });
});

// ---------------------------------------------------------------- drill protocol
describe('nextQuestion with flow', () => {
  let deckId: number;
  let conceptId: number;
  let submitQid: number;

  beforeAll(() => {
    deckId = Number(db.prepare("INSERT INTO decks(title) VALUES ('Flow protocol')").run().lastInsertRowid);
    conceptId = Number(db.prepare('INSERT INTO concepts(deck_id, name, importance) VALUES (?,?,4)').run(deckId, 'Diffusion').lastInsertRowid);
    const payload = JSON.stringify({ stem: 'Pick', options: ['a', 'b', 'c', 'd'], answer: 1, explanation: 'e' });
    // one question per level so every band has a real match (no fallback needed)
    for (const level of [1, 2, 3, 4, 5]) {
      const id = Number(db.prepare('INSERT INTO questions(deck_id, concept_id, type, level, payload) VALUES (?,?,?,?,?)').run(deckId, conceptId, 'mc', level, payload).lastInsertRowid);
      if (level === 3) submitQid = id;
    }
  });

  it('leaves the default drill path untouched (no flow key, manual difficulty works)', () => {
    const plain = nextQuestion(deckId, {});
    expect(plain.stats).not.toHaveProperty('flow');
    const hard = nextQuestion(deckId, { difficulty: 'hard' });
    expect(hard.stats).not.toHaveProperty('flow');
    expect(hard.question!.level).toBeGreaterThanOrEqual(3);
  });

  it('serves flow questions at the band and reports the controller state', () => {
    const warm = nextQuestion(deckId, { flow: true, flowBand: 'medium', flowSince: null });
    expect(warm.stats.flow).toMatchObject({ band: 'medium', hit: null, n: 0, step: 'warm', min: FLOW_MIN });
    expect(warm.question!.level).toBeGreaterThanOrEqual(2);
    expect(warm.question!.level).toBeLessThanOrEqual(4);
  });

  it('runs the full protocol: warm → up to hard → down → hold → down → floor → up', async () => {
    // mirrors Practice.tsx: answer, fetch, then open/reset the window from the response
    let band: 'easy' | 'medium' | 'hard' = 'medium';
    let since: number | null = null;
    let last = 0;
    const correct = { action: 'answer' as const, response: { choice: 1 } };
    const wrong = { action: 'answer' as const, response: { choice: 0 } };
    const submit = async (body: Parameters<typeof submitAnswer>[1]) => {
      const out = await submitAnswer(submitQid, body);
      if (!('attemptId' in out)) throw new Error('expected a scored attempt');
      return out.attemptId;
    };
    const fetch = () => {
      const r = nextQuestion(deckId, { flow: true, flowBand: band, flowSince: since });
      const f = r.stats.flow!;
      band = f.band;
      if (since === null || f.step === 'up' || f.step === 'down') since = last;
      return { r, f };
    };

    // open the window with a first answer, then judge after FLOW_MIN more
    last = await submit(correct);
    let x = fetch();
    expect(x.f).toMatchObject({ step: 'warm', n: 0 });
    const seen: string[] = [x.f.step];
    for (let i = 0; i < FLOW_MIN; i++) {
      last = await submit(correct);
      x = fetch();
      seen.push(x.f.step);
      if (x.f.step !== 'warm') break;
    }
    // six further correct answers at medium → step up, and the pool follows the band
    expect(seen).toEqual(['warm', 'warm', 'warm', 'warm', 'warm', 'warm', 'up']);
    expect(x.f.band).toBe('hard');
    expect(x.r.question!.level).toBeGreaterThanOrEqual(3);

    // six misses at hard → step down to medium
    for (let i = 0; i < FLOW_MIN + 1; i++) {
      last = await submit(wrong);
      x = fetch();
      if (x.f.step === 'down') break;
    }
    expect(x.f).toMatchObject({ step: 'down', band: 'medium' });
    expect(x.r.question!.level).toBeGreaterThanOrEqual(2);
    expect(x.r.question!.level).toBeLessThanOrEqual(4);

    // five hits + one miss = 83% → inside the band, hold (window keeps rolling)
    const mix = [1, 1, 1, 1, 1, 0];
    let hold: ReturnType<typeof fetch> | null = null;
    for (const c of mix) {
      last = await submit(c ? correct : wrong);
      hold = fetch();
    }
    expect(hold!.f).toMatchObject({ step: 'hold', band: 'medium' });
    expect(hold!.f.hit).toBeCloseTo(5 / 6);

    // six misses from the held window (rolling, not reset) → below 70% → down to easy
    for (let i = 0; i < FLOW_MIN; i++) {
      last = await submit(wrong);
      x = fetch();
      if (x.f.step === 'down') break;
    }
    expect(x.f).toMatchObject({ step: 'down', band: 'easy' });
    expect(x.r.question!.level).toBeLessThanOrEqual(2);

    // misses at easy → floor (clamped, no runaway below the ladder)
    for (let i = 0; i < FLOW_MIN; i++) {
      last = await submit(wrong);
      x = fetch();
      if (x.f.step === 'floor') break;
    }
    expect(x.f).toMatchObject({ step: 'floor', band: 'easy' });

    // the window keeps rolling after a floor: six hits alone don't outrun the misses
    // that earned it (the band is unchanged, so the evidence stays in the window)…
    for (let i = 0; i < FLOW_MIN; i++) {
      last = await submit(correct);
      x = fetch();
    }
    expect(x.f.step).not.toBe('up');
    // …but once the rolling window clears 85%, one step up — never a double jump.
    for (let i = 0; i < 12 && x.f.step !== 'up'; i++) {
      last = await submit(correct);
      x = fetch();
    }
    expect(x.f).toMatchObject({ step: 'up', band: 'medium' });
  });
});
