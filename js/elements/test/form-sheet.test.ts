// @vitest-environment happy-dom
/**
 * A page may take a booking itself, a new one or one that is opened: a view asks it with `os-new-booking` or
 * `os-open-booking` before it opens its own form (M10).
 */
import { defaultRegistry, type TimelineController } from '@open-scheduler/core';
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

describe('a view’s form for a booking that exists', () => {
  const BOOKING = { id: 'b1', description: 'Team sync' };
  let element: HTMLElement;
  let sheet: FormSheet;

  beforeEach(() => {
    element = document.createElement('div');
    document.body.append(element);
    const controller = {
      known: (id: string) => (id === 'b1' ? BOOKING : undefined),
      timeline: { allowed: { b1: ['update', 'cancel'] } },
    } as unknown as TimelineController;
    sheet = new FormSheet({
      element,
      root: element.attachShadow({ mode: 'open' }),
      controller,
      locale: 'en',
      theme: 'light',
      registry: defaultRegistry,
      session: { hold: () => () => undefined, busyUntil: () => () => undefined },
    } as unknown as SheetHost);
  });
  afterEach(() => document.body.replaceChildren());

  it('asks the page first, with the booking and what the user may do with it', () => {
    const asked: CustomEvent[] = [];
    element.addEventListener('os-open-booking', (event) => asked.push(event));
    sheet.open({ bookingId: 'b1' });
    expect(asked.map(({ detail, cancelable }) => ({ detail, cancelable }))).toEqual([
      { detail: { booking: BOOKING, allowed: ['update', 'cancel'] }, cancelable: true },
    ]);
    expect(sheet.isOpen).toBe(true);
    sheet.open({ bookingId: 'b1' }); // open already: nothing to ask
    expect(asked).toHaveLength(1);
  });

  it('opens nothing when the page takes it', () => {
    element.addEventListener('os-open-booking', (event) => event.preventDefault());
    sheet.open({ bookingId: 'b1' });
    expect(sheet.isOpen).toBe(false);
  });

  it('opens without a question when the page itself wants the view’s form', () => {
    element.addEventListener('os-open-booking', (event) => event.preventDefault());
    sheet.openOwn('b1');
    expect(sheet.isOpen).toBe(true);
  });

  it('takes no part of the form for the second click of a double click, which opened it with its first', () => {
    const save = document.createElement('button');
    element.shadowRoot?.append(save);
    const pressed = vi.fn();
    save.addEventListener('click', pressed);
    const press = (detail: number) => {
      const init = { bubbles: true, cancelable: true, composed: true, detail };
      const kept = save.dispatchEvent(new MouseEvent('mousedown', init));
      save.dispatchEvent(new MouseEvent('click', init));
      return kept;
    };
    sheet.openOwn('b1');
    // Neither the press, which would give it the focus, nor the click.
    expect(press(2)).toBe(false);
    expect(pressed).not.toHaveBeenCalled();
    // From then on the form takes every click, a double click on a word of a text too.
    expect(press(1)).toBe(true);
    expect(press(2)).toBe(true);
    expect(pressed).toHaveBeenCalledTimes(2);
  });
});
