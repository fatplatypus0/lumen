import type { Question, Response, Reveal } from '../../api';

/**
 * Shared types and pure helpers for the Walkthrough feature: page standing,
 * run snapshots, coverage labels and the small formatting/classing functions
 * used by the split view, its header and its screens. Kept free of React so
 * every piece stays trivially testable (see walkPlanning.ts for the planner).
 */

export type WalkState = 'visited' | 'verified' | 'shaky';
export interface WalkRunState {
  runId: string;
  page: number;
  questionIds: number[];
  idx: number;
  response: Response | null;
  reveal: Reveal | null;
  correctIds: number[];
  wrongIds: number[];
  recall?: string | null;
  recallDone?: boolean;
  updatedAt?: string;
}
export interface WalkPage {
  page: number;
  questions: number;
  state: WalkState | null;
  correct: number;
  total: number;
  explained: number;
  proved_at: string | null;
  last_attempt_at: string | null;
  next_recheck_at: string | null;
  proof_fresh: boolean;
  gen_tries: number;
  gen_last_at: string | null;
  gen_last_note: string | null;
  text_chars: number;
  target_questions: number;
  coverage: 'covered' | 'few' | 'none' | 'low_text';
  complete: boolean;
  read_only: boolean;
  in_progress: boolean;
  run_state: WalkRunState | null;
}
export type WalkQ = Question & { source_page: number | null };
export interface WalkData {
  material: { id: number; name: string; kind: string; file_name: string | null; page_count: number | null; page_from: number | null; page_to: number | null; status: string };
  pages: WalkPage[];
  questions: WalkQ[];
}
export type Phase = 'predict' | 'read' | 'prove' | 'done';

export const TEXT_SIZES = [15, 16, 17, 18, 20];
const STATE_LABEL: Record<WalkState, string> = { visited: 'read, not checked yet', verified: 'page check passed', shaky: 'check not passed — revisit advised' };
export const pageComplete = (p: WalkPage) => p.complete ?? (p.read_only ? p.state === 'visited' || p.state === 'verified' : p.state === 'verified' && p.proof_fresh !== false);
export const pageNeedsQuestions = (p: WalkPage) => p.coverage === 'none' || p.coverage === 'few';
export const pageStateLabel = (p: WalkPage) => {
  if (p.run_state) return `questions in progress — ${p.run_state.correctIds.length + p.run_state.wrongIds.length} of ${p.questions} answered`;
  if (p.read_only) return p.state ? 'marked read — not tested (no questions)' : 'not visited yet — no questions';
  const base = p.state === 'verified' && p.proof_fresh === false ? 'check passed earlier — recheck due' : p.state ? STATE_LABEL[p.state] : 'not visited yet';
  const score = p.total > 0 && (p.state === 'verified' || p.state === 'shaky') ? ` — last score ${p.correct}/${p.total}` : '';
  const coverage = p.coverage === 'few' ? ` — ${p.questions} of ${p.target_questions} suggested questions` : p.coverage === 'low_text' ? ' — little readable text; coverage unknown' : '';
  const recheck = p.state === 'verified' && p.proof_fresh !== false && p.next_recheck_at ? ` — next recheck ${dateLabel(p.next_recheck_at)}` : '';
  return `${base}${score}${coverage}${recheck}`;
};
export const dateLabel = (iso: string | null) => {
  if (!iso) return '';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
};
export const meterColor = (pct: number) => (pct >= 70 ? 'bg-good' : pct >= 40 ? 'bg-mark-strong' : 'bg-bad');
export const shuffle = <T>(arr: T[]) => {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
};

export type ClosedKind = 'predict' | 'prove' | 'warmup' | 'recap' | 'remed' | 'extra' | 'explain';

export function modeState(recap: string, warmup: string): 'walk' | 'warmup' | 'recap' {
  if (recap === 'run' || recap === 'done') return 'recap';
  if (warmup === 'run') return 'warmup';
  return 'walk';
}
