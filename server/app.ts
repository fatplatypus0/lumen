import { randomUUID } from 'node:crypto';
import express, { type NextFunction, type Request, type Response } from 'express';
import multer from 'multer';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { dailyGoals, db, FILE_DIR, getSetting, setDailyGoals, setSetting } from './db.ts';
import { cutPdf, HttpError, safePdfPageCount } from './pdf.ts';
import { repairAllAttribution, restoreMaterialFile } from './store.ts';
import { enqueueMaterial, getPages, resumeStaleMaterials, type MaterialRow } from './ingest.ts';
import { blobAccess, CLOUD_KEY, deleteFile, newFileKey, readFileBytes, saveFile, sendStoredFile } from './files.ts';
import { authMissing, authRequired, isAuthed, login, logout, requireAuth } from './auth.ts';
import { writeGuard } from './rate-guard.ts';
import { pick } from './i18n.ts';
import { CLOUD_DB, CLOUD_FILES, LOCAL_STORAGE, ON_VERCEL, setupProblems } from './env.ts';
import { handleUploadPresigned, type HandleUploadPresignedBody } from '@vercel/blob/client';
import { issueSignedToken } from '@vercel/blob';
import {
  AllProvidersFailedError,
  FatalLlmError,
  MAX_PROVIDERS,
  aiEnabled,
  chatWithMeta,
  envProviderInfo,
  guessName,
  healthOf,
  lastServed,
  providerChain,
  recentActivity,
  savedProviders,
  saveProviders,
  testProvider,
  usable,
  type Provider,
} from './llm.ts';
import { generateDocAI } from './ai.ts';
import {
  advance,
  answerItem,
  checkRecall,
  topicReview,
  courseView,
  createCourse,
  deleteCourse,
  explainTopic,
  listCourses,
  mergeTopicWithNext,
  removeTopic,
  renameTopic,
  resumeStaleSavant,
  savantDue,
  teachBack,
} from './savant.ts';
import { offlineGuide, offlineSummary } from './heuristic.ts';
import {
  allCards,
  createTest,
  deckStats,
  deckToday,
  dueCards,
  getTest,
  listTests,
  nextQuestion,
  overrideAttempt,
  questionHistory,
  reviewCard,
  submitAnswer,
  submitTest,
  undoReview,
  getWalkthrough,
  listWalkthroughs,
  saveWalkProgress,
  finishWalkPage,
  finishWalkSynthesis,
  reportQuestion,
  startWalkSynthesis,
  saveWalkPartial,
  markWalkPageRead,
  abandonWalkPage,
  markWalkExplained,
  resetWalkthrough,
  generateWalkPageQuestions,
  generateWalkAlternatives,
  weakSpots,
} from './study.ts';
import { searchAll } from './search.ts';
import { buildApkg } from './anki.ts';
import { importApkg } from './ankiImport.ts';
import { extractArticle } from './article.ts';
import { fetchLinkText } from './linkFetch.ts';
import { fetchYoutubeTranscript, isYouTubeUrl } from './youtube.ts';
import { sprintPlan } from './sprint.ts';
import { listPushSubs, runReminderSweep, sendPush, subscribePush, unsubscribePush, vapidPublicKey } from './push.ts';
import { deckInsights } from './insights.ts';
import { createEmptyCard } from 'ts-fsrs';
import type { PageText } from './types.ts';
import { BackupError, backupStatus, restoreBackup, sendBackup, trackChanges } from './backup.ts';
import os from 'node:os';

const app = express();
app.disable('x-powered-by');
// Exactly one platform proxy (Render, Vercel) sits in front of us. Trusting that one hop
// makes req.ip the real client — taken from the X-Forwarded-For entry the proxy appends —
// instead of the proxy's own address, so the login brake can't be reset by rotating
// client-supplied header entries. TRUST_PROXY=false opts out; a number extends the chain.
const rawTrust = process.env.TRUST_PROXY;
const trustProxy: boolean | number =
  rawTrust === undefined || rawTrust === '' ? 1 : rawTrust === 'true' ? true : rawTrust === 'false' ? false : Number.isFinite(Number(rawTrust)) ? Number(rawTrust) : 1;
app.set('trust proxy', trustProxy);

// ---------------------------------------------------------------- security headers
// Everything Lumen serves is same-origin by design (app shell + /api), so the policy can be tight.
// blob: is needed for PDF previews and the OCR/tesseract workers; 'unsafe-inline' for styles only
// (React style attributes and the runtime theme <style>). Scripts stay strict: bundled files only.
const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "media-src 'self' blob:",
  "connect-src 'self'",
  "worker-src 'self' blob:",
  "frame-src 'self' blob:",
  "form-action 'self'",
  "base-uri 'self'",
  "object-src 'none'",
  "frame-ancestors 'self'", // mirrors X-Frame-Options: no cross-origin embedding, spec-declared
  'report-uri /api/csp-reports', // legacy reporters (Chrome/Safari/Firefox)
  'report-to csp-endpoint', // modern reporters read Reporting-Endpoints
].join('; ');
app.use((req, res, next) => {
  res.setHeader('Content-Security-Policy', CSP);
  res.setHeader('Reporting-Endpoints', 'csp-endpoint="/api/csp-reports"');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=(), interest-cohort=(), browsing-topics=()');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  // Browsers ignore HSTS over plain HTTP anyway; only spend the header on TLS responses.
  if (req.secure || req.headers['x-forwarded-proto'] === 'https') res.setHeader('Strict-Transport-Security', 'max-age=31536000');
  next();
});

// CSRF defense-in-depth: browsers attach Origin to every cross-origin state-changing call,
// so a foreign origin never drives the API — even if a cookie would have been sent.
// Non-browser clients (curl, deploy hooks) send no Origin and pass through untouched.
const UNSAFE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
app.use((req, res, next) => {
  if (!req.path.startsWith('/api/') || !UNSAFE_METHODS.has(req.method) || !req.headers.origin) return next();
  let originHost = '';
  try {
    originHost = new URL(req.headers.origin).host;
  } catch {
    return res.status(403).json({ error: pick(req, 'Blocked a cross-origin request.'), code: 'ORIGIN' });
  }
  if (originHost !== (req.headers.host ?? '')) return res.status(403).json({ error: pick(req, 'Blocked a cross-origin request.'), code: 'ORIGIN' });
  next();
});

// General write flood guard (per address, per minute). Reads stay unlimited; login keeps
// its stricter DB-backed brake.
app.use(writeGuard);

// ---------------------------------------------------------------- request log line
// One line per API call: method, path, status, milliseconds. Health checks and static assets stay
// out of the log so the signal is real traffic only.
const NO_LOG = new Set(['/api/health']);
app.use((req, res, next) => {
  if (!req.path.startsWith('/api/') || NO_LOG.has(req.path)) return next();
  const start = process.hrtime.bigint();
  res.on('finish', () => {
    const ms = Number(process.hrtime.bigint() - start) / 1e6;
    console.log(`[http] ${req.method} ${req.path} ${res.statusCode} ${ms.toFixed(1)}ms`);
  });
  next();
});

app.use(express.json({ limit: '5mb' }));
// Vercel hands every request a short-lived OIDC token (header), which @vercel/blob uses to reach a Blob store
// connected via BLOB_STORE_ID. Keep the freshest one in the environment so background work started by an
// earlier request still finds a valid token.
if (ON_VERCEL) {
  app.use((req, _res, next) => {
    const t = req.headers['x-vercel-oidc-token'];
    if (typeof t === 'string' && t) process.env.VERCEL_OIDC_TOKEN = t;
    next();
  });
}
app.use(requireAuth);
if (LOCAL_STORAGE) app.use(trackChanges);

// One-time attribution repair (quote-verified page healing) per process; cheap no-op afterwards.
let attributionRepaired = false;
function repairAttributionOnce() {
  if (attributionRepaired) return;
  attributionRepaired = true;
  try {
    repairAllAttribution();
  } catch (e) {
    attributionRepaired = false;
    console.warn('[attribution] repair failed', e instanceof Error ? e.message : e);
  }
}

// Serverless: on requests, pick up background work that a stopped function left unfinished (throttled).
let lastSweep = 0;
if (ON_VERCEL || CLOUD_DB) {
  app.use('/api', (req, _res, next) => {
    if (Date.now() - lastSweep > 15_000 && isAuthed(req)) {
      lastSweep = Date.now();
      try {
        repairAttributionOnce();
        resumeStaleMaterials();
        resumeStaleSavant();
      } catch (e) {
        console.warn('[sweep] failed', e instanceof Error ? e.message : e);
      }
    }
    next();
  });
}

// Locally files are streamed to disk. In the cloud the browser uploads straight to Vercel Blob (Vercel
// functions only accept ~4.5 MB per request) and sends us the stored keys instead.
const upload = multer({
  storage: CLOUD_FILES
    ? multer.memoryStorage()
    : multer.diskStorage({
        destination: FILE_DIR,
        filename: (_req, file, cb) => cb(null, `${crypto.randomUUID()}${path.extname(file.originalname).toLowerCase() || '.bin'}`),
      }),
  limits: { fileSize: CLOUD_FILES ? 4 * 1024 * 1024 : 200 * 1024 * 1024, files: 20 },
});

type Handler = (req: Request, res: Response) => unknown | Promise<unknown>;
const h = (fn: Handler) => async (req: Request, res: Response, next: NextFunction) => {
  try {
    const out = await fn(req, res);
    if (out !== undefined && !res.headersSent) res.json(out);
  } catch (e) {
    next(e);
  }
};
const int = (v: unknown) => {
  const n = parseInt(String(v), 10);
  return Number.isFinite(n) ? n : NaN;
};
const idParam = (req: Request) => {
  const n = int(req.params.id);
  if (!Number.isFinite(n)) throw new HttpError(400, 'Bad id');
  return n;
};
// ---------------------------------------------------------------- session (sign-in) & cloud uploads
app.get('/api/health', (_req, res) => res.json({ ok: true }));

/**
 * Scheduled sweep (Vercel Cron, see vercel.json): picks up background work that a stopped function
 * left unfinished even when nobody is browsing — without it, an interrupted upload only resumes on
 * the next visit. Vercel sends `Authorization: Bearer $CRON_SECRET` automatically when the env
 * variable is set; the same URL works from any other scheduler (or curl) with that header.
 */
app.get('/api/cron/sweep', (req, res) => {
  const secret = process.env.CRON_SECRET ?? '';
  if (!secret) return res.status(503).json({ error: 'Set a CRON_SECRET environment variable (any long random string) to enable the scheduled sweep.' });
  const given = String(req.headers.authorization ?? '').replace(/^Bearer\s+/i, '');
  const a = crypto.createHash('sha256').update(given).digest();
  const b = crypto.createHash('sha256').update(secret).digest();
  if (!given || !crypto.timingSafeEqual(a, b)) return res.status(401).json({ error: 'Bad or missing CRON_SECRET.' });
  try {
    repairAttributionOnce();
    resumeStaleMaterials();
    resumeStaleSavant();
    void runReminderSweep().catch((e) => console.warn('[push] sweep failed', e instanceof Error ? e.message : e));
    lastSweep = Date.now();
    res.json({ ok: true });
  } catch (e) {
    console.warn('[cron] sweep failed', e instanceof Error ? e.message : e);
    res.status(500).json({ error: 'Sweep failed — see the server log.' });
  }
});
app.get(
  '/api/session',
  h(async (req) => {
    const authed = isAuthed(req);
    const problems = [...setupProblems];
    // Deployed without a password (any host other than Vercel, which refuses to run): say so
    // loudly instead of quietly serving an open app. The banner shows on every page.
    if (!authRequired) problems.push('No password is set — anyone with this URL can read and change everything. Set LUMEN_PASSWORD and restart to lock it.');
    let storage: string | null = null;
    if (CLOUD_FILES && authed) {
      try {
        storage = await blobAccess(); // also proves the Blob connection works
      } catch (e) {
        problems.push(e instanceof Error ? e.message : String(e));
      }
    }
    return { authRequired, authed, locked: authMissing, cloud: CLOUD_FILES, blobAccess: storage, backups: LOCAL_STORAGE, problems };
  }),
);
app.post('/api/login', h(login));
app.post('/api/logout', h(logout));
const MAX_UPLOAD = 200 * 1024 * 1024;
// Browser → Blob uploads (files skip the function's 4.5 MB request limit). Uses presigned upload links, which
// work with both kinds of store connection (OIDC + BLOB_STORE_ID, or BLOB_READ_WRITE_TOKEN).
app.post(
  '/api/blob/upload',
  h(async (req) => {
    if (!CLOUD_FILES) throw new HttpError(400, 'File storage isn’t set up for this copy of Lumen.');
    return handleUploadPresigned({
      body: req.body as HandleUploadPresignedBody,
      request: req,
      // only used to verify upload-completed webhooks, which Lumen doesn't ask for
      webhookPublicKey: process.env.BLOB_WEBHOOK_PUBLIC_KEY || 'unused',
      getSignedToken: async (pathname) => {
        if (!CLOUD_KEY.test(pathname)) throw new HttpError(400, 'That upload is invalid.');
        const validUntil = Date.now() + 60 * 60_000;
        const token = await issueSignedToken({ pathname, operations: ['put'], maximumSizeInBytes: MAX_UPLOAD, validUntil });
        return { token, urlOptions: { maximumSizeInBytes: MAX_UPLOAD, addRandomSuffix: false, allowOverwrite: false, validUntil } };
      },
    });
  }),
);
app.get(
  '/api/blob/access',
  h(async () => {
    if (!CLOUD_FILES) throw new HttpError(400, 'File storage isn’t set up for this copy of Lumen.');
    return { access: await blobAccess() };
  }),
);

function getMaterial(id: number): MaterialRow {
  const m = db.prepare('SELECT * FROM materials WHERE id = ?').get(id) as MaterialRow | undefined;
  if (!m) throw new HttpError(404, 'File not found');
  return m;
}
function getDeck(id: number) {
  const d = db.prepare('SELECT * FROM decks WHERE id = ?').get(id) as { id: number; title: string; emoji: string; exam_date: string | null; created_at: string } | undefined;
  if (!d) throw new HttpError(404, 'Deck not found');
  return d;
}

// ------------------------------------------------------------------ settings
app.get(
  '/api/health',
  h(() => ({ ok: true })),
);

const keyHint = (k: string) => (k ? (k.length > 10 ? `${k.slice(0, 3)}…${k.slice(-4)}` : '••••') : null);

function settingsView() {
  const saved = savedProviders();
  const chain = providerChain();
  const served = lastServed();
  const now = Date.now();
  const view = (p: Provider, i: number) => {
    const health = healthOf(p.id);
    return {
      id: p.id,
      name: p.name,
      base_url: p.baseUrl,
      model: p.model,
      light_model: p.lightModel ?? '',
      enabled: p.enabled,
      key_hint: keyHint(p.apiKey),
      usable: usable(p),
      position: i,
      health: { ...health, cooling: !!health.cooldownUntil && health.cooldownUntil > now, last_served: served === p.id },
    };
  };
  const active = chain.find((p) => !(healthOf(p.id).cooldownUntil! > now)) ?? chain[0];
  return {
    ai: chain.length > 0,
    llm_model: active?.model ?? null,
    max_providers: MAX_PROVIDERS,
    providers: saved.map(view),
    env_provider: saved.some(usable) ? null : envProviderInfo(),
    activity: recentActivity(),
    backup: LOCAL_STORAGE ? backupStatus() : undefined,
    push: { publicKey: vapidPublicKey() },
    goals: dailyGoals(),
  };
}

app.get(
  '/api/settings',
  h(() => settingsView()),
);

// Daily goals (Settings → Daily goals): numbers0..500, null = automatic exam-driven plan.
app.put(
  '/api/goals',
  h((req) => {
    const b = (req.body ?? {}) as { goals?: unknown };
    if (typeof b.goals !== 'object' || b.goals === null || Array.isArray(b.goals)) throw new HttpError(400, 'The goals object is invalid.');
    return { goals: setDailyGoals(b.goals as { newPerDay?: unknown; practicePerDay?: unknown }) };
  }),
);

// Client crash reports (window error / unhandledrejection / render crashes). Message +
// stack only — never URLs or study content — logged here, rate-limited per IP, and
// nothing is persisted: this is visibility, not telemetry.
const clientErrorHits = new Map<string, number[]>();
app.post(
  '/api/client-errors',
  h((req) => {
    const now = Date.now();
    const ip = req.ip ?? '?';
    const hits = (clientErrorHits.get(ip) ?? []).filter((t) => now - t < 600_000);
    if (hits.length >= 10) throw new HttpError(429, 'Too many error reports.');
    hits.push(now);
    clientErrorHits.set(ip, hits);
    const b = (typeof req.body === 'object' && req.body !== null ? req.body : {}) as Record<string, unknown>;
    const kind = b.kind === 'unhandledrejection' ? 'unhandledrejection' : 'error';
    const message = typeof b.message === 'string' && b.message ? b.message.slice(0, 500) : '(no message)';
    const stack = typeof b.stack === 'string' ? b.stack.slice(0, 2000) : '';
    console.error(`[client-error] ${kind}: ${message}${stack ? `\n${stack}` : ''}`);
    return { ok: true };
  }),
);

// CSP violation reports the browser sends for the Reporting-Endpoints above. Same policy
// as client-errors: authenticated, capped per IP, logged — visibility, never telemetry.
const cspHits = new Map<string, number[]>();
app.post(
  '/api/csp-reports',
  h((req) => {
    const now = Date.now();
    const ip = req.ip ?? '?';
    const hits = (cspHits.get(ip) ?? []).filter((t) => now - t < 600_000);
    if (hits.length >= 30) throw new HttpError(429, 'Too many reports.');
    hits.push(now);
    cspHits.set(ip, hits);
    const body = Array.isArray(req.body) ? req.body : [req.body];
    for (const report of body.slice(0, 10)) {
      const r = (report ?? {}) as { type?: unknown; url?: unknown; body?: Record<string, unknown> };
      const detail = r.body ?? {};
      console.warn(`[csp] ${String(detail.effectiveDirective ?? r.type ?? 'policy')} blocked ${String(detail.blockedURL ?? r.url ?? '?')}`.slice(0, 500));
    }
    return { ok: true };
  }),
);

// ---------------------------------------------------------------- backup & restore (one .lumen file)
// Only where the data lives on a resettable local disk; the cloud database keeps everything itself.
app.use('/api/backup', (_req, _res, next) => (LOCAL_STORAGE ? next() : next(new HttpError(404, 'Backups aren’t needed here — your data is already saved online.'))));
app.get(
  '/api/backup/status',
  h(() => backupStatus()),
);
app.get('/api/backup', async (_req, res) => {
  try {
    await sendBackup(res);
  } catch (e) {
    console.error('[backup] failed', e);
    if (!res.headersSent) res.status(500).json({ error: 'Could not create the backup.' });
    else res.destroy();
  }
});
const restoreUpload = multer({ dest: os.tmpdir(), limits: { fileSize: 4 * 1024 * 1024 * 1024, files: 1 } });
app.post(
  '/api/backup/restore',
  restoreUpload.single('file'),
  h(async (req) => {
    if (!req.file) throw new HttpError(400, 'Choose a backup file (.lumen).');
    try {
      return await restoreBackup(req.file.path);
    } catch (e) {
      if (e instanceof BackupError) throw new HttpError(400, e.message);
      throw e;
    }
  }),
);

// ---------------------------------------------------------------- appearance (theme), saved on the server
const MODES = ['light', 'dark', 'system'];
const LIGHT = ['paper', 'snow', 'sepia'];
const DARK = ['gray', 'graphite', 'midnight', 'espresso', 'forest', 'amoled'];
const PDF_LOOKS = ['original', 'dim', 'invert'];
const TEXT_SIZES = ['standard', 'large', 'xlarge'];
function readAppearance(): Record<string, string> | null {
  try {
    const v = JSON.parse(getSetting('appearance') ?? 'null');
    return v && typeof v === 'object' ? v : null;
  } catch {
    return null;
  }
}
app.get(
  '/api/appearance',
  h(() => readAppearance() ?? {}),
);
app.put(
  '/api/appearance',
  h((req) => {
    const b = req.body ?? {};
    const choose = (v: unknown, ok: string[], d: string) => (typeof v === 'string' && ok.includes(v) ? v : d);
    const cur = readAppearance() ?? {};
    const next = {
      mode: choose(b.mode, MODES, cur.mode ?? 'system'),
      light: choose(b.light, LIGHT, cur.light ?? 'paper'),
      dark: choose(b.dark, DARK, cur.dark ?? 'graphite'),
      pdf: choose(b.pdf, PDF_LOOKS, cur.pdf ?? 'original'),
      textSize: choose(b.textSize, TEXT_SIZES, cur.textSize ?? 'standard'),
    };
    setSetting('appearance', JSON.stringify(next));
    return next;
  }),
);
// ---------------------------------------------------------------- browser push reminders
app.post(
  '/api/push/subscribe',
  h((req) => {
    const b = (req.body ?? {}) as { endpoint?: unknown; keys?: { p256dh?: unknown; auth?: unknown }; tz?: unknown; time?: unknown };
    return { ok: true, sub: subscribePush(b) };
  }),
);
app.post(
  '/api/push/unsubscribe',
  h((req) => ({ ok: unsubscribePush((req.body ?? {}).endpoint) })),
);
// One-click proof the channel works: a test nudge to THIS browser's subscription only.
app.post(
  '/api/push/test',
  h(async (req) => {
    const endpoint = typeof req.body?.endpoint === 'string' ? req.body.endpoint : '';
    const sub = listPushSubs().find((s) => s.endpoint === endpoint);
    if (!sub) throw new HttpError(400, 'This browser isn’t subscribed for reminders yet.');
    const ok = await sendPush(sub, { title: 'Lumen', body: 'Reminders are working — this was a test.', url: '/' });
    if (!ok) throw new HttpError(502, 'The push service rejected the test — re-check the subscription.');
    return { ok: true };
  }),
);
app.put(
  '/api/settings',
  h((req) => {
    const list = (req.body ?? {}).providers;
    if (!Array.isArray(list)) throw new HttpError(400, 'The providers list is invalid.');
    if (list.length > MAX_PROVIDERS) throw new HttpError(400, `You can add up to ${MAX_PROVIDERS} providers.`);
    const old = new Map(savedProviders().map((p) => [p.id, p]));
    const next: Provider[] = list.map((raw: Record<string, unknown>, i: number) => {
      const baseUrl = String(raw.base_url ?? '')
        .trim()
        .replace(/\/+$/, '');
      const model = String(raw.model ?? '').trim();
      if (!/^https?:\/\/[^\s]+$/i.test(baseUrl)) throw new HttpError(400, `Provider ${i + 1}: enter a valid base URL (https://…).`);
      if (!model) throw new HttpError(400, `Provider ${i + 1}: enter a model name.`);
      const prev = typeof raw.id === 'string' ? old.get(raw.id) : undefined;
      const typed = typeof raw.api_key === 'string' ? raw.api_key.trim() : '';
      return {
        id: prev?.id ?? randomUUID(),
        name:
          String(raw.name ?? '')
            .trim()
            .slice(0, 40) || guessName(baseUrl),
        baseUrl,
        model,
        lightModel: String(raw.light_model ?? '').trim() || undefined,
        apiKey: raw.clear_key ? '' : typed || prev?.apiKey || '',
        enabled: raw.enabled !== false,
      };
    });
    saveProviders(next);
    return settingsView();
  }),
);

/** Test one provider (saved or as currently typed; a blank key means "use the saved key"). */
app.post(
  '/api/settings/test',
  h(async (req) => {
    const b = (req.body ?? {}) as Record<string, string | undefined>;
    const saved = savedProviders().find((p) => p.id === b.id);
    let p: Provider | undefined = saved;
    if (b.base_url || b.model || b.api_key) {
      const baseUrl = String(b.base_url ?? saved?.baseUrl ?? '')
        .trim()
        .replace(/\/+$/, '');
      p = {
        id: saved?.id ?? 'draft',
        name: b.name?.trim() || saved?.name || guessName(baseUrl),
        baseUrl,
        model: String(b.model ?? saved?.model ?? '').trim(),
        apiKey: b.api_key?.trim() || saved?.apiKey || '',
        enabled: true,
      };
    }
    if (!p && !b.id && !savedProviders().length && envProviderInfo()) p = providerChain()[0];
    if (!p) throw new HttpError(400, 'Nothing to test — add a provider first.');
    if (!usable({ ...p, enabled: true })) throw new HttpError(400, 'Add a base URL, model and API key first.');
    try {
      return { ok: true, ...(await testProvider(p)) };
    } catch (e) {
      throw new HttpError(422, (e as Error).message);
    }
  }),
);

/** Run one tiny request through the whole chain to show which provider answers. */
app.post(
  '/api/settings/test-chain',
  h(async () => {
    if (!aiEnabled()) throw new HttpError(400, 'Add a provider first.');
    try {
      const r = await chatWithMeta('Reply with the single word: ready', 'Are you ready?', { maxTokens: 5, temperature: 0, timeoutMs: 30_000 });
      return { ok: true, served_by: r.provider.name, reply: r.content.trim().slice(0, 40), attempts: r.attempts };
    } catch (e) {
      return { ok: false, error: (e as Error).message, attempts: e instanceof AllProvidersFailedError || e instanceof FatalLlmError ? e.attempts : [] };
    }
  }),
);

// ------------------------------------------------------------------ decks
function deckSummary(d: { id: number; title: string; emoji: string; exam_date: string | null; created_at: string }) {
  const s = deckStats(d.id);
  const mats = db.prepare("SELECT COUNT(*) AS n, SUM(status IN ('pending','extracting','generating')) AS busy FROM materials WHERE deck_id = ?").get(d.id) as {
    n: number;
    busy: number | null;
  };
  return { ...d, files: mats.n, processing: (mats.busy ?? 0) > 0, mastery: s.mastery, cardsDue: s.cards.due, savantDue: savantDue(d.id), questions: s.questions.total, streak: s.streak };
}

app.get(
  '/api/decks',
  h(() => (db.prepare('SELECT * FROM decks ORDER BY id DESC').all() as Parameters<typeof deckSummary>[0][]).map(deckSummary)),
);

// The day's plan across every deck: exam-driven quotas, what's done, what's left.
// Soonest exam first; ties go to whoever has the most waiting work.
app.get(
  '/api/today',
  h(() => {
    const rows = db.prepare('SELECT id, title, emoji, exam_date FROM decks').all() as { id: number; title: string; emoji: string; exam_date: string | null }[];
    const decks = rows
      .map((d) => ({ ...deckToday(d), savant_due: savantDue(d.id) }))
      .sort((a, b) => (a.days_left ?? Infinity) - (b.days_left ?? Infinity) || b.reviews_due + b.new_quota + b.savant_due - (a.reviews_due + a.new_quota + a.savant_due) || b.id - a.id);
    return { date: new Date().toISOString().slice(0, 10), decks };
  }),
);

const OFFICE_TYPES: Record<string, string> = {
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
};

/** Files of a request: uploaded directly (local) or already stored in Vercel Blob by the browser (cloud). */
async function incomingFiles(req: Request): Promise<{ name: string; bytes: Buffer; key: string | null }[]> {
  const out: { name: string; bytes: Buffer; key: string | null }[] = [];
  for (const f of (req.files as Express.Multer.File[] | undefined) ?? []) {
    out.push({ name: f.originalname, bytes: f.buffer ?? fs.readFileSync(f.path), key: f.path ? path.basename(f.path) : null });
  }
  if (typeof req.body.blobs === 'string' && req.body.blobs) {
    let list: { key?: unknown; name?: unknown }[] = [];
    try {
      list = JSON.parse(req.body.blobs);
    } catch {
      throw new HttpError(400, 'That upload is invalid.');
    }
    for (const b of list) {
      const key = String(b.key ?? '');
      if (!CLOUD_FILES || !CLOUD_KEY.test(key)) throw new HttpError(400, 'That upload is invalid.');
      out.push({ name: String(b.name ?? 'file').slice(0, 200), bytes: await readFileBytes(key), key });
    }
  }
  return out;
}

/** Save uploaded files (+ optional page ranges) and pasted text as materials of a deck. */
async function addMaterials(deckId: number, req: Request) {
  const files = await incomingFiles(req);
  let ranges: ({ from?: number; to?: number } | null)[] = [];
  try {
    ranges = req.body.ranges ? JSON.parse(req.body.ranges) : [];
  } catch {
    ranges = [];
  }
  const study = req.body.study === undefined ? 1 : req.body.study === '0' || req.body.study === 'false' ? 0 : 1;
  const created: number[] = [];
  const ins = db.prepare('INSERT INTO materials(deck_id, kind, name, file_name, page_count, page_from, page_to, study, status) VALUES (?,?,?,?,?,?,?,?,?)');
  const discard = () => Promise.all(files.map((f) => deleteFile(f.key)));
  for (let i = 0; i < files.length; i++) {
    const f = files[i];
    const ext = path.extname(f.name).toLowerCase();
    if (ext === '.pdf' || f.bytes.subarray(0, 5).toString() === '%PDF-') {
      let bytes: Uint8Array = new Uint8Array(f.bytes);
      // Never reject an upload because the PDF resists pre-parsing — extraction during
      // ingest tries harder (repair pass), and page_count is backfilled from it.
      let total: number | null = await safePdfPageCount(bytes);
      let name = f.name;
      let from: number | null = null;
      let to: number | null = null;
      let key = f.key;
      const r = ranges[i];
      if (r && (r.from || r.to) && total != null) {
        from = Math.max(1, int(r.from ?? 1) || 1);
        to = Math.min(total, int(r.to ?? total) || total);
        if (from > to) {
          await discard();
          throw new HttpError(400, `Invalid page range for “${f.name}”.`);
        }
        if (!(from === 1 && to === total)) {
          try {
            const cut = await cutPdf(bytes, from, to);
            bytes = cut.bytes;
            total = cut.pageCount;
            name = `${f.name.replace(/\.pdf$/i, '')} (pp. ${from}–${to}).pdf`;
            key = null; // store only the cut pages
          } catch {
            from = to = null; // too damaged to cut — fall back to the whole file
          }
        } else {
          from = to = null;
        }
      }
      if (!key) {
        key = newFileKey('pdf');
        await saveFile(key, bytes, 'application/pdf');
        if (f.key) await deleteFile(f.key);
      }
      created.push(Number(ins.run(deckId, 'pdf', name, key, total, from, to, study, 'pending').lastInsertRowid));
    } else if (ext === '.docx' || ext === '.pptx') {
      let key = f.key;
      if (!key) {
        key = newFileKey(ext);
        await saveFile(key, f.bytes, OFFICE_TYPES[ext]);
      }
      created.push(Number(ins.run(deckId, ext.slice(1), f.name, key, null, null, null, study, 'pending').lastInsertRowid));
    } else if (['.txt', '.md', '.markdown', '.csv'].includes(ext)) {
      let key = f.key;
      if (!key) {
        key = newFileKey(ext);
        await saveFile(key, f.bytes, 'text/plain; charset=utf-8');
      }
      created.push(Number(ins.run(deckId, 'text', f.name, key, null, null, null, study, 'pending').lastInsertRowid));
    } else {
      await discard();
      throw new HttpError(400, `“${f.name}”: only PDF, Word (.docx), PowerPoint (.pptx) and text files are supported right now.`);
    }
  }
  const text = typeof req.body.text === 'string' ? req.body.text.trim() : '';
  if (text) {
    const fileName = newFileKey('txt');
    await saveFile(fileName, text, 'text/plain; charset=utf-8');
    const name = (typeof req.body.textName === 'string' && req.body.textName.trim()) || 'Pasted notes';
    created.push(Number(ins.run(deckId, 'text', name, fileName, null, null, null, 1, 'pending').lastInsertRowid));
  }
  created.forEach((id) => enqueueMaterial(id));
  return created;
}

app.post(
  '/api/decks',
  upload.array('files', 20),
  h(async (req) => {
    const title = (typeof req.body.title === 'string' && req.body.title.trim()) || 'Untitled deck';
    const emoji = (typeof req.body.emoji === 'string' && req.body.emoji.trim()) || '📘';
    const id = Number(db.prepare('INSERT INTO decks(title, emoji) VALUES (?,?)').run(title, emoji).lastInsertRowid);
    try {
      await addMaterials(id, req);
    } catch (e) {
      db.prepare('DELETE FROM decks WHERE id = ?').run(id);
      throw e;
    }
    return deckSummary(getDeck(id));
  }),
);

/** One-click sample deck so new users can try everything immediately. */
const SAMPLE_PDF =
  [path.join(path.dirname(new URL(import.meta.url).pathname), '..', 'samples', 'sample-cell-biology.pdf'), path.join(process.cwd(), 'samples', 'sample-cell-biology.pdf')].find((p) =>
    fs.existsSync(p),
  ) ?? '';
app.post(
  '/api/sample',
  h(async () => {
    if (!SAMPLE_PDF) throw new HttpError(404, 'Sample file is missing.');
    const bytes = new Uint8Array(fs.readFileSync(SAMPLE_PDF));
    const total = await safePdfPageCount(bytes);
    const id = Number(db.prepare('INSERT INTO decks(title, emoji) VALUES (?,?)').run('Cell Biology — Sample', '🧬').lastInsertRowid);
    const fileName = newFileKey('pdf');
    await saveFile(fileName, bytes, 'application/pdf');
    const mid = Number(
      db
        .prepare('INSERT INTO materials(deck_id, kind, name, file_name, page_count, study, status) VALUES (?,?,?,?,?,?,?)')
        .run(id, 'pdf', 'Cell Biology — Chapter 4.pdf', fileName, total, 1, 'pending').lastInsertRowid,
    );
    enqueueMaterial(mid);
    return deckSummary(getDeck(id));
  }),
);

app.get(
  '/api/decks/:id',
  h((req) => {
    const d = getDeck(idParam(req));
    const materials = db.prepare('SELECT * FROM materials WHERE deck_id = ? ORDER BY id').all(d.id) as MaterialRow[];
    const counts = db.prepare("SELECT material_id, COUNT(*) AS n FROM questions WHERE deck_id = ? AND status != 'savant' GROUP BY material_id").all(d.id) as { material_id: number; n: number }[];
    const cardCounts = db.prepare('SELECT material_id, COUNT(*) AS n FROM cards WHERE deck_id = ? GROUP BY material_id').all(d.id) as { material_id: number; n: number }[];
    return {
      ...d,
      ai: aiEnabled(),
      materials: materials.map((m) => ({
        ...m,
        questions: counts.find((c) => c.material_id === m.id)?.n ?? 0,
        cards: cardCounts.find((c) => c.material_id === m.id)?.n ?? 0,
      })),
      stats: deckStats(d.id),
      savant_due: savantDue(d.id),
    };
  }),
);

app.patch(
  '/api/decks/:id',
  h((req) => {
    const d = getDeck(idParam(req));
    const { title, emoji, exam_date } = req.body ?? {};
    let exam = d.exam_date;
    if (exam_date !== undefined) {
      if (!exam_date) exam = null;
      else if (typeof exam_date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(exam_date) && !Number.isNaN(Date.parse(exam_date))) exam = exam_date;
      else throw new HttpError(400, 'Exam date must be in year-month-day format (for example 2026-12-25).');
    }
    db.prepare('UPDATE decks SET title = ?, emoji = ?, exam_date = ? WHERE id = ?').run(
      typeof title === 'string' && title.trim() ? title.trim().slice(0, 300) : d.title,
      typeof emoji === 'string' && emoji.trim() ? emoji.trim().slice(0, 16) : d.emoji,
      exam,
      d.id,
    );
    return getDeck(d.id);
  }),
);

app.delete(
  '/api/decks/:id',
  h(async (req) => {
    const d = getDeck(idParam(req));
    const files = db.prepare('SELECT file_name FROM materials WHERE deck_id = ?').all(d.id) as { file_name: string | null }[];
    db.prepare('DELETE FROM decks WHERE id = ?').run(d.id);
    await Promise.all(files.map((f) => deleteFile(f.file_name)));
    return { ok: true };
  }),
);

app.post(
  '/api/decks/:id/materials',
  upload.array('files', 20),
  h(async (req) => {
    const d = getDeck(idParam(req));
    const ids = await addMaterials(d.id, req);
    return { ids };
  }),
);

// ------------------------------------------------------------------ materials & PDF cutting
app.get(
  '/api/materials/:id',
  h((req) => getMaterial(idParam(req))),
);

app.get(
  '/api/materials/:id/file',
  h(async (req, res) => {
    const m = getMaterial(idParam(req));
    if (!m.file_name) throw new HttpError(404, 'No file');
    const type = m.kind === 'pdf' ? 'application/pdf' : (OFFICE_TYPES[`.${m.kind}`] ?? 'text/plain; charset=utf-8');
    await sendStoredFile(res, m.file_name, { name: m.name, type, download: !!req.query.download });
    return undefined;
  }),
);

app.post(
  '/api/materials/:id/restore',
  upload.array('files', 1),
  h(async (req) => {
    const m = getMaterial(idParam(req));
    const files = await incomingFiles(req);
    const f = files[0];
    if (!f) throw new HttpError(400, 'No file was included. Choose the original PDF to restore.');
    await restoreMaterialFile(m.id, f.bytes, f.key);
    return { ok: true };
  }),
);

app.get(
  '/api/materials/:id/pages',
  h((req) => {
    const m = getMaterial(idParam(req));
    return { material: m, pages: getPages(m.id) };
  }),
);

async function cutMaterial(src: MaterialRow, from: number, to: number, study: 0 | 1, nameIn?: unknown) {
  if (src.kind !== 'pdf') throw new HttpError(400, 'Only PDFs can be cut.');
  const { bytes, pageCount } = await cutPdf(new Uint8Array(await readFileBytes(src.file_name!)), from, to);
  const fileName = newFileKey('pdf');
  await saveFile(fileName, bytes, 'application/pdf');
  // page numbers relative to the very first original upload
  const base = src.page_from ?? 1;
  const origFrom = base + from - 1;
  const origTo = base + to - 1;
  const rootName = src.name.replace(/\s*\(pp\. [^)]*\)/, '').replace(/\.pdf$/i, '');
  const name = (typeof nameIn === 'string' && nameIn.trim()) || `${rootName} (pp. ${origFrom}–${origTo}).pdf`;
  const id = Number(
    db
      .prepare('INSERT INTO materials(deck_id, kind, name, file_name, page_count, parent_id, page_from, page_to, study, status) VALUES (?,?,?,?,?,?,?,?,?,?)')
      .run(src.deck_id, 'pdf', name, fileName, pageCount, src.id, origFrom, origTo, study, 'pending').lastInsertRowid,
  );
  enqueueMaterial(id);
  return getMaterial(id);
}

app.post(
  '/api/materials/:id/cut',
  h(async (req) => {
    const src = getMaterial(idParam(req));
    return cutMaterial(src, int(req.body?.from), int(req.body?.to), req.body?.study === false ? 0 : 1, req.body?.name);
  }),
);

app.patch(
  '/api/materials/:id',
  h((req) => {
    const m = getMaterial(idParam(req));
    const { name, study } = req.body ?? {};
    if (typeof name === 'string' && name.trim()) db.prepare('UPDATE materials SET name = ? WHERE id = ?').run(name.trim(), m.id);
    if (typeof study === 'boolean' && !!m.study !== study) {
      db.prepare('UPDATE materials SET study = ? WHERE id = ?').run(study ? 1 : 0, m.id);
      if (study) {
        db.prepare("UPDATE materials SET status = 'pending', progress = 0, error = NULL, chunks_done = NULL WHERE id = ?").run(m.id);
        db.prepare('DELETE FROM walk_progress WHERE material_id = ?').run(m.id);
        enqueueMaterial(m.id, true);
      } else {
        db.prepare("UPDATE materials SET status = 'stored', progress = 1, error = NULL WHERE id = ?").run(m.id);
        db.prepare("DELETE FROM questions WHERE material_id = ? AND status != 'savant'").run(m.id);
        db.prepare('DELETE FROM cards WHERE material_id = ?').run(m.id);
        db.prepare('DELETE FROM concepts WHERE material_id = ?').run(m.id);
        db.prepare('DELETE FROM walk_progress WHERE material_id = ?').run(m.id);
      }
    }
    return getMaterial(m.id);
  }),
);

app.post(
  '/api/materials/:id/retry',
  h((req) => {
    const m = getMaterial(idParam(req));
    db.prepare("UPDATE materials SET status = 'pending', progress = 0, error = NULL, chunks_done = NULL WHERE id = ?").run(m.id);
    db.prepare('DELETE FROM walk_progress WHERE material_id = ?').run(m.id);
    enqueueMaterial(m.id, true);
    return getMaterial(m.id);
  }),
);

app.delete(
  '/api/materials/:id',
  h(async (req) => {
    const m = getMaterial(idParam(req));
    db.prepare('DELETE FROM materials WHERE id = ?').run(m.id);
    await deleteFile(m.file_name);
    return { ok: true };
  }),
);

// ------------------------------------------------------------------ Anki export
app.get(
  '/api/decks/:id/export/anki',
  h(async (req, res) => {
    const { fileName, bytes } = buildApkg(idParam(req));
    res.setHeader('Content-Type', 'application/apkg');
    res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(fileName)}`);
    res.end(bytes);
    return undefined;
  }),
);

// Plain-text export: every card as CSV (RFC 4180 quoting) for spreadsheets or other apps.
app.get(
  '/api/decks/:id/export/csv',
  h((req, res) => {
    const d = getDeck(idParam(req));
    const rows = db.prepare('SELECT id, front, back, state, due, reps, enabled FROM cards WHERE deck_id = ? ORDER BY id').all(d.id) as {
      id: number;
      front: string;
      back: string;
      state: number;
      due: string | null;
      reps: number;
      enabled: number;
    }[];
    const esc = (v: unknown) => {
      const s = v == null ? '' : String(v);
      return /[",\r\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
    };
    const csv = ['id,front,back,state,due,reps,enabled', ...rows.map((r) => [r.id, r.front, r.back, r.state, r.due, r.reps, r.enabled].map(esc).join(','))].join('\r\n') + '\r\n';
    const slug =
      d.title
        .replace(/[^a-z0-9]+/gi, '-')
        .replace(/^-+|-+$/g, '')
        .toLowerCase() || 'deck';
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(`${slug}-cards.csv`)}`);
    res.send(csv);
    return undefined;
  }),
);

// ------------------------------------------------------------------ Anki import
// Upload a .apkg; cards land directly in the deck with their scheduling approximated
// (see ankiImport.ts). The temp copy multer writes is removed either way.
const apkgUpload = multer({ dest: os.tmpdir(), limits: { fileSize: 200 * 1024 * 1024, files: 1 } });
app.post(
  '/api/decks/:id/import-anki',
  apkgUpload.single('file'),
  h(async (req) => {
    const deck = getDeck(idParam(req));
    if (!req.file) throw new HttpError(400, 'Choose an .apkg file.');
    try {
      return importApkg(deck.id, new Uint8Array(fs.readFileSync(req.file.path)));
    } finally {
      fs.rmSync(req.file.path, { force: true });
    }
  }),
);

// ------------------------------------------------------------------ link import
// A URL becomes a text material through the same pipeline as pasted notes: articles are
// extracted from the page's DOM, YouTube videos via their public caption tracks.
app.post(
  '/api/decks/:id/import-link',
  h(async (req) => {
    const deck = getDeck(idParam(req));
    const url = typeof req.body?.url === 'string' ? req.body.url.trim() : '';
    if (!url) throw new HttpError(400, 'Paste a link to import.');
    let title: string;
    let text: string;
    if (isYouTubeUrl(url)) {
      ({ title, text } = await fetchYoutubeTranscript(url));
    } else {
      const page = await fetchLinkText(url);
      if (page.contentType && !/html|xml|text\/plain/.test(page.contentType)) throw new HttpError(400, 'That link isn’t a web page — there’s no article to read.');
      ({ title, text } = extractArticle(page.text));
      if (!title) {
        try {
          title = new URL(page.url).hostname.replace(/^www\./, '');
        } catch {
          title = 'Imported link';
        }
      }
    }
    const fileName = newFileKey('txt');
    await saveFile(fileName, text, 'text/plain; charset=utf-8');
    const name = title.slice(0, 120);
    const mid = Number(
      db
        .prepare('INSERT INTO materials(deck_id, kind, name, file_name, page_count, page_from, page_to, study, status) VALUES (?,?,?,?,?,?,?,?,?)')
        .run(deck.id, 'text', name, fileName, null, null, null, 1, 'pending').lastInsertRowid,
    );
    enqueueMaterial(mid);
    return { materialId: mid, name, chars: text.length };
  }),
);

// ------------------------------------------------------------------ exam sprint
// Day-by-day plan to the exam: overdue + already-scheduled reviews per day, the
// exam-driven new-card ramp, and the practice ramp (see sprint.ts for the model).
app.get(
  '/api/decks/:id/sprint',
  h((req) => {
    const d = getDeck(idParam(req));
    const today = deckToday(d);
    const nowIso = new Date().toISOString();
    const scheduled = db
      .prepare('SELECT substr(due, 1, 10) AS day, COUNT(*) AS n FROM cards WHERE deck_id = ? AND enabled = 1 AND state != 0 AND due > ? AND due IS NOT NULL GROUP BY day ORDER BY day')
      .all(d.id, nowIso) as { day: string; n: number }[];
    const plan = d.exam_date
      ? sprintPlan({
          examDate: d.exam_date,
          now: Date.now(),
          overdue: today.reviews_due,
          fresh: today.new_remaining,
          scheduled,
          practiceTotal: today.questions,
          goals: dailyGoals(),
        })
      : null;
    return { exam_date: d.exam_date, exam_past: today.exam_past, days_left: today.days_left, plan };
  }),
);

// ------------------------------------------------------------------ full-text search
// FTS5 over pages, cards, questions, concepts and guides (see db.ts migration 5).
app.get(
  '/api/search',
  h((req) => ({ results: searchAll(String(req.query.q ?? ''), 20) })),
);

// The deck's weak spots: practiced concepts whose effective mastery has sagged,
// ranked by importance × how far they've fallen. Feeds the Overview panel.
app.get(
  '/api/decks/:id/weakspots',
  h((req) => weakSpots(getDeck(idParam(req)).id, 6)),
);

// ------------------------------------------------------------------ adaptive drill
app.post(
  '/api/decks/:id/drill/next',
  h((req) => {
    const d = getDeck(idParam(req));
    const b = req.body ?? {};
    return nextQuestion(d.id, {
      materialId: b.materialId ? int(b.materialId) : null,
      conceptId: b.conceptId ? int(b.conceptId) : null,
      mode: b.mode,
      difficulty: b.difficulty,
      exclude: Array.isArray(b.exclude) ? b.exclude.map(int).filter(Number.isFinite) : [],
      lastConceptId: b.lastConceptId ? int(b.lastConceptId) : null,
    });
  }),
);

app.post(
  '/api/questions/:id/submit',
  h(async (req) => {
    const b = req.body ?? {};
    if (!['answer', 'skip', 'giveup'].includes(b.action)) throw new HttpError(400, 'Unknown action.');
    return submitAnswer(idParam(req), {
      action: b.action,
      response: b.response,
      timeMs: int(b.timeMs) || undefined,
      context: typeof b.context === 'string' && b.context ? b.context.slice(0, 200) : undefined,
    });
  }),
);

app.post(
  '/api/attempts/:id/override',
  h((req) => overrideAttempt(idParam(req))),
);

app.post(
  '/api/questions/:id/report',
  h((req) => reportQuestion(idParam(req), (req.body ?? {}).reason)),
);

app.get(
  '/api/decks/:id/history',
  h((req) => questionHistory(getDeck(idParam(req)).id)),
);
app.get(
  '/api/decks/:id/insights',
  h((req) => deckInsights(getDeck(idParam(req)).id)),
);

// ------------------------------------------------------------------ walkthrough
app.get(
  '/api/decks/:id/walk',
  h((req) => listWalkthroughs(getDeck(idParam(req)).id)),
);
app.get(
  '/api/decks/:id/walk/:materialId',
  h((req) => {
    const d = getDeck(idParam(req));
    const w = getWalkthrough(d.id, int(req.params.materialId));
    if (!w) throw new HttpError(404, 'Source not found');
    return w;
  }),
);
app.post(
  '/api/decks/:id/walk/:materialId/synthesis',
  h((req) => {
    const d = getDeck(idParam(req));
    const mid = int(req.params.materialId);
    const b = req.body ?? {};
    if (b.action === 'start') return startWalkSynthesis(d.id, mid);
    if (b.action === 'finish') return finishWalkSynthesis(d.id, mid, b.runId, b.questionIds);
    throw new HttpError(400, 'Unknown synthesis action.');
  }),
);
app.post(
  '/api/decks/:id/walk/:materialId/pages/:page/questions',
  h(async (req) => {
    const d = getDeck(idParam(req));
    return generateWalkPageQuestions(d.id, int(req.params.materialId), int(req.params.page));
  }),
);
app.post(
  '/api/decks/:id/walk/:materialId/pages/:page/alternatives',
  h(async (req) => {
    const d = getDeck(idParam(req));
    return generateWalkAlternatives(d.id, int(req.params.materialId), int(req.params.page));
  }),
);
app.post(
  '/api/decks/:id/walk/:materialId/progress',
  h((req) => {
    const d = getDeck(idParam(req));
    const mid = int(req.params.materialId);
    const b = req.body ?? {};
    const action = typeof b.action === 'string' ? b.action : '';
    if (action === 'reset') return resetWalkthrough(d.id, mid);
    const page = int(b.page);
    if (!page) throw new HttpError(400, 'A page number is required.');
    if (action === 'finish') return finishWalkPage(d.id, mid, page, b.runId);
    if (action === 'partial') return saveWalkPartial(d.id, mid, page, b.snapshot);
    if (action === 'read') return markWalkPageRead(d.id, mid, page);
    if (action === 'explain') return markWalkExplained(d.id, mid, page);
    if (action === 'abandon') return abandonWalkPage(d.id, mid, page, b.runId);
    // Legacy payload (older open tab): state + client tally. Page is still validated.
    const w = getWalkthrough(d.id, mid);
    if (!w) throw new HttpError(404, 'Source not found');
    if (!w.pages.some((p) => p.page === page)) throw new HttpError(400, 'That page is not in this source.');
    const state = b.state === 'verified' || b.state === 'shaky' || b.state === 'visited' ? b.state : null;
    if (!state) throw new HttpError(400, 'Unknown walkthrough state.');
    saveWalkProgress(mid, page, state, int(b.correct), int(b.total), !!b.explained);
    return { ok: true };
  }),
);

// ------------------------------------------------------------------ flashcards
app.get(
  '/api/decks/:id/cards',
  h((req) => {
    const d = getDeck(idParam(req));
    const materialId = req.query.materialId ? int(req.query.materialId) : null;
    const newLimit = req.query.new !== undefined ? Math.max(0, int(req.query.new)) : undefined; // today's new-card quota
    return req.query.mode === 'all' ? allCards(d.id, materialId) : dueCards(d.id, materialId, 50, newLimit);
  }),
);
app.post(
  '/api/decks/:id/cards',
  h((req) => {
    const d = getDeck(idParam(req));
    const { front, back } = req.body ?? {};
    if (!front?.trim() || !back?.trim()) throw new HttpError(400, 'Front and back are required');
    const id = db
      .prepare('INSERT INTO cards(deck_id, front, back, fsrs, due, state) VALUES (?,?,?,?,?,0)')
      .run(d.id, front.trim(), back.trim(), JSON.stringify(createEmptyCard(new Date())), new Date().toISOString()).lastInsertRowid;
    return { id };
  }),
);
app.post(
  '/api/cards/:id/review',
  h((req) => reviewCard(idParam(req), int(req.body?.rating), typeof req.body?.reviewedAt === 'string' ? req.body.reviewedAt : undefined)),
);
app.post(
  '/api/cards/:id/unreview',
  h((req) => undoReview(idParam(req))),
);
app.patch(
  '/api/cards/:id',
  h((req) => {
    const id = idParam(req);
    const { front, back, enabled } = req.body ?? {};
    if (typeof front === 'string' && front.trim()) db.prepare('UPDATE cards SET front = ? WHERE id = ?').run(front.trim(), id);
    if (typeof back === 'string' && back.trim()) db.prepare('UPDATE cards SET back = ? WHERE id = ?').run(back.trim(), id);
    if (typeof enabled === 'boolean') db.prepare('UPDATE cards SET enabled = ? WHERE id = ?').run(enabled ? 1 : 0, id);
    return { ok: true };
  }),
);
app.delete(
  '/api/cards/:id',
  h((req) => {
    db.prepare('DELETE FROM cards WHERE id = ?').run(idParam(req));
    return { ok: true };
  }),
);
app.get(
  '/api/decks/:id/match',
  h((req) => {
    const d = getDeck(idParam(req));
    const materialId = req.query.materialId ? int(req.query.materialId) : null;
    const rows = (
      materialId
        ? db
            .prepare('SELECT id, front, back FROM cards WHERE deck_id = ? AND material_id = ? AND enabled = 1 AND length(front) < 120 AND length(back) < 200 ORDER BY random() LIMIT 6')
            .all(d.id, materialId)
        : db.prepare('SELECT id, front, back FROM cards WHERE deck_id = ? AND enabled = 1 AND length(front) < 120 AND length(back) < 200 ORDER BY random() LIMIT 6').all(d.id)
    ) as unknown[];
    return rows;
  }),
);

// ------------------------------------------------------------------ study guide & summary
app.get(
  '/api/decks/:id/docs',
  h((req) => db.prepare('SELECT * FROM docs WHERE deck_id = ? ORDER BY id DESC').all(getDeck(idParam(req)).id)),
);
app.post(
  '/api/decks/:id/docs',
  h(async (req) => {
    const d = getDeck(idParam(req));
    const kind = req.body?.kind === 'summary' ? 'summary' : 'guide';
    const materialId = req.body?.materialId ? int(req.body.materialId) : null;
    const instructions = typeof req.body?.instructions === 'string' ? req.body.instructions.trim().slice(0, 1000) : '';
    const mats = (
      materialId
        ? db.prepare('SELECT * FROM materials WHERE id = ? AND deck_id = ?').all(materialId, d.id)
        : db.prepare("SELECT * FROM materials WHERE deck_id = ? AND study = 1 AND status IN ('ready','error')").all(d.id)
    ) as MaterialRow[];
    if (!mats.length) throw new HttpError(400, 'No processed files yet. Wait for your files to finish processing.');
    let pages: PageText[] = [];
    if (mats.length === 1) pages = getPages(mats[0].id);
    else {
      let n = 0;
      for (const m of mats) for (const p of getPages(m.id)) pages.push({ page_no: ++n, text: `(${m.name}, page ${p.page_no})\n${p.text}` });
    }
    if (!pages.some((p) => p.text.trim().length > 50)) throw new HttpError(400, 'No readable text found in the selected file(s).');
    const title = materialId ? mats[0].name.replace(/\.pdf$/i, '') : d.title;
    let content: string;
    let generator = 'offline';
    if (aiEnabled()) {
      content = await generateDocAI(kind, title, pages, instructions || undefined, 0);
      generator = 'ai';
    } else content = kind === 'guide' ? offlineGuide(title, pages) : offlineSummary(title, pages);
    const id = db
      .prepare('INSERT INTO docs(deck_id, material_id, kind, instructions, content, generator) VALUES (?,?,?,?,?,?)')
      .run(d.id, materialId, kind, instructions || null, content, generator).lastInsertRowid;
    return db.prepare('SELECT * FROM docs WHERE id = ?').get(id);
  }),
);
app.put(
  '/api/docs/:id',
  h((req) => {
    const content = req.body?.content;
    if (typeof content !== 'string') throw new HttpError(400, 'Content is required.');
    db.prepare('UPDATE docs SET content = ? WHERE id = ?').run(content, idParam(req));
    return db.prepare('SELECT * FROM docs WHERE id = ?').get(idParam(req));
  }),
);
app.delete(
  '/api/docs/:id',
  h((req) => {
    db.prepare('DELETE FROM docs WHERE id = ?').run(idParam(req));
    return { ok: true };
  }),
);

// ------------------------------------------------------------------ tests
app.get(
  '/api/decks/:id/tests',
  h((req) => listTests(getDeck(idParam(req)).id)),
);
app.post(
  '/api/decks/:id/tests',
  h((req) => {
    const d = getDeck(idParam(req));
    const b = req.body ?? {};
    return createTest(d.id, {
      count: int(b.count) || 10,
      types: Array.isArray(b.types) ? b.types.filter((t: string) => ['mc', 'tf', 'multi', 'short'].includes(t)) : [],
      timeLimitMin: int(b.timeLimitMin) || null,
      materialId: b.materialId ? int(b.materialId) : null,
      difficulty: b.difficulty,
    });
  }),
);
app.get(
  '/api/tests/:id',
  h((req) => getTest(idParam(req))),
);
app.post(
  '/api/tests/:id/submit',
  h((req) => submitTest(idParam(req), req.body?.responses ?? {})),
);

// ------------------------------------------------------------------ errors & static
// ------------------------------------------------------------------ Savant Mode
app.get(
  '/api/decks/:id/savant',
  h((req) => listCourses(getDeck(idParam(req)).id)),
);
app.post(
  '/api/decks/:id/savant',
  h(async (req) => {
    const d = getDeck(idParam(req));
    const src = getMaterial(int(req.body?.materialId));
    if (src.deck_id !== d.id) throw new HttpError(400, 'That file belongs to another deck.');
    const from = int(req.body?.from);
    const to = int(req.body?.to);
    let mat = src;
    const whole = !Number.isFinite(from) || !Number.isFinite(to) || (from <= 1 && to >= (src.page_count ?? to));
    if (!whole) {
      if (src.kind !== 'pdf') throw new HttpError(400, 'Page ranges only work for PDFs.');
      if (from < 1 || to < from || to > (src.page_count ?? to)) throw new HttpError(400, `Choose pages between 1 and ${src.page_count}.`);
      const base = src.page_from ?? 1;
      const rootName = src.name.replace(/\s*\(pp\. [^)]*\)/, '').replace(/\.pdf$/i, '');
      mat = await cutMaterial(src, from, to, 0, `${rootName} (pp. ${base + from - 1}–${base + to - 1}).pdf`);
    }
    const title = (typeof req.body?.title === 'string' && req.body.title.trim().slice(0, 120)) || mat.name.replace(/\.pdf$/i, '');
    return courseSummaryById(createCourse(d.id, mat.id, title).id);
  }),
);
const courseSummaryById = (id: number) => listCourses((db.prepare('SELECT deck_id FROM savant_courses WHERE id = ?').get(id) as { deck_id: number }).deck_id).find((c) => c.id === id);
app.get(
  '/api/savant/:id',
  h((req) => courseView(idParam(req))),
);
app.delete(
  '/api/savant/:id',
  h((req) => deleteCourse(idParam(req))),
);
app.post(
  '/api/savant/:id/advance',
  h((req) => advance(idParam(req), String(req.body?.action ?? ''), { text: typeof req.body?.text === 'string' ? req.body.text : undefined, pointId: int(req.body?.pointId) })),
);
app.post(
  '/api/savant/items/:id/answer',
  h((req) =>
    answerItem(idParam(req), {
      response: req.body?.response ?? undefined,
      confidence: req.body?.confidence,
      timeMs: Number.isFinite(int(req.body?.timeMs)) ? int(req.body?.timeMs) : undefined,
      giveUp: req.body?.giveUp === true,
    }),
  ),
);
app.patch(
  '/api/savant/topics/:id',
  h((req) => {
    renameTopic(idParam(req), String(req.body?.title ?? ''));
    return { ok: true };
  }),
);
app.post(
  '/api/savant/topics/:id/merge',
  h((req) => {
    mergeTopicWithNext(idParam(req));
    return { ok: true };
  }),
);
app.delete(
  '/api/savant/topics/:id',
  h((req) => {
    removeTopic(idParam(req));
    return { ok: true };
  }),
);
app.get(
  '/api/savant/topics/:id/review',
  h((req) => topicReview(idParam(req))),
);
app.post(
  '/api/savant/topics/:id/recall-check',
  h((req) => checkRecall(idParam(req), req.body?.text)),
);
app.post(
  '/api/savant/topics/:id/explain',
  h((req) => explainTopic(idParam(req), req.body?.style === 'example' ? 'example' : 'simpler')),
);
app.post(
  '/api/savant/:id/teachback',
  h((req) => teachBack(idParam(req), req.body?.text)),
);

app.use('/api', (_req, _res, next) => next(new HttpError(404, 'Not found')));
app.use((err: unknown, req: Request, res: Response, _next: NextFunction) => {
  const status = err instanceof HttpError ? err.status : ((err as { status?: number })?.status ?? 500);
  const message = err instanceof Error ? err.message : 'Server error';
  if (status >= 500) console.error(err);
  // The one place every thrown message is serialized: translate what we know, pass the rest through.
  res.status(status).json({ error: status === 413 ? pick(req, 'File too large (max 200 MB).') : pick(req, message) });
});

const dist = path.resolve('web/dist');
if (fs.existsSync(dist)) {
  // The saved theme rides along as window.__LUMEN_THEME__ prepended to the external theme
  // boot script — never an inline <script>, so the CSP can stay script-src 'self' with no
  // hashes. Served before express.static so this dynamic copy wins over the public/ file.
  app.get('/theme-boot.js', (_req, res) => {
    const saved = readAppearance();
    const vars = saved ? `window.__LUMEN_THEME__=${JSON.stringify(saved).replace(/</g, '\\u003c')};` : '';
    const logic = fs.readFileSync(path.join(dist, 'theme-boot.js'), 'utf8');
    res
      .set('Cache-Control', 'no-store')
      .type('application/javascript')
      .send(vars + logic);
  });
  app.use(express.static(dist, { index: false, maxAge: '1h' }));
  const indexFile = path.join(dist, 'index.html');
  let cached = { mtime: 0, html: '' };
  const indexHtml = () => {
    // re-read after every rebuild (asset file names change), otherwise the page would point at deleted bundles
    const m = fs.statSync(indexFile).mtimeMs;
    if (m !== cached.mtime) cached = { mtime: m, html: fs.readFileSync(indexFile, 'utf8') };
    return cached.html;
  };
  app.get('/{*splat}', (_req, res) => {
    res.set('Cache-Control', 'no-cache').type('html').send(indexHtml());
  });
}

export default app;
