// @vitest-environment node
/**
 * Link import: SSRF guards, article extraction from a real DOM, YouTube player-response
 * parsing and cue→paragraph shaping. Network is stubbed — the fetch layer is tested
 * separately from the extractors, exactly as the route composes them.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { HttpError } from '../pdf.ts';
import { assertFetchableUrl, fetchLinkText, isPrivateHostname } from '../linkFetch.ts';
import { cleanTitle, extractArticle } from '../article.ts';
import { cuesToText, isYouTubeUrl, pickTrack, playerResponseFrom, youtubeVideoId } from '../youtube.ts';

const realFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = realFetch;
  delete process.env.LUMEN_ALLOW_LOCAL_LINKS;
});

function stubFetch(handler: (url: string) => { status?: number; body?: string; headers?: Record<string, string>; url?: string }): void {
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const r = handler(url);
    const res = new Response(r.body ?? '', {
      status: r.status ?? 200,
      headers: r.headers ?? { 'content-type': 'text/html; charset=utf-8' },
    });
    if (r.url) Object.defineProperty(res, 'url', { value: r.url });
    return res;
  }) as typeof fetch;
}

describe('SSRF guard', () => {
  it('blocks private and loopback hosts by default', () => {
    expect(isPrivateHostname('localhost')).toBe(true);
    expect(isPrivateHostname('127.0.0.1')).toBe(true);
    expect(isPrivateHostname('10.1.2.3')).toBe(true);
    expect(isPrivateHostname('192.168.1.9')).toBe(true);
    expect(isPrivateHostname('172.20.0.5')).toBe(true);
    expect(isPrivateHostname('169.254.1.1')).toBe(true);
    expect(isPrivateHostname('100.64.0.1')).toBe(true);
    expect(isPrivateHostname('[::1]')).toBe(true);
    expect(isPrivateHostname('::ffff:192.168.0.1')).toBe(true);
    expect(isPrivateHostname('printer.local')).toBe(true);
    expect(isPrivateHostname('example.com')).toBe(false);
    expect(isPrivateHostname('93.184.216.34')).toBe(false);
    expect(() => assertFetchableUrl('https://example.com/a')).not.toThrow();
    expect(() => assertFetchableUrl('http://127.0.0.1/x')).toThrow(/private/);
    expect(() => assertFetchableUrl('http://localhost:3000/')).toThrow(/private/);
    expect(() => assertFetchableUrl('ftp://example.com/')).toThrow(/http/);
    expect(() => assertFetchableUrl('nonsense')).toThrow(/link/);
  });

  it('allows local hosts only with LUMEN_ALLOW_LOCAL_LINKS=1', () => {
    process.env.LUMEN_ALLOW_LOCAL_LINKS = '1';
    expect(() => assertFetchableUrl('http://127.0.0.1:8899/page')).not.toThrow();
  });

  it('applies the guard to redirect targets too', async () => {
    stubFetch(() => ({ url: 'http://127.0.0.1/steal', body: 'x' }));
    await expect(fetchLinkText('https://example.com/ok')).rejects.toThrow(/redirects to a private/);
    delete process.env.LUMEN_ALLOW_LOCAL_LINKS;
  });

  it('surfaces timeouts and HTTP failures as friendly errors', async () => {
    stubFetch(() => ({ status: 404, body: 'nope' }));
    await expect(fetchLinkText('https://example.com/missing')).rejects.toThrow(/HTTP 404/);
    globalThis.fetch = (async () => {
      const err = new Error('aborted');
      err.name = 'AbortError';
      throw err;
    }) as typeof fetch;
    await expect(fetchLinkText('https://example.com/slow')).rejects.toThrow(/timed out/);
  });

  it('refuses oversized payloads', async () => {
    stubFetch(() => ({ body: 'x'.repeat(8 * 1024 * 1024 + 1), headers: { 'content-type': 'text/html' } }));
    await expect(fetchLinkText('https://example.com/huge')).rejects.toThrow(/too large/);
  });
});

describe('extractArticle', () => {
  const page = `<!doctype html><html><head>
    <title>Photosynthesis Basics — Science Hub</title>
    <meta property="og:title" content="Photosynthesis Basics">
  </head><body>
    <nav><a href="/">Home</a> <a href="/about">About</a> <a href="/login">Log in</a></nav>
    <header><h1>Photosynthesis Basics</h1></header>
    <div class="sidebar"><p>Advertisement: buy lamps for plants now!</p></div>
    <article>
      <p>Photosynthesis converts light energy into chemical energy stored in glucose. It takes place mainly in the chloroplasts of plant cells, using chlorophyll to capture sunlight.</p>
      <p>The overall equation is carbon dioxide plus water plus light producing glucose and oxygen. The light-dependent reactions occur in the thylakoid membrane and generate ATP and NADPH.</p>
      <p>The Calvin cycle then fixes carbon dioxide into sugar molecules in the stroma. Together these stages let plants grow, and every food chain on Earth depends on them.</p>
      <h2>Why it matters</h2>
      <p>Without photosynthesis there would be no oxygen in the atmosphere and no fossil fuels either, since coal and oil are the remains of ancient photosynthetic organisms.</p>
      <p>Crops are bred and engineered to photosynthesize more efficiently, which is one of the most promising routes to feeding a growing population on a warming planet with less land and less water available.</p>
    </article>
    <footer><p>© Science Hub. All rights reserved. Privacy Policy. Terms of Service.</p></footer>
  </body></html>`;

  it('keeps the article and drops chrome', () => {
    const { title, text } = extractArticle(page);
    expect(title).toBe('Photosynthesis Basics');
    expect(text).toContain('converts light energy');
    expect(text).toContain('Calvin cycle');
    expect(text).not.toContain('buy lamps');
    expect(text).not.toContain('Privacy Policy');
    expect(text).not.toContain('Log in');
  });

  it('keeps headings in reading order', () => {
    const { text } = extractArticle(page);
    expect(text.indexOf('Why it matters')).toBeGreaterThan(text.indexOf('Calvin cycle'));
  });

  it('rejects pages without a readable article', () => {
    expect(() => extractArticle('<html><body><p>Too short.</p></body></html>')).toThrow(HttpError);
    expect(() => extractArticle('<html><body>' + '<p>Filler sentence for the length threshold, '.repeat(30) + '</p></body></html>')).not.toThrow();
  });

  it('trims site suffixes from titles but keeps real separators', () => {
    expect(cleanTitle('Deep dive: neural nets — ML Blog')).toBe('Deep dive: neural nets');
    expect(cleanTitle('Chapter 5: The Cell | Biology Textbook')).toBe('Chapter 5: The Cell');
  });
});

describe('youtube', () => {
  it('recognises watch, short and share links', () => {
    expect(isYouTubeUrl('https://www.youtube.com/watch?v=abc12345678')).toBe(true);
    expect(isYouTubeUrl('https://youtu.be/abc12345678')).toBe(true);
    expect(isYouTubeUrl('https://www.youtube.com/shorts/abc12345678')).toBe(true);
    expect(isYouTubeUrl('https://www.youtube.com/feed/trending')).toBe(false);
    expect(isYouTubeUrl('https://example.com/watch?v=x')).toBe(false);
    expect(youtubeVideoId('https://youtu.be/abc12345678?t=10')).toBe('abc12345678');
    expect(youtubeVideoId('https://www.youtube.com/watch?v=abc12345678')).toBe('abc12345678');
  });

  it('parses ytInitialPlayerResponse with a balanced brace scan', () => {
    const page = `<script>var other = {"a": 1};</script>
      <script>ytInitialPlayerResponse = {"captions":{"playerCaptionsTracklistRenderer":{"captionTracks":[{"baseUrl":"https://x/caps","languageCode":"en"}]}},"videoDetails":{"title":"Demo {with} braces"}};</script>`;
    const pr = playerResponseFrom(page)!;
    expect((pr.videoDetails as { title: string }).title).toBe('Demo {with} braces');
    expect(playerResponseFrom('<html>nothing here</html>')).toBeNull();
  });

  it('prefers English manual captions over auto-generated ones', () => {
    const tracks = [
      { baseUrl: 'u', languageCode: 'de' },
      { baseUrl: 'a', languageCode: 'en', kind: 'asr' },
      { baseUrl: 'm', languageCode: 'en' },
    ];
    expect(pickTrack(tracks).baseUrl).toBe('m');
    expect(pickTrack([{ baseUrl: 'd', languageCode: 'de' }]).baseUrl).toBe('d');
    expect(() => pickTrack([])).toThrow(/no captions/);
  });

  it('shapes cues into readable paragraphs', () => {
    const text = cuesToText(['One. Two. Three.', 'Four!', '   ', 'Five and final.']);
    expect(text).toContain('One. Two. Three.');
    expect(text).toContain('Five and final.');
    expect(text.split('\n\n').length).toBeGreaterThanOrEqual(2);
    expect(cuesToText([])).toBe('');
  });
});
