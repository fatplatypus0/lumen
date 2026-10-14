/**
 * Where uploaded files live. Locally: the data/files folder. In the cloud: Vercel Blob.
 * A material's `file_name` is the key: a bare file name locally, `files/<uuid>.<ext>` in Blob.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import type { Response } from 'express';
import { del, head, put } from '@vercel/blob';
import { CLOUD_FILES } from './env.ts';
import { FILE_DIR } from './db.ts';

/** Vercel functions can't send responses above ~4.5 MB: bigger files are fetched straight from Blob. */
const INLINE_LIMIT = 4 * 1024 * 1024;

export const CLOUD_KEY = /^files\/[0-9a-f-]{36}\.(pdf|txt|md|markdown|csv|bin)$/;

export function newFileKey(ext: string) {
  const e = ext.replace(/^\./, '').toLowerCase() || 'bin';
  const name = `${crypto.randomUUID()}.${e}`;
  return CLOUD_FILES ? `files/${name}` : name;
}

const localPath = (key: string) => path.join(FILE_DIR, path.basename(key));

export async function saveFile(key: string, bytes: Uint8Array | string, contentType = 'application/octet-stream') {
  if (CLOUD_FILES) {
    await put(key, Buffer.from(bytes), { access: 'public', contentType, addRandomSuffix: false, allowOverwrite: true });
  } else fs.writeFileSync(localPath(key), bytes);
}

export async function readFileBytes(key: string): Promise<Buffer> {
  if (!CLOUD_FILES) return fs.readFileSync(localPath(key));
  const meta = await head(key);
  const r = await fetch(meta.url, { cache: 'no-store' });
  if (!r.ok) throw new Error(`Could not read the stored file (${r.status}).`);
  return Buffer.from(await r.arrayBuffer());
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
    return res.redirect(302, opts.download ? meta.downloadUrl : meta.url);
  }
  const r = await fetch(meta.url, { cache: 'no-store' });
  if (!r.ok) return res.status(502).json({ error: `Could not read the stored file (${r.status}).` });
  res.setHeader('Content-Type', opts.type);
  res.setHeader('Content-Disposition', disposition);
  res.setHeader('Cache-Control', 'private, max-age=3600');
  return res.end(Buffer.from(await r.arrayBuffer()));
}
