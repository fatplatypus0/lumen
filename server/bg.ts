/**
 * Background work (reading PDFs, writing questions and lessons) that continues after a response is sent.
 * Locally the server process simply keeps running. On Vercel a function is frozen once its response is
 * done unless the work is registered with waitUntil, and it's always stopped after its time limit
 * (300 s on the Hobby plan). Jobs therefore check `timeLeft()` and hand off cleanly; a sweep on later
 * requests (see `sweep` in index/app) picks unfinished work back up.
 */
import { waitUntil } from '@vercel/functions';
import { ON_VERCEL } from './env.ts';

export function bg<T>(p: Promise<T>): Promise<T> {
  if (ON_VERCEL) {
    try {
      waitUntil(p.catch(() => undefined));
    } catch {
      /* no request context (e.g. at startup): nothing to extend */
    }
  }
  return p;
}

/** Wall-clock budget for one job run on Vercel; well under the 300 s limit so state can be saved. */
const BUDGET_MS = Number(process.env.LUMEN_JOB_BUDGET_MS) || 230_000;

export function jobClock() {
  const start = Date.now();
  return { expired: () => ON_VERCEL && Date.now() - start > BUDGET_MS };
}

/** A job not heard from for this long is presumed dead (its function hit the time limit). */
export const STALE_MS = 6 * 60_000;
