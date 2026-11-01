import { useEffect, useRef, useState } from 'react';

const reduced = () => typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches;

/**
 * Animate an integer toward `target` (ease-out cubic). Big numbers *arriving* — the
 * readiness %, a test score — read as measured rather than printed. Respects
 * prefers-reduced-motion by snapping straight to the target.
 */
export function useCountUp(target: number, ms = 700): number {
  const [value, setValue] = useState(() => (reduced() ? target : 0));
  const current = useRef(value);
  useEffect(() => {
    if (reduced() || current.current === target) {
      current.current = target;
      setValue(target);
      return;
    }
    const from = current.current;
    const start = performance.now();
    let raf = requestAnimationFrame(function tick(now) {
      const t = Math.min(1, (now - start) / ms);
      const eased = 1 - (1 - t) ** 3;
      const v = Math.round(from + (target - from) * eased);
      current.current = v;
      setValue(v);
      if (t < 1) raf = requestAnimationFrame(tick);
    });
    return () => cancelAnimationFrame(raf);
  }, [target, ms]);
  return value;
}

/**
 * True once the app's scroll container (<main>) has scrolled past `threshold`.
 * Used to deepen sticky bars with a shadow only when content actually slides under them.
 */
export function useMainScrolled(threshold = 6): boolean {
  const [scrolled, setScrolled] = useState(false);
  useEffect(() => {
    const el = document.querySelector('main');
    if (!el) return;
    const onScroll = () => setScrolled(el.scrollTop > threshold);
    onScroll();
    el.addEventListener('scroll', onScroll, { passive: true });
    return () => el.removeEventListener('scroll', onScroll);
  }, [threshold]);
  return scrolled;
}
