/**
 * Savant Mode — offline fallbacks (no AI key, or every provider failed).
 * Outline from headings, lessons from definitions + key sentences, questions from the offline generator.
 */
import { findDefinitions, generateOffline, keyPhrases, splitSentences } from './heuristic.ts';
import { jaccard } from './store.ts';
import type { LessonResult, OutlineTopic, PrepPoint } from './savant-ai.ts';
import type { GenQuestion, PageText } from './types.ts';

const norm = (s: string) => s.toLowerCase().replace(/\s+/g, ' ').trim();
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// ---------------------------------------------------------------- outline
export function outlineOffline(title: string, pages: PageText[]): { title: string; topics: OutlineTopic[] } {
  const numbered: OutlineTopic[] = [];
  const plain: OutlineTopic[] = [];
  for (const p of pages) {
    for (const raw of p.text.split('\n')) {
      const l = raw.trim();
      if (!l || l.length > 90) continue;
      if (/^(\d+(?:\.\d+)+)\.?\s+[A-Z][^.!?]{2,80}$/.test(l)) numbered.push({ title: l, first_words: l, page_from: p.page_no, page_to: p.page_no });
      else if (
        l.length >= 4 &&
        l.length <= 70 &&
        !/[.,;:!?)"”]$/.test(l) &&
        /^[A-Z]/.test(l) &&
        l.split(/\s+/).length <= 8 &&
        !/^(page|figure|fig\.?|table|chapter)\b/i.test(l) &&
        !/^\d+$/.test(l)
      ) {
        const ws = l.split(/\s+/).filter((w) => w.length > 3);
        const capd = ws.filter((w) => /^[A-Z]/.test(w)).length;
        if (ws.length && capd / ws.length >= 0.6) plain.push({ title: l, first_words: l, page_from: p.page_no, page_to: p.page_no });
      }
    }
  }
  let topics = numbered.length >= 2 ? numbered : plain.length >= 2 && plain.length <= 20 ? plain : [];
  if (!topics.length) topics = chunkByWords(pages);
  topics = topics.map((t, i) => ({ ...t, page_to: topics[i + 1] ? Math.max(t.page_from, topics[i + 1].page_from) : pages[pages.length - 1].page_no }));
  return { title, topics };
}

function chunkByWords(pages: PageText[], target = 380): OutlineTopic[] {
  const out: OutlineTopic[] = [];
  let words = 0;
  let start: { first: string; page: number } | null = null;
  let buf: string[] = [];
  const flush = (endPage: number) => {
    if (!start) return;
    const phrase = keyPhrases(splitSentences([{ page_no: start.page, text: buf.join(' ') }]), 1)[0]?.phrase;
    out.push({ title: phrase ? cap(phrase) : `Part ${out.length + 1}`, first_words: start.first, page_from: start.page, page_to: endPage });
    start = null;
    buf = [];
    words = 0;
  };
  for (const p of pages) {
    for (const para of p.text.split(/\n{2,}|\n(?=[A-Z])/)) {
      const t = para.trim();
      if (!t) continue;
      if (!start) start = { first: t.split(/\s+/).slice(0, 7).join(' '), page: p.page_no };
      buf.push(t);
      words += t.split(/\s+/).length;
      if (words >= target) flush(p.page_no);
    }
  }
  flush(pages[pages.length - 1]?.page_no ?? 1);
  return out;
}

// ---------------------------------------------------------------- lesson, points, questions
type PQ = GenQuestion & { point: number };

export function prepOffline(topicTitle: string, topicPages: PageText[], chapterPages: PageText[], target: number): LessonResult & { questions: PQ[] } {
  const topicText = norm(topicPages.map((p) => p.text).join(' '));
  const inTopic = (quote?: string) => !!quote && topicText.includes(norm(quote).slice(0, 70));
  const sents = splitSentences(topicPages);
  const defs = findDefinitions(sents);

  // Questions from the whole chapter (better distractors), kept only if their evidence is in this subtopic.
  const pool: GenQuestion[] = [];
  for (let i = 0; i < 2; i++) for (const q of generateOffline(chapterPages).questions) if (inTopic(q.quote) && !pool.some((x) => jaccard(x.stem, q.stem) >= 0.82)) pool.push(q);

  // Points: definitions first, then other concepts the questions are about.
  const pts: (PrepPoint & { pos: number })[] = [];
  const pos = (quote?: string) => (quote ? topicText.indexOf(norm(quote).slice(0, 70)) : 1e9);
  for (const d of defs) {
    pts.push({ label: d.term, text: `${d.term} ${d.verb} ${d.def}.`, importance: 3, page: d.page, front: d.term, back: cap(d.def), pos: pos(d.quote) });
  }
  const seen = new Set(pts.map((p) => p.label.toLowerCase()));
  for (const q of pool) {
    const c = q.concept?.trim();
    if (!c || seen.has(c.toLowerCase())) continue;
    seen.add(c.toLowerCase());
    const quote = q.quote ?? '';
    pts.push({ label: c, text: quote || c, importance: 2, page: q.page, front: `Fill in: ${quote.replace(new RegExp(`\\b${esc(c)}\\b`, 'i'), '_____')}`, back: c, pos: pos(quote) });
  }

  // Assign questions to points
  const byPoint = new Map<number, PQ[]>();
  const assign = (q: GenQuestion) => {
    const c = (q.concept ?? '').toLowerCase();
    let idx = pts.findIndex((p) => p.label.toLowerCase() === c);
    if (idx < 0) idx = pts.findIndex((p) => new RegExp(`\\b${esc(p.label)}\\b`, 'i').test(`${q.stem} ${q.quote ?? ''}`));
    if (idx < 0) return;
    byPoint.set(idx, [...(byPoint.get(idx) ?? []), { ...q, point: idx }]);
  };
  pool.forEach(assign);

  let kept = pts
    .map((p, i) => ({ p, qs: byPoint.get(i) ?? [] }))
    .filter((x) => x.qs.length > 0)
    .sort((a, b) => b.p.importance - a.p.importance || a.p.pos - b.p.pos)
    .slice(0, Math.min(15, Math.max(3, target)));
  kept = kept.sort((a, b) => a.p.pos - b.p.pos);
  const points = kept.map((x) => {
    const { pos: _pos, ...rest } = x.p;
    return rest;
  });
  const questions = kept.flatMap((x, i) => x.qs.map((q) => ({ ...q, point: i })));

  // Lesson: key terms first, then the source in short segments.
  const terms = defs.slice(0, 8).map((d) => ({ term: d.term, meaning: cap(d.def).slice(0, 160) }));
  const bold = (s: string) => terms.reduce((acc, t) => acc.replace(new RegExp(`\\b(${esc(t.term)})\\b`, 'i'), '**$1**'), s);
  const sections: LessonResult['lesson']['sections'] = [];
  const per = sents.length > 12 ? 4 : 3;
  for (let i = 0; i < sents.length; i += per) {
    const chunk = sents.slice(i, i + per);
    const def = defs.find((d) => chunk.some((c) => c.text === d.quote));
    const other = defs.find((d) => d !== def);
    sections.push({
      heading: i === 0 ? topicTitle.replace(/^\d+(\.\d+)*\s+/, '') : def ? def.term : `Part ${sections.length + 1}`,
      body: bold(chunk.map((c) => c.text).join(' ')),
      why: def ? `In your own words: what is ${def.term.toLowerCase()}${other ? `, and how is it different from ${other.term.toLowerCase()}` : ''}?` : undefined,
      page: chunk[0]?.page,
    });
  }
  return {
    model: 'Offline generator',
    points,
    questions,
    lesson: {
      hook: '',
      key_terms: terms,
      sections: sections.slice(0, 8),
      example: null,
      mistakes: [],
    },
    summary: points.slice(0, 8).map((p) => p.text),
  };
}

/** More offline questions for one point (fresh random kinds), avoiding existing stems. */
export function variantsOffline(chapterPages: PageText[], topicPages: PageText[], label: string, existingStems: string[]): GenQuestion[] {
  const topicText = norm(topicPages.map((p) => p.text).join(' '));
  const re = new RegExp(`\\b${esc(label)}\\b`, 'i');
  const out: GenQuestion[] = [];
  for (let i = 0; i < 4 && out.length < 3; i++) {
    for (const q of generateOffline(chapterPages).questions) {
      if (!q.quote || !topicText.includes(norm(q.quote).slice(0, 70))) continue;
      if ((q.concept ?? '').toLowerCase() !== label.toLowerCase() && !re.test(q.stem)) continue;
      if ([...existingStems, ...out.map((x) => x.stem)].some((s) => jaccard(s, q.stem) >= 0.82)) continue;
      out.push(q);
    }
  }
  return out.slice(0, 3);
}
