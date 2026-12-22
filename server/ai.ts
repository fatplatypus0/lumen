import { chat, chatJSON, MATH_STYLE, MATH_STYLE_JSON } from './llm.ts';
import type { GenCard, GenConcept, GenQuestion, GenResult, PageText, FigureHint } from './types.ts';

const SYSTEM = `You are an expert teacher and assessment writer.
You create accurate, unambiguous study material grounded ONLY in the source text the user provides.
You always respond with a single valid JSON object and nothing else.
Output minified JSON on a single line — no indentation, no unnecessary whitespace.
${MATH_STYLE_JSON}`;

/** Bump when generation prompts change in a way that affects output — it invalidates the gen cache. */
export const GEN_PROMPT_VERSION = 5;

export function renderPages(pages: PageText[], maxChars = 14000): string {
  let out = '';
  for (const p of pages) {
    const block = `\n[Page ${p.page_no}]\n${p.text}\n`;
    if (out.length + block.length > maxChars) {
      out += block.slice(0, Math.max(0, maxChars - out.length));
      break;
    }
    out += block;
  }
  return out;
}

export const QUESTION_SPEC = `Each question object:
{
  "type": "mc" | "tf" | "multi" | "short" | "recall",
  "level": 1-5   (1 = recall a fact, 2 = understand/explain, 3 = apply to a scenario, 4 = analyze/compare, 5 = evaluate/multi-step reasoning),
  "concept": "name of the concept it tests (reuse names from concepts)",
  "stem": "the question text",
  "options": ["..."]            (mc: exactly 4 options; multi: 4-5 options; omit for tf/short/recall),
  "answer": 0                  (mc: index of the single correct option; tf: true/false; short: the expected short answer, 1-5 words; recall: a model paragraph of 25-60 words),
  "answers": [0, 2]            (multi only: indexes of ALL correct options, at least 2, not all),
  "accept": ["..."]            (short only: other acceptable answers / spellings),
  "explanation": "1-2 sentences explaining the correct answer (teach the idea; never restate the question)",
  "option_explanations": ["..."] (mc/multi: one short explanation per option saying why it is right or wrong),
  "page": 12                   (the page number where the answer is supported),
  "quote": "a short verbatim quote (max 25 words) from that page that supports the answer"
}
Rules:
- Every answer must be directly supported by the source text. Never invent facts.
- Distractors must be plausible, similar in length and style to the correct option, and clearly wrong for a stated reason.
- No "all of the above"/"none of the above". No trick wording. Do not reveal the answer in the stem.
- Mix types (about 45% mc, 15% tf, 10% multi, 15% short, 15% recall) and spread levels 1-5. Include scenario-style questions at levels 3-5.
- recall asks the student to explain or summarise an idea from memory ("Explain … in your own words"); its answer is a self-contained paragraph grounded in the source, never a phrase.
- Ignore front matter, tables of contents, copyright pages, indexes and reference lists.`;

/** How much material to ask for, scaled to how much source text the chunk actually holds. */
export function chunkTargets(pages: PageText[]) {
  const chars = pages.reduce((n, p) => n + p.text.length, 0);
  const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, Math.round(v)));
  return {
    chars,
    concepts: { lo: 2, hi: clamp(chars / 2500, 6, 12) },
    cards: { lo: clamp(chars / 1800, 4, 14), hi: clamp(chars / 800, 12, 24) },
    questions: { lo: clamp(chars / 900, 8, 20), hi: clamp(chars / 500, 14, 28) },
  };
}

/**
 * Static instructions and the source come first; everything that varies between calls
 * (deck title, known concepts, counts) comes last. Identical prefixes let providers with
 * implicit prompt caching (e.g. Gemini) serve the repeated part from cache.
 */
/** Grounding block for diagrams extracted from the source — attach with "figureId": <id>. */
export function figuresBlock(figures: FigureHint[]): string {
  if (!figures.length) return '';
  return `
FIGURES from this source — when a question or flashcard is about one of these diagrams, add "figureId": <id> (the exact id from this list) to it:
${figures.map((f) => `- id ${f.id} (p.${f.page}): ${f.caption}${f.labels ? ` — readable text: ${f.labels}` : ''}`).join('\n')}`;
}

export function buildChunkPrompt(pages: PageText[], deckTitle: string, knownConcepts: string[], figures: FigureHint[] = []): string {
  const t = chunkTargets(pages);
  return `Create study material grounded ONLY in the source text below. Return JSON:
{
  "concepts": [ { "name": "short concept name", "summary": "1-2 sentence summary", "importance": 1-5, "page": 12 } ],
  "flashcards": [ { "front": "term or question", "back": "concise answer/definition", "concept": "concept name", "page": 12 } ],
  "questions": [ ... ]
}
${QUESTION_SPEC}
If the text has no real study content (e.g. it is a table of contents), return empty arrays.

SOURCE TEXT:
${renderPages(pages, 20000)}

${figuresBlock(figures)}
Deck: "${deckTitle}"
Already known concepts in this deck (reuse these names when relevant): ${
    knownConcepts
      .slice(0, 60)
      .map((c) => c.slice(0, 60))
      .join('; ') || 'none'
  }
For this chunk write ${t.concepts.lo}-${t.concepts.hi} concepts, ${t.cards.lo}-${t.cards.hi} flashcards and ${t.questions.lo}-${t.questions.hi} questions.`;
}

export async function generateFromChunkAI(pages: PageText[], deckTitle: string, knownConcepts: string[], figures: FigureHint[] = []): Promise<GenResult> {
  const { chars } = chunkTargets(pages);
  const raw = await chatJSON<{ concepts?: unknown[]; flashcards?: unknown[]; questions?: unknown[] }>(SYSTEM, buildChunkPrompt(pages, deckTitle, knownConcepts, figures), {
    maxTokens: Math.min(12000, Math.max(6000, 2500 + Math.round(chars / 2))), // larger chunks earn a larger output budget
    temperature: 0.35, // JSON calls want reliability; the variety lives in the spec
  });
  const pageNos = pages.map((p) => p.page_no);
  const figureIds = figures.map((f) => f.id);
  return {
    concepts: (raw.concepts ?? []).map((c) => normalizeConcept(c, pageNos)).filter(Boolean) as GenConcept[],
    cards: (raw.flashcards ?? []).map((c) => normalizeCard(c, pageNos, figureIds)).filter(Boolean) as GenCard[],
    questions: (raw.questions ?? []).map((q) => normalizeQuestion(q, pageNos, figureIds)).filter(Boolean) as GenQuestion[],
  };
}

export async function generateMoreAI(pages: PageText[], focusConcepts: string[], existingStems: string[], level?: number, figures: FigureHint[] = []): Promise<GenQuestion[]> {
  // Static spec + source first, variable focus/avoid-lists last (prompt-cache friendly).
  const user = `Write NEW questions grounded ONLY in the source text below.
Return JSON: { "questions": [ ... ] }
${QUESTION_SPEC}

SOURCE TEXT:
${renderPages(pages)}
${figuresBlock(figures)}

Write 8 NEW questions that focus on these concepts: ${focusConcepts.join('; ') || 'the most important ideas'}.
${level ? `Target difficulty level around ${level}.` : 'Spread difficulty levels 1-5.'}
They must test different facts or angles than these existing questions (do not repeat or rephrase them):
${
  existingStems
    .slice(0, 40)
    .map((s) => `- ${s.split(/\s+/).slice(0, 12).join(' ')}`)
    .join('\n') || '- (none)'
}`;
  const raw = await chatJSON<{ questions?: unknown[] }>(SYSTEM, user, { maxTokens: 5000, temperature: 0.7 });
  const pageNos = pages.map((p) => p.page_no);
  const figureIds = figures.map((f) => f.id);
  return (raw.questions ?? []).map((q) => normalizeQuestion(q, pageNos, figureIds)).filter(Boolean) as GenQuestion[];
}

/**
 * Backfill questions for one Walkthrough page. Unlike chunk generation, the model
 * sees a single page and must return a small, exact count, so coverage can be
 * repaired page by page without attribution drifting to neighbouring pages.
 */
export async function generatePageQuestionsAI(page: PageText, count: number, focusConcepts: string[], existingStems: string[], figures: FigureHint[] = []): Promise<GenQuestion[]> {
  const n = Math.max(1, Math.min(8, Math.round(count) || 1));
  const user = `Write exactly ${n} NEW questions grounded ONLY in the single page below.
Return JSON: { "questions": [ ... ] }
${QUESTION_SPEC}

PAGE ${page.page_no}:
${page.text}
${figuresBlock(figures)}

Focus on these concepts when relevant: ${focusConcepts.join('; ') || 'the most important ideas on this page'}.
Spread difficulty levels sensibly for just ${n} question${n === 1 ? '' : 's'}.
Every question must be supported by this page alone, with a verbatim quote from this page.
They must test different facts or angles than these existing questions (do not repeat or rephrase them):
${
  existingStems
    .slice(0, 40)
    .map((s) => `- ${s.split(/\s+/).slice(0, 12).join(' ')}`)
    .join('\n') || '- (none)'
}`;
  const raw = await chatJSON<{ questions?: unknown[] }>(SYSTEM, user, {
    maxTokens: Math.min(5000, 1500 + n * 700),
    temperature: 0.5,
  });
  const figureIds = figures.map((f) => f.id);
  return (raw.questions ?? [])
    .map((q) => normalizeQuestion(q, [page.page_no], figureIds))
    .filter(Boolean)
    .slice(0, n) as GenQuestion[];
}

export async function generateDocAI(kind: 'guide' | 'summary', title: string, pages: PageText[], instructions: string | undefined, pageOffset: number): Promise<string> {
  const sys = `You are an expert teacher who writes clear, well-structured study material in Markdown. Use only facts from the source text.\n${MATH_STYLE}`;
  const cite = pageOffset
    ? `Cite pages like "(p. N)". IMPORTANT: add ${pageOffset} to the page numbers shown in the source when citing, so citations match the original document.`
    : `Cite pages like "(p. N)" using the page numbers shown in the source.`;
  const task =
    kind === 'guide'
      ? `Write a comprehensive study guide titled "Study Guide: ${title}". Structure:
# title
## Overview (3-5 sentences)
## one section per major topic (### subsections allowed) with concise bullet points, key definitions in **bold**, and worked examples where relevant
## Key terms (a Markdown table: Term | Meaning | Page)
## Common mistakes & misconceptions
## Self-check (6-10 questions), then a separate "Answers" list
${cite}`
      : `Write a concise but complete summary titled "Summary: ${title}". Use short sections with headings and bullet points covering every important idea in order. ${cite}`;
  // Source first: a guide and a summary of the same material share their (large) prompt prefix.
  const user = `SOURCE TEXT:
${renderPages(pages, 48000)}

${task}
${instructions ? `\nStudent's extra instructions (follow them): ${instructions}` : ''}
Be dense: every sentence must carry content — no filler, no padding.
Respond with Markdown only (no code fences).`;
  const md = await chat(sys, user, { maxTokens: 6000, temperature: 0.4, timeoutMs: 180_000 });
  return md
    .replace(/^```(?:markdown|md)?\s*/i, '')
    .replace(/```\s*$/, '')
    .trim();
}

// ---------- post-generation critique (one cheap call per material; raises pool quality) ----------

export interface CritiqueItem {
  id: number;
  stem: string;
  options?: string[];
  answer: unknown;
}

export function buildCritiquePrompt(items: CritiqueItem[]): string {
  return `Review the exam questions below (id | stem | options | correct answer). Flag ONLY questions with a real defect:
- duplicate: tests the same fact with near-identical wording as another listed question
- ambiguous: more than one option is defensibly correct as written
- unanswerable: the stem cannot be answered from the given content (missing context, refers to something not shown)
- giveaway: the stem reveals the answer, or the correct option is obviously longer/more detailed than the distractors
Do NOT flag a question for being easy, hard, or stylistically plain. When unsure, keep it.
Return JSON: { "drop": [ { "id": 12, "reason": "duplicate" | "ambiguous" | "unanswerable" | "giveaway" } ] }. If nothing is defective return { "drop": [] }.

${items.map((q) => `${q.id} | ${q.stem} | ${q.options?.join(' / ') ?? '-'} | ${String(q.answer)}`).join('\n')}`;
}

/** Ask the (light) model which freshly generated questions are defective. Returns ids to drop. */
export async function critiqueAI(items: CritiqueItem[]): Promise<{ id: number; reason: string }[]> {
  const raw = await chatJSON<{ drop?: unknown[] }>('You are a strict exam-question reviewer. Respond with minified JSON only.', buildCritiquePrompt(items), {
    maxTokens: 1500,
    temperature: 0,
    tier: 'light',
  });
  return (Array.isArray(raw.drop) ? raw.drop : [])
    .map((d) => ({ id: Number((d as Record<string, unknown>)?.id), reason: String((d as Record<string, unknown>)?.reason ?? '') }))
    .filter((d) => Number.isInteger(d.id));
}

export async function gradeShortAI(stem: string, reference: string, accept: string[], response: string): Promise<{ correct: boolean; feedback: string }> {
  const user = `Question: ${stem}
Reference answer: ${reference}
Also acceptable: ${accept.join('; ') || 'none'}
Student answer: ${response}

Is the student's answer correct in meaning? Be fair: accept synonyms, minor spelling mistakes, singular/plural and extra correct detail. Reject answers that are vague, wrong or only partially correct on the key idea.
Return JSON: { "correct": true|false, "feedback": "one short sentence for the student" }`;
  const r = await chatJSON<{ correct?: unknown; feedback?: unknown }>('You are a fair, precise grader. Respond with JSON only.', user, { maxTokens: 200, temperature: 0, tier: 'light' });
  return { correct: r.correct === true || r.correct === 'true', feedback: typeof r.feedback === 'string' ? r.feedback : '' };
}

// ---------- normalization / validation ----------

const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
const clampPage = (v: unknown, pageNos: number[]) => {
  const n = typeof v === 'number' ? v : parseInt(String(v), 10);
  if (Number.isFinite(n) && pageNos.includes(n)) return n;
  return pageNos[0];
};

function normalizeConcept(c: unknown, pageNos: number[]): GenConcept | null {
  const o = c as Record<string, unknown>;
  const name = str(o?.name);
  if (!name || name.length > 80) return null;
  const imp = Number(o.importance);
  return { name, summary: str(o.summary), importance: Number.isFinite(imp) ? Math.min(5, Math.max(1, Math.round(imp))) : 3, page: clampPage(o.page, pageNos) };
}

function normalizeCard(c: unknown, pageNos: number[], figureIds?: number[]): GenCard | null {
  const o = c as Record<string, unknown>;
  const front = str(o?.front);
  const back = str(o?.back);
  if (!front || !back) return null;
  const figureId = pickFigureId(o, figureIds);
  return { front, back, concept: str(o.concept) || undefined, page: clampPage(o.page, pageNos), ...(figureId != null ? { figureId } : {}) };
}

/** A model-supplied figureId sticks only when the prompt actually offered that id. */
function pickFigureId(o: Record<string, unknown>, figureIds?: number[]): number | undefined {
  if (!figureIds || o.figureId == null) return undefined;
  const n = Number(o.figureId);
  return Number.isInteger(n) && figureIds.includes(n) ? n : undefined;
}

function shuffleWithIndex<T>(arr: T[]): { items: T[]; map: number[] } {
  const idx = arr.map((_, i) => i);
  for (let i = idx.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [idx[i], idx[j]] = [idx[j], idx[i]];
  }
  // map[oldIndex] = newIndex
  const map: number[] = [];
  idx.forEach((oldI, newI) => (map[oldI] = newI));
  return { items: idx.map((i) => arr[i]), map };
}

export function normalizeQuestion(q: unknown, pageNos: number[], figureIds?: number[]): GenQuestion | null {
  const o = q as Record<string, unknown>;
  if (!o || typeof o !== 'object') return null;
  const type = str(o.type).toLowerCase();
  const stem = str(o.stem);
  const explanation = str(o.explanation);
  if (stem.length < 8) return null;
  const levelN = Number(o.level);
  const figureId = pickFigureId(o, figureIds);
  const base = {
    level: Number.isFinite(levelN) ? Math.min(5, Math.max(1, Math.round(levelN))) : 2,
    concept: str(o.concept) || undefined,
    stem,
    explanation: explanation || 'See the cited source.',
    page: clampPage(o.page, pageNos),
    quote: str(o.quote).slice(0, 400) || undefined,
    ...(figureId != null ? { figureId } : {}),
  };
  const options = Array.isArray(o.options) ? o.options.map((x) => str(x)).filter(Boolean) : [];
  const optExpl = Array.isArray(o.option_explanations) ? o.option_explanations.map((x) => str(x)) : [];

  if (type === 'mc') {
    if (options.length < 3 || options.length > 5 || new Set(options.map((x) => x.toLowerCase())).size !== options.length) return null;
    let answer = typeof o.answer === 'number' ? o.answer : NaN;
    if (typeof o.answer === 'string') {
      const s = o.answer.trim();
      if (/^[A-Ea-e]$/.test(s)) answer = s.toUpperCase().charCodeAt(0) - 65;
      else if (/^\d+$/.test(s)) answer = parseInt(s, 10);
      else answer = options.findIndex((x) => x.toLowerCase() === s.toLowerCase());
    }
    if (!Number.isInteger(answer) || answer < 0 || answer >= options.length) return null;
    if (options.some((x) => /all of the above|none of the above/i.test(x))) return null;
    const { items, map } = shuffleWithIndex(options);
    const exItems = optExpl.length === options.length ? optExpl.reduce<string[]>((acc, e, oldI) => ((acc[map[oldI]] = e), acc), []) : undefined;
    return { ...base, type: 'mc', options: items, answer: map[answer], option_explanations: exItems };
  }
  if (type === 'tf') {
    let answer: boolean | null = null;
    if (typeof o.answer === 'boolean') answer = o.answer;
    else if (typeof o.answer === 'string') answer = /^(true|t|yes)$/i.test(o.answer.trim()) ? true : /^(false|f|no)$/i.test(o.answer.trim()) ? false : null;
    if (answer === null) return null;
    return { ...base, type: 'tf', answer };
  }
  if (type === 'multi') {
    if (options.length < 4 || options.length > 6) return null;
    const answers = Array.isArray(o.answers) ? [...new Set(o.answers.map((x) => Number(x)).filter((x) => Number.isInteger(x) && x >= 0 && x < options.length))] : [];
    if (answers.length < 1 || answers.length >= options.length) return null;
    const { items, map } = shuffleWithIndex(options);
    const exItems = optExpl.length === options.length ? optExpl.reduce<string[]>((acc, e, oldI) => ((acc[map[oldI]] = e), acc), []) : undefined;
    return { ...base, type: 'multi', options: items, answers: answers.map((a) => map[a]).sort((a, b) => a - b), option_explanations: exItems };
  }
  if (type === 'short') {
    const answer = str(o.answer);
    if (!answer || answer.split(/\s+/).length > 8) return null;
    const accept = Array.isArray(o.accept) ? o.accept.map((x) => str(x)).filter(Boolean) : [];
    return { ...base, type: 'short', answer, accept };
  }
  if (type === 'recall') {
    const answer = str(o.answer);
    const words = answer.split(/\s+/).filter(Boolean);
    if (words.length < 8 || words.length > 160) return null; // a paragraph, not a phrase
    return { ...base, type: 'recall', answer };
  }
  return null;
}
