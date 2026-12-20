// @vitest-environment jsdom
/**
 * The Modal keyboard contract (the focus-trap work deferred from batch 1): focus lands on
 * the first control, Tab and Shift+Tab wrap inside the dialog instead of wandering behind
 * it, Escape closes, and closing returns focus to whatever opened the dialog.
 * jsdom performs no layout, so offsetParent is always null — the trap's visibility filter
 * needs the patch below to see buttons the way a real browser does.
 */
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Modal } from '../../web/src/components/ui';

afterEach(cleanup);

/** jsdom never lays out: pretend everything rendered is visible (offsetParent set). */
function pretendVisible() {
  for (const el of document.querySelectorAll('*')) {
    Object.defineProperty(el, 'offsetParent', { configurable: true, get: () => document.body });
  }
}

function setup(open = true) {
  const onClose = vi.fn();
  const utils = render(
    <>
      <button type="button">opener</button>
      <Modal open={open} onClose={onClose} title="Test dialog">
        <button type="button">first action</button>
        <button type="button">second action</button>
      </Modal>
    </>,
  );
  pretendVisible();
  return { onClose, ...utils };
}

describe('Modal focus trap', () => {
  it('moves focus to the first control when opened', () => {
    setup();
    expect(document.activeElement).toBe(screen.getByText('first action'));
  });

  it('wraps Tab from the last control back to the first focusable (the close button)', () => {
    setup();
    screen.getByText('second action').focus();
    fireEvent.keyDown(document, { key: 'Tab' });
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Close' }));
  });

  it('wraps Shift+Tab from the first focusable to the last', () => {
    setup();
    screen.getByRole('button', { name: 'Close' }).focus();
    fireEvent.keyDown(document, { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(screen.getByText('second action'));
  });

  it('pulls focus back inside when it had wandered behind the dialog', () => {
    setup();
    screen.getByText('opener').focus(); // escaped to an element outside the panel
    fireEvent.keyDown(document, { key: 'Tab' });
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Close' }));
  });

  it('closes on Escape', () => {
    const { onClose } = setup();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('returns focus to the opener when it closes', () => {
    const { rerender, onClose } = setup(false);
    const opener = screen.getByText('opener');
    opener.focus();
    rerender(
      <>
        <button type="button">opener</button>
        <Modal open onClose={onClose} title="Test dialog">
          <button type="button">first action</button>
          <button type="button">second action</button>
        </Modal>
      </>,
    );
    pretendVisible();
    expect(document.activeElement).toBe(screen.getByText('first action')); // focus moved into the dialog
    rerender(
      <>
        <button type="button">opener</button>
        <Modal open={false} onClose={onClose} title="Test dialog">
          <button type="button">first action</button>
          <button type="button">second action</button>
        </Modal>
      </>,
    );
    // effect cleanup restores focus to whatever had it when the dialog opened
    expect(document.activeElement).toBe(opener);
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});
