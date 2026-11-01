import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { Md, Rich } from '../../../components/Rich';
import { CornerDownRight } from 'lucide-react';
import { api, type Question, type Response, type SavantAnswer, type SavantItem, type SavantStep, type SavantTopic } from '../../../api';
import { paths } from '../../../paths';
import { useToast } from '../../../components/ui';
import { isAnswered } from '../../../components/QuestionView';

export type Act = (action: string, extra?: Record<string, unknown>) => Promise<void>;
export type StepOf<K extends SavantStep['kind']> = Extract<SavantStep, { kind: K }>;

export const PHASES = [
  { id: 'pretest', label: 'Guess' },
  { id: 'lesson', label: 'Learn' },
  { id: 'recall', label: 'Recall' },
  { id: 'quiz', label: 'Master' },
] as const;
/** True while the learner looks back at a finished step: the live step stays mounted (hidden) so nothing typed is lost, but its keys are off. */
export const REVIEWING = { current: false };
export type Review = { topicId: number; tab: 0 | 1 | 2 };
export const phaseIndex = (p: SavantTopic['phase']) => (p === 'pretest' ? 0 : p === 'lesson' ? 1 : p === 'recall' ? 2 : p === 'done' ? 4 : 3);
export const cleanTitle = (t: string) => t.replace(/^\d+(\.\d+)*\.?\s+/, '');
export const md = (s: string) => <Md components={{ a: ({ children }) => <span>{children}</span> }}>{s}</Md>;

export interface Ctx {
  deckId: number;
  materialId: number;
  offset: number;
  act: Act;
  busy: boolean;
  load: () => Promise<void>;
  topics: SavantTopic[];
  current: SavantTopic | null;
  offline: boolean;
  review: Review | null; // looking back at a finished step
  openReview: (r: Review | null) => void;
  finale: boolean; // chapter check running: no looking back
}

export function keyOf(s: SavantStep): string {
  switch (s.kind) {
    case 'pretest':
    case 'finale-question':
      return `${s.kind}-${s.item.id}`;
    case 'question':
      return `q-${s.item.id}`;
    case 'reteach':
      return `rt-${s.pointId}-${s.misses}`;
    case 'round-review':
      return `rr-${s.mode}-${s.round}`;
    case 'lesson':
    case 'recall':
    case 'preparing':
    case 'mastered':
      return `${s.kind}-${s.topicId}`;
    default:
      return s.kind;
  }
}

// ================================================================= small shared blocks

export function Center({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="mx-auto max-w-lg py-20 text-center">
      <div className="font-serif text-[26px] leading-tight">{title}</div>
      <div className="mt-3 text-[14px] leading-relaxed text-muted">{children}</div>
    </div>
  );
}

export function OfflineNote({ ctx }: { ctx: Ctx }) {
  if (!ctx.offline) return null;
  return (
    <p className="mt-6 text-[12px] text-faint">
      Made with the offline generator (no AI provider was available).{' '}
      <Link to={paths.settings()} className="underline hover:text-ink">
        Add an AI provider
      </Link>{' '}
      for written lessons and better questions.
    </p>
  );
}

// ================================================================= answering helpers

export function useQuestionKeys(o: { q: Question | null; response: Response | null; setResponse: (r: Response) => void; revealed: boolean; onEnter: () => void; onShiftEnter?: () => void }) {
  const ref = useRef(o);
  ref.current = o;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (REVIEWING.current) return;
      const { q, response, setResponse, revealed, onEnter, onShiftEnter } = ref.current;
      if (!q || e.metaKey || e.ctrlKey || e.altKey) return;
      const el = e.target as HTMLElement;
      const typing = ['TEXTAREA', 'INPUT', 'SELECT'].includes(el.tagName);
      if (el.tagName === 'BUTTON' && e.key === 'Enter') return; // let focused buttons work normally
      if (e.key === 'Enter') {
        if (typing && el.tagName !== 'TEXTAREA') return;
        if (e.shiftKey && el.tagName === 'TEXTAREA') return; // new line
        e.preventDefault();
        if (e.shiftKey && onShiftEnter && !revealed) onShiftEnter();
        else onEnter();
        return;
      }
      if (typing || revealed) return;
      const k = e.key.toLowerCase();
      let idx = /^[1-8]$/.test(k) ? Number(k) - 1 : 'abcdefgh'.indexOf(k);
      if (q.type === 'tf') {
        if (k === 't') idx = 0;
        if (k === 'f') idx = 1;
        if (idx === 0 || idx === 1) setResponse({ answer: idx === 0 });
        return;
      }
      if (idx < 0 || idx >= (q.options?.length ?? 0)) return;
      if (q.type === 'mc') setResponse({ choice: idx });
      if (q.type === 'multi') {
        const cur = new Set(response?.choices ?? []);
        if (cur.has(idx)) cur.delete(idx);
        else cur.add(idx);
        setResponse({ choices: [...cur].sort() });
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  useEffect(() => {
    if (o.q?.type === 'short' && !o.revealed) setTimeout(() => (document.querySelector('[data-autofocus]') as HTMLTextAreaElement | null)?.focus(), 60);
  }, [o.q, o.revealed]);
}

export const Kbd = ({ children, dark }: { children: ReactNode; dark?: boolean }) => (
  <span className={`kbd ml-1 ${dark ? 'border-on-ink/25 bg-on-ink/10 text-on-ink/70 shadow-none' : ''}`}>{children}</span>
);

export function useAnswer(item: SavantItem) {
  const toast = useToast();
  const [response, setResponse] = useState<Response | null>(null);
  const [reveal, setReveal] = useState<SavantAnswer | null>(null);
  const [sending, setSending] = useState(false);
  const started = useRef(Date.now());
  const inflight = useRef(false);
  const submit = async (opts: { confidence?: 'sure' | 'unsure'; giveUp?: boolean } = {}) => {
    if (reveal || inflight.current) return null;
    if (!opts.giveUp && !isAnswered(item.question, response)) return null;
    inflight.current = true;
    setSending(true);
    try {
      const r = await api<SavantAnswer & { recorded?: boolean }>(`/savant/items/${item.id}/answer`, {
        body: { response: opts.giveUp ? null : response, confidence: opts.confidence ?? 'sure', giveUp: !!opts.giveUp, timeMs: Date.now() - started.current },
      });
      (document.activeElement as HTMLElement | null)?.blur?.();
      if (!r.recorded) setReveal(r);
      return r;
    } catch (e) {
      toast((e as Error).message, 'err');
      return null;
    } finally {
      inflight.current = false;
      setSending(false);
    }
  };
  return { response, setResponse, reveal, submit, sending };
}

// ================================================================= summary list

export function SummaryList({ items }: { items: string[] }) {
  return (
    <ul className="mt-3 space-y-2.5">
      {items.map((s, i) => (
        <li key={i} className="flex gap-3 text-[15.5px] leading-snug text-ink">
          <CornerDownRight className="mt-1 size-3.5 shrink-0 text-faint" />
          <span>
            <Rich text={s} />
          </span>
        </li>
      ))}
    </ul>
  );
}
