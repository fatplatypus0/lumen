/**
 * Tiny i18n scaffold: two locales, dictionary lookups, and locale-aware date/number
 * formatting through Intl. Not a full translation layer — enough to prove the pipeline
 * end to end (Settings picker → every subscribed component re-renders → Intl formats
 * in the chosen locale) and to give the starter strings a real home.
 */
import { useSyncExternalStore } from 'react';

export type Locale = 'en' | 'es';

export const LOCALES: { id: Locale; label: string }[] = [
  { id: 'en', label: 'English' },
  { id: 'es', label: 'Español' },
];

const STRINGS: Record<Locale, Record<string, string>> = {
  en: {
    // sidebar / navigation
    'nav.today': 'Today',
    'nav.library': 'Library',
    'nav.newDeck': 'New deck',
    'nav.settings': 'Settings',
    'nav.katana': 'Katana',
    'nav.collapse': 'Collapse',
    'nav.overview': 'Overview',
    'nav.savant': 'Savant',
    'nav.practice': 'Practice',
    'nav.flashcards': 'Flashcards',
    'nav.walkthrough': 'Walkthrough',
    'nav.tests': 'Tests',
    'nav.insights': 'Insights',
    'nav.guide': 'Guide',
    'nav.sources': 'Sources',
    // home
    'today.title': 'Today',
    'today.plan': 'The plan',
    // settings
    'settings.backup': 'Backup',
    'settings.appearance': 'Appearance',
    'settings.language': 'Language',
    // backup section
    'backup.download': 'Download backup',
    'backup.restore': 'Restore backup',
  },
  es: {
    'nav.today': 'Hoy',
    'nav.library': 'Biblioteca',
    'nav.newDeck': 'Nuevo mazo',
    'nav.settings': 'Ajustes',
    'nav.katana': 'Katana',
    'nav.collapse': 'Contraer',
    'nav.overview': 'Resumen',
    'nav.savant': 'Savant',
    'nav.practice': 'Práctica',
    'nav.flashcards': 'Tarjetas',
    'nav.walkthrough': 'Recorrido',
    'nav.tests': 'Exámenes',
    'nav.insights': 'Progreso',
    'nav.guide': 'Guía',
    'nav.sources': 'Fuentes',
    'today.title': 'Hoy',
    'today.plan': 'El plan',
    'settings.backup': 'Copia de seguridad',
    'settings.appearance': 'Apariencia',
    'settings.language': 'Idioma',
    'backup.download': 'Descargar copia',
    'backup.restore': 'Restaurar copia',
  },
};

const STORAGE_KEY = 'lumen-locale';

function read(): Locale {
  try {
    const v = localStorage.getItem(STORAGE_KEY);
    if (v === 'en' || v === 'es') return v;
  } catch {
    /* private mode / no storage — default English */
  }
  return 'en';
}

let current: Locale = read();
const listeners = new Set<() => void>();

export function getLocale(): Locale {
  return current;
}

export function setLocale(locale: Locale): void {
  if (locale === current) return;
  current = locale;
  try {
    localStorage.setItem(STORAGE_KEY, locale);
  } catch {
    /* ignore */
  }
  if (typeof document !== 'undefined') document.documentElement.lang = locale;
  listeners.forEach((fn) => fn());
}

export function subscribeLocale(fn: () => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

/** Translate a starter key; unknown keys fall back to English, then to the key itself. */
export function t(key: string): string {
  return STRINGS[current][key] ?? STRINGS.en[key] ?? key;
}

/** Locale-aware date (or datetime with timeStyle). Accepts Date, ISO string, or epoch. */
export function fmtDate(value: Date | string | number | null | undefined, opts: Intl.DateTimeFormatOptions = { dateStyle: 'medium' }): string {
  if (value === null || value === undefined || value === '') return '—';
  const d = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(d.getTime())) return '—';
  return new Intl.DateTimeFormat(current, opts).format(d);
}

/** Locale-aware number grouping. */
export function fmtNumber(n: number): string {
  return new Intl.NumberFormat(current).format(n);
}

/** React subscription: components that call t()/fmt* re-render on locale change. */
export function useLocale(): { locale: Locale; setLocale: (l: Locale) => void; t: typeof t; fmtDate: typeof fmtDate; fmtNumber: typeof fmtNumber } {
  // useSyncExternalStore keeps this compatible with React's concurrent rendering.
  const locale = useSyncExternalStore(subscribeLocale, getLocale, () => 'en' as Locale);
  return { locale, setLocale, t, fmtDate, fmtNumber };
}
