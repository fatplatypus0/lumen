import { getLocale, t, tf } from './i18n';
/** What the server told us at startup: sign-in state and where files go (see /api/session). */
export interface Session {
  authRequired: boolean;
  authed: boolean;
  locked: boolean;
  cloud: boolean;
  /** Vercel Blob store mode (cloud only, once signed in). */
  blobAccess?: 'public' | 'private' | null;
  backups: boolean;
  problems: string[];
}
export let session: Session = { authRequired: false, authed: true, locked: false, cloud: false, backups: true, problems: [] };
export const setSession = (s: Session) => (session = s);
/** Ask the app to show the sign-in screen (e.g. the session cookie expired). */
const needSignIn = () => window.dispatchEvent(new Event('lumen-auth'));

/** Turn a failed response into a message a person can act on (proxy pages are HTML, not our JSON errors). */
function errorFor(status: number, data: unknown): string {
  const own = (data as { error?: string } | null)?.error;
  if ((data as { code?: string } | null)?.code === 'AUTH') needSignIn();
  if (own) return own;
  if (status === 0 || status === 502 || status === 503 || status === 504) return t('error.server.unreachable');
  if (status === 403 || status === 401) return t('error.preview.expired');
  if (status === 413) return t('error.upload.too.large');
  return tf('error.request.failed', { status });
}
const parse = (text: string): unknown => {
  try {
    return text ? JSON.parse(text) : null;
  } catch {
    return text;
  }
};

/**
 * Cloud version: Vercel functions accept at most ~4.5 MB per request, so files go from the browser straight
 * to Vercel Blob first; the form then only carries their keys (`blobs`). Locally the form is sent as is.
 */
async function prepareForm(form: FormData, onProgress?: (fraction: number) => void): Promise<FormData> {
  const files = form.getAll('files').filter((f): f is File => f instanceof Blob);
  if (!session.cloud || files.length === 0) return form;
  const { uploadPresigned } = await import('@vercel/blob/client');
  let access = session.blobAccess;
  if (!access) {
    const r = await fetch('/api/blob/access');
    const j = (await r.json().catch(() => ({}))) as { access?: 'public' | 'private'; error?: string };
    if (!r.ok || !j.access) throw new Error(j.error || t('error.file.storage'));
    access = session.blobAccess = j.access;
  }
  const total = files.reduce((n, f) => n + f.size, 0) || 1;
  const loaded = files.map(() => 0);
  const report = () => onProgress?.(Math.min(0.99, loaded.reduce((a, b) => a + b, 0) / total));
  const blobs: { key: string; name: string }[] = [];
  for (let i = 0; i < files.length; i++) {
    const f = files[i];
    const name = f.name || 'file.pdf';
    const ext = (name.match(/\.(pdf|txt|md|markdown|csv|docx|pptx)$/i)?.[1] ?? (f.type === 'application/pdf' ? 'pdf' : 'bin')).toLowerCase();
    const key = `files/${crypto.randomUUID()}.${ext}`;
    try {
      await uploadPresigned(key, f, {
        access,
        handleUploadUrl: '/api/blob/upload',
        multipart: f.size > 8 * 1024 * 1024,
        contentType: f.type || undefined,
        onUploadProgress: (e) => {
          loaded[i] = e.loaded;
          report();
        },
      });
    } catch (e) {
      throw new Error(`Couldn’t upload “${name}”: ${(e as Error).message}`, { cause: e });
    }
    loaded[i] = f.size;
    report();
    blobs.push({ key, name });
  }
  const out = new FormData();
  for (const [k, v] of form.entries()) if (k !== 'files') out.append(k, v);
  out.append('blobs', JSON.stringify(blobs));
  return out;
}

export async function api<T = unknown>(path: string, opts: { method?: string; body?: unknown; form?: FormData } = {}): Promise<T> {
  const init: RequestInit = { method: opts.method ?? (opts.body || opts.form ? 'POST' : 'GET'), headers: { 'x-lumen-lang': getLocale() } };
  if (opts.form) init.body = await prepareForm(opts.form);
  else if (opts.body !== undefined) {
    init.body = JSON.stringify(opts.body);
    init.headers = { ...init.headers, 'Content-Type': 'application/json' };
  }
  let res: globalThis.Response;
  try {
    res = await fetch(`/api${path}`, init);
  } catch {
    throw new Error(t('error.server.unreachable'));
  }
  const data = parse(await res.text().catch(() => ''));
  if (!res.ok) throw new Error(errorFor(res.status, data));
  return data as T;
}

/** POST a form with upload progress (0..1). Same errors as api(). */
export async function upload<T = unknown>(path: string, formIn: FormData, onProgress?: (fraction: number) => void): Promise<T> {
  const cloud = session.cloud && formIn.getAll('files').length > 0;
  const form = await prepareForm(formIn, onProgress);
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', `/api${path}`);
    if (!cloud) xhr.upload.onprogress = (e) => e.lengthComputable && onProgress?.(e.loaded / e.total);
    xhr.upload.onload = () => onProgress?.(1);
    xhr.onload = () => {
      const data = parse(xhr.responseText);
      if (xhr.status >= 200 && xhr.status < 300) resolve(data as T);
      else reject(new Error(errorFor(xhr.status, data)));
    };
    xhr.onerror = () => reject(new Error(t('error.server.unreachable')));
    xhr.ontimeout = () => reject(new Error(t('error.server.unreachable')));
    xhr.send(form);
  });
}

export type QType = 'mc' | 'tf' | 'multi' | 'short' | 'recall';

export interface DeckSummary {
  id: number;
  title: string;
  emoji: string;
  exam_date: string | null;
  created_at: string;
  files: number;
  processing: boolean;
  mastery: number;
  cardsDue: number;
  savantDue: number;
  questions: number;
  streak: number;
}

/** One deck's slice of the daily plan (GET /api/today). */
export interface TodayDeck {
  id: number;
  title: string;
  emoji: string;
  exam_date: string | null;
  days_left: number | null;
  exam_past: boolean;
  cards_total: number;
  reviews_due: number;
  new_remaining: number;
  new_quota: number;
  questions: number;
  mistakes: number;
  practice_goal: number;
  done_reviews: number;
  done_practice: number;
  weak_spots: number;
  weakest: string | null;
  processing: boolean;
  savant_due: number;
}

/** A practiced concept whose effective mastery has sagged (GET /api/decks/:id/weakspots). */
export interface WeakSpot {
  id: number;
  name: string;
  importance: number;
  attempts: number;
  accuracy: number;
  mastery: number;
  retention: number;
  mistakes: number;
  questions: number;
  score: number;
  /** Days until predicted recall falls to ~70%; 0 = already there, null = never retrieved. */
  forgetInDays: number | null;
}

export interface TodayPlan {
  date: string;
  decks: TodayDeck[];
}

/** One grounded question from the page tutor (server/tutor.ts). */
export interface TutorQuestion {
  question: string;
  quote: string | null;
  page: number;
}
/** POST /decks/:id/tutor — a live Socratic turn, or offline warm-ups when AI is off. */
export type TutorResponse = { offline: false; question: string; quote: string | null; page: number } | { offline: true; warmups: TutorQuestion[] };

/** POST /today/plan — the Today page's AI battle plan (server/plan.ts). */
export interface BattlePlanResponse {
  available: boolean;
  date: string;
  lines: string[] | null;
  cached: boolean;
  error?: string;
}

export interface Material {
  id: number;
  deck_id: number;
  kind: 'pdf' | 'text' | 'docx' | 'pptx';
  name: string;
  page_count: number | null;
  file_name: string | null;
  parent_id: number | null;
  page_from: number | null;
  page_to: number | null;
  study: number;
  status: 'pending' | 'extracting' | 'generating' | 'ready' | 'stored' | 'error';
  progress: number;
  generator: 'ai' | 'offline' | null;
  error: string | null;
  created_at: string;
  questions?: number;
  cards?: number;
}

export interface Concept {
  id: number;
  name: string;
  summary: string | null;
  importance: number;
  attempts: number;
  correct: number;
  material_id: number | null;
  source_page: number | null;
  mastery: number; // accuracy × predicted retention right now
  rawMastery: number; // accuracy only (how well it went when last practiced)
  retention: number; // 0..1 predicted recall right now (forgetting curve)
  forgetInDays: number | null; // days until recall fades to ~70%; 0 = fading now, null = never retrieved
  label: string;
}

export interface CalibrationStats {
  sure: { n: number; accuracy: number | null };
  unsure: { n: number; accuracy: number | null };
  gap: number | null;
  confidentMissRate: number | null;
  brier: number | null; // proper-score summary of the ratings; lower is better
  n: number;
}
export interface DeckStats {
  mastery: number;
  concepts: Concept[];
  readiness: { now: number; at_exam: number | null; exam_date: string | null };
  calibration: CalibrationStats;
  questions: { total: number; seen: number; retired: number; mistakes: number };
  week: { answered: number; accuracy: number | null };
  today: number;
  cards: { total: number; due: number };
  streak: number;
}

export interface DeckDetail {
  id: number;
  title: string;
  emoji: string;
  exam_date: string | null;
  created_at: string;
  ai: boolean;
  materials: Material[];
  stats: DeckStats;
  savant_due?: number;
}

export interface Question {
  id: number;
  type: QType;
  level: number;
  stem: string;
  options?: string[];
  selectCount?: number;
  concept: string | null;
  concept_id: number | null;
  material_id: number | null;
  times_seen: number;
  /** Extracted diagram attached to this question, if any. */
  figure?: { id: number; caption: string } | null;
}

export interface Response {
  choice?: number;
  answer?: boolean | string;
  choices?: number[];
}

export interface Reveal {
  attemptId?: number;
  correct: boolean;
  score: number;
  feedback?: string;
  answer: number | boolean | string | number[];
  accept?: string[];
  explanation: string;
  option_explanations?: string[];
  source: {
    page: number | null;
    originalPage: number | null;
    quote: string | null;
    material: { id: number; name: string; kind: string } | null;
  };
  concept: { name: string; mastery: number; label: string } | null;
}

export interface Flashcard {
  id: number;
  front: string;
  back: string;
  material_id: number | null;
  source_page: number | null;
  /** Extracted diagram on the card's front, if any. */
  figure?: { id: number; caption: string | null } | null;
  enabled: boolean;
  due: string;
  lapses: number;
  leech: boolean; // failed so often it was pulled from rotation — rewrite it or relearn the concept
  stage: 'New' | 'Learning' | 'Reviewing' | 'Known' | 'Mastered';
  intervals: { again: string; hard: string; good: string; easy: string };
  suspendedAsLeech?: boolean; // set on the review response that triggered the suspension
}

export interface Doc {
  id: number;
  deck_id: number;
  material_id: number | null;
  kind: 'guide' | 'summary';
  instructions: string | null;
  content: string;
  generator: string;
  created_at: string;
}

export interface TestResult extends Partial<Reveal> {
  questionId: number;
  response: Response | null;
  unanswered: boolean;
}

export interface Test {
  id: number;
  deck_id: number;
  config: { count: number; types: QType[]; timeLimitMin: number | null; materialId?: number | null };
  time_limit_sec: number | null;
  started_at: string;
  submitted_at: string | null;
  score: number | null;
  questions: Question[];
  results: TestResult[] | null;
}

export interface ProviderHealth {
  okCount: number;
  failCount: number;
  lastOkAt: number | null;
  lastErrorAt: number | null;
  lastError: string | null;
  lastLatencyMs: number | null;
  cooldownUntil: number | null;
  cooling: boolean;
  last_served: boolean;
}
export interface ProviderView {
  id: string;
  name: string;
  base_url: string;
  model: string;
  light_model?: string;
  enabled: boolean;
  key_hint: string | null;
  usable: boolean;
  position: number;
  health: ProviderHealth;
}
export interface Attempt {
  providerId: string;
  provider: string;
  model: string;
  ok: boolean;
  ms: number;
  error?: string;
  kind?: string;
}
export interface Settings {
  ai: boolean;
  llm_model: string | null;
  max_providers: number;
  providers: ProviderView[];
  env_provider: { name: string; base_url: string; model: string } | null;
  /** Discovered local Ollama (Tier 3) — null on deployed instances and when nothing listens. */
  ollama: { url: string; model: string } | null;
  activity: { at: number; ok: boolean; servedBy: string | null; attempts: Attempt[] }[];
  backup?: { dirtySince: string | null; lastBackupAt: string | null; decks: number; autoBackup?: { dir: string; keep: number; lastAt: string | null } };
  push?: { publicKey: string | null };
  /** Settings → Daily goals; null fields follow the automatic exam-driven plan. */
  goals?: { newPerDay: number | null; practicePerDay: number | null };
}

export const pct = (x: number | null | undefined) => `${Math.round((x ?? 0) * 100)}%`;
export const isBusy = (m: Material) => ['pending', 'extracting', 'generating'].includes(m.status);

// ---------------------------------------------------------------- Savant Mode
export interface SavantCourseSummary {
  id: number;
  title: string;
  status: 'outlining' | 'review' | 'active' | 'finale' | 'done' | 'error';
  mode: string | null;
  material_id: number;
  error: string | null;
  topics: number;
  mastered: number;
  current: string | null;
  relearn_stage: number;
  relearn_due: string | null;
  relearn_is_due: boolean;
  created_at: string;
  completed_at: string | null;
}
export interface SavantTopic {
  id: number;
  idx: number;
  title: string;
  status: 'locked' | 'current' | 'mastered';
  phase: 'pretest' | 'lesson' | 'recall' | 'quiz' | 'review' | 'done';
  prep: 'none' | 'preparing' | 'ready' | 'error';
  words: number;
  page_from: number | null;
  page_to: number | null;
  questions: number;
  points: number;
  pointsOk: number;
  round: number;
  tested_out: boolean;
  lesson_seen: boolean;
  verified: boolean;
  pointsVerified: number;
  /** Cross-chapter prerequisites holding this locked subtopic (empty = none / not locked). */
  blockers: { concept_id: number; name: string; mastery: number }[];
}

/** One edge of the cross-material prerequisite graph (Insights). */
export interface ConceptEdge {
  id: number;
  kind: string;
  source: string;
  from: { id: number; name: string; mastery: number; material: string | null };
  to: { id: number; name: string; mastery: number; material: string | null };
}
export interface SavantItem {
  id: number;
  kind: 'pre' | 'quiz' | 'finale' | 'fixup' | 'relearn';
  round: number;
  question: Question;
  point: { id: number; label: string; misses: number; page: number | null };
  fromEarlier: string | null;
  topicTitle: string | null;
  hint: { page: number | null; materialId: number } | null;
}
export interface SavantLesson {
  hook: string;
  key_terms: { term: string; meaning: string }[];
  sections: { heading: string; body: string; why?: string; mnemonic?: string; page?: number }[];
  example: { title: string; body: string; your_turn?: { prompt: string; answer: string } } | null;
  mistakes: string[];
}
export interface SavantMissed {
  point: string;
  label: string;
  misses: number;
  stem: string;
  yours: string;
  answer: string;
  explanation: string;
  page: number | null;
}
export type SavantStep =
  | { kind: 'outlining' }
  | { kind: 'error'; message: string | null; ai?: boolean }
  | { kind: 'outline' }
  | { kind: 'preparing'; topicId: number; title: string }
  | { kind: 'prep-error'; topicId: number; message: string; empty: boolean; ai?: boolean }
  | { kind: 'pretest'; topicId: number; item: SavantItem; index: number; total: number }
  | {
      kind: 'lesson';
      topicId: number;
      title: string;
      lesson: SavantLesson;
      page_from: number | null;
      page_to: number | null;
      materialId: number;
      testedOut: boolean;
      generator: string | null;
      model?: string | null;
    }
  | { kind: 'recall'; topicId: number; title: string; summary: string[]; points: string[]; draft: string; feedback: RecallFeedback | null; aiAvailable: boolean }
  | { kind: 'question'; mode: 'quiz' | 'fixup' | 'relearn'; item: SavantItem; round: number; answered: number; total: number; points: number; pointsOk: number }
  | { kind: 'reteach'; pointId: number; label: string; point: string; misses: number; markdown: string; materialId: number; page: number | null }
  | { kind: 'round-review'; mode: 'quiz' | 'fixup' | 'relearn'; round: number; total: number; correct: number; missed: SavantMissed[]; unsure: number; toLesson: boolean; materialId: number }
  | { kind: 'mastered'; topicId: number; title: string; rounds: number; firstTry: number; answered: number; points: number; testedOut: boolean; next: { title: string; ready: boolean } | null }
  | { kind: 'finale-question'; item: SavantItem; index: number; total: number }
  | {
      kind: 'finale-results';
      total: number;
      correct: number;
      results: { itemId: number; question: Question; response: Response | null; reveal: Reveal; topic: string }[];
    }
  | {
      kind: 'done';
      topics: number;
      points: number;
      answered: number;
      firstTry: number | null;
      finale: { correct: number; total: number } | null;
      struggled: { label: string; misses: number }[];
      cardsAdded: number;
      notesDocId: number | null;
      relearn: { stage: number; total: number | null; openEnded: boolean; examDate: string | null; due: string | null; isDue: boolean };
      verified: { points: number; total: number; topics: number };
      teachback: RecallFeedback | null;
      completed_at: string | null;
    };
export interface SavantView {
  course: SavantCourseSummary & {
    generator: string | null;
    material: { id: number; name: string; page_from: number | null; page_to: number | null; page_count: number | null; kind: string } | null;
  };
  topics: SavantTopic[];
  step: SavantStep;
  answeredToday: number;
}
export interface SavantAnswer extends Reveal {
  confidence: 'sure' | 'unsure';
  confidentMiss: boolean;
  luckyGuess: boolean;
  point: { id: number; label: string; text: string; misses: number };
  roundComplete: boolean;
  roundPassed: boolean;
}

export type RecallStatus = 'correct' | 'partial' | 'wrong' | 'missing';
/** The AI's check of a Savant recall brain dump. */
export interface RecallFeedback {
  overall: string;
  points: { pointId: number; label: string; status: RecallStatus; note: string }[];
  errors: { you_wrote: string; correction: string; why: string }[];
  focus: string;
  counts: Record<RecallStatus, number>;
  score: number;
  model: string;
  checkedAt: string;
  text: string;
}

/** Read-only look back at the Guess / Learn / Recall steps already passed for a subtopic. */
export interface SavantReview {
  topicId: number;
  title: string;
  reached: number; // 0 guess · 1 learn · 2 recall · 3 master · 4 mastered
  testedOut: boolean;
  guesses: { itemId: number; question: Question; response: Response | null; reveal: Reveal }[] | null;
  lesson: Extract<SavantStep, { kind: 'lesson' }>['lesson'] | null;
  page_from: number | null;
  page_to: number | null;
  model: string | null;
  recall: { text: string; feedback: RecallFeedback | null; summary: string[] } | null;
}

/**
 * True when a PDF source's original file isn't in cloud storage — uploaded before
 * Blob was connected, then wiped with the server disk. Its questions/cards are fine;
 * only the exact-page rendering is unavailable until the file is restored.
 */
export function fileIsMissing(m: { kind: string; file_name: string | null }): boolean {
  return session.cloud && m.kind === 'pdf' && !(m.file_name && m.file_name.startsWith('files/'));
}

/** Re-attach the original PDF to an existing source (see fileIsMissing). */
export async function restoreOriginalFile(id: number, file: File) {
  const form = new FormData();
  form.append('files', file);
  return api<{ ok: boolean }>(`/materials/${id}/restore`, { form });
}

/** Open the OS file picker; resolves null when cancelled. */
export function pickFile(accept: string): Promise<File | null> {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = accept;
    input.onchange = () => resolve(input.files?.[0] ?? null);
    input.click();
  });
}
