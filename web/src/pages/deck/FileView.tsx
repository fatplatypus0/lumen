import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { ArrowLeft, ChevronLeft, ChevronRight, MessageSquare, Send, X } from 'lucide-react';
import { api, fileIsMissing, pickFile, restoreOriginalFile, type Material, type TutorResponse } from '../../api';
import { paths } from '../../paths';
import { Loading, Segmented, Toggle, btn, useToast } from '../../components/ui';
import { PdfViewer } from '../../components/PdfViewer';
import { PdfCutter } from '../../components/PdfCutter';
import { usePdf } from '../../pdf';
import { useDeck } from './DeckLayout';
import { StatusText, pageInfo } from './Sources';
import { t, tn, tf } from '../../i18n';

export default function FileView() {
  const { materialId } = useParams();
  const { deck, reload } = useDeck();
  const [params] = useSearchParams();
  const nav = useNavigate();
  const toast = useToast();
  const mode: 'view' | 'cut' = params.get('cut') ? 'cut' : 'view';
  const fresh = params.get('fresh') === '1';
  const page = Number(params.get('page')) || undefined;

  const fromDeck = deck.materials.find((m) => m.id === Number(materialId));
  const [material, setMaterial] = useState<Material | null>(fromDeck ?? null);
  const [missing, setMissing] = useState(false);
  // The page tutor is bound to exactly one page: for PDFs the viewer reports the page
  // under the viewport, for text files the panel's stepper drives it.
  const [tutorOpen, setTutorOpen] = useState(false);
  const [currentPage, setCurrentPage] = useState(page ?? 1);
  // Navigating to a different file: the tutor session and page target belong to the old one.
  const fileRef = useRef(materialId);
  useEffect(() => {
    if (fileRef.current !== materialId) {
      fileRef.current = materialId;
      setTutorOpen(false);
      setCurrentPage(page ?? 1);
    }
  }, [materialId, page]);
  useEffect(() => {
    if (fromDeck) setMaterial(fromDeck);
    else
      api<Material>(`/materials/${materialId}`)
        .then(setMaterial)
        .catch(() => setMissing(true));
  }, [materialId, fromDeck]);

  if (missing)
    return (
      <div className="mx-auto max-w-md px-6 py-20 text-center">
        <h1 className="font-serif text-[26px]">{t('fv.notFound')}</h1>
        <Link to={paths.sources(deck.id)} className={btn('primary', 'md', 'mt-6')}>
          {t('fv.backToSources')}
        </Link>
      </div>
    );
  if (!material) return <Loading />;

  const id = deck.id;
  const fileUrl = `/api/materials/${material.id}/file`;
  const parent = material.parent_id ? deck.materials.find((m) => m.id === material.parent_id) : null;
  const base = material.page_from;
  const pageLabel = base ? (n: number) => `original p. ${base + n - 1}` : undefined;
  const go = (m: 'view' | 'cut') => nav(paths.file(id, material.id, { cut: m === 'cut' }), { replace: true });

  return (
    <div className="flex h-full min-h-[560px] flex-col">
      <div className="no-print flex shrink-0 flex-wrap items-center gap-x-4 gap-y-2 border-b border-line bg-surface px-5 py-2.5">
        <Link to={paths.sources(id)} className="rounded-md p-1.5 text-muted hover:bg-sunk hover:text-ink" aria-label={t('aria.back.to.sources')}>
          <ArrowLeft className="size-4" />
        </Link>
        <div className="min-w-0 flex-1">
          <div className="truncate text-[14px] font-medium">{material.name}</div>
          <div className="num flex flex-wrap items-center gap-x-2 text-[12px] text-muted">
            <span>{pageInfo(material)}</span>
            <span className="text-faint">·</span>
            <StatusText m={material} />
            {parent && (
              <>
                <span className="text-faint">·</span>
                <Link to={paths.file(id, parent.id)} className="hover:text-ink hover:underline">
                  {tf('fv.cutFrom', { name: parent.name })}
                </Link>
              </>
            )}
          </div>
        </div>
        {material.kind === 'pdf' && (
          <Segmented
            size="sm"
            value={mode}
            onChange={go}
            options={[
              { value: 'view', label: t('fv.read') },
              { value: 'cut', label: t('fv.cutPages') },
            ]}
          />
        )}
        <div className="flex items-center gap-2">
          <a href={`${fileUrl}?download=1`} className={btn('secondary', 'sm')}>
            {t('katana.download')}
          </a>
          {fileIsMissing(material) && (
            <button
              type="button"
              className={btn('secondary', 'sm')}
              onClick={async () => {
                const f = await pickFile('application/pdf');
                if (!f) return;
                try {
                  await restoreOriginalFile(material.id, f);
                  toast(t('toast.original.file.restored'));
                  location.reload();
                } catch (e) {
                  toast((e as Error).message, 'err');
                }
              }}
            >
              {t('sources.restoreFile')}
            </button>
          )}
          {material.status === 'ready' && (
            <Link to={paths.walk(id, material.id)} className={btn('secondary', 'sm')}>
              {t('nav.walkthrough')}
            </Link>
          )}
          {material.status === 'ready' && (
            <Link to={paths.practice(id, { file: material.id })} className={btn('primary', 'sm')}>
              {t('sources.practiceThis')}
            </Link>
          )}
          {(material.kind === 'text' || material.status === 'ready') && mode === 'view' && (
            <button type="button" className={btn(tutorOpen ? 'primary' : 'secondary', 'sm')} onClick={() => setTutorOpen((v) => !v)} aria-expanded={tutorOpen}>
              <MessageSquare aria-hidden className="mr-1.5 size-3.5" /> {t('tutor.open')}
            </button>
          )}
        </div>
      </div>

      {fresh && mode === 'view' && (
        <div className="no-print flex shrink-0 items-center gap-3 border-b border-line bg-mark/40 px-5 py-2.5 text-[13px]">
          <span className="min-w-0 flex-1">
            <span className="font-semibold">{t('fv.cutComplete')}</span> {t('fv.containsOnly')} {material.page_count} ${tn('fv.pageWord', material.page_count ?? 0)}
            {material.page_from ? tf('fv.pagesOf', { from: material.page_from ?? '', to: material.page_to ?? '' }) : ''}.{material.study ? t('fv.studyOnly') : ''}
          </span>
          <button onClick={() => go('cut')} className="shrink-0 font-medium underline underline-offset-2">
            {t('fv.cutAgain')}
          </button>
          {parent && (
            <Link to={paths.file(id, parent.id)} className="shrink-0 font-medium underline underline-offset-2">
              {t('fv.original')}
            </Link>
          )}
          <button onClick={() => nav(paths.file(id, material.id), { replace: true })} className="rounded p-0.5 hover:bg-mark" aria-label={t('aria.dismiss.2')}>
            <X className="size-3.5" />
          </button>
        </div>
      )}

      <div className="flex min-h-0 flex-1 flex-col sm:flex-row">
        <div className="flex min-h-0 flex-1 flex-col">
          {material.kind === 'text' ? (
            <TextView id={material.id} />
          ) : mode === 'cut' ? (
            <CutMode
              url={fileUrl}
              material={material}
              pageLabel={pageLabel}
              onDone={async (newId) => {
                await reload();
                toast(t('toast.cut.complete'));
                nav(paths.file(id, newId, { fresh: true }));
              }}
            />
          ) : (
            <PdfViewer key={material.id} src={fileUrl} initialPage={page} page={currentPage} onPageChange={setCurrentPage} pageLabel={pageLabel} className="flex-1" />
          )}
        </div>
        {tutorOpen && mode === 'view' && (
          <TutorPanel deckId={id} materialId={material.id} page={currentPage} maxPage={material.page_count ?? 1} onPageChange={setCurrentPage} onClose={() => setTutorOpen(false)} />
        )}
      </div>
    </div>
  );
}

function CutMode({ url, material, pageLabel, onDone }: { url: string; material: Material; pageLabel?: (n: number) => string; onDone: (id: number) => void }) {
  const { doc, error } = usePdf(url);
  const toast = useToast();
  const [study, setStudy] = useState(true);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);

  if (error) return <div className="p-10 text-center text-[13px] text-bad">{error}</div>;
  if (!doc) return <Loading label={t('fv.openingPdf')} />;

  return (
    <PdfCutter
      doc={doc}
      pageLabel={pageLabel}
      busy={busy}
      onConfirm={async (from, to) => {
        setBusy(true);
        try {
          const m = await api<Material>(`/materials/${material.id}/cut`, { body: { from, to, study, name: name.trim() || undefined } });
          onDone(m.id);
        } catch (e) {
          toast((e as Error).message, 'err');
          setBusy(false);
        }
      }}
    >
      <label className="block">
        <span className="mb-1.5 block text-[12px] text-muted">{t('fv.newFileName')}</span>
        <input className="input" placeholder={t('ph.automatic')} value={name} onChange={(e) => setName(e.target.value)} />
      </label>
      <Toggle checked={study} onChange={setStudy} label={t('fv.writeFromPages')} />
      <p className="text-[12px] leading-relaxed text-muted">{t('fv.originalUntouched')}</p>
    </PdfCutter>
  );
}

function TextView({ id }: { id: number }) {
  const [pages, setPages] = useState<{ page_no: number; text: string }[] | null>(null);
  useEffect(() => {
    api<{ pages: { page_no: number; text: string }[] }>(`/materials/${id}/pages`).then((r) => setPages(r.pages));
  }, [id]);
  if (!pages) return <Loading />;
  return (
    <div className="flex-1 overflow-auto bg-canvas px-5 py-8">
      <div className="mx-auto max-w-[68ch] space-y-6">
        {pages.length === 0 && <p className="text-center text-[13px] text-muted">{t('fv.noText')}</p>}
        {pages.map((p) => (
          <div key={p.page_no} className="whitespace-pre-wrap bg-surface px-10 py-10 font-serif text-[16px] leading-[1.7] text-ink-2 shadow-sm">
            <div className="num mb-4 font-sans text-[11px] text-faint">{tf('fv.sectionN', { n: p.page_no })}</div>
            {p.text}
          </div>
        ))}
      </div>
    </div>
  );
}

interface TutorMsg {
  role: 'user' | 'assistant';
  content: string;
  quote?: string | null;
  page?: number;
}

/** One page-bound Socratic session (Tier 3): the server only ever sees this page's text,
 * the model only ever asks questions, and flipping the page drops the conversation. */
function TutorPanel({
  deckId,
  materialId,
  page,
  maxPage,
  onPageChange,
  onClose,
}: {
  deckId: number;
  materialId: number;
  page: number;
  maxPage: number;
  onPageChange: (n: number) => void;
  onClose: () => void;
}) {
  const toast = useToast();
  const [msgs, setMsgs] = useState<TutorMsg[]>([]);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [offline, setOffline] = useState(false);
  const first = useRef(true);
  const pageRef = useRef(page);
  pageRef.current = page;

  const send = async (message: string) => {
    if (busy) return;
    const reqPage = page;
    const history = msgs.map((m) => ({ role: m.role, content: m.content }));
    const text = message.trim();
    if (text) setMsgs((m) => [...m, { role: 'user', content: text }]);
    setBusy(true);
    try {
      const r = await api<TutorResponse>(`/decks/${deckId}/tutor`, { body: { materialId, page: reqPage, history, message: text } });
      if (reqPage !== pageRef.current) return; // the reader moved on — drop the stale turn
      if (r.offline) {
        setOffline(true);
        setMsgs((m) => [...m, ...r.warmups.map((w) => ({ role: 'assistant' as const, content: w.question, quote: w.quote, page: w.page }))]);
      } else {
        setMsgs((m) => [...m, { role: 'assistant', content: r.question, quote: r.quote, page: r.page }]);
      }
    } catch (e) {
      if (reqPage === pageRef.current) toast((e as Error).message, 'err');
    } finally {
      setBusy(false);
    }
  };

  // Mount: open with a first question. Page flip: clear — strictly one page at a time.
  useEffect(() => {
    if (first.current) {
      first.current = false;
      void send('');
    } else {
      setMsgs([]);
      setOffline(false);
      setInput('');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [page]);

  const iconBtn = 'rounded-md p-1.5 text-muted hover:bg-sunk hover:text-ink disabled:opacity-30';

  return (
    <aside className="flex w-full shrink-0 flex-col border-t border-line bg-surface sm:w-[21rem] sm:border-t-0 sm:border-l" aria-label={t('tutor.title')}>
      <div className="flex items-center gap-1 border-b border-line px-3 py-1.5">
        <span className="eyebrow min-w-0 flex-1 truncate">{t('tutor.title')}</span>
        <div className="num flex items-center text-[12px] text-muted">
          <button type="button" className={iconBtn} onClick={() => onPageChange(Math.max(1, page - 1))} disabled={page <= 1} aria-label={t('aria.previous.page')}>
            <ChevronLeft className="size-4" />
          </button>
          <span className="px-0.5">
            {page}/{maxPage}
          </span>
          <button type="button" className={iconBtn} onClick={() => onPageChange(Math.min(maxPage, page + 1))} disabled={page >= maxPage} aria-label={t('aria.next.page')}>
            <ChevronRight className="size-4" />
          </button>
        </div>
        <button type="button" className={iconBtn} onClick={onClose} aria-label={t('tutor.close')}>
          <X className="size-4" />
        </button>
      </div>
      <div className="border-b border-line px-4 py-1.5 text-[11.5px] text-faint">{t('tutor.bound')}</div>
      <div className="min-h-0 flex-1 space-y-3 overflow-auto px-3.5 py-3">
        {msgs.map((m, i) =>
          m.role === 'user' ? (
            <div key={i} className="ml-6 rounded-lg bg-sunk px-3 py-2 text-[13px] leading-relaxed text-ink-2">
              {m.content}
            </div>
          ) : (
            <div key={i} className="mr-4 rounded-lg border border-line bg-paper px-3 py-2.5 text-[13px] leading-relaxed text-ink">
              {m.content}
              <div className="mt-1.5 flex items-center gap-1.5">
                <span className="num shrink-0 rounded-[4px] bg-mark px-1.5 py-px text-[11px] font-medium text-ink">p. {m.page ?? page}</span>
                {m.quote && <span className="min-w-0 truncate text-[11.5px] italic text-faint">“{m.quote}”</span>}
              </div>
            </div>
          ),
        )}
        {busy && <div className="pr-4 text-[12.5px] text-muted">…</div>}
      </div>
      {offline ? (
        <div className="border-t border-line px-4 py-3 text-[12px] leading-relaxed text-muted">{t('tutor.offline')}</div>
      ) : (
        <form
          className="flex items-center gap-2 border-t border-line px-3 py-2.5"
          onSubmit={(e) => {
            e.preventDefault();
            const v = input;
            setInput('');
            void send(v);
          }}
        >
          <input
            className="input min-w-0 flex-1"
            placeholder={t('tutor.placeholder')}
            aria-label={t('tutor.placeholder')}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            disabled={busy}
            maxLength={1500}
          />
          <button type="submit" className={btn('primary', 'sm')} disabled={busy || !input.trim()} aria-label={t('tutor.send')}>
            <Send className="size-3.5" />
          </button>
        </form>
      )}
    </aside>
  );
}
