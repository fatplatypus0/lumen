import { randomUUID } from 'node:crypto';
import express, { type NextFunction, type Request, type Response } from 'express';
import compression from 'compression';
import multer from 'multer';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { dailyGoals, db, FILE_DIR, getSetting, setDailyGoals, setSetting, TRASH_DIR } from './db.ts';
import { cutPdf, HttpError, safePdfPageCount } from './pdf.ts';
import { repairAllAttribution, restoreMaterialFile } from './store.ts';
import { enqueueMaterial, getPages, resumeStaleMaterials, type MaterialRow } from './ingest.ts';
import { blobAccess, CLOUD_KEY, deleteFile, newFileKey, readFileBytes, saveFile, sendStoredFile } from './files.ts';
import { authMissing, authRequired, isAuthed, login, logout, requireAuth } from './auth.ts';
import { createWriteGuard, writeGuard } from './rate-guard.ts';
import { pick } from './i18n.ts';
import { CLOUD_DB, CLOUD_FILES, LOCAL_STORAGE, ON_VERCEL, setupProblems, VERSION } from './env.ts';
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
  ollamaStatus,
  providerChain,
  recentActivity,
  savedProviders,
  saveProviders,
  testProvider,
  usable,
  type Provider,
} from './llm.ts';
import { generateDocAI } from './ai.ts';
import { askTutor, offlineWarmups, type TutorTurn } from './tutor.ts';
import { generateBattlePlan } from './plan.ts';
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
  savantDueByDeck,
  teachBack,
} from './savant.ts';
import { effectiveMastery } from './memory.ts';
import { offlineGuide, offlineSummary } from './heuristic.ts';
import {
  allCards,
  createTest,
  deckStats,
  deckToday,
  deckTodayBatch,
  dueCards,
  getTest,
  listTests,
  nextQuestion,
  overrideAttempt,
  questionHistory,
  reviewCard,
  streakFromDays,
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
import { listEdges } from './edges.ts';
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

// ---------------------------------------------------------------- compression
// gzip (never a Range response — PDF/video seeking must stream untouched). The default
// filter already skips images/video/audio; everything text-ish — HTML, JS, CSS, JSON —
// shrinks 60-80%, which is the difference between a671KB and a ~200KB first load.
app.use(
  compression({
    filter: (req, res) => (req.headers.range ? false : compression.filter(req, res)),
  }),
);

// ---------------------------------------------------------------- security headers
// Everything Lumen serves is same-origin by design (app shell + /api), so the policy can be tight.
// blob: is needed for PDF previews and the OCR/tesseract workers. Styles stay strict too —
// themes are static [data-theme] CSS and React paints style props through the CSSOM, so no
// 'unsafe-inline' anywhere. Scripts: bundled files only.
const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self'",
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
    // originalUrl (not path) so query strings — filters, modes, page sizes — show up in the log
    console.log(`[http] ${req.method} ${req.originalUrl} ${res.statusCode} ${ms.toFixed(1)}ms`);
  });
  next();
});

app.use(express.json({ limit: '5mb' }));
// body-parser only populates req.body for a parseable JSON body; an empty request (or one
// multer will handle per-route later) leaves it undefined. Normalise so every handler can
// read properties safely — malformed input must surface as a 4xx from validation, never a
// TypeError500 deep inside a handler.
app.use((req, _res, next) => {
  if (req.body === undefined) req.body = {};
  next();
});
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
/**
 * Route parameters are identifiers, not numbers-with-a-prefix: `parseInt('1abc')` would
 * silently address deck 1, and `-1`/`1.5`/`''` are never valid. Strict digits only.
 */
const idParam = (req: Request) => {
  const raw = String(req.params.id ?? '');
  if (!/^\d+$/.test(raw)) throw new HttpError(400, 'Bad id');
  const n = Number(raw);
  if (!Number.isSafeInteger(n)) throw new HttpError(400, 'Bad id');
  return n;
};
/** Same strictness for the other path params (`:materialId`, `:page`). */
const pathInt = (v: unknown, what: string) => {
  const raw = String(v ?? '');
  if (!/^\d+$/.test(raw)) throw new HttpError(400, `Bad ${what}`);
  const n = Number(raw);
  if (!Number.isSafeInteger(n)) throw new HttpError(400, `Bad ${what}`);
  return n;
};
// ---------------------------------------------------------------- session (sign-in) & cloud uploads
/**
 * Liveness + readiness in one: `ok` mirrors the database ping (memoized — health checks can
 * come from unauthenticated monitors, and a remote Turso query per probe would be wasteful),
 * `version`/`uptime_s` identify what is actually running, `cloud` says where the data lives.
 */
let healthCache: { at: number; db: 'ok' | 'error' } = { at: 0, db: 'ok' };
app.get('/api/health', (_req, res) => {
  if (Date.now() - healthCache.at > 10_000) {
    let state: 'ok' | 'error' = 'ok';
    try {
      db.prepare('SELECT 1').get();
    } catch {
      state = 'error';
    }
    healthCache = { at: Date.now(), db: state };
  }
  const ok = healthCache.db === 'ok';
  res.status(ok ? 200 : 503).json({ ok, version: VERSION, uptime_s: Math.round(process.uptime()), db: healthCache.db, cloud: CLOUD_DB });
});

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
    const t0 = Date.now();
    repairAttributionOnce();
    resumeStaleMaterials();
    resumeStaleSavant();
    void runReminderSweep().catch((e) => console.warn('[push] sweep failed', e instanceof Error ? e.message : e));
    lastSweep = Date.now();
    console.log(`[cron] sweep ok in ${Date.now() - t0}ms`);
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
  const oll = ollamaStatus();
  return {
    ai: chain.length > 0,
    llm_model: active?.model ?? null,
    max_providers: MAX_PROVIDERS,
    providers: saved.map(view),
    env_provider: saved.some(usable) ? null : envProviderInfo(),
    ollama: oll.available ? { url: oll.url, model: oll.model } : null,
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
export function deckSummary(d: { id: number; title: string; emoji: string; exam_date: string | null; created_at: string }) {
  const s = deckStats(d.id);
  const mats = db.prepare("SELECT COUNT(*) AS n, SUM(status IN ('pending','extracting','generating')) AS busy FROM materials WHERE deck_id = ?").get(d.id) as {
    n: number;
    busy: number | null;
  };
  return { ...d, files: mats.n, processing: (mats.busy ?? 0) > 0, mastery: s.mastery, cardsDue: s.cards.due, savantDue: savantDue(d.id), questions: s.questions.total, streak: s.streak };
}

type DeckListRow = { id: number; title: string; emoji: string; exam_date: string | null; created_at: string };

/** The library list in a constant number of statements. deckSummary() per deck ran
 * deckStats() (≈10 queries) plus every course's topics —500+ statements for a40-deck
 * library, a round trip each on Turso. Only the five figures the list shows are
 * computed; the detail view still gets full deckStats. */
export function deckListSummaries(rows: DeckListRow[]) {
  type Summary = DeckListRow & { files: number; processing: boolean; mastery: number; cardsDue: number; savantDue: number; questions: number; streak: number };
  if (rows.length === 0) return [] as Summary[];
  const nowMs = Date.now();
  const now = new Date(nowMs).toISOString();
  const ids = rows.map((r) => r.id);
  const ph = ids.map(() => '?').join(',');
  const group = <T extends { deck_id: number }>(sql: string, ...args: (string | number)[]) => {
    const m = new Map<number, Omit<T, 'deck_id'>>();
    for (const r of db.prepare(sql).all(...args) as T[]) m.set(r.deck_id, r as Omit<T, 'deck_id'>);
    return m;
  };
  // mastery: the same importance-weighted math as deckStats, fetched once for everyone
  const concepts = db.prepare(`SELECT deck_id, importance, theta, attempts, stability, last_correct FROM concepts WHERE deck_id IN (${ph}) ORDER BY deck_id, importance DESC, id`).all(...ids) as {
    deck_id: number;
    importance: number;
    theta: number;
    attempts: number;
    stability: number;
    last_correct: string | null;
  }[];
  const sums = new Map<number, { weight: number; acc: number }>();
  for (const c of concepts) {
    const s = sums.get(c.deck_id) ?? { weight: 0, acc: 0 };
    s.weight += c.importance;
    s.acc += effectiveMastery(c, nowMs) * c.importance;
    sums.set(c.deck_id, s);
  }
  const mastery = new Map<number, number>();
  for (const [id, s] of sums) mastery.set(id, s.acc / (s.weight || 1));
  const questionsBy = group<{ deck_id: number; n: number }>(`SELECT deck_id, COUNT(*) AS n FROM questions WHERE deck_id IN (${ph}) AND status = 'active' GROUP BY deck_id`, ...ids);
  const cardsBy = group<{ deck_id: number; due: number | null }>(
    `SELECT deck_id, SUM(enabled = 1 AND (state = 0 OR due <= ?)) AS due FROM cards WHERE deck_id IN (${ph}) GROUP BY deck_id`,
    now,
    ...ids,
  );
  const matsBy = group<{ deck_id: number; n: number; busy: number | null }>(
    `SELECT deck_id, COUNT(*) AS n, SUM(status IN ('pending','extracting','generating')) AS busy FROM materials WHERE deck_id IN (${ph}) GROUP BY deck_id`,
    ...ids,
  );
  // streak: the same 400-day window per deck as deckStats, in one pass
  const dayRows = db
    .prepare(
      `SELECT deck_id, d FROM (
         SELECT deck_id, d, ROW_NUMBER() OVER (PARTITION BY deck_id ORDER BY d DESC) AS rn FROM (
           SELECT deck_id, date(created_at) AS d FROM attempts WHERE deck_id IN (${ph}) AND action != 'skip'
           UNION
           SELECT deck_id, date(created_at) AS d FROM card_reviews WHERE deck_id IN (${ph})
         )
       ) WHERE rn <= 400 ORDER BY deck_id, d DESC`,
    )
    .all(...ids, ...ids) as { deck_id: number; d: string }[];
  const daysBy = new Map<number, string[]>();
  for (const r of dayRows) {
    let list = daysBy.get(r.deck_id);
    if (!list) daysBy.set(r.deck_id, (list = []));
    list.push(r.d);
  }
  const streaks = new Map<number, number>();
  for (const [id, days] of daysBy) streaks.set(id, streakFromDays(days));
  const savant = savantDueByDeck();
  return rows.map((d): Summary => ({
    ...d,
    files: matsBy.get(d.id)?.n ?? 0,
    processing: (matsBy.get(d.id)?.busy ?? 0) > 0,
    mastery: mastery.get(d.id) ?? 0,
    cardsDue: cardsBy.get(d.id)?.due ?? 0,
    savantDue: savant.get(d.id) ?? 0,
    questions: questionsBy.get(d.id)?.n ?? 0,
    streak: streaks.get(d.id) ?? 0,
  }));
}

app.get(
  '/api/decks',
  h(() => deckListSummaries(db.prepare('SELECT * FROM decks ORDER BY id DESC').all() as DeckListRow[])),
);

// The day's plan across every deck: exam-driven quotas, what's done, what's left.
// Soonest exam first; ties go to whoever has the most waiting work.
app.get(
  '/api/today',
  h(() => {
    const rows = db.prepare('SELECT id, title, emoji, exam_date FROM decks').all() as { id: number; title: string; emoji: string; exam_date: string | null }[];
    const today = deckTodayBatch(rows);
    const savant = savantDueByDeck();
    const decks = rows
      .map((d) => ({ ...today.get(d.id)!, savant_due: savant.get(d.id) ?? 0 }))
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

// ------------------------------------------------------------------ deck delete + undo
/** Everything that hangs off a deck, in parent-before-child order so a snapshot restores
 * without touching the foreign-key pragmas. */
const SNAPSHOT: { table: string; where: string }[] = [
  { table: 'materials', where: 'deck_id = ?' },
  { table: 'pages', where: 'material_id IN (SELECT id FROM materials WHERE deck_id = ?)' },
  { table: 'walk_progress', where: 'material_id IN (SELECT id FROM materials WHERE deck_id = ?)' },
  { table: 'concepts', where: 'deck_id = ?' },
  { table: 'cards', where: 'deck_id = ?' },
  { table: 'questions', where: 'deck_id = ?' },
  { table: 'docs', where: 'deck_id = ?' },
  { table: 'tests', where: 'deck_id = ?' },
  { table: 'attempts', where: 'deck_id = ?' },
  { table: 'card_reviews', where: 'deck_id = ?' },
  { table: 'savant_courses', where: 'deck_id = ?' },
  { table: 'savant_topics', where: 'course_id IN (SELECT id FROM savant_courses WHERE deck_id = ?)' },
  { table: 'savant_points', where: 'topic_id IN (SELECT id FROM savant_topics WHERE course_id IN (SELECT id FROM savant_courses WHERE deck_id = ?))' },
  { table: 'savant_items', where: 'course_id IN (SELECT id FROM savant_courses WHERE deck_id = ?)' },
];

function insertSnapshotRows(table: string, rows: unknown[]) {
  if (!rows.length) return;
  const cols = Object.keys(rows[0] as Record<string, unknown>);
  const stmt = db.prepare(`INSERT INTO "${table}" (${cols.map((c) => `"${c}"`).join(',')}) VALUES (${cols.map(() => '?').join(',')})`);
  for (const r of rows) stmt.run(...(cols.map((c) => (r as Record<string, unknown>)[c]) as []));
}

const TRASH_TOKEN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
/** Deleted decks wait in DATA_DIR/.trash/<token>/ (snapshot.json + parked files). Local
 * files are renamed in beside the snapshot; cloud blobs stay where they are and the
 * snapshot's file list collects them when the30-day purge runs. */
export function purgeOldTrash() {
  try {
    if (!fs.existsSync(TRASH_DIR)) return;
    for (const name of fs.readdirSync(TRASH_DIR)) {
      const dir = path.join(TRASH_DIR, name);
      if (Date.now() - fs.statSync(dir).mtimeMs < 30 * 86_400_000) continue;
      if (CLOUD_FILES) {
        try {
          const snap = JSON.parse(fs.readFileSync(path.join(dir, 'snapshot.json'), 'utf8')) as { files?: string[] };
          for (const key of snap.files ?? []) void deleteFile(key);
        } catch {
          /* snapshot unreadable — nothing named to collect */
        }
      }
      fs.rmSync(dir, { recursive: true, force: true });
    }
  } catch (e) {
    console.warn('[trash] purge failed', e instanceof Error ? e.message : e);
  }
}

app.delete(
  '/api/decks/:id',
  h((req) => {
    const d = getDeck(idParam(req));
    const files = (db.prepare('SELECT file_name FROM materials WHERE deck_id = ?').all(d.id) as { file_name: string | null }[]).map((f) => f.file_name).filter((k): k is string => !!k);
    // Snapshot first: if writing it fails the deck stays exactly as it was.
    const data: Record<string, unknown[]> = { decks: [d] };
    for (const s of SNAPSHOT) data[s.table] = db.prepare(`SELECT * FROM ${s.table} WHERE ${s.where}`).all(d.id);
    const token = randomUUID();
    const dir = path.join(TRASH_DIR, token);
    fs.mkdirSync(dir, { recursive: true });
    try {
      fs.writeFileSync(path.join(dir, 'snapshot.json'), JSON.stringify({ v: 1, at: Date.now(), files, data }));
    } catch (e) {
      fs.rmSync(dir, { recursive: true, force: true });
      throw e;
    }
    try {
      db.prepare('DELETE FROM decks WHERE id = ?').run(d.id);
    } catch (e) {
      fs.rmSync(dir, { recursive: true, force: true }); // delete failed — no undo to keep
      throw e;
    }
    if (!CLOUD_FILES) {
      for (const key of files) {
        try {
          const src = path.join(FILE_DIR, key);
          if (fs.existsSync(src)) fs.renameSync(src, path.join(dir, path.basename(key)));
        } catch (e) {
          console.warn('[trash] could not park file', key, e instanceof Error ? e.message : e);
        }
      }
    }
    return { ok: true, snapshot: token };
  }),
);

app.post(
  '/api/decks/restore',
  h((req) => {
    const token = typeof req.body?.token === 'string' ? req.body.token : '';
    if (!TRASH_TOKEN.test(token)) throw new HttpError(400, 'Bad undo token.');
    const dir = path.join(TRASH_DIR, token);
    const snapFile = path.join(dir, 'snapshot.json');
    if (!fs.existsSync(snapFile)) throw new HttpError(410, 'That undo is no longer available.');
    const snap = JSON.parse(fs.readFileSync(snapFile, 'utf8')) as { v?: number; files?: string[]; data?: Record<string, unknown[]> };
    const deckRow = snap.data?.decks?.[0] as { id: number } | undefined;
    if (snap.v !== 1 || !deckRow) throw new HttpError(410, 'That undo is no longer available.');
    if (db.prepare('SELECT id FROM decks WHERE id = ?').get(deckRow.id)) throw new HttpError(409, 'A newer deck already took that spot, so this one can’t come back.');
    db.transaction(() => {
      insertSnapshotRows('decks', snap.data!.decks!);
      for (const s of SNAPSHOT) insertSnapshotRows(s.table, snap.data![s.table] ?? []);
    })();
    if (!CLOUD_FILES) {
      for (const key of snap.files ?? []) {
        try {
          const parked = path.join(dir, path.basename(key));
          if (fs.existsSync(parked)) fs.renameSync(parked, path.join(FILE_DIR, key));
        } catch (e) {
          console.warn('[trash] could not return file', key, e instanceof Error ? e.message : e);
        }
      }
    }
    fs.rmSync(dir, { recursive: true, force: true });
    return { ok: true, deck: deckRow };
  }),
);

app.post(
  '/api/decks/:id/materials',
  upload.array('files', 20),
  h(async (req) => {
    const d = getDeck(idParam(req));
    // Nothing attached (no files, no cloud blob refs, no pasted text) is a client mistake,
    // not a no-op: say so instead of returning an empty success.
    const hasBlobs = typeof req.body.blobs === 'string' && req.body.blobs.length > 0;
    const hasText = typeof req.body.text === 'string' && req.body.text.trim().length > 0;
    if (!req.files?.length && !hasBlobs && !hasText) {
      throw new HttpError(400, 'No file was included. Add a PDF, document, or pasted text.');
    }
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

// A question's or flashcard's extracted diagram. Scoped to the deck so a stray id
// from another deck 404s instead of leaking.
app.get(
  '/api/decks/:deckId/figures/:figureId/image',
  h(async (req, res) => {
    const deckId = Number(req.params.deckId);
    const figureId = Number(req.params.figureId);
    if (!Number.isInteger(deckId) || !Number.isInteger(figureId)) throw new HttpError(404, 'Figure not found.');
    const row = db.prepare('SELECT f.file_key FROM figures f JOIN materials m ON m.id = f.material_id WHERE f.id = ? AND m.deck_id = ?').get(figureId, deckId) as { file_key: string } | undefined;
    if (!row) throw new HttpError(404, 'Figure not found.');
    await sendStoredFile(res, row.file_key, { name: `figure-${figureId}.png`, type: 'image/png', download: false });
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
      flow: b.flow === true,
      flowBand: b.flowBand === 'easy' || b.flowBand === 'medium' || b.flowBand === 'hard' ? b.flowBand : 'medium',
      flowSince: typeof b.flowSince === 'number' && Number.isFinite(b.flowSince) ? Math.floor(b.flowSince) : null,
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
app.get(
  '/api/decks/:id/edges',
  h((req) => listEdges(getDeck(idParam(req)).id)),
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
    const w = getWalkthrough(d.id, pathInt(req.params.materialId, 'material id'));
    if (!w) throw new HttpError(404, 'Source not found');
    return w;
  }),
);
app.post(
  '/api/decks/:id/walk/:materialId/synthesis',
  h((req) => {
    const d = getDeck(idParam(req));
    const mid = pathInt(req.params.materialId, 'material id');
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
    return generateWalkPageQuestions(d.id, pathInt(req.params.materialId, 'material id'), pathInt(req.params.page, 'page'));
  }),
);
app.post(
  '/api/decks/:id/walk/:materialId/pages/:page/alternatives',
  h(async (req) => {
    const d = getDeck(idParam(req));
    return generateWalkAlternatives(d.id, pathInt(req.params.materialId, 'material id'), pathInt(req.params.page, 'page'));
  }),
);
app.post(
  '/api/decks/:id/walk/:materialId/progress',
  h((req) => {
    const d = getDeck(idParam(req));
    const mid = pathInt(req.params.materialId, 'material id');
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
      types: Array.isArray(b.types) ? b.types.filter((t: string) => ['mc', 'tf', 'multi', 'short', 'recall'].includes(t)) : [],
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

// ---------------------------------------------------------------- Tier 3 — the AI that teaches
/** Per-route write ceilings: both endpoints spend the owner's AI quota, so they get a much
 * tighter budget than the global write guard (240/min) — a human tutor chat never hits these.
 * The ceiling only applies while AI is on: offline warm-ups and availability probes cost
 * nothing, so they must not consume the budget (and must not 429 a machine without AI). */
const tutorLimit = createWriteGuard({ limit: 30 });
const planLimit = createWriteGuard({ limit: 12 });
const tutorGuard = (req: Request, res: Response, next: NextFunction) => (aiEnabled() ? tutorLimit(req, res, next) : next());
const planGuard = (req: Request, res: Response, next: NextFunction) => (aiEnabled() ? planLimit(req, res, next) : next());

/** Grounded Socratic tutor for exactly one source page: never answers, only asks — see tutor.ts. */
app.post(
  '/api/decks/:id/tutor',
  tutorGuard,
  h(async (req) => {
    const d = getDeck(idParam(req));
    const materialId = int(req.body?.materialId);
    const pageNo = int(req.body?.page);
    if (!Number.isFinite(materialId) || !Number.isFinite(pageNo) || pageNo < 1) throw new HttpError(400, 'That page is invalid.');
    const mat = getMaterial(materialId);
    if (mat.deck_id !== d.id) throw new HttpError(400, 'That file belongs to another deck.');
    const page = getPages(mat.id).find((p) => p.page_no === pageNo);
    if (!page || !page.text.trim()) throw new HttpError(400, 'That page has no extractable text yet.');
    // Conversation: bounded history + the new message, both length-capped.
    const rawHistory = Array.isArray(req.body?.history) ? (req.body.history as unknown[]).slice(-12) : [];
    const history: TutorTurn[] = [];
    for (const m of rawHistory) {
      const role = (m as { role?: unknown })?.role;
      const content = (m as { content?: unknown })?.content;
      if ((role === 'user' || role === 'assistant') && typeof content === 'string' && content.trim()) history.push({ role, content: content.slice(0, 1500) });
    }
    const message = typeof req.body?.message === 'string' ? req.body.message.slice(0, 1500) : '';
    const lang = req.headers['x-lumen-lang'] === 'es' ? 'es' : 'en';
    if (!aiEnabled()) return { offline: true, warmups: offlineWarmups(page) };
    try {
      return { offline: false, ...(await askTutor(page, history, message, lang)) };
    } catch (e) {
      if (e instanceof FatalLlmError || e instanceof AllProvidersFailedError) throw new HttpError(422, (e as Error).message);
      throw e;
    }
  }),
);

/** Weekly battle plan for the Today page — cached per day against its inputs, see plan.ts. */
app.post(
  '/api/today/plan',
  planGuard,
  h(async (req) => {
    const lang = req.headers['x-lumen-lang'] === 'es' ? 'es' : 'en';
    return await generateBattlePlan({ force: req.body?.force === true, lang });
  }),
);

app.use('/api', (_req, _res, next) => next(new HttpError(404, 'Not found')));
/** Last-resort error handler — exported so tests can drive it directly. */
export function apiErrorHandler(err: unknown, req: Request, res: Response, _next: NextFunction) {
  const message = err instanceof Error ? err.message : 'Server error';
  // Broken multipart input is the client's mistake, never a server fault. Busboy reports a
  // truncated or malformed form as a plain Error (no status), and multer reports refusals as
  // MulterError with a code — both used to fall through to the 500 below.
  const brokenForm = message === 'Unexpected end of form' || message === 'Unexpected end of file' || message === 'Malformed part header' || message === 'Multipart: Boundary not found';
  const isMulter = (err as { name?: unknown } | null)?.name === 'MulterError';
  const limitFile = isMulter && (err as { code?: unknown }).code === 'LIMIT_FILE_SIZE';
  const status = err instanceof HttpError ? err.status : ((err as { status?: number })?.status ?? (brokenForm || isMulter ? (limitFile ? 413 : 400) : 500));
  const text = brokenForm ? 'The upload was incomplete or malformed.' : status === 413 && !isMulter ? 'File too large (max 200 MB).' : message;
  // A bare stack with no idea which request caused it is unactionable in production logs:
  // method + URL first, then the error itself. 4xx is client noise — only ≥500 gets the stack.
  if (status >= 500) console.error(`[error] ${req.method} ${req.originalUrl} → ${status}`, err);
  // The one place every thrown message is serialized: translate what we know, pass the rest through.
  res.status(status).json({ error: pick(req, text) });
}
app.use(apiErrorHandler);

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
  // Content-hashed bundles: the URL changes whenever the bytes do, so they can be cached
  // forever (previously1h — every deploy re-downloaded the whole app for return visits).
  app.use('/assets', express.static(path.join(dist, 'assets'), { index: false, immutable: true, maxAge: '365d' }));
  // Everything else (icons, manifest, sw.js…): short cache, with the service worker and
  // web manifest revalidating every time so an update ships on the next visit, not an hour later.
  app.use(
    express.static(dist, {
      index: false,
      maxAge: '1h',
      setHeaders: (res, filePath) => {
        if (filePath.endsWith('sw.js') || filePath.endsWith('.webmanifest')) res.setHeader('Cache-Control', 'no-cache');
      },
    }),
  );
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
