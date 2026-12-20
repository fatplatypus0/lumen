// @vitest-environment node
/**
 * Open-by-default posture: running without LUMEN_PASSWORD must be LOUD — the session
 * payload carries a warning that the UI shows as a banner (app.ts session route).
 * (On Vercel authMissing() 503s everything instead; this covers local/Render.)
 */
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

describe('no-password deployment warns in the session payload', () => {
  let server: Server;
  let base: string;

  beforeAll(async () => {
    delete process.env.LUMEN_PASSWORD;
    delete process.env.VERCEL;
    const m = await import('../app.ts');
    server = m.default.listen(0, '127.0.0.1');
    await new Promise<void>((r) => server.once('listening', () => r()));
    const { port } = server.address() as AddressInfo;
    base = `http://127.0.0.1:${port}`;
  });

  afterAll(() => server?.close());

  it('reports authRequired:false and a password warning problem', async () => {
    const res = await fetch(`${base}/api/session`);
    expect(res.status).toBe(200);
    const s = (await res.json()) as { authRequired: boolean; authed: boolean; problems: string[] };
    expect(s.authRequired).toBe(false);
    expect(s.authed).toBe(true);
    expect(s.problems.some((p) => p.includes('No password is set'))).toBe(true);
  });
});
