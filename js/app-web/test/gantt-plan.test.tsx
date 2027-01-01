/**
 * One Gantt plan's page (M12 spec §4.6, §5.1, §5.2): its head and menu, the task list, adding and naming a task, the
 * refusals as sentences, its people and its history; for a manager, an editor and a viewer, in both languages.
 */
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { HistoryEntry } from '../src/products/gantt/data';
import { duration } from '../src/products/gantt/words';
import { choose, mouse, setDay } from './controls';
import { refused } from './fake-api';
import { type GanttWorld, ganttWorld, PLAN, PlanServer, taskId, taskOut } from './gantt';
import { renderApp } from './render';

const PAGE = `/o/a/gantt?plan=${PLAN}`;
const ONE = '/api/v1/plugins/products/gantt/plans/{plan_id}';

const design = taskOut(1, { name: 'Design', critical: true, progress: 60, duration: 8, deadline: '2027-03-02' });
const concept = taskOut(2, { name: 'Concept', parent_id: taskId(1), duration: 1, last_day: '2027-03-01' });
const skipped = taskOut(3, { name: 'Skipped', parked: true, start: null, end: null, last_day: null });
const approved = taskOut(4, { name: 'Approved', milestone: true, duration: 0, last_day: '2027-03-01' });
const someday = taskOut(5, { name: 'Someday', unscheduled: true, start: null, end: null, last_day: null });

const plan = (overrides = {}) => new PlanServer(overrides, [design, concept, skipped, approved, someday]);

const row = (n: number) => document.querySelector<HTMLElement>(`tr[data-row="${taskId(n)}"]`);
const cell = (n: number, label: string) =>
  row(n)
    ?.querySelector(`td[data-label="${label}"]`)
    ?.textContent?.replace(/\u2009/g, ' ') ?? null;
const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
const type = (label: RegExp, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const loaded = () => waitFor(() => expect(document.querySelector('[aria-busy="true"]')).toBeNull());

async function open(options: GanttWorld = {}, query = '') {
  mouse();
  const api = ganttWorld({ server: plan(), ...options });
  const view = renderApp(`${PAGE}${query.includes('view=') ? query : `&view=list${query}`}`, api, { strict: true });
  await screen.findByRole('heading', { level: 1, name: 'New website' });
  await loaded();
  return { api, ...view };
}

type World = ReturnType<typeof ganttWorld>;
const sent = (api: World, method: string, end = '') =>
  api.requests.filter((request) => request.method === method && request.path.endsWith(end));
const operations = (api: World) =>
  sent(api, 'POST', '/changes').map((request) => (request.body as { operations: unknown[] }).operations);

const menu = async (entry: string) => {
  press('More for New website');
  fireEvent.click(await screen.findByRole('menuitem', { name: entry }));
};

describe('the head and the list', () => {
  it('shows the plan’s dates and progress, and each task with what there is to say of it', async () => {
    await open();
    expect(screen.getByText('Mar 1 – 9, 2027 · 40% done')).toBeTruthy();
    expect(cell(1, 'Dates')).toBe('Mar 1 – 3, 2027');
    expect(cell(1, 'Duration')).toBe('8 days');
    expect(cell(1, 'Done')).toBe('60%');
    expect(cell(1, 'Marks')).toBe('Critical, Late');
    expect(cell(2, 'Dates')).toBe('Mar 1, 2027');
    expect(cell(2, 'Duration')).toBe('1 day');
    // Where it belongs is said, not only indented.
    expect(cell(2, 'Task')).toBe('Concept in Design');
    expect(cell(3, 'Marks')).toBe('Parked');
    expect(cell(4, 'Duration')).toBe('Milestone');
    expect(cell(5, 'Dates')).toBe('No date');
  });

  it('marks the task a broken link leads to, as the chart does', async () => {
    const link = {
      id: taskId(70),
      source_id: taskId(2),
      target_id: taskId(4),
      type: 'fs' as const,
      lag: 0,
      broken: true,
    };
    await open({
      server: new PlanServer({}, [design, { ...concept, progress: 100 }, { ...approved, progress: 100 }], [link]),
    });
    expect(cell(4, 'Marks')).toBe('Link broken');
    expect(cell(2, 'Marks')).toBe('');
  });

  it('says all of it in German, and a time plan’s times in its zone', async () => {
    const server = new PlanServer({ unit: 'time', time_zone: 'Asia/Tokyo' }, [
      taskOut(1, { critical: true, duration: 150, start: '2027-03-01T00:00:00Z', end: '2027-03-01T02:30:00Z' }),
    ]);
    mouse();
    renderApp(`${PAGE}&view=list`, ganttWorld({ server, language: 'de' }), { strict: true });
    await screen.findByRole('heading', { level: 1, name: 'New website' });
    await loaded();
    expect(cell(1, 'Zeitraum')).toContain('01.03.2027, 09:00');
    expect(cell(1, 'Zeitraum')).toContain('11:30');
    expect(cell(1, 'Dauer')).toBe('2 Std. 30 Min.');
    expect(cell(1, 'Hinweise')).toBe('Kritisch');
    expect(screen.getByRole('button', { name: 'Rückgängig' })).toBeTruthy();
  });

  it('offers a viewer nothing that changes something', async () => {
    await open({ server: plan({ own_role: 'viewer' }) });
    for (const name of ['Undo', 'Redo', 'More for New website', 'Edit Design']) {
      expect(screen.queryByRole('button', { name })).toBeNull();
    }
    expect(screen.queryByRole('link', { name: 'Add task' })).toBeNull();
  });

  it('gives an editor the tasks but not the plan', async () => {
    await open({ server: plan({ own_role: 'editor' }) });
    expect(screen.getByRole('link', { name: 'Add task' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Design' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'More for New website' })).toBeNull();
  });

  it('changes nothing of an archived plan but what its managers say of it', async () => {
    await open({ server: plan({ archived: true }) });
    expect(screen.getByText('This plan is archived, so its tasks can’t be changed.')).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'Add task' })).toBeNull();
    expect(screen.getByRole('button', { name: 'More for New website' })).toBeTruthy();
  });
});

describe('a task', () => {
  it('is added by its name', async () => {
    const { api } = await open();
    fireEvent.click(screen.getByRole('link', { name: 'Add task' }));
    await screen.findByRole('dialog');
    press('Add');
    expect(await screen.findByText('Enter a name.')).toBeTruthy();
    type(/^Name/, 'Launch');
    press('Add');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(operations(api)).toEqual([[expect.objectContaining({ op: 'task.add', name: 'Launch' })]]);
    expect(await screen.findByRole('button', { name: 'Launch' })).toBeTruthy();
  });

  it('is renamed against the version the dialog began with', async () => {
    const { api } = await open();
    press('Design');
    await screen.findByRole('dialog');
    type(/^Name/, 'Layout');
    press('Save');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(operations(api)).toEqual([[{ op: 'task.change', id: taskId(1), version: 1, name: 'Layout' }]]);
  });

  it('says that somebody else changed it, and as what it is now; saved again it goes over that', async () => {
    const { api } = await open();
    press('Design');
    await screen.findByRole('dialog');
    const id = taskId(1);
    api.server.change('u-ben', 'theirs', [{ op: 'task.change', id, version: 1, name: 'Draft', progress: 70 }]);
    type(/^Name/, 'Layout');
    press('Save');
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('Draft');
    expect(alert.textContent?.replace(/\u2009/g, ' ')).toContain('Now: “Draft”, Mar 1 – 3, 2027, 8 days, 70% done.');
    expect((screen.getByLabelText(/^Name/) as HTMLInputElement).value).toBe('Layout');
    press('Save');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(operations(api).at(-1)).toEqual([expect.objectContaining({ version: 2, name: 'Layout' })]);
  });

  it('shows a fault at its field', async () => {
    const errors = [{ code: 'products.gantt_task_gone', path: ['body', 'operations', 0, 'name'], params: {} }];
    await open({ more: { [`POST ${ONE}/changes`]: () => refused(422, 'validation_failed', { errors }) } });
    press('Design');
    await screen.findByRole('dialog');
    type(/^Name/, 'Layout');
    press('Save');
    const field = screen.getByLabelText(/^Name/);
    await waitFor(() => expect(field.getAttribute('aria-invalid')).toBe('true'));
    expect(screen.getByText(/someone deleted it/)).toBeTruthy();
  });
});

describe('undo and what is refused', () => {
  const changed = () => {
    const server = plan();
    server.change('u-alice', 'mine', [{ op: 'task.change', id: taskId(1), version: 1, name: 'Layout' }]);
    return server;
  };

  it('takes the last change back and makes it again', async () => {
    await open({ server: changed() });
    expect((screen.getByRole('button', { name: 'Redo' }) as HTMLButtonElement).disabled).toBe(true);
    press('Undo');
    expect(await screen.findByRole('button', { name: 'Design' })).toBeTruthy();
    expect(screen.getByText('Undone.')).toBeTruthy();
    await waitFor(() =>
      expect((screen.getByRole('button', { name: 'Redo' }) as HTMLButtonElement).disabled).toBe(false),
    );
    press('Redo');
    expect(await screen.findByRole('button', { name: 'Layout' })).toBeTruthy();
  });

  it('offers to leave out a change that can’t be taken back', async () => {
    const params = { name: 'Layout', person: 'Ben', who: 'person', change: taskId(700) };
    const { api } = await open({
      server: changed(),
      more: { [`POST ${ONE}/undo`]: () => refused(409, 'products.gantt_undo_changed', { params }) },
    });
    press('Undo');
    expect((await screen.findByRole('alert')).textContent).toContain('Ben has changed or deleted “Layout” since.');
    press('Skip this change');
    await waitFor(() => expect(sent(api, 'POST', '/undo')).toHaveLength(2));
    expect(sent(api, 'POST', '/undo')[1]?.body).toMatchObject({ skip: taskId(700) });
  });

  it('says that it is saving while there is no connection', async () => {
    await open({ server: changed(), more: { [`POST ${ONE}/undo`]: () => refused(503, 'internal') } });
    press('Undo');
    expect(await screen.findByText(/No connection\. Your change is saved as soon as it is back/)).toBeTruthy();
  });
});

describe('the plan’s menu', () => {
  it('edits the plan in the dialog of the list, and shows it at once', async () => {
    const { api } = await open();
    await menu('Edit');
    await screen.findByRole('dialog');
    type(/^Name/, 'Website 2');
    press('Save');
    expect(await screen.findByRole('heading', { level: 1, name: 'Website 2' })).toBeTruthy();
    expect(sent(api, 'PATCH')[0]?.headers.get('if-match')).toBe('"11"');
  });

  const dateOf = (name: RegExp) => screen.getByRole('group', { name });

  it('doesn’t go over a name somebody else gave meanwhile, before the reader was told', async () => {
    const { api } = await open();
    await menu('Edit');
    await screen.findByRole('dialog');
    const began = api.server.plan.version;
    Object.assign(api.server.plan, { name: 'Ben’s name', version: began + 1 });
    act(() => api.stream.heard(PLAN, { revision: api.server.plan.revision }));
    await waitFor(() => expect(document.querySelector('h1')?.textContent).toContain('Ben’s name'));
    const named = () => sent(api, 'PATCH').map((request) => request.headers.get('if-match'));
    type(/^Name/, 'Mine');
    press('Save');
    await waitFor(() => expect(named()).toEqual([`"${began}"`]));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Save' }).hasAttribute('disabled')).toBe(false));
    press('Save');
    await waitFor(() => expect(named()).toEqual([`"${began}"`, `"${began + 1}"`]));
  });

  it('moves where the plan starts, as a change of the plan', async () => {
    const { api } = await open();
    await menu('Edit');
    await screen.findByRole('dialog');
    await setDay(dateOf(/^Start/), '2027-03-08');
    press('Save');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(operations(api)).toEqual([[{ op: 'plan.change', start: '2027-03-08' }]]);
    expect(sent(api, 'PATCH')).toEqual([]);
  });

  it('turns the plan to count back from its last day: the server gets the day after it', async () => {
    const { api } = await open();
    await menu('Edit');
    await screen.findByRole('dialog');
    await choose(screen.getByRole('combobox', { name: /^Planned/ }), 'Back from its end');
    await setDay(dateOf(/^Last day/), '2027-03-31');
    press('Save');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(operations(api)).toEqual([[{ op: 'plan.change', direction: 'backward', end: '2027-04-01' }]]);
  });

  it('gives the plan another owner, found by name', async () => {
    const server = plan();
    server.members = [{ user_id: 'u-olga', name: 'Olga', role: 'manager', owner: true }];
    const { api } = await open({ server, candidates: [{ user_id: 'u-ben', name: 'Ben' }] });
    await menu('Edit');
    await screen.findByRole('dialog');
    type(/^Change the owner/, 'Ben');
    fireEvent.click(await screen.findByRole('option', { name: 'Ben' }));
    expect(screen.getByRole('dialog').textContent).toContain('Owner: Ben');
    press('Save');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(sent(api, 'PATCH')[0]?.body).toEqual({ owner_id: 'u-ben' });
  });

  it('archives the plan', async () => {
    const { api } = await open();
    await menu('Archive');
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Add task' })).toBeNull());
    expect(sent(api, 'PATCH')[0]?.body).toEqual({ archived: true });
  });

  it('asks before it deletes the plan, and then shows the list with a sentence', async () => {
    const { api, current } = await open();
    await menu('Delete');
    expect(sent(api, 'DELETE')).toHaveLength(0);
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Yes, delete it' }));
    expect(await screen.findByText('Plan “New website” deleted.')).toBeTruthy();
    expect(sent(api, 'DELETE')).toHaveLength(1);
    expect(current()?.search).toBe('');
  });
});

describe('the people of a plan', () => {
  const people = () => {
    const server = plan({ access: 'restricted' });
    server.members = [
      { user_id: 'u-alice', name: 'Alice', role: 'manager', owner: false },
      { user_id: 'u-olga', name: 'Olga', role: 'manager', owner: true },
    ];
    return server;
  };
  const dialog = async (options: GanttWorld = {}) => {
    const found = await open({ server: people(), candidates: [{ user_id: 'u-ben', name: 'Ben' }], ...options });
    await menu('People');
    await screen.findByText('Olga');
    return found;
  };

  it('adds somebody found by name, and takes somebody off', async () => {
    const { api } = await dialog();
    await choose(screen.getByLabelText(/^Their role/), 'Viewer');
    type(/^Add someone/, 'Ben');
    fireEvent.click(await screen.findByRole('option', { name: 'Ben' }));
    await screen.findByRole('button', { name: 'Remove Ben' });
    expect(sent(api, 'PUT')[0]?.body).toEqual({ role: 'viewer' });
    press('Remove Ben');
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Remove Ben' })).toBeNull());
    // The owner stays.
    expect(screen.queryByRole('button', { name: 'Remove Olga' })).toBeNull();
  });

  it('asks before the reader takes their own place, and leaves the plan that is closed to them then', async () => {
    const { api } = await dialog();
    press('Remove Alice');
    expect(sent(api, 'DELETE')).toHaveLength(0);
    press('Yes, remove me');
    expect(await screen.findByText('You aren’t in “New website” any more.')).toBeTruthy();
  });
});

describe('the history', () => {
  const named = (name: string) => ({ id: taskId(1), name });
  const entry = (revision: number, more: Partial<HistoryEntry>): HistoryEntry => ({
    id: taskId(600 + revision),
    revision,
    created_at: `2027-03-0${revision}T10:00:00Z`,
    kind: 'edit',
    undoes: null,
    user_id: null,
    user_name: 'Ben',
    own: false,
    tasks: [],
    task_count: 0,
    links: [],
    link_count: 0,
    plan: [],
    ...more,
  });
  const history = [
    entry(3, {
      user_name: null,
      tasks: [
        {
          ...named('Layout'),
          change: 'changed',
          moved: false,
          fields: [
            { field: 'name', before: 'Design', after: 'Layout' },
            { field: 'duration', before: 3, after: 8 },
            { field: 'parent', before: null, after: named('Build') },
          ],
        },
      ],
      task_count: 3,
      links: [{ id: taskId(650), source: named('Layout'), target: named('Build'), change: 'added', fields: [] }],
      link_count: 1,
    }),
    entry(2, { own: true, kind: 'undo', plan: [{ field: 'start', before: '2027-03-01', after: '2027-03-08' }] }),
  ];

  it('lists the changes by day, each in words', async () => {
    await open({ history }, '&view=history');
    expect(await screen.findByRole('heading', { level: 2, name: 'Wednesday, March 3, 2027' })).toBeTruthy();
    expect(screen.getByRole('heading', { level: 2, name: 'Tuesday, March 2, 2027' })).toBeTruthy();
    const text = document.querySelector('main')?.textContent ?? '';
    expect(text).toContain('somebody');
    expect(text).toContain('Changed “Layout”: name from “Design” to “Layout”; duration from 3 days to 8 days;');
    expect(text).toContain('group from the top level to “Build”');
    expect(text).toContain('And 2 more tasks.');
    expect(text).toContain('Linked “Layout” to “Build”.');
    expect(text).toContain('You');
    expect(text).toContain('Undid a change.');
    expect(text).toContain('Start of the plan from Mar 1, 2027 to Mar 8, 2027.');
  });

  it('shows one task’s changes alone', async () => {
    const { api } = await open({ history }, '&view=history');
    await choose(screen.getByLabelText(/^Task/), 'ConceptDesign');
    await waitFor(() => expect(sent(api, 'GET', '/history').at(-1)?.query.get('task')).toBe(taskId(2)));
  });

  it('is reached from the list by its view', async () => {
    await open({ history });
    press('History');
    expect(await screen.findByRole('heading', { level: 2, name: 'Tuesday, March 2, 2027' })).toBeTruthy();
  });
});

describe('a time plan’s lengths', () => {
  it('keeps the sign of a lag that brings a task earlier', () => {
    const words = {
      t: (key: string) => key,
      tag: 'en',
      unit: 'time' as const,
      zone: 'UTC',
      today: '2027-03-10T08:00:00Z',
    };
    expect(duration(words, -90)).toBe('-1 hr 30 min');
    expect(duration(words, -30)).toBe('-30 min');
  });
});

describe('a new plan', () => {
  it('opens at once; one of times asks for its zone and reads its start there', async () => {
    mouse();
    const api = ganttWorld({ server: plan(), plans: [] });
    const view = renderApp('/o/a/gantt?plan=new', api, { strict: true });
    await screen.findByRole('dialog');
    type(/^Name/, 'Shutdown');
    await choose(screen.getByLabelText(/^Counted in/), 'Times of day');
    await choose(screen.getByLabelText(/^Time zone/), 'Asia/Tokyo');
    press('Add plan');
    await screen.findByRole('link', { name: 'All plans' });
    expect(view.current()?.search).toBe(`?plan=${api.plans[0]?.id}`);
    expect(sent(api, 'POST', '/plans')[0]?.body).toMatchObject({
      unit: 'time',
      time_zone: 'Asia/Tokyo',
      start: '2027-03-10T00:00:00.000Z',
    });
    expect(within(document.body).queryByRole('dialog')).toBeNull();
  });
});
