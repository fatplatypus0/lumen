import { StrictMode, lazy, type ComponentType } from 'react';
import { createRoot } from 'react-dom/client';
import { Link, Navigate, Route, RouterProvider, createBrowserRouter, createRoutesFromElements, useParams } from 'react-router-dom';
import './index.css';
import './theme';
import './offline'; // replay reviews queued while offline, as soon as the app starts
import { ToastProvider, btn } from './components/ui';
import { ErrorBoundary } from './components/ErrorBoundary';
import { Layout } from './components/Layout';
import { AuthGate } from './components/AuthGate';
import { useTitle } from './title';
import { useLocale } from './i18n';
import { installClientErrorReporting } from './client-errors';

/** A deploy swaps in new hashed chunks and deletes the old ones, so a tab left open
 *  across a deploy 404s on its next lazy load. Reload once (throttled) to pick up the
 *  new build instead of surfacing a scary chunk error. */
const CHUNK_RELOAD_KEY = 'lumen-chunk-reload-at';
function reloadForNewBuild(): boolean {
  try {
    const last = Number(sessionStorage.getItem(CHUNK_RELOAD_KEY) ?? 0);
    if (Date.now() - last < 30_000) return false;
    sessionStorage.setItem(CHUNK_RELOAD_KEY, String(Date.now()));
  } catch {
    /* storage unavailable — reload once anyway below */
  }
  location.reload();
  return true;
}
window.addEventListener(
  'vite:preloadError' as string,
  ((e: Event) => {
    e.preventDefault();
    reloadForNewBuild();
  }) as EventListener,
);

// Report window crashes to the server (rate-limited, message + stack only) from the
// earliest possible moment — before the router and any lazy page load.
installClientErrorReporting();

function lazyPage<P extends object>(load: () => Promise<{ default: ComponentType<P> }>) {
  return lazy(() =>
    load().catch((e) => {
      if (reloadForNewBuild()) return new Promise<{ default: ComponentType<P> }>(() => {});
      throw e;
    }),
  );
}

// Every page is lazy-loaded so the first paint only ships the app shell —
// heavyweights (pdf.js, KaTeX, markdown) download when a page actually needs them.
const Today = lazyPage(() => import('./pages/Today'));
const Library = lazyPage(() => import('./pages/Library'));
const NewDeck = lazyPage(() => import('./pages/NewDeck'));
const CutterTool = lazyPage(() => import('./pages/CutterTool'));
const SettingsPage = lazyPage(() => import('./pages/Settings'));
const DeckLayout = lazyPage(() => import('./pages/deck/DeckLayout'));
const Overview = lazyPage(() => import('./pages/deck/Overview'));
const Practice = lazyPage(() => import('./pages/deck/Practice'));
const Flashcards = lazyPage(() => import('./pages/deck/Flashcards'));
const Tests = lazyPage(() => import('./pages/deck/Tests'));
const TestTake = lazyPage(() => import('./pages/deck/TestTake'));
const Guide = lazyPage(() => import('./pages/deck/Guide'));
const Insights = lazyPage(() => import('./pages/deck/Insights'));
const Sources = lazyPage(() => import('./pages/deck/Sources'));
const FileView = lazyPage(() => import('./pages/deck/FileView'));
const Walkthrough = lazyPage(() => import('./pages/deck/Walkthrough'));
const WalkthroughHub = lazyPage(() => import('./pages/deck/WalkthroughHub'));
const Savant = lazyPage(() => import('./pages/deck/Savant'));
const SavantCourse = lazyPage(() => import('./pages/deck/SavantCourse'));

function NotFound() {
  const { t } = useLocale();
  useTitle(t('nf.docTitle'));
  return (
    <div className="mx-auto max-w-md px-6 py-24 text-center">
      <div className="eyebrow">404</div>
      <h1 className="title mt-2">{t('nf.title')}</h1>
      <p className="mt-3 text-muted">{t('nf.sub')}</p>
      <Link to="/" className={btn('primary', 'md', 'mt-6')}>
        {t('nf.back')}
      </Link>
    </div>
  );
}

/** Old URLs from the first version keep working. */
function Legacy({ to }: { to: (id: string, rest?: string) => string }) {
  const { deckId = '', '*': rest } = useParams();
  return <Navigate to={to(deckId, rest)} replace />;
}

const router = createBrowserRouter(
  createRoutesFromElements(
    <Route element={<Layout />}>
      <Route index element={<Today />} />
      <Route path="library" element={<Library />} />
      <Route path="new" element={<NewDeck />} />
      <Route path="cutter" element={<CutterTool />} />
      <Route path="settings" element={<SettingsPage />} />
      <Route path="deck/:deckId" element={<DeckLayout />}>
        <Route index element={<Overview />} />
        <Route path="savant" element={<Savant />} />
        <Route path="savant/:courseId" element={<SavantCourse />} />
        <Route path="practice" element={<Practice />} />
        <Route path="cards" element={<Flashcards />} />
        <Route path="tests" element={<Tests />} />
        <Route path="tests/:testId" element={<TestTake />} />
        <Route path="guide" element={<Guide />} />
        <Route path="insights" element={<Insights />} />
        <Route path="sources" element={<Sources />} />
        <Route path="sources/:materialId" element={<FileView />} />
        <Route path="walk" element={<WalkthroughHub />} />
        <Route path="walk/:materialId" element={<Walkthrough />} />
        <Route path="drill" element={<Legacy to={(id) => `/deck/${id}/practice`} />} />
        <Route path="test/*" element={<Legacy to={(id, r) => `/deck/${id}/tests${r ? `/${r}` : ''}`} />} />
        <Route path="files" element={<Legacy to={(id) => `/deck/${id}/sources`} />} />
        <Route path="file/*" element={<Legacy to={(id, r) => `/deck/${id}/sources/${r ?? ''}`} />} />
      </Route>
      <Route path="drill" element={<Navigate to="/" replace />} />
      <Route path="*" element={<NotFound />} />
    </Route>,
  ),
);

// Offline app shell (navigations fall back to cache, hashed assets are cached-first).
// Production only: a SW in dev would fight Vite's module server.
if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => void navigator.serviceWorker.register('/sw.js'));
}

/** Subscribe to the language so a switch re-renders the whole tree — every t() call
 *  (hooked or plain import) re-reads the current locale on that pass. */
function Root() {
  useLocale();
  return (
    <StrictMode>
      <ErrorBoundary>
        <ToastProvider>
          <AuthGate>
            <RouterProvider router={router} />
          </AuthGate>
        </ToastProvider>
      </ErrorBoundary>
    </StrictMode>
  );
}

createRoot(document.getElementById('root')!).render(<Root />);
