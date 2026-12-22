/**
 * Where uploaded files live. Locally: the data/files folder. In the cloud: Vercel Blob.
 * A material's `file_name` is the key: a bare file name locally, `files/<uuid>.<ext>` in Blob.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import type { Response } from 'express';
import { del, get, head, issueSignedToken, presignUrl, put } from '@vercel/blob';
import { CLOUD_FILES } from './env.ts';
import { FILE_DIR, getSetting, setSetting } from './db.ts';

/** Vercel functions can't send responses above ~4.5 MB: bigger files are fetched straight from Blob. */
const INLINE_LIMIT = 4 * 1024 * 1024;

export const CLOUD_KEY = /^files\/[0-9a-f-]{36}\.(pdf|txt|md|markdown|csv|docx|pptx|bin|png)$/;

export function newFileKey(ext: string) {
  const e = ext.replace(/^\./, '').toLowerCase() || 'bin';
  const name = `${crypto.randomUUID()}.${e}`;
  return CLOUD_FILES ? `files/${name}` : name;
}

const localPath = (key: string) => path.join(FILE_DIR, path.basename(key));

// ------------------------------------------------------------------ Blob store access mode
// A Vercel Blob store is either Public or Private (chosen when it is created) and every upload must say which.
// Lumen works with both: it finds out once by writing a tiny check file, then remembers the answer.
export type BlobAccess = 'public' | 'private';
const envAccess = process.env.BLOB_ACCESS;
let access: BlobAccess | null = envAccess === 'public' || envAccess === 'private' ? envAccess : null;
const other = (a: BlobAccess): BlobAccess => (a === 'public' ? 'private' : 'public');
const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));
const accessMismatch = (m: string) => /public|private|access/i.test(m);

function remember(a: BlobAccess) {
  if (access === a) return;
  access = a;
  try {
    setSetting('blob_access', a);
  } catch {
    /* only an optimisation */
  }
}

/** Public or Private? Throws a readable error when the store can't be written at all (bad connection). */
export async function blobAccess(): Promise<BlobAccess> {
  if (access) return access;
  const saved = getSetting('blob_access');
  if (saved === 'public' || saved === 'private') return (access = saved);
  let first = '';
  for (const mode of ['public', 'private'] as const) {
    try {
      await put('lumen-check.txt', 'Lumen can write here.', { access: mode, contentType: 'text/plain', addRandomSuffix: false, allowOverwrite: true });
      remember(mode);
      return mode;
    } catch (e) {
      first ||= msg(e);
      if (!accessMismatch(first)) break; // e.g. no credentials: trying the other mode won't help
    }
  }
  throw new Error(`Lumen can’t write to your Vercel Blob store: ${first}`);
}

export async function saveFile(key: string, bytes: Uint8Array | string, contentType = 'application/octet-stream') {
  if (!CLOUD_FILES) return void fs.writeFileSync(localPath(key), bytes);
  const body = Buffer.from(bytes);
  const opts = { contentType, addRandomSuffix: false, allowOverwrite: true } as const;
  const mode = await blobAccess();
  try {
    await put(key, body, { ...opts, access: mode });
  } catch (e) {
    if (!accessMismatch(msg(e))) throw e;
    // the store was swapped for one with the other access mode since we last checked
    await put(key, body, { ...opts, access: other(mode) });
    remember(other(mode));
  }
}

const isPrivateUrl = (url: string) => url.includes('.private.blob.');

async function fetchBlob(key: string, url: string): Promise<Buffer> {
  if (isPrivateUrl(url)) {
    const r = await get(key, { access: 'private', useCache: false });
    if (!r?.stream) throw new Error('Could not read the stored file (not found).');
    return Buffer.from(await new globalThis.Response(r.stream).arrayBuffer());
  }
  const r = await fetch(url, { cache: 'no-store' });
  if (!r.ok) throw new Error(`Could not read the stored file (${r.status}).`);
  return Buffer.from(await r.arrayBuffer());
}

export async function readFileBytes(key: string): Promise<Buffer> {
  if (!CLOUD_FILES) return fs.readFileSync(localPath(key));
  const meta = await head(key);
  return fetchBlob(key, meta.url);
}

export async function fileExists(key: string) {
  if (!CLOUD_FILES) return fs.existsSync(localPath(key));
  try {
    await head(key);
    return true;
  } catch {
    return false;
  }
}

export async function deleteFile(key: string | null | undefined) {
  if (!key) return;
  if (!CLOUD_FILES) return void fs.rmSync(localPath(key), { force: true });
  await del(key).catch((e) => console.warn('[files] delete failed', key, e instanceof Error ? e.message : e));
}

/** Send a stored file to the browser (inline view or download). */
export async function sendStoredFile(res: Response, key: string, opts: { name: string; type: string; download: boolean }) {
  const disposition = `${opts.download ? 'attachment' : 'inline'}; filename*=UTF-8''${encodeURIComponent(opts.name)}`;
  if (!CLOUD_FILES) {
    const p = localPath(key);
    if (!fs.existsSync(p)) return res.status(404).json({ error: 'File missing on disk' });
    res.setHeader('Content-Type', opts.type);
    res.setHeader('Content-Disposition', disposition);
    return res.sendFile(p);
  }
  let meta: Awaited<ReturnType<typeof head>>;
  try {
    meta = await head(key);
  } catch {
    return res.status(404).json({ error: 'File missing from storage' });
  }
  if (meta.size > INLINE_LIMIT) {
    // too big to pass through the function: let the browser fetch it from the Blob CDN directly
    res.setHeader('Cache-Control', 'private, no-store');
    if (!isPrivateUrl(meta.url)) return res.redirect(302, opts.download ? meta.downloadUrl : meta.url);
    // private store: a signed link that works for one hour
    const token = await issueSignedToken({ pathname: key, operations: ['get'], validUntil: Date.now() + 3600_000 });
    const { presignedUrl } = await presignUrl(token, { operation: 'get', pathname: key, access: 'private' });
    return res.redirect(302, presignedUrl);
  }
  let bytes: Buffer;
  try {
    bytes = await fetchBlob(key, meta.url);
  } catch (e) {
    return res.status(502).json({ error: msg(e) });
  }
  res.setHeader('Content-Type', opts.type);
  res.setHeader('Content-Disposition', disposition);
  res.setHeader('Cache-Control', 'private, max-age=3600');
  return res.end(bytes);
}
