/** Where Lumen is running and what is configured. Cloud = Vercel + Turso (database) + Vercel Blob (files). */
export const ON_VERCEL = !!process.env.VERCEL;
export const CLOUD_DB = !!process.env.TURSO_DATABASE_URL;
export const CLOUD_FILES = !!process.env.BLOB_READ_WRITE_TOKEN;
export const PASSWORD = process.env.LUMEN_PASSWORD ?? '';
/** Local disk is the source of truth (the sandbox / your own computer): backups make sense there. */
export const LOCAL_STORAGE = !CLOUD_DB && !ON_VERCEL;

/** Setup mistakes worth shouting about in the UI (data would silently vanish otherwise). */
export const setupProblems: string[] = [];
if (ON_VERCEL) {
  if (!CLOUD_DB) setupProblems.push('TURSO_DATABASE_URL is not set, so decks are only kept in temporary memory and will disappear. Add the Turso variables in Vercel → Settings → Environment Variables, then redeploy.');
  else if (!process.env.TURSO_AUTH_TOKEN) setupProblems.push('TURSO_AUTH_TOKEN is not set. Lumen cannot reach your Turso database without it.');
  if (!CLOUD_FILES) setupProblems.push('No Vercel Blob store is connected (BLOB_READ_WRITE_TOKEN missing), so uploaded PDFs will disappear. Create a Blob store under Storage in your Vercel project, then redeploy.');
}
