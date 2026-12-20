// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import Walkthrough from '../../web/src/pages/deck/Walkthrough';
import WalkthroughHub from '../../web/src/pages/deck/WalkthroughHub';
import { WalkthroughPlanner } from '../../web/src/pages/deck/WalkthroughPlanner';
import { api } from '../../web/src/api';

vi.mock('../../web/src/api', () => ({
  api: vi.fn(),
  fileIsMissing: () => false,
  pickFile: vi.fn(),
  restoreOriginalFile: vi.fn(),
}));
vi.mock('../../web/src/pages/deck/DeckLayout', () => ({
  useDeck: () => ({ deck: { id: 1, title: 'Study deck', materials: [] }, reload: async () => {} }),
}));
vi.mock('../../web/src/components/PdfPage', () => ({ PdfPageView: () => null }));

const mockedApi = vi.mocked(api);
const basePage = {
  page: 1,
  questions: 1,
  state: 'visited',
  correct: 0,
  total: 1,
  explained: 0,
  proved_at: null,
  last_attempt_at: null,
  next_recheck_at: null,
  proof_fresh: true,
  gen_tries: 0,
  gen_last_at: null,
  gen_last_note: null,
  text_chars: 150,
  target_questions: 2,
  coverage: 'few',
  complete: false,
  read_only: false,
  in_progress: false,
  run_state: null,
};
const question = { id: 11, type: 'tf', stem: 'Is this correct?', source_page: 1, level: 1 };
const material = { id: 2, name: 'Study notes', kind: 'text', file_name: null, page_count: 1, page_from: null, page_to: null, status: 'ready' };

function renderWalk() {
  return render(
    createElement(
      MemoryRouter,
      { initialEntries: ['/decks/1/walk/2'] },
      createElement(Routes, null, createElement(Route, { path: '/decks/:deckId/walk/:materialId', element: createElement(Walkthrough) })),
    ),
  );
}

beforeEach(() => {
  mockedApi.mockReset();
  localStorage.clear();
});
afterEach(cleanup);

describe('walkthrough mobile workflow', () => {
  it('starts an unvisited page on the prediction and keeps its source closed', async () => {
    const unvisited = { ...basePage, state: null };
    mockedApi.mockImplementation(async (url: string, options?: { body?: unknown }) => {
      if (url === '/decks/1/walk/2' && !options) return { material, pages: [unvisited], questions: [question] } as never;
      if (url === '/materials/2/pages') return { pages: [{ page_no: 1, text: 'The source text is here.' }] } as never;
      throw new Error(`Unexpected ${url}`);
    });
    const user = userEvent.setup();
    renderWalk();
    await screen.findByText('Take a guess at this one');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Questions & progress' }).getAttribute('aria-pressed')).toBe('true'));
    expect(screen.queryByText('The source text is here.')).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Page 1 (closed)' }));
    expect(screen.queryByText('The source text is here.')).toBeNull();
  });

  it('switches from reading to questions without exposing a closed-book page', async () => {
    mockedApi.mockImplementation(async (url: string, options?: { body?: unknown }) => {
      if (url === '/decks/1/walk/2' && !options) return { material, pages: [basePage], questions: [question] } as never;
      if (url === '/materials/2/pages') return { pages: [{ page_no: 1, text: 'The source text is here.' }] } as never;
      if (url === '/decks/1/walk/2/progress') return { ok: true, page: basePage } as never;
      throw new Error(`Unexpected ${url}`);
    });
    const user = userEvent.setup();
    renderWalk();
    await screen.findByText('The source text is here.');
    expect(screen.getByRole('button', { name: 'Page 1' }).getAttribute('aria-pressed')).toBe('true');
    await user.click(screen.getByRole('button', { name: 'Questions & progress' }));
    await user.click(screen.getByRole('button', { name: 'Start questions' }));
    await waitFor(() => expect(screen.queryByText('The source text is here.')).toBeNull());
    expect(screen.getByRole('button', { name: 'Questions & progress' }).getAttribute('aria-pressed')).toBe('true');
    await user.click(screen.getByRole('button', { name: 'Page 1 (closed)' }));
    expect(screen.queryByText('The source text is here.')).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Show the page — end this run' }));
    await screen.findByText('The source text is here.');
    expect(mockedApi.mock.calls.some(([url, opts]) => url.endsWith('/progress') && (opts?.body as { action?: string })?.action === 'abandon')).toBe(true);
  });

  it('counts a saved question run toward the visit goal', async () => {
    mockedApi.mockImplementation(async (url: string, options?: { body?: unknown }) => {
      if (url === '/decks/1/walk/2' && !options) return { material, pages: [basePage], questions: [question] } as never;
      if (url === '/materials/2/pages') return { pages: [{ page_no: 1, text: 'The source text is here.' }] } as never;
      if (url === '/questions/11/submit') return { correct: true, score: 1, answer: true, source: {} } as never;
      if (url === '/decks/1/walk/2/progress') {
        const action = (options?.body as { action?: string })?.action;
        return { ok: true, page: action === 'finish' ? { ...basePage, state: 'verified', correct: 1, complete: true } : basePage } as never;
      }
      throw new Error(`Unexpected ${url}`);
    });
    const user = userEvent.setup();
    renderWalk();
    await screen.findByText('The source text is here.');
    await user.click(screen.getByRole('button', { name: 'Questions & progress' }));
    await user.click(screen.getByRole('button', { name: 'Start questions' }));
    await user.click(screen.getByRole('button', { name: /I don’t know — show choices/ }));
    await user.click(screen.getByRole('button', { name: /True/ }));
    await user.click(screen.getByRole('button', { name: /Check answer/ }));
    await user.click(await screen.findByRole('button', { name: /Finish/ }));
    await screen.findByText(/Page check passed/);
    expect(screen.getByText(/1\/5 pages worked this visit/)).toBeTruthy();
  });

  it('counts a read-only page in the visit goal without calling it tested', async () => {
    const noQuestions = { ...basePage, questions: 0, total: 0, state: null, read_only: true, coverage: 'none' };
    mockedApi.mockImplementation(async (url: string, options?: { body?: unknown }) => {
      if (url === '/decks/1/walk/2' && !options) return { material, pages: [noQuestions], questions: [] } as never;
      if (url === '/materials/2/pages') return { pages: [{ page_no: 1, text: 'Read this page.' }] } as never;
      if (url === '/decks/1/walk/2/progress') return { ok: true, page: { ...noQuestions, state: 'visited', complete: true } } as never;
      throw new Error(`Unexpected ${url}`);
    });
    const user = userEvent.setup();
    renderWalk();
    await screen.findByText('Read this page.');
    await user.click(screen.getByRole('button', { name: 'Questions & progress' }));
    await user.click(screen.getByRole('button', { name: 'Mark page as read' }));
    await screen.findByText(/no active questions and is not currently tested/i);
    expect(screen.getByText(/1\/5 pages worked this visit/)).toBeTruthy();
  });
});

describe('keyboard answering', () => {
  it('accepts letter keys after the recall gate opens the choices', async () => {
    // Regression: the keydown effect omitted recallDone from its deps, so after
    // "Show the choices" the listener still saw recallActive=true and swallowed
    // every key until the next mouse click.
    mockedApi.mockImplementation(async (url: string, options?: { body?: unknown }) => {
      if (url === '/decks/1/walk/2' && !options) return { material, pages: [basePage], questions: [question] } as never;
      if (url === '/materials/2/pages') return { pages: [{ page_no: 1, text: 'The source text is here.' }] } as never;
      if (url === '/questions/11/submit') return { correct: true, score: 1, answer: true, source: {} } as never;
      if (url === '/decks/1/walk/2/progress') return { ok: true, page: basePage } as never;
      throw new Error(`Unexpected ${url}`);
    });
    const user = userEvent.setup();
    const { container } = renderWalk();
    await screen.findByText('The source text is here.');
    await user.click(screen.getByRole('button', { name: 'Questions & progress' }));
    await user.click(screen.getByRole('button', { name: 'Start questions' }));
    const recallBox = container.querySelector('[data-recall]') as HTMLTextAreaElement;
    await user.type(recallBox, 'typed recall answer');
    await user.click(screen.getByRole('button', { name: /Show the choices/ }));
    const checkBefore = screen.getByRole('button', { name: /Check answer/ }) as HTMLButtonElement;
    expect(checkBefore.disabled).toBe(true);
    await user.keyboard('t'); // tf question: T selects True — must work with no mouse click since the gate
    await waitFor(() => expect((screen.getByRole('button', { name: /Check answer/ }) as HTMLButtonElement).disabled).toBe(false));
    await user.keyboard('{Enter}'); // check via keyboard too
    await screen.findByRole('button', { name: /Finish/ });
    expect(mockedApi.mock.calls.some(([u]) => String(u).endsWith('/questions/11/submit'))).toBe(true);
  });
});

describe('alternate practice', () => {
  it('keeps the source closed and finishes without changing page progress', async () => {
    const checked = { ...basePage, state: 'verified', correct: 1, complete: true, explained: 1 };
    mockedApi.mockImplementation(async (url: string, options?: { body?: unknown }) => {
      if (url === '/decks/1/walk/2' && !options) return { material, pages: [checked], questions: [question] } as never;
      if (url === '/materials/2/pages') return { pages: [{ page_no: 1, text: 'The source text is here.' }] } as never;
      if (url.endsWith('/alternatives')) return { questions: [{ ...question, id: 12, stem: 'A different question?' }], message: null } as never;
      if (url === '/questions/12/submit') return { correct: true, score: 1, answer: true, source: {} } as never;
      throw new Error(`Unexpected ${url}`);
    });
    const user = userEvent.setup();
    renderWalk();
    await screen.findByRole('button', { name: 'Try different questions' });
    await user.click(screen.getByRole('button', { name: 'Try different questions' }));
    await screen.findByText('A different question?');
    expect(screen.queryByText('The source text is here.')).toBeNull();
    await user.click(screen.getByRole('button', { name: /I don’t know — show choices/ }));
    await user.click(screen.getByRole('button', { name: /True/ }));
    await user.click(screen.getByRole('button', { name: /Check answer/ }));
    await user.click(await screen.findByRole('button', { name: /Finish/ }));
    expect(screen.getByText(/Alternate practice: 1 of 1 correct. This did not change your page check/)).toBeTruthy();
    expect(mockedApi.mock.calls.some(([url]) => url.endsWith('/progress'))).toBe(false);
    const submission = mockedApi.mock.calls.find(([url]) => url === '/questions/12/submit');
    expect(submission?.[1]?.body).toMatchObject({ context: 'walk-extra' });
  });

  it('ends practice when the learner shows the page', async () => {
    const checked = { ...basePage, state: 'verified', correct: 1, complete: true, explained: 1 };
    mockedApi.mockImplementation(async (url: string, options?: { body?: unknown }) => {
      if (url === '/decks/1/walk/2' && !options) return { material, pages: [checked], questions: [question] } as never;
      if (url === '/materials/2/pages') return { pages: [{ page_no: 1, text: 'The source text is here.' }] } as never;
      if (url.endsWith('/alternatives')) return { questions: [{ ...question, id: 12, stem: 'A different question?' }], message: null } as never;
      throw new Error(`Unexpected ${url}`);
    });
    const user = userEvent.setup();
    renderWalk();
    await user.click(await screen.findByRole('button', { name: 'Try different questions' }));
    await screen.findByText('A different question?');
    await user.click(screen.getByRole('button', { name: 'Page 1 (closed)' }));
    await user.click(screen.getByRole('button', { name: 'Show the page — end practice' }));
    await screen.findByText('The source text is here.');
    expect(screen.queryByText('A different question?')).toBeNull();
  });
});

describe('walkthrough hub loading errors', () => {
  it('offers a retry instead of treating a failed request as an empty list', async () => {
    mockedApi.mockRejectedValueOnce(new Error('Network unavailable')).mockResolvedValueOnce([] as never);
    const user = userEvent.setup();
    render(createElement(MemoryRouter, null, createElement(WalkthroughHub)));
    await screen.findByRole('alert');
    expect(screen.getByText('Network unavailable')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    await screen.findByText('No sources to walk yet');
    expect(mockedApi).toHaveBeenCalledTimes(2);
  });
});

describe('session planner controls', () => {
  it('lets a learner choose a goal, jump to a range, and revisit weak pages', async () => {
    const onGoal = vi.fn();
    const onJump = vi.fn();
    const onWeak = vi.fn();
    const pages = Array.from({ length: 12 }, (_, i) => ({ page: i + 1, state: i === 4 ? ('shaky' as const) : null, read_only: false, proof_fresh: true }));
    const user = userEvent.setup();
    render(createElement(WalkthroughPlanner, { pages, current: 0, goal: 5, worked: 1, locked: false, onGoal, onJump, onWeak, onReset: vi.fn(), onResetWalk: vi.fn() }));
    await user.click(screen.getByText(/Session plan/));
    await user.selectOptions(screen.getByLabelText('Pages to work this visit'), '10');
    await user.selectOptions(screen.getByLabelText('Page range (not chapters)'), '10');
    await user.click(screen.getByRole('button', { name: 'Review weak pages (1)' }));
    expect(onGoal).toHaveBeenCalledWith(10);
    expect(onJump).toHaveBeenCalledWith(10);
    expect(onWeak).toHaveBeenCalledOnce();
  });
});
