/**
 * Offline generator — works with no AI key.
 * Finds definitions, key phrases and important sentences, then builds
 * flashcards and several question types with explained distractors.
 */
import type { GenCard, GenConcept, GenQuestion, GenResult, PageText } from './types.ts';

const STOP = new Set(
  `a about above after again against all also am an and any are as at be because been before being below between both but by
can could did do does doing down during each either else few for from further had has have having he her here hers herself him
himself his how however i if in into is it its itself just let may me might more most must my myself no nor not now of off on
once one only or other our ours ourselves out over own per same shall she should so some such than that the their theirs them
themselves then there these they this those through thus to too under until up upon us use used using very via was we were what
when where which while who whom whose why will with within without would yet you your yours yourself yourselves also e.g i.e
etc figure fig table chapter section page example examples see shown show called known many much new first second third often
usually generally important different various several include includes including within well like make makes made two three
another way ways thing things however therefore although though since because whether among across around`.split(/\s+/),
);

const BAD_TERM_START = new Set(
  'it this that these those there he she they we you i one each such which what here its our his her their all some most many another other both any every if when while because although'.split(' '),
);

export interface Sentence {
  text: string;
  page: number;
}

interface Definition {
  term: string;
  def: string;
  verb: string;
  page: number;
  quote: string;
}

const rand = <T>(arr: T[]): T => arr[Math.floor(Math.random() * arr.length)];
function shuffle<T>(arr: T[]): T[] {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const trimEnd = (s: string) => s.replace(/[\s,;:]+$/, '').replace(/\.+$/, '');
const words = (s: string) => s.toLowerCase().match(/[a-z][a-z'-]+/g) ?? [];

/** Merge wrapped PDF lines into paragraphs, then split into sentences. */
export function splitSentences(pages: PageText[]): Sentence[] {
  const out: Sentence[] = [];
  for (const p of pages) {
    const lines = p.text
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean);
    const paras: string[] = [];
    let cur = '';
    const isHeading = (l: string) => l.length < 70 && !/[.!?,;:]$/.test(l) && /^(\d+(\.\d+)*\s+)?[A-Z]/.test(l) && l.split(/\s+/).length <= 9 && !/^[a-z]/.test(l);
    for (let li = 0; li < lines.length; li++) {
      const line = lines[li];
      const next = lines[li + 1];
      // a short title-like line followed by a capitalised line is a heading, not part of a sentence
      if (isHeading(line) && (!cur || /[.!?:]["')\]]?$/.test(cur)) && (!next || /^[A-Z0-9"“(]/.test(next))) {
        if (cur) paras.push(cur);
        cur = '';
        continue;
      }
      if (!cur) cur = line;
      else if (/[.!?:]["')\]]?$/.test(cur) && /^[A-Z0-9"“(•\-–]/.test(line)) {
        paras.push(cur);
        cur = line;
      } else cur += ' ' + line;
    }
    if (cur) paras.push(cur);
    for (const para of paras) {
      const parts = para.split(/(?<=[.!?]["”')\]]?)\s+(?=["“(]?[A-Z0-9])/);
      for (let s of parts) {
        s = s
          .replace(/^[•\-–*\d.)\s]+(?=[A-Za-z])/, '')
          .replace(/\s+/g, ' ')
          .trim();
        if (isGoodSentence(s)) out.push({ text: s, page: p.page_no });
      }
    }
  }
  return out;
}

function isGoodSentence(s: string): boolean {
  if (s.length < 40 || s.length > 320) return false;
  if (/\.{4,}|…{2,}|_{3,}/.test(s)) return false; // table of contents / forms
  if (/https?:\/\/|www\.|@|©|ISBN|doi:/i.test(s)) return false;
  const letters = (s.match(/[A-Za-z]/g) ?? []).length;
  if (letters / s.length < 0.65) return false;
  if (words(s).length < 7) return false;
  if (!/[.!?]["”')\]]?$/.test(s)) return false;
  return true;
}

/** Score unigrams + bigrams; return ranked key phrases. */
export function keyPhrases(sentences: Sentence[], limit = 30): { phrase: string; score: number }[] {
  const uni = new Map<string, number>();
  const bi = new Map<string, number>();
  for (const s of sentences) {
    const ws = words(s.text);
    for (let i = 0; i < ws.length; i++) {
      const w = ws[i];
      if (w.length < 4 || STOP.has(w)) continue;
      uni.set(w, (uni.get(w) ?? 0) + 1);
      const n = ws[i + 1];
      if (n && n.length >= 3 && !STOP.has(n)) {
        const b = `${w} ${n}`;
        bi.set(b, (bi.get(b) ?? 0) + 1);
      }
    }
  }
  const scored: { phrase: string; score: number }[] = [];
  for (const [b, c] of bi) if (c >= 2) scored.push({ phrase: b, score: c * 2.2 });
  for (const [w, c] of uni) {
    if (c < 2) continue;
    // discount unigrams mostly covered by a strong bigram
    let covered = 0;
    for (const [b, bc] of bi) if (bc >= 2 && b.split(' ').includes(w)) covered += bc;
    const score = (c - covered * 0.7) * (w.length > 7 ? 1.25 : 1);
    if (score > 1) scored.push({ phrase: w, score });
  }
  scored.sort((a, b) => b.score - a.score);
  const picked: { phrase: string; score: number }[] = [];
  for (const s of scored) {
    if (picked.some((p) => p.phrase === s.phrase || p.phrase.includes(s.phrase) || s.phrase.includes(p.phrase))) continue;
    picked.push(s);
    if (picked.length >= limit) break;
  }
  return picked;
}

export function findDefinitions(sentences: Sentence[]): Definition[] {
  const defs = new Map<string, Definition>();
  const forward = /^(?:(?:An?|The)\s+)?([A-Za-z][A-Za-z0-9'’\- ]{1,60}?)(?:\s*\([^)]{1,40}\))?\s+(is defined as|are defined as|refers to|refer to|is known as|is called|means|is|are)\s+(.{12,260})$/;
  const reverse = /^(.{15,220}?)\s+(?:is|are)\s+(?:called|known as|termed|referred to as)\s+(?:an?\s+|the\s+)?["“]?([A-Za-z][A-Za-z0-9\- ]{2,40}?)["”]?\.?$/;
  const glossary = /^([A-Z][A-Za-z0-9\- ]{1,40})\s*[:–—]\s+(.{12,240})$/;

  const add = (term: string, def: string, verb: string, s: Sentence) => {
    term = term.trim().replace(/^(the|a|an)\s+/i, '');
    def = trimEnd(def.trim());
    const tw = term.split(/\s+/);
    if (tw.length > 6 || term.length < 3) return;
    if (BAD_TERM_START.has(tw[0].toLowerCase())) return;
    if (tw.every((w) => STOP.has(w.toLowerCase()))) return;
    if (/^\d/.test(term) || /^(not|also|very|often|usually|always|now|then|still)\b/i.test(def)) return;
    if (words(def).length < 4) return;
    const key = term.toLowerCase();
    if (!defs.has(key)) defs.set(key, { term: cap(term), def, verb, page: s.page, quote: s.text });
  };

  for (const s of sentences) {
    const text = s.text.replace(/[.!?]["”')\]]?$/, '');
    let m = text.match(reverse);
    if (m) {
      add(
        m[2],
        m[1].replace(/^(the|a|an)\s+/i, (x) => x.toLowerCase()),
        'is',
        s,
      );
      continue;
    }
    m = text.match(forward);
    if (m) {
      const verb = m[2];
      // plain "is/are" is only trusted for short, noun-like subjects
      if ((verb === 'is' || verb === 'are') && m[1].split(/\s+/).length > 4) continue;
      add(m[1], m[3], verb, s);
      continue;
    }
    m = s.text.match(glossary);
    if (m) add(m[1], m[2], 'is', s);
  }
  return [...defs.values()];
}

function blankOut(sentence: string, phrase: string): string | null {
  const re = new RegExp(`\\b${phrase.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i');
  if (!re.test(sentence)) return null;
  return sentence.replace(re, '_____');
}

function swapPhrase(sentence: string, from: string, to: string): string | null {
  const re = new RegExp(`\\b${from.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i');
  if (!re.test(sentence)) return null;
  return sentence.replace(re, (m) => (m[0] === m[0].toUpperCase() ? cap(to) : to));
}

function pickDistractors<T>(pool: T[], exclude: T, n: number, score?: (x: T) => number): T[] {
  const cands = pool.filter((p) => p !== exclude);
  if (!score) return shuffle(cands).slice(0, n);
  return shuffle(cands)
    .map((c) => ({ c, s: score(c) + Math.random() * 0.5 }))
    .sort((a, b) => a.s - b.s)
    .slice(0, n)
    .map((x) => x.c);
}

export function generateOffline(pages: PageText[]): GenResult {
  const sentences = splitSentences(pages);
  const defs = findDefinitions(sentences).slice(0, 60);
  const phrases = keyPhrases(sentences, 30);
  const concepts: GenConcept[] = [];
  const cards: GenCard[] = [];
  const questions: GenQuestion[] = [];

  // ---- concepts
  const conceptNames = new Set<string>();
  for (const d of defs.slice(0, 20)) {
    conceptNames.add(d.term.toLowerCase());
    concepts.push({ name: d.term, summary: `${d.term} ${d.verb} ${d.def}.`, importance: 4, page: d.page });
  }
  phrases.slice(0, 15).forEach((p, i) => {
    if (conceptNames.has(p.phrase)) return;
    if (!p.phrase.includes(' ') && p.score < 3) return; // skip weak single words
    const s = sentences.find((x) => new RegExp(`\\b${p.phrase}\\b`, 'i').test(x.text));
    if (!s) return;
    conceptNames.add(p.phrase);
    concepts.push({ name: cap(p.phrase), summary: s.text, importance: i < 5 ? 4 : 3, page: s.page });
  });
  const conceptFor = (text: string): string | undefined => {
    const t = text.toLowerCase();
    let best: string | undefined;
    for (const c of concepts) if (t.includes(c.name.toLowerCase()) && (!best || c.name.length > best.length)) best = c.name;
    return best;
  };

  // ---- definition-based cards & questions
  const defLen = (d: Definition) => d.def.length;
  for (const d of defs) {
    cards.push({ front: d.term, back: cap(d.def), concept: d.term, page: d.page });
    const others = defs.filter((x) => x !== d);
    // Multiple choice needs three other definitions; never randomly pick a kind
    // we cannot actually generate for a short page.
    const kinds = others.length >= 3 ? shuffle(['mcDef', 'mcTerm', 'short', 'tf', 'recall']).slice(0, 3) : shuffle(['short', 'tf', 'recall']).slice(0, 1);
    for (const kind of kinds) {
      if ((kind === 'mcDef' || kind === 'mcTerm') && others.length < 3) continue;
      if (kind === 'mcDef') {
        const ds = pickDistractors(others, d, 3, (x) => Math.abs(defLen(x) - defLen(d)) / 40);
        const opts = shuffle([d, ...ds]);
        questions.push({
          type: 'mc',
          level: 1,
          concept: d.term,
          stem: `Which of the following best describes “${d.term}”?`,
          options: opts.map((o) => cap(o.def)),
          answer: opts.indexOf(d),
          explanation: `${d.term} ${d.verb} ${d.def}.`,
          option_explanations: opts.map((o) => (o === d ? `Correct — this is the definition of ${d.term}.` : `This describes ${o.term}, not ${d.term}.`)),
          page: d.page,
          quote: d.quote,
        });
      } else if (kind === 'mcTerm') {
        const ds = pickDistractors(others, d, 3);
        const opts = shuffle([d, ...ds]);
        questions.push({
          type: 'mc',
          level: 2,
          concept: d.term,
          stem: `Which term matches this description: “${cap(d.def)}”?`,
          options: opts.map((o) => o.term),
          answer: opts.indexOf(d),
          explanation: `${d.term} ${d.verb} ${d.def}.`,
          option_explanations: opts.map((o) => (o === d ? `Correct — ${d.term} ${d.verb} ${d.def}.` : `${o.term} ${o.verb} ${o.def}.`)),
          page: d.page,
          quote: d.quote,
        });
      } else if (kind === 'short') {
        questions.push({
          type: 'short',
          level: 2,
          concept: d.term,
          stem: `What term is described here: “${cap(d.def)}”?`,
          answer: d.term,
          accept: [d.term.replace(/s$/i, ''), `${d.term}s`],
          explanation: `${d.term} ${d.verb} ${d.def}.`,
          page: d.page,
          quote: d.quote,
        });
      } else if (kind === 'recall') {
        questions.push({
          type: 'recall',
          level: 3,
          concept: d.term,
          stem: `Explain what “${d.term}” means and why it matters, in your own words.`,
          answer: cap(d.def),
          explanation: `${d.term} ${d.verb} ${d.def}.`,
          page: d.page,
          quote: d.quote,
        });
      } else if (kind === 'tf') {
        const makeFalse = others.length > 0 && Math.random() < 0.5;
        const other = makeFalse ? rand(others) : null;
        questions.push({
          type: 'tf',
          level: 1,
          concept: d.term,
          stem: `True or false: ${d.term} ${d.verb} ${other ? other.def : d.def}.`,
          answer: !other,
          explanation: other ? `False. That describes ${other.term}. ${d.term} ${d.verb} ${d.def}.` : `True. ${d.term} ${d.verb} ${d.def}.`,
          page: d.page,
          quote: d.quote,
        });
      }
    }
  }

  // ---- key-phrase cloze, swaps and multi-select
  const usedSentences = new Set(defs.map((d) => d.quote));
  const phraseList = phrases.map((p) => p.phrase);
  const trueStatements: { s: Sentence; phrase: string }[] = [];
  const falseStatements: { text: string; s: Sentence; from: string; to: string }[] = [];

  for (const { phrase } of phrases) {
    const cands = sentences.filter((s) => !usedSentences.has(s.text) && new RegExp(`\\b${phrase}\\b`, 'i').test(s.text)).sort((a, b) => Math.abs(a.text.length - 140) - Math.abs(b.text.length - 140));
    const s = cands[0];
    if (!s) continue;
    usedSentences.add(s.text);
    const blanked = blankOut(s.text, phrase);
    const sameShape = phraseList.filter((p) => p !== phrase && p.split(' ').length === phrase.split(' ').length);
    const pool = sameShape.length >= 3 ? sameShape : phraseList.filter((p) => p !== phrase);
    const concept = conceptFor(s.text) ?? cap(phrase);
    if (blanked && pool.length >= 3) {
      const ds = pickDistractors(pool, phrase, 3);
      const opts = shuffle([phrase, ...ds]);
      questions.push({
        type: 'mc',
        level: 2,
        concept,
        stem: `Fill in the blank: ${blanked}`,
        options: opts,
        answer: opts.indexOf(phrase),
        explanation: `The material states: “${s.text}”`,
        option_explanations: opts.map((o) => (o === phrase ? 'Correct — this is the wording used in the material.' : `“${o}” doesn't fit this statement. The material says “${phrase}”.`)),
        page: s.page,
        quote: s.text,
      });
      cards.push({ front: blanked, back: phrase, concept, page: s.page });
    }
    trueStatements.push({ s, phrase });
    const swapTo = pool.length ? rand(pool) : null;
    const swapped = swapTo ? swapPhrase(s.text, phrase, swapTo) : null;
    if (swapped && swapTo) {
      falseStatements.push({ text: swapped, s, from: phrase, to: swapTo });
      if (Math.random() < 0.6) {
        questions.push({
          type: 'tf',
          level: 2,
          concept,
          stem: `True or false: ${swapped}`,
          answer: false,
          explanation: `False. The material says “${phrase}”, not “${swapTo}”: “${s.text}”`,
          page: s.page,
          quote: s.text,
        });
      } else {
        questions.push({
          type: 'tf',
          level: 2,
          concept,
          stem: `True or false: ${s.text}`,
          answer: true,
          explanation: `True. This is stated in the material.`,
          page: s.page,
          quote: s.text,
        });
      }
    }
  }

  // multi-select: 2 true + 2 false statements
  const T = shuffle(trueStatements);
  const F = shuffle(falseStatements);
  for (let i = 0; i + 1 < T.length && i + 1 < F.length && i < 12; i += 2) {
    const items = shuffle([
      { text: T[i].s.text, ok: true, why: 'True — stated in the material.' },
      { text: T[i + 1].s.text, ok: true, why: 'True — stated in the material.' },
      { text: F[i].text, ok: false, why: `False — the material says “${F[i].from}”, not “${F[i].to}”.` },
      { text: F[i + 1].text, ok: false, why: `False — the material says “${F[i + 1].from}”, not “${F[i + 1].to}”.` },
    ]);
    questions.push({
      type: 'multi',
      level: 3,
      concept: conceptFor(T[i].s.text),
      stem: 'Which of the following statements are true according to the material? (Select all that apply)',
      options: items.map((x) => x.text),
      answers: items.map((x, idx) => (x.ok ? idx : -1)).filter((x) => x >= 0),
      explanation: 'Two statements are taken directly from the material; the others have a key term swapped.',
      option_explanations: items.map((x) => x.why),
      page: T[i].s.page,
      quote: T[i].s.text,
    });
  }

  return { concepts, cards: cards.slice(0, 80), questions };
}

// ---------- offline study guide / summary ----------

function sentenceScores(sentences: Sentence[]) {
  const phrases = keyPhrases(sentences, 40);
  return sentences.map((s) => {
    const t = s.text.toLowerCase();
    let score = 0;
    for (const p of phrases) if (t.includes(p.phrase)) score += p.score;
    return { s, score: score / Math.sqrt(s.text.length / 60) };
  });
}

export function offlineSummary(title: string, pages: PageText[], pageOffset = 0): string {
  const sentences = splitSentences(pages);
  if (!sentences.length) return `# Summary: ${title}\n\n_Not enough readable text to summarize._`;
  const scored = sentenceScores(sentences);
  const n = Math.min(24, Math.max(6, Math.round(sentences.length * 0.12)));
  const top = new Set(
    [...scored]
      .sort((a, b) => b.score - a.score)
      .slice(0, n)
      .map((x) => x.s),
  );
  const byPage = new Map<number, string[]>();
  for (const s of sentences) if (top.has(s)) byPage.set(s.page, [...(byPage.get(s.page) ?? []), s.text]);
  let md = `# Summary: ${title}\n\n`;
  for (const [page, list] of byPage) {
    md += `**Page ${page + pageOffset}**\n\n${list.map((t) => `- ${t}`).join('\n')}\n\n`;
  }
  return md + `\n> Generated offline from the most important sentences in your material. Add an AI key in Settings for written summaries.`;
}

export function offlineGuide(title: string, pages: PageText[], pageOffset = 0): string {
  const sentences = splitSentences(pages);
  const defs = findDefinitions(sentences);
  const phrases = keyPhrases(sentences, 12);
  const scored = sentenceScores(sentences);
  let md = `# Study Guide: ${title}\n\n`;
  if (defs.length) {
    md += `## Key terms\n\n| Term | Meaning | Page |\n|---|---|---|\n`;
    for (const d of defs.slice(0, 30)) md += `| **${d.term}** | ${cap(d.def).replace(/\|/g, '/')} | ${d.page + pageOffset} |\n`;
    md += '\n';
  }
  if (phrases.length) {
    md += `## Key concepts\n\n`;
    for (const p of phrases.slice(0, 10)) {
      const related = scored
        .filter((x) => new RegExp(`\\b${p.phrase}\\b`, 'i').test(x.s.text))
        .sort((a, b) => b.score - a.score)
        .slice(0, 3);
      if (!related.length) continue;
      md += `### ${cap(p.phrase)}\n\n${related.map((r) => `- ${r.s.text} *(p. ${r.s.page + pageOffset})*`).join('\n')}\n\n`;
    }
  }
  if (defs.length >= 3) {
    md += `## Self-check\n\n`;
    const qs = shuffle(defs).slice(0, 6);
    qs.forEach((d, i) => (md += `${i + 1}. What is **${d.term}**?\n`));
    md += `\n<br/>\n\n**Answers**\n\n`;
    qs.forEach((d, i) => (md += `${i + 1}. ${d.term} ${d.verb} ${d.def}.\n`));
  }
  if (!defs.length && !phrases.length) md += '_Not enough readable text to build a guide._\n';
  return md + `\n\n> Generated offline. Add an AI key in Settings for richer, structured guides.`;
}
