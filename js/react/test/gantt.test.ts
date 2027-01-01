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
  const tasks: GanttProps['tasks'] = [];
  const tooltip = () => 'Dig';
  const onGanttPlace = vi.fn<NonNullable<GanttProps['onGanttPlace']>>((event) => event.detail.done(false, 'Held'));
  const onGanttOpenLink = vi.fn();
  await act(async () => {
    root.render(
      createElement(Gantt, {
        tasks,
        tooltip,
        timeZone: 'Europe/Berlin',
        showCritical: true,
        onGanttPlace,
        onGanttOpenLink,
      }),
    );
  });
  await vi.waitFor(() => expect(loads).toEqual({ gantt: 1, others: 0 }));
  const element = container.querySelector('os-gantt') as unknown as HTMLElement & Record<string, unknown>;
  expect(element.tasks).toBe(tasks);
  expect(element.tooltip).toBe(tooltip);
  expect(element.getAttribute('time-zone')).toBe('Europe/Berlin');
  expect(element.getAttribute('show-critical')).toBe('true');
  expect(element.hasAttribute('tasks')).toBe(false);

  const done = vi.fn();
  element.dispatchEvent(new CustomEvent('os-gantt-place', { detail: { id: 'a', start: '2027-03-01', done } }));
  expect(done).toHaveBeenCalledWith(false, 'Held');
  element.dispatchEvent(new CustomEvent('os-gantt-open-link', { detail: { id: 'l' } }));
  expect(onGanttOpenLink).toHaveBeenCalledTimes(1);
  act(() => root.unmount());
});
