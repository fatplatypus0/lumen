import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { Lock } from 'lucide-react';
import { setSession, type Session } from '../api';
import { syncTheme } from '../theme';
import { Button, Loading } from './ui';
import { LogoMark } from './Layout';

/**
 * Checks /api/session before showing the app. On the cloud version Lumen is private: it shows a sign-in
 * screen until the right password (LUMEN_PASSWORD) is entered. Locally there is no password unless one is set.
 */
export function AuthGate({ children }: { children: ReactNode }) {
  const [state, setState] = useState<Session | 'loading' | 'down'>('loading');

  const load = useCallback(async () => {
    try {
      const r = await fetch('/api/session', { cache: 'no-store' });
      if (!r.ok) throw new Error(String(r.status));
      const s = (await r.json()) as Session;
      setSession(s);
      setState(s);
    } catch {
      setState('down');
    }
  }, []);

  useEffect(() => {
    void load();
    const expired = () => setState((s) => (typeof s === 'object' ? { ...s, authed: false } : s));
    window.addEventListener('lumen-auth', expired);
    return () => window.removeEventListener('lumen-auth', expired);
  }, [load]);

  if (state === 'loading') return <Loading />;
  if (state === 'down')
    return (
      <Screen title="Can’t reach Lumen">
        <p className="text-[14px] leading-relaxed text-ink-2">The server didn’t answer. If you just deployed, wait a few seconds.</p>
        <Button variant="primary" className="mt-6 w-full justify-center" onClick={() => void load()}>
          Try again
        </Button>
      </Screen>
    );
  if (state.locked)
    return (
      <Screen title="Lumen is locked">
        <p className="text-[14px] leading-relaxed text-ink-2">
          This copy of Lumen is online but has no password yet, so it won’t open for anyone. In your Vercel project, go to <b className="text-ink">Settings → Environment Variables</b>, add{' '}
          <code className="rounded bg-sunk px-1.5 py-0.5 font-mono text-[12.5px] text-ink">LUMEN_PASSWORD</code>, then redeploy.
        </p>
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
    <div className="flex min-h-dvh items-center justify-center bg-bg px-5 py-16">
      <div className="rise w-full max-w-[380px]">
        <div className="mb-8 flex flex-col items-center text-ink">
          <LogoMark className="h-[44px] w-auto" />
          <div className="mt-3 font-serif text-[30px] font-medium tracking-[-0.015em]">Lumen</div>
        </div>
        <div className="rounded-xl border border-line bg-surface p-6 shadow-[0_18px_48px_-20px_rgba(var(--sh),calc(0.22*var(--sh-k)))]">
          <h1 className="text-[15px] font-semibold">{title}</h1>
          <div className="mt-2">{children}</div>
        </div>
      </div>
    </div>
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
      const r = await fetch('/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password }) });
      const data = (await r.json().catch(() => null)) as { error?: string } | null;
      if (!r.ok) throw new Error(data?.error ?? `Sign-in failed (${r.status})`);
      onDone();
    } catch (err) {
      setError(err instanceof TypeError ? 'Can’t reach Lumen. Check your connection and try again.' : (err as Error).message);
      setBusy(false);
    }
  };
  return (
    <Screen title="Sign in">
      <p className="text-[13.5px] text-muted">This Lumen is private. Enter your password to continue.</p>
      <form onSubmit={submit} className="mt-5 space-y-3">
        <label className="block">
          <span className="sr-only">Password</span>
          <div className="relative">
            <Lock className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-faint" />
            <input
              type="password"
              autoComplete="current-password"
              autoFocus
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="Password"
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
          Sign in
        </Button>
      </form>
    </Screen>
  );
}
