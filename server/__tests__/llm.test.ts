import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AllProvidersFailedError, FatalLlmError, chatJSONMeta, chatWithMeta, healthOf, saveProviders, savedProviders, type Provider } from '../llm.ts';
import { getSetting } from '../db.ts';

let seq = 0;
const makeProvider = (name: string, host: string): Provider => ({
  id: `${name}-${Date.now()}-${seq++}`, // fresh id per test: health is keyed by id
  name,
  baseUrl: `https://${host}/v1`,
  model: 'test-model',
  apiKey: 'sk-test',
  enabled: true,
});

const ok = (content: string) => new Response(JSON.stringify({ choices: [{ message: { content } }] }), { status: 200 });
const err = (status: number, body = '{}', headers: Record<string, string> = {}) => new Response(body, { status, headers });

/** Mock fetch per host; records the order of hosts contacted. */
function mockFetch(handlers: Record<string, () => Response>) {
  const calls: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string | URL) => {
      const host = new URL(String(url)).hostname;
      calls.push(host);
      const h = handlers[host];
      if (!h) throw new Error(`no handler for ${host}`);
      return h();
    }),
  );
  return calls;
}

beforeEach(() => void saveProviders([]));
afterEach(() => vi.unstubAllGlobals());

describe('provider storage', () => {
  it('stores API keys encrypted but returns them decrypted', () => {
    const p = makeProvider('P1', 'p1.example');
    saveProviders([p]);
    const raw = getSetting('llm_providers')!;
    expect(raw).not.toContain('sk-test');
    expect(raw).toContain('enc1:');
    expect(savedProviders()[0].apiKey).toBe('sk-test');
  });

  it('transparently upgrades keys saved as plaintext before encryption existed', async () => {
    const p = makeProvider('P1', 'p1.example');
    const { setSetting } = await import('../db.ts');
    setSetting('llm_providers', JSON.stringify([p])); // simulate an old install
    expect(savedProviders()[0].apiKey).toBe('sk-test'); // read works…
    expect(getSetting('llm_providers')).toContain('enc1:'); // …and re-saved encrypted
  });
});

describe('fallback chain', () => {
  it('falls through a rate-limited provider to the next one', async () => {
    const p1 = makeProvider('P1', 'p1.example');
    const p2 = makeProvider('P2', 'p2.example');
    saveProviders([p1, p2]);
    mockFetch({ 'p1.example': () => err(429, '{}', { 'retry-after': '45' }), 'p2.example': () => ok('answer from P2') });

    const r = await chatWithMeta('system', 'user');
    expect(r.content).toBe('answer from P2');
    expect(r.provider.id).toBe(p2.id);
    expect(r.attempts.map((a) => a.ok)).toEqual([false, true]);
    expect(r.attempts[0].kind).toBe('rate_limit');
    expect(healthOf(p1.id).cooldownUntil).toBeGreaterThan(Date.now());
  });

  it('sends the limited provider to the back of the line on the next request', async () => {
    const p1 = makeProvider('P1', 'p1.example');
    const p2 = makeProvider('P2', 'p2.example');
    saveProviders([p1, p2]);
    const calls = mockFetch({ 'p1.example': () => err(429), 'p2.example': () => ok('hi') });
    await chatWithMeta('s', 'u');
    calls.length = 0;
    await chatWithMeta('s', 'u');
    expect(calls).toEqual(['p2.example']); // p2 first while p1 cools down
  });

  it('treats an empty reply as a failure and moves on', async () => {
    const p1 = makeProvider('P1', 'p1.example');
    const p2 = makeProvider('P2', 'p2.example');
    saveProviders([p1, p2]);
    mockFetch({ 'p1.example': () => ok('   '), 'p2.example': () => ok('real answer') });
    const r = await chatWithMeta('s', 'u');
    expect(r.content).toBe('real answer');
    expect(r.attempts[0].kind).toBe('empty');
  });

  it('throws FatalLlmError when every provider has a config problem (bad keys)', async () => {
    const p1 = makeProvider('P1', 'p1.example');
    const p2 = makeProvider('P2', 'p2.example');
    saveProviders([p1, p2]);
    mockFetch({ 'p1.example': () => err(401), 'p2.example': () => err(403) });
    await expect(chatWithMeta('s', 'u')).rejects.toBeInstanceOf(FatalLlmError);
  });

  it('throws AllProvidersFailedError on mixed transient failures', async () => {
    const p1 = makeProvider('P1', 'p1.example');
    saveProviders([p1]);
    mockFetch({ 'p1.example': () => err(429) });
    await expect(chatWithMeta('s', 'u')).rejects.toBeInstanceOf(AllProvidersFailedError);
  });

  it('rescues invalid JSON by asking the next provider', async () => {
    const p1 = makeProvider('P1', 'p1.example');
    const p2 = makeProvider('P2', 'p2.example');
    saveProviders([p1, p2]);
    mockFetch({ 'p1.example': () => ok('this is not JSON at all'), 'p2.example': () => ok('{"items": [1, 2]}') });
    const r = await chatJSONMeta<{ items: number[] }>('s', 'u');
    expect(r.data.items).toEqual([1, 2]);
    expect(r.provider.id).toBe(p2.id);
  });

  it('skips a provider whose daily quota is known to be used up', async () => {
    const p1 = makeProvider('P1', 'p1.example');
    const p2 = makeProvider('P2', 'p2.example');
    saveProviders([p1, p2]);
    const quotaBody = JSON.stringify({ error: { message: 'You exceeded your current quota: GenerateRequestsPerDayPerProjectPerModel, limit: 50' } });
    const calls = mockFetch({ 'p1.example': () => err(429, quotaBody), 'p2.example': () => ok('ok') });
    await chatWithMeta('s', 'u');
    calls.length = 0;
    await chatWithMeta('s', 'u');
    expect(calls).toEqual(['p2.example']); // p1 not even contacted while its quota is burnt
  });
});
