import { api } from './api';
import { t } from './i18n';

/**
 * Offline review support. Ratings made without a connection are queued here with their
 * real timestamps and replayed (in order) when the network returns — the server backdates
 * them so FSRS scheduling and streaks stay honest. The due-card queue is also cached per
 * deck so a review session can *start* offline.
 */

export type Rating = 1 | 2 | 3 | 4;
interface PendingReview {
  cardId: number;
  rating: Rating;
  at: string; // ISO timestamp of the actual review
}

const PENDING_KEY = 'lumen-pending-reviews';
const CACHE_PREFIX = 'lumen-card-cache-';
/** Fired on window whenever the pending queue changes or a flush completes. */
export const SYNC_EVENT = 'lumen-offline-sync';

export const isOffline = (e: unknown): boolean => e instanceof Error && e.message === t('error.server.unreachable');

const read = (): PendingReview[] => {
  try {
    return JSON.parse(localStorage.getItem(PENDING_KEY) ?? '[]') as PendingReview[];
  } catch {
    return [];
  }
};
const write = (list: PendingReview[]) => {
  try {
    if (list.length === 0) localStorage.removeItem(PENDING_KEY);
    else localStorage.setItem(PENDING_KEY, JSON.stringify(list));
  } catch {
    /* storage full/blocked — the rating was still applied optimistically */
  }
  window.dispatchEvent(new CustomEvent(SYNC_EVENT, { detail: { pending: list.length, synced: 0 } }));
};

export const pendingCount = (): number => read().length;
export const pendingCardIds = (): Set<number> => new Set(read().map((p) => p.cardId));

/** Remember a rating made while offline. */
export function queueReview(cardId: number, rating: Rating) {
  write([...read(), { cardId, rating, at: new Date().toISOString() }]);
}

let flushing = false;
/**
 * Replay queued ratings oldest-first. Stops at the first network failure (we'll get called
 * again on 'online'); permanent errors (card deleted, bad request) drop the entry so one
 * poisoned rating can't block the queue forever.
 */
export async function flushPending(): Promise<number> {
  if (flushing) return 0;
  flushing = true;
  let synced = 0;
  try {
    let list = read();
    while (list.length > 0) {
      const next = list[0];
      try {
        await api(`/cards/${next.cardId}/review`, { body: { rating: next.rating, reviewedAt: next.at } });
        synced++;
      } catch (e) {
        if (isOffline(e)) break; // still offline — try again later
        // 4xx etc.: unrecoverable for this entry, drop it and keep going
      }
      list = list.slice(1);
      write(list);
    }
  } finally {
    flushing = false;
  }
  if (synced > 0) window.dispatchEvent(new CustomEvent(SYNC_EVENT, { detail: { pending: read().length, synced } }));
  return synced;
}

// ---- due-queue cache: lets a session start with no connection at all
export function cacheQueue(deckId: number, cards: unknown[]) {
  try {
    localStorage.setItem(`${CACHE_PREFIX}${deckId}`, JSON.stringify({ at: Date.now(), cards }));
  } catch {
    /* best effort */
  }
}

export function cachedQueue<T extends { id: number }>(deckId: number): T[] | null {
  try {
    const raw = localStorage.getItem(`${CACHE_PREFIX}${deckId}`);
    if (!raw) return null;
    const { at, cards } = JSON.parse(raw) as { at: number; cards: T[] };
    if (Date.now() - at > 3 * 86400000) return null; // stale beyond use
    const rated = pendingCardIds();
    return cards.filter((c) => !rated.has(c.id));
  } catch {
    return null;
  }
}

// Replay whenever connectivity returns, and once on app start.
window.addEventListener('online', () => void flushPending());
if (pendingCount() > 0) setTimeout(() => void flushPending(), 1500);
