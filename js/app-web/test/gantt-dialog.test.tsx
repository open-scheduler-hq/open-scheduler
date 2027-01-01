/**
 * A task's dialog with its links, the tasks without a date and the list's behaviour (M12 spec §3, §5.1, §5.2).
 */
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NARROW_QUERY } from '../src/shell/narrow';
import { choose, dayOf, mouse, setDay } from './controls';
import { type GanttWorld, ganttWorld, PLAN, PlanServer, taskId, taskOut } from './gantt';
import { mediaOf } from './pointer';
import { renderApp } from './render';

vi.mock('@open-scheduler/elements/gantt', () => {
  if (!customElements.get('os-gantt')) {
    customElements.define(
      'os-gantt',
      class extends HTMLElement {
        apply() {}
      },
    );
  }
  return {};
});

const PAGE = `/o/a/gantt?plan=${PLAN}&view=list`;

const dig = taskOut(1, { name: 'Dig', deadline: '2027-03-09', note: 'Deep', bound: '2027-03-01', held_by: 'own_date' });
const pour = taskOut(2, { name: 'Pour', start: '2027-03-04', end: '2027-03-07', last_day: '2027-03-06' });
const house = taskOut(4, { name: 'House', group: true, held_by: null, status: null });
const wall = taskOut(5, { name: 'Wall', parent_id: taskId(4) });
const someday = taskOut(6, {
  name: 'Someday',
  unscheduled: true,
  start: null,
  end: null,
  last_day: null,
  held_by: null,
});
const asleep = taskOut(7, { name: 'Asleep', parked: true, start: null, end: null, last_day: null, held_by: null });
const link = { id: taskId(70), source_id: taskId(1), target_id: taskId(2), type: 'fs' as const, lag: 0, broken: false };

const STATUSES = [
  { key: 'todo', name: 'To do', color: '#888888', category: 'todo' },
  { key: 'doing', name: 'Under way', color: '#3366ff', category: 'doing' },
  { key: 'done', name: 'Finished', color: '#33aa55', category: 'done' },
];

const server = (overrides = {}) =>
  new PlanServer({ settings: { statuses: STATUSES }, ...overrides }, [dig, pour, house, wall, someday, asleep], [link]);

const loaded = () => waitFor(() => expect(document.querySelector('[aria-busy="true"]')).toBeNull());

async function open(query = '', { finger = false, ...options }: GanttWorld & { finger?: boolean } = {}) {
  // With a finger the system's own fields, which take a day and a time as one value.
  if (!finger) mouse();
  const plan = options.server ?? server();
  const api = ganttWorld({ ...options, server: plan });
  const view = renderApp(`${PAGE}${query}`, api, { strict: true });
  await screen.findByRole('heading', { level: 1, name: 'New website' });
  await loaded();
  return { api, plan, ...view };
}

const dialogOf = async (n: number, options: GanttWorld & { finger?: boolean } = {}) => {
  const page = await open('', options);
  press(page.plan.tasks.get(taskId(n))?.name ?? '');
  return { ...page, dialog: await screen.findByRole('dialog') };
};

type World = ReturnType<typeof ganttWorld>;
const operations = (api: World) =>
  api.requests
    .filter((request) => request.method === 'POST' && request.path.endsWith('/changes'))
    .map((request) => (request.body as { operations: unknown[] }).operations);

const press = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }));
const type = (label: RegExp, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const check = (name: string) => fireEvent.click(screen.getByRole('checkbox', { name }));
const day = (name: RegExp) => screen.getByRole('group', { name });
const closed = () => waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
const saved = async (api: World) => {
  press('Save');
  await closed();
  return operations(api);
};
const ofTask = (n: number) => ({ id: taskId(n), version: 1 });

afterEach(() => void vi.restoreAllMocks());

describe('a task’s dialog', () => {
  it('says why the task is where it is, and shows what it has', async () => {
    const { dialog } = await dialogOf(1);
    expect(dialog.textContent).toContain('Not before Mar 1, 2027, as set on the task.');
    expect(dayOf(day(/^Last day/))).toBe('2027-03-03');
    expect((screen.getByLabelText(/^Note/) as HTMLTextAreaElement).value).toBe('Deep');
  });

  it('saves nothing if nothing was changed', async () => {
    const { api } = await dialogOf(1);
    expect(await saved(api)).toEqual([]);
  });

  it('sends one change with only what was changed', async () => {
    const { api } = await dialogOf(1);
    type(/^Name/, 'Excavate');
    type(/^Done/, '40');
    check('Fixed');
    check('Parked');
    type(/^Note/, 'Deeper');
    await setDay(day(/^Start/), '2027-03-02');
    await setDay(day(/^Deadline/), '2027-03-12');
    expect(await saved(api)).toEqual([
      [
        {
          op: 'task.change',
          ...ofTask(1),
          name: 'Excavate',
          note: 'Deeper',
          fixed: true,
          deadline: '2027-03-12',
          progress: 40,
          parked: true,
        },
        { op: 'task.place', ...ofTask(1), start: '2027-03-02' },
      ],
    ]);
  });

  it('sends a day after the last day as the end, and a duration by itself', async () => {
    const first = await dialogOf(2);
    await setDay(day(/^Last day/), '2027-03-08');
    expect(await saved(first.api)).toEqual([[{ op: 'task.place', ...ofTask(2), end: '2027-03-09' }]]);
    first.unmount();
    const second = await dialogOf(2);
    type(/^Duration/, '5');
    await choose(screen.getByRole('combobox', { name: /^Status/ }), 'Under way');
    expect(await saved(second.api)).toEqual([
      [
        { op: 'task.change', ...ofTask(2), status: 'doing' },
        { op: 'task.place', ...ofTask(2), duration: 5 },
      ],
    ]);
  });

  it('sets and clears “Not before”', async () => {
    const first = await dialogOf(1);
    await setDay(day(/^Not before/), '2027-03-03');
    expect(await saved(first.api)).toEqual([[{ op: 'task.place', ...ofTask(1), start: '2027-03-03' }]]);
    first.unmount();
    const second = await dialogOf(1);
    press('Clear “Not before”');
    expect(await saved(second.api)).toEqual([[{ op: 'task.place', ...ofTask(1), start: null }]]);
  });

  it('has “Not after” in a plan that counts backwards, which keeps the length', async () => {
    const { api } = await dialogOf(2, { server: server({ direction: 'backward' }) });
    await setDay(day(/^Not after/), '2027-03-10');
    expect(await saved(api)).toEqual([[{ op: 'task.place', ...ofTask(2), end: '2027-03-11', duration: 3 }]]);
  });

  it('makes a milestone, at the start or the end of its day', async () => {
    const { api } = await dialogOf(2);
    check('Milestone');
    expect(screen.queryByLabelText(/^Duration/)).toBeNull();
    await choose(screen.getByRole('combobox', { name: /^Stands at/ }), 'The start of its day');
    expect(await saved(api)).toEqual([[{ op: 'task.change', ...ofTask(2), milestone: true, milestone_at: 'start' }]]);
  });

  it('leaves a status alone that the plan doesn’t offer any more', async () => {
    const { api } = await dialogOf(2, { server: server({ settings: { statuses: [] } }) });
    type(/^Name/, 'Fill');
    expect(await saved(api)).toEqual([[{ op: 'task.change', ...ofTask(2), name: 'Fill' }]]);
  });

  it('takes a time plan’s times in its zone, and hours for its duration', async () => {
    const timed = new PlanServer({ unit: 'time', time_zone: 'Asia/Tokyo' }, [
      taskOut(1, { duration: 150, start: '2027-03-01T00:00:00Z', end: '2027-03-01T02:30:00Z', last_day: null }),
    ]);
    const { api } = await dialogOf(1, { server: timed, finger: true });
    type(/^Start/, '2027-03-01T10:00');
    type(/^Duration/, '1.5');
    expect(await saved(api)).toEqual([
      [{ op: 'task.place', ...ofTask(1), start: '2027-03-01T01:00:00.000Z', duration: 90 }],
    ]);
  });

  it('doesn’t offer a group what it gets from its tasks', async () => {
    const { dialog } = await dialogOf(4);
    expect(dialog.textContent).toContain('A group takes its dates and progress from its tasks.');
    expect(dialog.textContent).toMatch(/Mar 1\s–\s3, 2027/);
    for (const label of [/^Duration/, /^Done/]) expect(screen.queryByLabelText(label)).toBeNull();
    expect(screen.queryByRole('group', { name: /^Start/ })).toBeNull();
    for (const name of ['Fixed', 'Milestone']) expect(screen.queryByRole('checkbox', { name })).toBeNull();
    expect(screen.getByRole('checkbox', { name: 'Parked' })).toBeTruthy();
  });

  it('is to read for a viewer', async () => {
    const { dialog } = await dialogOf(1, { server: server({ own_role: 'viewer' }) });
    expect((screen.getByLabelText(/^Name/) as HTMLInputElement).disabled).toBe(true);
    expect(within(dialog).queryByRole('button', { name: 'Save' })).toBeNull();
    expect(within(dialog).queryByRole('button', { name: /^Remove/ })).toBeNull();
    expect(within(dialog).queryByRole('combobox', { name: /^Add a task/ })).toBeNull();
    expect(dialog.textContent).toContain('“Pour” starts after “Dig” ends.');
  });

  it('shows a refusal at the field it came from, for a link and for “Not before” too', async () => {
    const { api } = await dialogOf(2);
    const change = `POST /api/v1/plugins/products/gantt/plans/{plan_id}/changes`;
    const refusing = (operation: number, field: string) =>
      api.route(change, () => {
        const errors = [{ code: 'products.gantt_link_itself', path: ['body', 'operations', operation, field] }];
        return new Response(JSON.stringify({ status: 422, code: 'validation_failed', title: 'x', errors }), {
          status: 422,
          headers: { 'content-type': 'application/problem+json' },
        });
      });
    const invalid = () => document.querySelector('[aria-invalid="true"]')?.closest('[data-field]');
    await choose(screen.getByRole('combobox', { name: /^Add a task after/ }), 'WallHouse');
    refusing(0, 'source_id');
    press('Save');
    await waitFor(() => expect(invalid()?.getAttribute('data-field')).toMatch(/^link\..*\.type$/));
    press('Remove the link with “Wall”');
    await setDay(day(/^Not before/), '2027-03-03');
    refusing(0, 'start');
    press('Save');
    await waitFor(() => expect(invalid()?.getAttribute('data-field')).toBe('bound'));
  });

  it('keeps what was typed after a conflict, and then sends only that', async () => {
    const { api, plan } = await dialogOf(1);
    type(/^Name/, 'Excavate');
    plan.change('u-ben', taskId(800), [{ op: 'task.change', ...ofTask(1), note: 'Rock' }]);
    press('Save');
    await screen.findByText(/Now: “Dig”/);
    expect((screen.getByLabelText(/^Name/) as HTMLInputElement).value).toBe('Excavate');
    press('Save');
    await closed();
    expect(operations(api).at(-1)).toEqual([{ op: 'task.change', id: taskId(1), version: 2, name: 'Excavate' }]);
  });

  it('names what somebody else changed besides the dates, as saving again may go over it', async () => {
    const { api, plan } = await dialogOf(1);
    type(/^Note/, 'Sand');
    plan.change('u-ben', taskId(800), [{ op: 'task.change', ...ofTask(1), note: 'Rock', deadline: '2027-03-20' }]);
    press('Save');
    await screen.findByText(/Also changed: note “Rock”, deadline Mar 20, 2027\./);
    press('Save');
    await closed();
    expect(operations(api).at(-1)).toEqual([{ op: 'task.change', id: taskId(1), version: 2, note: 'Sand' }]);
  });

  it('says that the task was deleted meanwhile, with what was typed still there', async () => {
    const { api, plan } = await dialogOf(1);
    type(/^Name/, 'Excavate');
    plan.change('u-ben', taskId(800), [{ op: 'task.delete', ...ofTask(1) }]);
    act(() => api.stream.heard(PLAN, { revision: 2 }));
    await screen.findByText(/someone deleted it/);
    expect((screen.getByLabelText(/^Name/) as HTMLInputElement).value).toBe('Excavate');
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
  });

  it('can be closed without a connection, and a later refusal is said with the task’s name', async () => {
    const { api, plan } = await dialogOf(1);
    let online = false;
    const change = `POST /api/v1/plugins/products/gantt/plans/{plan_id}/changes`;
    api.route(change, () => {
      if (!online) throw new TypeError('Failed to fetch');
      return new Response(JSON.stringify({ status: 409, code: 'products.gantt_archived', title: 'x' }), {
        status: 409,
        headers: { 'content-type': 'application/problem+json' },
      });
    });
    type(/^Name/, 'Excavate');
    press('Save');
    await screen.findByText('No answer yet: your change is kept and sent again.');
    // The corner's button and the one at the foot, which stands for “Cancel” now.
    fireEvent.click(screen.getAllByRole('button', { name: 'Close' }).at(-1) as HTMLElement);
    await closed();
    online = true;
    plan.plan.archived = true;
    act(() => void window.dispatchEvent(new Event('online')));
    expect((await screen.findByText(/“Dig” wasn’t saved/)).textContent).toContain('archived');
  });
});

describe('links', () => {
  it('lists those before and after in plain words, and removes and adds in one change', async () => {
    const { api, dialog } = await dialogOf(2);
    expect(dialog.textContent).toContain('“Pour” starts after “Dig” ends.');
    press('Remove the link with “Dig”');
    await choose(screen.getByRole('combobox', { name: /^Add a task after/ }), 'WallHouse');
    await choose(
      screen.getByRole('combobox', { name: /^Type of the link with “Wall”/ }),
      '“Wall” ends after “Pour” ends.',
    );
    type(/^Lag/, '2');
    const [sent] = await saved(api);
    expect(sent).toMatchObject([
      { op: 'link.delete', id: taskId(70) },
      { op: 'link.add', source_id: taskId(2), target_id: taskId(5), type: 'ff', lag: 2 },
    ]);
    expect(sent).toHaveLength(2);
  });

  it('changes a link, too, that somebody added while the dialog was open', async () => {
    const { api, plan } = await dialogOf(5);
    plan.change('u-ben', taskId(800), [
      { op: 'link.add', id: taskId(71), source_id: taskId(1), target_id: taskId(5), type: 'fs', lag: 0 },
    ]);
    act(() => api.stream.heard(PLAN, { revision: plan.plan.revision }));
    fireEvent.change(await screen.findByLabelText(/^Lag/), { target: { value: '3' } });
    expect(await saved(api)).toEqual([[{ op: 'link.change', id: taskId(71), lag: 3 }]]);
  });

  it('finds the task to link by typing, adds one at a time, and is empty for the next', async () => {
    const { api } = await dialogOf(2);
    const field = () => screen.getByRole('combobox', { name: /^Add a task after/ }) as HTMLInputElement;
    act(() => field().focus());
    fireEvent.change(field(), { target: { value: 'ou' } });
    await waitFor(() =>
      expect(screen.getAllByRole('option').map((each) => each.textContent)).toEqual(['House', 'WallHouse']),
    );
    fireEvent.change(field(), { target: { value: 'wal' } });
    // With the group it is in, as names may repeat.
    await waitFor(() => expect(screen.getByRole('option').textContent).toBe('WallHouse'));
    fireEvent.keyDown(field(), { key: 'Enter' });
    expect(screen.getByRole('combobox', { name: /^Type of the link with “Wall”/ })).toBeTruthy();
    expect(field().value).toBe('');
    expect(await saved(api)).toMatchObject([[{ op: 'link.add', source_id: taskId(2), target_id: taskId(5) }]]);
  });

  it('opens at the link the chart was asked about', async () => {
    const { api } = await open();
    void api;
    press('Chart');
    await waitFor(() => expect(document.querySelector('os-gantt')).toBeTruthy());
    act(() => {
      document
        .querySelector('os-gantt')
        ?.dispatchEvent(new CustomEvent('os-gantt-open-link', { detail: { id: taskId(70) } }));
    });
    await screen.findByRole('dialog');
    await waitFor(() => expect(document.activeElement?.getAttribute('aria-label')).toBe('Remove the link with “Dig”'));
  });
});

describe('the list', () => {
  it('opens a task by its name, for a viewer too', async () => {
    await open('', { server: server({ own_role: 'viewer' }) });
    expect(screen.queryByRole('button', { name: /^Edit/ })).toBeNull();
    press('Pour');
    expect((await screen.findByRole('dialog')).textContent).toContain('Pour');
  });

  it('shows 200 tasks and more when asked', async () => {
    const many = new PlanServer(
      {},
      Array.from({ length: 250 }, (_, n) => taskOut(n + 1)),
    );
    await open('', { server: many });
    expect(document.querySelectorAll('tr[data-row]')).toHaveLength(200);
    press('Show more');
    expect(document.querySelectorAll('tr[data-row]')).toHaveLength(250);
  });
});

describe('tasks without a date', () => {
  const aside = () =>
    screen.getByRole('button', { name: 'Without a date (1)' }).closest('.MuiAccordion-root') as HTMLElement;

  it('stand by the chart, and one tap opens a task at its start', async () => {
    const { api } = await open();
    press('Chart');
    await screen.findByRole('button', { name: 'Without a date (1)' });
    expect(aside().textContent).toContain('Someday');
    expect(aside().textContent).not.toContain('Asleep');
    press('Give “Someday” a date');
    await screen.findByRole('dialog');
    await waitFor(() => expect(day(/^Start/).contains(document.activeElement)).toBe(true));
    await setDay(day(/^Start/), '2027-03-02');
    expect(await saved(api)).toEqual([[{ op: 'task.place', ...ofTask(6), start: '2027-03-02' }]]);
  });

  it('stand above the list on a phone, and are not there when there are none', async () => {
    vi.spyOn(window, 'matchMedia').mockImplementation(mediaOf((query) => query === NARROW_QUERY));
    mouse();
    const first = renderApp(PAGE, ganttWorld({ server: server() }), { strict: true });
    await screen.findByRole('button', { name: 'Without a date (1)' });
    first.unmount();
    renderApp(PAGE, ganttWorld({ server: new PlanServer({}, [dig]) }), { strict: true });
    await screen.findByRole('button', { name: 'Dig' });
    expect(screen.queryByRole('button', { name: /^Without a date/ })).toBeNull();
  });
});

describe('without the chart', () => {
  const add = async (noDate: boolean) => {
    const { api } = await open();
    fireEvent.click(screen.getByRole('link', { name: 'Add task' }));
    await screen.findByRole('dialog');
    type(/^Name/, 'Later');
    if (noDate) check('No date yet');
    press('Add');
    await closed();
    return operations(api)[0];
  };

  it('adds a task that has no date yet', async () => {
    expect(await add(true)).toMatchObject([{ op: 'task.add', name: 'Later', unscheduled: true }]);
  });

  it('moves a task up, down, into the task above and out of its group', async () => {
    const moved = async (n: number, name: string) => {
      const page = await dialogOf(n);
      press(name);
      await waitFor(() => expect(operations(page.api)).toHaveLength(1));
      const [sent] = operations(page.api);
      page.unmount();
      return sent;
    };
    const move = { op: 'task.move', ...ofTask(2) };
    expect(await moved(2, 'Move up')).toEqual([{ ...move, parent_id: null, after_id: null }]);
    expect(await moved(2, 'Move down')).toEqual([{ ...move, parent_id: null, after_id: taskId(4) }]);
    expect(await moved(2, 'Move into the task above')).toEqual([{ ...move, parent_id: taskId(1) }]);
    expect(await moved(5, 'Move out of the group')).toEqual([
      { op: 'task.move', ...ofTask(5), parent_id: null, after_id: taskId(4) },
    ]);
  });

  it('offers only the moves there are', async () => {
    const { dialog } = await dialogOf(1);
    for (const name of ['Move up', 'Move into the task above', 'Move out of the group']) {
      expect((within(dialog).getByRole('button', { name }) as HTMLButtonElement).disabled).toBe(true);
    }
  });

  it('deletes a task at once, and offers to take that back', async () => {
    const { api } = await dialogOf(2);
    press('Delete task');
    await closed();
    expect(operations(api)).toEqual([[{ op: 'task.delete', ...ofTask(2) }]]);
    expect(await screen.findByText('“Pour” deleted.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Pour' })).toBeNull();
    fireEvent.click(screen.getAllByRole('button', { name: 'Undo' }).at(-1) as HTMLElement);
    expect(await screen.findByRole('button', { name: 'Pour' })).toBeTruthy();
  });

  it('offers that only until something else is changed, as it would take back the later one', async () => {
    const { plan } = await dialogOf(2);
    press('Delete task');
    await closed();
    await screen.findByText('“Pour” deleted.');
    press('Dig');
    await screen.findByRole('dialog');
    type(/^Name/, 'Excavate');
    press('Save');
    await closed();
    await waitFor(() => expect(plan.tasks.get(taskId(1))?.name).toBe('Excavate'));
    expect(screen.queryByText('“Pour” deleted.')).toBeNull();
  });

  it('deletes only what the dialog shows: somebody else’s change is said first', async () => {
    const { api, plan } = await dialogOf(2);
    const version = plan.tasks.get(taskId(2))?.version ?? 0;
    plan.change('u-ben', taskId(800), [{ op: 'task.change', id: taskId(2), version, name: 'Concrete' }]);
    act(() => api.stream.heard(PLAN, { revision: plan.plan.revision }));
    await screen.findByText('Concrete');
    press('Delete task');
    await screen.findByText(/changed “Concrete” in the meantime/);
    expect(plan.tasks.has(taskId(2))).toBe(true);
  });

  it('asks before it deletes a group, and says how many go with it', async () => {
    const { api, dialog } = await dialogOf(4);
    press('Delete task');
    expect(dialog.textContent).toContain('Delete the group “House” and the 1 task in it?');
    expect(operations(api)).toEqual([]);
    press('Delete');
    await closed();
    expect(operations(api)).toEqual([[{ op: 'task.delete', ...ofTask(4) }]]);
    expect(await screen.findByText('2 tasks deleted.')).toBeTruthy();
  });

  it('has neither for a viewer', async () => {
    await dialogOf(2, { server: server({ own_role: 'viewer' }) });
    for (const name of ['Move up', 'Delete task']) expect(screen.queryByRole('button', { name })).toBeNull();
  });

  it('changes the type and lag of a link that is there', async () => {
    const { api } = await dialogOf(2);
    await choose(
      screen.getByRole('combobox', { name: /^Type of the link with “Dig”/ }),
      '“Pour” starts after “Dig” starts.',
    );
    type(/^Lag/, '2');
    expect(await saved(api)).toEqual([[{ op: 'link.change', id: taskId(70), type: 'ss', lag: 2 }]]);
  });
});
