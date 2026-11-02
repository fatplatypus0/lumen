/** Markdown → PDF, built in-app with pdf-lib.
 *
 * Browser print pipelines proved unreliable for study documents (Firefox slices
 * lines mid-glyph inside table-based print frames), so the Guide export draws
 * its own pages: every `##` section starts on a fresh sheet, list items and
 * code lines never split mid-line, and the only chrome is a small Lumen mark
 * on the first page. Pure module — no DOM — so it unit-tests in Node.
 */
import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFPage } from 'pdf-lib';
import { normalizeMath, segments } from './math-text';

// ------------------------------------------------------------------ page geometry

const PAGE_W = 612; // US Letter, points
const PAGE_H = 792;
const MARGIN_X = 70;
const MARGIN_TOP = 64;
const MARGIN_BOTTOM = 64;
const WIDTH = PAGE_W - MARGIN_X * 2;

const INK = rgb(0.08, 0.08, 0.08);
const MUTED = rgb(0.4, 0.4, 0.4);
const LINE = rgb(0.85, 0.85, 0.85);
const CODE_BG = rgb(0.955, 0.955, 0.945);

// ------------------------------------------------------------------ inline markdown → styled spans

export type Span = { text: string; bold?: boolean; italic?: boolean; code?: boolean };

const INLINE = /(`+)(.+?)\1|\*\*\*(.+?)\*\*\*|\*\*(.+?)\*\*|\*([^*\n]+)\*|___(.+?)___|__(.+?)__|(?<![a-zA-Z0-9])_([^_\n]+)_(?![a-zA-Z0-9])|~~(.+?)~~|!\[([^\]]*)\]\([^)]*\)|\[([^\]]+)\]\(([^)]*)\)/g;

function inlineSpans(src: string, base: { bold?: boolean; italic?: boolean } = {}): Span[] {
  const out: Span[] = [];
  for (const seg of segments(normalizeMath(src))) {
    if (seg.kind !== 'text') {
      const t = detex(seg.v);
      if (t) out.push({ text: t, italic: true, bold: base.bold });
      continue;
    }
    let last = 0;
    // a fresh regex per call: inlineSpans recurses, and a shared global regex's
    // lastIndex would be clobbered by the recursive calls (infinite loop)
    const re = new RegExp(INLINE.source, 'g');
    for (let m = re.exec(seg.v); m; m = re.exec(seg.v)) {
      if (m.index > last) out.push({ text: seg.v.slice(last, m.index), ...base });
      if (m[2] !== undefined) out.push({ text: m[2], code: true });
      else if (m[3] !== undefined) out.push(...inlineSpans(m[3], { bold: true, italic: true }));
      else if (m[4] !== undefined) out.push(...inlineSpans(m[4], { ...base, bold: true }));
      else if (m[5] !== undefined) out.push(...inlineSpans(m[5], { ...base, italic: true }));
      else if (m[6] !== undefined) out.push(...inlineSpans(m[6], { bold: true, italic: true }));
      else if (m[7] !== undefined) out.push(...inlineSpans(m[7], { ...base, bold: true }));
      else if (m[8] !== undefined) out.push(...inlineSpans(m[8], { ...base, italic: true }));
      else if (m[9] !== undefined)
        out.push(...inlineSpans(m[9], base)); // ~~strike~~ → plain
      else if (m[10] !== undefined)
        out.push({ text: m[10], ...base, italic: true }); // image → alt
      else if (m[11] !== undefined) out.push(...inlineSpans(m[11], base)); // link → its text
      last = m.index + m[0].length;
    }
    if (last < seg.v.length) out.push({ text: seg.v.slice(last), ...base });
  }
  return out.filter((s) => s.text.length > 0);
}

/** TeX → readable plain text (the PDF has no math engine; italics must carry it). */
function detex(tex: string): string {
  let s = tex;
  for (let i = 0; i < 4; i++) {
    s = s
      .replace(/\\(?:text|textbf|textit|textrm|mathrm|mathbf|mathit|operatorname)\s*\{([^{}]*)\}/g, '$1')
      .replace(/\\[dt]?frac\s*\{([^{}]*)\}\s*\{([^{}]*)\}/g, '($1)/($2)')
      .replace(/\\sqrt\s*\{([^{}]*)\}/g, 'sqrt($1)')
      .replace(/\\boxed\s*\{([^{}]*)\}/g, '$1');
  }
  return s
    .replace(/\\times/g, ' × ')
    .replace(/\\cdot/g, ' · ')
    .replace(/\\pm/g, ' ± ')
    .replace(/\\div/g, ' ÷ ')
    .replace(/\\(?:le|leq)\b/g, ' <= ')
    .replace(/\\(?:ge|geq)\b/g, ' >= ')
    .replace(/\\(?:ne|neq)\b/g, ' != ')
    .replace(/\\approx/g, ' ~ ')
    .replace(/\\(?:to|rightarrow|Rightarrow|longrightarrow)\b/g, ' -> ')
    .replace(/\\(?:left|right|big|Big|bigg|Bigg)\b/g, '')
    .replace(/\\(?:,|;|:|!|quad|qquad)/g, ' ')
    .replace(/\\([a-zA-Z]+)/g, '$1') // \alpha → alpha, \pi → pi …
    .replace(/[{}]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

// ------------------------------------------------------------------ block markdown parser

type Block =
  | { t: 'h'; level: 1 | 2 | 3 | 4; spans: Span[] }
  | { t: 'p'; spans: Span[] }
  | { t: 'li'; depth: number; marker: string; spans: Span[] }
  | { t: 'code'; lines: string[] }
  | { t: 'quote'; spans: Span[] }
  | { t: 'table'; rows: Span[][][] }
  | { t: 'hr' };

const LIST_RE = /^(\s*)(?:([-*+])|(\d{1,3})[.)])\s+(.*)$/;
const TABLE_SEP = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/;

export function parseBlocks(md: string): Block[] {
  const lines = md.replace(/\r\n?/g, '\n').split('\n');
  const blocks: Block[] = [];
  let para: string[] = [];
  const flush = () => {
    if (para.length) {
      const spans = inlineSpans(para.join(' '));
      if (spans.length) blocks.push({ t: 'p', spans });
      para = [];
    }
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const fence = /^\s*(```|~~~)\s*(\S*)\s*$/.exec(line);
    if (fence) {
      flush();
      const code: string[] = [];
      for (i++; i < lines.length && !new RegExp(`^\\s*${fence[1]}`).test(lines[i]); i++) code.push(lines[i]);
      blocks.push({ t: 'code', lines: code });
      continue;
    }
    if (!line.trim()) {
      flush();
      continue;
    }
    const h = /^(#{1,6})\s+(.*)$/.exec(line);
    if (h) {
      flush();
      blocks.push({ t: 'h', level: Math.min(h[1].length, 4) as 1 | 2 | 3 | 4, spans: inlineSpans(h[2].replace(/\s#+\s*$/, '')) });
      continue;
    }
    if (/^\s*(---+|\*\*\*+|___+)\s*$/.test(line)) {
      flush();
      blocks.push({ t: 'hr' });
      continue;
    }
    if (/^\s*>/.test(line)) {
      flush();
      const q: string[] = [];
      for (; i < lines.length && /^\s*>/.test(lines[i]); i++) q.push(lines[i].replace(/^\s*>\s?/, ''));
      i--;
      const spans = inlineSpans(q.join(' ').trim());
      if (spans.length) blocks.push({ t: 'quote', spans });
      continue;
    }
    if (line.includes('|') && i + 1 < lines.length && TABLE_SEP.test(lines[i + 1])) {
      flush();
      const rows: Span[][][] = [];
      const cells = (l: string) =>
        l
          .trim()
          .replace(/^\|/, '')
          .replace(/\|$/, '')
          .split('|')
          .map((c) => inlineSpans(c.trim()));
      rows.push(cells(line));
      for (i += 2; i < lines.length && lines[i].includes('|') && lines[i].trim(); i++) rows.push(cells(lines[i]));
      i--;
      blocks.push({ t: 'table', rows });
      continue;
    }
    const li = LIST_RE.exec(line);
    if (li) {
      flush();
      const depth = Math.min(Math.floor(li[1].replace(/\t/g, '  ').length / 2), 3);
      let body = li[4];
      // task-list checkboxes
      const task = /^\[([ xX])\]\s+(.*)$/.exec(body);
      if (task) body = (task[1] === ' ' ? '[ ] ' : '[x] ') + task[2];
      // wrapped continuation lines of this item
      while (i + 1 < lines.length && lines[i + 1].trim() && !LIST_RE.test(lines[i + 1]) && /^\s{2,}/.test(lines[i + 1]) && !/^\s*(#|>|```|~~~)/.test(lines[i + 1])) {
        body += ' ' + lines[++i].trim();
      }
      blocks.push({ t: 'li', depth, marker: li[2] ? '' : `${li[3]}.`, spans: inlineSpans(body) });
      continue;
    }
    para.push(line.trim());
  }
  flush();
  return blocks;
}

// ------------------------------------------------------------------ WinAnsi sanitising

const CHAR_MAP: Record<string, string> = {
  '\u2212': '-',
  '\u2192': ' -> ',
  '\u2190': ' <- ',
  '\u21d2': ' => ',
  '\u21d0': ' <= ',
  '\u2194': ' <-> ',
  '\u2264': '<=',
  '\u2265': '>=',
  '\u2260': '!=',
  '\u2248': '~',
  '\u221e': 'infinity',
  '\u221a': 'sqrt',
  '\u2211': 'Sum',
  '\u222b': 'Integral',
  '\u0394': 'Delta',
  '\u2206': 'Delta',
  '\u03b1': 'alpha',
  '\u03b2': 'beta',
  '\u03b3': 'gamma',
  '\u03b4': 'delta',
  '\u03b5': 'epsilon',
  '\u03b8': 'theta',
  '\u03bb': 'lambda',
  '\u03bc': 'µ',
  '\u03c0': 'pi',
  '\u03c1': 'rho',
  '\u03c3': 'sigma',
  '\u03c4': 'tau',
  '\u03c6': 'phi',
  '\u03c9': 'omega',
  '\u03a9': 'Omega',
  '\u03a3': 'Sigma',
  '\u03c7': 'chi',
  '\u03b7': 'eta',
  '\u03ba': 'kappa',
  '\u03bd': 'nu',
  '\u2713': '[x]',
  '\u2714': '[x]',
  '\u2717': '[ ]',
  '\u2022': '\u2022',
  '\u25e6': '-',
  '\u2023': '-',
  '\u00a0': ' ',
  '\u2009': ' ',
  '\u200a': ' ',
  '\u2002': ' ',
  '\u2003': ' ',
  '\u202f': ' ',
  '\u2032': "'",
  '\u2033': '"',
  '\u2080': '0',
  '\u2081': '1',
  '\u2082': '2',
  '\u2083': '3',
  '\u2084': '4',
  '\u2070': '0',
  '\u00b9': '\u00b9',
  '\u2074': '4',
  '\u2075': '5',
  '\u2076': '6',
  '\u2077': '7',
};

function makeSanitizer(charset: Set<number>): (s: string) => string {
  return (s: string) => {
    let out = '';
    for (const ch of s.normalize('NFC')) {
      const cp = ch.codePointAt(0)!;
      if (charset.has(cp)) out += ch;
      else if (CHAR_MAP[ch] !== undefined) out += CHAR_MAP[ch];
      else if (cp === 0x200b || cp === 0xfe0f || cp === 0xfe0e || cp === 0x00ad)
        continue; // zero-width & joiners
      else if (cp >= 0x1f000 || (cp >= 0x2600 && cp <= 0x27bf))
        continue; // emoji & dingbats — drop
      else out += '?';
    }
    return out;
  };
}

// ------------------------------------------------------------------ layout

type Run = { text: string; font: PDFFont; size: number; color?: ReturnType<typeof rgb> };

function wrapSpans(spans: Span[], pick: (s: Span) => { font: PDFFont; size: number }, width: number): Run[][] {
  const lines: Run[][] = [];
  let line: Run[] = [];
  let used = 0;
  const push = () => {
    if (line.length) lines.push(line);
    line = [];
    used = 0;
  };
  for (const span of spans) {
    const { font, size } = pick(span);
    for (const word of span.text.split(/(\s+)/)) {
      if (!word) continue;
      let w = font.widthOfTextAtSize(word, size);
      if (/^\s+$/.test(word)) {
        if (line.length) {
          line.push({ text: ' ', font, size });
          used += font.widthOfTextAtSize(' ', size);
        }
        continue;
      }
      if (used + w > width && line.length) push();
      // a single word wider than the column: hard-split
      let rest = word;
      while (w > width && rest.length > 1) {
        let cut = rest.length - 1;
        while (cut > 1 && font.widthOfTextAtSize(rest.slice(0, cut), size) > width) cut--;
        lines.push([{ text: rest.slice(0, cut), font, size }]);
        rest = rest.slice(cut);
        w = font.widthOfTextAtSize(rest, size);
      }
      line.push({ text: rest, font, size });
      used += w;
    }
  }
  // drop a trailing space run
  const lastLine = line;
  while (lastLine.length && lastLine[lastLine.length - 1].text === ' ') lastLine.pop();
  push();
  return lines;
}

// ------------------------------------------------------------------ the generator

export async function markdownToPdf(md: string, opts: { title?: string } = {}): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  if (opts.title) doc.setTitle(opts.title);
  doc.setProducer('Lumen');
  doc.setCreator('Lumen');

  const roman = await doc.embedFont(StandardFonts.TimesRoman);
  const bold = await doc.embedFont(StandardFonts.TimesRomanBold);
  const italic = await doc.embedFont(StandardFonts.TimesRomanItalic);
  const boldItalic = await doc.embedFont(StandardFonts.TimesRomanBoldItalic);
  const mono = await doc.embedFont(StandardFonts.Courier);

  const charset = new Set<number>(roman.getCharacterSet());
  const clean = makeSanitizer(charset);
  const sanitize = (spans: Span[]): Span[] => spans.map((s) => ({ ...s, text: clean(s.text) })).filter((s) => s.text.length > 0);

  const bodyFont = (s: Span) => (s.code ? { font: mono, size: 9.5 } : { font: s.bold && s.italic ? boldItalic : s.bold ? bold : s.italic ? italic : roman, size: 11 });

  let page: PDFPage = doc.addPage([PAGE_W, PAGE_H]);
  let y = PAGE_H - MARGIN_TOP;
  let blocksOnPage: Block['t'][] = [];

  const newPage = () => {
    page = doc.addPage([PAGE_W, PAGE_H]);
    y = PAGE_H - MARGIN_TOP;
    blocksOnPage = [];
  };
  const remaining = () => y - MARGIN_BOTTOM;
  const need = (h: number) => {
    if (remaining() < h) newPage();
  };

  // --- the mark of origin: small logo + wordmark, first page only, nothing else
  {
    const s = 15 / 102; // logo height ≈ 15pt
    const top = y;
    for (const [rx, ry, rw, rh] of [
      [33, 0, 44, 6],
      [20, 12, 70, 6],
      [33, 37, 6, 57],
      [46, 37, 6, 46],
      [58, 37, 6, 46],
      [71, 37, 6, 46],
      [33, 88, 44, 6],
    ] as const) {
      page.drawRectangle({ x: MARGIN_X + rx * s, y: top - (ry + rh) * s, width: rw * s, height: rh * s, color: INK });
    }
    page.drawSvgPath('M23 38A10 10 0 1 1 13 28H97A10 10 0 1 1 87 38', { x: MARGIN_X, y: top, scale: s, borderWidth: 6 * s, borderColor: INK });
    page.drawText('Lumen', { x: MARGIN_X + 110 * s + 7, y: top - 15 + 2.5, size: 13, font: roman, color: INK });
    y -= 15 + 26;
  }

  const drawRuns = (runs: Run[], x: number, baseline: number) => {
    let cx = x;
    for (const r of runs) {
      // Courier sits taller than Times at the same size — nudge code runs onto the baseline
      page.drawText(r.text, { x: cx, y: baseline, size: r.size, font: r.font, color: r.color ?? INK });
      cx += r.font.widthOfTextAtSize(r.text, r.size);
    }
  };

  /** Draw wrapped lines starting at the cursor, breaking pages between lines. */
  const flowLines = (lines: Run[][], x: number, lh: number, firstLineExtraX = 0) => {
    for (let i = 0; i < lines.length; i++) {
      need(lh);
      y -= lh;
      drawRuns(lines[i], i === 0 ? x + firstLineExtraX : x, y);
    }
  };

  const blocks = parseBlocks(md);
  const H_SIZE = { 1: 20, 2: 15.5, 3: 12.5, 4: 11 } as const;
  const H_BEFORE = { 1: 6, 2: 18, 3: 14, 4: 10 } as const;
  const H_AFTER = { 1: 10, 2: 9, 3: 6, 4: 4 } as const;
  const LH = 15.5; // body leading

  for (let bi = 0; bi < blocks.length; bi++) {
    const b = blocks[bi];
    switch (b.t) {
      case 'h': {
        const size = H_SIZE[b.level];
        const lh = size * 1.3;
        // every major section opens on a fresh sheet (a lone title above doesn't count)
        if (b.level === 2 && blocksOnPage.length && !(blocksOnPage.length === 1 && blocksOnPage[0] === 'h')) {
          newPage();
        }
        const spans = sanitize(b.spans).map((s) => ({ ...s, bold: true, italic: b.level === 4 ? true : s.italic }));
        const lines = wrapSpans(spans, (s) => ({ font: s.italic ? boldItalic : bold, size }), WIDTH);
        if (blocksOnPage.length) y -= H_BEFORE[b.level];
        need(lines.length * lh + 2.5 * LH); // keep the heading with its first lines
        flowLines(lines, MARGIN_X, lh);
        if (b.level <= 2) {
          y -= 7;
          need(1);
          page.drawLine({ start: { x: MARGIN_X, y }, end: { x: MARGIN_X + WIDTH, y }, thickness: 0.7, color: LINE });
        }
        y -= H_AFTER[b.level];
        break;
      }
      case 'p': {
        const lines = wrapSpans(sanitize(b.spans), bodyFont, WIDTH);
        need(Math.min(lines.length, 2) * LH);
        flowLines(lines, MARGIN_X, LH);
        y -= 7;
        break;
      }
      case 'li': {
        const indent = 14 + b.depth * 16;
        const markerText = clean(b.marker || (b.depth === 0 ? '\u2022' : '-'));
        const hang = Math.max(15, roman.widthOfTextAtSize(markerText, 11) + 5);
        const lines = wrapSpans(sanitize(b.spans), bodyFont, WIDTH - indent - hang);
        const h = lines.length * LH;
        // keep the whole item on one page when it can fit on one
        if (h > remaining() && h <= PAGE_H - MARGIN_TOP - MARGIN_BOTTOM) newPage();
        need(LH);
        y -= LH;
        drawRuns([{ text: markerText, font: roman, size: 11 }], MARGIN_X + indent, y);
        drawRuns(lines[0] ?? [], MARGIN_X + indent + hang, y);
        for (let i = 1; i < lines.length; i++) {
          need(LH);
          y -= LH;
          drawRuns(lines[i], MARGIN_X + indent + hang, y);
        }
        const next = blocks[bi + 1];
        y -= next && next.t === 'li' ? 3.5 : 8;
        break;
      }
      case 'code': {
        const size = 9;
        const lh = 12;
        const pad = 8;
        const lines = b.lines.map((l) => clean(l.replace(/\t/g, '    ')));
        let idx = 0;
        while (idx < lines.length) {
          if (remaining() < lh * 2 + pad * 2) newPage();
          const fit = Math.max(1, Math.min(lines.length - idx, Math.floor((remaining() - pad * 2) / lh)));
          const chunk = lines.slice(idx, idx + fit);
          const boxH = chunk.length * lh + pad * 2;
          page.drawRectangle({ x: MARGIN_X, y: y - boxH, width: WIDTH, height: boxH, color: CODE_BG });
          let by = y - pad;
          for (const l of chunk) {
            by -= lh;
            let text = l;
            while (text && mono.widthOfTextAtSize(text, size) > WIDTH - pad * 2) text = text.slice(0, -1);
            if (text) page.drawText(text, { x: MARGIN_X + pad, y: by + 2, size, font: mono, color: INK });
          }
          y -= boxH;
          idx += fit;
          if (idx < lines.length) newPage();
        }
        y -= 9;
        break;
      }
      case 'quote': {
        const inset = 16;
        const lines = wrapSpans(
          sanitize(b.spans).map((s) => ({ ...s, italic: true })),
          bodyFont,
          WIDTH - inset,
        );
        need(Math.min(lines.length, 2) * LH);
        const startY = y;
        const pageBefore = page;
        flowLines(lines, MARGIN_X + inset, LH);
        // the side bar only makes sense when the quote stayed on one page
        if (page === pageBefore) page.drawLine({ start: { x: MARGIN_X + 3, y: startY - 3 }, end: { x: MARGIN_X + 3, y: y - 2 }, thickness: 2, color: LINE });
        y -= 9;
        break;
      }
      case 'table': {
        const size = 9.5;
        const lh = 12.5;
        const padX = 6;
        const padY = 5;
        const cols = Math.max(...b.rows.map((r) => r.length));
        const natural = Array.from({ length: cols }, (_, c) =>
          Math.max(
            24,
            ...b.rows.map((r) => {
              const spans = sanitize(r[c] ?? []);
              return spans.reduce((a, s) => a + bodyFont(s).font.widthOfTextAtSize(s.text, size), 0) + padX * 2;
            }),
          ),
        );
        const total = natural.reduce((a, v) => a + v, 0);
        const colW = natural.map((wd) => (total > WIDTH ? (wd / total) * WIDTH : wd + (WIDTH - total) / cols));
        for (let ri = 0; ri < b.rows.length; ri++) {
          const isHead = ri === 0;
          const cellLines = colW.map((wd, c) =>
            wrapSpans(
              sanitize(b.rows[ri][c] ?? []).map((s) => ({ ...s, bold: isHead || s.bold })),
              (s) => ({ font: s.code ? mono : s.bold && s.italic ? boldItalic : s.bold ? bold : s.italic ? italic : roman, size: s.code ? size - 0.5 : size }),
              wd - padX * 2,
            ),
          );
          const rowH = Math.max(1, ...cellLines.map((ls) => ls.length)) * lh + padY * 2;
          if (rowH > remaining() && rowH <= PAGE_H - MARGIN_TOP - MARGIN_BOTTOM) newPage();
          let cx = MARGIN_X;
          for (let c = 0; c < cols; c++) {
            let cy = y - padY;
            for (const runs of cellLines[c]) {
              cy -= lh;
              drawRuns(runs, cx + padX, cy);
            }
            cx += colW[c];
          }
          y -= rowH;
          page.drawLine({ start: { x: MARGIN_X, y }, end: { x: MARGIN_X + WIDTH, y }, thickness: isHead ? 0.9 : 0.5, color: isHead ? MUTED : LINE });
        }
        y -= 10;
        break;
      }
      case 'hr': {
        need(14);
        y -= 7;
        page.drawLine({ start: { x: MARGIN_X, y }, end: { x: MARGIN_X + WIDTH, y }, thickness: 0.7, color: LINE });
        y -= 7;
        break;
      }
    }
    blocksOnPage.push(b.t);
  }

  return doc.save();
}
