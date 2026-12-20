import type { Dispatch, RefObject, SetStateAction } from 'react';
import { Link } from 'react-router-dom';
import { Maximize, Minus, Plus } from 'lucide-react';
import { fileIsMissing, pickFile, restoreOriginalFile } from '../../api';
import { paths } from '../../paths';
import { useToast } from '../../components/ui';
import { PdfPageView } from '../../components/PdfPage';
import { ClosedBookPanel } from './WalkthroughPanels';
import { TEXT_SIZES, type ClosedKind, type WalkData, type WalkPage } from './walkTypes';
import { t } from '../../i18n';

/** The left half of the split view: the page itself (PDF or extracted text) with its reading controls. */
export function WalkthroughPagePane({
  mobilePane,
  deckId,
  materialId,
  material,
  cur,
  pageTexts,
  textsLoaded,
  closedKind,
  onPeekClosed,
  pdfFailed,
  onPdfError,
  onPdfRestored,
  pdfZoom,
  setPdfZoom,
  fitPage,
  toggleFitPage,
  onFitWidth,
  textSizeIdx,
  stepReading,
  current,
  pagesLength,
  onNextPage,
  scrollRef,
}: {
  mobilePane: 'page' | 'work';
  deckId: number;
  materialId: number;
  material: WalkData['material'];
  cur?: WalkPage;
  pageTexts: Record<number, string>;
  textsLoaded: boolean;
  closedKind: ClosedKind | null;
  onPeekClosed: () => void;
  pdfFailed: boolean;
  onPdfError: () => void;
  onPdfRestored: () => void;
  pdfZoom: number;
  setPdfZoom: Dispatch<SetStateAction<number>>;
  fitPage: boolean;
  toggleFitPage: () => void;
  onFitWidth: () => void;
  textSizeIdx: number;
  stepReading: (dir: 1 | -1) => void;
  current: number;
  pagesLength: number;
  onNextPage: () => void;
  scrollRef: RefObject<HTMLDivElement | null>;
}) {
  const leftText = cur ? pageTexts[cur.page] : undefined;
  const pdfMode = material.kind === 'pdf' && !pdfFailed;
  const pdfUrl = `/api/materials/${materialId}/file`;
  const toast = useToast();
  return (
    <div className={`relative min-h-0 flex-1 md:block ${mobilePane === 'page' ? 'block' : 'hidden'}`}>
      <section key={cur?.page ?? 'none'} ref={scrollRef} className="h-full min-h-0 overflow-y-auto bg-paper px-6 py-6 xl:px-10" aria-label={`Page ${cur?.page ?? ''}`}>
        {cur &&
          (closedKind ? (
            <ClosedBookPanel kind={closedKind} page={cur.page} onPeek={closedKind === 'explain' ? undefined : onPeekClosed} />
          ) : pdfMode ? (
            <div className="mx-auto max-w-[780px]">
              <PdfPageView url={pdfUrl} page={cur.page} zoom={pdfZoom} fitPage={fitPage} onError={onPdfError} />
            </div>
          ) : (
            <div className="mx-auto max-w-[68ch] rounded-xl border border-line bg-surface px-7 py-7 shadow-xs xl:px-10 xl:py-9">
              <div className="eyebrow">
                Page {cur.page}
                {material.page_from && material.page_from !== 1 ? ` · original p. ${material.page_from + cur.page - 1}` : ''}
              </div>
              {material.kind === 'pdf' && pdfFailed && (
                <div className="mt-3 rounded-md bg-sunk px-3 py-2 text-[12.5px] leading-relaxed text-muted">
                  <p>The original PDF isn't available right now, so you're seeing the page text instead.</p>
                  {fileIsMissing(material) && (
                    <button
                      type="button"
                      className="mt-1.5 font-medium text-ink underline underline-offset-2"
                      onClick={async () => {
                        const f = await pickFile('application/pdf');
                        if (!f) return;
                        try {
                          await restoreOriginalFile(materialId, f);
                          onPdfRestored();
                          toast(t('toast.original.file.restored.2'));
                        } catch (e) {
                          toast((e as Error).message, 'err');
                        }
                      }}
                    >
                      Restore the original PDF
                    </button>
                  )}
                </div>
              )}
              {textsLoaded && leftText === undefined ? (
                <p className="mt-4 text-[14px] text-muted">
                  No extracted text for this page.{' '}
                  <Link to={paths.file(deckId, materialId)} className="font-medium text-ink underline underline-offset-2">
                    Open the original
                  </Link>
                </p>
              ) : (
                <div className="mt-4 whitespace-pre-wrap font-serif leading-[1.8] text-ink-2" style={{ fontSize: TEXT_SIZES[textSizeIdx] }}>
                  {leftText ?? 'Loading page…'}
                </div>
              )}
            </div>
          ))}
        {cur && !closedKind && current < pagesLength - 1 && (
          <div className="mx-auto mt-5 max-w-[68ch] text-center">
            <button type="button" onClick={() => onNextPage()} className="text-[13px] font-medium text-muted underline decoration-line underline-offset-4 transition hover:text-ink">
              Next page →
            </button>
          </div>
        )}
      </section>
      {!pdfMode && cur && !closedKind && (
        <div className="absolute right-3 top-3 z-10 flex items-center gap-0.5 rounded-full bg-surface/95 py-0.5 pl-1 pr-2 text-muted opacity-100 shadow-md md:opacity-0 ring-1 ring-line backdrop-blur transition-opacity duration-200 hover:opacity-100 focus-within:opacity-100">
          <button
            type="button"
            aria-label={t('aria.smaller.text')}
            title={t('title.smaller.text')}
            disabled={textSizeIdx <= 0}
            onClick={() => stepReading(-1)}
            className="rounded-full p-1 transition hover:bg-sunk hover:text-ink disabled:opacity-35"
          >
            <Minus className="size-3.5" strokeWidth={2} aria-hidden />
          </button>
          <span className="num w-10 text-center text-[11px]">{Math.round((TEXT_SIZES[textSizeIdx] / 16) * 100)}%</span>
          <button
            type="button"
            aria-label={t('aria.larger.text')}
            title={t('title.larger.text')}
            disabled={textSizeIdx >= TEXT_SIZES.length - 1}
            onClick={() => stepReading(1)}
            className="rounded-full p-1 transition hover:bg-sunk hover:text-ink disabled:opacity-35"
          >
            <Plus className="size-3.5" strokeWidth={2} aria-hidden />
          </button>
        </div>
      )}
      {pdfMode && cur && !closedKind && (
        <div className="absolute right-3 top-3 z-10 flex items-center gap-0.5 rounded-full bg-surface/95 py-0.5 pl-3 pr-1 text-muted opacity-100 shadow-md md:opacity-0 ring-1 ring-line backdrop-blur transition-opacity duration-200 hover:opacity-100 focus-within:opacity-100">
          {material.page_from && material.page_from !== 1 ? <span className="num mr-1 text-[11px]">original p. {material.page_from + cur.page - 1}</span> : null}
          <button
            type="button"
            onClick={toggleFitPage}
            aria-pressed={fitPage}
            aria-label={fitPage ? 'Fit to width' : 'Fit whole page on screen (F)'}
            title={fitPage ? 'Fit to width' : 'Fit whole page on screen (F)'}
            className={`rounded-full p-1 transition hover:bg-sunk hover:text-ink ${fitPage ? 'bg-sunk text-ink' : ''}`}
          >
            <Maximize className="size-3.5" strokeWidth={2} aria-hidden />
          </button>
          <button
            type="button"
            aria-label={t('aria.zoom.out.2')}
            disabled={fitPage || pdfZoom <= 0.75}
            onClick={() => setPdfZoom((z) => Math.max(0.75, +(z - 0.05).toFixed(2)))}
            className="rounded-full p-1 transition hover:bg-sunk hover:text-ink disabled:opacity-35"
          >
            <Minus className="size-3.5" strokeWidth={2} aria-hidden />
          </button>
          <button type="button" onClick={onFitWidth} title={t('title.fit.to.width')} className="num w-10 rounded-full py-0.5 text-center text-[11.5px] transition hover:bg-sunk hover:text-ink">
            {Math.round(pdfZoom * 100)}%
          </button>
          <button
            type="button"
            aria-label={t('aria.zoom.in.2')}
            disabled={fitPage || pdfZoom >= 2}
            onClick={() => setPdfZoom((z) => Math.min(2, +(z + 0.05).toFixed(2)))}
            className="rounded-full p-1 transition hover:bg-sunk hover:text-ink disabled:opacity-35"
          >
            <Plus className="size-3.5" strokeWidth={2} aria-hidden />
          </button>
        </div>
      )}
    </div>
  );
}
