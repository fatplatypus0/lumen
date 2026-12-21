import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { Lock } from 'lucide-react';
import { setSession, type Session } from '../api';
import { syncTheme } from '../theme';
import { Button, Loading } from './ui';
import { LogoMark } from './Layout';
import { getLocale, t } from '../i18n';

/**
 * Checks /api/session before showing the app. On the cloud version Lumen is private: it shows a sign-in
 * screen until the right password (LUMEN_PASSWORD) is entered. Locally there is no password unless one is set.
 *
 * The last successful session is cached in localStorage: when the network is gone (offline
 * reload, server restarting) the app reopens on that snapshot instead of an error screen —
 * APIs stay unavailable until the connection returns, which the `online` listener and a
 * slow retry loop revalidate as soon as possible.
 */
const SESSION_CACHE_KEY = 'lumen-session';

function cacheSession(s: Session): void {
  try {
    localStorage.setItem(SESSION_CACHE_KEY, JSON.stringify(s));
  } catch {
    /* private mode / storage full — offline just won't have a fallback */
  }
}

function cachedSession(): Session | null {
  try {
    const raw = localStorage.getItem(SESSION_CACHE_KEY);
    if (!raw) return null;
    const s = JSON.parse(raw) as Session;
    if (s && typeof s === 'object' && typeof s.authRequired === 'boolean' && typeof s.authed === 'boolean' && typeof s.locked === 'boolean') return s;
  } catch {
    /* corrupt cache — treat as absent */
  }
  return null;
}

export function AuthGate({ children }: { children: ReactNode }) {
  const [state, setState] = useState<Session | 'loading' | 'down'>('loading');
  const [fromCache, setFromCache] = useState(false);

  const load = useCallback(async () => {
    let r: Response;
    try {
      r = await fetch('/api/session', { cache: 'no-store' });
    } catch {
      // Transport-level failure (offline / server restarting): the last known session
      // beats a blank error screen. HTTP errors below deliberately do NOT fall back —
      // a server that answers has a real verdict to show.
      const cached = cachedSession();
      if (cached) {
        setSession(cached);
        setState(cached);
        setFromCache(true);
      } else {
        setState('down');
      }
      return;
    }
    try {
      if (!r.ok) throw new Error(String(r.status));
      const s = (await r.json()) as Session;
      setSession(s);
      cacheSession(s);
      setState(s);
      setFromCache(false);
    } catch {
      setState('down');
      setFromCache(false);
    }
  }, []);

  useEffect(() => {
    void load();
    const expired = () =>
      setState((s) => {
        if (typeof s !== 'object') return s;
        const next = { ...s, authed: false };
        cacheSession(next); // keep the offline snapshot honest about the session ending
        return next;
      });
    window.addEventListener('lumen-auth', expired);
    return () => window.removeEventListener('lumen-auth', expired);
  }, [load]);

  // Running on the cached session: revalidate the moment the network returns (plus a slow
  // poll — some browsers never fire `online` after a server outage).
  useEffect(() => {
    if (!fromCache) return;
    const retry = () => void load();
    const iv = setInterval(retry, 15_000);
    window.addEventListener('online', retry);
    return () => {
      clearInterval(iv);
      window.removeEventListener('online', retry);
    };
  }, [fromCache, load]);

  if (state === 'loading') return <Loading />;
  if (state === 'down')
    return (
      <Screen title={t('title.can.t.reach.lumen')}>
        <p className="text-[14px] leading-relaxed text-ink-2">{t('error.server.down')}</p>
        <Button variant="primary" className="mt-6 w-full justify-center" onClick={() => void load()}>
          {t('action.tryAgain')}
        </Button>
      </Screen>
    );
  if (state.locked)
    return (
      <Screen title={t('auth.locked.title')}>
        <p className="text-[14px] leading-relaxed text-ink-2">{t('auth.locked.body')}</p>
      </Screen>
    );
  if (state.authRequired && !state.authed)
    return (
      <SignIn
        onDone={() => {
          syncTheme();
          void load();
        }}
      />
    );
  return <>{children}</>;
}

function Screen({ title, children }: { title: string; children: ReactNode }) {
  return (
    // <main> so the sign-in / locked / offline screens have exactly one main landmark
    // (axe: landmark-one-main + region — content outside landmarks fails best-practice).
    <main className="flex min-h-dvh items-center justify-center bg-bg px-5 py-16">
      <div className="rise w-full max-w-[380px]">
        <div className="mb-8 flex flex-col items-center text-ink">
          <LogoMark className="h-[44px] w-auto" />
          <div className="mt-3 font-serif text-[30px] font-medium tracking-[-0.015em]">Lumen</div>
        </div>
        <div className="rounded-xl border border-line bg-surface p-6 shadow-md">
          <h1 className="text-[15px] font-semibold">{title}</h1>
          <div className="mt-2">{children}</div>
        </div>
      </div>
    </main>
  );
}

function SignIn({ onDone }: { onDone: () => void }) {
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!password) return;
    setBusy(true);
    setError('');
    try {
      const r = await fetch('/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-lumen-lang': getLocale() }, body: JSON.stringify({ password }) });
      const data = (await r.json().catch(() => null)) as { error?: string } | null;
      if (!r.ok) throw new Error(data?.error ?? `Sign-in failed (${r.status})`);
      onDone();
    } catch (err) {
      setError(err instanceof TypeError ? t('auth.signin.unreachable') : (err as Error).message);
      setBusy(false);
    }
  };
  return (
    <Screen title={t('auth.signin.title')}>
      <p className="text-[13.5px] text-muted">{t('auth.signin.blurb')}</p>
      <form onSubmit={submit} className="mt-5 space-y-3">
        <label className="block">
          <span className="sr-only">{t('auth.password')}</span>
          <div className="relative">
            <Lock className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-faint" />
            <input
              type="password"
              autoComplete="current-password"
              autoFocus
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder={t('ph.password')}
              aria-invalid={!!error}
              className="input h-11 w-full text-[15px]"
              style={{ paddingLeft: '2.25rem' }}
            />
          </div>
        </label>
        {error && (
          <p role="alert" className="text-[13px] text-bad">
            {error}
          </p>
        )}
        <Button type="submit" variant="primary" loading={busy} disabled={!password} className="h-11 w-full justify-center text-[14px]">
          {t('auth.signin.title')}
        </Button>
      </form>
    </Screen>
  );
}
