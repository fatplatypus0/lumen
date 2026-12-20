import { useCallback, useEffect, useRef, useState } from 'react';
import { Button } from './ui';

/**
 * First-run guided tour: a modal coach-mark that walks the sidebar, one anchor at a
 * time, and remembers completion in localStorage. Settings can replay it by dispatching
 * the `lumen:tour-start` window event. Anchors are plain `data-tour="…"` attributes —
 * a step whose anchor isn't on the current page (deck sections, before a deck exists)
 * simply shows centered instead of beside the element.
 */
export const TOUR_KEY = 'lumen-tour-seen';
export const TOUR_START_EVENT = 'lumen:tour-start';

interface Step {
  anchor: string;
  title: string;
  body: string;
}

const STEPS: Step[] = [
  { anchor: 'today', title: 'Today', body: 'Your daily plan — reviews, fresh cards and anything falling due. Start every session here.' },
  { anchor: 'library', title: 'Library', body: 'Every deck lives here, with mastery bars and due counts at a glance.' },
  { anchor: 'new-deck', title: 'New deck', body: 'Create a deck, then bring material in: PDFs, slides, notes, a link — or an Anki .apkg.' },
  { anchor: 'sources', title: 'Sources', body: 'Inside a deck, every source lands here and is read into questions, flashcards and a study guide — with page citations.' },
  { anchor: 'practice', title: 'Practice & Flashcards', body: 'Graded practice builds exam readiness; flashcards come back right before you would forget them.' },
  { anchor: 'settings', title: 'Settings', body: 'Themes, reminder time, AI keys and backups live here — along with a button to replay this tour.' },
];

export default function Tour() {
  const [index, setIndex] = useState<number | null>(null);
  const [pos, setPos] = useState<{ top: number; left: number; center: boolean }>({ top: 0, left: 0, center: true });
  const raf = useRef<number | undefined>(undefined);

  const finish = useCallback(() => {
    try {
      localStorage.setItem(TOUR_KEY, '1');
    } catch {
      /* private mode — the tour just won't stay dismissed */
    }
    setIndex(null);
  }, []);

  // First visit: start once the shell has rendered.
  useEffect(() => {
    let seen = false;
    try {
      seen = localStorage.getItem(TOUR_KEY) === '1';
    } catch {
      seen = true;
    }
    if (seen) return;
    const t = setTimeout(() => setIndex(0), 700);
    return () => clearTimeout(t);
  }, []);

  // Replay from Settings.
  useEffect(() => {
    const start = () => setIndex(0);
    window.addEventListener(TOUR_START_EVENT, start);
    return () => window.removeEventListener(TOUR_START_EVENT, start);
  }, []);

  // Esc dismisses.
  useEffect(() => {
    if (index === null) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') finish();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [index, finish]);

  // Place the popup next to the anchor (or centered when it isn't here).
  useEffect(() => {
    if (index === null) return;
    const el = document.querySelector<HTMLElement>(`[data-tour="${STEPS[index].anchor}"]`);
    if (!el) {
      setPos({ top: 0, left: 0, center: true });
      return;
    }
    el.scrollIntoView?.({ block: 'center' });
    const measure = () => {
      const r = el.getBoundingClientRect();
      const top = Math.min(Math.max(16, r.top - 8), Math.max(16, window.innerHeight - 230));
      const left = Math.min(r.right + 14, Math.max(16, window.innerWidth - 336));
      setPos({ top, left, center: false });
    };
    cancelAnimationFrame(raf.current ?? 0);
    if (typeof requestAnimationFrame === 'function') raf.current = requestAnimationFrame(measure);
    else measure();
    return () => cancelAnimationFrame(raf.current ?? 0);
  }, [index]);

  if (index === null) return null;
  const step = STEPS[index];
  const last = index === STEPS.length - 1;
  return (
    <div className="fixed inset-0 z-50" role="dialog" aria-modal="true" aria-label="Welcome tour" data-tour-popup>
      <div className="absolute inset-0 bg-ink/40 backdrop-blur-[1px]" onMouseDown={finish} />
      <div
        className={`absolute w-[320px] rounded-xl border border-line bg-surface p-4 shadow-xl ${pos.center ? 'left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2' : ''}`}
        style={pos.center ? undefined : { top: pos.top, left: pos.left }}
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className="num text-[11px] text-faint">
          {index + 1} / {STEPS.length}
        </div>
        <h3 className="mt-1 font-serif text-[17px] text-ink">{step.title}</h3>
        <p className="mt-1.5 text-[13.5px] leading-relaxed text-muted">{step.body}</p>
        <div className="mt-3.5 flex items-center justify-between gap-2">
          <Button variant="ghost" size="sm" onClick={finish} data-tour-skip>
            Skip
          </Button>
          <div className="flex gap-1.5">
            {index > 0 && (
              <Button variant="ghost" size="sm" onClick={() => setIndex(index - 1)} data-tour-back>
                Back
              </Button>
            )}
            <Button variant="primary" size="sm" onClick={() => (last ? finish() : setIndex(index + 1))} data-tour-next>
              {last ? 'Done' : 'Next'}
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}
