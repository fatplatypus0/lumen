/** Turning AI text into clean formula segments (no React/CSS here, so it can be unit-tested in Node). */

// ------------------------------------------------------------------ repair & tokenising

/** LaTeX commands whose first letter doubles as a JSON escape; older AI output may have them mangled. */
const MANGLED: Record<string, string[]> = {
  '\t': 'text textbf textit textrm times theta tau tan tanh to top tilde triangle therefore tfrac'.split(' '),
  '\f': 'frac forall flat'.split(' '),
  '\r': 'right rightarrow rightleftharpoons rho rangle rceil rfloor rm'.split(' '),
  '\b': 'beta bar binom bmod boxed bf big bigg bullet begin'.split(' '),
  '\n': 'neq nabla not neg notin nmid newline nexists'.split(' '),
};
const LETTER: Record<string, string> = { '\t': 't', '\f': 'f', '\r': 'r', '\b': 'b', '\n': 'n' };

function repair(s: string): string {
  return (
    s
      // TAB+"imes" → \times (JSON turned "\t" into a tab)
      .replace(/[\t\f\r\b\n]([a-zA-Z]+)/g, (m, w: string) => (MANGLED[m[0]]?.includes(LETTER[m[0]] + w) ? `\\${LETTER[m[0]]}${w}` : m))
      // \( … \) and \[ … \] → dollars
      .replace(/\\\[([\s\S]+?)\\\]/g, (_m, b: string) => `$$${b}$$`)
      .replace(/\\\(([\s\S]+?)\\\)/g, (_m, b: string) => `$${b}$`)
  );
}

export type Seg = { kind: 'text' | 'inline' | 'display'; v: string };

/** "$5 and $10" is money, not maths. */
const looksLikeMoney = (body: string) => /^\d/.test(body) && /\s[a-zA-Z]{2,}/.test(body) && !/[\\^_={}]/.test(body);

function matchBrace(s: string, open: number): number {
  let depth = 0;
  for (let i = open; i < s.length; i++) {
    if (s[i] === '{') depth++;
    else if (s[i] === '}' && --depth === 0) return i;
  }
  return -1;
}

export function segments(input: string): Seg[] {
  const s = repair(input);
  const out: Seg[] = [];
  let buf = '';
  const flush = () => {
    if (buf) out.push({ kind: 'text', v: buf });
    buf = '';
  };
  let i = 0;
  while (i < s.length) {
    const c = s[i];
    if (c === '\\' && s[i + 1] === '$') {
      buf += '$';
      i += 2;
      continue;
    }
    if (c === '$') {
      if (s[i + 1] === '$') {
        const end = s.indexOf('$$', i + 2);
        if (end > i + 2) {
          flush();
          out.push({ kind: 'display', v: s.slice(i + 2, end).trim() });
          i = end + 2;
          continue;
        }
      } else {
        let j = i + 1;
        while (j < s.length && !(s[j] === '$' && s[j - 1] !== '\\')) j++;
        const body = s.slice(i + 1, j);
        if (j < s.length && body.trim() && !/^\s/.test(body) && !body.includes('\n\n') && !looksLikeMoney(body)) {
          flush();
          out.push({ kind: 'inline', v: body.trim() });
          i = j + 1;
          continue;
        }
      }
      buf += '$'; // a lone dollar sign
      i++;
      continue;
    }
    if (s.startsWith('\\ce{', i)) {
      // chemistry written without the dollars
      const end = matchBrace(s, i + 3);
      if (end > 0) {
        flush();
        out.push({ kind: 'inline', v: s.slice(i, end + 1) });
        i = end + 1;
        continue;
      }
    }
    buf += c;
    i++;
  }
  flush();
  return out;
}

/** Markdown with every formula in clean $…$ / $$…$$ form and every other dollar escaped. */
export function normalizeMath(src: string): string {
  const segs = segments(src);
  return segs
    .map((g, k) => {
      if (g.kind === 'text') return g.v.replace(/\$/g, '\\$');
      if (g.kind === 'inline') return `$${g.v}$`;
      const before = k === 0 || /\n\s*$/.test(segs[k - 1].v);
      const after = k === segs.length - 1 || /^\s*\n/.test(segs[k + 1].v);
      return before && after ? `\n$$\n${g.v}\n$$\n` : `$$${g.v}$$`;
    })
    .join('');
}

