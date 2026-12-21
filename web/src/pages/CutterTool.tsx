import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ArrowLeft } from 'lucide-react';
import { api, type DeckSummary } from '../api';
import { paths } from '../paths';
import { Button, Loading, Modal, Select, Toggle, useToast } from '../components/ui';
import { PdfCutter } from '../components/PdfCutter';
import { PdfViewer } from '../components/PdfViewer';
import { cutPdfBytes, downloadBytes, usePdf } from '../pdf';
import { useTitle } from '../title';
import { t, tf, tn } from '../i18n';

type Result = { bytes: Uint8Array; from: number; to: number; name: string };

/**
 * Standalone cutter — runs entirely in the browser (pdf.js + pdf-lib).
 * Choose "from page __ to page __", cut, and see ONLY the resulting file.
 */
export default function CutterTool() {
  useTitle('Katana');
  const toast = useToast();
  const [file, setFile] = useState<{ name: string; bytes: Uint8Array } | null>(null);
  const [result, setResult] = useState<Result | null>(null);
  const [last, setLast] = useState<{ from: number; to: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const [drag, setDrag] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const { doc, error } = usePdf(file && !result ? file.bytes : null);

  const open = async (f: File | undefined) => {
    if (!f) return;
    if (!(f.type === 'application/pdf' || /\.pdf$/i.test(f.name))) return toast(t('toast.that.isnt.a.pdf'), 'err');
    setResult(null);
    setLast(null);
    setFile({ name: f.name, bytes: new Uint8Array(await f.arrayBuffer()) });
  };

  const cut = async (from: number, to: number) => {
    if (!file) return;
    setBusy(true);
    try {
      const bytes = await cutPdfBytes(file.bytes, from, to);
      setLast({ from, to });
      setResult({ bytes, from, to, name: `${file.name.replace(/\.pdf$/i, '')} (pp. ${from}–${to}).pdf` });
    } catch (e) {
      toast(tf('toast.cant.cut', { msg: (e as Error).message }), 'err');
    } finally {
      setBusy(false);
    }
  };

  if (!file)
    return (
      <div className="mx-auto max-w-2xl px-5 pb-20 pt-16">
        <div className="eyebrow">{t('katana.tool')}</div>
        <h1 className="title mt-2">Katana</h1>
        <p className="mt-3 max-w-lg text-[15px] leading-relaxed text-muted">{t('katana.blurb')}</p>
        <div
          onDragOver={(e) => {
            e.preventDefault();
            setDrag(true);
          }}
          onDragLeave={() => setDrag(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDrag(false);
            void open(e.dataTransfer.files[0]);
          }}
          onClick={() => input.current?.click()}
          role="button"
          tabIndex={0}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              input.current?.click();
            }
          }}
          className={`mt-10 cursor-pointer rounded-xl border border-dashed px-6 py-16 text-center transition ${drag ? 'border-ink bg-surface' : 'border-line-strong bg-surface/60 hover:border-faint hover:bg-surface'}`}
        >
          <div className="text-[15px] font-medium">{t('katana.drop')}</div>
          <div className="mt-1 text-[13px] text-muted">{t('katana.anyLength')}</div>
          <input ref={input} type="file" accept="application/pdf,.pdf" className="hidden" onChange={(e) => void open(e.target.files?.[0])} />
        </div>
      </div>
    );

  if (result)
    return (
      <div className="flex h-full flex-col">
        <div className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-2 border-b border-line bg-surface px-5 py-2.5">
          <button onClick={() => setResult(null)} className="rounded-md p-1.5 text-muted hover:bg-sunk hover:text-ink" aria-label={t('aria.back.to.page.selection')}>
            <ArrowLeft className="size-4" />
          </button>
          <div className="min-w-0 flex-1">
            <div className="truncate text-[14px] font-medium">{result.name}</div>
            <div className="num text-[12px] text-muted">
              {tf('katana.result', {
                n: result.to - result.from + 1,
                pages: tn('cutter.page', result.to - result.from + 1),
                from: result.from,
                to: result.to,
                file: file.name,
                kb: (result.bytes.length / 1024).toFixed(0),
              })}
            </div>
          </div>
          <Button size="sm" variant="ghost" onClick={() => setResult(null)}>
            {t('katana.cutAgain')}
          </Button>
          <SaveToDeck result={result} />
          <Button size="sm" variant="primary" onClick={() => downloadBytes(result.bytes, result.name)}>
            {t('katana.download')}
          </Button>
        </div>
        <div className="shrink-0 border-b border-line bg-mark/40 px-5 py-2 text-[13px]">
          <span className="font-semibold">{t('katana.cutComplete')}</span> {t('katana.newFileOnly')}
        </div>
        <PdfViewer key={`${result.from}-${result.to}-${result.bytes.length}`} src={result.bytes} pageLabel={(n) => `original p. ${result.from + n - 1}`} className="min-h-0 flex-1" />
      </div>
    );

  return (
    <div className="flex h-full flex-col">
      <div className="flex shrink-0 items-center gap-3 border-b border-line bg-surface px-5 py-2.5">
        <button onClick={() => setFile(null)} className="rounded-md p-1.5 text-muted hover:bg-sunk hover:text-ink" aria-label={t('aria.choose.another.file')}>
          <ArrowLeft className="size-4" />
        </button>
        <div className="min-w-0 flex-1 truncate text-[14px] font-medium">{file.name}</div>
        <Button size="sm" variant="ghost" onClick={() => input.current?.click()}>
          {t('katana.openAnother')}
        </Button>
        <input ref={input} type="file" accept="application/pdf,.pdf" className="hidden" onChange={(e) => void open(e.target.files?.[0])} />
      </div>
      {error ? (
        <div className="p-10 text-center text-[13px] text-bad">
          {t('pdf.cantOpen')} {error}
        </div>
      ) : !doc ? (
        <Loading label={t('katana.opening')} />
      ) : (
        <PdfCutter key={file.name} doc={doc} initialFrom={last?.from} initialTo={last?.to} onConfirm={cut} busy={busy} />
      )}
    </div>
  );
}

function SaveToDeck({ result }: { result: Result }) {
  const [open, setOpen] = useState(false);
  const [decks, setDecks] = useState<DeckSummary[]>([]);
  const [deckId, setDeckId] = useState(0);
  const [title, setTitle] = useState(result.name.replace(/\.pdf$/i, ''));
  const [study, setStudy] = useState(true);
  const [busy, setBusy] = useState(false);
  const nav = useNavigate();
  const toast = useToast();

  useEffect(() => {
    if (open) api<DeckSummary[]>('/decks').then(setDecks);
  }, [open]);

  const save = async () => {
    setBusy(true);
    try {
      const form = new FormData();
      form.append('files', new Blob([result.bytes as BlobPart], { type: 'application/pdf' }), result.name);
      form.append('study', study ? '1' : '0');
      if (deckId) {
        const r = await api<{ ids: number[] }>(`/decks/${deckId}/materials`, { form });
        toast(t('toast.saved.to.deck'));
        nav(paths.file(deckId, r.ids[0]));
      } else {
        form.append('title', title || t('nd.untitled'));
        const d = await api<DeckSummary>('/decks', { form });
        nav(paths.deck(d.id));
      }
    } catch (e) {
      toast((e as Error).message, 'err');
      setBusy(false);
    }
  };

  return (
    <>
      <Button size="sm" onClick={() => setOpen(true)}>
        {t('katana.saveToDeck')}
      </Button>
      <Modal open={open} onClose={() => setOpen(false)} title={t('title.save.to.a.deck')}>
        <div className="space-y-5 p-5">
          <Select label={t('katana.deck')} value={deckId} onChange={setDeckId} options={[{ value: 0, label: t('katana.newDeckEllipsis') }, ...decks.map((d) => ({ value: d.id, label: d.title }))]} />
          {!deckId && (
            <label className="block">
              <span className="eyebrow mb-1.5 block">{t('katana.deckName')}</span>
              <input className="input" value={title} onChange={(e) => setTitle(e.target.value)} />
            </label>
          )}
          <Toggle checked={study} onChange={setStudy} label={t('katana.studyToggle')} />
          <div className="flex justify-end gap-2 border-t border-line pt-4">
            <Button variant="ghost" onClick={() => setOpen(false)}>
              {t('action.cancel')}
            </Button>
            <Button variant="primary" loading={busy} onClick={save}>
              {t('action.save')}
            </Button>
          </div>
        </div>
      </Modal>
    </>
  );
}
