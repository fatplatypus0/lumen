// @vitest-environment jsdom
/**
 * KaTeX rendering regression: the dependency override bumped katex to 0.19 — formulas
 * from study material must still render, and katex's `trust: false` (our config) must
 * keep blocking \htmlStyle-style markup injection (GHSA-48p4-8qhj-7hf8 class).
 */
import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { Md, MathTex, Rich } from '../../web/src/components/Rich';

describe('math rendering (katex 0.19 via override)', () => {
  it('renders inline $…$ math in short text', () => {
    const { container } = render(<Rich text={'Einstein: $E = mc^2$ always.'} />);
    expect(container.querySelector('.katex')).toBeTruthy();
    expect(container.querySelector('.katex-mathml')).toBeTruthy();
    expect(container.textContent).toContain('Einstein:');
    // The literal dollars are gone — they became rendered math.
    expect(container.textContent).not.toContain('$E = mc^2$');
  });

  it('renders markdown blocks with display math', () => {
    const { container } = render(<Md>{'Speed:\n\n$$v = \\frac{d}{t}$$\n'}</Md>);
    expect(container.querySelector('.katex')).toBeTruthy();
  });

  it('renders chemistry via mhchem', () => {
    const { container } = render(<Rich text={'$\\ce{NH3 + H2O}$'} />);
    expect(container.querySelector('.katex')).toBeTruthy();
    expect(container.textContent).toContain('NH');
  });

  it('trust:false blocks \\htmlStyle markup injection', () => {
    const { container } = render(<MathTex src={'\\htmlStyle{color:red}{pwned}'} />);
    // The attacker style must never become a real attribute — only inert error output
    // (the raw TeX survives in katex's non-rendered <annotation>, which is fine).
    expect(container.querySelector('[style*="color:red"]')).toBeNull();
    // katex still emits its own output (error node inside .katex, throwOnError:false).
    expect(container.querySelector('.katex')).toBeTruthy();
  });
});
