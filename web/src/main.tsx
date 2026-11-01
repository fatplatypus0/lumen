import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Link, Navigate, Route, Routes, useParams } from 'react-router-dom';
import './index.css';
import './theme';
import { ToastProvider, btn } from './components/ui';
import { Layout } from './components/Layout';
import { AuthGate } from './components/AuthGate';
import Library from './pages/Library';
import NewDeck from './pages/NewDeck';
import CutterTool from './pages/CutterTool';
import SettingsPage from './pages/Settings';
import DeckLayout from './pages/deck/DeckLayout';
import Overview from './pages/deck/Overview';
import Practice from './pages/deck/Practice';
import Flashcards from './pages/deck/Flashcards';
import Tests from './pages/deck/Tests';
import TestTake from './pages/deck/TestTake';
import Guide from './pages/deck/Guide';
import Sources from './pages/deck/Sources';
import FileView from './pages/deck/FileView';
import Savant from './pages/deck/Savant';
import SavantCourse from './pages/deck/SavantCourse';

function NotFound() {
  return (
    <div className="mx-auto max-w-md px-6 py-24 text-center">
      <div className="eyebrow">404</div>
      <h1 className="title mt-2">This page doesn’t exist.</h1>
      <p className="mt-3 text-muted">The link may be out of date.</p>
      <Link to="/" className={btn('primary', 'md', 'mt-6')}>
        Back to library
      </Link>
    </div>
  );
}

/** Old URLs from the first version keep working. */
function Legacy({ to }: { to: (id: string, rest?: string) => string }) {
  const { deckId = '', '*': rest } = useParams();
  return <Navigate to={to(deckId, rest)} replace />;
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ToastProvider>
      <AuthGate>
        <BrowserRouter>
          <Routes>
            <Route element={<Layout />}>
              <Route index element={<Library />} />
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
                <Route path="sources" element={<Sources />} />
                <Route path="sources/:materialId" element={<FileView />} />
                <Route path="drill" element={<Legacy to={(id) => `/deck/${id}/practice`} />} />
                <Route path="test/*" element={<Legacy to={(id, r) => `/deck/${id}/tests${r ? `/${r}` : ''}`} />} />
                <Route path="files" element={<Legacy to={(id) => `/deck/${id}/sources`} />} />
                <Route path="file/*" element={<Legacy to={(id, r) => `/deck/${id}/sources/${r ?? ''}`} />} />
              </Route>
              <Route path="drill" element={<Navigate to="/" replace />} />
              <Route path="*" element={<NotFound />} />
            </Route>
          </Routes>
        </BrowserRouter>
      </AuthGate>
    </ToastProvider>
  </StrictMode>,
);
