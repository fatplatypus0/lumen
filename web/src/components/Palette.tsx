/**
 * ⌘K command palette and the "?" keyboard-shortcut reference.
 *
 * The palette is the keyboard-first way to move around: jump to any deck, any tab of the
 * current deck, or any top-level action. Opened with ⌘K / Ctrl+K, the header search button,
 * or `window.dispatchEvent(new Event('lumen-palette'))`.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { Search } from 'lucide-react';
import { api, type DeckSummary } from '../api';
import { paths } from '../paths';
import { Modal } from './ui';

type Item = { key: string; label: string; hint: string; to: string };

const typing = (e: KeyboardEvent) => ['INPUT', 'TEXTAREA', 'SELECT'].includes((e.target as HTMLElement)?.tagName);

export function CommandPalette() {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [decks, setDecks] = useState<DeckSummary[]>([]);
  const [sel, setSel] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const nav = useNavigate();
  const loc = useLocation();

  // open/close triggers
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setOpen((o) => !o);
      }
    };
    const onOpen = () => setOpen(true);
    window.addEventListener('keydown', onKey);
    window.addEventListener('lumen-palette', onOpen);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('lumen-palette', onOpen);
    };
  }, []);

  useEffect(() => {
    if (!open) return;
    setQuery('');
    setSel(0);
    setTimeout(() => inputRef.current?.focus(), 0);
    api<DeckSummary[]>('/decks')
      .then(setDecks)
      .catch(() => {});
  }, [open]);

  const items = useMemo<Item[]>(() => {
    const deckId = /^\/deck\/(\d+)/.exec(loc.pathname)?.[1];
    const here: Item[] = deckId
      ? (
          [
            ['Overview', paths.deck(Number(deckId))],
            ['Savant', paths.savant(Number(deckId))],
            ['Practice', paths.practice(Number(deckId))],
            ['Flashcards', paths.cards(Number(deckId))],
            ['Tests', paths.tests(Number(deckId))],
            ['Guide', paths.guide(Number(deckId))],
            ['Sources', paths.sources(Number(deckId))],
          ] as const
        ).map(([label, to]) => ({ key: `tab-${label}`, label, hint: 'This deck', to }))
      : [];
    const deckItems: Item[] = decks.map((d) => ({ key: `deck-${d.id}`, label: d.title, hint: 'Deck', to: paths.deck(d.id) }));
    const actions: Item[] = [
      { key: 'a-lib', label: 'Library', hint: 'Go', to: paths.library() },
      { key: 'a-new', label: 'New deck', hint: 'Action', to: paths.newDeck() },
      { key: 'a-cut', label: 'PDF Cutter', hint: 'Tool', to: paths.cutter() },
      { key: 'a-set', label: 'Settings', hint: 'Go', to: paths.settings() },
    ];
    const all = [...here, ...deckItems, ...actions];
    const q = query.trim().toLowerCase();
    return q ? all.filter((i) => i.label.toLowerCase().includes(q)) : all;
  }, [decks, query, loc.pathname]);

  const go = useCallback(
    (item: Item | undefined) => {
      if (!item) return;
      setOpen(false);
      nav(item.to);
    },
    [nav],
  );

  useEffect(() => {
    listRef.current?.querySelector(`[data-idx="${sel}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [sel]);

  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 bg-ink/25 p-4 pt-[12vh]" onMouseDown={() => setOpen(false)}>
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Command palette"
        onMouseDown={(e) => e.stopPropagation()}
        className="rise mx-auto flex max-h-[60vh] w-full max-w-lg flex-col overflow-hidden rounded-xl border border-line bg-surface shadow-[0_24px_64px_-12px_rgba(var(--sh),calc(0.25*var(--sh-k)))]"
      >
        <div className="flex items-center gap-2.5 border-b border-line px-4">
          <Search className="size-4 shrink-0 text-muted" />
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setSel(0);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Escape') setOpen(false);
              if (e.key === 'ArrowDown') {
                e.preventDefault();
                setSel((s) => Math.min(s + 1, items.length - 1));
              }
              if (e.key === 'ArrowUp') {
                e.preventDefault();
                setSel((s) => Math.max(s - 1, 0));
              }
              if (e.key === 'Enter') go(items[sel]);
            }}
            placeholder="Jump to a deck, tab or action…"
            aria-label="Search decks and actions"
            className="h-12 w-full bg-transparent text-[14.5px] outline-none placeholder:text-faint"
          />
          <span className="kbd shrink-0">esc</span>
        </div>
        <div ref={listRef} className="min-h-0 flex-1 overflow-auto p-1.5">
          {items.length === 0 ? (
            <p className="px-3 py-6 text-center text-[13px] text-muted">Nothing matches “{query}”.</p>
          ) : (
            items.map((item, i) => (
              <button
                key={item.key}
                type="button"
                data-idx={i}
                onClick={() => go(item)}
                onMouseMove={() => setSel(i)}
                className={`flex w-full items-center justify-between gap-4 rounded-lg px-3 py-2 text-left text-[13.5px] ${i === sel ? 'bg-sunk text-ink' : 'text-ink-2'}`}
              >
                <span className="min-w-0 truncate">{item.label}</span>
                <span className="shrink-0 text-[11.5px] uppercase tracking-wide text-faint">{item.hint}</span>
              </button>
            ))
          )}
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- shortcut reference
const SHORTCUTS: [string, [string, string][]][] = [
  [
    'Anywhere',
    [
      ['⌘K / Ctrl+K', 'Jump to any deck, tab or action'],
      ['?', 'This shortcut list'],
      ['Esc', 'Close dialogs and menus'],
    ],
  ],
  [
    'Practice & tests',
    [
      ['1–8 / A–H', 'Choose an option'],
      ['T / F', 'True or false'],
      ['↵', 'Check answer · next question'],
    ],
  ],
  [
    'Flashcards',
    [
      ['Space', 'Flip the card'],
      ['1–4', 'Rate: Again · Hard · Good · Easy'],
      ['U', 'Undo the last rating'],
    ],
  ],
  [
    'Savant',
    [
      ['↵', 'Check answer · continue'],
      ['⌘↵ / Ctrl+↵', 'Submit your recall or explanation'],
    ],
  ],
];

export function ShortcutHelp() {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === '?' && !typing(e) && !e.metaKey && !e.ctrlKey) setOpen((o) => !o);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  return (
    <Modal open={open} onClose={() => setOpen(false)} title="Keyboard shortcuts">
      <div className="grid gap-6 p-5 sm:grid-cols-2">
        {SHORTCUTS.map(([section, keys]) => (
          <section key={section}>
            <div className="eyebrow">{section}</div>
            <dl className="mt-2.5 space-y-2">
              {keys.map(([k, what]) => (
                <div key={k} className="flex items-baseline justify-between gap-4 text-[13px]">
                  <dt className="shrink-0">
                    <span className="kbd">{k}</span>
                  </dt>
                  <dd className="text-right text-ink-2">{what}</dd>
                </div>
              ))}
            </dl>
          </section>
        ))}
      </div>
    </Modal>
  );
}
