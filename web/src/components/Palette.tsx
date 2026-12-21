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
import { t as lt, tf, useLocale } from '../i18n';

type Item = { key: string; label: string; hint: string; to: string; snippet?: string };

// ---------------------------------------------------------------- content search
/** A full-text hit from /api/search. Matches are wrapped in \u0001…\u0002 markers. */
type Hit = { kind: 'page' | 'card' | 'question' | 'concept' | 'guide'; ref: string; deckId: number; deckTitle: string; title: string; snippet: string };

function hitPath(h: Hit): string {
  if (h.kind === 'page') {
    const [mid, page] = h.ref.split(':');
    return paths.file(h.deckId, Number(mid), { page: Number(page) });
  }
  if (h.kind === 'card') return paths.cards(h.deckId);
  if (h.kind === 'question') return paths.practice(h.deckId);
  if (h.kind === 'guide') return paths.guide(h.deckId);
  return paths.deck(h.deckId);
}

/** Render snippet text, turning \u0001…\u0002 marker pairs into highlighter <mark>s. */
function marked(s: string) {
  if (!s.includes('\u0001')) return s;
  return s.split('\u0001').flatMap((part, i) => {
    if (i === 0) return [part];
    const end = part.indexOf('\u0002');
    if (end === -1) return [part];
    return [
      <mark key={i} className="rounded-[2px] bg-mark px-px text-ink">
        {part.slice(0, end)}
      </mark>,
      part.slice(end + 1),
    ];
  });
}

const typing = (e: KeyboardEvent) => ['INPUT', 'TEXTAREA', 'SELECT'].includes((e.target as HTMLElement)?.tagName);

export function CommandPalette() {
  const { locale } = useLocale();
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

  // Full-text content search, debounced; a sequence counter drops stale responses.
  const [hits, setHits] = useState<Hit[]>([]);
  const seq = useRef(0);
  useEffect(() => {
    const q = query.trim();
    if (!open || q.length < 2) {
      setHits([]);
      return;
    }
    const mine = ++seq.current;
    const t = setTimeout(() => {
      api<{ results: Hit[] }>(`/search?q=${encodeURIComponent(q)}`)
        .then((r) => {
          if (seq.current === mine) setHits(r.results);
        })
        .catch(() => {});
    }, 180);
    return () => clearTimeout(t);
  }, [open, query]);

  const items = useMemo<Item[]>(() => {
    const deckId = /^\/deck\/(\d+)/.exec(loc.pathname)?.[1];
    const here: Item[] = deckId
      ? (
          [
            ['nav.overview', paths.deck(Number(deckId))],
            ['nav.savant', paths.savant(Number(deckId))],
            ['nav.practice', paths.practice(Number(deckId))],
            ['nav.flashcards', paths.cards(Number(deckId))],
            ['nav.tests', paths.tests(Number(deckId))],
            ['nav.guide', paths.guide(Number(deckId))],
            ['nav.sources', paths.sources(Number(deckId))],
          ] as const
        ).map(([k, to]) => ({ key: k, label: lt(k), hint: lt('palette.hint.thisDeck'), to }))
      : [];
    const deckItems: Item[] = decks.map((d) => ({ key: `deck-${d.id}`, label: d.title, hint: lt('palette.hint.deck'), to: paths.deck(d.id) }));
    const actions: Item[] = [
      { key: 'a-today', label: lt('nav.today'), hint: lt('palette.hint.go'), to: paths.today() },
      { key: 'a-lib', label: lt('nav.library'), hint: lt('palette.hint.go'), to: paths.library() },
      { key: 'a-new', label: lt('nav.newDeck'), hint: lt('palette.hint.action'), to: paths.newDeck() },
      { key: 'a-cut', label: lt('nav.katana'), hint: lt('palette.hint.tool'), to: paths.cutter() },
      { key: 'a-set', label: lt('nav.settings'), hint: lt('palette.hint.go'), to: paths.settings() },
    ];
    const all = [...here, ...deckItems, ...actions];
    const q = query.trim().toLowerCase();
    const navItems = q ? all.filter((i) => i.label.toLowerCase().includes(q)) : all;
    const content: Item[] = hits.map((h) => ({
      key: `hit-${h.kind}-${h.ref}`,
      label: h.title,
      hint: `${lt(`kind.${h.kind}`)} · ${h.deckTitle}`,
      to: hitPath(h),
      snippet: h.snippet,
    }));
    return [...navItems, ...content];
    // eslint-disable-next-line react-hooks/exhaustive-deps -- locale changes every translated label built above
  }, [decks, locale, query, loc.pathname, hits]);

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
    <div className="fixed inset-0 z-50 bg-ink/25 p-4 pt-[12vh] backdrop-blur-[2px]" onMouseDown={() => setOpen(false)}>
      <div
        role="dialog"
        aria-modal="true"
        aria-label={lt('aria.command.palette')}
        onMouseDown={(e) => e.stopPropagation()}
        className="rise mx-auto flex max-h-[60vh] w-full max-w-lg flex-col overflow-hidden rounded-xl border border-line bg-surface shadow-lg"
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
            placeholder={lt('ph.search.your.pages.cards.questions.or.jump.anywhere')}
            aria-label={lt('aria.search.decks.and.actions')}
            role="combobox"
            aria-expanded={true}
            aria-controls="palette-list"
            aria-activedescendant={items.length ? `palette-item-${sel}` : undefined}
            autoComplete="off"
            className="h-12 w-full bg-transparent text-[14px] outline-none placeholder:text-faint"
          />
          <span className="kbd shrink-0">esc</span>
        </div>
        <div ref={listRef} id="palette-list" role="listbox" aria-label={lt('aria.results')} className="min-h-0 flex-1 overflow-auto p-1.5">
          {items.length === 0 ? (
            <p className="px-3 py-6 text-center text-[13px] text-muted">{tf('palette.noMatch', { query })}</p>
          ) : (
            items.map((item, i) => (
              <button
                key={item.key}
                type="button"
                id={`palette-item-${i}`}
                role="option"
                aria-selected={i === sel}
                data-idx={i}
                onClick={() => go(item)}
                onMouseMove={() => setSel(i)}
                className={`flex w-full items-center justify-between gap-4 rounded-lg px-3 py-2 text-left text-[13.5px] ${i === sel ? 'bg-sunk text-ink' : 'text-ink-2'}`}
              >
                <span className="min-w-0 flex-1">
                  <span className="block truncate">{marked(item.label)}</span>
                  {item.snippet && <span className="mt-0.5 block truncate text-[12px] text-muted">{marked(item.snippet)}</span>}
                </span>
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
    <Modal open={open} onClose={() => setOpen(false)} title={lt('title.keyboard.shortcuts')}>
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
