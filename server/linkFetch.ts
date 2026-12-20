/**
 * Shared plumbing for link imports: validate a URL, fetch it with a size cap, timeout
 * and a redirect re-check. Private/loopback hosts are refused by default (SSRF guard);
 * LUMEN_ALLOW_LOCAL_LINKS=1 relaxes that for development and test fixtures only —
 * production deployments should never set it.
 */
import { HttpError } from './pdf.ts';

const MAX_BYTES = 8 * 1024 * 1024;
const TIMEOUT_MS = 15_000;

/** Read at call time so tests can flip it. */
function allowLocal(): boolean {
  return process.env.LUMEN_ALLOW_LOCAL_LINKS === '1';
}

/** Loopback, RFC1918, link-local, CGNAT-ish and .local-style names. */
export function isPrivateHostname(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') || h.endsWith('.internal')) return true;
  const v4 = h.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (v4) {
    const a = Number(v4[1]);
    const b = Number(v4[2]);
    if (a === 10 || a === 127 || a === 0 || (a === 100 && b >= 64 && b <= 127)) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 169 && b === 254) return true;
    return false;
  }
  if (h.includes(':')) {
    if (h === '::1' || h === '::') return true;
    if (/^f[cd]/.test(h)) return true; // unique local
    if (/^fe[89ab]/.test(h)) return true; // link local
    if (h.startsWith('::ffff:')) return isPrivateHostname(h.slice(7)); // v4-mapped
    return false;
  }
  return false;
}

export function assertFetchableUrl(raw: string): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new HttpError(400, 'That doesn’t look like a link.');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new HttpError(400, 'Only http and https links can be imported.');
  if (!allowLocal() && isPrivateHostname(url.hostname)) throw new HttpError(400, 'That host is private and can’t be imported.');
  return url;
}

export interface FetchedPage {
  url: string;
  text: string;
  contentType: string;
}

/** Fetch a page as text with every guard applied to the request and the final redirect. */
export async function fetchLinkText(rawUrl: string, accept = 'text/html,application/xhtml+xml,*/*;q=0.8'): Promise<FetchedPage> {
  const url = assertFetchableUrl(rawUrl);
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      redirect: 'follow',
      signal: ctrl.signal,
      headers: { accept, 'user-agent': 'Mozilla/5.0 (compatible; LumenLink/1.0)' },
    });
    if (!allowLocal() && res.url && isPrivateHostname(new URL(res.url).hostname)) throw new HttpError(400, 'That link redirects to a private address.');
    if (!res.ok) throw new HttpError(400, `Couldn’t fetch that link (HTTP ${res.status}).`);
    const declared = Number(res.headers.get('content-length') ?? 0);
    if (declared > MAX_BYTES) throw new HttpError(400, 'That page is too large to import.');
    const text = await res.text();
    if (text.length > MAX_BYTES) throw new HttpError(400, 'That page is too large to import.');
    return { url: res.url || url.toString(), text, contentType: (res.headers.get('content-type') ?? '').toLowerCase() };
  } catch (e) {
    if (e instanceof HttpError) throw e;
    if ((e as Error).name === 'AbortError' || (e as Error).name === 'TimeoutError') throw new HttpError(404, 'That link timed out.');
    throw new HttpError(400, 'Couldn’t reach that link.');
  } finally {
    clearTimeout(timer);
  }
}
