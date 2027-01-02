/**
 * A plan's chart (M12 spec §3.5, §5.1, §5.3): what the element is given, and what each of its events sends. The element
 * is a plain stand-in that keeps what it is handed and fires the events.
 */

import type { GanttChanges, GanttLink, GanttTask } from '@open-scheduler/elements/gantt';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createAppTranslator } from '../src/i18n';
import {
  dataChanges,
  deleteOperations,
  drawOperation,
  editOperation,
  ganttData,
  numberWidth,
  placeOperation,
} from '../src/products/gantt/chart-data';
import { newId } from '../src/products/gantt/data';
import { periodText, type Words } from '../src/products/gantt/words';
import { NARROW_QUERY } from '../src/shell/narrow';
import { mouse } from './controls';
import { json } from './fake-api';
import { type GanttWorld, ganttWorld, PLAN, PlanServer, STATUSES, settingsOut, taskId, taskOut } from './gantt';
import { mediaOf } from './pointer';
import { renderApp } from './render';

/** What the element is told and asked, in the order it happens. */
const log: string[] = [];

interface Stand extends HTMLElement {
  tasks: GanttTask[];
  links: GanttLink[];
  applied: GanttChanges[];
  scrolled: string[];
  paged: number[];
  editing?: boolean;
  /** What the element does when it's told to end what is being typed: asks for it, or returns why it can't. */
  finishEditing?: () => string | undefined;
}

vi.mock('@open-scheduler/elements/gantt', () => {
  class Element extends HTMLElement {
    constructor() {
      super();
      this.attachShadow({ mode: 'open' });
    }
    apply(changes: GanttChanges) {
      const own = this as unknown as Stand;
      own.applied ??= [];
      own.applied.push(changes);
      log.push(`apply ${(changes.tasks ?? []).map((task) => task.name).join(',')}`);
    }
    scrollToDate(moment: string) {
      const own = this as unknown as Stand;
      own.scrolled ??= [];
      own.scrolled.push(moment);
    }
    scrollByPage(by: number) {
      const own = this as unknown as Stand;
      own.paged ??= [];
      own.paged.push(by);
    }
  }
  if (!customElements.get('os-gantt')) customElements.define('os-gantt', Element);
  return {};
});

const dig = taskOut(1, { name: 'Dig', deadline: '2027-03-02', end: '2027-03-04', last_day: '2027-03-03' });
const pour = taskOut(2, { name: 'Pour', start: '2027-03-04', end: '2027-03-07', last_day: '2027-03-06' });
const roof = taskOut(3, { name: 'Roof', milestone: true, duration: 0, start: '2027-03-08', end: '2027-03-09' });
const house = taskOut(4, { name: 'House', group: true });
const wall = taskOut(5, { name: 'Wall', parent_id: taskId(4) });
const link = { id: taskId(70), source_id: taskId(1), target_id: taskId(2), type: 'fs' as const, lag: 0, broken: true };

const now: Words = {
  t: createAppTranslator('en').t,
  tag: 'en',
  unit: 'day',
  zone: 'UTC',
  today: '2027-03-04',
};
const none = settingsOut();

const server = (overrides = {}) => new PlanServer(overrides, [dig, pour, roof, house, wall], [link]);

describe('from the store to the element', () => {
  it('gives dates as they are, and says what is late, parked and editable', () => {
    const parked = taskOut(6, { parent_id: taskId(4), start: null, end: null, last_day: null });
    const { tasks, links } = ganttData([dig, { ...house, parked: true }, parked, roof], [link], true, now, none);
    expect(tasks[0]).toMatchObject({ start: '2027-03-01', end: '2027-03-04', late: true, editable: true });
    expect(tasks[0]?.milestoneAt).toBeUndefined();
    expect(tasks[2]).toMatchObject({ parentId: taskId(4), parked: true, start: null, end: null });
    // A milestone stands at one moment.
    expect(tasks[3]).toMatchObject({ start: '2027-03-09', end: '2027-03-09', milestoneAt: 'end' });
    expect(links).toEqual([{ id: taskId(70), source: taskId(1), target: taskId(2), type: 'fs', lag: 0, broken: true }]);
    expect(ganttData([dig], [], false, now, none).tasks[0]?.editable).toBe(false);
  });

  it('calls late what isn’t finished and is over or ends after its deadline, as the list of plans counts it', () => {
    const lateOn = (today: string, task: object, unit: 'day' | 'time' = 'day') =>
      ganttData([{ ...pour, ...task }], [], true, { ...now, unit, today }, none).tasks[0]?.late;
    expect(lateOn('2027-03-06', {})).toBe(false); // its last day
    expect(lateOn('2027-03-07', {})).toBe(true);
    expect(lateOn('2027-03-07', { progress: 100 })).toBe(false);
    expect(lateOn('2027-03-01', { deadline: '2027-03-06' })).toBe(false);
    expect(lateOn('2027-03-01', { deadline: '2027-03-05' })).toBe(true);
    expect(lateOn('2027-03-01', { deadline: '2027-03-05', progress: 100 })).toBe(false);
    expect(lateOn('2027-03-20', { group: true })).toBe(false);
    expect(lateOn('2027-03-01', { group: true, deadline: '2027-03-05' })).toBe(true);
    const timed = { start: '2027-03-04T08:00:00Z', end: '2027-03-04T09:00:00Z', last_day: null };
    expect(lateOn('2027-03-04T08:59:00Z', timed, 'time')).toBe(false);
    expect(lateOn('2027-03-04T09:00:00Z', timed, 'time')).toBe(true);
  });

  const COST = { key: 'cost', label: 'Cost', type: 'number' };
  const own = settingsOut({
    statuses: STATUSES,
    fields: [
      COST,
      { key: 'ready', label: 'Ready', type: 'boolean' },
      { key: 'tags', label: 'Tags', type: 'select', multiple: true, options: [{ value: 'a', label: 'Roof' }] },
      { key: 'place', label: 'Place', type: 'text' },
    ],
  });

  it('gives each cell of the plan’s own fields as its editor has it, and a group its totals, which are locked', () => {
    const filled = { ...dig, status: 'doing', fields: { cost: 2400.5, ready: false, tags: ['a'] } };
    const group = { ...house, status: null, fields: { place: 'North' }, totals: { cost: 9000 } };
    const { tasks } = ganttData([filled, group], [], true, now, own);
    expect(tasks[0]?.cells).toEqual({
      status: 'doing',
      'field:cost': '2400.5',
      'field:ready': 'false',
      // No editor for several: it's read there.
      'field:tags': 'Roof',
    });
    expect(tasks[0]?.locked).toBeUndefined();
    expect(tasks[1]?.cells).toEqual({ 'field:cost': '9000', 'field:place': 'North' });
    expect(tasks[1]?.locked).toEqual(['status', 'field:cost']);
  });

  it('gives a group an average with few digits, and a typed number with all', () => {
    const settings = { ...own, totals: { cost: 'average' as const } };
    const group = { ...house, totals: { cost: 550 / 3 } };
    const { tasks } = ganttData([{ ...dig, fields: { cost: 0.12345 } }, group], [], true, now, settings);
    expect(tasks.map((task) => task.cells?.['field:cost'])).toEqual(['0.12345', '183.33']);
  });

  it('makes the column of the numbers as wide as the longest of them needs', () => {
    const rows = (count: number, parent: string | null, from: number) =>
      Array.from({ length: count }, (_, n) => ({ id: taskId(from + n), parent_id: parent }));
    expect(numberWidth(rows(9, null, 1))).toBe(52); // 9
    expect(numberWidth([...rows(2, null, 1), ...rows(3, taskId(2), 10)])).toBe(52); // 2.3
    const deep = [...rows(10, null, 1), ...rows(12, taskId(10), 20), ...rows(3, taskId(31), 40)];
    expect(numberWidth(deep)).toBe(84); // 10.12.3
  });

  it('colors a bar by its status, if it has no color of its own', () => {
    const color = (task: object) => ganttData([{ ...dig, ...task }], [], true, now, own).tasks[0]?.color;
    expect(color({ status: 'doing' })).toBe('#4f7cac');
    expect(color({ status: 'doing', color: '#ff0000' })).toBe('#ff0000');
    expect(color({ status: 'gone' })).toBeNull();
    expect(color({ status: 'done', group: true })).toBeNull();
  });

  it('gives after a change only what changed, and again what was asked for', () => {
    const before = ganttData([dig, pour], [link], true, now, none);
    const after = ganttData([dig, { ...pour, name: 'Concrete' }], [], true, now, none);
    expect(dataChanges(before, after)).toEqual({ tasks: [after.tasks[1]], deletedLinks: [taskId(70)] });
    expect(dataChanges(before, before)).toBeNull();
    // A drop the server put back where it was: the bar has to hear that.
    expect(dataChanges(before, before, [taskId(1)])).toEqual({ tasks: [before.tasks[0]] });
    expect(dataChanges(before, ganttData([dig], [link], true, now, none))).toEqual({ deletedTasks: [taskId(2)] });
  });
});

describe('what the hand does', () => {
  const at = { op: 'task.place', id: taskId(1), version: dig.version };

  it('moves, and changes a length from either end', () => {
    expect(placeOperation(dig, { start: '2027-03-05' }, 'day')).toEqual({ ...at, start: '2027-03-05' });
    expect(placeOperation(dig, { end: '2027-03-06', duration: 5 }, 'day')).toEqual({ ...at, duration: 5 });
    // The server takes no more than two of the three.
    expect(placeOperation(dig, { start: '2027-03-02', end: '2027-03-04', duration: 2 }, 'day')).toEqual({
      ...at,
      start: '2027-03-02',
      duration: 2,
    });
  });

  it('sends a milestone’s day, not the moment the chart has', () => {
    const moved = { op: 'task.place', id: taskId(3), version: roof.version, start: '2027-03-11' };
    expect(placeOperation(roof, { start: '2027-03-12' }, 'day')).toEqual(moved);
    expect(placeOperation({ ...roof, milestone_at: 'start' }, { start: '2027-03-11' }, 'day')).toEqual(moved);
    expect(editOperation(roof, 'start', '2027-03-12', 'day')).toEqual(moved);
  });

  it('turns a typed cell into its operation', () => {
    const change = { op: 'task.change', id: taskId(1), version: dig.version };
    expect(editOperation(dig, 'name', 'Excavate', 'day')).toEqual({ ...change, name: 'Excavate' });
    expect(editOperation(dig, 'progress', 40, 'day')).toEqual({ ...change, progress: 40 });
    expect(editOperation(dig, 'deadline', null, 'day')).toEqual({ ...change, deadline: null });
    expect(editOperation(dig, 'start', '2027-03-05', 'day')).toEqual({ ...at, start: '2027-03-05' });
    expect(editOperation(dig, 'start', null, 'day')).toEqual({ ...at, start: null });
    expect(editOperation(dig, 'end', '2027-03-06', 'day')).toEqual({ ...at, end: '2027-03-06' });
    expect(editOperation(dig, 'duration', 4, 'day')).toEqual({ ...at, duration: 4 });
  });

  it('turns a typed cell of the plan’s own fields, and a chosen status, into its operation', () => {
    const change = { op: 'task.change', id: taskId(1), version: dig.version };
    const fields = [
      { key: 'cost', label: 'Cost', type: 'number' },
      { key: 'ready', label: 'Ready', type: 'boolean' },
    ];
    expect(editOperation(dig, 'field:cost', 12.5, 'day', fields)).toEqual({ ...change, fields: { cost: 12.5 } });
    expect(editOperation(dig, 'field:cost', null, 'day', fields)).toEqual({ ...change, fields: { cost: null } });
    expect(editOperation(dig, 'field:ready', 'false', 'day', fields)).toEqual({ ...change, fields: { ready: false } });
    expect(editOperation(dig, 'field:gone', 'x', 'day', fields)).toBeNull();
    expect(editOperation(dig, 'status', 'done', 'day')).toEqual({ ...change, status: 'done' });
    // A task always has a status.
    expect(editOperation(dig, 'status', null, 'day')).toBeNull();
  });

  it('draws a date for a task without any, or a new task', () => {
    const drawn = { start: '2027-03-01T08:00:00Z', end: '2027-03-01T09:30:00Z' };
    expect(drawOperation(undefined, drawn, 'time', 'New task', taskId(9))).toEqual({
      op: 'task.add',
      id: taskId(9),
      name: 'New task',
      milestone: false,
      unscheduled: false,
      start: drawn.start,
      duration: 90,
    });
    expect(drawOperation(undefined, { start: null, end: null, name: 'Paint' }, 'day', 'New task', taskId(9))).toEqual({
      op: 'task.add',
      id: taskId(9),
      name: 'Paint',
      milestone: false,
      unscheduled: false,
    });
    expect(drawOperation(dig, { start: '2027-03-02', end: '2027-03-05' }, 'day', 'x', taskId(9))).toEqual({
      ...at,
      start: '2027-03-02',
      end: '2027-03-05',
    });
  });

  it('deletes what is in a deleted group with it, once', () => {
    const byId = new Map([dig, house, wall].map((task) => [task.id, task]));
    expect(deleteOperations([taskId(4), taskId(5)], byId)).toEqual({
      first: house,
      operations: [{ op: 'task.delete', id: taskId(4), version: house.version }],
      group: house,
      inside: 1,
    });
  });
});

const PAGE = `/o/a/gantt?plan=${PLAN}`;
const ONE = '/api/v1/plugins/products/gantt/plans/{plan_id}';

const element = () => document.querySelector('os-gantt') as unknown as Stand;

async function open(options: GanttWorld = {}, query = '') {
  mouse();
  const plan = options.server ?? server();
  const api = ganttWorld({ ...options, server: plan });
  const view = renderApp(`${PAGE}${query}`, api, { strict: true });
  await screen.findByRole('heading', { level: 1, name: 'New website' });
  await waitFor(() => expect(element()?.tasks?.length).toBe(plan.tasks.size));
  await waitFor(() => expect(typeof (element() as unknown as { apply?: unknown }).apply).toBe('function'));
  return { api, plan, ...view };
}

type World = ReturnType<typeof ganttWorld>;
const operations = (api: World) =>
  api.requests
    .filter((request) => request.method === 'POST' && request.path.endsWith('/changes'))
    .map((request) => (request.body as { operations: unknown[] }).operations);

/** What the element is answered: `true` or `false`, and the sentence. */
function fire(name: string, detail: object) {
  const done = vi.fn((ok: boolean) => void log.push(`done ${ok}`));
  act(() => {
    element().dispatchEvent(new CustomEvent(name, { detail: { ...detail, done } }));
  });
  return done;
}

const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }));

beforeEach(() => {
  log.length = 0;
});

describe('the chart', () => {
  it('is the view that opens, with its columns and its tools', async () => {
    await open();
    expect(screen.getByRole('button', { name: 'Chart' }).getAttribute('aria-pressed')).toBe('true');
    const chart = element() as unknown as { columns: { key: string }[]; tooltip(id: string): string };
    expect(chart.columns.map((column) => column.key)).toEqual([
      'number',
      'name',
      'start',
      'duration',
      'progress',
      'status',
    ]);
    expect(element().getAttribute('unit')).toBe('day');
    expect(element().getAttribute('today')).toBe('2027-03-10');
    expect(element().hasAttribute('read-only')).toBe(false);
    for (const name of ['Today', 'Undo', 'Redo']) expect(screen.getByRole('button', { name })).toBeTruthy();
    press('View: All tasks');
    fireEvent.click(await screen.findByRole('menuitemcheckbox', { name: 'Critical path' }));
    expect(element().hasAttribute('show-critical')).toBe(true);
    press('Today');
    // The day itself, not the task nearest to it.
    expect(element().scrolled).toEqual(['2027-03-10']);
  });

  it('goes to earlier and later dates with the arrows beside “Today”', async () => {
    await open();
    press('Forward');
    press('Forward');
    press('Back');
    expect(element().paged).toEqual([1, 1, -1]);
  });

  it('names the months in view, and the days where it shows hours', async () => {
    await open();
    const shows = (start: string, end: string) =>
      act(async () => {
        element().dispatchEvent(new CustomEvent('os-gantt-shown', { detail: { start, end } }));
      });
    const name = () => screen.getByRole('group', { name: 'Dates shown' }).nextElementSibling?.textContent;
    await shows('2027-01-01', '2027-01-31');
    expect(name()).toBe('January 2027');
    await shows('2027-01-31', '2027-05-01');
    expect(name()).toMatch(/^Jan\s–\sMay 2027$/);
    await shows('2026-12-27', '2027-05-18');
    expect(name()).toMatch(/^Dec 2026\s–\sMay 2027$/);
    const words = { tag: 'en-US', unit: 'time', zone: 'Europe/Berlin' } as Words;
    expect(periodText(words, '2027-03-01T23:30:00Z', '2027-03-02T12:00:00Z', true)).toBe('Mar 2, 2027');
  });

  it('has one line of buttons for the chart, the list and the history', async () => {
    await open();
    const undo = screen.getByRole('button', { name: 'Undo' });
    // Around the button what hears the mouse, the group at the line's end, and the line.
    const bar = undo.parentElement?.parentElement?.parentElement as HTMLElement;
    const names = () =>
      within(bar)
        .getAllByRole('button')
        .map((each) => each.getAttribute('aria-label') ?? each.textContent);
    expect(names()).toEqual([
      'Today',
      'Back',
      'Forward',
      'View: All tasks',
      'Filter',
      'Chart',
      'List',
      'History',
      'Undo',
      'Redo',
      expect.stringMatching(/^More/),
    ]);
    const list = screen.getByRole('button', { name: 'List' });
    press('List');
    // The same button: it keeps the keyboard.
    expect(screen.getByRole('button', { name: 'List' })).toBe(list);
    const rest = ['Chart', 'List', 'History', 'Undo', 'Redo', expect.stringMatching(/^More/)];
    expect(names()).toEqual(['View: All tasks', 'Filter', ...rest]);
    // A history shows no plan: nothing there is filtered or has columns.
    press('History');
    expect(names()).toEqual(rest);
  });

  it('keeps the table narrow, with “End” only where the chart has room', async () => {
    const widths = () =>
      (element() as unknown as { columns: { key: string; width: number }[] }).columns.map((c) => [c.key, c.width]);
    const first = await open();
    expect(widths()).toEqual([
      ['number', 52],
      ['name', 198],
      ['start', 134],
      ['duration', 92],
      ['progress', 108],
      ['status', 112],
    ]);
    first.unmount();
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(private seen: (entries: unknown[]) => void) {}
        observe() {
          this.seen([{ contentRect: { width: 1200 } }]);
        }
        unobserve() {}
        disconnect() {}
      },
    );
    try {
      await open();
      await waitFor(() => expect(widths().map(([key]) => key)).toContain('end'));
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('has the status and the plan’s own fields behind ours, each with its editor', async () => {
    const options = [{ value: 's', label: 'Small' }];
    const fields = [
      { key: 'cost', label: 'Cost', type: 'number' },
      { key: 'size', label: 'Size', type: 'select', options },
      { key: 'tags', label: 'Tags', type: 'select', options, multiple: true },
      { key: 'ready', label: 'Ready', type: 'boolean' },
    ];
    await open({ server: server({ settings: settingsOut({ fields, statuses: STATUSES }) }) });
    const { columns } = element() as unknown as { columns: object[] };
    expect(columns.slice(5)).toEqual([
      {
        key: 'status',
        label: 'Status',
        width: 112,
        editor: 'select',
        options: STATUSES.map(({ key, name }) => ({ value: key, label: name })),
      },
      { key: 'field:cost', label: 'Cost', width: 104, editor: 'number' },
      { key: 'field:size', label: 'Size', width: 124, editor: 'select', options },
      { key: 'field:tags', label: 'Tags', width: 124 },
      {
        key: 'field:ready',
        label: 'Ready',
        width: 88,
        editor: 'select',
        options: [
          { value: 'true', label: 'Yes' },
          { value: 'false', label: 'No' },
        ],
      },
    ]);
  });

  it('sends a typed value, and lets nobody type a group’s number', async () => {
    const fields = [{ key: 'cost', label: 'Cost', type: 'number' }];
    const settings = settingsOut({ fields, totals: { cost: 'sum' }, statuses: STATUSES });
    const { api } = await open({ server: server({ settings }) });
    const done = fire('os-gantt-edit', { id: taskId(5), key: 'field:cost', value: 300 });
    await waitFor(() => expect(done).toHaveBeenCalledWith(true, undefined));
    expect(operations(api)).toEqual([
      [{ op: 'task.change', id: taskId(5), version: wall.version, fields: { cost: 300 } }],
    ]);
    const given = element().applied.flatMap((changes) => changes.tasks ?? []);
    expect(given.find((task) => task.id === taskId(4))?.cells).toMatchObject({ 'field:cost': '300' });
    expect(element().tasks.map((task) => task.locked)).toContainEqual(['status', 'field:cost']);
  });

  it('gives the dates and lengths of a time plan room for their times', async () => {
    const moments = { start: '2027-03-01T08:00:00Z', end: '2027-03-01T09:00:00Z', last_day: null, duration: 60 };
    await open({ server: new PlanServer({ unit: 'time', time_zone: 'UTC' }, [{ ...dig, ...moments }]) });
    const { columns } = element() as unknown as { columns: { key: string; width: number }[] };
    const width = (key: string) => columns.find((column) => column.key === key)?.width;
    expect([width('start'), width('duration')]).toEqual([196, 128]);
  });

  it('says in a bar’s tooltip what holds the task', async () => {
    const held = { ...pour, held_by: 'link' as const, held_link_id: taskId(70) };
    await open({ server: new PlanServer({}, [dig, held], [link]) });
    const { tooltip } = element() as unknown as { tooltip(id: string): string };
    expect(tooltip(taskId(2))).toContain('Starts on Mar 4, 2027 because “Dig” ends on Mar 3, 2027.');
  });

  it('is to look at for a viewer', async () => {
    await open({ server: server({ own_role: 'viewer' }) });
    expect(element().hasAttribute('read-only')).toBe(true);
    expect(element().tasks[0]?.editable).toBe(false);
    expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull();
  });

  it('isn’t the view that opens on a phone, but is one tap away, to look at', async () => {
    vi.spyOn(window, 'matchMedia').mockImplementation(mediaOf((query) => query === NARROW_QUERY));
    try {
      mouse();
      renderApp(PAGE, ganttWorld({ server: server() }), { strict: true });
      await screen.findByRole('heading', { level: 1, name: 'New website' });
      await waitFor(() => expect(document.querySelector('tr[data-row]')).toBeTruthy());
      expect(element()).toBeNull();
      press('Chart');
      await waitFor(() => expect(element()?.tasks?.length).toBe(5));
      expect(element().hasAttribute('read-only')).toBe(true);
    } finally {
      vi.restoreAllMocks();
    }
  });

  it('gives the element a drop’s outcome before the answer', async () => {
    const { api } = await open();
    const done = fire('os-gantt-place', { id: taskId(2), start: '2027-03-05' });
    await waitFor(() => expect(done).toHaveBeenCalled());
    expect(done).toHaveBeenCalledWith(true, undefined);
    expect(operations(api)).toEqual([
      [{ op: 'task.place', id: taskId(2), version: pour.version, start: '2027-03-05' }],
    ]);
    expect(log.slice(-2)).toEqual(['apply Pour', 'done true']);
  });

  it('sends the version the gesture began with, and says why it was refused', async () => {
    const { api, plan } = await open();
    // The pointer goes down on what is shown; somebody else's change arrives while the bar is held.
    fireEvent.pointerDown(element());
    plan.change('u-ben', taskId(800), [{ op: 'task.change', id: taskId(2), version: pour.version, name: 'Concrete' }]);
    act(() => api.stream.heard(PLAN, { revision: 2 }));
    await waitFor(() => expect(log).toContain('apply Concrete'));
    const done = fire('os-gantt-place', { id: taskId(2), start: '2027-03-05' });
    await waitFor(() => expect(done).toHaveBeenCalled());
    expect(operations(api)[0]).toEqual([
      { op: 'task.place', id: taskId(2), version: pour.version, start: '2027-03-05' },
    ]);
    expect(done.mock.calls[0]?.[0]).toBe(false);
    expect((done.mock.calls[0] as unknown[])[1]).toMatch(/Now: “Concrete”/);
  });

  it('says a note of the server, with the task that holds', async () => {
    const { api } = await open();
    api.route(`POST ${ONE}/changes`, () =>
      json({
        revision: 2,
        tasks: [],
        links: [],
        deleted_tasks: [],
        deleted_links: [],
        periods: [],
        deleted_periods: [],
        plan: server().plan,
        notes: [{ code: 'products.gantt_held_by_link', params: { name: 'Pour', by: 'Dig' } }],
        can_undo: true,
        can_redo: false,
      }),
    );
    const done = fire('os-gantt-place', { id: taskId(2), start: '2027-03-01' });
    await waitFor(() => expect(done).toHaveBeenCalled());
    expect(done.mock.calls[0]).toEqual([true, expect.stringContaining('because of its link with “Dig”')]);
    // The server left the task as it was: the dropped bar has to hear that all the same.
    expect(log.slice(-2)).toEqual(['apply Pour', 'done true']);
  });

  it('sends what is linked, moved, drawn and typed', async () => {
    const { api } = await open();
    const events: [string, object][] = [
      ['os-gantt-link', { source: taskId(2), target: taskId(3), type: 'ss' }],
      ['os-gantt-move', { id: taskId(2), parentId: taskId(4), afterId: null }],
      ['os-gantt-draw', { id: null, start: '2027-03-02', end: '2027-03-04' }],
      ['os-gantt-edit', { id: taskId(1), key: 'name', value: 'Excavate' }],
    ];
    for (const [name, detail] of events) {
      const done = fire(name, detail);
      await waitFor(() => expect(done).toHaveBeenCalled());
    }
    expect(operations(api).map((each) => each[0])).toMatchObject([
      { op: 'link.add', source_id: taskId(2), target_id: taskId(3), type: 'ss', lag: 0 },
      { op: 'task.move', id: taskId(2), parent_id: taskId(4), after_id: null },
      { op: 'task.add', name: 'New task', start: '2027-03-02', duration: 2 },
      { op: 'task.change', id: taskId(1), name: 'Excavate' },
    ]);
  });

  it('opens a task, and the task a link leads to', async () => {
    const view = await open();
    act(() => {
      element().dispatchEvent(new CustomEvent('os-gantt-open', { detail: { id: taskId(1) } }));
    });
    expect((await screen.findByRole('dialog')).textContent).toContain('Dig');
    expect(view.current()?.search).toContain(`task=${taskId(1)}`);
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    act(() => {
      element().dispatchEvent(new CustomEvent('os-gantt-open-link', { detail: { id: taskId(70) } }));
    });
    expect((await screen.findByRole('dialog')).textContent).toContain('Pour');
  });

  it('deletes one task at once, with Undo in what it says', async () => {
    const { api } = await open();
    act(() => {
      element().dispatchEvent(new CustomEvent('os-gantt-delete', { detail: { ids: [taskId(2)] } }));
    });
    const said = await screen.findByText('“Pour” deleted.');
    expect(operations(api)).toEqual([[{ op: 'task.delete', id: taskId(2), version: pour.version }]]);
    const undo = said.closest('.MuiAlert-root')?.querySelector('button') as HTMLElement;
    expect(undo.textContent).toBe('Undo');
    fireEvent.click(undo);
    await waitFor(() => expect(api.requests.some((request) => request.path.endsWith('/undo'))).toBe(true));
  });

  it('asks before a group goes, and says how much goes with it', async () => {
    const { api } = await open();
    act(() => {
      element().dispatchEvent(new CustomEvent('os-gantt-delete', { detail: { ids: [taskId(4)] } }));
    });
    const dialog = await screen.findByRole('dialog');
    expect(dialog.textContent).toContain('Delete “House” with everything in it (1 task)?');
    expect(operations(api)).toEqual([]);
    press('Yes, delete it');
    await waitFor(() => expect(operations(api)).toHaveLength(1));
    // what was in the group is gone with it, and is counted
    expect(await screen.findByText('2 tasks deleted.')).toBeDefined();
  });

  it('deletes a group as it was when it was asked about, not with what somebody put into it since', async () => {
    const { api, plan } = await open();
    const asked = plan.plan.revision;
    fireEvent.pointerDown(element());
    act(() => {
      element().dispatchEvent(new CustomEvent('os-gantt-delete', { detail: { ids: [taskId(4)] } }));
    });
    await screen.findByText(/everything in it \(1 task\)/);
    plan.change('u-ben', taskId(800), [
      { op: 'task.add', id: taskId(9), parent_id: taskId(4), name: 'Ben’s', milestone: false, unscheduled: false },
    ]);
    act(() => api.stream.heard(PLAN, { revision: asked + 1 }));
    await waitFor(() => expect(log).toContain('apply Ben’s'));
    press('Yes, delete it');
    await waitFor(() => expect(operations(api)).toHaveLength(1));
    const sent = api.requests.find((request) => request.path.endsWith('/changes') && request.method === 'POST');
    expect(sent?.body).toMatchObject({ revision: asked });
  });

  it('says without a connection that the change is sent later, and doesn’t ask to try again', async () => {
    let online = false;
    const plan = server();
    const { api } = await open({
      server: plan,
      more: {
        [`POST ${ONE}/changes`]: (request) => {
          if (!online) throw new TypeError('Failed to fetch');
          const body = request.body as { id: string; operations: never[] };
          return json(plan.change('u-alice', body.id, body.operations));
        },
      },
    });
    const done = fire('os-gantt-draw', { id: null, start: '2027-03-02', end: '2027-03-04' });
    await waitFor(() => expect(done).toHaveBeenCalledWith(false, 'No answer yet: your change is kept and sent again.'));
    online = true;
    act(() => void window.dispatchEvent(new Event('online')));
    await waitFor(() => expect(log).toContain('apply New task'));
    expect(new Set(operations(api).map((sent) => JSON.stringify(sent))).size).toBe(1);
    expect(done).toHaveBeenCalledTimes(1);
  });

  describe('with a cell open, sends the version that it showed', () => {
    /** The table's editors are in the element's shadow, whose focus the page hears nothing of. */
    async function editing() {
      const { api, plan } = await open();
      const shadow = element().shadowRoot as ShadowRoot;
      shadow.innerHTML = `<button>Row</button>
        <div class="b-editor"><input id="day" /><input id="time" /><button id="pick">Calendar</button></div>
        <div class="b-editor"><input id="next" /></div>
        <div class="b-float-root"><button id="january">25</button></div>`;
      const at = <T extends HTMLElement>(selector: string) => shadow.querySelector(selector) as T;
      // What a browser tells outside the shadow: the element as the target, and the way there. happy-dom's own event
      // would have the inside as its target, where React finds nothing.
      const told = (event: Event, selector: string) => {
        const outside = event.composedPath.bind(event);
        event.composedPath = () => [at(selector), shadow, ...outside()];
        element().dispatchEvent(event);
      };
      const point = (selector: string) => told(new MouseEvent('pointerdown', { bubbles: true }), selector);
      const tab = (selector: string) => told(new KeyboardEvent('keydown', { bubbles: true, key: 'Tab' }), selector);
      const letter = (selector: string) => told(new KeyboardEvent('keydown', { bubbles: true, key: 'x' }), selector);
      point('button');
      at('#day').focus();
      const theirs = (name: string) => {
        const version = plan.tasks.get(taskId(2))?.version ?? 0;
        plan.change('u-ben', newId(), [{ op: 'task.change', id: taskId(2), version, name }]);
        act(() => api.stream.heard(PLAN, { revision: plan.plan.revision }));
        return waitFor(() => expect(log).toContain(`apply ${name}`));
      };
      const edit = () => fire('os-gantt-edit', { id: taskId(2), key: 'progress', value: 50 });
      const refused = (done: ReturnType<typeof fire>, name: string) =>
        waitFor(() => expect(done).toHaveBeenCalledWith(false, expect.stringContaining(name)));
      return { at, point, tab, letter, theirs, edit, refused };
    }

    it('and after a Tab the one that the next cell shows', async () => {
      const { at, tab, theirs, edit, refused } = await editing();
      await theirs('Concrete');
      tab('#day');
      at('#time').focus(); // the same editor still, and so what it showed
      await refused(edit(), 'Concrete');
      tab('#time');
      at('#next').focus();
      const done = edit();
      await waitFor(() => expect(done).toHaveBeenCalledWith(true, undefined));
      await theirs('Cement');
      at('#day').focus(); // no Tab: the chart put an editor back
      await refused(edit(), 'Cement');
    });

    it('also when a key comes while the chart draws its rows anew', async () => {
      const { at, letter, theirs, edit, refused } = await editing();
      await theirs('Concrete');
      element().editing = true; // the chart holds the cell: its editor is closed and comes again
      at('button').focus();
      letter('button');
      element().editing = false;
      at('#day').focus();
      await refused(edit(), 'Concrete');
    });

    it('also when a day is picked in its calendar', async () => {
      const { point, theirs, edit, refused } = await editing();
      await theirs('Concrete');
      point('#pick');
      point('#january');
      await refused(edit(), 'Concrete');
    });

    it('also when a click elsewhere closes it, and what is done after that goes by what is there now', async () => {
      const { point, theirs, edit, refused } = await editing();
      await theirs('Concrete');
      point('button');
      await refused(edit(), 'Concrete');
      const moved = fire('os-gantt-place', { id: taskId(2), start: '2027-03-05' });
      await waitFor(() => expect(moved).toHaveBeenCalledWith(true, undefined));
    });
  });

  describe('as the window gets narrow, which shows the list', () => {
    /** A cell is open, and `ends` is what the element then does with what was typed into it. */
    async function typing(options: GanttWorld, ends: () => string | undefined) {
      const changed = new Set<() => void>();
      let narrow = false;
      vi.spyOn(window, 'matchMedia').mockImplementation((query) => {
        const list = mediaOf((asked) => narrow && asked === NARROW_QUERY)(query);
        if (query !== NARROW_QUERY) return list;
        const hears = (_: string, listener: () => void) => void changed.add(listener);
        return { ...list, addEventListener: hears as typeof list.addEventListener };
      });
      const world = await open(options);
      element().finishEditing = ends;
      const turn = (to = true) => {
        narrow = to;
        act(() => {
          for (const listener of changed) listener();
        });
      };
      return { ...world, turn };
    }
    afterEach(() => void vi.restoreAllMocks());
    const edit = () => {
      fire('os-gantt-edit', { id: taskId(2), key: 'name', value: 'Concrete' });
      return undefined;
    };

    it('sends what was typed', async () => {
      const { api, turn } = await typing({}, edit);
      turn();
      await waitFor(() => expect(document.querySelector('tr[data-row]')).toBeTruthy());
      expect(element()).toBeNull();
      await waitFor(() => expect(screen.getByRole('table').textContent).toContain('Concrete'));
      expect(operations(api)).toEqual([
        [{ op: 'task.change', id: taskId(2), version: pour.version, name: 'Concrete' }],
      ]);
    });

    it('says on the page why it was refused', async () => {
      const plan = server();
      const { turn } = await typing({ server: plan }, edit);
      plan.change('u-ben', taskId(800), [{ op: 'task.change', id: taskId(2), version: pour.version, name: 'Cement' }]);
      turn();
      expect((await screen.findByRole('alert')).textContent).toMatch(/Now: “Cement”/);
    });

    it('and what can’t be sent', async () => {
      const sentence = '“half a day” doesn’t fit in “Duration”, and wasn’t saved.';
      const { api, turn } = await typing({}, () => sentence);
      turn();
      expect(await screen.findByText(sentence)).toBeTruthy();
      expect(operations(api)).toEqual([]);
    });

    describe('with the keyboard on the chart as the window gets narrow', () => {
      /** The chart has the focus, with this row chosen; then the list takes its place. */
      async function on(selected: string[], focused = true) {
        const { turn } = await typing({}, () => undefined);
        const chart = element();
        Object.assign(chart, { selected, tabIndex: -1 });
        if (focused) chart.focus();
        else screen.getByRole('button', { name: 'More for New website' }).focus();
        turn();
        await waitFor(() => expect(document.querySelector('tr[data-row]')).toBeTruthy());
      }

      it('leads it to the task’s row in the list', async () => {
        await on([taskId(2)]);
        expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Pour' }));
      });

      it('leads it to the page’s title where no row has it', async () => {
        await on([]);
        expect(document.activeElement).toBe(screen.getByRole('heading', { level: 1 }));
      });

      it('leaves it alone where it is elsewhere', async () => {
        await on([taskId(2)], false);
        expect(document.activeElement).toBe(screen.getByRole('button', { name: 'More for New website' }));
      });
    });

    it('takes back that something typed wasn’t saved as soon as a cell is opened again, and nothing else', async () => {
      const { turn } = await typing({}, () => '“1/” doesn’t fit in “Start”, and wasn’t saved.');
      turn();
      await screen.findByText(/doesn’t fit in “Start”/);
      turn(false);
      await waitFor(() => expect(element()).toBeTruthy());
      const shadow = element().shadowRoot as ShadowRoot;
      shadow.innerHTML = '<button>Row</button><div class="b-editor"><input /></div>';
      await screen.findByText(/doesn’t fit in “Start”/);
      await act(async () => shadow.querySelector('button')?.focus());
      expect(screen.queryByText(/doesn’t fit in “Start”/)).toBeTruthy();
      await act(async () => shadow.querySelector('input')?.focus());
      expect(screen.queryByText(/doesn’t fit in “Start”/)).toBeNull();
    });
  });

  it('moves a time plan’s “now” on by the minute', async () => {
    const interval = vi.spyOn(window, 'setInterval');
    const moments = { start: '2027-03-01T08:00:00Z', end: '2027-03-01T09:00:00Z', last_day: null, deadline: null };
    await open({ server: new PlanServer({ unit: 'time', time_zone: 'UTC' }, [{ ...dig, ...moments }]) });
    const before = element().getAttribute('today');
    await new Promise((done) => setTimeout(done, 5));
    act(() => {
      for (const [run, every] of interval.mock.calls) if (every === 60_000) (run as () => void)();
    });
    expect(Date.parse(element().getAttribute('today') ?? '')).toBeGreaterThan(Date.parse(before ?? ''));
    interval.mockRestore();
  });

  it('takes back and does again by the keyboard, but not while typing', async () => {
    const { api } = await open();
    const done = fire('os-gantt-place', { id: taskId(2), start: '2027-03-05' });
    await waitFor(() => expect(done).toHaveBeenCalled());
    const sent = (end: string) => api.requests.filter((request) => request.path.endsWith(end)).length;
    const input = document.body.appendChild(document.createElement('input'));
    fireEvent.keyDown(input, { key: 'z', ctrlKey: true });
    input.remove();
    expect(sent('/undo')).toBe(0);
    fireEvent.keyDown(element(), { key: 'z', ctrlKey: true });
    await waitFor(() => expect(sent('/undo')).toBe(1));
    await screen.findByText('Undone.');
    fireEvent.keyDown(document.body, { key: 'Z', metaKey: true, shiftKey: true });
    await waitFor(() => expect(sent('/redo')).toBe(1));
  });

  it('hands over only what somebody else changed', async () => {
    const plan = server();
    mouse();
    const api = ganttWorld({ server: plan });
    renderApp(PAGE, api, { strict: true });
    await waitFor(() => expect(element()?.tasks?.length).toBe(5));
    await waitFor(() => expect(typeof (element() as unknown as { apply?: unknown }).apply).toBe('function'));
    plan.change('u-ben', taskId(800), [{ op: 'task.change', id: taskId(2), version: pour.version, name: 'Concrete' }]);
    act(() => api.stream.heard(PLAN, { revision: 2 }));
    await waitFor(() =>
      expect(
        element()
          .applied?.at(-1)
          ?.tasks?.map((task) => task.name),
      ).toEqual(['Concrete']),
    );
    expect(element().tasks).toHaveLength(5);
  });
});
