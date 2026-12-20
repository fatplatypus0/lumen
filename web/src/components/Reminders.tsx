import { useEffect, useState } from 'react';
import { Bell, BellOff } from 'lucide-react';
import { api } from '../api';
import { Button, useToast } from './ui';
import { t as lt } from '../i18n';

/** Every 30 minutes from 06:00 to 23:30 — the day people actually study. */
const TIMES: string[] = [];
for (let h = 6; h <= 23; h++) for (const m of [0, 30]) TIMES.push(`${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`);

/** The browser's IANA zone — stamped on the subscription so the server can nudge at local time. */
const ZONE = new Intl.DateTimeFormat().resolvedOptions().timeZone;

function urlBase64ToUint8Array(base64: string): Uint8Array<ArrayBuffer> {
  const padding = '='.repeat((4 - (base64.length % 4)) % 4);
  const raw = atob((base64 + padding).replace(/-/g, '+').replace(/_/g, '/'));
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

/**
 * Settings → Reminders: opt this browser into a daily push at a chosen local time.
 * The server only ever interrupts when today's plan still has work waiting.
 */
export function Reminders({ publicKey }: { publicKey: string | null }) {
  const toast = useToast();
  const [supported] = useState(() => typeof window !== 'undefined' && 'PushManager' in window && 'Notification' in window);
  const [permission, setPermission] = useState<NotificationPermission>(typeof Notification !== 'undefined' ? Notification.permission : 'denied');
  const [sub, setSub] = useState<PushSubscription | null>(null);
  const [time, setTime] = useState('19:00');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!supported) return;
    navigator.serviceWorker
      .getRegistration()
      .then((reg) => reg?.pushManager.getSubscription() ?? null)
      .then((s) => {
        if (s) {
          setSub(s);
          const saved = localStorage.getItem('lumen-remind-time');
          if (saved) setTime(saved);
        }
      })
      .catch(() => {});
  }, [supported]);

  const body = () => ({ endpoint: sub!.endpoint, keys: sub!.toJSON().keys, tz: ZONE, time });

  const enable = async () => {
    setBusy(true);
    try {
      if (!publicKey) throw new Error('This server has no push keys — set VAPID_PUBLIC_KEY/VAPID_PRIVATE_KEY or retry in a moment.');
      const p = await Notification.requestPermission();
      setPermission(p);
      if (p !== 'granted') return;
      const reg = await navigator.serviceWorker.getRegistration();
      if (!reg) throw new Error('The app shell isn’t cached yet — reload once, then try again.');
      const s = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlBase64ToUint8Array(publicKey) });
      await api('/push/subscribe', { body: { endpoint: s.endpoint, keys: s.toJSON().keys, tz: ZONE, time } });
      localStorage.setItem('lumen-remind-time', time);
      setSub(s);
      toast(lt('toast.reminders.on.well.nudge.you.when.work.is.waiting'), 'ok');
    } catch (e) {
      toast((e as Error).message, 'err');
    } finally {
      setBusy(false);
    }
  };

  const disable = async () => {
    setBusy(true);
    try {
      if (sub) await sub.unsubscribe().catch(() => {});
      await api('/push/unsubscribe', { body: { endpoint: sub?.endpoint } });
      setSub(null);
      toast(lt('toast.reminders.off'), 'ok');
    } catch (e) {
      toast((e as Error).message, 'err');
    } finally {
      setBusy(false);
    }
  };

  const test = async () => {
    if (!sub) return;
    setBusy(true);
    try {
      await api('/push/test', { body: { endpoint: sub.endpoint } });
      toast(lt('toast.reminders.test.sent'), 'ok');
    } catch (e) {
      toast((e as Error).message, 'err');
    } finally {
      setBusy(false);
    }
  };

  const changeTime = async (next: string) => {
    setTime(next);
    localStorage.setItem('lumen-remind-time', next);
    if (!sub) return;
    try {
      await api('/push/subscribe', { body: { ...body(), time: next } });
    } catch (e) {
      toast((e as Error).message, 'err');
    }
  };

  if (!supported) {
    return (
      <p className="max-w-2xl text-[13.5px] leading-relaxed text-muted">
        This browser doesn’t support push notifications, so reminders aren’t available here. Everywhere else (Chrome, Edge, Firefox, Safari 16.4+, and installed apps) they work.
      </p>
    );
  }

  const on = !!sub && permission === 'granted';
  return (
    <div className="max-w-2xl space-y-4">
      <p className="text-[13.5px] leading-relaxed text-ink-2">
        One quiet nudge a day at the time you choose — <b>only when there’s work waiting</b> (due cards, new cards, Savant re-checks). No streaks, no guilt trips; when the plan is done, you hear
        nothing.
      </p>
      {permission === 'denied' && (
        <div className="rounded-lg border border-line bg-sunk px-4 py-3 text-[13px] text-ink-2">
          Notifications are blocked for this site. Allow them in your browser’s address-bar settings (the lock icon), then reload.
        </div>
      )}
      <div className="flex flex-wrap items-center gap-3">
        {on ? (
          <>
            <Button variant="secondary" onClick={() => void disable()} disabled={busy}>
              <BellOff className="size-3.5" /> Reminders on — turn off
            </Button>
            <Button variant="ghost" onClick={() => void test()} disabled={busy}>
              {lt('reminders.send.test')}
            </Button>
          </>
        ) : (
          <Button variant="primary" onClick={() => void enable()} disabled={busy}>
            <Bell className="size-3.5" /> Turn on reminders
          </Button>
        )}
        <label className="flex items-center gap-2 text-[13px] text-ink-2">
          At
          <select className="input h-9 w-28" aria-label={lt('aria.reminder.time')} value={time} onChange={(e) => void changeTime(e.target.value)} disabled={!on}>
            {TIMES.map((t) => (
              <option key={t} value={t}>
                {t}
              </option>
            ))}
          </select>
        </label>
        {on && <span className="text-[12.5px] text-muted">local time · {ZONE}</span>}
      </div>
    </div>
  );
}
