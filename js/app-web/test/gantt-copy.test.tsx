/**
 * Copying from a plan's page (M12 spec §5.1): Ctrl/Cmd+C on the chart's table and in the list, what goes into the
 * clipboard for a spreadsheet and for another plan, and what is left to the browser.
 */
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readOwn } from '../src/products/gantt/copy-write';
import type { TaskLink } from '../src/products/gantt/data';
import { type Carried, copy } from './clipboard';
import { mouse } from './controls';
import {
  type GanttWorld,
  ganttWorld,
  PLAN,
  PlanServer,
  STATUSES,
  settingsOut,
  taskId,
  taskOut,
  viewOut,
} from './gantt';
import { chart, charted } from './gantt-element';
import { renderApp } from './render';

vi.mock('@open-scheduler/elements/gantt', async () => (await import('./gantt-element')).define());

const OWN = 'application/vnd.open-scheduler.gantt+json';

/** Groups "House" (Roof, then Walls after it) and "Garden" (Path), and "Paint" beside them. */
const server = (plan: ConstructorParameters<typeof PlanServer>[0] = {}) =>
  new PlanServer(
    {
      settings: settingsOut({ statuses: STATUSES, fields: [{ key: 'cost', label: 'Cost', type: 'number' }] }),
      ...plan,
    },
    [
      taskOut(1, { name: 'House' }),
      taskOut(2, { name: 'Roof', parent_id: taskId(1), status: 'doing', fields: { cost: 1200.5 }, note: 'Slate' }),
      taskOut(3, { name: 'Walls', parent_id: taskId(1), status: 'todo' }),
      taskOut(4, { name: 'Garden' }),
      taskOut(5, { name: 'Path', parent_id: taskId(4), status: 'todo' }),
      taskOut(6, { name: 'Paint', status: 'done' }),
    ],
    [{ id: taskId(50), source_id: taskId(2), target_id: taskId(3), type: 'fs', lag: 1, broken: false }],
  );

async function open(options: GanttWorld = {}, query = '') {
  mouse();
  const api = ganttWorld({ ...options, server: options.server ?? server() });
  const view = renderApp(`/o/a/gantt?plan=${PLAN}${query}`, api, { strict: true });
  await screen.findByRole('heading', { level: 1, name: 'New website' });
  await waitFor(() => expect(document.querySelector('[aria-busy="true"]')).toBeNull());
  if (!query.includes('view=list')) await charted();
  return { api, ...view };
}
const lines = (carried: Carried | null) => (carried?.['text/plain'] ?? '').split('\n');
const names = (carried: Carried | null) => lines(carried).map((line) => line.split('\t')[0]);
const own = (carried: Carried | null) => readOwn(carried?.[OWN] ?? '');
const cell = (id: number, key: string | null) => act(() => chart().focusCell(taskId(id), key));
const says = (sentence: string) => screen.findByText(sentence);

beforeEach(() => localStorage.clear());
afterEach(() => {
  vi.unstubAllGlobals();
  document.getSelection()?.removeAllRanges();
});

describe('copying on the chart', () => {
  it('takes a group with everything in it, as rows with a header and as our own format with its links', async () => {
    await open();
    cell(1, 'name');
    const carried = copy();
    expect(lines(carried)[0]).toBe('Task\tStart\tDuration\tProgress\tStatus\tCost');
    expect(names(carried)).toEqual(['Task', 'House', '  Roof', '  Walls']);
    expect(lines(carried)[2]).toBe('  Roof\t2027-03-01\t3\t0%\tIn progress\t1200.5');
    expect(own(carried)?.tasks.map(({ name, note }) => [name, note])).toEqual([
      ['House', ''],
      ['Roof', 'Slate'],
      ['Walls', ''],
    ]);
    expect(own(carried)?.links).toEqual([{ source_id: taskId(2), target_id: taskId(3), type: 'fs', lag: 1 }]);
    await says('Copied 3 tasks.');
  });

  it('takes a task from its bar, its number and its name, by its name', async () => {
    await open();
    for (const key of [null, 'number', 'name']) {
      cell(6, key);
      expect(names(copy())).toEqual(['Task', 'Paint']);
    }
    await says('Copied “Paint”.');
  });

  it('takes the rows that are chosen, from whichever cell, in the order they are seen in', async () => {
    await open();
    chart().chosen = [taskId(6), taskId(3), taskId(2)];
    cell(6, 'field:cost');
    const carried = copy();
    expect(names(carried)).toEqual(['Task', 'Roof', 'Walls', 'Paint']);
    await says('Copied 3 tasks.');
  });

  it('takes the row with the focus where others are chosen', async () => {
    await open();
    cell(6, 'name');
    chart().chosen = [taskId(3), taskId(2)];
    expect(names(copy())).toEqual(['Task', 'Paint']);
  });

  it('says how many links to what isn’t copied stay behind', async () => {
    const plan = server();
    plan.links.set(taskId(51), { ...(plan.links.get(taskId(50)) as TaskLink), id: taskId(51), target_id: taskId(6) });
    await open({ server: plan });
    cell(3, 'name');
    copy();
    await says('Copied “Walls”. 1 link to what isn’t copied stays behind.');
    cell(2, 'name');
    copy();
    await says('Copied “Roof”. 2 links to what isn’t copied stay behind.');
    // The one in the group comes along.
    cell(1, 'name');
    copy();
    await says('Copied 3 tasks. 1 link to what isn’t copied stays behind.');
  });

  it('takes what another cell says, alone, and nothing from an empty one', async () => {
    await open();
    cell(2, 'field:cost');
    expect(copy()).toEqual({ 'text/plain': '1200.5' });
    await says('Copied “1200.5”.');
    cell(3, 'field:cost');
    expect(copy()).toBeNull();
    await says('This cell is empty: nothing was copied.');
  });

  it('leaves marked text, a field and a cell that is typed in to the browser', async () => {
    await open();
    cell(6, 'name');
    const title = screen.getByRole('heading', { level: 1 });
    act(() => document.getSelection()?.selectAllChildren(title));
    expect(copy()).toBeNull();
    act(() => document.getSelection()?.removeAllRanges());
    const editor = document.createElement('div');
    editor.className = 'b-editor';
    editor.innerHTML = '<input>';
    act(() => {
      chart().shadowRoot?.append(editor);
      editor.querySelector('input')?.focus();
    });
    expect(copy()).toBeNull();
    // Nothing of the plan has the focus.
    act(() => screen.getByRole('button', { name: 'Undo' }).focus());
    expect(copy()).toBeNull();
    expect(screen.queryByText(/^Copied/)).toBeNull();
  });

  it('leaves everything to a dialog that is open, wherever the focus is', async () => {
    await open();
    const over = document.createElement('div');
    over.setAttribute('role', 'dialog');
    document.body.append(over);
    cell(6, 'name');
    expect(copy()).toBeNull();
    over.remove();
    expect(names(copy())).toEqual(['Task', 'Paint']);
  });

  it('is there for readers and in an archived plan too', async () => {
    await open({ server: server({ own_role: 'viewer', archived: true }) });
    cell(6, 'name');
    expect(names(copy())).toEqual(['Task', 'Paint']);
  });

  it('takes the view’s columns and order, and says what of a group isn’t seen', async () => {
    const settings = {
      filter: { text: 'o', match: 'all' as const, conditions: [] },
      sort: [{ key: 'name' as const, descending: true }],
      columns: [{ key: 'number' as const }, { key: 'name' as const }, { key: 'slack' as const }],
    };
    localStorage.clear();
    await open({
      views: [
        viewOut(1, {
          name: 'Os',
          settings: settings as unknown as NonNullable<Parameters<typeof viewOut>[1]>['settings'],
        }),
      ],
    });
    fireEvent.click(screen.getByRole('button', { name: /^View: / }));
    fireEvent.click(within(await screen.findByRole('menu')).getByRole('menuitemradio', { name: /^Os/ }));
    await waitFor(() => expect(chart().tasks.map(({ name }) => name)).toEqual(['House', 'Roof']));
    cell(1, 'name');
    const carried = copy();
    expect(lines(carried)[0]).toBe('Task\tSlack');
    expect(names(carried)).toEqual(['Task', 'House', '  Roof', '  Walls']);
    // Another plan gets all there is to know all the same.
    expect(own(carried)?.tasks[1]).toMatchObject({ status: 'doing', fields: { cost: 1200.5 } });
    // And finds them by what they are called here.
    expect(own(carried)?.columns.map(({ label }) => label)).toEqual(expect.arrayContaining(['Status', 'Cost']));
    await says('Copied 3 tasks. 1 of them isn’t shown at the moment.');
  });
});

describe('copying in the list', () => {
  it('takes the row whose name has the focus', async () => {
    await open({}, '&view=list');
    const name = screen.getByRole('button', { name: /^Garden/ });
    act(() => name.focus());
    const carried = copy();
    expect(names(carried)).toEqual(['Task', 'Garden', '  Path']);
    await says('Copied 2 tasks.');
  });

  it('is none in the history', async () => {
    await open({}, '&view=list');
    fireEvent.click(screen.getByRole('button', { name: 'History' }));
    await waitFor(() => expect(screen.queryByRole('button', { name: /^Garden/ })).toBeNull());
    expect(copy()).toBeNull();
  });
});
