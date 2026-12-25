/**
 * The page moved for a field that took the focus behind the header or the phone's bar (`shell/clear-field.ts`), and the
 * page left alone where nobody moved the focus there: back from another tab, or with the focus gone on already. What
 * Safari does with it is in the browser test (`phone-bar.spec.ts`).
 */
import { act, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useClearFields } from '../src/shell/clear-field';

function Page() {
  useClearFields();
  return (
    <main>
      <input aria-label="Name" />
      <input aria-label="Email" />
      <button type="button">Save</button>
    </main>
  );
}

const scrolled = vi.fn();
beforeEach(() => {
  scrolled.mockClear();
  vi.stubGlobal('scrollBy', scrolled);
  render(<Page />);
  // Every field stands 40 px above the window's top edge.
  for (const field of screen.getAllByRole('textbox')) field.getBoundingClientRect = () => new DOMRect(0, -40, 200, 36);
});
afterEach(() => vi.unstubAllGlobals());

const field = (name: string) => screen.getByRole('textbox', { name });

/** The two frames the page waits for the browser's own scrolling, and one more. */
async function frames(): Promise<void> {
  for (let i = 0; i < 3; i += 1) await act(() => new Promise((done) => requestAnimationFrame(() => done(undefined))));
}

/** Another tab, and back: the browser tells the window, and the field that kept the focus, once more. */
function awayAndBack(kept: HTMLElement): void {
  window.dispatchEvent(new FocusEvent('blur'));
  window.dispatchEvent(new FocusEvent('focus'));
  kept.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
}

it('moves the page for a field that takes the focus above the window’s edge', async () => {
  field('Name').focus();
  await frames();
  expect(scrolled.mock.calls).toEqual([[0, -40]]);
});

it('leaves the page where the person scrolled it when they come back from another tab', async () => {
  field('Name').focus();
  await frames();
  scrolled.mockClear();
  awayAndBack(field('Name'));
  await frames();
  expect(scrolled).not.toHaveBeenCalled();
});

it('moves the page again for the next field after they came back, and for the first one gone back to', async () => {
  field('Name').focus();
  await frames();
  awayAndBack(field('Name'));
  scrolled.mockClear();
  field('Email').focus();
  await frames();
  expect(scrolled).toHaveBeenCalledTimes(1);
  field('Name').focus();
  await frames();
  expect(scrolled).toHaveBeenCalledTimes(2);
});

it('leaves the page alone when the focus has gone on to a button meanwhile', async () => {
  field('Name').focus();
  screen.getByRole('button', { name: 'Save' }).focus();
  await frames();
  expect(scrolled).not.toHaveBeenCalled();
});

it('moves the page for a refused field pressed for after they came back, where the browser said nothing of the return', async () => {
  field('Name').focus();
  await frames();
  window.dispatchEvent(new FocusEvent('blur'));
  window.dispatchEvent(new FocusEvent('focus'));
  scrolled.mockClear();
  // Safari: a pressed button takes no focus, and the refused form gives it back to the field.
  window.dispatchEvent(new Event('pointerdown'));
  field('Name').blur();
  window.dispatchEvent(new Event('pointerup'));
  field('Name').focus();
  await frames();
  expect(scrolled).toHaveBeenCalledTimes(1);
});
