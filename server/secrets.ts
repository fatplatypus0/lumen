/**
 * Secrets at rest: AI provider API keys are encrypted (AES-256-GCM) before they are written to the
 * database, so a leaked database file / cloud database on its own does not leak the keys.
 *
 * Where the encryption key comes from (first available wins):
 *   1. LUMEN_SECRET  — any long random string; set this on Vercel so keys survive password changes
 *   2. LUMEN_PASSWORD — already secret and always present on Vercel
 *   3. data/secret.key — generated automatically when running locally without a password
 *
 * Decryption tries *all* of those, so adding LUMEN_SECRET later or restoring a backup on the same
 * machine keeps working. If none of them can open a stored key (e.g. the password changed and no
 * LUMEN_SECRET is set), the provider simply needs its API key entered again — nothing else breaks.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR } from './db.ts';

const PREFIX = 'enc1';
const keyCache = new Map<string, Buffer>();

const derive = (material: string) => {
  let k = keyCache.get(material);
  if (!k) keyCache.set(material, (k = crypto.scryptSync(material, 'lumen-secrets-v1', 32)));
  return k;
};

const KEYFILE = path.join(DATA_DIR, 'secret.key');

function keyfileMaterial(create: boolean): string | null {
  try {
    if (fs.existsSync(KEYFILE)) return fs.readFileSync(KEYFILE, 'utf8').trim() || null;
    if (!create) return null;
    const material = crypto.randomBytes(32).toString('base64url');
    fs.writeFileSync(KEYFILE, material + '\n', { mode: 0o600 });
    return material;
  } catch (e) {
    console.warn('[secrets] cannot use key file:', e instanceof Error ? e.message : e);
    return null;
  }
}

/** All usable key materials, in preference order. `create` lets the keyfile be generated on demand. */
function materials(create = false): string[] {
  const list: string[] = [];
  if (process.env.LUMEN_SECRET) list.push(process.env.LUMEN_SECRET);
  if (process.env.LUMEN_PASSWORD) list.push(process.env.LUMEN_PASSWORD);
  const kf = keyfileMaterial(create && list.length === 0);
  if (kf) list.push(kf);
  return list;
}

export const isEncrypted = (value: string) => value.startsWith(`${PREFIX}:`);

/** Encrypt a secret for storage. Returns the value unchanged when no key material exists (nothing to encrypt with). */
export function encryptSecret(plain: string): string {
  if (!plain || isEncrypted(plain)) return plain;
  const material = materials(true)[0];
  if (!material) return plain;
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', derive(material), iv);
  const ct = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  return [PREFIX, iv.toString('base64url'), cipher.getAuthTag().toString('base64url'), ct.toString('base64url')].join(':');
}

/**
 * Decrypt a stored secret. Plaintext values (from before encryption existed) pass through unchanged.
 * Returns null when the value is encrypted but no available key opens it.
 */
export function decryptSecret(value: string): string | null {
  if (!value || !isEncrypted(value)) return value;
  const [, ivB64, tagB64, ctB64] = value.split(':');
  if (!ivB64 || !tagB64 || !ctB64) return null;
  for (const material of materials()) {
    try {
      const decipher = crypto.createDecipheriv('aes-256-gcm', derive(material), Buffer.from(ivB64, 'base64url'));
      decipher.setAuthTag(Buffer.from(tagB64, 'base64url'));
      return Buffer.concat([decipher.update(Buffer.from(ctB64, 'base64url')), decipher.final()]).toString('utf8');
    } catch {
      /* wrong key — try the next material */
    }
  }
  return null;
}
