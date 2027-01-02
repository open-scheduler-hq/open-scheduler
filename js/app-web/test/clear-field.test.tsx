/**
 * The page moved for a field that took the focus behind the header or the phone's bar (`shell/clear-field.ts`), and the
 * page left alone where nobody moved the focus there: back from another tab, or with the focus gone on already. What
 * Safari does with it is in the browser test (`phone-bar.spec.ts`).
 */
import { act, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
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

it('moves the page for a link a key went to, by the margin it keeps, and not for one that was clicked', async () => {
  const link = document.createElement('a');
  link.href = '#here';
  link.style.scrollMarginTop = '10px';
  link.getBoundingClientRect = () => new DOMRect(0, 4, 100, 20);
  screen.getByRole('main').append(link);
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab' }));
  link.focus();
  await frames();
  expect(scrolled.mock.calls).toEqual([[0, -6]]);
  link.blur();
  window.dispatchEvent(new Event('pointerdown'));
  window.dispatchEvent(new Event('pointerup'));
  link.focus();
  await frames();
  expect(scrolled).toHaveBeenCalledTimes(1);
});

describe('a dialog', () => {
  /** A dialog's fields scroll between 100 and 400 px, and keep 32 px from both edges. Its field stands at `top`. */
  function dialog(top: number, height = 90): { body: HTMLElement; note: HTMLElement; moved: () => number } {
    const body = document.body.appendChild(document.createElement('div'));
    body.className = 'dialog-body';
    body.style.scrollPaddingTop = '32px';
    body.style.scrollPaddingBottom = '32px';
    body.getBoundingClientRect = () => new DOMRect(0, 100, 300, 300);
    const note = body.appendChild(document.createElement('textarea'));
    note.getBoundingClientRect = () => new DOMRect(0, top, 200, height);
    body.scrollTop = 500;
    return { body, note, moved: () => body.scrollTop - 500 };
  }
  afterEach(() => document.querySelector('.dialog-body')?.remove());
  const tab = () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab' }));

  it('scrolls for the whole of a field a key went to, and the page stays', async () => {
    const { note, moved } = dialog(333);
    tab();
    note.focus();
    await frames();
    expect(moved()).toBe(55); // its end, 423, comes to 368
    expect(scrolled).not.toHaveBeenCalled();
  });

  it('scrolls back for a field above, and for one higher than the room shows its beginning', async () => {
    const above = dialog(92);
    tab();
    above.note.focus();
    await frames();
    expect(above.moved()).toBe(-40);
    above.body.remove();
    const high = dialog(200, 600);
    tab();
    high.note.focus();
    await frames();
    expect(high.moved()).toBe(68); // its top, 200, comes to 132
  });

  it('stays for a field in sight, and for one that was touched', async () => {
    const seen = dialog(200);
    tab();
    seen.note.focus();
    await frames();
    expect(seen.moved()).toBe(0);
    seen.body.remove();
    const touched = dialog(333);
    window.dispatchEvent(new Event('pointerdown'));
    window.dispatchEvent(new Event('pointerup'));
    touched.note.focus();
    await frames();
    expect(touched.moved()).toBe(0);
  });
});

describe('a plan', () => {
  /** A plan 100 px over the window's edge, with a booking 60 px over it and one in sight. */
  function plan(): Record<'host' | 'high' | 'low', HTMLElement> {
    const host = document.createElement('os-timeline');
    host.getBoundingClientRect = () => new DOMRect(0, -100, 300, 600);
    const root = host.attachShadow({ mode: 'open' });
    const booking = (top: number) => {
      const made = root.appendChild(document.createElement('div'));
      made.tabIndex = 0;
      made.getBoundingClientRect = () => new DOMRect(0, top, 100, 30);
      return made;
    };
    screen.getByRole('main').append(host);
    return { host, high: booking(-60), low: booking(200) };
  }
  /** A key pressed and let go in the plan, as the page hears of it: on the plan. `go`: where it moves the focus. */
  const press = (host: HTMLElement, key: string, go?: HTMLElement) => {
    host.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
    go?.focus();
    host.dispatchEvent(new KeyboardEvent('keyup', { key, bubbles: true }));
  };
  const click = (part: HTMLElement) => {
    window.dispatchEvent(new Event('pointerdown'));
    part.focus();
    window.dispatchEvent(new Event('pointerup'));
  };

  it('moves the page for the booking a key went to, once', async () => {
    const { host, high, low } = plan();
    press(host, 'Tab', low);
    await frames();
    expect(scrolled).not.toHaveBeenCalled();
    press(host, 'Tab', high);
    await frames();
    expect(scrolled.mock.calls).toEqual([[0, -60]]);
    // Page Down, with the booking still in focus: the page goes where the person sends it.
    press(host, 'PageDown');
    await frames();
    expect(scrolled).toHaveBeenCalledTimes(1);
  });

  it('moves the page once for a key held down, whose last repeats went no further', async () => {
    const { host, high, low } = plan();
    low.focus();
    host.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }));
    high.focus();
    host.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true, repeat: true }));
    host.dispatchEvent(new KeyboardEvent('keyup', { key: 'ArrowUp', bubbles: true }));
    await frames();
    expect(scrolled.mock.calls).toEqual([[0, -60]]);
  });

  it('leaves the page alone for a booking that was clicked, also at the next key', async () => {
    const { host, high, low } = plan();
    click(high);
    await frames();
    // Scrolled away with the wheel, and then a key that moves no focus.
    press(host, 'Shift');
    press(host, 'PageDown');
    await frames();
    expect(scrolled).not.toHaveBeenCalled();
    // From there on with the keyboard, and back to it: now the page goes with it.
    press(host, 'Tab', low);
    press(host, 'Tab', high);
    await frames();
    expect(scrolled.mock.calls).toEqual([[0, -60]]);
  });
});
