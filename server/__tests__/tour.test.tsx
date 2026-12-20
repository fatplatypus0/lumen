// @vitest-environment jsdom
// Guided tour: auto-starts once for a fresh visitor, walks steps, persists dismissal,
// stays quiet once seen, and reopens on the Settings replay event.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import Tour, { TOUR_KEY, TOUR_START_EVENT } from '../../web/src/components/Tour';

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.useRealTimers();
});

function renderTour() {
  vi.useFakeTimers();
  const view = render(<Tour />);
  act(() => {
    vi.advanceTimersByTime(800); // past the 700 ms auto-start delay
  });
  return view;
}

describe('Tour', () => {
  it('auto-starts for a first-time visitor and shows step 1 of 6', () => {
    renderTour();
    const popup = screen.getByRole('dialog', { name: 'Welcome tour' });
    expect(popup.textContent).toContain('1 / 6');
    expect(popup.textContent).toContain('Today');
    expect(localStorage.getItem(TOUR_KEY)).toBeNull();
  });

  it('walks forward, back, and persists dismissal on Done', () => {
    renderTour();
    fireEvent.click(screen.getByText('Next'));
    expect(screen.getByRole('dialog').textContent).toContain('2 / 6');
    fireEvent.click(screen.getByText('Back'));
    expect(screen.getByRole('dialog').textContent).toContain('1 / 6');
    for (let i = 0; i < 5; i++) fireEvent.click(screen.getByText('Next'));
    expect(screen.getByRole('dialog').textContent).toContain('6 / 6');
    fireEvent.click(screen.getByText('Done'));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(localStorage.getItem(TOUR_KEY)).toBe('1');
  });

  it('skips via Escape and stores the seen flag', () => {
    renderTour();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(localStorage.getItem(TOUR_KEY)).toBe('1');
  });

  it('stays hidden once the flag is set', () => {
    localStorage.setItem(TOUR_KEY, '1');
    renderTour();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('reopens when Settings dispatches the replay event', () => {
    localStorage.setItem(TOUR_KEY, '1');
    renderTour();
    expect(screen.queryByRole('dialog')).toBeNull();
    act(() => {
      window.dispatchEvent(new CustomEvent(TOUR_START_EVENT));
    });
    expect(screen.getByRole('dialog', { name: 'Welcome tour' })).not.toBeNull();
    fireEvent.click(screen.getByText('Skip'));
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});
