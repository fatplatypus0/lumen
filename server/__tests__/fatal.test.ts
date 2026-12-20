// @vitest-environment node
/**
 * The rejection pile-up guard: quiet logs never kill the process, but once rejections
 * stack past the limit inside the sliding window the guard exits for a clean restart.
 * Clock and exit are injected so the test drives time directly.
 */
import { describe, expect, it, vi } from 'vitest';
import { createRejectionGuard } from '../fatal.ts';

describe('createRejectionGuard', () => {
  it('never exits while rejections stay under the limit', () => {
    let t = 0;
    const exit = vi.fn();
    const guard = createRejectionGuard({ limit: 5, windowMs: 1000, now: () => t, exit });
    for (let i = 0; i < 4; i++) guard(new Error(`r${i}`));
    expect(exit).not.toHaveBeenCalled();
  });

  it('exits with code 1 when the limit is reached inside the window', () => {
    let t = 0;
    const exit = vi.fn();
    const guard = createRejectionGuard({ limit: 5, windowMs: 1000, now: () => t, exit });
    for (let i = 0; i < 5; i++) guard(new Error(`r${i}`));
    expect(exit).toHaveBeenCalledExactlyOnceWith(1);
  });

  it('slides the window: old rejections age out instead of accumulating', () => {
    let t = 0;
    const exit = vi.fn();
    const guard = createRejectionGuard({ limit: 5, windowMs: 1000, now: () => t, exit });
    for (let i = 0; i < 4; i++) guard(new Error('early'));
    t = 1001; // everything before now is outside the window
    for (let i = 0; i < 3; i++) guard(new Error('late'));
    expect(exit).not.toHaveBeenCalled();
    guard(new Error('still under')); // 4 in-window, not 5
    expect(exit).not.toHaveBeenCalled();
    guard(new Error('the one that fills it')); // 5 in-window now
    expect(exit).toHaveBeenCalledExactlyOnceWith(1);
  });

  it('accepts non-Error reasons without throwing', () => {
    let t = 0;
    const exit = vi.fn();
    const guard = createRejectionGuard({ limit: 2, windowMs: 1000, now: () => t, exit });
    expect(() => {
      guard('a string reason');
      guard({ weird: true });
    }).not.toThrow();
    expect(exit).toHaveBeenCalledExactlyOnceWith(1);
  });
});
