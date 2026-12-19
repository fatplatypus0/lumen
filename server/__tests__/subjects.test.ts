/** Subject detection for deck titles (web/src/subjects.ts) — pure display logic. */
import { describe, expect, it } from 'vitest';
import { deckEmoji, groupDecks, subjectForTitle } from '../../web/src/subjects.ts';

describe('subjectForTitle', () => {
  it('recognizes subjects from typical deck names', () => {
    expect(subjectForTitle('CELL')).toEqual({ name: 'Biology', emoji: '🧬' });
    expect(subjectForTitle('Biology 12-2')).toEqual({ name: 'Biology', emoji: '🧬' });
    expect(subjectForTitle('math mid 1')).toEqual({ name: 'Mathematics', emoji: '📐' });
    expect(subjectForTitle('Agri 12-1')).toEqual({ name: 'Agriculture', emoji: '🌱' });
    expect(subjectForTitle('Phys 12-1')).toEqual({ name: 'Physics', emoji: '⚛️' });
    expect(subjectForTitle('energy')).toEqual({ name: 'Energy', emoji: '⚡' });
    expect(subjectForTitle('Chemistry basics')).toEqual({ name: 'Chemistry', emoji: '🧪' });
    expect(subjectForTitle('English grammar')).toEqual({ name: 'English', emoji: '📖' });
  });

  it('checks stems in order: physiology is Biology, not Physics', () => {
    expect(subjectForTitle('Human Physiology')).toMatchObject({ name: 'Biology' });
    expect(subjectForTitle('Physical Education')).toMatchObject({ name: 'Sport' });
    expect(subjectForTitle('Geometry')).toMatchObject({ name: 'Mathematics' });
  });

  it('falls back to Other', () => {
    expect(subjectForTitle('Random notes')).toEqual({ name: 'Other', emoji: '🗂️' });
    expect(subjectForTitle('')).toEqual({ name: 'Other', emoji: '🗂️' });
  });
});

describe('deckEmoji', () => {
  it('keeps a deck custom emoji, replaces only the untouched default', () => {
    expect(deckEmoji({ title: 'CELL', emoji: '🦠' })).toBe('🦠');
    expect(deckEmoji({ title: 'CELL', emoji: '📘' })).toBe('🧬');
    expect(deckEmoji({ title: 'Random', emoji: '📘' })).toBe('🗂️');
  });
});

describe('groupDecks', () => {
  it('groups by subject, busiest first, Other last, sums due', () => {
    const groups = groupDecks([
      { title: 'CELL', cardsDue: 324, savantDue: 0 },
      { title: 'Biology 12-2', cardsDue: 31, savantDue: 0 },
      { title: 'Random notes', cardsDue: 999, savantDue: 0 },
      { title: 'energy', cardsDue: 22, savantDue: 0 },
    ]);
    expect(groups.map((g) => g.subject.name)).toEqual(['Biology', 'Energy', 'Other']);
    expect(groups[0]).toMatchObject({ due: 355 });
    expect(groups[0].decks).toHaveLength(2);
    expect(groups[2].due).toBe(999);
  });
});
