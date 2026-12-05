// @vitest-environment happy-dom
import { act, createElement, StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { Calendar } from '../src/calendar';
import { Timeline } from '../src/index';

/** Each import of the elements, and the `api-base` the first element had when it came (its own file: a module loads once). */
const loads = vi.hoisted(() => ({ elements: [] as (string | null)[], calendar: [] as (string | null)[] }));

vi.mock('@open-scheduler/elements', () => {
  loads.elements.push(document.querySelector('os-timeline')?.getAttribute('api-base') ?? null);
  return {};
});

vi.mock('@open-scheduler/elements/calendar', () => {
  loads.calendar.push(document.querySelector('os-calendar')?.getAttribute('api-base') ?? null);
  return {};
});

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

it('imports the elements in the browser only once, after the attributes are set; Calendar its own entry', async () => {
  const container = document.createElement('div');
  document.body.append(container);
  expect(loads.elements).toEqual([]); // importing the components loads nothing
  const root = createRoot(container);
  await act(async () => {
    root.render(
      createElement(
        StrictMode,
        null,
        createElement(Timeline, { apiBase: '/s' }),
        createElement(Timeline, { apiBase: '/t' }),
        createElement(Calendar, { apiBase: '/c' }),
      ),
    );
  });
  await vi.waitFor(() => expect(loads.calendar).toHaveLength(1));
  expect(loads.elements).toEqual(['/s']);
  expect(loads.calendar).toEqual(['/c']);
  expect(container.querySelector('os-calendar')).not.toBeNull();
  act(() => root.unmount());
});
