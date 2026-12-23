import { randomUUID } from 'node:crypto';
import { getSetting, setSetting } from './db.ts';
import { decryptSecret, encryptSecret, isEncrypted } from './secrets.ts';

/**
 * OpenAI-compatible chat with an ordered fallback chain of up to 3 providers.
 *
 * Request flow: try providers in order (primary → fallback 1 → fallback 2).
 *  - rate limit (429), server error (5xx), network error, timeout, empty reply → move on to the next provider
 *  - 5xx / network errors get one quick retry on the same provider first
 *  - bad key (401/403) or unknown model/URL (404) → next provider, and that provider is parked for 10 min
 *  - a provider that just failed is "cooling down": it's moved to the back of the line (never skipped
 *    entirely, so if everything is cooling down we still try)
 * Saving settings clears all cooldowns.
 */

export const MAX_PROVIDERS = 3;

export interface Provider {
  id: string;
  name: string;
  baseUrl: string;
  model: string;
  /** Optional cheaper model for mechanical tasks (grading, re-teach, explain) — saves the main model's quota. */
  lightModel?: string;
  apiKey: string;
  enabled: boolean;
  source?: 'env' | 'ollama';
}

export interface Health {
  okCount: number;
  failCount: number;
  lastOkAt: number | null;
  lastErrorAt: number | null;
  lastError: string | null;
  lastLatencyMs: number | null;
  cooldownUntil: number | null;
  /** set when the provider reported its daily/plan quota is used up */
  quotaUntil?: number | null;
}

export interface Attempt {
  providerId: string;
  provider: string;
  model: string;
  ok: boolean;
  ms: number;
  error?: string;
  kind?: FailKind;
}

export interface ActivityEntry {
  at: number;
  ok: boolean;
  servedBy: string | null;
  attempts: Attempt[];
}

type FailKind = 'auth' | 'not_found' | 'rate_limit' | 'quota' | 'server' | 'network' | 'timeout' | 'bad_request' | 'empty';

// ------------------------------------------------------------------ storage

const isLocal = (url: string) => /^https?:\/\/(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\]|host\.docker\.internal)(:|\/|$)/i.test(url);
const clean = (url: string) => url.trim().replace(/\/+$/, '');

export function guessName(url: string): string {
  const u = url.toLowerCase();
  if (u.includes('openai.com')) return 'OpenAI';
  if (u.includes('openrouter')) return 'OpenRouter';
  if (u.includes('groq')) return 'Groq';
  if (u.includes('generativelanguage') || u.includes('gemini')) return 'Gemini';
  if (u.includes('together')) return 'Together';
  if (u.includes('mistral')) return 'Mistral';
  if (u.includes('deepseek')) return 'DeepSeek';
  if (u.includes('anthropic')) return 'Anthropic';
  if (isLocal(u)) return 'Local';
  try {
    return new URL(url).hostname.replace(/^api\./, '');
  } catch {
    return 'Provider';
  }
}

/** Saved providers (migrates the old single-provider settings on first read). */
const lostKeyWarned = new Set<string>();

export function savedProviders(): Provider[] {
  const raw = getSetting('llm_providers');
  if (raw) {
    try {
      const stored = (JSON.parse(raw) as Provider[]).slice(0, MAX_PROVIDERS);
      const hadPlaintextKey = stored.some((p) => p.apiKey && !isEncrypted(p.apiKey));
      const list = stored.map((p) => {
        const apiKey = p.apiKey ? decryptSecret(p.apiKey) : '';
        if (apiKey === null && !lostKeyWarned.has(p.id)) {
          lostKeyWarned.add(p.id);
          console.warn(`[llm] cannot decrypt the stored API key for "${p.name}" (the password/LUMEN_SECRET changed?) — enter the key again in Settings`);
        }
        return { ...p, apiKey: apiKey ?? '' };
      });
      // transparent upgrade: re-save so keys written before encryption existed become encrypted
      if (hadPlaintextKey) saveProviders(list);
      return list;
    } catch {
      /* fall through */
    }
  }
  const oldKey = getSetting('llm_api_key');
  if (oldKey) {
    const baseUrl = clean(getSetting('llm_base_url') || 'https://api.openai.com/v1');
    const migrated: Provider[] = [{ id: randomUUID(), name: guessName(baseUrl), baseUrl, model: getSetting('llm_model') || 'gpt-4o-mini', apiKey: oldKey, enabled: true }];
    saveProviders(migrated);
    for (const k of ['llm_api_key', 'llm_base_url', 'llm_model']) setSetting(k, null);
    return migrated;
  }
  return [];
}

export function saveProviders(list: Provider[]) {
  const stored = list.slice(0, MAX_PROVIDERS).map((p) => ({ ...p, apiKey: p.apiKey ? encryptSecret(p.apiKey) : '' }));
  setSetting('llm_providers', JSON.stringify(stored));
  lostKeyWarned.clear();
  for (const h of health.values()) h.cooldownUntil = null;
}

function envProvider(): Provider | null {
  const apiKey = process.env.LUMEN_LLM_API_KEY || '';
  if (!apiKey) return null;
  const baseUrl = clean(process.env.LUMEN_LLM_BASE_URL || 'https://api.openai.com/v1');
  return {
    id: 'env',
    name: `${guessName(baseUrl)} (env)`,
    baseUrl,
    model: process.env.LUMEN_LLM_MODEL || 'gpt-4o-mini',
    lightModel: process.env.LUMEN_LLM_LIGHT_MODEL || undefined,
    apiKey,
    enabled: true,
    source: 'env',
  };
}

export const usable = (p: Provider) => p.enabled && !!p.baseUrl && !!p.model && (!!p.apiKey || isLocal(p.baseUrl));

/** The chain in configured order: saved providers (or the environment provider when
 * nothing is saved), then a discovered local Ollama as the final fallback. */
export function providerChain(): Provider[] {
  const saved = savedProviders().filter(usable);
  const base = saved.length ? saved : envProvider() ? [envProvider()!] : [];
  const local = ollamaProvider();
  return local && !base.some((p) => p.id === local.id) ? [...base, local] : base;
}

export const aiEnabled = () => providerChain().length > 0;
export const envProviderInfo = () => {
  const e = envProvider();
  return e ? { name: e.name, base_url: e.baseUrl, model: e.model } : null;
};

// ------------------------------------------------------------------ ollama (local discovery)
/**
 * Ollama as a first-class chain member for people who run Lumen on their own machine.
 * Discovery only ever runs where Lumen itself runs locally — never on a deployed
 * instance (Vercel, or any host pointed at a cloud database) — so a cloud deployment's
 * chain, settings and behavior stay byte-for-byte what they were before this existed.
 * An explicit LUMEN_OLLAMA_URL opts in anywhere: it's the owner's own machine.
 */
export interface OllamaStatus {
  /** Reachable Ollama with at least one model — joins the chain as the last provider. */
  available: boolean;
  url: string;
  model: string | null;
}

const OLLAMA_DEFAULT_URL = 'http://127.0.0.1:11434';
const OLLAMA_TTL = 60_000;
let ollamaState: OllamaStatus = { available: false, url: OLLAMA_DEFAULT_URL, model: null };
let ollamaCheckedAt = 0;
let ollamaInFlight: Promise<OllamaStatus> | null = null;

/** Read live from the environment (not the env.ts module consts) so tests can flip it per call. */
export function ollamaDiscoveryAllowed(env: NodeJS.ProcessEnv = process.env): boolean {
  if (env.LUMEN_OLLAMA_URL === 'off') return false; // explicit kill-switch (tests / hermetic runs)
  if (env.LUMEN_OLLAMA_URL) return true;
  return !env.VERCEL && !env.TURSO_DATABASE_URL;
}

const ollamaUrl = (env: NodeJS.ProcessEnv = process.env) => (env.LUMEN_OLLAMA_URL || OLLAMA_DEFAULT_URL).replace(/\/+$/, '');

/** Probe Ollama's OpenAI-compatible model list. Cached for OLLAMA_TTL; never throws; no I/O when discovery is not allowed. */
export async function probeOllama(force = false): Promise<OllamaStatus> {
  const url = ollamaUrl();
  if (!ollamaDiscoveryAllowed()) return (ollamaState = { available: false, url, model: null });
  if (!force && Date.now() - ollamaCheckedAt < OLLAMA_TTL) return ollamaState;
  if (ollamaInFlight) return ollamaInFlight;
  ollamaInFlight = (async () => {
    try {
      const res = await fetch(`${url}/v1/models`, { signal: AbortSignal.timeout(1500) });
      const data = (await res.json().catch(() => null)) as { data?: Array<{ id?: unknown }> } | null;
      const models = (data?.data ?? []).map((m) => String(m.id ?? '')).filter(Boolean);
      const wanted = process.env.LUMEN_OLLAMA_MODEL;
      const model = (wanted && models.includes(wanted) ? wanted : models[0]) || null;
      ollamaState = { available: res.ok && !!model, url, model };
    } catch {
      ollamaState = { available: false, url, model: null };
    } finally {
      ollamaCheckedAt = Date.now();
      ollamaInFlight = null;
    }
    return ollamaState;
  })();
  return ollamaInFlight;
}

/** The last probe's result — synchronous, never does I/O (request paths stay free of it). */
export const ollamaStatus = (): OllamaStatus => (ollamaDiscoveryAllowed() ? ollamaState : { available: false, url: ollamaUrl(), model: null });

/** Test hook: forget every probe result (and any in-flight probe). */
export function resetOllama(): void {
  ollamaState = { available: false, url: ollamaUrl(), model: null };
  ollamaCheckedAt = 0;
  ollamaInFlight = null;
}

/** The discovered Ollama as a chain member: keyless (local URLs skip auth), always LAST,
 * so configured providers keep priority and are never delayed by a local box. */
function ollamaProvider(): Provider | null {
  const s = ollamaStatus();
  if (!s.available || !s.model) return null;
  return { id: 'ollama', name: 'Ollama', baseUrl: `${s.url}/v1`, model: s.model, apiKey: 'ollama', enabled: true, source: 'ollama' };
}

/** Background re-discovery for the local server (index.ts). Deployed entries never call this. */
export function startOllamaDiscovery(): void {
  if (!ollamaDiscoveryAllowed()) return;
  setInterval(() => void probeOllama(true), 30_000).unref();
}

// ------------------------------------------------------------------ health

const health = new Map<string, Health>();
const activity: ActivityEntry[] = [];
let lastServedBy: string | null = null;

export function healthOf(id: string): Health {
  let h = health.get(id);
  if (!h) health.set(id, (h = { okCount: 0, failCount: 0, lastOkAt: null, lastErrorAt: null, lastError: null, lastLatencyMs: null, cooldownUntil: null }));
  return h;
}
export const recentActivity = () => activity.slice(-15).reverse();
export const lastServed = () => lastServedBy;

const COOLDOWN: Record<FailKind, number> = {
  auth: 10 * 60_000,
  not_found: 10 * 60_000,
  rate_limit: 30_000,
  quota: 60 * 60_000, // daily/plan quota used up; the provider's own retry delay wins when it gives one
  server: 30_000,
  network: 30_000,
  timeout: 60_000,
  bad_request: 0, // usually the request (e.g. too long for this model), not the provider
  empty: 15_000,
};

class ProviderError extends Error {
  constructor(
    message: string,
    public kind: FailKind,
    public retryAfterMs?: number,
  ) {
    super(message);
  }
}

/** Thrown when every provider failed because of configuration (bad keys / unknown models). Callers stop using AI. */
export class FatalLlmError extends Error {
  constructor(
    message: string,
    public attempts: Attempt[] = [],
  ) {
    super(message);
  }
}
export class AllProvidersFailedError extends Error {
  constructor(
    message: string,
    public attempts: Attempt[],
  ) {
    super(message);
  }
}

// ------------------------------------------------------------------ requests

export interface ChatOpts {
  temperature?: number;
  maxTokens?: number;
  json?: boolean;
  timeoutMs?: number;
  /** 'light' routes to the provider's cheaper lightModel (when set) for mechanical tasks. */
  tier?: 'light';
}

// Light models that a provider rejected (bad name): remembered so we stop trying them and
// quietly use the main model instead — a typo must never park the whole provider.
const badLightModels = new Set<string>();
export const modelFor = (p: Provider, opts: ChatOpts): string => (opts.tier === 'light' && p.lightModel && !badLightModels.has(`${p.baseUrl}|${p.lightModel}`) ? p.lightModel : p.model);

const noJsonMode = new Set<string>(); // providers that rejected response_format

async function callOnce(p: Provider, system: string, user: string, opts: ChatOpts): Promise<string> {
  const body: Record<string, unknown> = {
    model: modelFor(p, opts),
    temperature: opts.temperature ?? 0.4,
    max_tokens: opts.maxTokens ?? 4000,
    messages: [
      { role: 'system', content: system },
      { role: 'user', content: user },
    ],
  };
  const jsonKey = `${p.baseUrl}|${p.model}`;
  if (opts.json && !noJsonMode.has(jsonKey)) body.response_format = { type: 'json_object' };

  for (let pass = 0; pass < 2; pass++) {
    let res: Response;
    try {
      res = await fetch(`${p.baseUrl}/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(p.apiKey ? { Authorization: `Bearer ${p.apiKey}` } : {}), 'HTTP-Referer': 'https://lumen.local', 'X-Title': 'Lumen' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(opts.timeoutMs ?? 120_000),
      });
    } catch (e) {
      const err = e as Error;
      if (err.name === 'TimeoutError' || err.name === 'AbortError') throw new ProviderError(`timed out after ${Math.round((opts.timeoutMs ?? 120_000) / 1000)}s`, 'timeout');
      throw new ProviderError(`couldn't connect (${(err as { cause?: { code?: string } }).cause?.code ?? err.message})`, 'network');
    }
    if (res.ok) {
      const data = (await res.json().catch(() => null)) as { choices?: Array<{ message?: { content?: string } }> } | null;
      const content = data?.choices?.[0]?.message?.content;
      if (!content || !content.trim()) throw new ProviderError('returned an empty reply', 'empty');
      return content;
    }
    const full = (await res.text().catch(() => '')).slice(0, 4000);
    const text = full.slice(0, 400);
    const detail = (() => {
      try {
        const j = JSON.parse(text) as { error?: { message?: string } | string; message?: string };
        return (typeof j.error === 'string' ? j.error : j.error?.message) || j.message || text;
      } catch {
        return text;
      }
    })()
      .replace(/\s+/g, ' ')
      .slice(0, 160);
    if (res.status === 400 && body.response_format && /response_format|json_object|json mode/i.test(text)) {
      noJsonMode.add(jsonKey);
      delete body.response_format;
      continue; // same provider, without JSON mode
    }
    if (res.status === 401 || res.status === 403) throw new ProviderError(`rejected the API key (${res.status})`, 'auth');
    if (res.status === 404) throw new ProviderError(`model or URL not found (404)${detail ? `: ${detail}` : ''}`, 'not_found');
    if (res.status === 429) {
      const ra = Number(res.headers.get('retry-after'));
      const wait = Number.isFinite(ra) && ra > 0 ? ra * 1000 : retryDelayFrom(full);
      const q = quotaInfo(full);
      if (q) throw new ProviderError(`daily free quota used up${q.limit ? ` (${q.limit} requests/day for this model)` : ''}${wait ? ` — resets in ${fmtWait(wait)}` : ''}`, 'quota', wait ?? undefined);
      throw new ProviderError(`rate limited (429)${detail ? `: ${detail}` : ''}`, 'rate_limit', wait ?? undefined);
    }
    if (res.status >= 500) throw new ProviderError(`server error ${res.status}${detail ? `: ${detail}` : ''}`, 'server');
    throw new ProviderError(`error ${res.status}${detail ? `: ${detail}` : ''}`, 'bad_request');
  }
  throw new ProviderError('rejected the request', 'bad_request');
}

/** "Please retry in 20h4m30.9s" / RetryInfo "retryDelay": "72270s" -> ms */
function retryDelayFrom(body: string): number | null {
  const ri = body.match(/"retryDelay"\s*:\s*"(\d+(?:\.\d+)?)s"/);
  if (ri) return Number(ri[1]) * 1000;
  const m = body.match(/retry in ((?:\d+h)?(?:\d+m)?(?:\d+(?:\.\d+)?s)?)/i);
  if (!m || !m[1]) return null;
  const [, h, mi, se] = m[1].match(/(?:(\d+)h)?(?:(\d+)m)?(?:(\d+(?:\.\d+)?)s)?/) ?? [];
  const ms = ((Number(h) || 0) * 3600 + (Number(mi) || 0) * 60 + (Number(se) || 0)) * 1000;
  return ms > 0 ? ms : null;
}
/** A per-day / plan quota (as opposed to a short per-minute burst limit). */
function quotaInfo(body: string): { limit: number | null } | null {
  if (!/PerDay|per day|exceeded your current quota|insufficient_quota|check your plan and billing/i.test(body)) return null;
  if (/PerMinute|per minute/i.test(body) && !/PerDay|per day/i.test(body)) return null;
  const lim = body.match(/limit:\s*(\d+)/) ?? body.match(/"quotaValue"\s*:\s*"(\d+)"/);
  return { limit: lim ? Number(lim[1]) : null };
}
export function fmtWait(ms: number) {
  const m = Math.round(ms / 60_000);
  if (m < 1) return 'under a minute';
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  return m % 60 && h < 10 ? `${h} h ${m % 60} min` : `${h} h`;
}

/** One provider, with a single quick retry for transient server/network errors. */
async function tryProvider(p: Provider, system: string, user: string, opts: ChatOpts): Promise<string> {
  try {
    return await callOnce(p, system, user, opts);
  } catch (e) {
    if (e instanceof ProviderError) {
      // A rejected light model must not park the provider: remember it and retry on the main model.
      if (opts.tier === 'light' && p.lightModel && modelFor(p, opts) === p.lightModel && (e.kind === 'not_found' || e.kind === 'bad_request')) {
        badLightModels.add(`${p.baseUrl}|${p.lightModel}`);
        console.warn(`[llm] light model "${p.lightModel}" rejected by ${p.name} — using "${p.model}" for light tasks instead`);
        return await callOnce(p, system, user, opts);
      }
      if (e.kind === 'server' || e.kind === 'network') {
        await new Promise((r) => setTimeout(r, 800));
        return await callOnce(p, system, user, opts);
      }
    }
    throw e;
  }
}

function orderChain(chain: Provider[]): Provider[] {
  const now = Date.now();
  const ready = chain.filter((p) => !(healthOf(p.id).cooldownUntil! > now));
  const cooling = chain.filter((p) => healthOf(p.id).cooldownUntil! > now);
  return [...ready, ...cooling];
}

export async function chatWithMeta(system: string, user: string, opts: ChatOpts = {}, only?: Provider) {
  const chain = only ? [only] : orderChain(providerChain());
  if (!chain.length) throw new FatalLlmError('AI is not configured');
  const attempts: Attempt[] = [];
  for (const p of chain) {
    const h = healthOf(p.id);
    if (h.quotaUntil && h.quotaUntil > Date.now()) {
      // don't burn time on a provider whose daily quota is known to be used up
      attempts.push({ providerId: p.id, provider: p.name, model: p.model, ok: false, ms: 0, error: `daily free quota used up — resets in ${fmtWait(h.quotaUntil - Date.now())}`, kind: 'quota' });
      continue;
    }
    const t0 = Date.now();
    try {
      const content = await tryProvider(p, system, user, opts);
      const ms = Date.now() - t0;
      Object.assign(h, { okCount: h.okCount + 1, lastOkAt: Date.now(), lastLatencyMs: ms, cooldownUntil: null, quotaUntil: null });
      attempts.push({ providerId: p.id, provider: p.name, model: p.model, ok: true, ms });
      let entry: ActivityEntry | undefined;
      if (!only) {
        lastServedBy = p.id;
        log((entry = { at: Date.now(), ok: true, servedBy: p.name, attempts }));
        if (attempts.length > 1)
          console.warn(
            `[llm] served by fallback "${p.name}" after: ${attempts
              .filter((a) => !a.ok)
              .map((a) => `${a.provider} (${a.error})`)
              .join('; ')}`,
          );
      }
      return { content, provider: p, attempts, entry };
    } catch (e) {
      const ms = Date.now() - t0;
      const pe = e instanceof ProviderError ? e : new ProviderError((e as Error).message, 'network');
      const cool = Math.max(COOLDOWN[pe.kind], pe.retryAfterMs ?? 0);
      Object.assign(h, { failCount: h.failCount + 1, lastErrorAt: Date.now(), lastError: pe.message, cooldownUntil: cool ? Date.now() + cool : h.cooldownUntil });
      if (pe.kind === 'quota') h.quotaUntil = Date.now() + cool;
      attempts.push({ providerId: p.id, provider: p.name, model: p.model, ok: false, ms, error: pe.message, kind: pe.kind });
      console.warn(`[llm] ${p.name} (${p.model}) failed: ${pe.message}${chain.indexOf(p) < chain.length - 1 ? ' — trying next provider' : ''}`);
    }
  }
  if (!only) log({ at: Date.now(), ok: false, servedBy: null, attempts });
  const summary = attempts.map((a) => `${a.provider}: ${a.error}`).join(' · ');
  const allConfig = attempts.every((a) => a.kind === 'auth' || a.kind === 'not_found');
  if (allConfig) throw new FatalLlmError(chain.length > 1 ? `All AI providers failed — ${summary}` : `${attempts[0].provider} ${attempts[0].error}`, attempts);
  throw new AllProvidersFailedError(chain.length > 1 ? `All ${chain.length} AI providers failed — ${summary}` : `${attempts[0].provider} ${attempts[0].error}`, attempts);
}

function log(e: ActivityEntry) {
  activity.push(e);
  if (activity.length > 50) activity.shift();
}

export async function chat(system: string, user: string, opts: ChatOpts = {}): Promise<string> {
  return (await chatWithMeta(system, user, opts)).content;
}

/** Like chatJSON, but also says which provider/model produced the answer. */
export async function chatJSONMeta<T = unknown>(system: string, user: string, opts: ChatOpts = {}): Promise<{ data: T; provider: Provider }> {
  // If a provider answers with unparseable JSON, the providers after it get a chance.
  const first = await chatWithMeta(system, user, { ...opts, json: true });
  try {
    return { data: parseJsonLoose<T>(first.content), provider: first.provider };
  } catch (e) {
    let lastErr: unknown = e;
    const entry = first.entry;
    const markBad = (p: Provider, attempt?: Attempt) => {
      Object.assign(healthOf(p.id), { lastError: 'returned invalid JSON', lastErrorAt: Date.now(), okCount: Math.max(0, healthOf(p.id).okCount - 1), failCount: healthOf(p.id).failCount + 1 });
      if (attempt) Object.assign(attempt, { ok: false, error: 'returned invalid JSON', kind: 'empty' });
      console.warn(`[llm] ${p.name} returned invalid JSON — trying next provider`);
    };
    markBad(first.provider, first.attempts[first.attempts.length - 1]);
    if (entry) Object.assign(entry, { ok: false, servedBy: null });
    const chain = providerChain();
    for (const p of chain.slice(chain.findIndex((x) => x.id === first.provider.id) + 1)) {
      try {
        const r = await chatWithMeta(system, user, { ...opts, json: true }, p);
        const parsed = parseJsonLoose<T>(r.content);
        entry?.attempts.push(...r.attempts);
        if (entry) Object.assign(entry, { ok: true, servedBy: p.name });
        lastServedBy = p.id;
        return { data: parsed, provider: p };
      } catch (err) {
        lastErr = err;
        const bad = err instanceof SyntaxError || (err as Error).message === 'Could not parse AI JSON response';
        if (bad) markBad(p);
        entry?.attempts.push({ providerId: p.id, provider: p.name, model: p.model, ok: false, ms: 0, error: bad ? 'returned invalid JSON' : (err as Error).message });
      }
    }
    throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
  }
}

export async function chatJSON<T = unknown>(system: string, user: string, opts: ChatOpts = {}): Promise<T> {
  return (await chatJSONMeta<T>(system, user, opts)).data;
}

/**
 * House style for formulas, appended to every prompt that produces study text. The app renders it with KaTeX
 * (+ mhchem for chemistry), so maths and equations come out typeset instead of as raw code.
 */
export const MATH_STYLE = [
  'Formulas: write EVERY mathematical expression, variable, unit with exponent, chemical formula and chemical equation as LaTeX inside dollar signs:',
  '$...$ inline (e.g. $E = mc^2$, $x_1$, $\\frac{a}{b}$) or $$...$$ on its own line for an important equation.',
  'For chemistry always use the mhchem command \\ce{} inside the dollars, e.g. $\\ce{NH3 + H2O <=> NH4+ + OH-}$, $\\ce{H2SO4}$, $\\ce{Fe^3+}$, $\\ce{CO2(g)}$.',
  'Never write LaTeX commands outside dollar signs, never use \\( \\) or \\[ \\], and never use a bare $ for money (write "USD 5").',
  'Plain words stay plain: only the formula itself goes inside the dollars.',
].join(' ');
export const MATH_STYLE_JSON = `${MATH_STYLE} Inside JSON strings every backslash must be escaped (write \\\\ce, \\\\frac).`;

/** LaTeX commands whose leading letter is also a JSON escape (\b \f \n \r \t): "\theta" would silently become TAB+"heta". */
const LATEX_WORDS = new Set(
  (
    'text textbf textit textrm textsf texttt textup times theta tau tan tanh to top tilde triangle therefore tfrac tiny ' +
    'frac forall flat frown footnotesize ' +
    'nu neq ne nabla not neg ni notin newline nonumber nmid nexists natural nleq ngeq nless ngtr nparallel ' +
    'right rightarrow rightleftharpoons rightharpoonup rightharpoondown rho rangle rceil rfloor rm rbrace rvert rVert ' +
    'beta bar binom bmod boxed bf big Big bigg Bigg bigl bigr bullet begin bot bowtie backslash bigcup bigcap bigoplus'
  ).split(' '),
);

/**
 * Models often emit LaTeX in JSON with single backslashes. Some of those are invalid JSON escapes (\alpha → parse
 * error) and some are valid but wrong (\times → TAB + "imes"). Double them so the formula survives parsing.
 */
export function fixLatexEscapes(json: string): string {
  let out = '';
  for (let i = 0; i < json.length; i++) {
    const c = json[i];
    if (c !== '\\') {
      out += c;
      continue;
    }
    const next = json[i + 1] ?? '';
    if (next === '\\' || next === '"' || next === '/') {
      out += c + next; // already a proper escape
      i++;
      continue;
    }
    if (next === 'u' && /^[0-9a-fA-F]{4}$/.test(json.slice(i + 2, i + 6))) {
      out += c; // \uXXXX
      continue;
    }
    if ('bfnrt'.includes(next) && next !== '') {
      const word = /^[a-zA-Z]+/.exec(json.slice(i + 1))?.[0] ?? '';
      out += LATEX_WORDS.has(word) ? '\\\\' : c; // "\neq" → LaTeX; "\nThe" → a real newline
      continue;
    }
    out += '\\\\'; // any other backslash is invalid JSON: it must have been meant literally (\alpha, \ce, \(, \{)
  }
  return out;
}

/**
 * Repair JSON that was cut off mid-stream (max_tokens hit, connection dropped). Walks the text
 * tracking string/escape state and the stack of open brackets, remembers the last position where
 * a value was COMPLETE, then truncates there and closes every open bracket. A response holding
 * 24 of 25 questions yields 24 questions instead of a thrown-away reply and a full-price retry.
 * Complete values always survive byte-identical; the element being written when the cut happened
 * may remain as a PARTIAL object (a strict subset of its fields; half-written strings and possibly-
 * truncated numbers are always removed) — downstream normalizers reject such fragments anyway.
 * Returns null when nothing parseable can be rescued.
 */
export function salvageTruncatedJson(s: string): string | null {
  const start = s.indexOf('{');
  if (start < 0) return null;
  const text = s.slice(start);

  // Candidate cut points: end of text, then every comma outside a string, longest first.
  const commas: number[] = [];
  {
    let inStr = false;
    let esc = false;
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (inStr) {
        if (esc) esc = false;
        else if (c === '\\') esc = true;
        else if (c === '"') inStr = false;
      } else if (c === '"') inStr = true;
      else if (c === ',') commas.push(i);
    }
  }

  /** Close every open bracket of a fragment and parse; null unless the result is valid JSON. */
  const tryClose = (fragment: string): string | null => {
    const stack: string[] = [];
    let inStr = false;
    let esc = false;
    for (let i = 0; i < fragment.length; i++) {
      const c = fragment[i];
      if (inStr) {
        if (esc) esc = false;
        else if (c === '\\') esc = true;
        else if (c === '"') inStr = false;
      } else if (c === '"') inStr = true;
      else if (c === '{' || c === '[') stack.push(c);
      else if (c === '}' || c === ']') {
        if (stack.pop() !== (c === '}' ? '{' : '[')) return null; // mismatched: not salvageable
      }
    }
    if (inStr) return null; // never rescue a half-written string
    let frag = fragment.replace(/[\s,]+$/, '');
    if (!/["}\]]$/.test(frag)) {
      // Trailing bare literal (number / true / false / null) may itself be truncated — drop it.
      frag = frag.replace(/[-+.\dEea-z]+$/i, '').replace(/[\s,]+$/, '');
    }
    frag = frag
      .replace(/:\s*$/, '') // a key whose value never arrived…
      .replace(/([,{[])\s*"(?:[^"\\]|\\.)*"\s*$/, '$1') // …drop the dangling key too
      .replace(/[\s,]+$/, '');
    const closers = stack
      .reverse()
      .map((b) => (b === '{' ? '}' : ']'))
      .join('');
    try {
      const parsed = JSON.parse(frag + closers) as unknown;
      return parsed && typeof parsed === 'object' ? frag + closers : null;
    } catch {
      return null;
    }
  };

  for (const cut of [text.length, ...commas.reverse().slice(0, 60)]) {
    const rescued = tryClose(text.slice(0, cut));
    if (rescued) return rescued;
  }
  return null;
}

export function parseJsonLoose<T>(raw: string): T {
  const s = fixLatexEscapes(
    raw
      .trim()
      .replace(/^```(?:json)?\s*/i, '')
      .replace(/```\s*$/, ''),
  );
  try {
    return JSON.parse(s) as T;
  } catch {
    const start = s.indexOf('{');
    const end = s.lastIndexOf('}');
    if (start >= 0 && end > start) {
      try {
        return JSON.parse(s.slice(start, end + 1)) as T;
      } catch {
        /* fall through to salvage */
      }
    }
    const rescued = salvageTruncatedJson(s);
    if (rescued) {
      console.warn('[llm] response was truncated — salvaged the complete part instead of retrying');
      return JSON.parse(rescued) as T;
    }
    throw new Error('Could not parse AI JSON response');
  }
}

/** Test a single provider directly (no fallback). */
export async function testProvider(p: Provider) {
  const t0 = Date.now();
  const { content } = await chatWithMeta('Reply with the single word: ready', 'Are you ready?', { maxTokens: 5, temperature: 0, timeoutMs: 30_000 }, p);
  return { reply: content.trim().slice(0, 40), ms: Date.now() - t0 };
}
