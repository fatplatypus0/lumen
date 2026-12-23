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
const { default: app, apiErrorHandler } = await import('../app.ts');
const { HttpError } = await import('../pdf.ts');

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
  '/api/decks/999999/tutor',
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
  '/api/today/plan',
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
    const csp = r.headers.get('content-security-policy') ?? '';
    expect(csp).toContain("default-src 'self'");
    expect(csp).toContain("frame-ancestors 'self'"); // spec-declared mirror of XFO
    expect(csp).toContain('report-uri /api/csp-reports');
    expect(r.headers.get('reporting-endpoints')).toContain('csp-endpoint="/api/csp-reports"');
    expect(r.headers.get('x-content-type-options')).toBe('nosniff');
    expect(r.headers.get('x-frame-options')).toBe('SAMEORIGIN');
    expect(r.headers.get('referrer-policy')).toBe('strict-origin-when-cross-origin');
    expect(r.headers.get('permissions-policy')).toContain('camera=()');
    expect(r.headers.get('permissions-policy')).toContain('interest-cohort=()');
    expect(r.headers.get('permissions-policy')).toContain('browsing-topics=()');
    expect(r.headers.get('cross-origin-opener-policy')).toBe('same-origin');
    expect(r.headers.get('cross-origin-resource-policy')).toBe('same-origin');
    expect(r.headers.get('strict-transport-security')).toBeNull(); // plain HTTP: nothing to promise
    expect(r.headers.get('x-powered-by')).toBeNull();
  });

  it('earns HSTS on TLS responses (platform proxy says https)', async () => {
    const r = await fetch(`${base}/api/health`, { headers: { 'x-forwarded-proto': 'https' } });
    expect(r.headers.get('strict-transport-security')).toBe('max-age=31536000');
  });

  it('logs one line per API call, but not health checks', async () => {
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    try {
      await get('/api/today', true);
      await get('/api/today?probe=1', true); // query strings must survive into the log line
      await get('/api/health');
      const lines = spy.mock.calls.map((c) => String(c[0]));
      expect(lines.some((l) => l.includes('[http] GET /api/today 200'))).toBe(true);
      expect(lines.some((l) => l.includes('[http] GET /api/today?probe=1 200'))).toBe(true);
      expect(lines.some((l) => l.includes('/api/health'))).toBe(false);
    } finally {
      spy.mockRestore();
    }
  });

  it('answers /api/health with version, uptime and a live database ping', async () => {
    const r = await get('/api/health');
    expect(r.status).toBe(200);
    const body = (await r.json()) as { ok: boolean; version: string; uptime_s: number; db: string; cloud: boolean };
    expect(body).toMatchObject({ ok: true, db: 'ok' });
    expect(body.version, 'version comes from package.json').toMatch(/^\d+\.\d+\.\d+/);
    expect(body.uptime_s).toBeGreaterThanOrEqual(0);
    expect(typeof body.cloud).toBe('boolean');
  });

  it('logs method + URL before a 5xx stack, and stays quiet for 4xx', async () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const res = {
        statusCode: 0,
        status(c: number) {
          this.statusCode = c;
          return this;
        },
        json() {
          return this;
        },
      };
      apiErrorHandler(new Error('boom'), { method: 'POST', originalUrl: '/api/things?x=1', headers: {} } as never, res as never, (() => undefined) as never);
      expect(res.statusCode).toBe(500);
      expect(errSpy).toHaveBeenCalledTimes(1);
      expect(String(errSpy.mock.calls[0][0])).toBe('[error] POST /api/things?x=1 → 500');
      expect(errSpy.mock.calls[0][1]).toBeInstanceOf(Error);

      errSpy.mockClear();
      apiErrorHandler(new HttpError(400, 'bad input'), { method: 'POST', originalUrl: '/api/things', headers: {} } as never, res as never, (() => undefined) as never);
      expect(res.statusCode).toBe(400);
      expect(errSpy, '4xx is client noise — no stack in the log').not.toHaveBeenCalled();

      // Upload refusals are client input problems: MulterError carries a code, no status.
      const multerBig = Object.assign(new Error('File too large'), { name: 'MulterError', code: 'LIMIT_FILE_SIZE' });
      errSpy.mockClear();
      apiErrorHandler(multerBig, { method: 'POST', originalUrl: '/api/things', headers: {} } as never, res as never, (() => undefined) as never);
      expect(res.statusCode).toBe(413);
      expect(errSpy, '4xx-class upload refusals stay out of the 5xx log').not.toHaveBeenCalled();

      const multerField = Object.assign(new Error('Unexpected file field'), { name: 'MulterError', code: 'LIMIT_UNEXPECTED_FILE' });
      apiErrorHandler(multerField, { method: 'POST', originalUrl: '/api/things', headers: {} } as never, res as never, (() => undefined) as never);
      expect(res.statusCode).toBe(400);
    } finally {
      errSpy.mockRestore();
    }
  });
});

// ---------------------------------------------------------------- scheduled sweep
describe('scheduled sweep', () => {
  it('runs with the configured secret and logs a success line', async () => {
    process.env.CRON_SECRET = 'cron-test-secret';
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    try {
      const r = await fetch(`${base}/api/cron/sweep`, { headers: { authorization: 'Bearer cron-test-secret' } });
      expect(r.status).toBe(200);
      expect(((await r.json()) as { ok: boolean }).ok).toBe(true);
      expect(spy.mock.calls.map((c) => String(c[0])).some((l) => l.includes('[cron] sweep ok'))).toBe(true);
    } finally {
      spy.mockRestore();
      delete process.env.CRON_SECRET;
    }
  });
});

// ---------------------------------------------------------------- session revocation over HTTP
describe('logout revokes the session server-side', () => {
  const loginFresh = async (): Promise<string> => {
    const r = await fetch(`${base}/api/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ password: 'http-test-password' }),
    });
    expect(r.status).toBe(200);
    return (r.headers.get('set-cookie') ?? '').split(';')[0];
  };
  const decks = (c: string) => fetch(`${base}/api/decks`, { headers: { cookie: c } });

  it('the cookie stops working the moment that session logs out', async () => {
    const victim = await loginFresh();
    expect((await decks(victim)).status).toBe(200);
    expect((await fetch(`${base}/api/logout`, { method: 'POST', headers: { cookie: victim } })).status).toBe(200);
    expect((await decks(victim)).status).toBe(401); // a stolen copy of the same cookie is dead too
  });

  it('other signed-in sessions survive one device logging out', async () => {
    const other = await loginFresh();
    const victim = await loginFresh();
    await fetch(`${base}/api/logout`, { method: 'POST', headers: { cookie: victim } });
    expect((await decks(other)).status).toBe(200);
    expect((await decks(victim)).status).toBe(401);
  });
});

// ---------------------------------------------------------------- CSRF defense-in-depth
describe('cross-origin write guard', () => {
  const goalsPut = (extra: Record<string, string>, body = '{"goals":{"newPerDay":3}}') =>
    fetch(`${base}/api/goals`, { method: 'PUT', headers: { 'content-type': 'application/json', cookie, ...extra }, body });

  it('403s an unsafe API call carrying a foreign Origin', async () => {
    const r = await goalsPut({ origin: 'https://evil.example' });
    expect(r.status).toBe(403);
    expect(((await r.json()) as { code?: string }).code).toBe('ORIGIN');
  });

  it('403s an unparseable Origin', async () => {
    const r = await goalsPut({ origin: 'not a url' });
    expect(r.status).toBe(403);
  });

  it("allows the app's own origin, and origin-less non-browser clients", async () => {
    const own = await goalsPut({ origin: `http://${new URL(base).host}` });
    expect(own.status).not.toBe(403);
    const curlish = await goalsPut({});
    expect(curlish.status).not.toBe(403);
    // GETs are exempt by construction (they must be safe anyway)
    const read = await fetch(`${base}/api/decks`, { headers: { origin: 'https://evil.example', cookie } });
    expect(read.status).not.toBe(403);
    expect(read.status).toBe(200);
  });
});

// ---------------------------------------------------------------- CSP violation reports
describe('CSP reports endpoint', () => {
  it('accepts an authenticated violation report and logs it', async () => {
    const spy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const r = await fetch(`${base}/api/csp-reports`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie },
        body: JSON.stringify([{ type: 'csp', url: `${base}/`, body: { effectiveDirective: 'script-src-elem', blockedURL: 'https://evil.example/x.js' } }]),
      });
      expect(r.status).toBe(200);
      expect(spy.mock.calls.some((c) => String(c[0]).includes('[csp] script-src-elem'))).toBe(true);
    } finally {
      spy.mockRestore();
    }
  });

  it('is not an open endpoint (401 without a session)', async () => {
    const r = await fetch(`${base}/api/csp-reports`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '[]' });
    expect(r.status).toBe(401);
  });
});

// ---------------------------------------------------------------- input validation
describe('input validation (4xx, never 5xx, strict ids)', () => {
  const post = (path: string, init: RequestInit = {}) => fetch(base + path, { method: 'POST', headers: { cookie }, ...init });

  it('rejects a truly empty-body materials upload with 400 (no TypeError)', async () => {
    const create = await fetch(`${base}/api/decks`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({ title: 'Validation deck' }),
    });
    expect(create.status).toBe(200);
    const deck = (await create.json()) as { id: number };

    // No content-type, no body at all — the shape that used to500 in incomingFiles().
    const r = await post(`/api/decks/${deck.id}/materials`);
    expect(r.status).toBe(400);
    const body = (await r.json()) as { error?: string };
    expect(body.error).toContain('No file');
  });

  it('rejects an empty-body material restore with 400 (no TypeError)', async () => {
    const deck = (await (await get('/api/decks', true)).json()) as { id: number; title: string }[];
    const target = deck.find((d) => d.title === 'Validation deck');
    expect(target).toBeTruthy();

    const fd = new FormData();
    fd.append('files', new Blob(['hello from the validation suite'], { type: 'text/plain' }), 'note.txt');
    const up = await post(`/api/decks/${target!.id}/materials`, { body: fd });
    expect(up.status).toBe(200);
    const { ids } = (await up.json()) as { ids: number[] };
    expect(ids.length).toBe(1);

    const r = await post(`/api/materials/${ids[0]}/restore`);
    expect(r.status).toBe(400);
    const body = (await r.json()) as { error?: string };
    expect(body.error).toContain('No file was included');
  });

  it('rejects a truncated multipart body with 400, not a 500', async () => {
    // A form that never reaches its closing boundary is broken client input: busboy reports
    // "Unexpected end of form" as a plain Error, which used to fall through as a server 500.
    const r = await post('/api/decks/1/materials', {
      headers: { 'content-type': 'multipart/form-data; boundary=xx', cookie },
      body: '--xx\r\nContent-Disposition: form-data; name="files"; filename="a.pdf"\r\n\r\npartial content with no closing boundary',
    });
    expect(r.status).toBe(400);
    const body = (await r.json()) as { error?: string };
    expect(body.error).toBe('The upload was incomplete or malformed.');

    // …and the message reaches Spanish clients in Spanish.
    const es = await post('/api/decks/1/materials', {
      headers: { 'content-type': 'multipart/form-data; boundary=xx', cookie, 'x-lumen-lang': 'es' },
      body: '--xx\r\nContent-Disposition: form-data; name="files"; filename="a.pdf"\r\n\r\npartial',
    });
    expect(es.status).toBe(400);
    expect(((await es.json()) as { error?: string }).error).toBe('La carga estaba incompleta o no era válida.');
  });

  it('rejects a multipart body with no boundary with 400', async () => {
    const r = await post('/api/decks/1/materials', {
      headers: { 'content-type': 'multipart/form-data', cookie },
      body: 'not actually multipart',
    });
    expect(r.status).toBe(400);
  });

  it('rejects non-numeric route ids with 400 (no parseInt coercion)', async () => {
    for (const path of ['/api/decks/1abc', '/api/decks/-1', '/api/decks/1.5', '/api/decks/0x10']) {
      const r = await get(path, true);
      expect(r.status, path).toBe(400);
      const body = (await r.json()) as { error?: string };
      expect(body.error, path).toBe('Bad id');
    }
    const deck = (await (await get('/api/decks', true)).json()) as { id: number; title: string }[];
    const target = deck.find((d) => d.title === 'Validation deck')!;
    // walk sub-params are strict too: digits only, or400
    const badPage = await post(`/api/decks/${target.id}/walk/1/pages/x/questions`);
    expect(badPage.status).toBe(400);
    expect(((await badPage.json()) as { error?: string }).error).toBe('Bad page');
    const badMat = await get(`/api/decks/${target.id}/walk/abc`, true);
    expect(badMat.status).toBe(400);
    expect(((await badMat.json()) as { error?: string }).error).toBe('Bad material id');
  });

  it('treats a truly empty deck-create body like {} (defaults, not a crash)', async () => {
    const r = await post('/api/decks');
    expect(r.status).toBe(200);
    const body = (await r.json()) as { title?: string; id?: number };
    expect(body.title).toBe('Untitled deck');
    expect(typeof body.id).toBe('number');
  });
});

// ---------------------------------------------------------------- push test-notification
describe('push test-notification route', () => {
  it('refuses a test to an endpoint this server never stored', async () => {
    const r = await fetch(`${base}/api/push/test`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({ endpoint: 'https://push.example/not-a-real-subscription' }),
    });
    expect(r.status).toBe(400);
    expect(((await r.json()) as { error?: string }).error).toContain('subscribed');
  });
});

// ---------------------------------------------------------------- write flood guard
// Last in the file on purpose: the ceiling is per process, so the flood runs after every
// other test has finished writing.
describe('write flood guard (integration)', () => {
  it('429s with code RATE once unsafe calls exceed the ceiling', async () => {
    let rateCode: string | null = null;
    for (let i = 0; i < 400; i++) {
      // logout is open (no session needed) but still an unsafe method — perfect flood fodder.
      const r = await fetch(`${base}/api/logout`, { method: 'POST' });
      if (r.status !== 429) continue;
      rateCode = (((await r.json()) as { code?: string }).code ?? null) as string | null;
      if (rateCode === 'RATE') break;
    }
    expect(rateCode).toBe('RATE');
  }, 60_000);
});
