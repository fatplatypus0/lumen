import { useEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';
import { pdfPageCount, usePdf } from '../pdf';
import { PdfCutter } from './PdfCutter';
import { Loading, Modal, Spinner } from './ui';
import { t as lt } from '../i18n';

export interface UploadItem {
  id: string;
  file: File;
  isPdf: boolean;
  pages: number | null; // null while counting; -1 when the count failed (file is still uploadable whole)
  from: string;
  to: string;
  error: string | null;
}

const ACCEPT =
  '.pdf,.txt,.md,.markdown,.csv,.docx,.pptx,application/pdf,text/plain,text/markdown,application/vnd.openxmlformats-officedocument.wordprocessingml.document,application/vnd.openxmlformats-officedocument.presentationml.presentation';
const OK = (f: File) => /\.(pdf|txt|md|markdown|csv)$/i.test(f.name) || f.type === 'application/pdf';

// Files dropped on the Library welcome screen are handed to the New deck page.
let stashed: File[] = [];
export const stashFiles = (files: File[]) => void (stashed = files);

export function rangeError(it: UploadItem): string | null {
  if (!it.isPdf || it.pages === null || it.pages === -1) return it.error;
  if (it.error) return it.error;
  const f = parseInt(it.from, 10);
  const t = parseInt(it.to, 10);
  if (!f || !t) return 'Enter a page range';
  if (t > it.pages) return `Only ${it.pages} pages`;
  if (f > t) return 'Start is after end';
  return null;
}

export function appendUploads(form: FormData, items: UploadItem[]) {
  const ranges = items.map((it) => {
    if (!it.isPdf || !it.pages || it.pages === -1) return null;
    const f = parseInt(it.from, 10);
    const t = parseInt(it.to, 10);
    return f === 1 && t === it.pages ? null : { from: f, to: t };
  });
  items.forEach((it) => form.append('files', it.file, it.file.name));
  form.append('ranges', JSON.stringify(ranges));
}

export function useUploads() {
  const [items, setItems] = useState<UploadItem[]>([]);
  const [rejected, setRejected] = useState(0);

  const add = (files: FileList | File[]) => {
    const all = Array.from(files);
    const list = all.filter(OK);
    setRejected(all.length - list.length);
    const next: UploadItem[] = list.map((file) => ({
      id: `${file.name}-${file.size}-${Math.random()}`,
      file,
      isPdf: file.type === 'application/pdf' || /\.pdf$/i.test(file.name),
      pages: null,
      from: '1',
      to: '',
      error: null,
    }));
    next.forEach((it) => {
      if (!it.isPdf) return void (it.pages = 0);
      // A failed count never blocks the upload: the server has a stronger repair pass,
      // so the file is simply sent whole (pages = -1 disables range picking).
      pdfPageCount(it.file)
        .then((n) => setItems((a) => a.map((x) => (x.id === it.id ? { ...x, pages: n ?? -1, to: n ? String(n) : '' } : x))))
        .catch(() => setItems((a) => a.map((x) => (x.id === it.id ? { ...x, pages: -1 } : x))));
    });
    setItems((a) => [...a, ...next]);
  };

  useEffect(() => {
    if (stashed.length) {
      add(stashed);
      stashed = [];
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const update = (id: string, patch: Partial<UploadItem>) => setItems((a) => a.map((x) => (x.id === id ? { ...x, ...patch } : x)));
  const remove = (id: string) => setItems((a) => a.filter((x) => x.id !== id));
  const clear = () => setItems([]);
  const valid = items.length > 0 && items.every((it) => it.pages !== null && !rangeError(it));
  return { items, add, update, remove, clear, valid, rejected };
}

const fmtSize = (b: number) => (b > 1024 * 1024 ? `${(b / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1024))} KB`);

export function UploadList({ uploads, compact }: { uploads: ReturnType<typeof useUploads>; compact?: boolean }) {
  const input = useRef<HTMLInputElement>(null);
  const [drag, setDrag] = useState(false);
  const [picking, setPicking] = useState<UploadItem | null>(null);

  return (
    <div>
      <div
        onDragOver={(e) => {
          e.preventDefault();
          setDrag(true);
        }}
        onDragLeave={() => setDrag(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDrag(false);
          uploads.add(e.dataTransfer.files);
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
        className={`cursor-pointer rounded-lg border border-dashed text-center transition ${compact ? 'px-4 py-6' : 'px-6 py-10'} ${
          drag ? 'border-ink bg-paper' : 'border-line-strong hover:border-faint hover:bg-paper'
        }`}
      >
        <div className="text-[14px] font-medium">{uploads.items.length ? 'Add more files' : 'Drop files here, or click to choose'}</div>
        <div className="mt-1 text-[12.5px] text-muted">PDF, PowerPoint, Word, TXT or Markdown · up to 200 MB each</div>
        <input
          ref={input}
          type="file"
          multiple
          accept={ACCEPT}
          className="hidden"
          onChange={(e) => {
            if (e.target.files) uploads.add(e.target.files);
            e.target.value = '';
          }}
        />
      </div>
      {uploads.rejected > 0 && <div className="mt-2 text-[12.5px] text-bad">{uploads.rejected} file(s) skipped. Only PDF, TXT and Markdown are supported.</div>}

      {uploads.items.length > 0 && (
        <ul className="mt-3 divide-y divide-line rounded-lg border border-line">
          {uploads.items.map((it) => {
            const err = rangeError(it);
            return (
              <li key={it.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3">
                <span className="w-9 shrink-0 font-mono text-[10px] font-semibold uppercase tracking-wider text-muted">{it.isPdf ? 'pdf' : it.file.name.split('.').pop()}</span>
                <div className="min-w-0 flex-1">
                  <div className="truncate text-[13.5px] font-medium">{it.file.name}</div>
                  <div className="num text-[12px] text-muted">
                    {fmtSize(it.file.size)}
                    {it.isPdf && it.pages != null && it.pages > 0 ? ` · ${it.pages} pages` : ''}
                    {it.isPdf && it.pages === -1 && <span> · hard-to-read PDF — the whole file will be used</span>}
                    {err && <span className="text-bad"> · {err}</span>}
                  </div>
                </div>
                {it.isPdf && it.pages === null && <Spinner className="size-3.5" />}
                {it.isPdf && it.pages != null && it.pages > 0 && (
                  <div className="flex items-center gap-1.5 text-[12.5px] text-muted">
                    <span>Pages</span>
                    <input
                      className="input num h-8 w-14 px-1 text-center font-mono text-[12.5px]"
                      value={it.from}
                      onChange={(e) => uploads.update(it.id, { from: e.target.value.replace(/\D/g, '') })}
                      aria-label={lt('aria.from.page.2')}
                    />
                    <span>–</span>
                    <input
                      className="input num h-8 w-14 px-1 text-center font-mono text-[12.5px]"
                      value={it.to}
                      onChange={(e) => uploads.update(it.id, { to: e.target.value.replace(/\D/g, '') })}
                      aria-label={lt('aria.to.page.2')}
                    />
                    <button
                      type="button"
                      onClick={() => setPicking(it)}
                      className="ml-1 rounded-md px-2 py-1 font-medium text-ink underline decoration-line-strong underline-offset-2 hover:decoration-ink"
                    >
                      Preview
                    </button>
                  </div>
                )}
                <button type="button" onClick={() => uploads.remove(it.id)} className="rounded-md p-1 text-faint hover:bg-sunk hover:text-ink" aria-label={lt('aria.remove.file')}>
                  <X className="size-4" />
                </button>
              </li>
            );
          })}
        </ul>
      )}

      <PickPages
        item={picking}
        onClose={() => setPicking(null)}
        onPick={(from, to) => {
          if (picking) uploads.update(picking.id, { from: String(from), to: String(to) });
          setPicking(null);
        }}
      />
    </div>
  );
}

function PickPages({ item, onClose, onPick }: { item: UploadItem | null; onClose: () => void; onPick: (from: number, to: number) => void }) {
  const [bytes, setBytes] = useState<Uint8Array | null>(null);
  useEffect(() => {
    setBytes(null);
    if (item) void item.file.arrayBuffer().then((b) => setBytes(new Uint8Array(b)));
  }, [item]);
  const { doc, error } = usePdf(item ? bytes : null);
  return (
    <Modal open={!!item} onClose={onClose} title={item?.file.name} size="xl">
      <div className="flex h-[80vh] flex-col">
        {error && <div className="p-6 text-[13px] text-bad">{error}</div>}
        {!doc && !error && <Loading />}
        {doc && item && (
          <PdfCutter
            key={item.id}
            doc={doc}
            initialFrom={parseInt(item.from, 10) || 1}
            initialTo={parseInt(item.to, 10) || doc.numPages}
            heading="Which pages should Lumen study?"
            confirmLabel="Use these pages"
            onConfirm={onPick}
          />
        )}
      </div>
    </Modal>
  );
}
