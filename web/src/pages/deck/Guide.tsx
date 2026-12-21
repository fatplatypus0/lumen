import { useEffect, useMemo, useState, type ReactNode } from 'react';
import type { Components } from 'react-markdown';
import { Md } from '../../components/Rich';
import { api, type Doc } from '../../api';
import { Button, Empty, Loading, Menu, Segmented, Select, useToast, ask } from '../../components/ui';
import { downloadBytes } from '../../pdf';
import { markdownToPdf } from '../../docPdf';
import { loadDocFonts } from '../../docFonts';
import { useDeck, useScopeOptions } from './DeckLayout';
import { MoreHorizontal, BookOpen, PanelLeftClose, PanelLeftOpen } from 'lucide-react';
import { LogoMark } from '../../components/Layout';
import { t } from '../../i18n';

const slug = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/(^-|-$)/g, '');
const text = (n: ReactNode): string => (typeof n === 'string' || typeof n === 'number' ? String(n) : Array.isArray(n) ? n.map(text).join('') : '');
/** Headings keep their slug ids for the scrollspy — defined once, not per render. */
const guideComponents: Components = {
  h2: ({ children }) => (
    <h2 id={slug(text(children))} className="scroll-mt-6">
      {children}
    </h2>
  ),
};
const date = (s: string) => new Date(s.replace(' ', 'T') + 'Z').toLocaleDateString(undefined, { month: 'short', day: 'numeric' });

/* Split a document into its `##` sections (fence-aware, so a "## " inside a
   code block never splits). Each chunk prints as its own table row, and rows
   after the first force a page break — every topic starts on a fresh sheet. */
const printSections = (md: string): string[] => {
  const chunks: string[] = [];
  let cur: string[] = [];
  let fence = false;
  for (const line of md.split('\n')) {
    if (/^\s*(```|~~~)/.test(line)) fence = !fence;
    if (!fence && /^##\s/.test(line) && cur.length) {
      chunks.push(cur.join('\n'));
      cur = [];
    }
    cur.push(line);
  }
  if (cur.length) chunks.push(cur.join('\n'));
  // A title-only preamble shouldn't sit stranded on a page of its own.
  if (chunks.length > 1 && chunks[0].replace(/^#\s.*$/m, '').trim() === '') {
    chunks[1] = chunks[0] + '\n' + chunks[1];
    chunks.shift();
  }
  return chunks;
};

export default function Guide() {
  const { deck } = useDeck();
  const toast = useToast();
  const scope = useScopeOptions();
  const [docs, setDocs] = useState<Doc[] | null>(null);
  const [activeId, setActiveId] = useState<number | null>(null);
  const [kind, setKind] = useState<'guide' | 'summary'>('guide');
  const [materialId, setMaterialId] = useState(0);
  const [instructions, setInstructions] = useState('');
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  // The creator/contents panel folds away so the guide can take the whole page.
  const [panelOpen, setPanelOpen] = useState(() => {
    try {
      return localStorage.getItem('lumen-guide-panel') !== '0';
    } catch {
      return true;
    }
  });
  const setPanel = (v: boolean) => {
    setPanelOpen(v);
    try {
      localStorage.setItem('lumen-guide-panel', v ? '1' : '0');
    } catch {
      /* private mode */
    }
  };

  useEffect(() => {
    api<Doc[]>(`/decks/${deck.id}/docs`)
      .then((d) => {
        setDocs(d);
        setActiveId(d[0]?.id ?? null);
      })
      .catch((e) => {
        setDocs([]); // show the page instead of an endless spinner
        toast((e as Error).message, 'err');
      });
  }, [deck.id, toast]);

  const active = docs?.find((d) => d.id === activeId) ?? null;
  const toc = useMemo(() => (active ? [...active.content.matchAll(/^## (.+)$/gm)].map((m) => m[1].replace(/[*_`]/g, '')) : []), [active]);
  const canGenerate = deck.materials.some((m) => m.status === 'ready');

  // Scrollspy: the Contents list tracks which section is under the reading line.
  const [currentHead, setCurrentHead] = useState<string | null>(null);
  useEffect(() => {
    if (editing !== null || toc.length <= 2) return;
    const main = document.querySelector('main');
    if (!main) return;
    const onScroll = () => {
      let cur: string | null = null;
      for (const h of toc) {
        const el = document.getElementById(slug(h));
        if (el && el.getBoundingClientRect().top <= 140) cur = slug(h);
      }
      setCurrentHead(cur ?? (toc[0] ? slug(toc[0]) : null));
    };
    onScroll();
    main.addEventListener('scroll', onScroll, { passive: true });
    return () => main.removeEventListener('scroll', onScroll);
  }, [toc, editing]);

  const generate = async () => {
    setBusy(true);
    try {
      const d = await api<Doc>(`/decks/${deck.id}/docs`, { body: { kind, materialId: materialId || null, instructions } });
      setDocs((all) => [d, ...(all ?? [])]);
      setActiveId(d.id);
      setEditing(null);
    } catch (e) {
      toast((e as Error).message, 'err');
    } finally {
      setBusy(false);
    }
  };

  const save = async () => {
    if (!active || editing === null) return;
    await api(`/docs/${active.id}`, { method: 'PUT', body: { content: editing } });
    setDocs((all) => all?.map((d) => (d.id === active.id ? { ...d, content: editing } : d)) ?? null);
    setEditing(null);
    toast(t('toast.saved'));
  };

  const label = (d: Doc) => `${d.kind === 'guide' ? 'Study guide' : 'Summary'}${d.material_id ? ` — ${deck.materials.find((m) => m.id === d.material_id)?.name ?? 'source'}` : ''}`;
  const fileName = (d: Doc) => `${deck.title} — ${d.kind === 'guide' ? 'Study guide' : 'Summary'}.md`.replace(/[\\/:*?"<>|]/g, '');

  const showPanel = panelOpen || !active; // never hide the creator when there's nothing to read

  return (
    <div className={`mx-auto grid max-w-6xl gap-10 px-5 pb-24 pt-10 md:px-8 [&>*]:min-w-0 ${showPanel ? 'lg:grid-cols-[260px_1fr]' : ''}`}>
      {showPanel && (
        <aside aria-label={t('aria.guide.create')} className="no-print space-y-8 lg:sticky lg:top-6 lg:self-start">
          <section className="space-y-3">
            <div className="eyebrow">Create</div>
            <Segmented
              size="sm"
              value={kind}
              onChange={setKind}
              options={[
                { value: 'guide', label: 'Study guide' },
                { value: 'summary', label: 'Summary' },
              ]}
            />
            <Select aria-label={t('aria.source.2')} value={materialId} onChange={setMaterialId} options={scope} />
            {deck.ai && (
              <textarea
                className="input min-h-20 text-[13px]"
                placeholder={kind === 'guide' ? 'Optional: “focus on section 4.5”, “add a timeline”…' : 'Optional: “one paragraph per section”…'}
                value={instructions}
                onChange={(e) => setInstructions(e.target.value)}
              />
            )}
            <Button variant="primary" className="w-full" loading={busy} onClick={generate} disabled={!canGenerate}>
              Generate {kind === 'guide' ? 'guide' : 'summary'}
            </Button>
            {busy && deck.ai && <p className="text-[12px] text-muted">Long sources can take a minute.</p>}
          </section>

          {docs && docs.length > 0 && (
            <section>
              <div className="eyebrow mb-2">Documents</div>
              <div className="border-t border-line">
                {docs.map((d) => (
                  <button
                    key={d.id}
                    onClick={() => {
                      setActiveId(d.id);
                      setEditing(null);
                    }}
                    className={`flex w-full items-baseline gap-2 border-b border-line py-2 text-left text-[13px] transition ${d.id === activeId ? 'font-medium text-ink' : 'text-muted hover:text-ink'}`}
                  >
                    {d.id === activeId && <span className="size-1.5 shrink-0 -translate-y-0.5 rounded-full bg-mark-strong" />}
                    <span className="min-w-0 flex-1 truncate">{label(d)}</span>
                    <span className="shrink-0 text-[11.5px] text-faint">{date(d.created_at)}</span>
                  </button>
                ))}
              </div>
            </section>
          )}

          {toc.length > 2 && editing === null && (
            <section>
              <div className="eyebrow mb-2">Contents</div>
              <ol className="space-y-1.5 border-l border-line text-[13px]">
                {toc.map((h) => {
                  const on = currentHead === slug(h);
                  return (
                    <li key={h} className={`-ml-px border-l-2 pl-3 transition-colors ${on ? 'border-mark-strong' : 'border-transparent'}`}>
                      <a href={`#${slug(h)}`} className={`transition-colors ${on ? 'font-medium text-ink' : 'text-muted hover:text-ink'}`}>
                        {h}
                      </a>
                    </li>
                  );
                })}
              </ol>
            </section>
          )}
        </aside>
      )}

      <div>
        {docs === null ? (
          <Loading />
        ) : !active ? (
          <div className="rounded-xl border border-line bg-surface shadow-xs">
            <Empty icon={<BookOpen />} title={t('title.no.study.guide.yet')}>
              {canGenerate ? 'Generate a guide with key terms, the main concepts and self-test questions — every point cited to its page.' : 'Your sources are still being processed.'}
            </Empty>
          </div>
        ) : (
          <article className="print-plain rounded-xl border border-line bg-surface shadow-xs">
            <div className="no-print flex h-12 items-center gap-1 border-b border-line px-4">
              {editing === null ? (
                <>
                  <button
                    type="button"
                    onClick={() => setPanel(!panelOpen)}
                    className="mr-1 rounded-md p-1.5 text-muted hover:bg-sunk hover:text-ink"
                    aria-label={panelOpen ? 'Hide the create panel' : 'Show the create panel'}
                    title={panelOpen ? 'Hide panel — give the guide the whole page' : 'Show the create & contents panel'}
                  >
                    {panelOpen ? <PanelLeftClose className="size-4" strokeWidth={1.75} /> : <PanelLeftOpen className="size-4" strokeWidth={1.75} />}
                  </button>
                  <span className="text-[12px] text-muted">
                    {label(active)} · {date(active.created_at)}
                  </span>
                  <div className="ml-auto flex items-center gap-1">
                    <Button size="sm" variant="ghost" onClick={() => setEditing(active.content)}>
                      Edit
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={async () => {
                        /* The PDF is drawn in-app (pdf-lib) rather than via window.print():
                           browser print engines slice lines at page breaks inside the print
                           frame (Firefox especially). Drawing our own pages guarantees every
                           section starts on a fresh sheet and nothing is ever cut mid-line. */
                        try {
                          const fonts = await loadDocFonts(); // the app's own Newsreader/Inter — null falls back to built-ins
                          const bytes = await markdownToPdf(active.content, { title: fileName(active).replace(/\.md$/, ''), fonts: fonts ?? undefined });
                          downloadBytes(bytes, fileName(active).replace(/\.md$/, '.pdf'));
                        } catch (e) {
                          toast(e instanceof Error ? e.message : 'PDF export failed');
                        }
                      }}
                    >
                      Download PDF
                    </Button>
                    <Menu
                      trigger={
                        <button className="rounded-md p-1.5 text-muted hover:bg-sunk hover:text-ink" aria-label={t('aria.more')}>
                          <MoreHorizontal className="size-4" />
                        </button>
                      }
                      items={[
                        {
                          label: 'Copy as Markdown',
                          onClick: async () => {
                            await navigator.clipboard.writeText(active.content);
                            toast(t('toast.copied'));
                          },
                        },
                        { label: 'Download .md', onClick: () => downloadBytes(new Blob([active.content], { type: 'text/markdown' }), fileName(active)) },
                        { label: 'Print', onClick: () => window.print() },
                        {
                          label: 'Delete',
                          danger: true,
                          onClick: async () => {
                            if (!(await ask('Delete this document?', { body: 'This study document will be removed from the deck.', ok: 'Delete', danger: true }))) return;
                            await api(`/docs/${active.id}`, { method: 'DELETE' });
                            const rest = docs.filter((d) => d.id !== active.id);
                            setDocs(rest);
                            setActiveId(rest[0]?.id ?? null);
                          },
                        },
                      ]}
                    />
                  </div>
                </>
              ) : (
                <>
                  <span className="text-[12px] text-muted">Editing Markdown</span>
                  <div className="ml-auto flex gap-1">
                    <Button size="sm" variant="ghost" onClick={() => setEditing(null)}>
                      Cancel
                    </Button>
                    <Button size="sm" variant="primary" onClick={save}>
                      Save
                    </Button>
                  </div>
                </>
              )}
            </div>
            {editing !== null ? (
              <textarea className="h-[72vh] w-full resize-none bg-transparent p-8 font-mono text-[13px] leading-relaxed outline-none" value={editing} onChange={(e) => setEditing(e.target.value)} />
            ) : (
              /* On screen this table renders as plain blocks; in print its header/footer
                 groups repeat on every page, giving each sheet a top & bottom margin
                 (the real @page vertical margin is 0 to kill the browser's URL header). */
              <table role="presentation" className="print-frame w-full">
                <thead>
                  <tr>
                    <td>
                      <div aria-hidden className="print-frame-gap" />
                    </td>
                  </tr>
                </thead>
                <tbody>
                  {printSections(active.content).map((chunk, i, all) => (
                    <tr key={i} className={i > 0 ? 'print-section' : undefined}>
                      <td>
                        <div className={`prose-doc mx-auto max-w-[68ch] px-6 md:px-12 ${i === 0 ? 'pt-10' : ''} ${i === all.length - 1 ? 'pb-10' : ''}`}>
                          {i === 0 && (
                            /* A small mark of origin on the exported PDF — nothing else. */
                            <div className="print-only" aria-hidden>
                              <span className="mb-8 flex items-center gap-2" style={{ color: '#000' }}>
                                <LogoMark className="h-[16px] w-auto" />
                                <span className="font-serif text-[15px] tracking-[-0.01em]">Lumen</span>
                              </span>
                            </div>
                          )}
                          <Md components={guideComponents}>{chunk}</Md>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr>
                    <td>
                      <div aria-hidden className="print-frame-gap" />
                    </td>
                  </tr>
                </tfoot>
              </table>
            )}
          </article>
        )}
      </div>
    </div>
  );
}
