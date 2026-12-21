import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { ArrowLeft, X } from 'lucide-react';
import { api, fileIsMissing, pickFile, restoreOriginalFile, type Material } from '../../api';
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
          <PdfViewer key={material.id} src={fileUrl} initialPage={page} pageLabel={pageLabel} className="flex-1" />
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
