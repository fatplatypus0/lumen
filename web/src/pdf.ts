import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs';
import workerUrl from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url';
import type { PDFDocumentProxy, RenderTask } from 'pdfjs-dist/types/src/display/api';
import { PDFDocument } from 'pdf-lib';
import { useEffect, useState } from 'react';

pdfjsLib.GlobalWorkerOptions.workerSrc = workerUrl;

export type PdfDoc = PDFDocumentProxy;
export type PdfSource = string | Uint8Array;

/** Load a PDF from a URL or bytes. Bytes are copied because pdf.js transfers the buffer. */
export function loadPdf(src: PdfSource): Promise<PdfDoc> {
  const params = typeof src === 'string' ? { url: src } : { data: src.slice() };
  // password '' opens owner-password-only encryption; stopAtErrors false keeps going past broken objects.
  return pdfjsLib.getDocument({ ...params, isEvalSupported: false, password: '', stopAtErrors: false }).promise as Promise<PdfDoc>;
}

export function usePdf(src: PdfSource | null) {
  const [state, setState] = useState<{ doc: PdfDoc | null; error: string | null; loading: boolean }>({ doc: null, error: null, loading: !!src });
  useEffect(() => {
    if (!src) {
      setState({ doc: null, error: null, loading: false });
      return;
    }
    let cancelled = false;
    let loaded: PdfDoc | null = null;
    setState({ doc: null, error: null, loading: true });
    loadPdf(src)
      .then((doc) => {
        loaded = doc;
        if (cancelled) void doc.destroy();
        else setState({ doc, error: null, loading: false });
      })
      .catch((e) => !cancelled && setState({ doc: null, error: e?.message ?? 'Could not open PDF', loading: false }));
    return () => {
      cancelled = true;
      if (loaded) void loaded.destroy();
    };
  }, [src]);
  return state;
}

/** Render one page into a canvas at a given CSS width. Returns a cancel function. */
export function renderPage(doc: PdfDoc, pageNo: number, canvas: HTMLCanvasElement, cssWidth: number): { promise: Promise<number>; cancel: () => void } {
  let task: RenderTask | null = null;
  let cancelled = false;
  const promise = (async () => {
    const page = await doc.getPage(pageNo);
    if (cancelled) return 0;
    const base = page.getViewport({ scale: 1 });
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const scale = (cssWidth / base.width) * dpr;
    const viewport = page.getViewport({ scale });
    canvas.width = Math.floor(viewport.width);
    canvas.height = Math.floor(viewport.height);
    canvas.style.width = `${cssWidth}px`;
    canvas.style.height = `${Math.floor(viewport.height / dpr)}px`;
    const ctx = canvas.getContext('2d');
    if (!ctx) return 0;
    task = page.render({ canvasContext: ctx, viewport });
    await task.promise.catch((e: { name?: string }) => {
      if (e?.name !== 'RenderingCancelledException') throw e;
    });
    return base.height / base.width;
  })();
  return {
    promise,
    cancel: () => {
      cancelled = true;
      task?.cancel();
    },
  };
}

/** Cut pages [from, to] (1-based, inclusive) entirely in the browser. */
export async function cutPdfBytes(bytes: Uint8Array, from: number, to: number): Promise<Uint8Array> {
  const src = await PDFDocument.load(bytes, { ignoreEncryption: true });
  const out = await PDFDocument.create();
  const pages = await out.copyPages(
    src,
    Array.from({ length: to - from + 1 }, (_, i) => from - 1 + i),
  );
  pages.forEach((p) => out.addPage(p));
  return out.save();
}

/**
 * Count pages, trying every parser we have: pdf-lib (fast), then pdf.js (tolerant —
 * rebuilds broken xrefs and opens owner-password encryption), then a raw byte scan.
 * Returns null instead of throwing when all three fail, so a stubborn file can still
 * be uploaded whole and handled by the server's repair pass.
 */
export async function pdfPageCount(file: File): Promise<number | null> {
  const buf = await file.arrayBuffer();
  try {
    const doc = await PDFDocument.load(buf, { ignoreEncryption: true, updateMetadata: false, throwOnInvalidObject: false });
    return doc.getPageCount();
  } catch {
    /* fall through */
  }
  try {
    const doc = await loadPdf(new Uint8Array(buf));
    const n = doc.numPages;
    void doc.destroy();
    return n;
  } catch {
    /* fall through */
  }
  // Last resort: look for page objects in the raw bytes (misses compressed object streams).
  const text = new TextDecoder('latin1').decode(buf);
  const n = (text.match(/\/Type\s*\/Page[^s]/g) ?? []).length;
  return n > 0 ? n : null;
}

export function downloadBytes(bytes: Uint8Array | Blob, name: string, type = 'application/pdf') {
  const blob = bytes instanceof Blob ? bytes : new Blob([bytes as BlobPart], { type });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}
