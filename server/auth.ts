/**
 * One-person login. Set LUMEN_PASSWORD (in Vercel: Settings → Environment Variables) and every API call
 * needs a session cookie obtained by entering it. Changing the password signs out every device.
 * On Vercel, Lumen refuses to work without a password so strangers can't use your decks or AI keys.
 */
import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { ON_VERCEL, PASSWORD } from './env.ts';
import { pick } from './i18n.ts';
import { db } from './db.ts';

const COOKIE = 'lumen_session';
const MAX_AGE_S = 180 * 24 * 3600; // stay signed in for ~6 months

export const authRequired = !!PASSWORD;
/** Deployed publicly without a password: lock everything rather than expose it. */
export const authMissing = ON_VERCEL && !PASSWORD;

// Server-side sessions: the cookie only carries "<id>.<token>"; the database holds the
// token's hash. Logout deletes the row (the stolen twin of a cleared cookie dies with it),
// expiry is enforced on lookup, and because every row records the password that issued it,
// changing LUMEN_PASSWORD invalidates every outstanding session at once.
const sessionEpoch = () => crypto.createHash('sha256').update(`lumen-session:${PASSWORD}`).digest('hex').slice(0, 24);
const hashToken = (token: string) => crypto.createHash('sha256').update(token).digest('hex');

function createSession(): string {
  const id = crypto.randomBytes(16).toString('hex');
  const token = crypto.randomBytes(32).toString('base64url');
  const now = Date.now();
  db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(now); // opportunistic cleanup
  db.prepare('DELETE FROM sessions WHERE epoch != ?').run(sessionEpoch()); // password changed since these were issued
  db.prepare('INSERT INTO sessions(id, token_hash, epoch, expires_at) VALUES (?,?,?,?)').run(id, hashToken(token), sessionEpoch(), now + MAX_AGE_S * 1000);
  return `${id}.${token}`;
}

function validToken(value: string | undefined) {
  if (!value) return false;
  const dot = value.indexOf('.');
  if (dot <= 0) return false;
  const id = value.slice(0, dot);
  const token = value.slice(dot + 1);
  if (!/^[0-9a-f]{32}$/.test(id) || !token || token.length > 128) return false;
  const row = db.prepare('SELECT token_hash, epoch, expires_at FROM sessions WHERE id = ?').get(id) as { token_hash: string; epoch: string; expires_at: number } | undefined;
  if (!row) return false; // never issued, already logged out, or cleaned up
  if (row.epoch !== sessionEpoch()) return false; // issued under a different password
  if (row.expires_at < Date.now()) return false;
  const expect = Buffer.from(row.token_hash);
  const got = Buffer.from(hashToken(token));
  return expect.length === got.length && crypto.timingSafeEqual(expect, got);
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
  if (authMissing)
    return res.status(503).json({ error: pick(req, 'Lumen is locked: set LUMEN_PASSWORD in your Vercel project (Settings → Environment Variables), then redeploy.'), code: 'NO_PASSWORD' });
  if (!isAuthed(req)) return res.status(401).json({ error: pick(req, 'Please sign in.'), code: 'AUTH' });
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
  if (authMissing) return res.status(503).json({ error: pick(req, 'No password is set yet. Add LUMEN_PASSWORD in Vercel, then redeploy.'), code: 'NO_PASSWORD' });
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
  if (cur && cur.n >= MAX_TRIES) return res.status(429).json({ error: pick(req, 'Too many wrong attempts. Wait 10 minutes and try again.') });
  const pw = typeof req.body?.password === 'string' ? req.body.password : '';
  if (!pw || !timingSafeEqualStr(pw, PASSWORD)) {
    recordFailure(ip, cur);
    await new Promise((r) => setTimeout(r, 600));
    return res.status(401).json({ error: pick(req, 'That password isn’t right.') });
  }
  db.prepare('DELETE FROM login_attempts WHERE ip = ?').run(ip);
  setCookie(req, res, createSession(), MAX_AGE_S);
  return res.json({ ok: true });
}

export function logout(req: Request, res: Response) {
  // Revoke server-side: the row goes away, so this device's cookie (and any copy of it)
  // stops working immediately — not whenever the 180-day token would have expired.
  const value = readCookie(req, COOKIE);
  const dot = value ? value.indexOf('.') : -1;
  if (value && dot > 0) {
    try {
      db.prepare('DELETE FROM sessions WHERE id = ?').run(value.slice(0, dot));
    } catch (e) {
      console.warn('[auth] logout could not revoke session row', e instanceof Error ? e.message : e);
    }
  }
  setCookie(req, res, '', 0);
  res.json({ ok: true });
}
