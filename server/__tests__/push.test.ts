// @vitest-environment node
/**
 * Push reminders: subscription validation/upsert, the daily sweep (timezone math,
 * one-per-day guard, grace window), payload shaping, and dead-endpoint cleanup.
 * web-push itself is mocked — the sandbox has no route to a push service, and the
 * crypto is the library's job, not ours.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ sendNotification: vi.fn(async (..._args: unknown[]) => undefined) }));
vi.mock('web-push', () => {
  const generateVAPIDKeys = () => ({ publicKey: 'test-public-key', privateKey: 'test-private-key' });
  return { default: { generateVAPIDKeys, sendNotification: h.sendNotification }, generateVAPIDKeys, sendNotification: h.sendNotification };
});

import { db, getSetting } from '../db.ts';
import { dueDigest, listPushSubs, reminderPayload, runReminderSweep, subscribePush, unsubscribePush, vapidPublicKey } from '../push.ts';
import { HttpError } from '../pdf.ts';

const ENDPOINT = 'https://push.example.com/abc123';

function seedDueDeck(): void {
  const deckId = Number(db.prepare('INSERT INTO decks(title) VALUES (?)').run('Biology').lastInsertRowid);
  db.prepare('INSERT INTO cards(deck_id, front, back, due, state) VALUES (?,?,?,?,1)').run(deckId, 'Q', 'A', new Date(Date.now() - 1000).toISOString());
}

beforeEach(() => {
  h.sendNotification.mockClear();
  db.prepare('DELETE FROM push_subscriptions').run();
  db.prepare('DELETE FROM card_reviews').run();
  db.prepare('DELETE FROM attempts').run();
  db.prepare('DELETE FROM cards').run();
  db.prepare('DELETE FROM questions').run();
  db.prepare('DELETE FROM concepts').run();
  db.prepare('DELETE FROM materials').run();
  db.prepare('DELETE FROM decks').run();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('vapid keys', () => {
  it('generates once and reuses the stored pair', () => {
    const a = vapidPublicKey();
    const b = vapidPublicKey();
    expect(a).toBe('test-public-key');
    expect(b).toBe(a);
    expect(getSetting('vapid')).toContain('test-public-key');
  });
});

describe('subscribePush', () => {
  it('stores a valid subscription with its timezone and time', () => {
    const sub = subscribePush({ endpoint: ENDPOINT, keys: { p256dh: 'p', auth: 'a' }, tz: 'Europe/Berlin', time: '07:30' });
    expect(sub.tz).toBe('Europe/Berlin');
    expect(sub.remind_time).toBe('07:30');
    expect(listPushSubs()).toHaveLength(1);
  });

  it('upserts on the same endpoint instead of duplicating', () => {
    subscribePush({ endpoint: ENDPOINT, keys: { p256dh: 'p', auth: 'a' }, tz: 'UTC', time: '19:00' });
    subscribePush({ endpoint: ENDPOINT, keys: { p256dh: 'p2', auth: 'a2' }, tz: 'UTC', time: '21:15' });
    const subs = listPushSubs();
    expect(subs).toHaveLength(1);
    expect(subs[0].remind_time).toBe('21:15');
    expect(subs[0].p256dh).toBe('p2');
  });

  it('rejects non-https endpoints, missing keys, bad times and unknown zones', () => {
    expect(() => subscribePush({ endpoint: 'http://insecure', keys: { p256dh: 'p', auth: 'a' } })).toThrow(HttpError);
    expect(() => subscribePush({ endpoint: ENDPOINT, keys: {} })).toThrow(HttpError);
    expect(() => subscribePush({ endpoint: ENDPOINT, keys: { p256dh: 'p', auth: 'a' }, time: '25:99' })).toThrow(HttpError);
    expect(() => subscribePush({ endpoint: ENDPOINT, keys: { p256dh: 'p', auth: 'a' }, tz: 'Mars/Olympus' })).toThrow(HttpError);
    expect(listPushSubs()).toHaveLength(0);
  });

  it('defaults the time to 19:00 and the zone to UTC when omitted', () => {
    const sub = subscribePush({ endpoint: ENDPOINT, keys: { p256dh: 'p', auth: 'a' } });
    expect(sub.remind_time).toBe('19:00');
    expect(sub.tz).toBe('UTC');
  });
});

describe('unsubscribePush', () => {
  it('removes the row and reports whether anything was deleted', () => {
    subscribePush({ endpoint: ENDPOINT, keys: { p256dh: 'p', auth: 'a' } });
    expect(unsubscribePush(ENDPOINT)).toBe(true);
    expect(unsubscribePush(ENDPOINT)).toBe(false);
    expect(listPushSubs()).toHaveLength(0);
  });
});

describe('dueDigest / reminderPayload', () => {
  it('sums due + new + Savant work and shapes the notification', () => {
    seedDueDeck();
    const d = dueDigest();
    expect(d.total).toBeGreaterThanOrEqual(1);
    expect(d.decks[0].title).toBe('Biology');
    const p = reminderPayload(d)!;
    expect(p.title).toMatch(/1 due today|^\d+ due today$/);
    expect(p.body).toContain('Biology');
    expect(p.url).toBe('/');
  });

  it('returns null (no notification) when nothing is waiting', () => {
    expect(dueDigest().total).toBe(0);
    expect(reminderPayload(dueDigest())).toBeNull();
  });
});

describe('runReminderSweep', () => {
  it('sends exactly once per local day at the chosen time', async () => {
    seedDueDeck();
    subscribePush({ endpoint: ENDPOINT, keys: { p256dh: 'p', auth: 'a' }, tz: 'UTC', time: '19:30' });
    const at = new Date('2026-12-20T19:30:15Z');

    const first = await runReminderSweep(at);
    expect(first.sent).toBe(1);
    expect(h.sendNotification).toHaveBeenCalledTimes(1);
    const call = h.sendNotification.mock.calls[0]!;
    expect((call[0] as { endpoint: string }).endpoint).toBe(ENDPOINT);
    expect((JSON.parse(call[1] as string) as { title: string }).title).toMatch(/due today$/);

    const again = await runReminderSweep(new Date('2026-12-20T19:31:00Z'));
    expect(again.sent).toBe(0);
    expect(h.sendNotification).toHaveBeenCalledTimes(1); // still one
  });

  it('stays quiet before the reminder time and after the grace window', async () => {
    seedDueDeck();
    subscribePush({ endpoint: ENDPOINT, keys: { p256dh: 'p', auth: 'a' }, tz: 'UTC', time: '19:30' });

    expect((await runReminderSweep(new Date('2026-12-20T10:00:00Z'))).sent).toBe(0);
    expect((await runReminderSweep(new Date('2026-12-20T19:34:59Z'))).sent).toBe(1); // inside the 5-minute grace
    expect(h.sendNotification).toHaveBeenCalledTimes(1);
    expect((await runReminderSweep(new Date('2026-12-20T19:40:00Z'))).sent).toBe(0); // too late, and already sent
  });

  it('crosses midnight: 23:58 reminder still fires at 00:02', async () => {
    seedDueDeck();
    subscribePush({ endpoint: ENDPOINT, keys: { p256dh: 'p', auth: 'a' }, tz: 'UTC', time: '23:58' });
    expect((await runReminderSweep(new Date('2026-12-21T00:02:00Z'))).sent).toBe(1);
  });

  it('respects the subscriber’s own timezone', async () => {
    seedDueDeck();
    // 19:30 in New York = 00:30 UTC (winter, EST = UTC-5)
    subscribePush({ endpoint: ENDPOINT, keys: { p256dh: 'p', auth: 'a' }, tz: 'America/New_York', time: '19:30' });
    expect((await runReminderSweep(new Date('2026-12-20T19:31:00Z'))).sent).toBe(0); // 14:31 in New York
    expect((await runReminderSweep(new Date('2026-12-21T00:31:00Z'))).sent).toBe(1); // 19:31 in New York
  });

  it('marks the day without sending when nothing is due', async () => {
    subscribePush({ endpoint: ENDPOINT, keys: { p256dh: 'p', auth: 'a' }, tz: 'UTC', time: '19:30' });
    const r = await runReminderSweep(new Date('2026-12-20T19:30:15Z'));
    expect(r.sent).toBe(0);
    expect(h.sendNotification).not.toHaveBeenCalled();
    expect(listPushSubs()[0].last_sent).toBe('2026-12-20');
  });

  it('drops subscriptions the push service reports as gone (410)', async () => {
    seedDueDeck();
    subscribePush({ endpoint: ENDPOINT, keys: { p256dh: 'p', auth: 'a' }, tz: 'UTC', time: '19:30' });
    h.sendNotification.mockRejectedValueOnce(Object.assign(new Error('Gone'), { statusCode: 410 }));
    await runReminderSweep(new Date('2026-12-20T19:30:15Z'));
    expect(listPushSubs()).toHaveLength(0);
  });

  it('keeps the subscription when a send fails transiently (no daily mark)', async () => {
    seedDueDeck();
    subscribePush({ endpoint: ENDPOINT, keys: { p256dh: 'p', auth: 'a' }, tz: 'UTC', time: '19:30' });
    h.sendNotification.mockRejectedValueOnce(new Error('network down'));
    const r = await runReminderSweep(new Date('2026-12-20T19:30:15Z'));
    expect(r.failed).toBe(1);
    expect(listPushSubs()).toHaveLength(1);
    expect(listPushSubs()[0].last_sent).toBeNull(); // a later sweep may retry
  });
});
