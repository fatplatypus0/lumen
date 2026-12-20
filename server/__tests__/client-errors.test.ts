// @vitest-environment node
/**
 * POST /api/client-errors — accepts crash reports (logs them, persists nothing),
 * defaults missing fields, and rate-limits the same IP to 10 per 10 minutes.
 */
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

describe('client error endpoint', () => {
  let server: Server;
  let base: string;
  let logs: unknown[][];

  const post = (body: unknown) =>
    fetch(`${base}/api/client-errors`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-forwarded-for': '203.0.113.5' },
      body: JSON.stringify(body),
    });

  beforeAll(async () => {
    // Open mode (no password): the reporter must work before sign-in too. With a
    // password set the same route sits behind the auth middleware, which the rest
    // of the suite already covers.
    delete process.env.LUMEN_PASSWORD;
    delete process.env.VERCEL;
    const m = await import('../app.ts');
    server = m.default.listen(0, '127.0.0.1');
    await new Promise<void>((r) => server.once('listening', () => r()));
    const { port } = server.address() as AddressInfo;
    base = `http://127.0.0.1:${port}`;
    logs = [];
    vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
      logs.push(args);
    });
  });

  afterAll(() => server?.close());
  afterEach(() => {
    logs.length = 0;
  });

  it('accepts a report, logs it, and returns ok', async () => {
    const res = await post({ kind: 'error', message: 'boom at render', stack: 'Error: boom\n  at x' });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    const line = String(logs[0]?.[0] ?? '');
    expect(line).toContain('[client-error] error: boom at render');
    expect(line).toContain('at x');
  });

  it('defaults missing fields instead of failing', async () => {
    const res = await post({});
    expect(res.status).toBe(200);
    expect(String(logs[0]?.[0] ?? '')).toContain('(no message)');
  });

  it('rate-limits one IP after 10 reports in the window', async () => {
    for (let i = 0; i < 8; i++) {
      // 2 already sent above; 8 more fill the cap of 10.
      const res = await post({ kind: 'error', message: `m${i}` });
      expect(res.status, `report ${i + 3}`).toBe(200);
    }
    const over = await post({ kind: 'error', message: 'one too many' });
    expect(over.status).toBe(429);
    // A different client is unaffected.
    const other = await fetch(`${base}/api/client-errors`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-forwarded-for': '203.0.113.77' },
      body: JSON.stringify({ kind: 'error', message: 'other client' }),
    });
    expect(other.status).toBe(200);
  });
});
