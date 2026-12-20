// @vitest-environment node
/**
 * The general write-flood guard: reads never count, writes trip at the per-address
 * ceiling inside a sliding minute, and other addresses keep their own budget.
 * Clock is injected so the window is driven by the test, not by wall time.
 */
import { describe, expect, it, vi } from 'vitest';
import type { NextFunction, Request, Response } from 'express';
import { createWriteGuard } from '../rate-guard.ts';

const req = (method: string, path = '/api/goals', ip = '198.51.100.1'): Request => ({ method, path, ip, socket: { remoteAddress: ip } }) as unknown as Request;
const resOut = () => {
  const out = { status: 200, body: undefined as unknown };
  const res = {
    status(c: number) {
      out.status = c;
      return res;
    },
    json(v: unknown) {
      out.body = v;
      return res;
    },
  } as unknown as Response;
  return { res, out };
};

describe('createWriteGuard', () => {
  it('allows writes up to the ceiling, then answers 429 with code RATE', () => {
    const guard = createWriteGuard({ limit: 3, now: () => 1_000_000 });
    const next = vi.fn() as NextFunction;
    for (let i = 0; i < 3; i++) {
      const { res, out } = resOut();
      guard(req('POST'), res, next);
      expect(out.status, `write ${i + 1}`).toBe(200); // passed through: status untouched
    }
    const { res, out } = resOut();
    guard(req('POST'), res, next);
    expect(out.status).toBe(429);
    expect((out.body as { code?: string }).code).toBe('RATE');
    expect(next).toHaveBeenCalledTimes(3); // the 429 never reached the app
  });

  it('never counts GET/HEAD reads', () => {
    const guard = createWriteGuard({ limit: 2, now: () => 1_000_000 });
    const next = vi.fn();
    for (let i = 0; i < 50; i++) {
      const { res, out } = resOut();
      guard(req('GET', '/api/decks'), res, next);
      expect(out.status).toBe(200);
    }
    expect(next).toHaveBeenCalledTimes(50);
  });

  it('ignores non-API paths (static assets, service worker)', () => {
    const guard = createWriteGuard({ limit: 1, now: () => 1_000_000 });
    const next = vi.fn();
    for (let i = 0; i < 5; i++) {
      const { res, out } = resOut();
      guard(req('POST', '/sw.js'), res, next);
      expect(out.status).toBe(200);
    }
    expect(next).toHaveBeenCalledTimes(5);
  });

  it('starts a fresh window after the minute rolls over', () => {
    let t = 5_000;
    const guard = createWriteGuard({ limit: 2, windowMs: 60_000, now: () => t });
    const next = vi.fn();
    guard(req('POST'), resOut().res, next);
    guard(req('POST'), resOut().res, next);
    const blocked = resOut();
    guard(req('POST'), blocked.res, next);
    expect(blocked.out.status).toBe(429);

    t += 60_001; // window elapsed
    const fresh = resOut();
    guard(req('POST'), fresh.res, next);
    expect(fresh.out.status).toBe(200);
    expect(next).toHaveBeenCalledTimes(3);
  });

  it('keeps budgets per address', () => {
    const guard = createWriteGuard({ limit: 1, now: () => 1_000_000 });
    const next = vi.fn();
    guard(req('POST', '/api/x', '203.0.113.1'), resOut().res, next);
    const a2 = resOut();
    guard(req('POST', '/api/x', '203.0.113.1'), a2.res, next);
    expect(a2.out.status).toBe(429);
    const b = resOut();
    guard(req('POST', '/api/x', '203.0.113.2'), b.res, next);
    expect(b.out.status).toBe(200);
  });
});
