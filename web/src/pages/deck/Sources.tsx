import { useLocale, t as mt, tn, tf } from '../../i18n';
import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { FilePlus2, MoreHorizontal } from 'lucide-react';
import { api, fileIsMissing, isBusy, pickFile, restoreOriginalFile, type Material } from '../../api';
import { paths } from '../../paths';
import { Button, Empty, Menu, Meter, Modal, Spinner, Toggle, useToast, ask } from '../../components/ui';
import { UploadList, appendUploads, useUploads } from '../../components/UploadList';
import { useDeck } from './DeckLayout';

export function StatusText({ m }: { m: Material }) {
  if (m.status === 'ready') return <span className="text-ink-2">{mt('sources.statusReady')}</span>;
  if (m.status === 'stored') return <span className="text-muted">{mt('sources.statusStored')}</span>;
  if (m.status === 'error') return <span className="text-bad">{mt('sources.statusFailed')}</span>;
  return (
    <span className="inline-flex items-center gap-1.5 text-ink-2">
      <Spinner className="size-3" />
      {m.status === 'generating' ? tf('sources.writingQ', { pct: Math.round(m.progress * 100) }) : m.status === 'extracting' ? mt('sources.readingPages') : mt('sources.queued')}
    </span>
  );
}

export function pageInfo(m: Material) {
  if (m.kind === 'pptx') return `${m.page_count ?? '?'} ${tn('sources.slides', m.page_count ?? 0)}`;
  if (m.kind === 'docx') return mt('sources.wordDoc');
  if (m.kind !== 'pdf') return mt('sources.text');
  const n = `${m.page_count ?? '?'} ${tn('sources.pages', m.page_count ?? 0)}`;
  return m.page_from && m.page_to ? `${n} ${tf('sources.originalPp', { from: m.page_from, to: m.page_to })}` : n;
}

export default function Sources() {
  const { t, fmtNumber } = useLocale();
  const { deck, reload } = useDeck();
  const toast = useToast();
  const [adding, setAdding] = useState(false);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [ankiBusy, setAnkiBusy] = useState(false);
  const [link, setLink] = useState('');
  const [linkBusy, setLinkBusy] = useState(false);
  const uploads = useUploads();
  const nav = useNavigate();
  const id = deck.id;

  const add = async () => {
    setBusy(true);
    try {
      const form = new FormData();
      appendUploads(form, uploads.items);
      if (text.trim()) form.append('text', text.trim());
      await api(`/decks/${id}/materials`, { form });
      uploads.clear();
      setText('');
      setAdding(false);
      toast(t('toast.added.processing.now'));
      void reload();
    } catch (e) {
      toast((e as Error).message, 'err');
    } finally {
      setBusy(false);
    }
  };

  const importAnki = async () => {
    const f = await pickFile('.apkg,application/apkg');
    if (!f) return;
    setAnkiBusy(true);
    try {
      const form = new FormData();
      form.append('file', f);
      const r = await api<{ imported: number; skipped: number }>(`/decks/${id}/import-anki`, { form });
      setAdding(false);
      toast(tn('toast.imported', r.imported) + (r.skipped ? tf('toast.imported.skipped', { m: r.skipped }) : ''));
      void reload();
    } catch (e) {
      toast((e as Error).message, 'err');
    } finally {
      setAnkiBusy(false);
    }
  };

  const importFromLink = async () => {
    const url = link.trim();
    if (!url) return;
    setLinkBusy(true);
    try {
      const r = await api<{ name: string; chars: number }>(`/decks/${id}/import-link`, { body: { url } });
      setLink('');
      setAdding(false);
      toast(tf('toast.importing', { name: r.name, chars: fmtNumber(r.chars) }));
      void reload();
    } catch (e) {
      toast((e as Error).message, 'err');
    } finally {
      setLinkBusy(false);
    }
  };

  const act = async (fn: () => Promise<unknown>, msg?: string) => {
    try {
      await fn();
      if (msg) toast(msg);
      void reload();
    } catch (e) {
      toast((e as Error).message, 'err');
    }
  };

  const roots = deck.materials.filter((m) => !m.parent_id || !deck.materials.some((p) => p.id === m.parent_id));
  const kids = (pid: number): Material[] => deck.materials.filter((m) => m.parent_id === pid).flatMap((c) => [c, ...kids(c.id)]);

  const row = (m: Material, child: boolean) => (
    <div key={m.id} className="grid grid-cols-[1fr_auto] items-center gap-x-6 gap-y-2 border-b border-line py-4 md:grid-cols-[1fr_190px_120px_auto]">
      <div className={`min-w-0 ${child ? 'pl-6' : ''}`}>
        <div className="flex items-center gap-2">
          {child && <span className="-ml-5 font-mono text-[12px] text-faint">↳</span>}
          <Link to={paths.file(id, m.id)} className="truncate text-[14px] font-medium hover:underline">
            {m.name}
          </Link>
        </div>
        <div className="num mt-0.5 text-[12.5px] text-muted">
          {pageInfo(m)}
          {m.status === 'ready' && ` · ${m.questions} questions · ${m.cards} cards`}
        </div>
        {m.status === 'error' && <div className="mt-1 text-[12.5px] text-bad">{m.error}</div>}
        {isBusy(m) && <Meter value={m.progress} className="mt-2 max-w-xs" />}
      </div>
      <div className="hidden text-[12.5px] md:block">
        <StatusText m={m} />
      </div>
      <div className="hidden md:block">
        <Toggle
          checked={!!m.study}
          onChange={(v) => act(() => api(`/materials/${m.id}`, { method: 'PATCH', body: { study: v } }), v ? t('sources.studied') : t('sources.excluded'))}
          label={<span className="text-[12.5px] text-muted">{t('sources.study')}</span>}
        />
      </div>
      <div className="flex items-center gap-1">
        <Link to={paths.file(id, m.id)} className="rounded-md px-2 py-1 text-[12.5px] font-medium text-ink-2 hover:bg-sunk">
          {t('aria.open')}
        </Link>
        {m.status === 'ready' && (
          <Link to={paths.walk(id, m.id)} className="rounded-md px-2 py-1 text-[12.5px] font-medium text-ink-2 hover:bg-sunk">
            {t('nav.walkthrough')}
          </Link>
        )}
        {m.kind === 'pdf' && (
          <Link to={paths.file(id, m.id, { cut: true })} className="rounded-md px-2 py-1 text-[12.5px] font-medium text-ink-2 hover:bg-sunk">
            {t('sources.cut')}
          </Link>
        )}
        <Menu
          trigger={
            <button className="rounded-md p-1.5 text-muted hover:bg-sunk hover:text-ink" aria-label={tf('sources.moreFor', { name: m.name })}>
              <MoreHorizontal className="size-4" />
            </button>
          }
          items={[
            ...(m.status === 'ready' ? [{ label: t('sources.practiceThis'), onClick: () => nav(paths.practice(id, { file: m.id })) }] : []),
            ...(fileIsMissing(m)
              ? [
                  {
                    label: t('sources.restoreFile'),
                    onClick: () =>
                      void (async () => {
                        const f = await pickFile('application/pdf');
                        if (f) await act(() => restoreOriginalFile(m.id, f), t('sources.fileRestored'));
                      })(),
                  },
                ]
              : []),
            { label: t('katana.download'), onClick: () => (window.location.href = `/api/materials/${m.id}/file?download=1`) },
            ...(m.status === 'ready' || m.status === 'error'
              ? [{ label: t('sources.reprocess'), onClick: () => act(() => api(`/materials/${m.id}/retry`, { body: {} }), t('sources.reprocessing')) }]
              : []),
            {
              label: t('action.delete'),
              danger: true,
              onClick: async () => {
                if (await ask(tf('action.deleteAsk', { name: m.name }), { body: t('sources.deleteBody'), ok: t('action.delete'), danger: true }))
                  void act(() => api(`/materials/${m.id}`, { method: 'DELETE' }), t('sources.deleted'));
              },
            },
          ]}
        />
      </div>
    </div>
  );

  return (
    <div className="mx-auto max-w-6xl px-5 pb-24 pt-10 md:px-8">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h2 className="font-serif text-[28px] leading-tight">{t('nav.sources')}</h2>
          <p className="mt-1.5 text-[14px] text-muted">{t('sources.blurb')}</p>
        </div>
        <Button variant="primary" onClick={() => setAdding(true)}>
          {t('title.add.sources')}
        </Button>
      </div>

      <div className="mt-8">
        <div className={`${deck.materials.length === 0 ? 'hidden' : 'hidden md:grid'} grid-cols-[1fr_190px_120px_auto] gap-x-6 border-b border-ink pb-2`}>
          <span className="eyebrow">{t('settings.name')}</span>
          <span className="eyebrow">{t('sources.colStatus')}</span>
          <span className="eyebrow">{t('sources.colUse')}</span>
          <span className="eyebrow w-[118px]" />
        </div>
        {deck.materials.length === 0 && (
          <Empty
            icon={<FilePlus2 />}
            title={t('title.everything.starts.with.a.source')}
            action={
              <Button variant="primary" onClick={() => setAdding(true)}>
                {t('title.add.sources')}
              </Button>
            }
          >
            {t('sources.emptyBlurb')}
          </Empty>
        )}
        {roots.map((m) => [row(m, false), ...kids(m.id).map((c) => row(c, true))])}
      </div>

      <Modal open={adding} onClose={() => setAdding(false)} title={t('title.add.sources')}>
        <div className="space-y-5 p-5">
          <UploadList uploads={uploads} compact />
          <details className="group">
            <summary className="cursor-pointer list-none text-[13px] font-medium text-muted hover:text-ink">{t('sources.pasteText')}</summary>
            <textarea className="input mt-2 min-h-32 font-serif text-[15px]" value={text} onChange={(e) => setText(e.target.value)} placeholder={t('ph.at.least.200.characters')} />
          </details>
          <div className="border-t border-line pt-4">
            <p className="eyebrow mb-2">{t('sources.fromLink')}</p>
            <div className="flex gap-2">
              <input
                className="input min-w-0 flex-1"
                placeholder="https://… article or YouTube video"
                value={link}
                onChange={(e) => setLink(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') void importFromLink();
                }}
              />
              <Button variant="ghost" loading={linkBusy} disabled={!link.trim()} onClick={() => void importFromLink()}>
                {t('sources.import')}
              </Button>
            </div>
            <p className="mt-1.5 text-[12.5px] text-muted">{t('sources.linkHint')}</p>
          </div>
          <div className="border-t border-line pt-4">
            <p className="eyebrow mb-2">{t('sources.fromAnki')}</p>
            <Button variant="ghost" loading={ankiBusy} onClick={() => void importAnki()}>
              {t('sources.importApkg')}
            </Button>
            <p className="mt-1.5 text-[12.5px] text-muted">{t('sources.ankiHint')}</p>
          </div>
          <div className="flex justify-end gap-2 border-t border-line pt-4">
            <Button variant="ghost" onClick={() => setAdding(false)}>
              {t('action.cancel')}
            </Button>
            <Button variant="primary" loading={busy} disabled={(uploads.items.length === 0 && text.trim().length < 200) || (uploads.items.length > 0 && !uploads.valid)} onClick={add}>
              {t('sources.addProcess')}
            </Button>
          </div>
        </div>
      </Modal>
    </div>
  );
}
