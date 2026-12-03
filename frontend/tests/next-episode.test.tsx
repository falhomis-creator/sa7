// T087 — "الحلقة التالية" and "هل ما زلت تشاهد؟" (FR-601, FR-603).
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { COUNTDOWN_S, forgetUnattended, NextEpisode, STILL_WATCHING_AFTER, unattendedEpisodes } from '../src/player/NextEpisode';

const NEXT = { id: 'c'.repeat(32), name: 'الحلقة 8' };
let go: ReturnType<typeof vi.fn<() => void>>;
beforeEach(() => {
  vi.useFakeTimers();
  forgetUnattended();
  go = vi.fn<() => void>();
});
afterEach(() => {
  vi.useRealTimers();
});
const show = (state: 'near' | 'ended') => render(<NextEpisode next={NEXT} state={state} onGo={go} />);
/** Second by second: each tick of the count is drawn before the next one is set. */
async function seconds(n: number) {
  for (let i = 0; i < n; i++) await act(() => vi.advanceTimersByTimeAsync(1000));
}
/** One episode ends and the count runs out with nobody there. */
async function unattendedEpisode() {
  const { unmount } = show('ended');
  await seconds(COUNTDOWN_S + 1);
  unmount();
}

describe('the last 30 seconds', () => {
  it('a button to the next episode, by its name; nothing starts by itself', async () => {
    show('near');
    expect(screen.getByText('الحلقة 8')).toBeTruthy();
    await seconds(60);
    expect(go).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'الحلقة التالية' }));
    expect(go).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('button', { name: 'إلغاء' })).toBeNull();
  });
});

describe('when the episode ends', () => {
  it('counts ten seconds down, then starts the next one by itself, once', async () => {
    show('ended');
    expect(screen.getByText(`تبدأ الحلقة التالية خلال ${COUNTDOWN_S} ث`)).toBeTruthy();
    await seconds(3);
    expect(screen.getByText(`تبدأ الحلقة التالية خلال ${COUNTDOWN_S - 3} ث`)).toBeTruthy();
    expect(go).not.toHaveBeenCalled();
    await seconds(COUNTDOWN_S - 3 - 1);
    expect(go).not.toHaveBeenCalled();
    await seconds(1);
    expect(go).toHaveBeenCalledTimes(1);
    await seconds(30);
    expect(go).toHaveBeenCalledTimes(1);
  });

  it('"شغّلها الآن" does not wait for the count', async () => {
    show('ended');
    fireEvent.click(screen.getByRole('button', { name: 'شغّلها الآن' }));
    expect(go).toHaveBeenCalledTimes(1);
  });

  it('"إلغاء" stops the count; the button to the next episode stays', async () => {
    show('ended');
    await seconds(4);
    fireEvent.click(screen.getByRole('button', { name: 'إلغاء' }));
    await seconds(60);
    expect(go).not.toHaveBeenCalled();
    expect(screen.queryByText(/خلال/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'الحلقة التالية' }));
    expect(go).toHaveBeenCalledTimes(1);
  });
});

describe('"هل ما زلت تشاهد؟" (FR-603)', () => {
  it(`after ${STILL_WATCHING_AFTER} episodes that followed one another with nobody there, nothing plays on until an answer`, async () => {
    for (let i = 0; i < STILL_WATCHING_AFTER; i++) await unattendedEpisode();
    expect(go).toHaveBeenCalledTimes(STILL_WATCHING_AFTER);
    expect(unattendedEpisodes()).toBe(STILL_WATCHING_AFTER);
    show('ended');
    expect(screen.getByRole('alertdialog', { name: 'هل ما زلت تشاهد؟' })).toBeTruthy();
    await seconds(120);
    expect(go).toHaveBeenCalledTimes(STILL_WATCHING_AFTER);
    fireEvent.pointerDown(screen.getByRole('button', { name: 'نعم، الحلقة التالية' }));
    // the touch itself does not take the question away
    expect(screen.getByRole('alertdialog')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'نعم، الحلقة التالية' }));
    expect(go).toHaveBeenCalledTimes(STILL_WATCHING_AFTER + 1);
    expect(unattendedEpisodes()).toBe(0);
  });

  it('"لا" leaves the episode ended, with the button to go on by hand', async () => {
    for (let i = 0; i < STILL_WATCHING_AFTER; i++) await unattendedEpisode();
    show('ended');
    fireEvent.click(screen.getByRole('button', { name: 'لا' }));
    await seconds(60);
    expect(go).toHaveBeenCalledTimes(STILL_WATCHING_AFTER);
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(screen.getByRole('button', { name: 'الحلقة التالية' })).toBeTruthy();
  });

  it.each(['pointerdown', 'keydown', 'touchstart'])('a %s anywhere on the page means someone is there: the count starts again', async (event) => {
    for (let i = 0; i < STILL_WATCHING_AFTER - 1; i++) await unattendedEpisode();
    show('near');
    fireEvent(document.body, new Event(event, { bubbles: true }));
    expect(unattendedEpisodes()).toBe(0);
    document.body.innerHTML = '';
    for (let i = 0; i < STILL_WATCHING_AFTER - 1; i++) await unattendedEpisode();
    show('ended');
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(screen.getByText(/خلال/)).toBeTruthy();
  });

  it('going on by hand is being there: it counts for nothing', async () => {
    await unattendedEpisode();
    show('ended');
    fireEvent.click(screen.getByRole('button', { name: 'شغّلها الآن' }));
    expect(unattendedEpisodes()).toBe(0);
  });

  it('the question does not come in the last 30 seconds, only at the end', async () => {
    for (let i = 0; i < STILL_WATCHING_AFTER; i++) await unattendedEpisode();
    show('near');
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });
});
