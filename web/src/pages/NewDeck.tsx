import { useLocale } from '../i18n';
import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ArrowLeft } from 'lucide-react';
import { upload, type DeckSummary } from '../api';
import { paths } from '../paths';
import { Button } from '../components/ui';
import { UploadList, appendUploads, useUploads } from '../components/UploadList';
import { useTitle } from '../title';

export default function NewDeck() {
  const { t, fmtNumber } = useLocale();
  useTitle('New deck');
  const nav = useNavigate();
  const uploads = useUploads();
  const [title, setTitle] = useState('');
  const [text, setText] = useState('');
  const [paste, setPaste] = useState(false);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState(0);
  const [error, setError] = useState<string | null>(null);

  const textLen = text.trim().length;
  const hasContent = uploads.items.length > 0 || textLen > 0;
  const ready = hasContent && (uploads.items.length === 0 || uploads.valid) && (textLen === 0 || textLen >= 200);
  const suggested = uploads.items[0]?.file.name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ');

  const submit = async () => {
    setBusy(true);
    setError(null);
    setProgress(0);
    try {
      const form = new FormData();
      form.append('title', title.trim() || suggested || 'Untitled deck');
      appendUploads(form, uploads.items);
      if (textLen) {
        form.append('text', text.trim());
        form.append('textName', 'Pasted notes');
      }
      const deck = await upload<DeckSummary>('/decks', form, setProgress);
      nav(paths.deck(deck.id));
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };

  return (
    <div className="mx-auto max-w-2xl px-5 pb-24 pt-8 md:px-8">
      {/* sr-only: this page's giant name input is a field, not a heading — the document
          still needs exactly one h1 (axe: page-has-heading-one). */}
      <h1 className="sr-only">{t('nav.newDeck')}</h1>
      <Link to={paths.library()} className="inline-flex items-center gap-1.5 text-[13px] text-muted hover:text-ink">
        <ArrowLeft className="size-3.5" /> Library
      </Link>

      <input
        className="mt-6 w-full bg-transparent font-serif text-[38px] font-[450] leading-tight tracking-[-0.015em] outline-none placeholder:text-line-strong"
        placeholder={suggested || 'Untitled deck'}
        value={title}
        onChange={(e) => setTitle(e.target.value)}
        maxLength={120}
        aria-label={t('aria.deck.name')}
        autoFocus
      />
      <p className="mt-2 text-[14px] text-muted">One deck per course or exam. You can add more sources later.</p>

      <section className="mt-10">
        <div className="mb-3 flex items-baseline justify-between">
          <h2 className="text-[13px] font-semibold">Sources</h2>
          <span className="text-[12px] text-muted">Set a page range to study only part of a PDF.</span>
        </div>
        <UploadList uploads={uploads} />
      </section>

      <section className="mt-8">
        {!paste ? (
          <button onClick={() => setPaste(true)} className="text-[13px] font-medium text-muted hover:text-ink">
            + Paste text instead
          </button>
        ) : (
          <>
            <div className="mb-2 flex items-baseline justify-between">
              <h2 className="text-[13px] font-semibold">Pasted notes</h2>
              <span className={`num text-[12px] ${textLen && textLen < 200 ? 'text-bad' : 'text-muted'}`}>
                {fmtNumber(textLen)} characters{textLen && textLen < 200 ? ' (need 200+)' : ''}
              </span>
            </div>
            <textarea
              className="input min-h-44 font-serif text-[15px]"
              placeholder={t('ph.paste.lecture.notes.an.article.or.a.chapter')}
              value={text}
              onChange={(e) => setText(e.target.value)}
              autoFocus
            />
          </>
        )}
      </section>

      {error && (
        <div role="alert" className="rise mt-10 rounded-lg border border-bad/30 bg-bad-bg px-4 py-3 text-[13.5px] leading-relaxed">
          <b className="text-bad">The deck wasn’t created.</b> <span className="text-ink-2">{error}</span>
        </div>
      )}
      <div className={`${error ? 'mt-6' : 'mt-12'} flex items-center justify-between gap-4 border-t border-line pt-6`}>
        {busy ? (
          <div className="min-w-0 max-w-sm flex-1" aria-live="polite">
            <div className="text-[12.5px] text-ink-2">{progress < 1 ? `Uploading… ${Math.round(progress * 100)}%` : 'Uploaded. Setting up your deck…'}</div>
            <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-sunk">
              <div className="h-full rounded-full bg-ink transition-[width] duration-200" style={{ width: `${Math.max(3, progress * 100)}%` }} />
            </div>
          </div>
        ) : (
          <p className="max-w-sm text-[12.5px] leading-relaxed text-muted">Lumen reads the text, finds the key concepts, and writes questions and flashcards that cite their page.</p>
        )}
        <Button variant="primary" size="lg" disabled={!ready} loading={busy} onClick={submit}>
          {error ? 'Try again' : 'Create deck'}
        </Button>
      </div>
    </div>
  );
}
