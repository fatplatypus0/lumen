import { useSyncExternalStore } from 'react';

/**
 * Themes are pure CSS (see `[data-theme]` blocks in index.css). This module only
 * stores the user's choice and stamps `data-theme`/`data-mode` on <html>.
 * The same attributes on any element render a live preview of a theme.
 */
export type Mode = 'light' | 'dark';
export type ThemeId = 'paper' | 'snow' | 'sepia' | 'gray' | 'graphite' | 'midnight' | 'espresso' | 'forest' | 'amoled';
export type PdfLook = 'original' | 'dim' | 'invert';
export type TextSize = 'standard' | 'large' | 'xlarge';

export const THEMES: { id: ThemeId; name: string; mode: Mode; note: string }[] = [
  { id: 'paper', name: 'Paper', mode: 'light', note: 'Warm off-white' },
  { id: 'snow', name: 'Snow', mode: 'light', note: 'Clean neutral white' },
  { id: 'sepia', name: 'Sepia', mode: 'light', note: 'Soft, low-glare cream' },
  { id: 'gray', name: 'Gray', mode: 'dark', note: 'Dim neutral gray' },
  { id: 'graphite', name: 'Graphite', mode: 'dark', note: 'Near-black, high contrast' },
  { id: 'midnight', name: 'Midnight', mode: 'dark', note: 'Deep blue-black' },
  { id: 'espresso', name: 'Espresso', mode: 'dark', note: 'Warm dark brown' },
  { id: 'forest', name: 'Forest', mode: 'dark', note: 'Muted dark green' },
  { id: 'amoled', name: 'AMOLED Black', mode: 'dark', note: 'Pure #000 — page pixels off' },
];

export interface ThemePrefs {
  mode: Mode | 'system';
  light: ThemeId;
  dark: ThemeId;
  pdf: PdfLook;
  textSize: TextSize;
}

const KEY = 'lumen-theme';
/* First visit follows the device (system mode) instead of always booting light —
   an explicit choice is still saved and honoured from then on. */
const DEFAULTS: ThemePrefs = { mode: 'system', light: 'paper', dark: 'graphite', pdf: 'original', textSize: 'standard' };
const media = typeof window !== 'undefined' ? window.matchMedia('(prefers-color-scheme: dark)') : null;

function read(): ThemePrefs {
  try {
    const server = (window as { __LUMEN_THEME__?: Partial<ThemePrefs> })['__LUMEN_THEME__'];
    const p = { ...DEFAULTS, ...(server ?? JSON.parse(localStorage.getItem(KEY) ?? '{}')) } as ThemePrefs;
    const ok = (id: string, mode: Mode) => THEMES.some((t) => t.id === id && t.mode === mode);
    if (!ok(p.light, 'light')) p.light = DEFAULTS.light;
    if (!ok(p.dark, 'dark')) p.dark = DEFAULTS.dark;
    if (!(['standard', 'large', 'xlarge'] as string[]).includes(p.textSize)) p.textSize = DEFAULTS.textSize;
    return p;
  } catch {
    return DEFAULTS;
  }
}

let prefs = read();

/** Saved on the server too: browser storage is tied to the page address, which can change between sessions. */
function save() {
  // a 401 while signed out is fine: syncTheme() runs again right after signing in
  void fetch('/api/appearance', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(prefs) }).catch(() => {});
}
/** Load the theme saved on the server (also called right after signing in on the cloud version). */
export function syncTheme() {
  // dev server / cached page / cloud: ask the server; if it has nothing yet, give it this browser's choice
  void fetch('/api/appearance')
    .then((r) => (r.ok ? r.json() : null))
    .then((saved: Partial<ThemePrefs> | null) => {
      if (saved && saved.mode) {
        if (JSON.stringify({ ...prefs, ...saved }) !== JSON.stringify(prefs)) {
          prefs = { ...prefs, ...saved };
          localStorage.setItem(KEY, JSON.stringify(prefs));
          apply();
          listeners.forEach((l) => l());
        }
      } else if (saved && localStorage.getItem(KEY)) save(); // empty server copy: seed it (not when signed out / offline)
    })
    .catch(() => {});
}
if (typeof window !== 'undefined' && !(window as { __LUMEN_THEME__?: Partial<ThemePrefs> })['__LUMEN_THEME__']) syncTheme();
const listeners = new Set<() => void>();

export const resolvedMode = (p: ThemePrefs = prefs): Mode => (p.mode === 'system' ? (media?.matches ? 'dark' : 'light') : p.mode);
export const activeTheme = (p: ThemePrefs = prefs): ThemeId => (resolvedMode(p) === 'dark' ? p.dark : p.light);

function apply() {
  const el = document.documentElement;
  const mode = resolvedMode();
  el.dataset.mode = mode;
  el.dataset.theme = activeTheme();
  el.dataset.pdf = prefs.pdf;
  el.dataset.textsize = prefs.textSize;
  const paper = getComputedStyle(el).getPropertyValue('--color-paper').trim();
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', paper || '#f6f5f1');
}

let animTimer: ReturnType<typeof setTimeout> | undefined;
export function setPrefs(patch: Partial<ThemePrefs>) {
  prefs = { ...prefs, ...patch };
  const el = document.documentElement;
  if (!matchMedia('(prefers-reduced-motion: reduce)').matches) {
    el.classList.add('theme-anim');
    clearTimeout(animTimer);
    animTimer = setTimeout(() => el.classList.remove('theme-anim'), 320);
  }
  localStorage.setItem(KEY, JSON.stringify(prefs));
  save();
  apply();
  listeners.forEach((l) => l());
}

/** Pick a theme; also switches the mode to that theme's mode (unless following the system and it already matches). */
export function chooseTheme(id: ThemeId) {
  const t = THEMES.find((x) => x.id === id)!;
  const patch: Partial<ThemePrefs> = t.mode === 'dark' ? { dark: id } : { light: id };
  if (!(prefs.mode === 'system' && resolvedMode() === t.mode)) patch.mode = t.mode;
  setPrefs(patch);
}

export const toggleMode = () => setPrefs({ mode: resolvedMode() === 'dark' ? 'light' : 'dark' });

media?.addEventListener('change', () => {
  if (prefs.mode !== 'system') return;
  apply();
  listeners.forEach((l) => l());
});

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};
let snap = { prefs, mode: resolvedMode(), theme: activeTheme() };
const getSnap = () => {
  const mode = resolvedMode();
  const theme = activeTheme();
  if (snap.prefs !== prefs || snap.mode !== mode || snap.theme !== theme) snap = { prefs, mode, theme };
  return snap;
};

export function useTheme() {
  return useSyncExternalStore(subscribe, getSnap);
}

apply();
