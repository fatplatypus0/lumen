/**
 * Subject detection from a deck's title: gives every deck a recognizable emoji
 * and groups decks into collapsible subject folders in the sidebar.
 *
 * Pure display logic — it never writes to the database. A deck's own emoji
 * always wins; only the untouched default (📘) is replaced by the subject's.
 */
import { t } from './i18n';

export interface SubjectInfo {
  name: string;
  emoji: string;
}

interface Rule extends SubjectInfo {
  stems: string[]; // matched as token prefixes ("phys" → token "physics")
  phrases?: string[]; // matched as substrings of the raw title
}

export const OTHER_SUBJECT: SubjectInfo = { name: 'Other', emoji: '🗂️' };
export const DEFAULT_DECK_EMOJI = '📘';

// Order matters: first match wins. Specific-before-general is handled by
// ordering (e.g. "physiolog…" is Biology and is checked before Physics' "phys").
const RULES: Rule[] = [
  { name: 'Sport', emoji: '🏃', phrases: ['physical education'], stems: ['sport', 'athlet'] },
  { name: 'Biology', emoji: '🧬', stems: ['bio', 'cell', 'genetic', 'dna', 'anatom', 'botany', 'zoolog', 'organism', 'microbiolog', 'physiolog'] },
  { name: 'Chemistry', emoji: '🧪', stems: ['chem'] },
  { name: 'Physics', emoji: '⚛️', stems: ['phys', 'mechanic', 'optic', 'electr', 'magnet', 'thermodynam'] },
  { name: 'Mathematics', emoji: '📐', stems: ['math', 'algebra', 'geometr', 'calcul', 'trigonometr', 'statist'] },
  { name: 'Agriculture', emoji: '🌱', stems: ['agri', 'farm', 'crop', 'soil', 'horticul'] },
  { name: 'English', emoji: '📖', stems: ['english', 'literatur', 'grammar'] },
  { name: 'Amharic', emoji: '📚', stems: ['amharic', 'አማርኛ'] },
  { name: 'ICT', emoji: '💻', stems: ['ict', 'computer', 'program', 'coding', 'software', 'python', 'algorithm'] },
  { name: 'Geography', emoji: '🌍', phrases: ['earth science'], stems: ['geograph', 'geolog', 'climate'] },
  { name: 'Civics', emoji: '⚖️', stems: ['civic'] },
  { name: 'History', emoji: '🏛️', stems: ['histor', 'ancient'] },
  { name: 'Economics', emoji: '📈', stems: ['econom', 'business', 'market', 'account', 'entrepren'] },
  { name: 'Health', emoji: '🩺', stems: ['health', 'medical', 'nursing', 'clinical'] },
  { name: 'Energy', emoji: '⚡', stems: ['energy'] },
];

const LABELS: Record<string, string> = {
  Sport: 'subject.sport',
  Biology: 'subject.biology',
  Chemistry: 'subject.chemistry',
  Physics: 'subject.physics',
  Mathematics: 'subject.mathematics',
  Agriculture: 'subject.agriculture',
  English: 'subject.english',
  Amharic: 'subject.amharic',
  ICT: 'subject.ict',
  Geography: 'subject.geography',
  Civics: 'subject.civics',
  History: 'subject.history',
  Economics: 'subject.economics',
  Health: 'subject.health',
  Energy: 'subject.energy',
  Other: 'subject.other',
};

/** Display label for a subject name: known subjects translate, unknown ones pass through. */
export function subjectName(name: string): string {
  const key = LABELS[name];
  return key ? t(key) : name;
}

export function subjectForTitle(title: string): SubjectInfo {
  const raw = title.toLowerCase();
  const tokens = raw.split(/[^\p{L}\p{N}]+/gu).filter(Boolean);
  for (const r of RULES) {
    if (r.phrases?.some((p) => raw.includes(p))) return { name: r.name, emoji: r.emoji };
    if (tokens.some((tok) => r.stems.some((s) => tok.startsWith(s)))) return { name: r.name, emoji: r.emoji };
  }
  return OTHER_SUBJECT;
}

/** The emoji to show for a deck: its own choice, unless it's still the untouched default. */
export function deckEmoji(d: { title: string; emoji: string }): string {
  return d.emoji && d.emoji !== DEFAULT_DECK_EMOJI ? d.emoji : subjectForTitle(d.title).emoji;
}

export interface DeckGroup<T> {
  subject: SubjectInfo;
  decks: T[];
  due: number;
}

interface Groupable {
  title: string;
  cardsDue?: number;
  savantDue?: number;
}

/** Group decks by subject: busiest (most due) first, "Other" always last. */
export function groupDecks<T extends Groupable>(decks: T[]): DeckGroup<T>[] {
  const byName = new Map<string, DeckGroup<T>>();
  for (const d of decks) {
    const subject = subjectForTitle(d.title);
    let g = byName.get(subject.name);
    if (!g) {
      g = { subject, decks: [], due: 0 };
      byName.set(subject.name, g);
    }
    g.decks.push(d);
    g.due += (d.cardsDue ?? 0) + (d.savantDue ?? 0);
  }
  return [...byName.values()].sort((a, b) => {
    if (a.subject.name === OTHER_SUBJECT.name) return 1;
    if (b.subject.name === OTHER_SUBJECT.name) return -1;
    return b.due - a.due || a.subject.name.localeCompare(b.subject.name);
  });
}
