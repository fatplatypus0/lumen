// @vitest-environment jsdom
/**
 * The browser side of error reporting: window error + unhandledrejection events POST to
 * /api/client-errors with message/stack only, and the per-session cap is enforced.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installClientErrorReporting, reportClientError, resetClientErrorReports } from '../../web/src/client-errors';

function flush(): Promise<void> {
  return new Promise((r) => setTimeout(r, 0));
}

describe('client error reporting', () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    resetClientErrorReports();
    fetchMock = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal('fetch', fetchMock);
    installClientErrorReporting();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  const lastBody = () => JSON.parse(String(fetchMock.mock.calls.at(-1)?.[1]?.body ?? '{}')) as Record<string, string>;

  it('posts window error events with message and stack', async () => {
    const err = new Error('render exploded');
    window.dispatchEvent(Object.assign(new Event('error'), { message: err.message, error: err }));
    await flush();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0][0])).toBe('/api/client-errors');
    const body = lastBody();
    expect(body.kind).toBe('error');
    expect(body.message).toBe('render exploded');
    expect(body.stack).toContain('render exploded');
  });

  it('posts unhandled rejections', async () => {
    const ev = new Event('unhandledrejection');
    Object.defineProperty(ev, 'reason', { value: new Error('promise sank') });
    window.dispatchEvent(ev);
    await flush();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(lastBody().kind).toBe('unhandledrejection');
    expect(lastBody().message).toBe('promise sank');
  });

  it('caps reports per page session', () => {
    for (let i = 0; i < 12; i++) reportClientError('error', `m${i}`);
    expect(fetchMock).toHaveBeenCalledTimes(10);
    // A failed POST must not throw either.
    fetchMock.mockRejectedValueOnce(new Error('offline'));
    expect(() => reportClientError('error', 'after cap already reached')).not.toThrow();
    expect(fetchMock).toHaveBeenCalledTimes(10);
  });

  it('never sends more than 500 chars of message', async () => {
    reportClientError('error', 'x'.repeat(2000));
    await flush();
    expect(lastBody().message).toHaveLength(500);
  });
});
