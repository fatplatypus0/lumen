// @vitest-environment jsdom
/**
 * The i18n scaffold: dictionary lookup with English fallback, locale persistence,
 * Intl date/number formatting that actually differs between locales, and the React
 * subscription that re-renders components when the language changes.
 */
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { LOCALES, fmtDate, fmtNumber, getLocale, setLocale, subscribeLocale, t, tf, tn, useLocale } from '../../web/src/i18n';

afterEach(() => {
  cleanup();
  setLocale('en');
});

describe('dictionary', () => {
  it('returns English by default and Spanish after switching', () => {
    expect(getLocale()).toBe('en');
    expect(t('nav.today')).toBe('Today');
    setLocale('es');
    expect(t('nav.today')).toBe('Hoy');
    expect(t('backup.download')).toBe('Descargar copia');
  });

  it('falls back to English, then to the key itself', () => {
    setLocale('es');
    expect(t('does.not.exist')).toBe('does.not.exist');
    expect(t('nav.today')).toBe('Hoy'); // sanity: Spanish set
  });

  it('persists the choice and sets <html lang>', () => {
    setLocale('es');
    expect(localStorage.getItem('lumen-locale')).toBe('es');
    expect(document.documentElement.lang).toBe('es');
    setLocale('en');
    expect(document.documentElement.lang).toBe('en');
  });

  it('notifies subscribers only on real changes', () => {
    let calls = 0;
    const off = subscribeLocale(() => calls++);
    setLocale('es');
    setLocale('es'); // no-op
    off();
    setLocale('en');
    expect(calls).toBe(1);
  });
});

describe('Intl formatting', () => {
  it('formats numbers per locale', () => {
    expect(fmtNumber(1234567)).toBe('1,234,567');
    setLocale('es');
    expect(fmtNumber(1234567)).toBe('1.234.567');
  });

  it('formats dates per locale', () => {
    const d = new Date('2026-12-20T12:00:00Z');
    const en = fmtDate(d, { year: 'numeric', month: 'long', day: 'numeric', timeZone: 'UTC' });
    setLocale('es');
    const es = fmtDate(d, { year: 'numeric', month: 'long', day: 'numeric', timeZone: 'UTC' });
    expect(en).toContain('December');
    expect(es).toContain('diciembre');
    expect(en).not.toBe(es);
  });

  it('never throws on empty or invalid input', () => {
    expect(fmtDate(null)).toBe('—');
    expect(fmtDate('not-a-date')).toBe('—');
  });
});

describe('useLocale (React)', () => {
  it('re-renders the component when the locale changes', () => {
    function Probe() {
      const { locale, t: tr } = useLocale();
      return (
        <span data-testid="probe">
          {locale}:{tr('nav.library')}
        </span>
      );
    }
    render(<Probe />);
    expect(screen.getByTestId('probe').textContent).toBe('en:Library');
    act(() => setLocale('es'));
    expect(screen.getByTestId('probe').textContent).toBe('es:Biblioteca');
  });

  it('exposes every locale in the picker list', () => {
    expect(LOCALES.map((l) => l.id)).toEqual(['en', 'es']);
    expect(LOCALES[1].label).toBe('Español');
  });
});

describe('tf / tn (interpolation and plurals)', () => {
  it('substitutes {vars} into the translated string', () => {
    expect(tf('settings.ai.intro1', { max: 4 })).toContain('Add up to 4 OpenAI-compatible providers');
    setLocale('es');
    expect(tf('settings.ai.intro1', { max: 4 })).toContain('4 proveedores');
  });

  it('picks .one / .other by count, in both languages', () => {
    expect(tn('toast.restored', 1)).toBe('Restored 1 deck');
    expect(tn('toast.restored', 3)).toBe('Restored 3 decks');
    setLocale('es');
    expect(tn('toast.restored', 1)).toBe('Se restauró 1 mazo');
    expect(tn('toast.restored', 3)).toBe('Se restauraron 3 mazos');
  });

  it('falls back to the key (never crashes) for unknown keys', () => {
    expect(tf('no.such.key', { x: 1 })).toBe('no.such.key');
  });
});
