/**
 * One-person login. Set LUMEN_PASSWORD (in Vercel: Settings → Environment Variables) and every API call
 * needs a session cookie obtained by entering it. Changing the password signs out every device.
 * On Vercel, Lumen refuses to work without a password so strangers can't use your decks or AI keys.
 */
import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { ON_VERCEL, PASSWORD } from './env.ts';
import { db } from './db.ts';

const COOKIE = 'lumen_session';
const MAX_AGE_S = 180 * 24 * 3600; // stay signed in for ~6 months
const key = crypto.createHash('sha256').update(`lumen-session:${PASSWORD}`).digest();

export const authRequired = !!PASSWORD;
/** Deployed publicly without a password: lock everything rather than expose it. */
export const authMissing = ON_VERCEL && !PASSWORD;

const sign = (iat: string) => crypto.createHmac('sha256', key).update(iat).digest('base64url');
const makeToken = () => {
  const iat = String(Math.floor(Date.now() / 1000));
  return `${iat}.${sign(iat)}`;
};
function validToken(token: string | undefined) {
  if (!token) return false;
  const [iat, mac] = token.split('.');
  if (!iat || !mac) return false;
  const expect = Buffer.from(sign(iat));
  const got = Buffer.from(mac);
  if (expect.length !== got.length || !crypto.timingSafeEqual(expect, got)) return false;
  const age = Date.now() / 1000 - Number(iat);
  return age >= 0 && age < MAX_AGE_S;
}
function readCookie(req: Request, name: string) {
  for (const part of (req.headers.cookie ?? '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return decodeURIComponent(part.slice(i + 1).trim());
  }
  return undefined;
}
const secure = (req: Request) => req.secure || req.headers['x-forwarded-proto'] === 'https';
function setCookie(req: Request, res: Response, value: string, maxAge: number) {
  res.append('Set-Cookie', `${COOKIE}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure(req) ? '; Secure' : ''}`);
}

export const isAuthed = (req: Request) => !authRequired || validToken(readCookie(req, COOKIE));

/** Paths that work without signing in. (/api/cron/sweep checks its own CRON_SECRET instead of a session.) */
const OPEN = new Set(['/api/session', '/api/login', '/api/logout', '/api/health', '/api/cron/sweep']);

export function requireAuth(req: Request, res: Response, next: NextFunction) {
  if (!req.path.startsWith('/api/') || OPEN.has(req.path)) return next();
  // the theme isn't private: reading it lets the sign-in screen show the user's colours (changing it still needs a session)
  if (req.method === 'GET' && req.path === '/api/appearance') return next();
  if (authMissing) return res.status(503).json({ error: 'Lumen is locked: set LUMEN_PASSWORD in your Vercel project (Settings → Environment Variables), then redeploy.', code: 'NO_PASSWORD' });
  if (!isAuthed(req)) return res.status(401).json({ error: 'Please sign in.', code: 'AUTH' });
  next();
}

// Brute-force brake: 8 wrong tries per 10 minutes per address. Kept in the database so it
// survives serverless cold starts and restarts (an in-memory map resets with every new instance).
const WINDOW_MS = 10 * 60_000;
const MAX_TRIES = 8;
const getTries = (ip: string) => db.prepare('SELECT n, since FROM login_attempts WHERE ip = ?').get(ip) as { n: number; since: number } | undefined;
function recordFailure(ip: string, cur: { n: number; since: number } | undefined) {
  try {
    db.prepare('INSERT INTO login_attempts(ip, n, since) VALUES (?,?,?) ON CONFLICT(ip) DO UPDATE SET n = excluded.n, since = excluded.since').run(ip, (cur?.n ?? 0) + 1, cur?.since ?? Date.now());
    db.prepare('DELETE FROM login_attempts WHERE since < ?').run(Date.now() - WINDOW_MS); // keep the table tiny
  } catch (e) {
    console.warn('[auth] could not record failed attempt', e instanceof Error ? e.message : e);
  }
}
const timingSafeEqualStr = (a: string, b: string) => {
  const ha = crypto.createHash('sha256').update(a).digest();
  const hb = crypto.createHash('sha256').update(b).digest();
  return crypto.timingSafeEqual(ha, hb);
};

export async function login(req: Request, res: Response) {
  if (authMissing) return res.status(503).json({ error: 'No password is set yet. Add LUMEN_PASSWORD in Vercel, then redeploy.', code: 'NO_PASSWORD' });
  if (!authRequired) return res.json({ ok: true });
  // req.ip honours `trust proxy` (see app.ts): behind the platform proxy it is the address
  // the proxy appends to X-Forwarded-For, so a client rotating its own entries can't reset
  // this counter. Without a proxy it is the socket address.
  const ip = req.ip ?? req.socket.remoteAddress ?? '?';
  let cur = getTries(ip);
  if (cur && Date.now() - cur.since > WINDOW_MS) {
    db.prepare('DELETE FROM login_attempts WHERE ip = ?').run(ip);
    cur = undefined;
  }
  if (cur && cur.n >= MAX_TRIES) return res.status(429).json({ error: 'Too many wrong attempts. Wait 10 minutes and try again.' });
  const pw = typeof req.body?.password === 'string' ? req.body.password : '';
  if (!pw || !timingSafeEqualStr(pw, PASSWORD)) {
    recordFailure(ip, cur);
    await new Promise((r) => setTimeout(r, 600));
    return res.status(401).json({ error: 'That password isn’t right.' });
  }
  db.prepare('DELETE FROM login_attempts WHERE ip = ?').run(ip);
  setCookie(req, res, makeToken(), MAX_AGE_S);
  return res.json({ ok: true });
}

export function logout(req: Request, res: Response) {
  setCookie(req, res, '', 0);
  res.json({ ok: true });
}
