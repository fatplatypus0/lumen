/**
 * Article extraction: turn a page's HTML into clean study text using readability-style
 * heuristics on a real DOM (linkedom) — drop chrome (nav/header/footer/ads/scripts),
 * pick the container with the most paragraph text, then walk its blocks in order.
 */
import { parseHTML } from 'linkedom';
import { HttpError } from './pdf.ts';

const CHROME_SELECTOR = [
  'script',
  'style',
  'noscript',
  'template',
  'svg',
  'iframe',
  'form',
  'button',
  'nav',
  'header',
  'footer',
  'aside',
  '[role="navigation"]',
  '[role="banner"]',
  '[role="contentinfo"]',
  '[role="dialog"]',
  '[aria-hidden="true"]',
].join(',');

const BLOCK_SELECTOR = 'p, h1, h2, h3, h4, h5, h6, li, blockquote, pre, td, figcaption';
const MIN_CHARS = 400;

function metaContent(doc: Document, ...selectors: string[]): string {
  for (const sel of selectors) {
    const el = doc.querySelector(sel);
    const v = el?.getAttribute('content')?.trim();
    if (v) return v;
  }
  return '';
}

/** "Page title — Site Name" → "Page title" (only when the suffix looks like a site label). */
export function cleanTitle(raw: string): string {
  const t = raw.trim().replace(/\s+/g, ' ');
  const parts = t.split(/\s+[|–—·]\s+/);
  if (parts.length >= 2) {
    const last = parts[parts.length - 1];
    // keep the longest meaningful part: site suffixes are usually short
    if (last.length <= 40 && parts[0].length >= 8) return parts.slice(0, -1).join(' | ').trim();
  }
  return t;
}

export function extractArticle(html: string): { title: string; text: string } {
  const { window, document } = parseHTML(html);
  void window;

  for (const el of Array.from(document.querySelectorAll(CHROME_SELECTOR))) el.remove();

  const title = cleanTitle(metaContent(document, 'meta[property="og:title"]', 'meta[name="twitter:title"]') || document.querySelector('h1')?.textContent || document.title || '');

  // Score every plausible container by how much paragraph text it holds directly.
  const candidates = Array.from(document.querySelectorAll('article, main, [role="main"], .post-content, .article-body, .markdown-body, #content, body'));
  let best: Element | null = null;
  let bestScore = 0;
  for (const cand of candidates) {
    const paras = Array.from(cand.querySelectorAll('p'));
    const textLen = paras.reduce((n, p) => n + p.textContent.trim().length, 0);
    const score = textLen * (cand.tagName === 'ARTICLE' || cand.tagName === 'MAIN' ? 1.5 : 1);
    if (score > bestScore) {
      bestScore = score;
      best = cand;
    }
  }
  if (!best || bestScore < MIN_CHARS) {
    // fall back: any body text at all, else give up with a helpful error
    const bodyText = document.body?.textContent.trim() ?? '';
    if (bodyText.length < MIN_CHARS) throw new HttpError(400, 'Couldn’t find an article on that page — try pasting the text instead.');
    best = document.body;
  }

  const blocks: string[] = [];
  for (const el of Array.from(best.querySelectorAll(BLOCK_SELECTOR))) {
    // skip nested blocks double-counted inside a list item / cell we already took
    if (el.parentElement && el.parentElement.closest(BLOCK_SELECTOR)) continue;
    const t = el.textContent.replace(/\s+/g, ' ').trim();
    if (t) blocks.push(/^H[1-6]$/.test(el.tagName) ? t : t);
  }
  const text = blocks
    .join('\n\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  if (text.length < MIN_CHARS) throw new HttpError(400, 'That page doesn’t have enough readable text to import — try pasting it instead.');
  // a titleless page is still importable — the route falls back to the hostname
  return { title, text };
}
