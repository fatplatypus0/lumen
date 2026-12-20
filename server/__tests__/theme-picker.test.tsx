// @vitest-environment jsdom
/**
 * ThemePicker + theme module coverage: preview swatches carry the right data attributes,
 * the Settings grid offers all nine themes (AMOLED included), picking one stamps <html>,
 * and the choice survives a reload via localStorage.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { AppearanceSettings, ThemeMenu, ThemePreview } from '../../web/src/components/ThemePicker';
import { THEMES, chooseTheme, setPrefs, syncTheme } from '../../web/src/theme';

// jsdom has no matchMedia; theme.ts resolves system mode through it.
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

beforeEach(() => {
  localStorage.clear();
  // Reset module-level prefs to defaults so tests can't leak a picked theme into each other.
  setPrefs({ mode: 'system', light: 'paper', dark: 'graphite', pdf: 'original', textSize: 'standard' });
  document.documentElement.removeAttribute('data-theme');
  document.documentElement.removeAttribute('data-mode');
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('ThemePreview', () => {
  it('renders a live miniature stamped with its theme and mode', () => {
    const { container } = render(<ThemePreview id="amoled" mode="dark" className="h-32 w-full" />);
    const mini = container.querySelector('[data-theme="amoled"]');
    expect(mini).toBeTruthy();
    expect(mini).toHaveAttribute('data-mode', 'dark');
    expect(container.querySelector('[data-theme="paper"]')).toBeNull();
  });
});

describe('AppearanceSettings', () => {
  /** Theme cards carry no aria-label (WCAG 2.5.3: the visible name IS the accessible
   *  name), so match the card whose name starts with the theme's title. */
  const card = (name: string) => screen.getByRole('button', { name: new RegExp(`^${name.replace(/[.*+?^${}()|[\\]\\\\]/g, '\\$&')}`) });

  it('lists every theme with an accessible name, AMOLED included', () => {
    render(<AppearanceSettings />);
    for (const t of THEMES) {
      expect(card(t.name), t.name).toBeTruthy();
    }
    expect(THEMES).toHaveLength(9);
    expect(THEMES.some((t) => t.id === 'amoled')).toBe(true);
  });

  it('marks the current light/dark picks as selected', () => {
    render(<AppearanceSettings />);
    // Defaults: light=paper, dark=graphite; system resolves to light in jsdom.
    expect(card('Paper')).toHaveAttribute('aria-pressed', 'true');
    expect(card('Graphite')).toHaveAttribute('aria-pressed', 'true');
    expect(card('AMOLED Black')).toHaveAttribute('aria-pressed', 'false');
  });

  it('switches the dark theme when a dark card is picked', async () => {
    const user = userEvent.setup();
    render(<AppearanceSettings />);
    await user.click(card('AMOLED Black'));
    expect(document.documentElement.getAttribute('data-theme')).toBe('amoled');
    expect(document.documentElement.getAttribute('data-mode')).toBe('dark');
    const saved = JSON.parse(localStorage.getItem('lumen-theme') ?? '{}');
    expect(saved.dark).toBe('amoled');
    expect(card('AMOLED Black')).toHaveAttribute('aria-pressed', 'true');
    expect(card('Graphite')).toHaveAttribute('aria-pressed', 'false');
  });
});

describe('ThemeMenu', () => {
  it('opens from the header button and applies a theme from the grid', async () => {
    const user = userEvent.setup();
    // The menu footer links to Settings → needs a router context.
    render(
      <MemoryRouter>
        <ThemeMenu />
      </MemoryRouter>,
    );
    const trigger = screen.getByRole('button', { name: 'Theme' });
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    await user.click(trigger);
    expect(trigger).toHaveAttribute('aria-expanded', 'true');
    await user.click(await screen.findByText('AMOLED Black'));
    expect(document.documentElement.getAttribute('data-theme')).toBe('amoled');
    expect(document.documentElement.getAttribute('data-mode')).toBe('dark');
  });
});

describe('theme module', () => {
  it('chooseTheme stamps <html> and persists to localStorage', () => {
    chooseTheme('midnight');
    expect(document.documentElement.getAttribute('data-theme')).toBe('midnight');
    expect(document.documentElement.getAttribute('data-mode')).toBe('dark');
    const saved = JSON.parse(localStorage.getItem('lumen-theme') ?? '{}');
    expect(saved.dark).toBe('midnight');
  });

  it('mode changes stamp data-mode independently of the theme', () => {
    chooseTheme('sepia');
    expect(document.documentElement.getAttribute('data-theme')).toBe('sepia');
    setPrefs({ mode: 'dark' });
    expect(document.documentElement.getAttribute('data-mode')).toBe('dark');
    // dark slot default is graphite → active theme follows the mode.
    expect(document.documentElement.getAttribute('data-theme')).toBe('graphite');
    setPrefs({ mode: 'light' });
    expect(document.documentElement.getAttribute('data-theme')).toBe('sepia');
  });

  it('syncTheme survives an unreachable server without touching the choice', async () => {
    chooseTheme('forest');
    // fetch('/api/appearance') rejects in jsdom (no server) — the module must swallow it.
    syncTheme();
    await new Promise((r) => setTimeout(r, 10));
    expect(document.documentElement.getAttribute('data-theme')).toBe('forest');
  });
});
