// @vitest-environment jsdom
/**
 * Unit coverage for the shared primitive kit (web/src/components/ui.tsx) — Button, Segmented,
 * Toggle, Modal, toasts, ask/askText, Meter, Info, Empty. These are the parts every screen
 * is built from, so a regression here shows up everywhere at once.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Button, Empty, Info, Meter, Modal, Segmented, ToastProvider, Toggle, ask, askText, useToast } from '../../web/src/components/ui';

// jsdom without pretendToBeVisual lacks rAF; Meter arms its fill with one.
if (typeof globalThis.requestAnimationFrame !== 'function') {
  globalThis.requestAnimationFrame = ((cb: FrameRequestCallback) => setTimeout(() => cb(0), 0) as unknown as number) as typeof requestAnimationFrame;
  globalThis.cancelAnimationFrame = ((id: number) => clearTimeout(id)) as typeof cancelAnimationFrame;
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('Button', () => {
  it('renders its children and applies the variant classes', () => {
    render(<Button variant="primary">Go</Button>);
    const b = screen.getByRole('button', { name: 'Go' });
    expect(b).toHaveClass('bg-ink', 'text-on-ink');
  });

  it('disables itself and shows a spinner while loading', () => {
    render(<Button loading>Saving</Button>);
    const b = screen.getByRole('button', { name: /Saving/ });
    expect(b).toBeDisabled();
    expect(b.querySelector('.animate-spin')).toBeTruthy();
  });

  it('stays disabled when the caller disables it', () => {
    render(<Button disabled>Nope</Button>);
    expect(screen.getByRole('button', { name: 'Nope' })).toBeDisabled();
  });
});

describe('Segmented', () => {
  const opts = [
    { value: 'light', label: 'Light' },
    { value: 'dark', label: 'Dark' },
  ];

  it('marks the active option with aria-pressed and reports clicks', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<Segmented value="light" onChange={onChange} options={opts} label="Mode" />);
    expect(screen.getByRole('button', { name: 'Light' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: 'Dark' })).toHaveAttribute('aria-pressed', 'false');
    await user.click(screen.getByRole('button', { name: 'Dark' }));
    expect(onChange).toHaveBeenCalledWith('dark');
  });
});

describe('Toggle', () => {
  it('is a switch that flips and reports its new value', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<Toggle checked={false} onChange={onChange} label="Reminders" />);
    const sw = screen.getByRole('switch');
    expect(sw).toHaveAttribute('aria-checked', 'false');
    await user.click(sw);
    expect(onChange).toHaveBeenCalledWith(true);
  });
});

describe('Modal', () => {
  it('opens as a labelled dialog and closes on Escape', () => {
    const onClose = vi.fn();
    render(
      <Modal open onClose={onClose} title="Delete deck?">
        <p>Body</p>
      </Modal>,
    );
    const dialog = screen.getByRole('dialog');
    expect(dialog).toHaveAccessibleName('Delete deck?');
    expect(dialog).toHaveTextContent('Body');
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('closes from the X button and renders nothing when closed', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    const { rerender } = render(
      <Modal open onClose={onClose} title="T">
        <p>x</p>
      </Modal>,
    );
    await user.click(screen.getByRole('button', { name: 'Close' }));
    expect(onClose).toHaveBeenCalledTimes(1);
    rerender(
      <Modal open={false} onClose={onClose} title="T">
        <p>x</p>
      </Modal>,
    );
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});

function ToastProbe() {
  const toast = useToast();
  return (
    <div>
      <button type="button" onClick={() => toast('Deck saved', 'ok')}>
        push-ok
      </button>
      <button type="button" onClick={() => toast('Upload failed', 'err', { action: { label: 'Undo', onClick: () => toast('Undone') } })}>
        push-err
      </button>
    </div>
  );
}

describe('toasts', () => {
  it('announces messages politely and dismisses them', async () => {
    const user = userEvent.setup();
    render(
      <ToastProvider>
        <ToastProbe />
      </ToastProvider>,
    );
    await user.click(screen.getByRole('button', { name: 'push-ok' }));
    const t = await screen.findByRole('status');
    expect(t).toHaveTextContent('Deck saved');
    await user.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('runs a toast action (Undo) and removes the toast', async () => {
    const user = userEvent.setup();
    render(
      <ToastProvider>
        <ToastProbe />
      </ToastProvider>,
    );
    await user.click(screen.getByRole('button', { name: 'push-err' }));
    await screen.findByText('Upload failed');
    await user.click(screen.getByRole('button', { name: 'Undo' }));
    expect(screen.queryByText('Upload failed')).toBeNull();
    expect(await screen.findByText('Undone')).toBeTruthy();
  });
});

describe('ask / askText', () => {
  it('resolves true on OK and false on Cancel', async () => {
    const user = userEvent.setup();
    render(
      <ToastProvider>
        <span />
      </ToastProvider>,
    );
    let confirmed: Promise<boolean> | undefined;
    await act(async () => {
      confirmed = ask('Delete everything?');
    });
    expect(await screen.findByRole('dialog')).toHaveTextContent('Delete everything?');
    await user.click(screen.getByRole('button', { name: 'OK' }));
    await expect(confirmed).resolves.toBe(true);

    await act(async () => {
      confirmed = ask('Try again?');
    });
    await screen.findByRole('dialog');
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    await expect(confirmed).resolves.toBe(false);
  });

  it('resolves the typed text, or null when cancelled', async () => {
    const user = userEvent.setup();
    render(
      <ToastProvider>
        <span />
      </ToastProvider>,
    );
    let answer: Promise<string | null> | undefined;
    await act(async () => {
      answer = askText('Name it', { placeholder: 'Deck name' });
    });
    // The dialog title and the input's aria-label share the text — the input is the textbox.
    const input = await screen.findByRole('textbox', { name: 'Name it' });
    await user.type(input, 'Organic Chemistry');
    await user.click(screen.getByRole('button', { name: 'OK' }));
    await expect(answer).resolves.toBe('Organic Chemistry');
  });
});

describe('Meter', () => {
  it('exposes value to screen readers when given a label', () => {
    render(<Meter value={0.5} label="Mastery" />);
    const bar = screen.getByRole('progressbar', { name: 'Mastery' });
    expect(bar).toHaveAttribute('aria-valuenow', '50');
    expect(bar).toHaveAttribute('aria-valuemin', '0');
    expect(bar).toHaveAttribute('aria-valuemax', '100');
  });

  it('is hidden from assistive tech without a label (the number sits next to it)', () => {
    const { container } = render(<Meter value={0.3} />);
    expect(container.querySelector('[aria-hidden="true"]')).toBeTruthy();
    expect(screen.queryByRole('progressbar')).toBeNull();
  });
});

describe('Info', () => {
  it('opens its plain-words note and closes on Escape', async () => {
    const user = userEvent.setup();
    render(
      <Info label="What is mastery?">
        <span>Share of reviews you got right.</span>
      </Info>,
    );
    await user.click(screen.getByRole('button', { name: 'What is mastery?' }));
    expect(await screen.findByRole('note')).toHaveTextContent('Share of reviews you got right.');
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('note')).toBeNull();
  });
});

describe('Empty', () => {
  it('renders its title, guidance and action slot', () => {
    render(
      <Empty title="Nothing here yet" action={<Button>Add one</Button>}>
        Create a deck to get going.
      </Empty>,
    );
    expect(screen.getByText('Nothing here yet')).toBeTruthy();
    expect(screen.getByText('Create a deck to get going.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Add one' })).toBeTruthy();
  });
});
