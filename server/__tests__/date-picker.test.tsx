// @vitest-environment jsdom
/**
 * DatePicker coverage: the exam-date fields must be pick-and-click calendars —
 * trigger opens a month grid, clicking a day emits YYYY-MM-DD, navigation and
 * keyboard work, and the popover closes on pick, Escape or an outside press.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { DatePicker } from '../../web/src/components/DatePicker';

const pad = (n: number) => String(n).padStart(2, '0');
const isoOf = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

beforeEach(() => {
  localStorage.clear(); // locale picker lives here; default to 'en'
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('DatePicker', () => {
  it('shows a placeholder when empty and opens a calendar on click', async () => {
    const user = userEvent.setup();
    render(<DatePicker value={null} onChange={vi.fn()} ariaLabel="Exam date" />);
    expect(screen.getByText('Pick a date')).toBeTruthy();

    await user.click(screen.getByRole('button', { name: /Exam date/ }));
    const dialog = screen.getByRole('dialog', { name: 'Calendar' });
    expect(dialog).toBeTruthy();
    expect(screen.getByRole('grid')).toBeTruthy();
    // six stable weeks × 7 days
    expect(screen.getAllByRole('gridcell')).toHaveLength(42);
  });

  it('emits the picked day as YYYY-MM-DD and closes', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<DatePicker value={null} onChange={onChange} ariaLabel="Exam date" />);
    await user.click(screen.getByRole('button', { name: /Exam date/ }));

    const today = new Date();
    const day = screen.getByRole('button', { name: new Intl.DateTimeFormat('en', { dateStyle: 'full' }).format(today) });
    await user.click(day);
    expect(onChange).toHaveBeenCalledWith(isoOf(today));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('marks the controlled value selected and shows it on the trigger', async () => {
    const user = userEvent.setup();
    render(<DatePicker value="2027-01-15" onChange={vi.fn()} ariaLabel="Exam date" />);
    expect(screen.getByText('Jan 15, 2027')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: /Exam date/ }));
    const sel = screen.getByRole('gridcell', { selected: true });
    expect(sel).toHaveAttribute('aria-selected', 'true');
    expect(sel.textContent).toBe('15');
  });

  it('navigates months with the header arrows', async () => {
    const user = userEvent.setup();
    render(<DatePicker value="2027-01-15" onChange={vi.fn()} ariaLabel="Exam date" />);
    await user.click(screen.getByRole('button', { name: /Exam date/ }));
    expect(screen.getByText('January 2027')).toBeTruthy();

    await user.click(screen.getByRole('button', { name: 'Next month' }));
    expect(screen.getByText('February 2027')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Previous month' }));
    expect(screen.getByText('January 2027')).toBeTruthy();
  });

  it('picks today from the footer shortcut', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<DatePicker value={null} onChange={onChange} ariaLabel="Exam date" />);
    await user.click(screen.getByRole('button', { name: /Exam date/ }));
    await user.click(screen.getByRole('button', { name: 'Today' }));
    expect(onChange).toHaveBeenCalledWith(isoOf(new Date()));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('clears an existing value from the footer', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<DatePicker value="2027-01-15" onChange={onChange} ariaLabel="Exam date" />);
    await user.click(screen.getByRole('button', { name: /Exam date/ }));
    await user.click(screen.getByRole('button', { name: 'Clear' }));
    expect(onChange).toHaveBeenCalledWith('');
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('closes on Escape without firing onChange', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<DatePicker value={null} onChange={onChange} ariaLabel="Exam date" />);
    const trigger = screen.getByRole('button', { name: /Exam date/ });
    await user.click(trigger);
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(onChange).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(trigger);
  });

  it('moves focus with the arrow keys across days', async () => {
    const user = userEvent.setup();
    render(<DatePicker value="2027-01-15" onChange={vi.fn()} ariaLabel="Exam date" />);
    await user.click(screen.getByRole('button', { name: /Exam date/ }));
    const start = document.activeElement as HTMLElement;
    expect(start?.getAttribute('data-iso')).toBe('2027-01-15');

    await user.keyboard('{ArrowRight}');
    await waitFor(() => expect((document.activeElement as HTMLElement)?.getAttribute('data-iso')).toBe('2027-01-16'));
    await user.keyboard('{ArrowDown}');
    await waitFor(() => expect((document.activeElement as HTMLElement)?.getAttribute('data-iso')).toBe('2027-01-23'));
    await user.keyboard('{PageDown}');
    await waitFor(() => expect((document.activeElement as HTMLElement)?.getAttribute('data-iso')).toBe('2027-02-23'));
  });

  it('closes when pressing outside the popover', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(
      <div>
        <DatePicker value={null} onChange={onChange} ariaLabel="Exam date" />
        <button type="button">elsewhere</button>
      </div>,
    );
    await user.click(screen.getByRole('button', { name: /Exam date/ }));
    expect(screen.getByRole('dialog')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'elsewhere' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(onChange).not.toHaveBeenCalled();
  });
});
