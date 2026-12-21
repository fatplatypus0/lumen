/**
 * Browser push reminders: the daily nudge for work that is actually waiting.
 *
 * Each browser subscription carries its own IANA timezone and reminder time, so a
 * sweep can decide locally "is this the moment?" without a user table. The server
 * sweeps every minute (index.ts) and from /api/cron/sweep, and sends at most one
 * notification per browser per local day — only when today's plan has work left.
 *
 * VAPID keys come from VAPID_PUBLIC_KEY/VAPID_PRIVATE_KEY when provided; otherwise
 * a pair is generated once and kept in the settings table, so reminders work with
 * zero configuration everywhere (local, Render, Vercel).
 */
// Named imports: web-push is CommonJS, and tsx (the runtime) doesn't synthesize a
// default export for it the way vitest's transform does — the named bindings work in both.
import { generateVAPIDKeys, sendNotification } from 'web-push';
import { db, getSetting, setSetting } from './db.ts';
import { deckTodayBatch } from './study.ts';
import { savantDueByDeck } from './savant.ts';
import { HttpError } from './pdf.ts';

export interface PushSub {
  endpoint: string;
  p256dh: string;
  auth: string;
  tz: string;
  remind_time: string;
  enabled: number;
  last_sent: string | null;
}

const SUBJECT = process.env.VAPID_SUBJECT ?? 'mailto:lumen@localhost';
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

/** Zones Intl refuses throw a RangeError in the formatter constructor. */
function isValidTz(tz: string): boolean {
  try {
    return new Intl.DateTimeFormat('en', { timeZone: tz }).format(0).length > 0;
  } catch {
    return false;
  }
}

function envKeys(): { publicKey: string; privateKey: string } | null {
  const publicKey = process.env.VAPID_PUBLIC_KEY ?? '';
  const privateKey = process.env.VAPID_PRIVATE_KEY ?? '';
  return publicKey && privateKey ? { publicKey, privateKey } : null;
}

/** The public key browsers need to subscribe; generates + persists a pair on first use. */
export function vapidPublicKey(): string | null {
  try {
    return vapidDetails().publicKey;
  } catch {
    return null;
  }
}

function vapidDetails(): { publicKey: string; privateKey: string } {
  const fromEnv = envKeys();
  if (fromEnv) return fromEnv;
  const saved = getSetting('vapid');
  if (saved) {
    try {
      const p = JSON.parse(saved) as { publicKey: string; privateKey: string };
      if (p.publicKey && p.privateKey) return p;
    } catch {
      /* fall through to a fresh pair */
    }
  }
  const fresh = generateVAPIDKeys();
  setSetting('vapid', JSON.stringify(fresh));
  return fresh;
}

/** Validate + store (upsert) a browser subscription. Throws HttpError on bad input. */
export function subscribePush(input: { endpoint?: unknown; keys?: { p256dh?: unknown; auth?: unknown }; tz?: unknown; time?: unknown }): PushSub {
  const endpoint = typeof input.endpoint === 'string' ? input.endpoint : '';
  const p256dh = typeof input.keys?.p256dh === 'string' ? input.keys.p256dh : '';
  const auth = typeof input.keys?.auth === 'string' ? input.keys.auth : '';
  if (!endpoint.startsWith('https://')) throw new HttpError(400, 'That push endpoint doesn’t look valid.');
  if (!p256dh || !auth) throw new HttpError(400, 'The push subscription is missing its keys.');
  const tz = typeof input.tz === 'string' && input.tz ? input.tz : 'UTC';
  if (!isValidTz(tz)) throw new HttpError(400, 'Unknown timezone.');
  let time = '19:00';
  if (input.time !== undefined) {
    if (typeof input.time !== 'string' || !TIME_RE.test(input.time)) throw new HttpError(400, 'Reminder time must look like 19:30.');
    time = input.time;
  }
  db.prepare(
    `INSERT INTO push_subscriptions(endpoint, p256dh, auth, tz, remind_time, enabled, last_sent)
     VALUES (?,?,?,?,?,1,NULL)
     ON CONFLICT(endpoint) DO UPDATE SET p256dh=excluded.p256dh, auth=excluded.auth, tz=excluded.tz, remind_time=excluded.remind_time, enabled=1`,
  ).run(endpoint, p256dh, auth, tz, time);
  return { endpoint, p256dh, auth, tz, remind_time: time, enabled: 1, last_sent: null };
}

export function unsubscribePush(endpoint: unknown): boolean {
  return typeof endpoint === 'string' && db.prepare('DELETE FROM push_subscriptions WHERE endpoint = ?').run(endpoint).changes > 0;
}

export function listPushSubs(): PushSub[] {
  return db.prepare('SELECT * FROM push_subscriptions').all() as PushSub[];
}

export interface DueDigest {
  total: number;
  decks: { title: string; emoji: string; due: number }[];
}

/** Today's remaining work across decks — the same numbers the Today page plans from. */
export function dueDigest(): DueDigest {
  const rows = db.prepare('SELECT id, title, emoji, exam_date FROM decks').all() as { id: number; title: string; emoji: string; exam_date: string | null }[];
  const today = deckTodayBatch(rows);
  const savant = savantDueByDeck();
  const decks = rows
    .map((d) => {
      const t = today.get(d.id)!;
      return { title: d.title, emoji: d.emoji, due: t.reviews_due + t.new_quota + (savant.get(d.id) ?? 0) };
    })
    .filter((d) => d.due > 0)
    .sort((a, b) => b.due - a.due);
  return { total: decks.reduce((n, d) => n + d.due, 0), decks };
}

/** The notification itself; null when there is nothing worth interrupting for. */
export function reminderPayload(d: DueDigest): { title: string; body: string; url: string } | null {
  if (d.total <= 0) return null;
  const top = d.decks
    .slice(0, 3)
    .map((x) => `${x.emoji} ${x.title.length > 28 ? x.title.slice(0, 27) + '…' : x.title} · ${x.due}`)
    .join('\n');
  return { title: `${d.total} due today`, body: top, url: '/' };
}

/** Local calendar date (YYYY-MM-DD) and HH:MM for a timezone; throws on unknown zones. */
function localParts(tz: string, now: Date): { date: string; minutes: number; hm: string } {
  const date = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
  const hm = new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit', hour12: false }).format(now);
  const [h, m] = hm.split(':').map(Number);
  return { date, minutes: h * 60 + m, hm };
}

/**
 * Minutes since the reminder time, tolerant of a sweep that fires a little late
 * and of windows that cross midnight (23:58 → 00:01 still counts). Negative = not yet.
 */
function minutesSinceReminder(remind: string, nowMinutes: number): number {
  const [rh, rm] = remind.split(':').map(Number);
  const remindMinutes = rh * 60 + rm;
  const diff = nowMinutes - remindMinutes;
  return diff >= 0 ? diff : diff + 1440;
}

export async function sendPush(sub: PushSub, payload: { title: string; body: string; url: string }): Promise<boolean> {
  try {
    await sendNotification({ endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } }, JSON.stringify(payload), {
      vapidDetails: { subject: SUBJECT, ...vapidDetails() },
      TTL: 3600,
    });
    return true;
  } catch (e) {
    const status = (e as { statusCode?: number }).statusCode;
    if (status === 404 || status === 410) {
      unsubscribePush(sub.endpoint); // the browser is gone — stop trying
      return false;
    }
    throw e;
  }
}

const GRACE_MINUTES = 5; // a sweep slightly late (or a server that just booted) still delivers

/** One pass: nudge every enabled subscription whose local reminder time has come. */
export async function runReminderSweep(now = new Date()): Promise<{ sent: number; failed: number }> {
  const subs = db.prepare('SELECT * FROM push_subscriptions WHERE enabled = 1').all() as PushSub[];
  let sent = 0;
  let failed = 0;
  for (const sub of subs) {
    let parts: { date: string; minutes: number };
    try {
      parts = localParts(sub.tz, now);
    } catch {
      continue; // a bad stored timezone shouldn't block everyone else
    }
    if (minutesSinceReminder(sub.remind_time, parts.minutes) > GRACE_MINUTES) continue;
    if (sub.last_sent === parts.date) continue; // one nudge per browser per local day
    const payload = reminderPayload(dueDigest());
    if (!payload) {
      // Nothing due: don't notify, but don't re-check all day either.
      db.prepare('UPDATE push_subscriptions SET last_sent = ? WHERE endpoint = ?').run(parts.date, sub.endpoint);
      continue;
    }
    try {
      if (await sendPush(sub, payload)) {
        db.prepare('UPDATE push_subscriptions SET last_sent = ? WHERE endpoint = ?').run(parts.date, sub.endpoint);
        sent++;
      }
    } catch (e) {
      failed++;
      console.warn(`[push] send failed for ${sub.endpoint.slice(0, 60)}…:`, e instanceof Error ? e.message : e);
    }
  }
  return { sent, failed };
}
