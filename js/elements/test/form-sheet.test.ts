// @vitest-environment happy-dom
/** A page may take a new booking itself: a view asks it with `os-new-booking` before it opens its own form (M10). */
import { defaultRegistry } from '@open-scheduler/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FormSheet, type SheetHost } from '../src/views/form-sheet';
import { fakeController } from './form-fixtures';

// The form itself is another test's (`timeline-form.test.ts`): here only whether it opens.
vi.mock('../src/form/open', () => ({
  openBookingForm: () => ({ closed: new Promise(() => undefined), close: () => undefined }),
}));
vi.mock('../src/form/os-booking-form', () => ({ OsBookingForm: class extends HTMLElement {} }));

const START = new Date('2027-01-10T23:00:00Z');
const END = new Date('2027-01-12T23:00:00Z');

describe('a view’s form for a new booking', () => {
  let element: HTMLElement;
  let sheet: FormSheet;
  const asked: CustomEvent[] = [];
  const discard = vi.fn();

  beforeEach(() => {
    asked.length = 0;
    discard.mockClear();
    element = document.createElement('div');
    document.body.append(element);
    const root = element.attachShadow({ mode: 'open' });
    const { controller } = fakeController(() => new Response(null, { status: 404 }));
    sheet = new FormSheet({
      element,
      root,
      controller,
      locale: 'en',
      theme: 'light',
      registry: defaultRegistry,
      session: { hold: () => () => undefined, busyUntil: () => () => undefined },
      put: async () => undefined,
      remove: () => undefined,
      warned: () => undefined,
      reload: async () => undefined,
    } as unknown as SheetHost);
  });
  afterEach(() => document.body.replaceChildren());

  const draw = () => sheet.open({ draft: { resources: ['r1'], start: START, end: END } }, { id: 'drawn', discard });

  it('asks the page first, and opens as before when it lets it', () => {
    element.addEventListener('os-new-booking', (event) => asked.push(event as CustomEvent));
    draw();
    expect(asked).toHaveLength(1);
    expect(asked[0]?.detail).toEqual({ resources: ['r1'], start: START, end: END });
    expect(asked[0]?.cancelable).toBe(true);
    expect(sheet.isOpen).toBe(true);
    expect(discard).not.toHaveBeenCalled();
  });

  it('opens nothing and takes the drawn bar off when the page takes it', () => {
    element.addEventListener('os-new-booking', (event) => event.preventDefault());
    draw();
    expect(sheet.isOpen).toBe(false);
    expect(discard).toHaveBeenCalledTimes(1);
    draw(); // and the next one is asked for again
    expect(discard).toHaveBeenCalledTimes(2);
  });

  it('doesn’t ask for a booking that exists, nor while a form is open', () => {
    element.addEventListener('os-new-booking', (event) => asked.push(event as CustomEvent));
    sheet.open({ bookingId: 'b1' });
    draw();
    expect(asked).toHaveLength(0);
  });
});
