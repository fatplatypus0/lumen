/** Where Lumen is running and what is configured. Cloud = Vercel + Turso (database) + Vercel Blob (files). */
import { readFileSync } from 'node:fs';
import path from 'node:path';

export const ON_VERCEL = !!process.env.VERCEL;
/**
 * App version for /api/health and the startup banner — package.json is the single source of truth.
 * Best-effort: if the file isn't reachable from the running process (bundled deploy), report "dev".
 */
export const VERSION: string = (() => {
  for (const p of [new URL('../package.json', import.meta.url).pathname, path.join(process.cwd(), 'package.json')]) {
    try {
      const v = (JSON.parse(readFileSync(p, 'utf8')) as { version?: string }).version;
      if (v) return v;
    } catch {
      /* try the next candidate */
    }
  }
  return 'dev';
})();
export const CLOUD_DB = !!process.env.TURSO_DATABASE_URL;
/**
 * Vercel Blob is connected either the new way (BLOB_STORE_ID + a short-lived OIDC token Vercel hands each
 * request) or the old way (a long-lived BLOB_READ_WRITE_TOKEN). @vercel/blob understands both.
 */
export const CLOUD_FILES = !!(process.env.BLOB_STORE_ID || process.env.BLOB_READ_WRITE_TOKEN);
export const PASSWORD = process.env.LUMEN_PASSWORD ?? '';
/**
 * A token-lock is only as strong as the password behind it: refuse to boot with a
 * trivially guessable LUMEN_PASSWORD instead of silently running weak. Empty = the
 * local no-password mode (a different, loudly-warned state — see index.ts).
 */
export function passwordIssue(pw: string): string | null {
  if (!pw) return null; // no password set: local mode, not weak-password mode
  if (pw.length < 8) return 'LUMEN_PASSWORD must be at least 8 characters. Pick a longer password or passphrase and restart.';
  return null;
}
const passwordProblem = passwordIssue(PASSWORD);
if (passwordProblem) throw new Error(passwordProblem);
/** Local disk is the source of truth (the sandbox / your own computer): backups make sense there. */
export const LOCAL_STORAGE = !CLOUD_DB && !ON_VERCEL;

/** Setup mistakes worth shouting about in the UI (data would silently vanish otherwise). */
export const setupProblems: string[] = [];
if (ON_VERCEL) {
  if (!CLOUD_DB)
    setupProblems.push(
      'Your decks are only saved temporarily and will disappear when the server restarts. Set TURSO_DATABASE_URL and TURSO_AUTH_TOKEN in your hosting settings, then redeploy (see DEPLOY.md).',
    );
  else if (!process.env.TURSO_AUTH_TOKEN)
    setupProblems.push('TURSO_AUTH_TOKEN is not set — Lumen can’t reach your database without it. Add it in your hosting settings, then redeploy (see DEPLOY.md).');
  if (!CLOUD_FILES)
    setupProblems.push(
      'Uploaded files aren’t connected to permanent storage, so PDFs will disappear when the server restarts. Connect file storage in your hosting settings, then redeploy (see DEPLOY.md).',
    );
}
