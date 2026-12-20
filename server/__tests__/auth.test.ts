import { describe, expect, it } from 'vitest';
import type { Request, Response } from 'express';
import { isAuthed, login, logout } from '../auth.ts';
import { db } from '../db.ts';

const PASSWORD = process.env.LUMEN_PASSWORD!; // set in vitest.config.ts

function fakeReq(body: Record<string, unknown>, ip = '203.0.113.7', cookie?: string): Request {
  return { headers: { 'x-forwarded-for': ip, ...(cookie ? { cookie } : {}) }, body, socket: { remoteAddress: ip }, secure: false } as unknown as Request;
}
function fakeRes() {
  const out = { statusCode: 200, body: undefined as unknown, cookies: [] as string[] };
  const res = {
    status(c: number) {
      out.statusCode = c;
      return res;
    },
    json(v: unknown) {
      out.body = v;
      return res;
    },
    append(_name: string, value: string) {
      out.cookies.push(value);
      return res;
    },
  } as unknown as Response;
  return { res, out };
}

describe('login', () => {
  it('rejects a wrong password without a cookie', async () => {
    const { res, out } = fakeRes();
    await login(fakeReq({ password: 'nope' }, '203.0.113.1'), res);
    expect(out.statusCode).toBe(401);
    expect(out.cookies).toHaveLength(0);
  });

  it('accepts the right password and issues a session cookie that isAuthed verifies', async () => {
    const { res, out } = fakeRes();
    await login(fakeReq({ password: PASSWORD }, '203.0.113.2'), res);
    expect(out.statusCode).toBe(200);
    expect(out.cookies).toHaveLength(1);
    const cookie = out.cookies[0].split(';')[0]; // "lumen_session=<token>"
    expect(isAuthed(fakeReq({}, '203.0.113.2', cookie))).toBe(true);
  });

  it('rejects tampered and malformed session tokens', async () => {
    const { res, out } = fakeRes();
    await login(fakeReq({ password: PASSWORD }, '203.0.113.3'), res);
    const [name, token] = out.cookies[0].split(';')[0].split('=');
    const [iat, mac] = decodeURIComponent(token).split('.');
    expect(isAuthed(fakeReq({}, '203.0.113.3', `${name}=${iat}.${'A'.repeat(mac.length)}`))).toBe(false);
    expect(isAuthed(fakeReq({}, '203.0.113.3', `${name}=garbage`))).toBe(false);
    expect(isAuthed(fakeReq({}, '203.0.113.3'))).toBe(false);
    // a token "issued in the future" is rejected too
    expect(isAuthed(fakeReq({}, '203.0.113.3', `${name}=${Number(iat) + 9999}.${mac}`))).toBe(false);
  });

  it('brakes brute force after 8 wrong tries, persisted in the database', async () => {
    const ip = '203.0.113.99';
    for (let i = 0; i < 8; i++) {
      const { res } = fakeRes();
      await login(fakeReq({ password: 'wrong' }, ip), res);
    }
    const row = db.prepare('SELECT n FROM login_attempts WHERE ip = ?').get(ip) as { n: number };
    expect(row.n).toBe(8); // survives a restart: it's in the DB, not a Map
    const { res, out } = fakeRes();
    await login(fakeReq({ password: PASSWORD }, ip), res); // even the RIGHT password is now blocked
    expect(out.statusCode).toBe(429);
  }, 20_000);

  it('clears the brake after the 10-minute window', async () => {
    const ip = '203.0.113.50';
    db.prepare('INSERT INTO login_attempts(ip, n, since) VALUES (?,?,?)').run(ip, 8, Date.now() - 11 * 60_000);
    const { res, out } = fakeRes();
    await login(fakeReq({ password: PASSWORD }, ip), res);
    expect(out.statusCode).toBe(200);
  });
});

describe('server-side sessions (revocation)', () => {
  const signIn = async (ip: string): Promise<string> => {
    const { res, out } = fakeRes();
    await login(fakeReq({ password: PASSWORD }, ip), res);
    expect(out.statusCode).toBe(200);
    return out.cookies[0].split(';')[0]; // "lumen_session=<id>.<token>"
  };
  const sid = (cookie: string) => decodeURIComponent(cookie.split('=')[1]).split('.')[0];

  it('logout revokes that session row — the cookie twin dies with it', async () => {
    const cookie = await signIn('203.0.113.61');
    expect(isAuthed(fakeReq({}, '203.0.113.61', cookie))).toBe(true);
    await logout(fakeReq({}, '203.0.113.61', cookie), fakeRes().res);
    expect(isAuthed(fakeReq({}, '203.0.113.61', cookie))).toBe(false); // copy of the cookie is dead server-side
    expect((db.prepare('SELECT COUNT(*) n FROM sessions WHERE id = ?').get(sid(cookie)) as { n: number }).n).toBe(0);
  });

  it('logs out one device without touching the others', async () => {
    const a = await signIn('203.0.113.62');
    const b = await signIn('203.0.113.63');
    await logout(fakeReq({}, '203.0.113.62', a), fakeRes().res);
    expect(isAuthed(fakeReq({}, '203.0.113.62', a))).toBe(false);
    expect(isAuthed(fakeReq({}, '203.0.113.63', b))).toBe(true);
  });

  it('rejects sessions issued under a different password (epoch mismatch)', async () => {
    const cookie = await signIn('203.0.113.64');
    expect(isAuthed(fakeReq({}, '203.0.113.64', cookie))).toBe(true);
    db.prepare('UPDATE sessions SET epoch = ? WHERE id = ?').run('some-other-password', sid(cookie));
    expect(isAuthed(fakeReq({}, '203.0.113.64', cookie))).toBe(false);
  });

  it('rejects expired session rows', async () => {
    const cookie = await signIn('203.0.113.65');
    db.prepare('UPDATE sessions SET expires_at = ? WHERE id = ?').run(Date.now() - 1, sid(cookie));
    expect(isAuthed(fakeReq({}, '203.0.113.65', cookie))).toBe(false);
  });
});
