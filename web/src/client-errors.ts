/**
 * Client crash reporting: window `error` / `unhandledrejection` (plus render crashes from
 * the ErrorBoundary) go to POST /api/client-errors, which logs them on the server and
 * rate-limits per IP. Message + stack only — never URLs, form fields, or study content —
 * capped per page session, and this module never throws into the app it watches.
 */
const MAX_REPORTS = 10;
let sent = 0;
let installed = false;

export function reportClientError(kind: 'error' | 'unhandledrejection', message: string, stack?: string): void {
  if (sent >= MAX_REPORTS) return;
  sent += 1;
  try {
    void fetch('/api/client-errors', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ kind, message: message.slice(0, 500), stack: (stack ?? '').slice(0, 2000) }),
      keepalive: true,
    }).catch(() => {});
  } catch {
    /* the reporter must never break the app */
  }
}

export function installClientErrorReporting(): void {
  if (installed) return;
  installed = true;
  window.addEventListener('error', (e) => {
    const err = e.error instanceof Error ? e.error : null;
    reportClientError('error', e.message || err?.message || 'Unknown error', err?.stack);
  });
  window.addEventListener('unhandledrejection', (e) => {
    const r: unknown = e.reason;
    reportClientError('unhandledrejection', r instanceof Error ? r.message : String(r), r instanceof Error ? r.stack : undefined);
  });
}

/** Test hook: clears the per-session report cap. */
export function resetClientErrorReports(): void {
  sent = 0;
}
