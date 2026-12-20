/**
 * YouTube transcripts: read the watch page's embedded player response for the
 * caption tracks, pick the best track (English manual > English auto > any), then
 * pull the cues — JSON3 when available, the plain XML transcript otherwise.
 * No API key involved; everything comes from the public watch page.
 */
import { HttpError } from './pdf.ts';
import { fetchLinkText } from './linkFetch.ts';
import { cleanTitle } from './article.ts';

interface CaptionTrack {
  baseUrl: string;
  languageCode?: string;
  name?: { simpleText?: string; runs?: { text: string }[] };
  kind?: string;
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

function decodeEntities(s: string): string {
  return s.replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z]+);/g, (m, body: string) => {
    if (body[0] === '#') {
      const code = body[1] === 'x' || body[1] === 'X' ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : m;
    }
    return ENTITIES[body] ?? m;
  });
}

export function isYouTubeUrl(raw: string): boolean {
  try {
    const u = new URL(raw);
    const h = u.hostname.replace(/^www\.|^m\./, '');
    if (h === 'youtu.be') return u.pathname.length > 1;
    if (h === 'youtube.com' || h === 'youtube-nocookie.com') {
      return u.pathname.startsWith('/watch') || u.pathname.startsWith('/shorts/') || u.pathname.startsWith('/embed/');
    }
    return false;
  } catch {
    return false;
  }
}

export function youtubeVideoId(raw: string): string | null {
  try {
    const u = new URL(raw);
    const h = u.hostname.replace(/^www\.|^m\./, '');
    if (h === 'youtu.be') return u.pathname.slice(1).split('/')[0] || null;
    const v = u.searchParams.get('v');
    if (v) return v;
    const m = u.pathname.match(/^\/(?:shorts|embed)\/([\w-]{6,})/);
    return m?.[1] ?? null;
  } catch {
    return null;
  }
}

/** Pull `ytInitialPlayerResponse = {...};` out of the watch page with a balanced-brace scan. */
export function playerResponseFrom(pageHtml: string): Record<string, unknown> | null {
  const marker = 'ytInitialPlayerResponse';
  let idx = pageHtml.indexOf(marker);
  while (idx !== -1) {
    const eq = pageHtml.indexOf('=', idx);
    if (eq !== -1 && eq - idx < marker.length + 3) {
      const start = pageHtml.indexOf('{', eq);
      if (start !== -1) {
        let depth = 0;
        let inStr = false;
        let esc = false;
        for (let i = start; i < pageHtml.length; i++) {
          const ch = pageHtml[i];
          if (inStr) {
            if (esc) esc = false;
            else if (ch === '\\') esc = true;
            else if (ch === '"') inStr = false;
            continue;
          }
          if (ch === '"') inStr = true;
          else if (ch === '{') depth++;
          else if (ch === '}') {
            depth--;
            if (depth === 0) {
              try {
                return JSON.parse(pageHtml.slice(start, i + 1)) as Record<string, unknown>;
              } catch {
                break;
              }
            }
          }
        }
      }
    }
    idx = pageHtml.indexOf(marker, idx + marker.length);
  }
  return null;
}

function captionTracks(pr: Record<string, unknown>): CaptionTrack[] {
  const captions = (pr.captions as Record<string, unknown> | undefined)?.playerCaptionsTracklistRenderer as Record<string, unknown> | undefined;
  return ((captions?.captionTracks as CaptionTrack[] | undefined) ?? []).filter((t) => typeof t.baseUrl === 'string');
}

export function pickTrack(tracks: CaptionTrack[]): CaptionTrack {
  if (!tracks.length) throw new HttpError(400, 'This video has no captions — open it and paste the transcript instead.');
  const en = tracks.filter((t) => (t.languageCode ?? '').startsWith('en'));
  const manual = en.filter((t) => t.kind !== 'asr');
  return manual[0] ?? en[0] ?? tracks[0];
}

/** cues → readable paragraphs: join, then break every few sentences. */
export function cuesToText(cues: string[]): string {
  const joined = cues
    .map((c) => c.replace(/\s+/g, ' ').trim())
    .filter(Boolean)
    .join(' ')
    .trim();
  if (!joined) return '';
  const sentences = joined.match(/[^.!?]+[.!?]+["')\]]*|[^.!?]+$/g) ?? [joined];
  const paras: string[] = [];
  let buf: string[] = [];
  for (const s of sentences) {
    buf.push(s.trim());
    if (buf.length >= 3) {
      paras.push(buf.join(' ').trim());
      buf = [];
    }
  }
  if (buf.length) paras.push(buf.join(' ').trim());
  return paras.join('\n\n');
}

function parseJson3(data: unknown): string[] {
  const cues: string[] = [];
  const events = (data as { events?: { segs?: { utf8?: string }[]; tStartMs?: number; dDurationMs?: number }[] }).events ?? [];
  for (const ev of events) {
    const text = (ev.segs ?? [])
      .map((s) => s.utf8 ?? '')
      .join('')
      .replace(/\n/g, ' ')
      .trim();
    if (text) cues.push(text);
  }
  return cues;
}

function parseXmlTranscript(xml: string): string[] {
  const cues: string[] = [];
  for (const m of xml.matchAll(/<text\b[^>]*>([\s\S]*?)<\/text>/g)) {
    const t = decodeEntities(m[1]).replace(/\s+/g, ' ').trim();
    if (t) cues.push(t);
  }
  return cues;
}

async function fetchCues(baseUrl: string): Promise<string[]> {
  // JSON3 first (clean structured cues), plain XML transcript as the fallback.
  try {
    const json = await fetchLinkText(`${baseUrl}${baseUrl.includes('?') ? '&' : '?'}fmt=json3`, 'text/plain,*/*');
    const data = JSON.parse(json.text) as unknown;
    const cues = parseJson3(data);
    if (cues.length) return cues;
  } catch {
    // fall through to XML
  }
  const xml = await fetchLinkText(baseUrl, 'text/xml,*/*');
  return parseXmlTranscript(xml.text);
}

export async function fetchYoutubeTranscript(rawUrl: string): Promise<{ title: string; text: string }> {
  const id = youtubeVideoId(rawUrl);
  if (!id) throw new HttpError(400, 'That doesn’t look like a YouTube video link.');
  // Test seam: LUMEN_YT_BASE points the watch-page fetch at a local fixture so the
  // whole route can be verified end-to-end where youtube.com isn't reachable.
  const base = (process.env.LUMEN_YT_BASE || 'https://www.youtube.com').replace(/\/$/, '');
  const watch = `${base}/watch?v=${id}`;
  const page = await fetchLinkText(watch);
  const pr = playerResponseFrom(page.text);
  if (!pr) throw new HttpError(400, 'Couldn’t read that video’s page — it may be unavailable.');

  const videoDetails = pr.videoDetails as { title?: string } | undefined;
  const ogTitle = page.text.match(/<meta[^>]+property="og:title"[^>]+content="([^"]+)"/i)?.[1];
  const h1 = page.text.match(/<meta[^>]+name="title"[^>]+content="([^"]+)"/i)?.[1];
  const title = cleanTitle(videoDetails?.title || ogTitle || h1 || `YouTube video ${id}`);

  const track = pickTrack(captionTracks(pr));
  const cues = await fetchCues(track.baseUrl);
  const text = cuesToText(cues);
  if (!text) throw new HttpError(400, 'This video’s captions are empty — open it and paste the transcript instead.');
  return { title, text };
}
