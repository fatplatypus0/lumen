/**
 * Tier 3 item 12 — Ollama as a named provider, with a hard wall around deployments:
 * discovery must never run (and never change the chain) on a Vercel/cloud-DB instance.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { aiEnabled, ollamaDiscoveryAllowed, ollamaStatus, probeOllama, providerChain, resetOllama, saveProviders, type Provider } from '../llm.ts';

const cloud: Provider = { id: 'cloud-1', name: 'Cloud', baseUrl: 'https://api.example.com/v1', model: 'big', apiKey: 'sk-x', enabled: true };

const okModels = (ids: string[]) => new Response(JSON.stringify({ data: ids.map((id) => ({ id })) }), { status: 200 });

beforeEach(() => {
  saveProviders([]);
  resetOllama();
  vi.stubEnv('VERCEL', '');
  vi.stubEnv('TURSO_DATABASE_URL', '');
  vi.stubEnv('LUMEN_OLLAMA_URL', '');
  vi.stubEnv('LUMEN_OLLAMA_MODEL', '');
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('ollamaDiscoveryAllowed', () => {
  it('allows a plain local run and an explicit LUMEN_OLLAMA_URL, blocks deployed hosts', () => {
    expect(ollamaDiscoveryAllowed({})).toBe(true);
    expect(ollamaDiscoveryAllowed({ LUMEN_OLLAMA_URL: 'http://127.0.0.1:11434' })).toBe(true);
    expect(ollamaDiscoveryAllowed({ VERCEL: '1' })).toBe(false);
    expect(ollamaDiscoveryAllowed({ TURSO_DATABASE_URL: 'libsql://x.turso.io' })).toBe(false);
    // explicit kill-switch wins over everything (the e2e suite uses it to stay hermetic)
    expect(ollamaDiscoveryAllowed({ LUMEN_OLLAMA_URL: 'off' })).toBe(false);
    // owner intent wins even on a cloud host
    expect(ollamaDiscoveryAllowed({ VERCEL: '1', LUMEN_OLLAMA_URL: 'http://127.0.0.1:11434' })).toBe(true);
  });
});

describe('discovery and the chain', () => {
  it('probes /v1/models, names itself Ollama and joins the chain last (or alone)', async () => {
    const fetchSpy = vi.fn(async () => okModels(['llama3.2:3b']));
    vi.stubGlobal('fetch', fetchSpy);

    const s = await probeOllama(true);
    expect(s).toEqual({ available: true, url: 'http://127.0.0.1:11434', model: 'llama3.2:3b' });
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    // nothing else configured → Ollama alone, and AI is on
    let chain = providerChain();
    expect(chain.map((p) => p.name)).toEqual(['Ollama']);
    expect(chain[0].source).toBe('ollama');
    expect(chain[0].baseUrl).toBe('http://127.0.0.1:11434/v1');
    expect(aiEnabled()).toBe(true);

    // a configured provider keeps priority; Ollama is the fallback, never in front
    saveProviders([cloud]);
    chain = providerChain();
    expect(chain.map((p) => p.name)).toEqual(['Cloud', 'Ollama']);
  });

  it('prefers LUMEN_OLLAMA_MODEL when it is one of the served models', async () => {
    vi.stubEnv('LUMEN_OLLAMA_MODEL', 'qwen2.5');
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => okModels(['llama3.2:3b', 'qwen2.5'])),
    );
    const s = await probeOllama(true);
    expect(s.model).toBe('qwen2.5');
  });

  it('stays out of the chain when nothing is listening', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new Error('ECONNREFUSED');
      }),
    );
    const s = await probeOllama(true);
    expect(s.available).toBe(false);
    expect(providerChain()).toEqual([]);
    expect(aiEnabled()).toBe(false);
    saveProviders([cloud]);
    expect(providerChain().map((p) => p.name)).toEqual(['Cloud']); // untouched
  });

  it('serves the cached probe inside the TTL instead of re-fetching', async () => {
    const fetchSpy = vi.fn(async () => okModels(['llama3.2']));
    vi.stubGlobal('fetch', fetchSpy);
    await probeOllama(true);
    await probeOllama();
    await probeOllama();
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });
});

describe('deployed instances', () => {
  it('never probes and never joins the chain once VERCEL is set', async () => {
    // discovered while running locally…
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => okModels(['llama3.2'])),
    );
    expect((await probeOllama(true)).available).toBe(true);
    expect(providerChain().map((p) => p.name)).toEqual(['Ollama']);

    // …then the same process is a deployed host: zero effect, zero fetches.
    vi.stubEnv('VERCEL', '1');
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    const s = await probeOllama(true);
    expect(s.available).toBe(false);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(ollamaStatus().available).toBe(false);
    expect(providerChain()).toEqual([]);
    expect(aiEnabled()).toBe(false);

    saveProviders([cloud]);
    expect(providerChain().map((p) => p.name)).toEqual(['Cloud']); // byte-for-bit the old chain
  });

  it('a cloud database (Turso) also walls discovery off', async () => {
    vi.stubEnv('TURSO_DATABASE_URL', 'libsql://lumen.aws-eu-west-1.turso.io');
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    await probeOllama(true);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(providerChain()).toEqual([]);
  });
});
