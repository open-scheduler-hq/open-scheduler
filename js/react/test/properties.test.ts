// @vitest-environment happy-dom
/**
 * Properties across renders (review I2): a component sets an element's property when its prop changes, not on every
 * render, so a parent's re-render neither reloads the timeline nor wipes what the user typed in the form.
 */
import { act, createElement, type ReactElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import { BookingForm, Timeline } from '../src/index';

vi.mock('@open-scheduler/elements', () => ({}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** Every property set on the stand-ins, in order: `[name, value]`. */
const sets: [string, unknown][] = [];

/** A stand-in for an element: its getters answer as the real ones do (a copy, or a default), and it counts sets. */
function standIn(names: readonly string[], defaults: Record<string, unknown>): CustomElementConstructor {
  class StandIn extends HTMLElement {
    readonly values = new Map<string, unknown>();
  }
  for (const name of names) {
    Object.defineProperty(StandIn.prototype, name, {
      get(this: StandIn) {
        const value = this.values.has(name) ? this.values.get(name) : defaults[name];
        return value && typeof value === 'object' ? { ...value } : value; // the timeline's filter getter copies
      },
      set(this: StandIn, value: unknown) {
        sets.push([name, value]);
        this.values.set(name, value);
      },
    });
  }
  return StandIn;
}

beforeAll(() => {
  customElements.define('os-timeline', standIn(['registry', 'getHeaders', 'filter', 'groupBy'], { filter: null }));
  customElements.define(
    'os-booking-form',
    standIn(['registry', 'getHeaders', 'draft', 'context', 'readOnly'], { readOnly: false, draft: null }),
  );
});

let root: Root | undefined;

afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  sets.length = 0;
  document.body.replaceChildren();
});

function render(element: ReactElement): HTMLElement & Record<string, unknown> {
  const container = document.body.firstElementChild ?? document.body.appendChild(document.createElement('div'));
  act(() => {
    root ??= createRoot(container);
    root.render(element);
  });
  return container.firstElementChild as HTMLElement & Record<string, unknown>;
}

it('sets an object prop once while it stays the same, though the getter answers a copy', () => {
  const filter = { text: 'scope' };
  for (let i = 0; i < 3; i++) render(createElement(Timeline, { workspace: 'w', filter }));
  expect(sets).toEqual([['filter', filter]]);
  const next = { text: 'laser' };
  render(createElement(Timeline, { workspace: 'w', filter: next }));
  expect(sets).toEqual([
    ['filter', filter],
    ['filter', next],
  ]);
});

it('leaves a property alone while its prop is undefined or null, and resets it once when a value goes away', () => {
  const registry = { plugins: [] };
  for (let i = 0; i < 3; i++) {
    render(createElement(BookingForm, { workspace: 'w', readOnly: undefined, draft: null, registry: undefined }));
  }
  expect(sets).toEqual([]);
  render(createElement(BookingForm, { workspace: 'w', registry: registry as never, readOnly: true }));
  render(createElement(BookingForm, { workspace: 'w', readOnly: undefined }));
  render(createElement(BookingForm, { workspace: 'w', readOnly: undefined }));
  expect(sets.slice(0, 2)).toEqual([
    ['registry', registry],
    ['readOnly', true],
  ]);
  expect(sets.slice(2)).toHaveLength(2);
  expect(sets.slice(2)).toEqual(
    expect.arrayContaining([
      ['registry', undefined],
      ['readOnly', undefined],
    ]),
  );
});

it('gives the element one getHeaders, which calls the latest function', () => {
  let element: Record<string, unknown> = {};
  for (const token of ['a', 'b', 'c']) {
    element = render(createElement(Timeline, { workspace: 'w', getHeaders: () => ({ Authorization: token }) }));
  }
  expect(sets.map(([name]) => name)).toEqual(['getHeaders']);
  expect((element.getHeaders as () => unknown)()).toEqual({ Authorization: 'c' });
  render(createElement(Timeline, { workspace: 'w' }));
  expect(sets.map(([name, value]) => [name, value === undefined])).toEqual([
    ['getHeaders', false],
    ['getHeaders', true],
  ]);
});

it('keeps what the user picked in the element while the prop stays the same', () => {
  const groupBy = { kind: 'tree' };
  const element = render(createElement(Timeline, { workspace: 'w', groupBy: groupBy as never }));
  (element as unknown as { values: Map<string, unknown> }).values.set('groupBy', { kind: 'none' }); // the toolbar's
  render(createElement(Timeline, { workspace: 'w', groupBy: groupBy as never, className: 'again' }));
  expect(element.groupBy).toEqual({ kind: 'none' });
  expect(sets).toEqual([['groupBy', groupBy]]);
});
