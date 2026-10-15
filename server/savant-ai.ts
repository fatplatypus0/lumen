/**
 * Savant Mode — AI prompts. Every function here may throw. When an AI provider is configured, Savant does NOT
 * silently fall back to the offline generator: callers surface the error (see aiFailMessage) so the student knows.
 */
import { AllProvidersFailedError, chat, chatJSONMeta, FatalLlmError, MATH_STYLE, MATH_STYLE_JSON, type Provider } from './llm.ts';
import { normalizeQuestion, QUESTION_SPEC, renderPages } from './ai.ts';
import type { GenQuestion, PageText } from './types.ts';

const SYSTEM = `You are an expert teacher and learning designer.
You teach ONLY from the source text the user provides, accurately and clearly, for a student meeting the topic for the first time.
You always respond with a single valid JSON object and nothing else.
${MATH_STYLE_JSON}`;

const s = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
const n = (v: unknown, lo: number, hi: number, d: number) => {
  const x = typeof v === 'number' ? v : parseInt(String(v), 10);
  return Number.isFinite(x) ? Math.min(hi, Math.max(lo, Math.round(x))) : d;
};

// ---------------------------------------------------------------- reliability helpers
const TRANSIENT = new Set(['server', 'timeout', 'network', 'empty', 'rate_limit']);
const isParseError = (e: unknown) => e instanceof SyntaxError || (e instanceof Error && /parse AI JSON|incomplete/i.test(e.message));

/** Retry transient failures (overloaded model, timeouts, malformed JSON) with backoff. Quota / key errors fail fast. */
export async function withRetry<T>(label: string, fn: () => Promise<T>, waits = [4000, 12000]): Promise<T> {
  for (let i = 0; ; i++) {
    try {
      return await fn();
    } catch (e) {
      const transient = isParseError(e) || (e instanceof AllProvidersFailedError && e.attempts.some((a) => !a.ok && TRANSIENT.has(a.kind ?? '')));
      if (!transient || i >= waits.length) throw e;
      console.warn(`[savant] ${label} failed (${e instanceof Error ? e.message.slice(0, 120) : e}); retrying in ${waits[i] / 1000}s`);
      await new Promise((r) => setTimeout(r, waits[i]));
    }
  }
}

/** A message a student can act on, e.g. "Gemini (gemini-3.5-flash): daily free quota used up … — resets in 20 h". */
export function aiFailMessage(e: unknown): string {
  if (e instanceof AllProvidersFailedError || e instanceof FatalLlmError) {
    const lines = e.attempts.filter((a) => !a.ok).map((a) => `${a.provider} (${a.model}): ${a.error}`);
    const uniq = [...new Set(lines)];
    const quota = e.attempts.some((a) => a.kind === 'quota');
    return `${uniq.join(' · ') || e.message}.${quota ? ' Add another model or provider in Settings → AI (e.g. a Flash-Lite model, which has a much larger free allowance), or try again after the reset.' : ''}`;
  }
  if (isParseError(e)) return 'The AI kept returning an incomplete answer for this subtopic.';
  return e instanceof Error ? e.message : String(e);
}

export const modelName = (p: Provider) => `${p.name} · ${p.model}`;

// ---------------------------------------------------------------- outline
export interface OutlineTopic {
  title: string;
  first_words: string;
  page_from: number;
  page_to: number;
}

export async function outlineAI(chapterTitle: string, pages: PageText[]): Promise<{ title: string; topics: OutlineTopic[] }> {
  const pageNos = pages.map((p) => p.page_no);
  const lo = Math.min(...pageNos);
  const hi = Math.max(...pageNos);
  const user = `CHAPTER FILE: "${chapterTitle}" (pages ${lo}-${hi})
SOURCE TEXT:
${renderPages(pages, 60000)}

Split this chapter into its natural SUBTOPICS, in reading order, so a student can learn and be tested on one subtopic at a time.
Return JSON:
{
  "title": "short chapter title",
  "subtopics": [
    { "title": "subtopic title (use the document's own heading when it has one)",
      "first_words": "the exact first 5-8 words where this subtopic starts in the source (usually its heading), copied verbatim",
      "page_from": ${lo}, "page_to": ${lo} }
  ]
}
Rules:
- 2 to 12 subtopics. Each should be one coherent idea of roughly 150-1500 words. Merge tiny fragments into a neighbour; split very long sections at their sub-headings.
- Skip front matter, tables of contents, learning objectives lists, end-of-chapter exercises, reference lists and indexes.
- Together the subtopics must cover all real teaching content, without overlap, in order.`;
  const { data: raw } = await chatJSONMeta<{ title?: unknown; subtopics?: unknown[] }>(SYSTEM, user, { maxTokens: 8000, temperature: 0.2, timeoutMs: 150_000 });
  const topics = (Array.isArray(raw.subtopics) ? raw.subtopics : [])
    .map((t) => {
      const o = (t ?? {}) as Record<string, unknown>;
      const from = n(o.page_from, lo, hi, lo);
      return { title: s(o.title).slice(0, 120), first_words: s(o.first_words).slice(0, 200), page_from: from, page_to: Math.max(from, n(o.page_to, lo, hi, from)) };
    })
    .filter((t) => t.title);
  if (!topics.length) throw new Error('AI outline was empty');
  return { title: s(raw.title).slice(0, 120) || chapterTitle, topics };
}

// ---------------------------------------------------------------- lesson + points
export interface Lesson {
  hook: string;
  key_terms: { term: string; meaning: string }[];
  sections: { heading: string; body: string; why?: string; page?: number }[];
  example: { title: string; body: string } | null;
  mistakes: string[];
}
export interface PrepPoint {
  label: string;
  text: string;
  importance: number;
  page?: number;
  front: string;
  back: string;
}
export interface LessonResult {
  points: PrepPoint[];
  lesson: Lesson;
  summary: string[];
  model: string;
}

export async function lessonAI(
  ctx: { chapter: string; title: string; index: number; total: number; before: string[]; after: string[] },
  pages: PageText[],
  targetPoints: number,
): Promise<LessonResult> {
  const pageNos = pages.map((p) => p.page_no);
  const user = `CHAPTER: "${ctx.chapter}"
SUBTOPIC ${ctx.index + 1} of ${ctx.total}: "${ctx.title}"
Earlier subtopics (already learned; you may refer back briefly): ${ctx.before.join('; ') || 'none'}
Later subtopics (do NOT teach these yet): ${ctx.after.join('; ') || 'none'}

SOURCE TEXT (this subtopic only):
${renderPages(pages, 40000)}

Design a COMPLETE lesson for this subtopic. The student will rely on it instead of the textbook, so NOTHING in the source may be left out.
Work in this order and return JSON with the keys in this order:
{
  "inventory": [ "every distinct piece of teachable content in the source, in order, one short item each: each definition, law or rule, equation or reaction (written out), named example (substance, case, person, date, value), property, cause and effect, comparison, condition, limitation or exception" ],
  "lesson": {
    "hook": "1-2 sentences: what question this subtopic answers / why it matters",
    "key_terms": [ { "term": "...", "meaning": "plain-language meaning, max 25 words" } ],
    "sections": [ { "heading": "a descriptive heading for the idea taught (never just the name of one example)", "body": "Markdown, 60-220 words, **bold** each key term on first use, short sentences; write equations and reactions out in full", "why": "one why/how question that makes the student explain the idea in their own words", "page": ${pageNos[0]} } ],
    "example": { "title": "...", "body": "Markdown: a concrete worked example or scenario applying the idea, step by step" },
    "mistakes": [ "a common misconception -> the correction" ]
  },
  "summary": [ "the COMPLETE summary, one self-contained line per fact" ],
  "points": [
    { "label": "2-5 word name", "text": "one testable learning point as a complete, specific sentence", "importance": 1-3,
      "page": ${pageNos[0]}, "front": "flashcard prompt", "back": "flashcard answer (short)" }
  ]
}
Rules:
- The lesson sections, taken together, must teach EVERY inventory item, in a logical teaching order (definitions before examples, the main idea before its limitations). Use as many sections as the content needs (usually 2-8).
- The summary must cover EVERY inventory item (closely related items may share a line). Each line must contain the actual content (the definition, the equation, the example, the number), not just a topic name. It is not a list of examples: the central definitions and ideas come first. Usually 8-25 lines.
- About ${targetPoints} points (between ${Math.max(3, targetPoints - 2)} and ${Math.min(15, targetPoints + 2)}). Points must together cover everything important in the source, not overlap, and each be checkable with a question. importance 3 = core idea (definitions, laws, central concepts); importance 1 = a minor detail.
- 2-12 key terms, 0-4 mistakes. "example" may be null if the content has no sensible example.
- Use ONLY facts from the source. Never invent numbers, names or claims. Ignore exercises and review questions. Write for a motivated student; be clear, not chatty.`;
  const { data: raw, provider } = await chatJSONMeta<{ inventory?: unknown[]; points?: unknown[]; lesson?: Record<string, unknown>; summary?: unknown[] }>(SYSTEM, user, {
    maxTokens: 20000,
    temperature: 0.3,
    timeoutMs: 180_000,
  });
  const clampPage = (v: unknown) => {
    const x = n(v, -1e9, 1e9, pageNos[0]);
    return pageNos.includes(x) ? x : pageNos[0];
  };
  const points = (Array.isArray(raw.points) ? raw.points : [])
    .map((p) => {
      const o = (p ?? {}) as Record<string, unknown>;
      const text = s(o.text);
      return {
        label: (s(o.label) || text.split(/\s+/).slice(0, 4).join(' ')).slice(0, 60),
        text,
        importance: n(o.importance, 1, 3, 2),
        page: clampPage(o.page),
        front: s(o.front) || s(o.label),
        back: s(o.back) || text,
      };
    })
    .filter((p) => p.text.length > 8)
    .slice(0, 15);
  const L = (raw.lesson ?? {}) as Record<string, unknown>;
  const ex = (L.example ?? null) as Record<string, unknown> | null;
  const lesson: Lesson = {
    hook: s(L.hook),
    key_terms: (Array.isArray(L.key_terms) ? L.key_terms : [])
      .map((k) => ({ term: s((k as Record<string, unknown>)?.term), meaning: s((k as Record<string, unknown>)?.meaning) }))
      .filter((k) => k.term && k.meaning)
      .slice(0, 12),
    sections: (Array.isArray(L.sections) ? L.sections : [])
      .map((x) => {
        const o = (x ?? {}) as Record<string, unknown>;
        return { heading: s(o.heading), body: s(o.body), why: s(o.why) || undefined, page: clampPage(o.page) };
      })
      .filter((x) => x.body.length > 20)
      .slice(0, 10),
    example: ex && s(ex.body) ? { title: s(ex.title) || 'Worked example', body: s(ex.body) } : null,
    mistakes: (Array.isArray(L.mistakes) ? L.mistakes : []).map(s).filter(Boolean).slice(0, 4),
  };
  const summary = (Array.isArray(raw.summary) ? raw.summary : []).map(s).filter(Boolean).slice(0, 40);
  if (points.length < 2 || !lesson.sections.length || summary.length < 2) throw new Error('AI lesson was incomplete');
  // Safety net: any inventory item whose key words appear nowhere in the summary is added to it, so nothing is lost.
  const inventory = (Array.isArray(raw.inventory) ? raw.inventory : []).map(s).filter(Boolean);
  const sumText = summary.join(' ').toLowerCase();
  for (const item of inventory) if (!covered(item, sumText)) summary.push(item);
  return { points, lesson, summary, model: modelName(provider) };
}

/** Do most of an item's distinctive words (formulas, numbers, names, long words) appear in the text? */
function covered(item: string, text: string): boolean {
  const toks = [...new Set((item.match(/[A-Za-z0-9+\-()]+/g) ?? []).filter((w) => /\d|[A-Z].*[A-Z0-9]|^[A-Z][a-z]{3,}/.test(w) || w.length >= 7).map((w) => w.toLowerCase()))];
  if (toks.length === 0) return true;
  const hit = toks.filter((w) => text.includes(w)).length;
  return hit / toks.length >= 0.5;
}

// ---------------------------------------------------------------- question variants per point
export async function variantsAI(
  pages: PageText[],
  points: { n: number; text: string }[],
  perPoint: number,
  avoidStems: string[] = [],
): Promise<(GenQuestion & { point: number })[]> {
  const pageNos = pages.map((p) => p.page_no);
  const user = `SOURCE TEXT:
${renderPages(pages, 40000)}

LEARNING POINTS:
${points.map((p) => `${p.n}. ${p.text}`).join('\n')}

For EACH learning point write ${perPoint} different questions that each test that point on its own (so a student who gets all of them right has clearly learned it).
Vary them: ${perPoint >= 3 ? 'one recall question (short answer or multiple choice, level 1-2), one understanding question (mc or tf, level 2-3), and one apply-it question (scenario mc or multi, level 3-4)' : 'use different question types and angles'}. Never write two questions with the same stem or same answer wording.
${avoidStems.length ? `Do not repeat or rephrase these existing questions:\n${avoidStems.slice(0, 30).map((x) => `- ${x}`).join('\n')}\n` : ''}
Return JSON: { "questions": [ { "point": 1, ...question fields } ] }
${QUESTION_SPEC}
Additional rule: "point" is the number of the learning point the question tests.`;
  const { data: raw } = await chatJSONMeta<{ questions?: unknown[] }>(SYSTEM, user, { maxTokens: 24000, temperature: 0.5, timeoutMs: 180_000 });
  const valid = new Set(points.map((p) => p.n));
  const out: (GenQuestion & { point: number })[] = [];
  for (const q of Array.isArray(raw.questions) ? raw.questions : []) {
    const pt = n((q as Record<string, unknown>)?.point, -1, 999, -1);
    if (!valid.has(pt)) continue;
    const nq = normalizeQuestion(q, pageNos);
    if (nq) out.push({ ...nq, point: pt });
  }
  return out;
}

// ---------------------------------------------------------------- re-teach (corrective that differs from the lesson)
export async function reteachAI(point: string, pages: PageText[], wrong: { stem: string; answer: string; correct: string }[]): Promise<string> {
  const user = `SOURCE TEXT:
${renderPages(pages, 9000)}

A student keeps missing this learning point: "${point}"
Their recent wrong answers:
${wrong.map((w) => `- Q: ${w.stem}\n  They answered: ${w.answer || '(no answer)'}\n  Correct: ${w.correct}`).join('\n') || '- (none recorded)'}

Re-teach this one point in a DIFFERENT way from a textbook explanation:
1. Start with a one-sentence plain statement of the point.
2. Give an analogy or concrete everyday example.
3. Name the likely confusion behind their wrong answer(s) and contrast it with the correct idea.
4. End with a one-line memory hook.
Max 140 words, Markdown, use only facts from the source. Respond with Markdown only.`;
  const md = await chat(`You are a patient, precise tutor. Respond with Markdown only.\n${MATH_STYLE}`, user, { maxTokens: 700, temperature: 0.5 });
  return md.replace(/^```(?:markdown|md)?\s*/i, '').replace(/```\s*$/, '').trim();
}

export async function explainAI(style: 'simpler' | 'example', title: string, pages: PageText[]): Promise<string> {
  const ask =
    style === 'simpler'
      ? 'Explain this subtopic again as simply as possible, as if to a 14-year-old: short sentences, one idea at a time, an everyday analogy. Max 180 words.'
      : 'Give ONE new concrete example or scenario (different from any in the text) that shows these ideas in action, then explain step by step how the ideas apply. Max 180 words.';
  const user = `SUBTOPIC: "${title}"
SOURCE TEXT:
${renderPages(pages, 9000)}

${ask} Use only facts from the source. Markdown only.`;
  const md = await chat(`You are a clear, encouraging teacher. Respond with Markdown only.\n${MATH_STYLE}`, user, { maxTokens: 800, temperature: 0.6 });
  return md.replace(/^```(?:markdown|md)?\s*/i, '').replace(/```\s*$/, '').trim();
}
