// @vitest-environment happy-dom
/** `<Gantt>`: lists go in as properties, the rest as attributes, and each question comes out with its `done`. */
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { Gantt, type GanttProps } from '../src/gantt';

const loads = vi.hoisted(() => ({ gantt: 0, others: 0 }));
vi.mock('@open-scheduler/elements/gantt', () => {
  loads.gantt++;
  return {};
});
vi.mock('@open-scheduler/elements', () => {
  loads.others++;
  return {};
});

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

it('hands over the plan and hears what the hand did, and loads only its own entry', async () => {
  const container = document.body.appendChild(document.createElement('div'));
  const root = createRoot(container);
  const total: NonNullable<GanttProps['tasks']>[number] = {
    id: 'build',
    parentId: null,
    name: 'Build',
    milestone: false,
    group: true,
    start: null,
    end: null,
    duration: 0,
    progress: 0,
    critical: false,
    late: false,
    parked: false,
    editable: true,
    color: null,
    deadline: null,
    cells: { cost: '40' },
    locked: ['cost'],
  };
  const tasks: GanttProps['tasks'] = [total];
  const periods: GanttProps['periods'] = [];
  const words: GanttProps['words'] = { task: 'step', tasks: 'steps' };
  const tooltip = () => 'Dig';
  const onGanttPlace = vi.fn<NonNullable<GanttProps['onGanttPlace']>>((event) => event.detail.done(false, 'Held'));
  const onGanttOpenLink = vi.fn();
  const onGanttResize = vi.fn<NonNullable<GanttProps['onGanttResize']>>();
  const onGanttMenu = vi.fn<NonNullable<GanttProps['onGanttMenu']>>((event) => event.preventDefault());
  await act(async () => {
    root.render(
      createElement(Gantt, {
        tasks,
        periods,
        words,
        tooltip,
        timeZone: 'Europe/Berlin',
        showCritical: true,
        fixedOrder: true,
        onGanttPlace,
        onGanttOpenLink,
        onGanttResize,
        onGanttMenu,
      }),
    );
  });
  await vi.waitFor(() => expect(loads).toEqual({ gantt: 1, others: 0 }));
  const element = container.querySelector('os-gantt') as unknown as HTMLElement & Record<string, unknown>;
  expect(element.tasks).toBe(tasks);
  expect(element.periods).toBe(periods);
  expect(element.words).toBe(words);
  expect(element.tooltip).toBe(tooltip);
  expect(element.getAttribute('time-zone')).toBe('Europe/Berlin');
  expect(element.getAttribute('show-critical')).toBe('true');
  expect(element.getAttribute('fixed-order')).toBe('true');
  expect(element.hasAttribute('tasks')).toBe(false);

  const done = vi.fn();
  element.dispatchEvent(new CustomEvent('os-gantt-place', { detail: { id: 'a', start: '2027-03-01', done } }));
  expect(done).toHaveBeenCalledWith(false, 'Held');
  element.dispatchEvent(new CustomEvent('os-gantt-open-link', { detail: { id: 'l' } }));
  expect(onGanttOpenLink).toHaveBeenCalledTimes(1);
  element.dispatchEvent(new CustomEvent('os-gantt-resize', { detail: { key: 'start', width: 180 } }));
  expect(onGanttResize.mock.lastCall?.[0].detail).toEqual({ key: 'start', width: 180 });
  const menu = new CustomEvent('os-gantt-menu', { detail: { id: 'a', ids: ['a'], x: 1, y: 2 }, cancelable: true });
  expect(element.dispatchEvent(menu)).toBe(false); // the page shows one, and the browser doesn't
  expect(onGanttMenu.mock.calls[0]?.[0].detail).toEqual({ id: 'a', ids: ['a'], x: 1, y: 2 });
  act(() => root.unmount());
});
