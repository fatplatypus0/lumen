/** Markdown → PDF, built in-app with pdf-lib.
 *
 * Browser print pipelines proved unreliable for study documents (Firefox slices
 * lines mid-glyph inside table-based print frames), so the Guide export draws
 * its own pages: every `##` section starts on a fresh sheet, list items and
 * code lines never split mid-line, and the only chrome is a small Lumen mark
 * on the first page.
 *
 * The typography mirrors the app's reading view (`.prose-doc`, 1px = 0.75pt):
 * Newsreader 13.1pt body on a 22.3pt line, semibold runs in full ink, 18pt
 * section headings over a hairline rule, uppercase Inter crossheads, faint
 * list markers, amber quote bars. Pass the real font bytes via `opts.fonts`
 * (see docFonts.ts); without them it falls back to the built-in Times family.
 * Pure module — no DOM — so it unit-tests in Node.
 */
import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFPage } from 'pdf-lib';
import { normalizeMath, segments } from './math-text';

// ------------------------------------------------------------------ page geometry (from the print stylesheet)

const PAGE_W = 612; // US Letter, points
const PAGE_H = 792;
const WIDTH = 464; // measured from the browser-print export: 463.5pt column
const MARGIN_X = (PAGE_W - WIDTH) / 2;
const MARGIN_TOP = 64;
const MARGIN_BOTTOM = 70;

const INK = rgb(0, 0, 0); // headings & strong runs
const INK2 = rgb(0.133, 0.133, 0.133); // body — #222, as the print stylesheet sets it
const MUTED = rgb(0.333, 0.333, 0.333); // #555
const LINE = rgb(0.867, 0.867, 0.867); // #ddd
const FAINT = rgb(0.431, 0.416, 0.392); // #6e6a64 — the app's warm list-marker tone (matches --color-faint)
const SUNK = rgb(0.937, 0.929, 0.906); // #efede7 — warm code background
const AMBER = rgb(0.941, 0.773, 0.235); // #f0c53c — blockquote bar

const BODY = 13.1; // 17.5px
const BODY_LH = 22.3; // leading 1.7

// ------------------------------------------------------------------ inline markdown → styled spans

export type Span = { text: string; bold?: boolean; italic?: boolean; code?: boolean };

const INLINE = /(`+)(.+?)\1|\*\*\*(.+?)\*\*\*|\*\*(.+?)\*\*|\*([^*\n]+)\*|___(.+?)___|__(.+?)__|(?<![a-zA-Z0-9])_([^_\n]+)_(?![a-zA-Z0-9])|~~(.+?)~~|!\[([^\]]*)\]\([^)]*\)|\[([^\]]+)\]\(([^)]*)\)/;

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

// ------------------------------------------------------------------ charset sanitising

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

type Style = { font: PDFFont; size: number; color?: ReturnType<typeof rgb>; bg?: boolean };
type Run = Style & { text: string };

/** Some fonts carry glyphs the engine cannot lay out (e.g. broken ligature
 * tables crashing on "->"). Measuring char-by-char skips the ligature lookup,
 * so a bad glyph can never take the whole export down. */
function widthOf(font: PDFFont, text: string, size: number): number {
  try {
    return font.widthOfTextAtSize(text, size);
  } catch {
    let w = 0;
    for (const ch of text) {
      try {
        w += font.widthOfTextAtSize(ch, size);
      } catch {
        w += size * 0.55;
      }
    }
    return w;
  }
}

function wrapSpans(spans: Span[], pick: (s: Span) => Style, width: number): Run[][] {
  const lines: Run[][] = [];
  let line: Run[] = [];
  let used = 0;
  const push = () => {
    if (line.length) lines.push(line);
    line = [];
    used = 0;
  };
  for (const span of spans) {
    const style = pick(span);
    const { font, size } = style;
    for (const word of span.text.split(/(\s+)/)) {
      if (!word) continue;
      let w = widthOf(font, word, size);
      if (/^\s+$/.test(word)) {
        if (line.length) {
          line.push({ ...style, text: ' ', bg: false });
          used += widthOf(font, ' ', size);
        }
        continue;
      }
      if (used + w > width && line.length) push();
      // a single word wider than the column: hard-split
      let rest = word;
      while (w > width && rest.length > 1) {
        let cut = rest.length - 1;
        while (cut > 1 && widthOf(font, rest.slice(0, cut), size) > width) cut--;
        lines.push([{ ...style, text: rest.slice(0, cut) }]);
        rest = rest.slice(cut);
        w = widthOf(font, rest, size);
      }
      line.push({ ...style, text: rest });
      used += w;
    }
  }
  // drop a trailing space run
  while (line.length && line[line.length - 1].text === ' ') line.pop();
  push();
  return lines;
}

// ------------------------------------------------------------------ fonts

/** Raw font bytes for the app's reading typography (Newsreader/Inter/JetBrains Mono). */
export type DocFontBytes = {
  serif: Uint8Array;
  serifItalic: Uint8Array;
  serifSemi: Uint8Array;
  serifSemiItalic: Uint8Array;
  serifMedium: Uint8Array;
  sans: Uint8Array;
  sansSemi: Uint8Array;
  mono: Uint8Array;
};

type FontSet = {
  body: PDFFont; // regular body serif
  italic: PDFFont;
  semi: PDFFont; // strong runs & bold headings
  semiItalic: PDFFont;
  medium: PDFFont; // h1/h2 — the app's 450–500 weight
  sans: PDFFont; // tables
  sansSemi: PDFFont; // crossheads (h3), table headers
  mono: PDFFont;
};

async function embedFonts(doc: PDFDocument, bytes?: DocFontBytes): Promise<FontSet> {
  if (bytes) {
    try {
      const fontkit = (await import('@pdf-lib/fontkit')).default;
      doc.registerFontkit(fontkit);
      const embed = (b: Uint8Array) => doc.embedFont(b, { subset: true });
      // Inter & JetBrains Mono build letters from composite glyphs, which the
      // subsetter mangles (dropped glyphs in pdf.js) — embed those two whole.
      const embedWhole = (b: Uint8Array) => doc.embedFont(b, { subset: false });
      const [body, italic, semi, semiItalic, medium, sans, sansSemi, mono] = await Promise.all([
        embed(bytes.serif),
        embed(bytes.serifItalic),
        embed(bytes.serifSemi),
        embed(bytes.serifSemiItalic),
        embed(bytes.serifMedium),
        embedWhole(bytes.sans),
        embedWhole(bytes.sansSemi),
        embedWhole(bytes.mono),
      ]);
      return { body, italic, semi, semiItalic, medium, sans, sansSemi, mono };
    } catch {
      /* fall through to the standard family — a readable PDF beats a failed export */
    }
  }
  const [body, italic, semi, semiItalic, sans, sansSemi, mono] = await Promise.all([
    doc.embedFont(StandardFonts.TimesRoman),
    doc.embedFont(StandardFonts.TimesRomanItalic),
    doc.embedFont(StandardFonts.TimesRomanBold),
    doc.embedFont(StandardFonts.TimesRomanBoldItalic),
    doc.embedFont(StandardFonts.Helvetica),
    doc.embedFont(StandardFonts.HelveticaBold),
    doc.embedFont(StandardFonts.Courier),
  ]);
  return { body, italic, semi, semiItalic, medium: semi, sans, sansSemi, mono };
}

// ------------------------------------------------------------------ the generator

export async function markdownToPdf(md: string, opts: { title?: string; fonts?: DocFontBytes } = {}): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  if (opts.title) doc.setTitle(opts.title);
  doc.setProducer('Lumen');
  doc.setCreator('Lumen');

  const F = await embedFonts(doc, opts.fonts);

  const charset = new Set<number>(F.body.getCharacterSet());
  const clean = makeSanitizer(charset);
  const sanitize = (spans: Span[]): Span[] => spans.map((s) => ({ ...s, text: clean(s.text) })).filter((s) => s.text.length > 0);

  /** Body text: strong runs step up to full ink, exactly like `.prose-doc strong`. */
  const bodyFont = (s: Span): Style =>
    s.code
      ? { font: F.mono, size: 9.8, color: INK2, bg: true }
      : {
          font: s.bold && s.italic ? F.semiItalic : s.bold ? F.semi : s.italic ? F.italic : F.body,
          size: BODY,
          color: s.bold ? INK : INK2,
        };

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
    const s = 12 / 102; // logo height ≈ 12pt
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
    page.drawText('Lumen', { x: MARGIN_X + 110 * s + 6, y: top - 12 + 2.2, size: 11, font: F.medium, color: INK });
    y -= 12 + 30;
  }

  const drawRuns = (runs: Run[], x: number, baseline: number, tracking = 0) => {
    let cx = x;
    for (const r of runs) {
      if (r.bg && r.text.trim()) {
        const w = widthOf(r.font, r.text, r.size);
        page.drawRectangle({ x: cx - 1.5, y: baseline - 2.8, width: w + 3, height: r.size + 5.6, color: SUNK });
      }
      if (tracking === 0) {
        try {
          page.drawText(r.text, { x: cx, y: baseline, size: r.size, font: r.font, color: r.color ?? INK2 });
          cx += widthOf(r.font, r.text, r.size);
          continue;
        } catch {
          /* a glyph the font cannot lay out — fall through to per-char drawing,
             which skips ligature lookups and drops only the one bad glyph */
        }
      }
      for (const ch of r.text) {
        try {
          page.drawText(ch, { x: cx, y: baseline, size: r.size, font: r.font, color: r.color ?? INK2 });
        } catch {
          /* skip just this glyph */
        }
        cx += widthOf(r.font, ch, r.size) + tracking;
      }
    }
  };

  /** Draw wrapped lines starting at the cursor, breaking pages between lines. */
  const flowLines = (lines: Run[][], x: number, lh: number, tracking = 0) => {
    for (const runs of lines) {
      need(lh);
      y -= lh;
      drawRuns(runs, x, y, tracking);
    }
  };

  const blocks = parseBlocks(md);

  for (let bi = 0; bi < blocks.length; bi++) {
    const b = blocks[bi];
    switch (b.t) {
      case 'h': {
        // every major section opens on a fresh sheet (a lone title above doesn't count)
        if (b.level === 2 && blocksOnPage.length && !(blocksOnPage.length === 1 && blocksOnPage[0] === 'h')) {
          newPage();
        }
        const spans = sanitize(b.spans);
        if (b.level === 1) {
          // .prose-doc h1 — 34px/25.5pt, weight 450, full ink
          const lines = wrapSpans(
            spans.map((s) => ({ ...s, bold: false })),
            (s) => ({ font: s.italic ? F.semiItalic : F.medium, size: 25.5, color: INK }),
            WIDTH,
          );
          if (blocksOnPage.length) y -= 8;
          need(lines.length * 31 + 2 * BODY_LH);
          flowLines(lines, MARGIN_X, 31, -0.3);
          y -= 18; // mb-6
        } else if (b.level === 2) {
          // .prose-doc h2 — 24px/18pt medium over a hairline rule
          const lines = wrapSpans(
            spans.map((s) => ({ ...s, bold: false })),
            (s) => ({ font: s.italic ? F.semiItalic : F.medium, size: 18, color: INK }),
            WIDTH,
          );
          if (blocksOnPage.length) y -= 30; // mt-10
          need(lines.length * 24 + 6 + 2 * BODY_LH);
          flowLines(lines, MARGIN_X, 24);
          y -= 6; // pb-2
          page.drawLine({ start: { x: MARGIN_X, y }, end: { x: MARGIN_X + WIDTH, y }, thickness: 0.8, color: LINE });
          y -= 9; // mb-3
        } else if (b.level === 3) {
          // .prose-doc h3 — uppercase Inter crosshead, letterspaced
          const lines = wrapSpans(
            spans.map((s) => ({ ...s, text: s.text.toUpperCase() })),
            () => ({ font: F.sansSemi, size: 10.5, color: INK }),
            WIDTH - 20,
          );
          if (blocksOnPage.length) y -= 21; // mt-7
          need(lines.length * 15 + 2 * BODY_LH);
          flowLines(lines, MARGIN_X, 15, 0.63);
          y -= 6; // mb-2
        } else {
          const lines = wrapSpans(spans, (s) => ({ font: s.italic ? F.semiItalic : F.semi, size: BODY, color: INK }), WIDTH);
          if (blocksOnPage.length) y -= 14;
          need(lines.length * BODY_LH + 2 * BODY_LH);
          flowLines(lines, MARGIN_X, BODY_LH);
          y -= 4;
        }
        break;
      }
      case 'p': {
        const lines = wrapSpans(sanitize(b.spans), bodyFont, WIDTH);
        need(Math.min(lines.length, 2) * BODY_LH);
        flowLines(lines, MARGIN_X, BODY_LH);
        y -= 10.5; // my-3.5
        break;
      }
      case 'li': {
        const textX = MARGIN_X + 18 * (b.depth + 1); // pl-6 per level
        const markerText = clean(b.marker || '\u2022');
        const lines = wrapSpans(sanitize(b.spans), bodyFont, WIDTH - (textX - MARGIN_X));
        const h = lines.length * BODY_LH;
        // keep the whole item on one page when it can fit on one
        if (h > remaining() && h <= PAGE_H - MARGIN_TOP - MARGIN_BOTTOM) newPage();
        need(BODY_LH);
        y -= BODY_LH;
        // faint marker, hung outside the text like the app's list-disc
        const mw = b.marker ? widthOf(F.body, markerText, BODY) : 0;
        drawRuns([{ text: markerText, font: F.body, size: BODY, color: FAINT }], b.marker ? textX - mw - 7 : textX - 13, y);
        drawRuns(lines[0] ?? [], textX, y);
        for (let i = 1; i < lines.length; i++) {
          need(BODY_LH);
          y -= BODY_LH;
          drawRuns(lines[i], textX, y);
        }
        const next = blocks[bi + 1];
        y -= next && next.t === 'li' ? 6 : 10.5; // space-y-1.5 within, my-3.5 after
        break;
      }
      case 'code': {
        const size = 9.8;
        const lh = 14.5;
        const pad = 10;
        const lines = b.lines.map((l) => clean(l.replace(/\t/g, '    ')));
        let idx = 0;
        while (idx < lines.length) {
          if (remaining() < lh * 2 + pad * 2) newPage();
          const fit = Math.max(1, Math.min(lines.length - idx, Math.floor((remaining() - pad * 2) / lh)));
          const chunk = lines.slice(idx, idx + fit);
          const boxH = chunk.length * lh + pad * 2;
          page.drawRectangle({ x: MARGIN_X, y: y - boxH, width: WIDTH, height: boxH, color: SUNK });
          let by = y - pad;
          for (const l of chunk) {
            by -= lh;
            let text = l;
            while (text && widthOf(F.mono, text, size) > WIDTH - pad * 2) text = text.slice(0, -1);
            if (text) drawRuns([{ text, font: F.mono, size, color: INK2 }], MARGIN_X + pad, by + 3);
          }
          y -= boxH;
          idx += fit;
          if (idx < lines.length) newPage();
        }
        y -= 10.5;
        break;
      }
      case 'quote': {
        // .prose-doc blockquote — amber bar, italic, muted
        const inset = 12; // pl-4
        const lines = wrapSpans(
          sanitize(b.spans).map((s) => ({ ...s, italic: true })),
          (s) => ({ font: s.bold ? F.semiItalic : F.italic, size: BODY, color: MUTED }),
          WIDTH - inset,
        );
        y -= 4.5; // part of my-5, on top of the previous block's own margin
        need(Math.min(lines.length, 2) * BODY_LH);
        const startY = y;
        const pageBefore = page;
        flowLines(lines, MARGIN_X + inset, BODY_LH);
        // the side bar only makes sense when the quote stayed on one page
        if (page === pageBefore) page.drawRectangle({ x: MARGIN_X, y: y - 3.5, width: 1.5, height: startY - y - 1, color: AMBER });
        y -= 15; // my-5
        break;
      }
      case 'table': {
        // .prose-doc table — Inter, uppercase headers, hairline rows
        const size = 10.1;
        const lh = 14.5;
        const padX = 9;
        const padY = 7;
        const cols = Math.max(...b.rows.map((r) => r.length));
        const cellStyle = (s: Span, head: boolean): Style =>
          s.code ? { font: F.mono, size: size - 0.8, color: INK2 } : head ? { font: F.sansSemi, size: 8.3, color: MUTED } : { font: s.bold ? F.sansSemi : F.sans, size, color: INK2 };
        const natural = Array.from({ length: cols }, (_, c) =>
          Math.max(
            30,
            ...b.rows.map((r, ri) => {
              const spans = sanitize(r[c] ?? []);
              return (
                spans.reduce((a, s) => {
                  const st = cellStyle(s, ri === 0);
                  return a + widthOf(st.font, ri === 0 ? s.text.toUpperCase() : s.text, st.size);
                }, 0) +
                padX * 2
              );
            }),
          ),
        );
        const total = natural.reduce((a, v) => a + v, 0);
        const colW = natural.map((wd) => (total > WIDTH ? (wd / total) * WIDTH : wd + (WIDTH - total) / cols));
        y -= 7.5; // part of my-6
        for (let ri = 0; ri < b.rows.length; ri++) {
          const isHead = ri === 0;
          const cellLines = colW.map((wd, c) =>
            wrapSpans(
              sanitize(b.rows[ri][c] ?? []).map((s) => (isHead ? { ...s, text: s.text.toUpperCase() } : s)),
              (s) => cellStyle(s, isHead),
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
              drawRuns(runs, cx + padX, cy + 3, isHead ? 0.5 : 0);
            }
            cx += colW[c];
          }
          y -= rowH;
          page.drawLine({ start: { x: MARGIN_X, y }, end: { x: MARGIN_X + WIDTH, y }, thickness: isHead ? 1.2 : 0.6, color: isHead ? INK : LINE });
        }
        y -= 18; // my-6
        break;
      }
      case 'hr': {
        need(30);
        y -= 15; // my-8-ish, shared with neighbours
        page.drawLine({ start: { x: MARGIN_X, y }, end: { x: MARGIN_X + WIDTH, y }, thickness: 0.8, color: LINE });
        y -= 15;
        break;
      }
    }
    blocksOnPage.push(b.t);
  }

  return doc.save();
}
