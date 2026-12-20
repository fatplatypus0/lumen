// @vitest-environment node
/**
 * HTTP integration harness: boots the real Express app on an ephemeral port and drives it
 * with fetch, the way a browser would. Covers the auth guard across the whole route
 * surface (401 before any handler), deep flows for the core resources, security headers,
 * the request log line, and the daily-goals round trip. LLM-heavy POST routes are
 * asserted at the guard only — their logic lives in unit tests.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';

// Must be set before the app module loads: the session key is derived from it at import time.
process.env.LUMEN_PASSWORD = 'http-test-password';

const { db } = await import('../db.ts');
const { default: app } = await import('../app.ts');

let srv: Server;
let base = '';
let cookie = '';

/** Every API path the app serves, minus the intentionally-open ones (see auth.ts OPEN). */
const PROTECTED = [
  '/api/attempts/1/override',
  '/api/blob/access',
  '/api/blob/upload',
  '/api/cards/1',
  '/api/cards/1/review',
  '/api/cards/1/unreview',
  '/api/decks',
  '/api/decks/999999',
  '/api/decks/999999/cards',
  '/api/decks/999999/docs',
  '/api/decks/999999/drill/next',
  '/api/decks/999999/export/anki',
  '/api/decks/999999/export/csv',
  '/api/decks/999999/history',
  '/api/decks/999999/import-anki',
  '/api/decks/999999/import-link',
  '/api/decks/999999/insights',
  '/api/decks/999999/match',
  '/api/decks/999999/materials',
  '/api/decks/999999/savant',
  '/api/decks/999999/sprint',
  '/api/decks/999999/tests',
  '/api/decks/999999/walk',
  '/api/decks/999999/weakspots',
  '/api/docs/999999',
  '/api/goals',
  '/api/materials/999999',
  '/api/materials/999999/cut',
  '/api/materials/999999/file',
  '/api/materials/999999/pages',
  '/api/materials/999999/restore',
  '/api/materials/999999/retry',
  '/api/push/subscribe',
  '/api/push/unsubscribe',
  '/api/questions/999999/report',
  '/api/questions/999999/submit',
  '/api/savant/999999',
  '/api/savant/999999/advance',
  '/api/savant/999999/teachback',
  '/api/savant/items/999999/answer',
  '/api/savant/topics/999999',
  '/api/savant/topics/999999/explain',
  '/api/savant/topics/999999/merge',
  '/api/savant/topics/999999/recall-check',
  '/api/savant/topics/999999/review',
  '/api/search',
  '/api/settings',
  '/api/settings/test',
  '/api/settings/test-chain',
  '/api/tests/999999',
  '/api/tests/999999/submit',
  '/api/today',
];

const get = (path: string, withCookie = false) => fetch(base + path, { headers: withCookie ? { cookie } : {} });

beforeAll(async () => {
  srv = app.listen(0);
  await new Promise((r) => srv.once('listening', r));
  base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
  const r = await fetch(`${base}/api/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ password: 'http-test-password' }),
  });
  expect(r.status).toBe(200);
  cookie = (r.headers.get('set-cookie') ?? '').split(';')[0];
  expect(cookie).toContain('lumen_session=');
});

afterAll(async () => {
  await new Promise((r) => srv.close(r as () => void));
});

describe('auth guard over the whole route surface', () => {
  it('answers 401 to every protected path without a session cookie', async () => {
    for (const path of PROTECTED) {
      const r = await get(path);
      expect(r.status, `${path} without a session`).toBe(401);
      const body = (await r.json()) as { code?: string };
      expect(body.code, path).toBe('AUTH');
    }
  });

  it('lets the open paths through without a session', async () => {
    expect((await get('/api/health')).status).toBe(200);
    expect((await get('/api/session')).status).toBe(200);
    const appearance = await get('/api/appearance');
    expect(appearance.status).toBe(200); // the sign-in screen reads the theme
    const sweep = await get('/api/cron/sweep');
    expect(sweep.status).toBe(503); // no CRON_SECRET in tests: off, not open
  });

  it('passes the guard (never 401) for every protected path once signed in', async () => {
    for (const path of PROTECTED) {
      const r = await get(path, true);
      expect(r.status, `${path} with a session`).not.toBe(401);
      expect(r.status, `${path} status class`).toBeLessThan(500);
    }
  });
});

describe('login and session', () => {
  it('rejects a wrong password with 401 and no cookie', async () => {
    const r = await fetch(`${base}/api/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ password: 'not-the-password' }),
    });
    expect(r.status).toBe(401);
    expect(r.headers.get('set-cookie')).toBeNull();
  });

  it('accepts the right password and reports authed on /api/session', async () => {
    const r = await fetch(`${base}/api/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ password: 'http-test-password' }),
    });
    expect(r.status).toBe(200);
    const c = (r.headers.get('set-cookie') ?? '').split(';')[0];
    expect(c).toContain('lumen_session=');
    const s = (await (await get('/api/session', true)).json()) as { authed: boolean; authRequired: boolean };
    expect(s.authed).toBe(true);
    expect(s.authRequired).toBe(true);
    const anon = (await (await get('/api/session')).json()) as { authed: boolean };
    expect(anon.authed).toBe(false);
  });
});

describe('core flows over HTTP', () => {
  it('creates, reads, renames and deletes a deck', async () => {
    const create = await fetch(`${base}/api/decks`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({ title: 'HTTP deck', emoji: '🧪' }),
    });
    expect(create.status).toBe(200);
    const deck = (await create.json()) as { id: number; title: string };
    expect(deck.title).toBe('HTTP deck');

    const list = (await (await get('/api/decks', true)).json()) as { id: number }[];
    expect(list.some((d) => d.id === deck.id)).toBe(true);

    const patch = await fetch(`${base}/api/decks/${deck.id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({ title: 'Renamed deck' }),
    });
    expect(patch.status).toBe(200);
    expect(((await patch.json()) as { title: string }).title).toBe('Renamed deck');

    const today = (await (await get('/api/today', true)).json()) as { decks: { id: number }[] };
    expect(today.decks.some((d) => d.id === deck.id)).toBe(true);

    const del = await fetch(`${base}/api/decks/${deck.id}`, { method: 'DELETE', headers: { cookie } });
    expect(del.status).toBe(200);
    expect((await get(`/api/decks/${deck.id}`, true)).status).toBe(404);
  });

  it('rejects bad input with 404/400 JSON, not HTML stack traces', async () => {
    expect((await get('/api/decks/999999', true)).status).toBe(404);
    const badDate = await fetch(`${base}/api/decks/999999`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({ exam_date: 'tomorrow-ish' }),
    });
    expect(badDate.status).toBe(404); // deck lookup first
    const malformed = await fetch(`${base}/api/goals`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json', cookie },
      body: '{"goals":',
    });
    expect(malformed.status).toBe(400);
    expect(((await malformed.json()) as { error: string }).error).toBeTruthy();
    expect((await get('/api/no-such-endpoint', true)).status).toBe(404);
  });

  it('round-trips daily goals through /api/goals and /api/settings', async () => {
    const put = await fetch(`${base}/api/goals`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({ goals: { newPerDay: 4, practicePerDay: 6 } }),
    });
    expect(put.status).toBe(200);
    expect(((await put.json()) as { goals: { newPerDay: number } }).goals.newPerDay).toBe(4);

    const settings = (await (await get('/api/settings', true)).json()) as {
      goals: { newPerDay: number | null; practicePerDay: number | null };
      providers: unknown[];
    };
    expect(settings.goals).toEqual({ newPerDay: 4, practicePerDay: 6 });
    expect(Array.isArray(settings.providers)).toBe(true);

    const invalid = await fetch(`${base}/api/goals`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({ goals: 'not-an-object' }),
    });
    expect(invalid.status).toBe(400);

    // clear again for the rest of the suite
    await fetch(`${base}/api/goals`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({ goals: { newPerDay: null, practicePerDay: null } }),
    });
  });

  it('searches, reads today, and serves a backup file', async () => {
    const search = (await (await get('/api/search?q=deck', true)).json()) as { results: unknown[] };
    expect(Array.isArray(search.results)).toBe(true);
    const today = (await (await get('/api/today', true)).json()) as { decks: unknown[] };
    expect(Array.isArray(today.decks)).toBe(true);

    const backup = await get('/api/backup', true);
    expect(backup.status).toBe(200);
    expect(backup.headers.get('content-disposition')).toContain('.lumen');
    await backup.arrayBuffer();
    const status = await get('/api/backup/status', true);
    expect(status.status).toBe(200);
  });

  it('validates push subscriptions before touching storage', async () => {
    const bad = await fetch(`${base}/api/push/subscribe`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({ endpoint: 'http://insecure.example' }),
    });
    expect(bad.status).toBe(400);
  });
});

describe('CSV export', () => {
  it('exports RFC-4180-quoted rows with a deck-named file', async () => {
    const create = await fetch(`${base}/api/decks`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({ title: 'CSV, "quoted" deck' }),
    });
    const deck = (await create.json()) as { id: number };
    const ins = db.prepare('INSERT INTO cards(deck_id, front, back, state, due, reps, enabled) VALUES (?,?,?,?,?,?,?)');
    ins.run(deck.id, 'Has, comma', 'Has "quotes"\nand a newline', 0, null, 0, 1);
    ins.run(deck.id, 'Plain', 'Card', 2, '2026-12-25T00:00:00.000Z', 3, 1);

    const r = await get(`/api/decks/${deck.id}/export/csv`, true);
    expect(r.status).toBe(200);
    expect(r.headers.get('content-type')).toContain('text/csv');
    expect(r.headers.get('content-disposition')).toContain('.csv');
    const text = await r.text();
    expect(text.startsWith('id,front,back,state,due,reps,enabled\r\n')).toBe(true);
    expect(text).toContain('"Has, comma"'); // comma forces quoting
    expect(text).toContain('"Has ""quotes""\nand a newline"'); // quotes doubled inside a quoted field
    expect(text).toContain(',Plain,Card,2,2026-12-25T00:00:00.000Z,3,1');
    expect(text.endsWith('\r\n')).toBe(true);

    await fetch(`${base}/api/decks/${deck.id}`, { method: 'DELETE', headers: { cookie } });
  });

  it('404s for a deck that does not exist', async () => {
    expect((await get('/api/decks/999999/export/csv', true)).status).toBe(404);
  });
});

describe('security headers and request logging', () => {
  it('sets the security headers on responses', async () => {
    const r = await get('/api/health');
    expect(r.headers.get('content-security-policy')).toContain("default-src 'self'");
    expect(r.headers.get('x-content-type-options')).toBe('nosniff');
    expect(r.headers.get('x-frame-options')).toBe('SAMEORIGIN');
    expect(r.headers.get('referrer-policy')).toBe('strict-origin-when-cross-origin');
    expect(r.headers.get('permissions-policy')).toContain('camera=()');
    expect(r.headers.get('x-powered-by')).toBeNull();
  });

  it('logs one line per API call, but not health checks', async () => {
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    try {
      await get('/api/today', true);
      await get('/api/health');
      const lines = spy.mock.calls.map((c) => String(c[0]));
      expect(lines.some((l) => l.includes('[http] GET /api/today 200'))).toBe(true);
      expect(lines.some((l) => l.includes('/api/health'))).toBe(false);
    } finally {
      spy.mockRestore();
    }
  });
});
