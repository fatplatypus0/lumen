/**
 * Tier 3 item 11 — the weekly battle plan: real plan numbers in, one line per day out,
 * cached per day against its inputs, and honest about AI being off.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { battlePlanInput, buildPlanPrompt, generateBattlePlan, PLAN_SYSTEM } from '../plan.ts';
import { saveProviders, type Provider } from '../llm.ts';
import { db, getSetting } from '../db.ts';

const provider: Provider = { id: 'p1', name: 'P', baseUrl: 'https://p.example/v1', model: 'm', apiKey: 'sk', enabled: true };
const PLAN_MD = 'Mon: 30 min on Biology reviews, then fix 2 mistakes.\nTue: 20 min on practice, weakest concept first.\nWed: 25 min on Biology, exam coming up.';
const okPlan = (content: string) => new Response(JSON.stringify({ choices: [{ message: { content } }] }), { status: 200 });

const mkDeck = (title: string, exam: string | null = null) => Number(db.prepare('INSERT INTO decks(title, emoji, exam_date) VALUES (?,?,?)').run(title, '📘', exam).lastInsertRowid);
const mkDueCards = (deckId: number, n: number) => {
  const ins = db.prepare('INSERT INTO cards(deck_id, front, back, state, due) VALUES (?,?,?,?,?)');
  for (let i = 0; i < n; i++) ins.run(deckId, `f${i}`, `b${i}`, 2, new Date(Date.now() - 3600_000).toISOString());
};

let deckId = 0;
beforeEach(() => {
  saveProviders([]);
  vi.unstubAllGlobals();
  deckId = mkDeck('Biology');
  mkDueCards(deckId, 5);
});
afterEach(() => vi.unstubAllGlobals());

describe('battlePlanInput', () => {
  it('serializes the live plan and hashes it against its inputs', () => {
    const a = battlePlanInput();
    expect(a.date).toBe(new Date().toISOString().slice(0, 10));
    expect(a.weekdays).toHaveLength(5);
    expect(a.decks.map((d) => d.title)).toContain('Biology');
    const bio = a.decks.find((d) => d.title === 'Biology')!;
    expect(bio.due).toBeGreaterThanOrEqual(5);
    expect(bio.minutes).toBeGreaterThan(0);

    // same state → same hash (cache hit); a new exam date → new hash (regenerate)
    expect(battlePlanInput().hash).toBe(a.hash);
    db.prepare('UPDATE decks SET exam_date = ? WHERE id = ?').run('2027-03-01', deckId);
    expect(battlePlanInput().hash).not.toBe(a.hash);
  });

  it('names only real decks in the prompt, with the exam and the rules', () => {
    db.prepare('UPDATE decks SET exam_date = ? WHERE id = ?').run('2027-03-01', deckId);
    const input = battlePlanInput();
    const prompt = buildPlanPrompt(input);
    expect(prompt).toContain('"Biology"');
    expect(prompt).toContain('2027-03-01');
    expect(prompt).toContain('Never invent decks');
    expect(prompt).toContain(input.weekdays[0]);
    expect(PLAN_SYSTEM()).toContain('English');
    expect(PLAN_SYSTEM('es')).toContain('Spanish');
  });
});

describe('generateBattlePlan', () => {
  it('reports unavailable when no provider is configured — no cache games', async () => {
    // even with a cached plan from earlier, AI off must not claim an AI plan
    const r = await generateBattlePlan();
    expect(r.available).toBe(false);
    expect(r.lines).toBeNull();
    expect(getSetting('battle_plan')).toBeFalsy();
  });

  it('generates, strips bullets, caches, and only regenerates when inputs change or forced', async () => {
    saveProviders([provider]);
    const fetchSpy = vi.fn(async () => okPlan(`- ${PLAN_MD.split('\n').join('\n- ')}`));
    vi.stubGlobal('fetch', fetchSpy);

    const first = await generateBattlePlan();
    expect(first.available).toBe(true);
    expect(first.cached).toBe(false);
    expect(first.lines).toEqual(PLAN_MD.split('\n')); // bullets stripped, lines kept
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(JSON.parse(getSetting('battle_plan')!).lines).toHaveLength(3);

    const second = await generateBattlePlan();
    expect(second.cached).toBe(true);
    expect(second.lines).toEqual(first.lines);
    expect(fetchSpy).toHaveBeenCalledTimes(1); // served from cache

    await generateBattlePlan({ force: true });
    expect(fetchSpy).toHaveBeenCalledTimes(2); // explicit regenerate

    db.prepare('UPDATE decks SET exam_date = ? WHERE id = ?').run('2027-03-01', deckId);
    const changed = await generateBattlePlan();
    expect(changed.cached).toBe(false); // inputs changed → new plan
    expect(fetchSpy).toHaveBeenCalledTimes(3);
  });

  it('surfaces provider failures as error instead of throwing', async () => {
    saveProviders([provider]);
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('boom', { status: 500 })),
    );
    const r = await generateBattlePlan({ force: true });
    expect(r.available).toBe(true);
    expect(r.lines).toBeNull();
    expect(r.error).toBeTruthy();
  });
});
