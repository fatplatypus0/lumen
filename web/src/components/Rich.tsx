/**
 * Text with formulas. AI-written study material uses LaTeX between dollar signs ($E = mc^2$, $\ce{NH3 + H2O}$);
 * this renders it with KaTeX (+ mhchem for chemistry) so it reads like a textbook instead of raw code.
 *
 *   <Md>{markdown}</Md>   full Markdown documents (study guide, Savant lessons)
 *   <Rich text={...} />   one line / short text (questions, options, flashcards, explanations)
 */
import { memo, type ReactNode } from 'react';
import ReactMarkdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import katex from 'katex';
import 'katex/contrib/mhchem';
import 'katex/dist/katex.min.css';
import { normalizeMath, segments } from '../math-text';

// ------------------------------------------------------------------ rendering
const cache = new Map<string, string>();
function tex(src: string, display: boolean): string {
  const key = (display ? 'D' : 'I') + src;
  let html = cache.get(key);
  if (html === undefined) {
    html = katex.renderToString(src, { displayMode: display, throwOnError: false, strict: 'ignore', trust: false, output: 'htmlAndMathml' });
    if (cache.size > 2000) cache.clear();
    cache.set(key, html);
  }
  return html;
}

export function MathTex({ src, display = false }: { src: string; display?: boolean }) {
  return <span className={display ? 'math-display-block' : 'math-inline'} dangerouslySetInnerHTML={{ __html: tex(src, display) }} />;
}

const HINT = /\$|\\[a-zA-Z([]|[\t\f\b]/;

const mathComponents: Components = {
  code: ({ className, children }) => {
    const cls = className ?? '';
    if (cls.includes('math-display')) return <MathTex src={String(children)} display />;
    if (cls.includes('math-inline')) return <MathTex src={String(children)} />;
    return <code className={className}>{children}</code>;
  },
  pre: ({ node, children }) => {
    const first = node?.children?.[0];
    const cls = first && 'properties' in first ? String((first.properties as { className?: unknown }).className ?? '') : '';
    return cls.includes('math-display') ? <>{children}</> : <pre>{children}</pre>;
  },
};

const remarkPlugins = [remarkGfm, remarkMath];

/** Full Markdown document with formulas. */
export const Md = memo(function Md({ children, components }: { children: string; components?: Components }) {
  return (
    <ReactMarkdown remarkPlugins={remarkPlugins} components={{ ...mathComponents, ...components }}>
      {normalizeMath(children ?? '')}
    </ReactMarkdown>
  );
});

/** **bold** inside short texts. */
function plain(text: string, key: string | number): ReactNode {
  if (!text.includes('**')) return text;
  return text.split(/(\*\*[^*]+\*\*)/g).map((p, i) => (/^\*\*[^*]+\*\*$/.test(p) ? <b key={`${key}-${i}`}>{p.slice(2, -2)}</b> : p));
}

/** Short text (no Markdown blocks) with formulas: safe drop-in for `{text}`. */
export const Rich = memo(function Rich({ text }: { text: string | number | null | undefined }) {
  if (text === null || text === undefined) return null;
  const s = String(text);
  if (!HINT.test(s)) return <>{plain(s, 0)}</>;
  return (
    <>
      {segments(s).map((g, i) =>
        g.kind === 'text' ? <span key={i}>{plain(g.v, i)}</span> : <MathTex key={i} src={g.v} display={g.kind === 'display'} />,
      )}
    </>
  );
});
