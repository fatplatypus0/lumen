// @vitest-environment jsdom
/**
 * AuthGate offline behaviour: the last successful /api/session is cached in localStorage,
 * and a transport-level failure (offline reload) reopens on that snapshot instead of the
 * "Can't reach Lumen" screen. HTTP errors (server answered) never fall back to the cache —
 * a live server's verdict wins. Revalidation is wired to the `online` event.
 */
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Session } from '../../web/src/api';
import { AuthGate } from '../../web/src/components/AuthGate';

const CACHE_KEY = 'lumen-session';
const OPEN_SESSION: Session = { authRequired: false, authed: true, locked: false, cloud: false, backups: true, problems: [] };
const LOCKED_SESSION: Session = { authRequired: true, authed: false, locked: false, cloud: true, backups: true, problems: [] };

const ok = (s: Session) => ({ ok: true, status: 200, json: async () => s });
const httpError = (status: number) => ({ ok: false, status, json: async () => ({}) });
const networkDown = () => Promise.reject(new TypeError('Failed to fetch'));

beforeEach(() => {
  localStorage.clear();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('AuthGate', () => {
  it('renders children for an open session and caches it for later', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(ok(OPEN_SESSION)));
    render(
      <AuthGate>
        <div data-testid="app">app</div>
      </AuthGate>,
    );
    expect(await screen.findByTestId('app')).toBeTruthy();
    expect(JSON.parse(localStorage.getItem(CACHE_KEY) ?? '{}').authed).toBe(true);
  });

  it('reopens on the cached session when the network is gone', async () => {
    // First visit online: fills the cache.
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(ok(OPEN_SESSION)));
    const first = render(
      <AuthGate>
        <div data-testid="app">app</div>
      </AuthGate>,
    );
    await screen.findByTestId('app');
    first.unmount();

    // Offline reload: fetch itself rejects (no transport).
    vi.stubGlobal('fetch', vi.fn().mockImplementation(networkDown));
    render(
      <AuthGate>
        <div data-testid="app-offline">app-offline</div>
      </AuthGate>,
    );
    expect(await screen.findByTestId('app-offline')).toBeTruthy();
    expect(screen.queryByText(/can’t reach lumen/i)).toBeNull();
  });

  it('shows the offline sign-in screen on a password instance when the cached session is locked out', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(ok(LOCKED_SESSION)));
    const first = render(<AuthGate>{<div data-testid="app" />}</AuthGate>);
    await waitFor(() => expect(localStorage.getItem(CACHE_KEY)).toBeTruthy());
    first.unmount();

    vi.stubGlobal('fetch', vi.fn().mockImplementation(networkDown));
    render(<AuthGate>{<div data-testid="app" />}</AuthGate>);
    // authRequired && !authed → sign-in form, not the children and not the down screen
    expect(await screen.findByRole('heading', { name: /sign in/i })).toBeTruthy();
    expect(screen.queryByTestId('app')).toBeNull();
    expect(screen.queryByText(/can’t reach lumen/i)).toBeNull();
  });

  it('does not fall back to the cache when the server answers with an error', async () => {
    localStorage.setItem(CACHE_KEY, JSON.stringify(OPEN_SESSION)); // stale "authed" cache
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(httpError(500)));
    render(
      <AuthGate>
        <div data-testid="app">never</div>
      </AuthGate>,
    );
    expect(await screen.findByText(/can’t reach lumen/i)).toBeTruthy();
    expect(screen.queryByTestId('app')).toBeNull();
  });

  it('shows the down screen when offline with no cached session', async () => {
    vi.stubGlobal('fetch', vi.fn().mockImplementation(networkDown));
    render(
      <AuthGate>
        <div data-testid="app">never</div>
      </AuthGate>,
    );
    expect(await screen.findByText(/can’t reach lumen/i)).toBeTruthy();
  });

  it('revalidates as soon as the browser comes back online', async () => {
    // Cached from an earlier visit, currently offline.
    localStorage.setItem(CACHE_KEY, JSON.stringify({ ...OPEN_SESSION, problems: ['offline'] }));
    const fetchMock = vi.fn().mockImplementation(networkDown);
    vi.stubGlobal('fetch', fetchMock);
    render(
      <AuthGate>
        <div data-testid="app">app</div>
      </AuthGate>,
    );
    await screen.findByTestId('app');
    const callsBefore = fetchMock.mock.calls.length;

    // Connection returns → the `online` listener fires load() immediately.
    const fresh: Session = { ...OPEN_SESSION, problems: [] };
    fetchMock.mockImplementation(() => Promise.resolve(ok(fresh)));
    window.dispatchEvent(new Event('online'));
    await waitFor(() => expect(fetchMock.mock.calls.length).toBeGreaterThan(callsBefore));
    await waitFor(() => expect(JSON.parse(localStorage.getItem(CACHE_KEY) ?? '{}').problems).toEqual([]));
  });
});
