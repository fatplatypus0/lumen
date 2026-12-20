// @vitest-environment node
/**
 * Password floor: a trivially guessable LUMEN_PASSWORD must fail the boot instead of
 * silently securing nothing. Empty stays legal — that's the local no-password mode.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { passwordIssue } from '../env.ts';

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe('passwordIssue', () => {
  it('accepts empty (local mode — a different, loudly-warned state)', () => {
    expect(passwordIssue('')).toBeNull();
  });

  it('refuses passwords shorter than 8 characters', () => {
    expect(passwordIssue('short')).toMatch(/at least 8 characters/);
    expect(passwordIssue('1234567')).toMatch(/at least 8 characters/);
    expect(passwordIssue('x'.repeat(7))).toMatch(/at least 8 characters/);
  });

  it('accepts 8+ characters', () => {
    expect(passwordIssue('12345678')).toBeNull();
    expect(passwordIssue('correct horse battery staple')).toBeNull();
  });

  it('makes the env module itself fail to load on a weak password', async () => {
    vi.stubEnv('LUMEN_PASSWORD', 'tiny');
    vi.resetModules();
    await expect(import('../env.ts')).rejects.toThrow(/at least 8 characters/);
  });
});
