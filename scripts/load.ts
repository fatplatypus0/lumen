/**
 * Load / soak probe for the API: concurrent GETs against a running Lumen, latency
 * percentiles, and a pass/fail budget so CI catches gross performance regressions.
 *
 *   npx tsx scripts/load.ts [--base http://127.0.0.1:3000] [--n 100] [--c 20] [--soak 0] [--budget-scale 1]
 *
 * --soak S runs S seconds of sustained round-robin traffic instead of the fixed burst.
 * Exits 1 when any endpoint's p95 exceeds budget × budget-scale, or when requests error.
 * If LUMEN_PASSWORD is set, logs in first and sends the session cookie.
 */

const args = new Map<string, string>();
for (let i = 2; i < process.argv.length; i++) {
  const a = process.argv[i];
  if (a.startsWith('--')) args.set(a.slice(2), process.argv[i + 1] ?? '1');
}
const BASE = (args.get('base') ?? 'http://127.0.0.1:3000').replace(/\/$/, '');
const N = Number(args.get('n') ?? 100);
const C = Number(args.get('c') ?? 20);
const SOAK = Number(args.get('soak') ?? 0);
const SCALE = Number(args.get('budget-scale') ?? 1);

/** p95 budgets in ms for a local/dev-grade machine (CI multiplies via --budget-scale). */
const BUDGETS: { path: (deck: number) => string; name: string; p95: number }[] = [
  { name: 'GET /api/session', path: () => '/api/session', p95: 100 },
  { name: 'GET /api/decks', path: () => '/api/decks', p95: 150 },
  { name: 'GET /api/today', path: () => '/api/today', p95: 250 },
  { name: 'GET /api/decks/:id', path: (d) => `/api/decks/${d}`, p95: 150 },
];

let cookie = '';
async function login(): Promise<void> {
  const pw = process.env.LUMEN_PASSWORD;
  if (!pw) return;
  const res = await fetch(`${BASE}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password: pw }) });
  if (!res.ok) throw new Error(`login failed: ${res.status}`);
  const sc = res.headers.get('set-cookie');
  if (sc) cookie = sc.split(';')[0];
}

async function waitReady(): Promise<void> {
  const until = Date.now() + 60_000;
  for (;;) {
    try {
      const res = await fetch(`${BASE}/api/session`, { headers: cookie ? { cookie } : {} });
      if (res.ok) return;
    } catch {
      /* not up yet */
    }
    if (Date.now() > until) throw new Error(`server not ready at ${BASE}`);
    await new Promise((r) => setTimeout(r, 400));
  }
}

async function once(path: string): Promise<number> {
  const t0 = process.hrtime.bigint();
  const res = await fetch(`${BASE}${path}`, { headers: cookie ? { cookie } : {} });
  await res.arrayBuffer();
  const ms = Number(process.hrtime.bigint() - t0) / 1e6;
  if (!res.ok) throw new Error(`${path} → ${res.status}`);
  return ms;
}

/** Run `total` requests over `path` with `concurrency` in flight. */
async function burst(path: string, total: number, concurrency: number): Promise<{ ms: number[]; errors: number }> {
  const ms: number[] = [];
  let errors = 0;
  let next = 0;
  const worker = async () => {
    for (;;) {
      const i = next++;
      if (i >= total) return;
      try {
        ms.push(await once(path));
      } catch {
        errors++;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, total) }, worker));
  return { ms, errors };
}

function pct(sorted: number[], p: number): number {
  if (!sorted.length) return 0;
  return sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))];
}

const fmt = (n: number) => n.toFixed(1).padStart(7);

async function main(): Promise<void> {
  await waitReady();
  await login();

  const decks = (await (await fetch(`${BASE}/api/decks`, { headers: cookie ? { cookie } : {} })).json()) as { id: number }[];
  const deck = decks[0]?.id ?? 1;
  const endpoints = BUDGETS.map((b) => ({ name: b.name, path: b.path(deck), p95: b.p95 }));

  let failed = false;

  if (SOAK > 0) {
    console.log(`soak: ${SOAK}s round-robin over ${endpoints.length} endpoints, concurrency ${C} — ${BASE}`);
    const deadline = Date.now() + SOAK * 1000;
    const all = new Map<string, { ms: number[]; errors: number }>(endpoints.map((e) => [e.path, { ms: [], errors: 0 }]));
    let inFlight = 0;
    let i = 0;
    await new Promise<void>((resolve) => {
      const tick = () => {
        while (inFlight < C && Date.now() < deadline) {
          const e = endpoints[i++ % endpoints.length];
          inFlight++;
          once(e.path)
            .then((ms) => all.get(e.path)!.ms.push(ms))
            .catch(() => all.get(e.path)!.errors++)
            .finally(() => {
              inFlight--;
              if (Date.now() >= deadline && inFlight === 0) resolve();
            });
        }
        if (Date.now() >= deadline && inFlight === 0) resolve();
        else setTimeout(tick, 5);
      };
      tick();
    });
    for (const e of endpoints) {
      const { ms, errors } = all.get(e.path)!;
      const s = [...ms].sort((a, b) => a - b);
      console.log(`${e.name.padEnd(24)} n=${String(ms.length).padStart(5)}  p50=${fmt(pct(s, 50))}ms  p95=${fmt(pct(s, 95))}ms  max=${fmt(s.at(-1) ?? 0)}ms  err=${errors}`);
      if (errors > 0 || pct(s, 95) > e.p95 * SCALE) failed = true;
    }
  } else {
    console.log(`burst: ${N} requests/endpoint, concurrency ${C} — ${BASE}  (budgets ×${SCALE})`);
    // warmup
    for (const e of endpoints) await burst(e.path, 5, C);
    for (const e of endpoints) {
      const { ms, errors } = await burst(e.path, N, C);
      const s = [...ms].sort((a, b) => a - b);
      const p50 = pct(s, 50);
      const p95 = pct(s, 95);
      const max = s.at(-1) ?? 0;
      const budget = e.p95 * SCALE;
      const ok = errors === 0 && p95 <= budget;
      if (!ok) failed = true;
      console.log(`${e.name.padEnd(24)} n=${String(ms.length).padStart(5)}  p50=${fmt(p50)}ms  p95=${fmt(p95)}ms  max=${fmt(max)}ms  err=${errors}  budget=${budget}ms  ${ok ? 'OK' : 'FAIL'}`);
    }
  }

  if (failed) {
    console.error('\nload budget FAILED');
    process.exit(1);
  }
  console.log('\nload budget passed');
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
