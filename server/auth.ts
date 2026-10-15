/**
 * One-person login. Set LUMEN_PASSWORD (in Vercel: Settings → Environment Variables) and every API call
 * needs a session cookie obtained by entering it. Changing the password signs out every device.
 * On Vercel, Lumen refuses to work without a password so strangers can't use your decks or AI keys.
 */
import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { ON_VERCEL, PASSWORD } from './env.ts';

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

/** Paths that work without signing in. */
const OPEN = new Set(['/api/session', '/api/login', '/api/logout', '/api/health']);

export function requireAuth(req: Request, res: Response, next: NextFunction) {
  if (!req.path.startsWith('/api/') || OPEN.has(req.path)) return next();
  // the theme isn't private: reading it lets the sign-in screen show the user's colours (changing it still needs a session)
  if (req.method === 'GET' && req.path === '/api/appearance') return next();
  if (authMissing) return res.status(503).json({ error: 'Lumen is locked: set LUMEN_PASSWORD in your Vercel project (Settings → Environment Variables), then redeploy.', code: 'NO_PASSWORD' });
  if (!isAuthed(req)) return res.status(401).json({ error: 'Please sign in.', code: 'AUTH' });
  next();
}

// simple brute-force brake: 8 wrong tries per 10 minutes per address (per server instance)
const tries = new Map<string, { n: number; since: number }>();
const timingSafeEqualStr = (a: string, b: string) => {
  const ha = crypto.createHash('sha256').update(a).digest();
  const hb = crypto.createHash('sha256').update(b).digest();
  return crypto.timingSafeEqual(ha, hb);
};

export async function login(req: Request, res: Response) {
  if (authMissing) return res.status(503).json({ error: 'No password is set yet. Add LUMEN_PASSWORD in Vercel, then redeploy.', code: 'NO_PASSWORD' });
  if (!authRequired) return res.json({ ok: true });
  const ip = String(req.headers['x-forwarded-for'] ?? req.socket.remoteAddress ?? '?').split(',')[0].trim();
  const t = tries.get(ip);
  if (t && Date.now() - t.since > 10 * 60_000) tries.delete(ip);
  const cur = tries.get(ip);
  if (cur && cur.n >= 8) return res.status(429).json({ error: 'Too many wrong attempts. Wait 10 minutes and try again.' });
  const pw = typeof req.body?.password === 'string' ? req.body.password : '';
  if (!pw || !timingSafeEqualStr(pw, PASSWORD)) {
    tries.set(ip, { n: (cur?.n ?? 0) + 1, since: cur?.since ?? Date.now() });
    await new Promise((r) => setTimeout(r, 600));
    return res.status(401).json({ error: 'That password isn’t right.' });
  }
  tries.delete(ip);
  setCookie(req, res, makeToken(), MAX_AGE_S);
  return res.json({ ok: true });
}

export function logout(req: Request, res: Response) {
  setCookie(req, res, '', 0);
  res.json({ ok: true });
}
