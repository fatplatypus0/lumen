/**
 * Write-rate ceiling per client address, applied to every state-changing API call.
 * GETs are unlimited (reads are cheap and the load budget measures them); the brute-force
 * brake on login stays stricter and database-backed, so this is the general flood guard —
 * an accidental retry loop or a scripted POST storm gets a 429 instead of free work.
 *
 * In-memory by design: flood protection doesn't need to survive a restart, and the one
 * abuse path that must survive restarts (password guessing) has its own DB-backed limiter
 * in auth.ts. On serverless each instance gets its own counter, which still bounds damage.
 */
import type { NextFunction, Request, Response } from 'express';
import { pick } from './i18n.ts';

const UNSAFE = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const WINDOW_MS = 60_000;
const DEFAULT_LIMIT = 240; // 4 writes/sec sustained — far above any human or the app's own bursts
const PRUNE_MAP_AT = 1_000;

export interface WriteGuardOptions {
  limit?: number;
  windowMs?: number;
  now?: () => number;
}

export function createWriteGuard(opts: WriteGuardOptions = {}) {
  const limit = opts.limit ?? DEFAULT_LIMIT;
  const windowMs = opts.windowMs ?? WINDOW_MS;
  const now = opts.now ?? Date.now;
  const hits = new Map<string, { n: number; start: number }>();

  return (req: Request, res: Response, next: NextFunction) => {
    if (!req.path.startsWith('/api/') || !UNSAFE.has(req.method)) return next();
    const t = now();
    if (hits.size > PRUNE_MAP_AT) {
      for (const [ip, h] of hits) if (t - h.start >= windowMs) hits.delete(ip);
    }
    const ip = req.ip ?? req.socket.remoteAddress ?? '?';
    let h = hits.get(ip);
    if (!h || t - h.start >= windowMs) {
      h = { n: 0, start: t };
      hits.set(ip, h);
    }
    h.n += 1;
    if (h.n > limit) {
      return res.status(429).json({ error: pick(req, 'Too many requests in the last minute — pause a moment, then try again.'), code: 'RATE' });
    }
    next();
  };
}

export const writeGuard = createWriteGuard({ limit: Number(process.env.LUMEN_WRITE_RATE_LIMIT) || DEFAULT_LIMIT });
