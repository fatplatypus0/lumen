/** The app's reading typography as raw bytes, for embedding into exported PDFs.
 *
 * Vite turns these `?url` imports into hashed asset URLs; the TTFs are only
 * fetched when the user actually exports a PDF. Returns null when a fetch
 * fails (offline, blocked) — the exporter then falls back to built-in fonts
 * rather than failing the download.
 */
import serifUrl from '@expo-google-fonts/newsreader/400Regular/Newsreader_400Regular.ttf?url';
import serifItalicUrl from '@expo-google-fonts/newsreader/400Regular_Italic/Newsreader_400Regular_Italic.ttf?url';
import serifSemiUrl from '@expo-google-fonts/newsreader/600SemiBold/Newsreader_600SemiBold.ttf?url';
import serifSemiItalicUrl from '@expo-google-fonts/newsreader/600SemiBold_Italic/Newsreader_600SemiBold_Italic.ttf?url';
import serifMediumUrl from '@expo-google-fonts/newsreader/500Medium/Newsreader_500Medium.ttf?url';
import sansUrl from '@expo-google-fonts/inter/400Regular/Inter_400Regular.ttf?url';
import sansSemiUrl from '@expo-google-fonts/inter/600SemiBold/Inter_600SemiBold.ttf?url';
// Not JetBrains Mono: its ligature table (->, => …) crashes the PDF font
// engine, and code in a printed guide reads better without ligatures anyway.
import monoUrl from '@expo-google-fonts/roboto-mono/400Regular/RobotoMono_400Regular.ttf?url';
import type { DocFontBytes } from './docPdf';

let cached: DocFontBytes | null | undefined;

export async function loadDocFonts(): Promise<DocFontBytes | null> {
  if (cached !== undefined) return cached;
  try {
    const get = async (url: string) => {
      const res = await fetch(url);
      if (!res.ok) throw new Error(`font fetch failed: ${res.status}`);
      return new Uint8Array(await res.arrayBuffer());
    };
    const [serif, serifItalic, serifSemi, serifSemiItalic, serifMedium, sans, sansSemi, mono] = await Promise.all([
      get(serifUrl),
      get(serifItalicUrl),
      get(serifSemiUrl),
      get(serifSemiItalicUrl),
      get(serifMediumUrl),
      get(sansUrl),
      get(sansSemiUrl),
      get(monoUrl),
    ]);
    cached = { serif, serifItalic, serifSemi, serifSemiItalic, serifMedium, sans, sansSemi, mono };
  } catch {
    cached = null;
  }
  return cached;
}
