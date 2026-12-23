/**
 * Tier 3 item 10 — the grounded Socratic tutor: one page in, one question out,
 * never an answer, and a citation that is verbatim on that page or is dropped.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { askTutor, groundedQuote, offlineWarmups, tutorSystem, tutorUserPrompt, type TutorTurn } from '../tutor.ts';
import { saveProviders, type Provider } from '../llm.ts';

const PAGE = {
  page_no: 7,
  text: 'Osmosis is the diffusion of water across a selectively permeable membrane. The cell membrane regulates what enters and leaves the cell. Mitochondria are the organelles that produce most of the ATP.',
};

const provider: Provider = { id: 't1', name: 'T', baseUrl: 'https://t.example/v1', model: 'm', apiKey: 'sk', enabled: true };

const okReply = (payload: unknown) => new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(payload) } }] }), { status: 200 });

beforeEach(() => saveProviders([provider]));
afterEach(() => vi.unstubAllGlobals());

describe('groundedQuote', () => {
  it('keeps a quote that is really on the page (case and whitespace insensitive)', () => {
    expect(groundedQuote('the cell membrane regulates', PAGE.text)).toBe('the cell membrane regulates');
    expect(groundedQuote('  The CELL   membrane regulates ', PAGE.text)).toBe('The CELL   membrane regulates');
  });
  it('drops paraphrases, too-short fragments and anything from another page', () => {
    expect(groundedQuote('the membrane lets nothing pass at all', PAGE.text)).toBeNull();
    expect(groundedQuote('osmosis', PAGE.text)).toBeNull(); // under 8 chars
    expect(groundedQuote(null, PAGE.text)).toBeNull();
  });
});

describe('prompt construction', () => {
  it('forbids answers, binds to the page and demands JSON', () => {
    const s = tutorSystem(7);
    expect(s).toContain('NEVER answer');
    expect(s).toContain('page 7');
    expect(s).toContain('PAGE 7');
    expect(s).toContain('{"question"');
    expect(tutorSystem(7, 'es')).toContain('Spanish');
  });

  it('feeds the model exactly this page, the bounded history and the new message', () => {
    const history: TutorTurn[] = [
      { role: 'user', content: 'Is it about energy?' },
      { role: 'assistant', content: 'What does the text say about movement?' },
    ];
    const prompt = tutorUserPrompt(PAGE, history, 'Water moves?');
    expect(prompt).toContain('PAGE 7:');
    expect(prompt).toContain(PAGE.text.slice(0, 100));
    expect(prompt).toContain('Student: Is it about energy?');
    expect(prompt).toContain('Tutor: What does the text say about movement?');
    expect(prompt).toContain("Student's latest message: Water moves?");
    // an empty message opens the session instead of sending a blank turn
    expect(tutorUserPrompt(PAGE, [], '')).toContain('open the session with your first question');
  });
});

describe('askTutor', () => {
  it('returns the question with its verified quote and page', async () => {
    let sentBody = '';
    const fetchSpy = vi.fn(async (_url: string | URL, init?: RequestInit) => {
      sentBody = String(init?.body ?? '');
      return okReply({ question: 'What does the text say regulates entry?', quote: 'The cell membrane regulates what enters and leaves the cell' });
    });
    vi.stubGlobal('fetch', fetchSpy);

    const r = await askTutor(PAGE, [], 'Tell me the answer');
    expect(r).toEqual({
      question: 'What does the text say regulates entry?',
      quote: 'The cell membrane regulates what enters and leaves the cell',
      page: 7,
    });
    expect(sentBody).toContain('NEVER answer'); // system prompt travels
    expect(sentBody).toContain('Tell me the answer');
  });

  it('keeps the question but drops a quote that is not verbatim on the page', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => okReply({ question: 'What moves across the membrane?', quote: 'water flows freely through pores' })),
    );
    const r = await askTutor(PAGE, [], 'go on');
    expect(r.question).toBe('What moves across the membrane?');
    expect(r.quote).toBeNull();
    expect(r.page).toBe(7);
  });

  it('refuses an empty question instead of showing a blank tutor turn', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => okReply({ question: '   ', quote: 'Osmosis is the diffusion' })),
    );
    await expect(askTutor(PAGE, [], 'hi')).rejects.toThrow('no question');
  });
});

describe('offline warm-ups (no AI configured)', () => {
  it('produces grounded questions from the page alone', () => {
    const warmups = offlineWarmups(PAGE);
    expect(warmups.length).toBeGreaterThanOrEqual(1);
    expect(warmups.length).toBeLessThanOrEqual(3);
    for (const w of warmups) {
      expect(w.question.length).toBeGreaterThan(8);
      expect(w.page).toBe(7);
      if (w.quote) expect(PAGE.text.toLowerCase().replace(/\s+/g, ' ')).toContain(w.quote.toLowerCase().replace(/\s+/g, ' '));
    }
  });
});
