/**
 * A task's dialog with its links, the tasks without a date and the list's behaviour (M12 spec §3, §5.1, §5.2).
 */
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Operation, Plan } from '../src/products/gantt/data';
import { NARROW_QUERY } from '../src/shell/narrow';
import { choose, dayOf, mouse, setDay } from './controls';
import { json, refused } from './fake-api';
import { type GanttWorld, ganttWorld, PLAN, PlanServer, settingsOut, taskId, taskOut } from './gantt';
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
const CHANGES = 'POST /api/v1/plugins/products/gantt/plans/{plan_id}/changes';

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

const STATUSES: Plan['settings']['statuses'] = [
  { key: 'todo', name: 'To do', color: '#888888', category: 'todo' },
  { key: 'doing', name: 'Under way', color: '#3366ff', category: 'doing' },
  { key: 'done', name: 'Finished', color: '#33aa55', category: 'done' },
];

const server = (overrides = {}) =>
  new PlanServer(
    { settings: settingsOut({ statuses: STATUSES }), ...overrides },
    [dig, pour, house, wall, someday, asleep],
    [link],
  );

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
    expect(dialog.textContent).toContain('Not before Mar 1, 2027, as set here.');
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
    type(/^Progress/, '40');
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
    const { api } = await dialogOf(2, { server: server({ settings: settingsOut({ statuses: [] }) }) });
    type(/^Name/, 'Fill');
    expect(await saved(api)).toEqual([[{ op: 'task.change', ...ofTask(2), name: 'Fill' }]]);
  });

  const GONE = { statuses: STATUSES.filter(({ key }) => key !== 'doing'), replace_statuses: { doing: 'done' } };
  /** The dialog of a task that is under way, and its status as it shows there. */
  const underWay = async () => {
    const plans = server();
    Object.assign(plans.tasks.get(taskId(2)) as object, { status: 'doing' });
    const page = await dialogOf(2, { server: plans });
    return { ...page, plans, status: () => screen.getByRole('combobox', { name: /^Status/ }) };
  };

  it('shows the status a task got instead of one that went meanwhile, and sends none that nobody chose', async () => {
    const { api, plans, status } = await underWay();
    expect(status().textContent).toBe('Under way');
    plans.settings('u-ben', GONE);
    act(() => api.stream.heard(PLAN, { revision: 2 }));
    await waitFor(() => expect(status().textContent).toBe('Finished'));
    type(/^Note/, 'Deep');
    press('Save');
    await screen.findByText(/Also changed: status “Finished”/);
    press('Save');
    await closed();
    expect(operations(api)).toEqual([
      [{ op: 'task.change', ...ofTask(2), note: 'Deep' }],
      [{ op: 'task.change', id: taskId(2), version: 2, note: 'Deep' }],
    ]);
    expect(plans.tasks.get(taskId(2))).toMatchObject({ status: 'done', progress: 100 });
  });

  it('sends the status that somebody chose after theirs had gone', async () => {
    const { api, plans, status } = await underWay();
    plans.settings('u-ben', GONE);
    act(() => api.stream.heard(PLAN, { revision: 2 }));
    await waitFor(() => expect(status().textContent).toBe('Finished'));
    await choose(status(), 'To do');
    press('Save');
    await screen.findByText(/Now: “Pour”/);
    press('Save');
    await closed();
    expect(operations(api).at(-1)).toEqual([{ op: 'task.change', id: taskId(2), version: 2, status: 'todo' }]);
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

  const FIELDS = [
    { key: 'cost', label: 'Cost', type: 'number' },
    { key: 'ready', label: 'Ready', type: 'boolean' },
    { key: 'place', label: 'Place', type: 'text' },
  ];
  const withFields = () => {
    const settings = settingsOut({ statuses: STATUSES, fields: FIELDS, totals: { cost: 'sum' } });
    const plans = server({ settings });
    Object.assign(plans.tasks.get(taskId(5)) as object, { fields: { cost: 2400, place: 'North' } });
    plans.change('u-ben', taskId(900), []); // calculated with them
    return plans;
  };

  it('has the plan’s own fields below ours, and sends only those that were changed', async () => {
    const { api } = await dialogOf(5, { server: withFields() });
    const [note, cost] = [screen.getByLabelText(/^Note/), await screen.findByLabelText('Cost')];
    expect(note.compareDocumentPosition(cost) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect((cost as HTMLInputElement).value).toBe('2400');
    fireEvent.change(cost, { target: { value: '3000' } });
    fireEvent.change(screen.getByLabelText('Place'), { target: { value: '' } });
    expect(await saved(api)).toEqual([[{ op: 'task.change', ...ofTask(5), fields: { cost: 3000, place: null } }]]);
  });

  it('says which of them somebody has removed meanwhile, and saves the rest', async () => {
    const plans = withFields();
    const { api, dialog } = await dialogOf(5, { server: plans });
    fireEvent.change(await screen.findByLabelText('Place'), { target: { value: 'In the yard' } });
    fireEvent.change(screen.getByLabelText('Cost'), { target: { value: '12' } });
    expect(dialog.textContent).not.toContain('removed the field');
    plans.settings('u-ben', { fields: FIELDS.filter(({ key }) => key !== 'place') });
    act(() => api.stream.heard(PLAN, { revision: plans.plan.revision }));
    await waitFor(() =>
      expect(dialog.textContent).toContain('Somebody has removed the field “Place” in the meantime.'),
    );
    expect(screen.queryByLabelText('Place')).toBeNull();
    expect((screen.getByLabelText('Cost') as HTMLInputElement).value).toBe('12');
    press('Save');
    await waitFor(() => expect(operations(api)).toHaveLength(1));
    expect(operations(api)[0]).toEqual([{ op: 'task.change', ...ofTask(5), fields: { cost: 12 } }]);
  });

  it('shows what the server finds wrong with a value at its field', async () => {
    const errors = [{ code: 'field.invalid_type', path: ['body', 'operations', 0, 'fields', 'cost'], params: {} }];
    const path = 'POST /api/v1/plugins/products/gantt/plans/{plan_id}/changes';
    await dialogOf(5, {
      server: withFields(),
      more: { [path]: () => refused(422, 'validation_failed', { errors }) },
    });
    fireEvent.change(await screen.findByLabelText('Cost'), { target: { value: '3000' } });
    press('Save');
    await waitFor(() => expect(screen.getByLabelText('Cost').getAttribute('aria-invalid')).toBe('true'));
  });

  it('shows of a group what its tasks’ numbers come to, and lets it have the rest itself', async () => {
    const { api, dialog } = await dialogOf(4, { server: withFields() });
    expect(dialog.textContent).toContain('Its dates, progress and totals come from the tasks in it.');
    expect(dialog.textContent).toContain('Cost: 2,400');
    const place = await screen.findByLabelText('Place');
    expect(screen.queryByLabelText('Cost')).toBeNull();
    fireEvent.change(place, { target: { value: 'South' } });
    expect(await saved(api)).toEqual([[{ op: 'task.change', ...ofTask(4), fields: { place: 'South' } }]]);
  });

  it('says what somebody else made of them meanwhile', async () => {
    const plans = withFields();
    const { dialog } = await dialogOf(5, { server: plans });
    plans.change('u-ben', taskId(901), [
      { op: 'task.change', id: taskId(5), version: 1, fields: { cost: 9000 }, status: 'doing' },
    ]);
    type(/^Name/, 'Brick wall');
    press('Save');
    await waitFor(() => expect(dialog.textContent).toContain('Also changed: status “Under way”, Cost: 9,000.'));
  });

  it('doesn’t offer a group what it gets from its tasks', async () => {
    const { dialog } = await dialogOf(4);
    expect(dialog.textContent).toContain('Its dates and progress come from the tasks in it.');
    expect(dialog.textContent).toMatch(/Mar 1\s–\s3, 2027/);
    for (const label of [/^Duration/, /^Progress/]) expect(screen.queryByLabelText(label)).toBeNull();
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
    await choose(screen.getByRole('combobox', { name: /^Add task after/ }), 'WallHouse');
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
    await screen.findByText(/^No answer yet: your change is kept and sent again\./);
    // The corner's button and the one at the foot, which stands for “Cancel” now.
    fireEvent.click(screen.getAllByRole('button', { name: 'Close' }).at(-1) as HTMLElement);
    await closed();
    online = true;
    plan.plan.archived = true;
    act(() => void window.dispatchEvent(new Event('online')));
    expect((await screen.findByText(/“Dig” wasn’t saved/)).textContent).toContain('archived');
  });

  describe('without a connection', () => {
    const WAITS = 'No answer yet: your change is kept and sent again. Until then, you can only read here.';
    const CHANGE = 'POST /api/v1/plugins/products/gantt/plans/{plan_id}/changes';
    /** What is sent is lost until the connection is `back`; then `answer` is the server's, or its own. */
    function cutOff(api: World, answer?: () => Response) {
      let lost = true;
      api.route(CHANGE, (request) => {
        if (lost) throw new TypeError('Failed to fetch');
        if (answer) return answer();
        const { id, operations: sent } = request.body as { id: string; operations: Operation[] };
        return json(api.server.change('u-alice', id, sent));
      });
      return () => {
        lost = false;
        act(() => void window.dispatchEvent(new Event('online')));
      };
    }
    const isOff = (control: HTMLElement) =>
      control.hasAttribute('disabled') || control.getAttribute('aria-disabled') === 'true';
    /** What can be changed or pressed between the dialog's head and its foot. */
    const usable = () =>
      [
        ...document.querySelectorAll<HTMLElement>(
          '[role="dialog"] form :is(input:not([type="hidden"]), textarea, button, [role="combobox"], [role="spinbutton"])',
        ),
      ].filter((control) => !control.closest('[aria-hidden="true"], .form-actions') && !isOff(control));

    it('is only to read while its change waits, and refused then, can be changed again with all that is in it', async () => {
      const { api } = await dialogOf(5, { server: withFields() });
      const before = usable().length;
      fireEvent.change(await screen.findByLabelText('Place'), { target: { value: 'In the yard' } });
      type(/^Note/, 'Deep');
      await choose(screen.getByRole('combobox', { name: /^Status/ }), 'Under way');
      await choose(screen.getByRole('combobox', { name: /^Add task before/ }), 'Dig');
      type(/^Lag/, '2');
      const errors = [{ code: 'value.invalid', path: ['body', 'operations', 0, 'note'], params: {} }];
      const back = cutOff(api, () => refused(422, 'validation_failed', { errors }));
      press('Save');
      await screen.findByText(WAITS);
      expect(usable().map((control) => control.outerHTML)).toEqual([]);
      back();
      await waitFor(() => expect(screen.getByLabelText(/^Note/).getAttribute('aria-invalid')).toBe('true'));
      expect(screen.queryByText(WAITS)).toBeNull();
      expect(screen.queryByText(/wasn’t saved/)).toBeNull();
      expect(usable().length).toBeGreaterThan(before);
      const held = (label: RegExp | string) => (screen.getByLabelText(label) as HTMLInputElement).value;
      expect([held(/^Note/), held('Place'), held(/^Lag/)]).toEqual(['Deep', 'In the yard', '2']);
      expect(screen.getByRole('combobox', { name: /^Status/ }).textContent).toBe('Under way');
      cutOff(api)();
      press('Save');
      await closed();
      expect(operations(api).at(-1)).toMatchObject([
        { op: 'task.change', note: 'Deep', status: 'doing', fields: { place: 'In the yard' } },
        { op: 'link.add', source_id: taskId(1), target_id: taskId(5), lag: 2 },
      ]);
      expect(operations(api).at(-1)).toEqual(operations(api)[0]);
    });

    it('closes once its change is saved', async () => {
      const { api, plan } = await dialogOf(1);
      const back = cutOff(api);
      type(/^Name/, 'Excavate');
      press('Save');
      await screen.findByText(WAITS);
      back();
      await closed();
      expect(plan.tasks.get(taskId(1))?.name).toBe('Excavate');
    });

    it('keeps what was typed when it was moved meanwhile, and says what came of that', async () => {
      const { api } = await dialogOf(2);
      const back = cutOff(api);
      type(/^Note/, 'Deep');
      press('Move up');
      await screen.findByText(WAITS);
      expect((screen.getByLabelText(/^Note/) as HTMLTextAreaElement).disabled).toBe(true);
      back();
      await screen.findByText('Moved.');
      expect(screen.queryByText(WAITS)).toBeNull();
      expect((screen.getByLabelText(/^Note/) as HTMLTextAreaElement).value).toBe('Deep');
      press('Save');
      await closed();
      expect(operations(api).at(-1)).toMatchObject([{ op: 'task.change', note: 'Deep' }]);
    });

    it.each([
      ['done', undefined],
      ['refused', () => refused(409, 'products.gantt_archived')],
    ])('waits with a deletion, too, and it is %s later', async (_, answer) => {
      const { api, plan } = await dialogOf(1);
      const back = cutOff(api, answer);
      type(/^Note/, 'Deep');
      press('Delete task');
      await screen.findByText(WAITS);
      expect(usable()).toEqual([]);
      back();
      if (answer) {
        await screen.findByText(/“Dig” wasn’t saved/);
        await waitFor(() => expect((screen.getByLabelText(/^Note/) as HTMLTextAreaElement).disabled).toBe(false));
        expect((screen.getByLabelText(/^Note/) as HTMLTextAreaElement).value).toBe('Deep');
        expect(screen.queryByText(WAITS)).toBeNull();
      } else await closed();
      expect(plan.tasks.has(taskId(1))).toBe(answer !== undefined);
    });

    it('says on the page what the plan doesn’t take any more, and lets what was typed be read', async () => {
      const { api, plan } = await dialogOf(1);
      const back = cutOff(api, () => refused(409, 'products.gantt_archived'));
      type(/^Name/, 'Excavate');
      press('Save');
      await screen.findByText(WAITS);
      plan.plan.archived = true;
      back();
      expect((await screen.findByText(/“Dig” wasn’t saved/)).textContent).toContain('archived');
      expect((screen.getByLabelText(/^Name/) as HTMLInputElement).value).toBe('Excavate');
    });

    it('keeps the name of a new task, too', async () => {
      const { api } = await open();
      fireEvent.click(screen.getByRole('link', { name: 'Add task' }));
      await screen.findByRole('dialog');
      type(/^Name/, 'Later');
      const errors = [{ code: 'value.invalid', path: ['body', 'operations', 0, 'name'], params: {} }];
      const back = cutOff(api, () => refused(422, 'validation_failed', { errors }));
      press('Add');
      await screen.findByText(WAITS);
      expect(usable()).toEqual([]);
      back();
      const name = () => screen.getByLabelText(/^Name/) as HTMLInputElement;
      await waitFor(() => expect(name().getAttribute('aria-invalid')).toBe('true'));
      expect([name().value, name().disabled]).toEqual(['Later', false]);
    });

    describe('a copy', () => {
      const COPIED = '“House” duplicated as “Garage”, with everything in it (1 task).';
      const named = () => screen.getByLabelText(/^Name/) as HTMLInputElement;
      /** A copy of House is asked for, and waits. */
      async function waiting(answer?: () => Response) {
        const page = await dialogOf(4);
        const back = cutOff(page.api, answer);
        press('Duplicate group');
        await waitFor(() => expect(named().value).toBe('House (copy)'));
        type(/^Name/, 'Garage');
        press('Duplicate');
        await screen.findByText(WAITS);
        expect(usable()).toEqual([]);
        expect(named().value).toBe('Garage');
        return { ...page, back };
      }
      const ids = (api: World) => operations(api).map(([each]) => (each as { new_id: string }).new_id);

      it('is said once it is there, with Undo, and has the focus', async () => {
        const { back } = await waiting();
        back();
        await closed();
        const line = (await screen.findByText(COPIED)).closest('.MuiAlert-root') as HTMLElement;
        expect(within(line).getByRole('button', { name: 'Undo' })).toBeTruthy();
        await waitFor(() => expect(document.activeElement?.textContent).toBe('Garage'));
      });

      it('is said, too, when its dialog was closed meanwhile, and leads nobody away', async () => {
        const { back } = await waiting();
        fireEvent.click(screen.getAllByRole('button', { name: 'Close' }).at(-1) as HTMLElement);
        await closed();
        const other = screen.getByRole('button', { name: 'Dig' });
        other.focus();
        back();
        const line = (await screen.findByText(COPIED)).closest('.MuiAlert-root') as HTMLElement;
        expect(within(line).getByRole('button', { name: 'Undo' })).toBeTruthy();
        expect(await screen.findByRole('button', { name: 'Garage' })).toBeTruthy();
        expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Dig' }));
      });

      it('refused then, can be asked for again with the name that was typed, as the same one', async () => {
        const full = { code: 'products.gantt_plan_full', path: ['body', 'operations', 0, 'id'], params: { max: 2000 } };
        const { api, back } = await waiting(() => refused(422, 'validation_failed', { errors: [full] }));
        back();
        expect((await screen.findByRole('alert')).textContent).toContain('A plan can have at most 2,000 tasks.');
        expect(screen.queryByText(WAITS)).toBeNull();
        expect(screen.queryByText(/wasn’t saved/)).toBeNull();
        expect([named().value, named().disabled]).toEqual(['Garage', false]);
        cutOff(api)();
        press('Duplicate');
        await closed();
        expect(await screen.findByText(COPIED)).toBeTruthy();
        expect(new Set(ids(api)).size).toBe(1);
      });
    });
  });
});

describe('links', () => {
  it('lists those before and after in plain words, and removes and adds in one change', async () => {
    const { api, dialog } = await dialogOf(2);
    expect(dialog.textContent).toContain('“Pour” starts after “Dig” ends.');
    press('Remove the link with “Dig”');
    await choose(screen.getByRole('combobox', { name: /^Add task after/ }), 'WallHouse');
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
    const field = () => screen.getByRole('combobox', { name: /^Add task after/ }) as HTMLInputElement;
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

describe('copying from the dialog', () => {
  const copied = (api: World) => operations(api).flat() as { op: string; id: string; new_id: string; name: string }[];

  it('copies a group under a name, right after it, and one Undo takes all of it away', async () => {
    const { api, plan } = await dialogOf(4);
    press('Duplicate group');
    await waitFor(() => expect(screen.getByRole('dialog').textContent).toContain('Everything in it is duplicated too'));
    expect((screen.getByLabelText(/^Name/) as HTMLInputElement).value).toBe('House (copy)');
    type(/^Name/, 'Garage');
    press('Duplicate');
    await closed();
    const [operation] = copied(api);
    expect(operation).toEqual({ op: 'group.copy', id: taskId(4), new_id: expect.any(String), name: 'Garage' });
    expect(await screen.findByText('“House” duplicated as “Garage”, with everything in it (1 task).')).toBeTruthy();
    const names = plan.read('u-alice').tasks.map((task) => task.name);
    expect(names.slice(names.indexOf('House'), names.indexOf('House') + 4)).toEqual([
      'House',
      'Wall',
      'Garage',
      'Wall',
    ]);
    await waitFor(() => expect(document.activeElement?.textContent).toBe('Garage'));
    fireEvent.click(screen.getAllByRole('button', { name: 'Undo' }).at(-1) as HTMLElement);
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Garage' })).toBeNull());
    expect(screen.getAllByRole('button', { name: 'Wall' })).toHaveLength(1);
  });

  it('copies a single task, and a milestone, each called what it is', async () => {
    const { api } = await dialogOf(1);
    press('Duplicate task');
    await waitFor(() => expect(screen.getByLabelText<HTMLInputElement>(/^Name/).value).toBe('Dig (copy)'));
    press('Duplicate');
    await closed();
    expect(copied(api)[0]).toMatchObject({ id: taskId(1), name: 'Dig (copy)' });
    expect(await screen.findByText('“Dig” duplicated as “Dig (copy)”.')).toBeTruthy();
  });

  it('asks before what was typed in the task’s dialog is lost', async () => {
    const { api } = await dialogOf(1);
    type(/^Name/, 'Excavate');
    press('Duplicate task');
    expect(await screen.findByText('Discard your changes?')).toBeTruthy();
    press('Keep editing');
    expect((screen.getByLabelText(/^Name/) as HTMLInputElement).value).toBe('Excavate');
    expect(operations(api)).toEqual([]);
  });

  it('says what refuses the copy, and tries again as the same one', async () => {
    const full = { code: 'products.gantt_plan_full', path: ['operations', 0, 'id'], params: { max: 2000 } };
    const { api } = await dialogOf(4);
    press('Duplicate group');
    await waitFor(() => expect(screen.getByLabelText<HTMLInputElement>(/^Name/).value).toBe('House (copy)'));
    api.route(CHANGES, () => refused(422, 'validation_failed', { errors: [full] }));
    press('Duplicate');
    expect((await screen.findByRole('alert')).textContent).toContain('A plan can have at most 2,000 tasks.');
    press('Duplicate');
    await waitFor(() => expect(copied(api)).toHaveLength(2));
    expect(copied(api)[1]?.new_id).toBe(copied(api)[0]?.new_id);
  });

  it('says that the group is gone when somebody deleted it meanwhile', async () => {
    const { api, plan } = await dialogOf(4);
    press('Duplicate group');
    await waitFor(() => expect(screen.getByLabelText<HTMLInputElement>(/^Name/).value).toBe('House (copy)'));
    plan.change('u-ben', taskId(800), [{ op: 'task.delete', id: taskId(4), version: 1 }]);
    press('Duplicate');
    expect((await screen.findByRole('alert')).textContent).toMatch(/isn’t there any more|deleted/);
    expect(copied(api)).toHaveLength(1);
  });

  it('doesn’t come back by itself once the browser’s Forward has opened the group again', async () => {
    const { go } = await dialogOf(4);
    press('Duplicate group');
    await waitFor(() => expect(screen.getByLabelText<HTMLInputElement>(/^Name/).value).toBe('House (copy)'));
    act(() => void go(1));
    await waitFor(() => expect(screen.getByLabelText<HTMLInputElement>(/^Name/).value).toBe('House'));
    press('Cancel');
    await closed();
    await act(() => new Promise((resolve) => setTimeout(resolve, 60)));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('has short words on a phone beside Delete’s, and the whole ones for who can’t see them', async () => {
    vi.spyOn(window, 'matchMedia').mockImplementation(mediaOf((query) => query === NARROW_QUERY));
    const words = { group: 'Bauphase', task: 'Vorgang' };
    const first = await dialogOf(4, { language: 'de', server: server({ settings: settingsOut({ words }) }) });
    expect(screen.getByRole('button', { name: 'Bauphase duplizieren' }).textContent).toBe('Duplizieren');
    expect(screen.getByRole('button', { name: 'Bauphase löschen' }).textContent).toBe('Löschen');
    press('Bauphase löschen');
    // Asked, it is the whole question, and it deletes what it says.
    expect(first.dialog.textContent).toContain('House');
    first.unmount();
    await dialogOf(1);
    expect(screen.getByRole('button', { name: 'Duplicate task' }).textContent).toBe('Duplicate');
    expect(screen.getByRole('button', { name: 'Delete task' }).textContent).toBe('Delete');
  });

  it('has the whole words where there is room', async () => {
    await dialogOf(4);
    expect(screen.getByRole('button', { name: 'Duplicate group' }).textContent).toBe('Duplicate group');
    expect(screen.getByRole('button', { name: 'Delete group' }).textContent).toBe('Delete group');
  });

  it('is not for a viewer', async () => {
    await dialogOf(4, { server: server({ own_role: 'viewer' }) });
    expect(screen.queryByRole('button', { name: 'Duplicate group' })).toBeNull();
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
    expect(await moved(2, 'Move into the one above')).toEqual([{ ...move, parent_id: taskId(1) }]);
    expect(await moved(5, 'Move out one level')).toEqual([
      { op: 'task.move', ...ofTask(5), parent_id: null, after_id: taskId(4) },
    ]);
  });

  it('offers only the moves there are', async () => {
    const { dialog } = await dialogOf(1);
    for (const name of ['Move up', 'Move into the one above', 'Move out one level']) {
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
    press('Delete group');
    expect(dialog.textContent).toContain('Delete “House” with everything in it (1 task)?');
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
