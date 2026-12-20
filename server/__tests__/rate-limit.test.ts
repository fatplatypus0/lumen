// @vitest-environment node
/**
 * Login-brake keying with the default `trust proxy` (1): req.ip is the rightmost
 * X-Forwarded-For entry — the one the platform proxy appends — so rotating the
 * client-supplied entries cannot reset the counter, and each distinct real client
 * gets its own.
 */
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const WRONG = 'not-the-password';

async function mkApp() {
  process.env.LUMEN_PASSWORD = 'rate-limit-test-secret';
  delete process.env.RATE_LIMIT_DISABLED;
  const m = await import('../app.ts');
  return m.default;
}

describe('rate limit keys on the proxy-confirmed address', () => {
  let server: Server;
  let base: string;

  /** One wrong-password login with an arbitrary X-Forwarded-For value. */
  async function attempt(xff: string): Promise<number> {
    const res = await fetch(`${base}/api/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-forwarded-for': xff },
      body: JSON.stringify({ password: WRONG }),
    });
    return res.status;
  }

  beforeAll(async () => {
    const app = await mkApp();
    server = app.listen(0, '127.0.0.1');
    await new Promise<void>((r) => server.once('listening', () => r()));
    const { port } = server.address() as AddressInfo;
    base = `http://127.0.0.1:${port}`;
  });

  afterAll(() => server?.close());

  it('stays limited while only client-supplied XFF entries rotate (proxy appends ours)', async () => {
    // The platform proxy appends the real client to the RIGHT. A hostile client controls
    // only the LEFT entries — rotating them must not reset the 8/10min brake.
    for (let i = 0; i < 8; i++) {
      expect(await attempt(`10.1.1.${i}, 203.0.113.7`), `attempt ${i}`).toBe(401);
    }
    // Same proxy-confirmed address, still exhausted: even the correct password is refused.
    expect(await attempt('198.51.100.9, 203.0.113.7')).toBe(429);
    expect(await attempt('203.0.113.7')).toBe(429);
  }, 30_000);

  it('keys a different confirmed address separately (fresh counter)', async () => {
    // Different rightmost entry = a different real client behind the proxy: not limited.
    expect(await attempt('203.0.113.77')).toBe(401);
  }, 15_000);
});
