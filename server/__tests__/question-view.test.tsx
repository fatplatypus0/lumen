// @vitest-environment jsdom
/**
 * QuestionView coverage: every answer type's interaction, the reveal states, and the
 * Feedback strip (verdict, citation link, concept meter). Plus the isAnswered predicate
 * the practice flow uses to decide whether a response counts.
 */
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { Feedback, QuestionView, isAnswered } from '../../web/src/components/QuestionView';
import { paths } from '../../web/src/paths';
import type { Question, Reveal, Response } from '../../web/src/api';

afterEach(cleanup);

const mc: Question = {
  id: 1,
  type: 'mc',
  level: 2,
  stem: 'What powers the cell?',
  options: ['Ribosomes', 'Mitochondria', 'Nucleus', 'Golgi apparatus'],
  concept: 'Cell biology',
  concept_id: 10,
  material_id: 5,
  times_seen: 3,
};
const tf: Question = { id: 2, type: 'tf', level: 1, stem: 'Mitosis makes identical cells.', concept: null, concept_id: null, material_id: 5, times_seen: 0 };
const multi: Question = {
  id: 3,
  type: 'multi',
  level: 3,
  stem: 'Select the organelles with membranes.',
  options: ['Mitochondria', 'Ribosomes', 'Chloroplast'],
  selectCount: 2,
  concept: 'Organelles',
  concept_id: 11,
  material_id: 5,
  times_seen: 1,
};
const short: Question = { id: 4, type: 'short', level: 2, stem: 'Name the process that splits water.', concept: null, concept_id: null, material_id: 5, times_seen: 0 };
const recall: Question = {
  id: 5,
  type: 'recall',
  level: 3,
  stem: 'Explain how the sodium-potassium pump maintains the resting potential.',
  concept: null,
  concept_id: null,
  material_id: 5,
  times_seen: 0,
};

const reveal: Reveal = {
  correct: true,
  score: 1,
  answer: 1,
  feedback: 'Energy currency: ATP.',
  explanation: 'Mitochondria convert glucose into ATP.',
  source: {
    page: 4,
    originalPage: 6,
    quote: 'The powerhouse of the cell.',
    material: { id: 5, name: 'Biology notes', kind: 'text' },
  },
  concept: { name: 'Cell biology', mastery: 0.72, label: 'Known' },
};

function view(q: Question, response: Response | null, onChange = vi.fn(), rev: Reveal | null = null, number?: number) {
  return render(
    <MemoryRouter>
      <QuestionView q={q} deckId={1} response={response} onChange={onChange} reveal={rev} number={number} />
    </MemoryRouter>,
  );
}

describe('isAnswered', () => {
  it('knows when each answer type has a real response', () => {
    expect(isAnswered(mc, null)).toBe(false);
    expect(isAnswered(mc, {})).toBe(false);
    expect(isAnswered(mc, { choice: 0 })).toBe(true);
    expect(isAnswered(tf, { answer: false })).toBe(true);
    expect(isAnswered(tf, {})).toBe(false);
    expect(isAnswered(multi, { choices: [] })).toBe(false);
    expect(isAnswered(multi, { choices: [0] })).toBe(true);
    expect(isAnswered(short, { answer: '   ' })).toBe(false);
    expect(isAnswered(short, { answer: 'osmosis' })).toBe(true);
    expect(isAnswered(recall, null)).toBe(false);
    expect(isAnswered(recall, { answer: '  ' })).toBe(false);
    expect(isAnswered(recall, { answer: 'a paragraph written from memory' })).toBe(true);
  });
});

describe('multiple choice', () => {
  it('renders the stem with its meta row when numbered', () => {
    view(mc, null, vi.fn(), null, 3);
    expect(screen.getByRole('heading', { name: /What powers the cell/ })).toBeTruthy();
    expect(screen.getByText('03')).toBeTruthy();
    expect(screen.getByText('Multiple choice')).toBeTruthy();
    expect(screen.getByText('Cell biology')).toBeTruthy();
  });

  it('reports the picked option', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    view(mc, null, onChange);
    await user.click(screen.getByRole('button', { name: /Mitochondria/ }));
    expect(onChange).toHaveBeenCalledWith({ choice: 1 });
  });

  it('locks the options after reveal and shows the verdict', () => {
    view(mc, { choice: 0 }, vi.fn(), reveal);
    for (const opt of ['Ribosomes', 'Mitochondria', 'Nucleus', 'Golgi apparatus']) {
      expect(screen.getByRole('button', { name: new RegExp(opt) })).toBeDisabled();
    }
    expect(screen.getByRole('status')).toHaveTextContent('Correct.');
    expect(screen.getByText('Mitochondria convert glucose into ATP.')).toBeTruthy();
  });
});

describe('true/false', () => {
  it('offers True and False and reports the pick', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    view(tf, null, onChange);
    await user.click(screen.getByRole('button', { name: /True/ }));
    expect(onChange).toHaveBeenCalledWith({ answer: true });
    await user.click(screen.getByRole('button', { name: /False/ }));
    expect(onChange).toHaveBeenLastCalledWith({ answer: false });
  });
});

/** Stateful harness — mirrors how the real practice flow holds the response in React state. */
function LiveQuestion({ q, initial, onChange, reveal: initialReveal = null }: { q: Question; initial: Response; onChange: (r: Response) => void; reveal?: Reveal | null }) {
  const [r, setR] = useState<Response>(initial);
  return (
    <MemoryRouter>
      <QuestionView
        q={q}
        deckId={1}
        response={r}
        onChange={(nr) => {
          onChange(nr);
          setR(nr);
        }}
        reveal={initialReveal}
      />
    </MemoryRouter>
  );
}

describe('multi-select', () => {
  it('explains the rules while unanswered', () => {
    view(multi, null);
    expect(screen.getByText('Select 2.')).toBeTruthy();
  });

  it('toggles choices and keeps them sorted', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<LiveQuestion q={multi} initial={{ choices: [0] }} onChange={onChange} />);
    await user.click(screen.getByRole('button', { name: /Chloroplast/ }));
    expect(onChange).toHaveBeenLastCalledWith({ choices: [0, 2] });
    await user.click(screen.getByRole('button', { name: /Mitochondria/ }));
    expect(onChange).toHaveBeenLastCalledWith({ choices: [2] });
    await user.click(screen.getByRole('button', { name: /Mitochondria/ }));
    expect(onChange).toHaveBeenLastCalledWith({ choices: [2, 0].sort() });
  });
});

describe('short answer', () => {
  it('feeds typing to onChange and locks on reveal with the expected answer', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<LiveQuestion q={short} initial={{ answer: 'phot' }} onChange={onChange} />);
    const box = screen.getByLabelText('Your answer');
    await user.type(box, 'osis');
    expect(onChange).toHaveBeenLastCalledWith({ answer: 'photosis' });
    expect(screen.getByText('Enter to check · Shift+Enter for a new line')).toBeTruthy();

    cleanup();
    render(
      <MemoryRouter>
        <QuestionView q={short} deckId={1} response={{ answer: 'photolysis' }} onChange={onChange} reveal={{ ...reveal, answer: 'photolysis', correct: true, source: reveal.source, concept: null }} />
      </MemoryRouter>,
    );
    const revealed = screen.getByRole('textbox', { name: 'Your answer' });
    expect(revealed).toBeDisabled();
    expect(revealed).toHaveValue('photolysis');
    const expected = screen.getByText('Expected:');
    expect(expected.parentElement).toHaveTextContent('photolysis');
  });
});

describe('free recall', () => {
  it('renders a taller textarea with the memory-first hint and feeds typing to onChange', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    const live = render(<LiveQuestion q={recall} initial={{ answer: '' }} onChange={onChange} />);
    const box = screen.getByLabelText('Your answer');
    expect(box.tagName).toBe('TEXTAREA');
    expect(box).toHaveClass('min-h-40');
    expect(screen.getByText('From memory first — the model answer appears after you check.')).toBeTruthy();
    await user.type(box, 'The pump');
    expect(onChange).toHaveBeenLastCalledWith({ answer: 'The pump' });
    live.unmount();
  });

  it('reveals the model answer without an accepted-alternatives list', () => {
    view(recall, { answer: 'my paragraph' }, vi.fn(), { ...reveal, answer: 'Three sodium out, two potassium in.', score: 0.8 });
    const revealed = screen.getByRole('textbox', { name: 'Your answer' });
    expect(revealed).toBeDisabled();
    expect(screen.getByText('Model answer:')).toBeTruthy();
    expect(screen.queryByText('Also accepted:')).toBeNull();
  });
});

describe('Feedback strip', () => {
  it('cites the source with a working Open page link and the concept meter', () => {
    render(
      <MemoryRouter>
        <Feedback reveal={reveal} deckId={1} />
      </MemoryRouter>,
    );
    expect(screen.getByRole('status')).toHaveTextContent('Correct.');
    expect(screen.getByText('“The powerhouse of the cell.”')).toBeTruthy();
    expect(screen.getByText('Biology notes')).toBeTruthy();
    expect(screen.getByText('p. 4 (original p. 6)')).toBeTruthy();
    const link = screen.getByRole('link', { name: /Open page/ });
    expect(link).toHaveAttribute('href', paths.file(1, 5, { page: 4 }));
    expect(screen.getByText('Cell biology')).toBeTruthy();
    expect(screen.getByText('72%')).toBeTruthy();
    expect(screen.getByText('Known')).toBeTruthy();
  });

  it('offers "I was right" on a wrong verdict and calls onOverride', async () => {
    const user = userEvent.setup();
    const onOverride = vi.fn();
    const wrong: Reveal = { ...reveal, correct: false, score: 0, answer: 3, feedback: 'Not quite.' };
    render(
      <MemoryRouter>
        <Feedback reveal={wrong} deckId={1} onOverride={onOverride} />
      </MemoryRouter>,
    );
    expect(screen.getByRole('status')).toHaveTextContent('Not quite.');
    await user.click(screen.getByRole('button', { name: 'I was right' }));
    expect(onOverride).toHaveBeenCalledTimes(1);
  });
});

describe('attached figure', () => {
  const figQ: Question = {
    ...mc,
    id: 9,
    stem: 'Which labeled part moves solutes against the gradient?',
    figure: { id: 7, caption: 'Figure 4: Sodium-potassium pump' },
  };

  it('renders the diagram above the stem with its caption', () => {
    render(
      <MemoryRouter>
        <QuestionView q={figQ} deckId={3} response={null} onChange={() => undefined} reveal={null} />
      </MemoryRouter>,
    );
    const img = screen.getByRole('img');
    expect(img.getAttribute('src')).toBe('/api/decks/3/figures/7/image');
    expect(img.getAttribute('alt')).toBe('Figure 4: Sodium-potassium pump');
    expect(screen.getByText('Figure 4: Sodium-potassium pump')).toBeInTheDocument(); // figcaption
  });

  it('renders no image slot when the question has no figure', () => {
    render(
      <MemoryRouter>
        <QuestionView q={mc} deckId={3} response={null} onChange={() => undefined} reveal={null} />
      </MemoryRouter>,
    );
    expect(screen.queryByRole('img')).toBeNull();
  });
});
