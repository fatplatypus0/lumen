import { afterEach, describe, expect, it, vi } from 'vitest';
import { decryptSecret, encryptSecret, isEncrypted } from '../secrets.ts';

// LUMEN_PASSWORD is set by vitest.config.ts, so key material always exists here.
afterEach(() => vi.unstubAllEnvs());

describe('secrets at rest', () => {
  it('round-trips a key', () => {
    const stored = encryptSecret('sk-very-secret-key');
    expect(stored).not.toContain('very-secret');
    expect(isEncrypted(stored)).toBe(true);
    expect(decryptSecret(stored)).toBe('sk-very-secret-key');
  });

  it('uses a fresh IV every time (no two ciphertexts alike)', () => {
    expect(encryptSecret('same')).not.toBe(encryptSecret('same'));
  });

  it('passes plaintext legacy values through unchanged', () => {
    expect(decryptSecret('sk-plaintext-from-before')).toBe('sk-plaintext-from-before');
    expect(encryptSecret('')).toBe('');
    expect(decryptSecret('')).toBe('');
  });

  it('never double-encrypts', () => {
    const once = encryptSecret('sk-abc');
    expect(encryptSecret(once)).toBe(once);
  });

  it('prefers LUMEN_SECRET but can still decrypt with the password', () => {
    const underPassword = encryptSecret('sk-old'); // encrypted with LUMEN_PASSWORD
    vi.stubEnv('LUMEN_SECRET', 'a-new-dedicated-secret');
    // decryption falls back through all available key materials
    expect(decryptSecret(underPassword)).toBe('sk-old');
    const underSecret = encryptSecret('sk-new');
    expect(decryptSecret(underSecret)).toBe('sk-new');
  });

  it('returns null when no available key opens the value (changed password)', () => {
    const stored = encryptSecret('sk-lost');
    vi.stubEnv('LUMEN_PASSWORD', 'a different password now');
    expect(decryptSecret(stored)).toBeNull();
  });

  it('rejects tampered ciphertext', () => {
    const stored = encryptSecret('sk-tamper');
    const parts = stored.split(':');
    parts[3] = parts[3].slice(0, -2) + (parts[3].endsWith('AA') ? 'BB' : 'AA');
    expect(decryptSecret(parts.join(':'))).toBeNull();
  });
});
