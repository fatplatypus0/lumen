import { expect, test, type Page, type APIRequestContext } from '@playwright/test';
import type { AddressInfo } from 'node:net';
import { createServer, type Server } from 'node:http';
import { trackErrors } from './helpers';

/**
 * Tier 3 (items 10 + 11): the page tutor and the Today battle plan, driven end to end
 * against a mock OpenAI-compatible server on an ephemeral port — the real chain, real
 * prompts, real grounding check, zero external calls. A third test pulls the provider
 * out and asserts both features degrade the honest way (warm-ups / no card).
 */

interface MockState {
  server: Server;
  port: number;
  calls: number;
}

const TUTOR_Q = 'What does the page say happens to water in osmosis?';
const PLAN_LINES = ['Mon: 30 min on Biology reviews, then fix 2 mistakes.', 'Tue: 20 min on practice, weakest concept first.'];

/** Quote must be verbatim on the real page (the server strips anything else) — pull it from the prompt. */
function groundedQuoteFrom(systemPlusUser: string): string {
  const m = /PAGE \d+:\n([\s\S]{0,300})/.exec(systemPlusUser);
  const words = (m?.[1] ?? 'Osmosis is the diffusion').trim().split(/\s+/).slice(0, 6).join(' ');
  return words;
}

async function startMockLlm(): Promise<MockState> {
  const state = { server: null as unknown as Server, port: 0, calls: 0 };
  state.server = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      state.calls += 1;
      res.setHeader('content-type', 'application/json');
      let content = '';
      try {
        const parsed = JSON.parse(body) as { messages?: Array<{ content?: string }> };
        const system = parsed.messages?.[0]?.content ?? '';
        const user = parsed.messages?.[1]?.content ?? '';
        if (system.includes('Socratic tutor')) content = JSON.stringify({ question: TUTOR_Q, quote: groundedQuoteFrom(`${system}\n${user}`) });
        else content = PLAN_LINES.join('\n'); // battle plan
      } catch {
        content = '{}';
      }
      res.end(JSON.stringify({ choices: [{ message: { content } }] }));
    });
  });
  await new Promise<void>((r) => state.server.listen(0, '127.0.0.1', r));
  state.port = (state.server.address() as AddressInfo).port;
  return state;
}

const putProviders = async (request: APIRequestContext, providers: unknown[]) => {
  const r = await request.put('/api/settings', { data: { providers } });
  expect(r.ok(), await r.text()).toBeTruthy();
};

let mock: MockState;
let materialId = 0;
let pageNo = 1;
let expectedQuote = '';

test.beforeAll(async ({ request }) => {
  mock = await startMockLlm();
  await putProviders(request, [{ name: 'Mock', base_url: `http://127.0.0.1:${mock.port}/v1`, model: 'mock-1', api_key: 'k', enabled: true }]);
  // The seeded demo deck ships a ready text material with extracted pages — the tutor's home.
  const deck = (await (await request.get('/api/decks/1')).json()) as { materials: Array<{ id: number; kind: string; status: string }> };
  const mat = deck.materials.find((m) => m.kind === 'text' && m.status === 'ready');
  expect(mat, 'demo deck has a ready text material').toBeTruthy();
  materialId = mat!.id;
  const pages = (await (await request.get(`/api/materials/${materialId}/pages`)).json()) as { pages: Array<{ page_no: number; text: string }> };
  expect(pages.pages.length, 'material has pages').toBeGreaterThan(0);
  pageNo = pages.pages[0].page_no;
  // exactly what the mock will quote back (first six words of the real page)
  expectedQuote = pages.pages[0].text.trim().split(/\s+/).slice(0, 6).join(' ');
});

test.afterAll(async ({ request }) => {
  await request.put('/api/settings', { data: { providers: [] } }).catch(() => {});
  await new Promise((r) => mock?.server.close(r));
});

test('page tutor: grounded question, send a turn, citation shown', async ({ page }) => {
  const { errors } = trackErrors(page);
  await page.goto(`/deck/1/sources/${materialId}`);
  await page.getByRole('button', { name: 'Tutor', exact: true }).click();

  const panel = page.locator('aside[aria-label="Page tutor"]');
  await expect(panel).toBeVisible();
  // the opening question arrives automatically
  await expect(panel.getByText(TUTOR_Q).first()).toBeVisible({ timeout: 15_000 });
  // verified citation: page badge + the verbatim quote the mock pulled from the prompt
  await expect(panel.getByText(`p. ${pageNo}`, { exact: true }).first()).toBeVisible();
  await expect(panel.getByText(expectedQuote).first()).toBeVisible(); // verbatim quote, verified server-side

  // one full turn
  await panel.getByPlaceholder('Ask about this page…').fill('Water moves across the membrane?');
  await panel.getByRole('button', { name: 'Send' }).click();
  await expect(panel.getByText('Water moves across the membrane?')).toBeVisible();
  await expect(panel.getByText(TUTOR_Q)).toHaveCount(2); // the model's next question

  expect(mock.calls).toBeGreaterThanOrEqual(2);
  expect(errors).toEqual([]);
});

test('battle plan: renders the AI lines on Today and regenerates on demand', async ({ page }) => {
  const { errors } = trackErrors(page);
  await page.goto('/');
  await expect(page.getByText('Battle plan')).toBeVisible({ timeout: 15_000 });
  await expect(page.getByText(PLAN_LINES[0])).toBeVisible();

  await page.getByRole('button', { name: 'Regenerate plan' }).click();
  await expect(page.getByText(PLAN_LINES[0])).toBeVisible();

  expect(errors).toEqual([]);
});

test('without AI: tutor falls back to offline warm-ups, Today shows no plan card', async ({ page }) => {
  const { errors } = trackErrors(page);
  await putProviders(page.request as unknown as APIRequestContext, []);

  await page.goto('/');
  await expect(page.getByText('Battle plan')).toHaveCount(0);

  await page.goto(`/deck/1/sources/${materialId}`);
  await page.getByRole('button', { name: 'Tutor', exact: true }).click();
  const panel = page.locator('aside[aria-label="Page tutor"]');
  await expect(panel.getByText(/warm-up questions from this page/)).toBeVisible({ timeout: 15_000 });

  expect(errors).toEqual([]);
});
