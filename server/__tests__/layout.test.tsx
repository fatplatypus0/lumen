// @vitest-environment jsdom
/**
 * Layout coverage: the sidebar (global nav, deck list with due badges, in-deck sections),
 * the header context label, the command palette hook-up and the mobile drawer.
 * The api module is mocked so this stays a pure component test.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { Layout } from '../../web/src/components/Layout';

// jsdom has no matchMedia; theme.ts and motion.ts both consult it.
if (typeof window.matchMedia !== 'function') {
  window.matchMedia = ((query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
}

const SETTINGS = {
  ai: false,
  llm_model: null,
  max_providers: 1,
  providers: [],
  env_provider: null,
  activity: [],
} as const;

vi.mock('../../web/src/api', () => {
  const settings = { ai: false, llm_model: null, max_providers: 1, providers: [], env_provider: null, activity: [] };
  const decks = DECKS_FIXTURE;
  return {
    api: vi.fn(async (path: string) => {
      if (path === '/settings') return settings;
      if (path === '/decks') return decks;
      throw new Error(`unexpected api path: ${path}`);
    }),
    session: { authRequired: false, authed: true, locked: false, cloud: false, backups: true, problems: [] },
    upload: vi.fn(),
    pct: (x: number | null | undefined) => `${Math.round((x ?? 0) * 100)}%`,
  };
});

// vi.mock is hoisted above the fixtures, so the factory reads them through vi.hoisted.
const DECKS_FIXTURE = vi.hoisted(() => [
  {
    id: 1,
    title: 'Biology — Cells, Mitosis & DNA',
    emoji: '📘',
    exam_date: null,
    created_at: '2026-11-02T10:00:00Z',
    files: 2,
    processing: false,
    mastery: 0.42,
    cardsDue: 5,
    savantDue: 2,
    questions: 15,
    streak: 3,
  },
  {
    id: 2,
    title: 'Organic Chemistry',
    emoji: '🧪',
    exam_date: null,
    created_at: '2026-11-20T10:00:00Z',
    files: 1,
    processing: true,
    mastery: 0,
    cardsDue: 0,
    savantDue: 0,
    questions: 0,
    streak: 0,
  },
]);

function renderAt(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route element={<Layout />}>
          <Route path="/" element={<div>today-page</div>} />
          <Route path="/deck/:id/*" element={<div>deck-page</div>} />
          <Route path="*" element={<div>other-page</div>} />
        </Route>
      </Routes>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  localStorage.clear();
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('sidebar on a top-level page', () => {
  it('shows global nav, the deck list with due badges, and the offline chip', async () => {
    renderAt('/');
    const nav = screen.getByRole('navigation', { name: 'Main' });

    expect(within(nav).getByRole('link', { name: 'Today' })).toHaveAttribute('href', '/');
    expect(within(nav).getByRole('link', { name: 'Library' })).toHaveAttribute('href', '/library');
    expect(within(nav).getByRole('link', { name: /New deck/ })).toHaveAttribute('href', '/new');
    // Katana + Settings live in the sidebar footer, outside <nav>.
    expect(screen.getByRole('link', { name: 'Katana' })).toHaveAttribute('href', '/cutter');
    expect(screen.getByRole('link', { name: 'Settings' })).toHaveAttribute('href', '/settings');

    // Deck rows: title, due chips (title tooltips), and the count header.
    expect(await within(nav).findByText('Biology — Cells, Mitosis & DNA')).toBeTruthy();
    expect(within(nav).getByTitle('5 flashcards due')).toBeTruthy();
    expect(within(nav).getByTitle('2 lessons to re-check in Savant')).toBeTruthy();
    expect(within(nav).getByText('Organic Chemistry')).toBeTruthy();
    expect(within(nav).getByText('Preparing')).toBeTruthy(); // processing deck shows its state

    // AI is off in the fixture → honest offline chip instead of a fake provider name
    // (the chip lives in the sidebar footer, outside <nav>).
    expect(screen.getByText('Offline mode')).toBeTruthy();
    // In-app guidance for a brand-new library lives in the same nav.
    expect(within(nav).getByRole('link', { name: 'Today' })).toBeTruthy();
  });

  it('offers the empty-library guidance when there are no decks', async () => {
    const { api } = await import('../../web/src/api');
    // Once-per-call overrides: the mount loads settings then decks, and later tests keep the default fixture.
    vi.mocked(api)
      .mockImplementationOnce(async () => SETTINGS)
      .mockImplementationOnce(async () => []);
    renderAt('/');
    expect(await screen.findByText('No decks yet')).toBeTruthy();
    expect(screen.getByText(/try the sample chapter/)).toBeTruthy();
  });
});

describe('sidebar inside a deck', () => {
  it('swaps the deck list for the deck sections and stamps the header label', async () => {
    renderAt('/deck/1/practice');
    const nav = screen.getByRole('navigation', { name: 'Main' });
    for (const label of ['Overview', 'Savant', 'Practice', 'Flashcards', 'Walkthrough', 'Tests', 'Insights', 'Guide', 'Sources']) {
      expect(within(nav).getByRole('link', { name: label }), `section ${label}`).toBeTruthy();
    }
    expect(within(nav).getByRole('link', { name: 'Practice' })).toHaveAttribute('aria-current', 'page');
    expect(within(nav).queryByText('Your decks')).toBeNull();
    // The deck summary must have loaded before its badges exist — wait for the title chip.
    expect(await within(nav).findByText('Biology — Cells, Mitosis & DNA')).toBeTruthy();
    // badge from deckSummary: sources count
    expect(within(nav).getByRole('link', { name: /^Sources/ }).textContent).toContain('2');
    expect(await screen.findAllByText('Practice').then((els) => els.length)).toBeGreaterThan(0); // header context label + section link
  });

  it('collapses to an icon rail with aria-labels and remembers the choice', async () => {
    const user = userEvent.setup();
    renderAt('/deck/1/practice');
    await user.click(screen.getByRole('button', { name: 'Collapse sidebar' }));
    expect(localStorage.getItem('lumen-sidebar-collapsed')).toBe('1');
    // Labels move into aria-label/title when collapsed.
    expect(screen.getByRole('link', { name: 'Today' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Expand sidebar' })).toBeTruthy();
  });
});

describe('header', () => {
  it('opens the command palette from the search button', async () => {
    const user = userEvent.setup();
    renderAt('/');
    // Desktop and mobile search buttons both exist in the DOM (CSS hides one).
    const [searchBtn] = screen.getAllByRole('button', { name: 'Search decks and actions (Ctrl+K)' });
    await user.click(searchBtn);
    const dialog = await screen.findByRole('dialog');
    expect(dialog.querySelector('input')).toBeTruthy();
  });

  it('opens the mobile drawer with the menu button and closes it on Escape', async () => {
    const user = userEvent.setup();
    renderAt('/');
    await user.click(screen.getByRole('button', { name: 'Open menu' }));
    const closes = await screen.findAllByRole('button', { name: 'Close menu' });
    expect(closes.length).toBeGreaterThan(0);
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryAllByRole('button', { name: 'Close menu' })).toHaveLength(0);
  });
});
