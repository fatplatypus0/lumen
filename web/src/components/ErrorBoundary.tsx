/**
 * Catches render errors so one broken component shows a friendly card instead of a
 * permanent white screen. Used twice: around the whole app (main.tsx) and around the
 * routed page (Layout), so a crash inside a page keeps the header and navigation alive.
 */
import { Component, type ErrorInfo, type ReactNode } from 'react';
import { reportClientError } from '../client-errors';
import { useLocale } from '../i18n';

type Props = {
  children: ReactNode;
  /** When this changes (e.g. the route), a shown error is cleared and rendering retries. */
  resetKey?: string;
};
type State = { error: Error | null; key?: string };

export class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): Partial<State> {
    return { error };
  }

  static getDerivedStateFromProps(props: Props, state: State): Partial<State> | null {
    // Navigating away from a crashed page clears the error and retries.
    if (state.key !== props.resetKey) return { key: props.resetKey, error: null };
    return null;
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('[lumen] render error:', error, info.componentStack);
    reportClientError('error', `Render error: ${error.message}`, `${error.stack ?? ''}\n${info.componentStack ?? ''}`);
  }

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    // A tab left open across a deploy points at chunk files that no longer exist.
    const stale = /dynamically imported|Loading chunk|ChunkLoadError/i.test(error.message ?? '');
    // The card is a function component so it re-renders when the locale changes —
    // a class can't subscribe to the i18n store, and nothing above renders on error.
    return <ErrorCard stale={stale} message={error.message} />;
  }
}

function ErrorCard({ stale, message }: { stale: boolean; message?: string }) {
  const { t } = useLocale();
  return (
    <div className="mx-auto max-w-md px-6 py-24 text-center">
      <div className="eyebrow">{stale ? t('error.updated.title') : t('error.broke.title')}</div>
      <h1 className="title mt-2">{stale ? t('error.stale.headline') : t('error.crash.headline')}</h1>
      <p className="mt-3 text-[13.5px] leading-relaxed text-muted">{stale ? t('error.stale.body') : t('error.crash.body')}</p>
      {!stale && message && <code className="mt-4 inline-block max-w-full overflow-x-auto rounded-md bg-sunk px-3 py-2 text-left font-mono text-[12px] text-ink-2">{message}</code>}
      <div className="mt-6 flex justify-center gap-2">
        <button type="button" onClick={() => location.reload()} className="inline-flex h-9 items-center justify-center rounded-lg bg-ink px-3.5 text-[13px] font-medium text-on-ink hover:bg-ink-2">
          {t('error.reload')}
        </button>
        <a href="/" className="inline-flex h-9 items-center justify-center rounded-lg border border-line-strong bg-surface px-3.5 text-[13px] font-medium text-ink hover:bg-sunk">
          {t('error.back')}
        </a>
      </div>
    </div>
  );
}
