// T131.1 — The window a free card is shown in (CardDialog.tsx; decisions ق-11.96, ق-11.97).

import { fireEvent, render, screen, within } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CardDialog } from '../src/components/CardDialog';

afterEach(() => {
  document.body.style.overflow = '';
});

function Two() {
  const [a, setA] = useState(true);
  const [b, setB] = useState(true);
  return (
    <>
      {a && (
        <CardDialog title="الأولى" close={() => setA(false)}>
          <p>أ</p>
        </CardDialog>
      )}
      {b && (
        <CardDialog title="الثانية" close={() => setB(false)}>
          <p>ب</p>
        </CardDialog>
      )}
    </>
  );
}

describe('CardDialog', () => {
  it('named by its title, with the icon and the line under it; drawn on the body, not where it is opened', () => {
    const { container } = render(
      <section>
        <CardDialog title="مبروك!" icon={<svg data-testid="gift" />} subtitle="الهلال ضد النصر" close={() => undefined}>
          <p>المحتوى</p>
        </CardDialog>
      </section>,
    );
    const dialog = screen.getByRole('dialog', { name: 'مبروك!' });
    expect(dialog.getAttribute('aria-modal')).toBe('true');
    expect(within(dialog).getByTestId('gift')).toBeTruthy();
    expect(within(dialog).getByText('الهلال ضد النصر')).toBeTruthy();
    expect(within(dialog).getByText('المحتوى')).toBeTruthy();
    expect(container.querySelector('[role="dialog"]')).toBeNull();
    expect(dialog.parentElement?.parentElement).toBe(document.body);
  });

  it('closed by the ✕ at its top and by «إغلاق» at its bottom; a tap outside it or on it does nothing', () => {
    const close = vi.fn();
    render(
      <CardDialog title="نافذة" close={close}>
        <p>المحتوى</p>
      </CardDialog>,
    );
    const dialog = screen.getByRole('dialog');
    fireEvent.click(dialog.parentElement as HTMLElement);
    fireEvent.click(dialog);
    fireEvent.click(within(dialog).getByText('المحتوى'));
    expect(close).not.toHaveBeenCalled();
    const x = within(dialog).getByRole('button', { name: 'إغلاق النافذة' });
    fireEvent.click(x);
    expect(close).toHaveBeenCalledTimes(1);
    fireEvent.click(within(dialog).getByRole('button', { name: 'إغلاق' }));
    expect(close).toHaveBeenCalledTimes(2);
  });

  it('the ✕ is first in the window and a 44px target; both buttons sit outside the part that scrolls', () => {
    render(
      <CardDialog title="نافذة" close={() => undefined}>
        <p>المحتوى</p>
      </CardDialog>,
    );
    const dialog = screen.getByRole('dialog');
    const buttons = within(dialog).getAllByRole('button');
    expect(buttons.map((b) => b.getAttribute('aria-label') ?? b.textContent)).toEqual(['إغلاق النافذة', 'إغلاق']);
    expect((buttons[0] as HTMLElement).className).toContain('size-11');
    expect(dialog.className).toContain('max-h-dialog');
    const scroller = within(dialog).getByText('المحتوى').parentElement as HTMLElement;
    expect(scroller.className).toContain('overflow-y-auto');
    expect(scroller.className).toContain('min-h-0');
    for (const b of buttons) expect(scroller.contains(b)).toBe(false);
  });

  it('Esc closes it; with two open, only the one on top', () => {
    render(<Two />);
    expect(screen.getAllByRole('dialog')).toHaveLength(2);
    fireEvent.keyDown(document, { key: 'Enter' });
    expect(screen.getAllByRole('dialog')).toHaveLength(2);
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.getByRole('dialog', { name: 'الأولى' })).toBeTruthy();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('the page behind it does not move while one is open, and gets its own overflow back after the last', () => {
    document.body.style.overflow = 'clip';
    const { rerender, unmount } = render(<Two />);
    expect(document.body.style.overflow).toBe('hidden');
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(document.body.style.overflow).toBe('hidden');
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(document.body.style.overflow).toBe('clip');
    rerender(<Two />);
    unmount();
    expect(document.body.style.overflow).toBe('clip');
  });

  it('takes the focus when it opens, and gives it back when it closes', () => {
    function Opener() {
      const [open, setOpen] = useState(false);
      return (
        <>
          <button type="button" onClick={() => setOpen(true)}>
            افتح
          </button>
          {open && (
            <CardDialog title="نافذة" close={() => setOpen(false)}>
              <p>المحتوى</p>
            </CardDialog>
          )}
        </>
      );
    }
    render(<Opener />);
    const opener = screen.getByRole('button', { name: 'افتح' });
    opener.focus();
    fireEvent.click(opener);
    expect(document.activeElement).toBe(screen.getByRole('dialog'));
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(document.activeElement).toBe(opener);
  });

  it('calls the latest close it was given', () => {
    const first = vi.fn();
    const second = vi.fn();
    const { rerender } = render(
      <CardDialog title="نافذة" close={first}>
        <p>المحتوى</p>
      </CardDialog>,
    );
    rerender(
      <CardDialog title="نافذة" close={second}>
        <p>المحتوى</p>
      </CardDialog>,
    );
    fireEvent.keyDown(document, { key: 'Escape' });
    fireEvent.click(screen.getByRole('button', { name: 'إغلاق النافذة' }));
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(2);
  });

  it('never taller than the screen: 100vh for the older phones, then the visible height less the notch and the bar', () => {
    const css = readFileSync(path.resolve(import.meta.dirname, '../src/styles.css'), 'utf8');
    const rule = /@utility max-h-dialog \{([^}]*)\}/.exec(css)?.[1] ?? '';
    const lines = rule
      .split(';')
      .map((l) => l.trim())
      .filter(Boolean);
    expect(lines).toEqual(['max-height: calc(100vh - 2rem)', 'max-height: calc(100dvh - 2rem - env(safe-area-inset-top) - env(safe-area-inset-bottom))']);
  });
});
