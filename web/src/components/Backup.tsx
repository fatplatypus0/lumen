import { useRef, useState } from 'react';
import { Download, Upload } from 'lucide-react';
import { upload } from '../api';
import { Button, ask, btn, useToast } from './ui';
import { t, tf, tn } from '../i18n';

/** Tell the header (and anything else listening) to re-read settings, e.g. the backup status. */
export const refreshSettings = () => window.dispatchEvent(new Event('lumen-settings'));

export function backupAgo(iso: string | null | undefined) {
  if (!iso) return t('backup.ago.never');
  const m = Math.round((Date.now() - new Date(iso).getTime()) / 60000);
  if (m < 1) return t('backup.ago.justNow');
  if (m < 60) return tf('backup.ago.min', { m });
  const h = Math.round(m / 60);
  return h < 24 ? tf('backup.ago.hour', { h }) : tf('backup.ago.day', { d: Math.round(h / 24) });
}

/** "Download backup": a plain link, so the browser handles the (possibly large) file itself. */
export function DownloadBackup({ variant = 'secondary', size = 'md', label = t('backup.download') }: { variant?: 'primary' | 'secondary' | 'ghost'; size?: 'sm' | 'md'; label?: string }) {
  return (
    <a href="/api/backup" download className={btn(variant, size)} onClick={() => setTimeout(refreshSettings, 2500)}>
      <Download className="size-3.5" /> {label}
    </a>
  );
}

/** "Restore backup": pick a .lumen file, confirm, upload with progress, then reload the app. */
export function RestoreBackup({ variant = 'ghost', size = 'md', label = t('backup.restore') }: { variant?: 'primary' | 'secondary' | 'ghost'; size?: 'sm' | 'md'; label?: string }) {
  const input = useRef<HTMLInputElement>(null);
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState(0);

  const pick = async (file: File | undefined) => {
    if (input.current) input.current.value = '';
    if (!file) return;
    if (!(await ask(tf('backup.ask.title', { file: file.name }), { body: t('backup.ask.body'), ok: t('backup.ask.ok') }))) return;
    setBusy(true);
    setProgress(0);
    try {
      const form = new FormData();
      form.append('file', file);
      const r = await upload<{ decks: number }>('/backup/restore', form, setProgress);
      toast(tn('toast.restored', r.decks));
      setTimeout(() => window.location.assign('/'), 600);
    } catch (e) {
      toast((e as Error).message, 'err');
      setBusy(false);
    }
  };

  return (
    <>
      <input ref={input} type="file" accept=".lumen,application/octet-stream" className="hidden" onChange={(e) => void pick(e.target.files?.[0])} />
      <Button variant={variant} size={size} loading={busy} onClick={() => input.current?.click()}>
        {!busy && <Upload className="size-3.5" />} {busy ? (progress < 1 ? tf('backup.uploading', { pct: Math.round(progress * 100) }) : t('backup.restoring')) : label}
      </Button>
    </>
  );
}

/** A slim bar under the header while there are changes that only exist in this (resettable) preview. */
export function UnsavedBar({ dirtySince, onHide }: { dirtySince: string; onHide: () => void }) {
  return (
    <div className="no-print border-b border-mark-strong/40 bg-mark/35">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-2 text-[13px] md:px-8">
        <span className="min-w-0 flex-1 text-ink-2">
          <b className="text-ink">{t('banner.dirty.changes')}</b> {tf('banner.dirty.since', { ago: backupAgo(dirtySince) })}
        </span>
        <div className="flex items-center gap-1">
          <DownloadBackup variant="primary" size="sm" label={t('backup.download')} />
          <button type="button" onClick={onHide} className="rounded-md px-2 py-1 text-[12px] text-muted hover:text-ink">
            {t('action.later')}
          </button>
        </div>
      </div>
    </div>
  );
}
