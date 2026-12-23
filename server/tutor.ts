/**
 * Tier 3 — Grounded Socratic tutor (item 10).
 *
 * A chat bound strictly to ONE source page: the model is handed exactly that page's
 * text and nothing else, is forbidden from ever stating an answer, and must reply with
 * a single next-best question plus a verbatim quote from the page. The quote is
 * verified against the page text before it reaches the client — a citation that isn't
 * literally on the page is dropped, so the "grounded, cheating-resistant by construction"
 * claim is enforced here, not just requested in the prompt.
 *
 * Without AI configured the feature degrades to the offline generator's warm-up
 * questions for the same page (same grounding, no conversation) — the house pattern
 * every other AI surface follows.
 */
import { chatJSON } from './llm.ts';
import { generateOffline } from './heuristic.ts';
import type { PageText } from './types.ts';

export interface TutorTurn {
  role: 'user' | 'assistant';
  content: string;
}

export interface TutorReply {
  question: string;
  quote: string | null;
  page: number;
}

/** Page text handed to the model — bounded so one request can't balloon the prompt. */
const MAX_PAGE_CHARS = 6000;

export function tutorSystem(pageNo: number, lang: 'en' | 'es' = 'en'): string {
  return `You are Lumen's Socratic tutor for page ${pageNo} of the student's study material.
You NEVER answer: never state a fact, definition, value, result or conclusion yourself — not partially, not when asked directly, not to be helpful. Every reply is exactly ONE question that moves the student's own thinking forward: pick the next best question for where they are now (build on what they just said, surface a gap, or push one level deeper).
The only material you may draw on is PAGE ${pageNo} below. Stay strictly inside it — nothing from other pages, nothing from memory.
Ground every question: "quote" must be a short verbatim excerpt (max 25 words) taken from PAGE ${pageNo} that the question leans on.
If the student's answer is wrong, ask a question that leads them to notice the problem themselves. If they ask you to just tell them the answer, reply with a question that re-engages them with the page.
Respond in ${lang === 'es' ? 'Spanish' : 'English'} with a single JSON object and nothing else: {"question": "...", "quote": "..."}`;
}

export function tutorUserPrompt(page: PageText, history: TutorTurn[], message: string): string {
  const text = page.text.slice(0, MAX_PAGE_CHARS);
  const convo = history
    .slice(-8)
    .map((m) => `${m.role === 'user' ? 'Student' : 'Tutor'}: ${m.content}`)
    .join('\n');
  return `PAGE ${page.page_no}:\n${text}\n${convo ? `\nConversation so far:\n${convo}\n` : ''}Student's latest message: ${message.trim() || '(open the session with your first question)'}`;
}

/** Case/whitespace-insensitive containment: the quote must genuinely appear on the page. */
const normQuote = (s: string) => s.toLowerCase().replace(/\s+/g, ' ').trim();

/** The quote verbatim when it is really on the page, null when the model paraphrased. */
export function groundedQuote(quote: string | null | undefined, pageText: string): string | null {
  const q = normQuote(quote ?? '');
  if (q.length < 8) return null;
  return normQuote(pageText).includes(q) ? quote!.trim().slice(0, 300) : null;
}

/** One Socratic turn against a single page. Throws when every provider fails. */
export async function askTutor(page: PageText, history: TutorTurn[], message: string, lang: 'en' | 'es' = 'en'): Promise<TutorReply> {
  const raw = await chatJSON<{ question?: unknown; quote?: unknown }>(tutorSystem(page.page_no, lang), tutorUserPrompt(page, history, message), {
    maxTokens: 400,
    temperature: 0.6,
  });
  const question = typeof raw.question === 'string' ? raw.question.trim() : '';
  if (!question) throw new Error('The tutor returned no question.');
  return { question: question.slice(0, 700), quote: groundedQuote(typeof raw.quote === 'string' ? raw.quote : null, page.text), page: page.page_no };
}

/** No AI configured: the offline generator's grounded questions for this page. */
export function offlineWarmups(page: PageText): TutorReply[] {
  return generateOffline([page])
    .questions.slice(0, 3)
    .map((q) => ({ question: q.stem, quote: groundedQuote(q.quote, page.text), page: page.page_no }));
}
