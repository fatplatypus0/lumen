/**
 * Crash policy for the local server: an uncaught exception always exits (the platform
 * restarts into a clean state instead of limping on in an unknown one). Unhandled
 * rejections are logged and the app keeps serving — but when they pile up (a steady
 * drip means something is broken beyond what a request can absorb), the process exits
 * for the same clean restart. Thresholds are injectable so tests drive them directly.
 */
export interface RejectionGuardOptions {
  /** How many unhandled rejections within `windowMs` trigger an exit. */
  limit?: number;
  /** Sliding window for the limit, in milliseconds. */
  windowMs?: number;
  now?: () => number;
  exit?: (code: number) => void;
}

export function createRejectionGuard(opts: RejectionGuardOptions = {}): (reason: unknown) => void {
  const limit = opts.limit ?? 20;
  const windowMs = opts.windowMs ?? 5 * 60_000;
  const now = opts.now ?? Date.now;
  const exit = opts.exit ?? ((code: number) => process.exit(code));
  const times: number[] = [];

  return (reason: unknown) => {
    const t = now();
    times.push(t);
    while (times.length > 0 && t - (times[0] ?? 0) > windowMs) times.shift();
    if (times.length >= limit) {
      const mins = Math.round(windowMs / 60_000);
      const detail = reason instanceof Error ? (reason.stack ?? reason.message) : String(reason);
      console.error(`[fatal] ${times.length} unhandled rejections within ${mins} min — last: ${detail}`);
      console.error('[fatal] failing too often to keep serving; exiting so the host restarts clean.');
      exit(1);
    }
  };
}
