/**
 * Flow-state difficulty (opt-in): keep the drill's hit-rate inside the 70–85% band —
 * the zone where practice is effortful but winnable. The window is the attempt stream
 * itself: scored drill attempts made since the band last changed (or since flow was
 * turned on), so no extra instrumentation and the state survives a reload.
 *
 * Rules, deliberately small:
 *  - fewer than FLOW_MIN outcomes → warm up (report the partial hit, change nothing);
 *  - hit > 85% → step one band up (easy → medium → hard; hard clamps at 'ceiling');
 *  - hit < 70% → step one band down (hard → medium → easy; easy clamps at 'floor');
 *  - inside the band → hold. Only a real step resets the window, so after a change
 *    the controller re-judges on fresh outcomes at the new band instead of thrashing.
 *
 * Nothing here runs unless a request says `flow: true` — the default drill path is
 * byte-for-byte the old behavior.
 */
import { db } from './db.ts';

export const FLOW_LOW = 0.7;
export const FLOW_HIGH = 0.85;
/** Outcomes needed at the current band before the window is judged. */
export const FLOW_MIN = 6;
/** Rolling cap once the window is open — adaptation stays live, not historical. */
export const FLOW_WINDOW = 10;

export type FlowBand = 'easy' | 'medium' | 'hard';
export type FlowStep = 'warm' | 'hold' | 'up' | 'down' | 'ceiling' | 'floor';

export interface FlowState {
  /** The band to practice at now (what the pool gets filtered by). */
  band: FlowBand;
  /** Hit-rate over the window; null while the window is empty. */
  hit: number | null;
  /** Outcomes in the window. */
  n: number;
  /** What the controller just decided. */
  step: FlowStep;
  /** Judging threshold, for the UI's warming counter. */
  min: number;
}

/** Pure controller: band in, decision out. `outcomes` is oldest → newest. */
export function flowStep(band: FlowBand, outcomes: boolean[]): FlowState {
  const n = outcomes.length;
  const hit = n ? outcomes.filter(Boolean).length / n : null;
  if (hit === null || n < FLOW_MIN) return { band, hit, n, step: 'warm', min: FLOW_MIN };
  if (hit > FLOW_HIGH) {
    if (band === 'hard') return { band, hit, n, step: 'ceiling', min: FLOW_MIN };
    return { band: band === 'easy' ? 'medium' : 'hard', hit, n, step: 'up', min: FLOW_MIN };
  }
  if (hit < FLOW_LOW) {
    if (band === 'easy') return { band, hit, n, step: 'floor', min: FLOW_MIN };
    return { band: band === 'hard' ? 'medium' : 'easy', hit, n, step: 'down', min: FLOW_MIN };
  }
  return { band, hit, n, step: 'hold', min: FLOW_MIN };
}

/**
 * Read the stream: scored drill attempts after `since` (the id of the attempt that
 * opened or last reset the window), newest first, capped to the rolling window.
 * `since === null` means flow was just switched on — judge nothing from history,
 * because those outcomes were earned at some other band.
 */
export function flowState(deckId: number, band: FlowBand, since: number | null): FlowState {
  if (since === null) return flowStep(band, []);
  const rows = db
    .prepare(
      `SELECT correct FROM attempts
       WHERE deck_id = ? AND id > ? AND context = 'drill' AND correct IS NOT NULL
       ORDER BY id DESC LIMIT ?`,
    )
    .all(deckId, since, FLOW_WINDOW) as { correct: number }[];
  return flowStep(
    band,
    rows.map((r) => !!r.correct),
  );
}
