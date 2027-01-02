/**
 * A plan's own fields, statuses and words (M12 spec §4.4) in one dialog over its page: what each part sends, what is
 * asked before something is lost, and what happens when somebody else was faster.
 */
import { createRegistry } from '@open-scheduler/core';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PluginHost } from '../src/plugins/load';
import type { Plan, SettingsPatch } from '../src/products/gantt/data';
import { pluginOut } from './admin';
import { choose, mouse } from './controls';
import { json, refused } from './fake-api';
import { type GanttWorld, ganttWorld, PLAN, PlanServer, STATUSES, settingsOut, taskId, taskOut } from './gantt';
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

const COST = { key: 'cost', label: 'Cost', type: 'number' };
const SIZE = {
  key: 'size',
  label: 'Size',
  type: 'select',
  options: [
    { value: 's', label: 'Small' },
    { value: 'l', label: 'Large' },
  ],
};
const PLACE = { key: 'place', label: 'Place', type: 'text' };

const server = (settings: Partial<Plan['settings']> = {}, plan: Partial<Plan> = {}) =>
  new PlanServer(
    {
      settings: settingsOut({ fields: [COST, SIZE], totals: { cost: 'sum' }, statuses: STATUSES, ...settings }),
      ...plan,
    },
    [
      taskOut(1, { name: 'Dig', status: 'doing', fields: { cost: 100, size: 'l' } }),
      taskOut(2, { name: 'Pour', fields: { cost: 200 } }),
      taskOut(3, { name: 'House' }),
      taskOut(4, { name: 'Roof', parent_id: taskId(3) }),
    ],
  );

const press = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }));
const field = (n: number) => within(screen.getByRole('group', { name: `Field ${n}` }));
const status = (n: number) => within(screen.getByRole('group', { name: `Status ${n}` }));
const type = (into: HTMLElement, value: string) => fireEvent.change(into, { target: { value } });
const part = (name: string) => fireEvent.click(screen.getByRole('tab', { name }));
const closed = () => waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

async function open(options: GanttWorld = {}, query = '&view=list', plugins?: PluginHost) {
  mouse();
  const plans = options.server ?? server();
  const api = ganttWorld({ ...options, server: plans });
  const view = renderApp(`/o/a/gantt?plan=${PLAN}${query}`, api, { strict: true, ...(plugins && { plugins }) });
  await screen.findByRole('heading', { level: 1, name: 'New website' });
  await waitFor(() => expect(document.querySelector('[aria-busy="true"]')).toBeNull());
  return { api, plans, ...view };
}

async function dialog(options: GanttWorld = {}, name = 'Fields', plugins?: PluginHost) {
  const page = await open(options, undefined, plugins);
  press('More for New website');
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Plan settings' }));
  await screen.findByRole('dialog', { name: 'Plan settings' });
  // The types of the plugins are read for the list of types.
  await waitFor(() => expect(screen.getByRole('button', { name: 'Save' })).toBeTruthy());
  if (name !== 'Fields') part(name);
  return page;
}

type Api = ReturnType<typeof ganttWorld>;
/** What was sent to the settings, the tries without the saves. */
const sent = (api: Api, dry = false) =>
  api.requests
    .filter((request) => request.path.endsWith('/settings') && (request.query.get('dry_run') === 'true') === dry)
    .map((request) => request.body as SettingsPatch);

afterEach(() => void vi.restoreAllMocks());

describe('the plan’s settings', () => {
  it('are in the menu of its managers alone', async () => {
    const plans = server({}, { own_role: 'editor' });
    const view = await open({ server: plans });
    // Who may make plans can copy this one, and no more.
    press('More for New website');
    expect(await screen.findByRole('menuitem', { name: 'Copy plan' })).toBeTruthy();
    expect(screen.queryByRole('menuitem', { name: 'Plan settings' })).toBeNull();
    view.unmount();
    await open();
    press('More for New website');
    expect(await screen.findByRole('menuitem', { name: 'Plan settings' })).toBeTruthy();
  });

  it('are not offered for an archived plan, which takes none; what the plan says of itself still is', async () => {
    await open({ server: server({}, { archived: true }) });
    press('More for New website');
    expect(await screen.findByRole('menuitem', { name: 'Edit' })).toBeTruthy();
    expect(screen.queryByRole('menuitem', { name: 'Plan settings' })).toBeNull();
  });

  it('are three parts of one form, each reached with the keyboard', async () => {
    await dialog();
    const tabs = screen.getAllByRole('tab');
    expect(tabs.map((tab) => tab.textContent)).toEqual(['Fields', 'Statuses', 'Words']);
    expect(screen.getByRole('tabpanel', { name: 'Fields' })).toBeTruthy();
    tabs[0]?.focus();
    fireEvent.keyDown(tabs[0] as HTMLElement, { key: 'ArrowRight' });
    expect(document.activeElement).toBe(tabs[1]);
    expect(screen.getByRole('tabpanel', { name: 'Statuses' })).toBeTruthy();
    expect(screen.queryByRole('tabpanel', { name: 'Fields' })).toBeNull();
  });

  it('send nothing when nothing was changed', async () => {
    const { api } = await dialog();
    press('Save');
    await closed();
    expect(screen.getByText('Nothing changed.')).toBeTruthy();
    expect([...sent(api), ...sent(api, true)]).toEqual([]);
  });

  it('send only the parts that differ, with the revision the reader began with, in one request', async () => {
    const { api } = await dialog();
    type(field(1).getByLabelText('Label'), 'Costs');
    part('Words');
    type(screen.getByLabelText('Word for “group”'), 'Phase');
    press('Save');
    await closed();
    expect(sent(api, true)).toEqual([]);
    expect(sent(api)).toEqual([
      {
        fields: [expect.objectContaining({ key: 'cost', label: 'Costs', type: 'number' }), SIZE],
        words: { group: 'Phase' },
        revision: 1,
      },
    ]);
    expect(screen.getByText('Plan settings saved.')).toBeTruthy();
    press('Undo');
    await waitFor(() => expect(api.server.plan.settings.words).toEqual({}));
  });

  it('are said to be saved until something else is changed', async () => {
    await dialog();
    type(field(1).getByLabelText('Label'), 'Costs');
    press('Save');
    await closed();
    expect(screen.getByText('Plan settings saved.')).toBeTruthy();
    press('Dig');
    type(await screen.findByLabelText(/^Name/), 'Trench');
    press('Save');
    await closed();
    await waitFor(() => expect(screen.queryByText('Plan settings saved.')).toBeNull());
  });
});

describe('its fields', () => {
  it('get a name, a type and for a number a total; nothing that only resources and bookings have', async () => {
    const { api } = await dialog({ server: server({ fields: [], totals: {} }) });
    press('Add a field');
    expect(screen.queryByText('Required')).toBeNull();
    expect(screen.queryByText('Private')).toBeNull();
    expect(screen.queryByText(/resource|booking/i)).toBeNull();
    fireEvent.input(field(1).getByLabelText('Label'), { target: { value: 'Budget in €' } });
    expect(field(1).queryByText('Total in groups')).toBeNull();
    await choose(field(1).getByRole('combobox', { name: /^Type/ }), 'Number');
    await choose(field(1).getByRole('combobox', { name: /^Total in groups/ }), 'Average');
    press('Save');
    await closed();
    expect(sent(api)).toEqual([
      {
        fields: [{ key: 'budget_in', label: 'Budget in €', type: 'number', required: false, private: false }],
        totals: { budget_in: 'average' },
        revision: 1,
      },
    ]);
  });

  it('have no type that the task’s dialog has no editor for', async () => {
    const registry = createRegistry();
    const create = vi.fn();
    registry.add('fieldEditors', { id: 'color', plugin: 'demo', type: 'demo.color', create });
    const more = {
      'GET /api/v1/plugins': () =>
        json([
          pluginOut('open-scheduler-products', { builtin: true, routes: true, field_types: ['products.location'] }),
          pluginOut('demo', { field_types: ['demo.color', 'demo.shape'] }),
        ]),
    };
    await dialog({ more }, 'Fields', { registry });
    fireEvent.mouseDown(field(1).getByRole('combobox', { name: /^Type/ }));
    await screen.findByRole('option', { name: 'demo.color' });
    const offered = screen.getAllByRole('option').map((option) => option.textContent);
    expect(offered).toEqual(['Text', 'Number', 'Yes or no', 'Date', 'Choice list', 'demo.color']);
  });

  it('change their total without being touched themselves', async () => {
    const { api } = await dialog();
    await choose(field(1).getByRole('combobox', { name: /^Total in groups/ }), 'None');
    press('Save');
    await closed();
    expect(sent(api)).toEqual([{ totals: {}, revision: 1 }]);
  });

  it('change places with buttons', async () => {
    const { api } = await dialog();
    fireEvent.click(field(1).getByRole('button', { name: 'Move down' }));
    press('Save');
    await closed();
    expect(sent(api)).toEqual([{ fields: [SIZE, COST], revision: 1 }]);
  });

  it('ask before one goes, and say how many lose a value; not saved, everything typed is still there', async () => {
    const { api } = await dialog();
    fireEvent.click(field(1).getByRole('button', { name: 'Remove field' }));
    type(field(1).getByLabelText('Label'), 'Width');
    press('Save');
    const asking = await screen.findByRole('dialog', { name: 'Save these changes?' });
    expect(asking.textContent).toContain('“Cost” goes, and 2 tasks lose their value.');
    expect(asking.textContent).toContain('“Undo” brings it all back.');
    fireEvent.click(within(asking).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Save these changes?' })).toBeNull());
    expect(sent(api)).toEqual([]);
    expect((field(1).getByLabelText('Label') as HTMLInputElement).value).toBe('Width');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Save' }).getAttribute('aria-busy')).toBeNull());
    press('Save');
    await screen.findByRole('dialog', { name: 'Save these changes?' });
    press('Yes, save');
    await closed();
    expect(sent(api)).toEqual([
      { fields: [expect.objectContaining({ key: 'size', label: 'Width' })], totals: {}, revision: 1 },
    ]);
  });

  it('ask when a choice goes that a task has, and not when none is lost', async () => {
    const { api } = await dialog();
    type(field(2).getByLabelText('Options'), 'l = Large');
    press('Save');
    await closed(); // nobody had the small one
    expect(sent(api)).toHaveLength(1);
    press('More for New website');
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Plan settings' }));
    await screen.findByRole('dialog', { name: 'Plan settings' });
    type(field(2).getByLabelText('Options'), 's = Small');
    press('Save');
    const asking = await screen.findByRole('dialog', { name: 'Save these changes?' });
    expect(asking.textContent).toContain('“Size”: 1 task has a value that no longer fits, and loses it.');
  });

  it('show what the server finds wrong at its field, in the part where it is', async () => {
    const errors = [{ code: 'value.invalid', path: ['body', 'fields', 0, 'label'], params: {} }];
    const path = 'PATCH /api/v1/plugins/products/gantt/plans/{plan_id}/settings';
    await dialog({ more: { [path]: () => refused(422, 'validation_failed', { errors }) } });
    type(field(1).getByLabelText('Label'), 'X');
    part('Words');
    press('Save');
    await waitFor(() => expect(screen.getByRole('tab', { name: 'Fields' }).getAttribute('aria-selected')).toBe('true'));
    const label = field(1).getByLabelText('Label');
    expect(label.getAttribute('aria-invalid')).toBe('true');
    await waitFor(() => expect(document.activeElement).toBe(label));
  });
});

describe('its statuses', () => {
  const names = () =>
    screen
      .getAllByRole('group', { name: /^Status \d/ })
      .map((row) => (within(row).getByLabelText('Name') as HTMLInputElement).value);

  it('have a color, a name and what they count as, and change places', async () => {
    const { api } = await dialog({}, 'Statuses');
    press('Add a status');
    type(status(4).getByLabelText('Name'), 'In review');
    type(status(4).getByLabelText('Color'), '#aa33cc');
    await choose(status(4).getByRole('combobox', { name: /^Counts as/ }), 'In progress');
    fireEvent.click(status(4).getByRole('button', { name: 'Move up' }));
    expect(names()).toEqual(['To do', 'In progress', 'In review', 'Done']);
    press('Save');
    await closed();
    const review = { key: 'in_review', name: 'In review', color: '#aa33cc', category: 'doing' };
    expect(sent(api)).toEqual([{ statuses: [STATUSES[0], STATUSES[1], review, STATUSES[2]], revision: 1 }]);
  });

  it('get a key of their own, whatever their name is', async () => {
    const { api } = await dialog({}, 'Statuses');
    for (const [n, name] of ['完了', 'Done'].entries()) {
      press('Add a status');
      type(status(4 + n).getByLabelText('Name'), name);
    }
    press('Save');
    await closed();
    const keys = sent(api)[0]?.statuses?.map((each) => each.key) ?? [];
    expect(new Set(keys).size).toBe(5);
    for (const key of keys) expect(key).toMatch(/^[a-z][a-z0-9_]{0,63}$/);
  });

  it('say at their place what is missing, before anything is sent', async () => {
    const { api } = await dialog({}, 'Statuses');
    fireEvent.click(status(3).getByRole('button', { name: 'Remove status' }));
    type(status(1).getByLabelText('Name'), ' ');
    press('Save');
    expect(await screen.findByText('At least one status has to count as “Done”.')).toBeTruthy();
    expect(screen.getByText('Enter a name.')).toBeTruthy();
    expect([...sent(api), ...sent(api, true)]).toEqual([]);
  });

  it('ask which takes the place of one that is in use', async () => {
    const { api } = await dialog({}, 'Statuses');
    fireEvent.click(status(2).getByRole('button', { name: 'Remove status' }));
    press('Save');
    const asking = await screen.findByRole('dialog', { name: 'Save these changes?' });
    const instead = within(asking).getByRole('combobox', { name: /“In progress” goes, but 1 task has it/ });
    await choose(instead, 'Done');
    press('Yes, save');
    await closed();
    expect(sent(api)).toEqual([
      { statuses: [STATUSES[0], STATUSES[2]], replace_statuses: { doing: 'done' }, revision: 1 },
    ]);
  });
});

describe('a status that counts as something else', () => {
  const counting = async (n: number, as: string, tasks?: Record<number, object>) => {
    const plans = server();
    for (const [id, more] of Object.entries(tasks ?? {}))
      Object.assign(plans.tasks.get(taskId(Number(id))) ?? {}, more);
    const { api } = await dialog({ server: plans }, 'Statuses');
    await choose(status(n).getByRole('combobox', { name: /^Counts as/ }), as);
    return api;
  };
  const progress = (api: Api) => [...api.server.tasks.values()].map((task) => task.progress);

  it('says first how many tasks are done by it, and sends nothing until that is meant', async () => {
    const api = await counting(2, 'Done', { 2: { status: 'doing', progress: 40 } });
    type(status(2).getByLabelText('Name'), 'Built');
    press('Save');
    const asking = await screen.findByRole('dialog', { name: 'Save these changes?' });
    expect(asking.textContent).toContain('“Built” counts as “Done” from now on: 2 tasks go to 100%.');
    expect(asking.textContent).toContain('“Undo” brings it all back.');
    expect(sent(api)).toEqual([]);
    press('Yes, save');
    await closed();
    expect(sent(api)).toHaveLength(1);
    expect(progress(api)).toEqual([100, 100, 0, 0]);
  });

  it('says how many start again with one that no longer counts as done', async () => {
    const api = await counting(3, 'In progress', { 1: { status: 'done', progress: 100 } });
    fireEvent.click(status(3).getByRole('button', { name: 'Move up' }));
    press('Add a status');
    type(status(4).getByLabelText('Name'), 'Handed over');
    await choose(status(4).getByRole('combobox', { name: /^Counts as/ }), 'Done');
    press('Save');
    const asking = await screen.findByRole('dialog', { name: 'Save these changes?' });
    expect(asking.textContent).toContain('“Done” counts as “In progress” from now on: 1 task goes to 0%.');
    press('Yes, save');
    await closed();
    expect(progress(api)).toEqual([0, 0, 0, 0]);
  });

  it('asks nothing where no task moves: nobody has it, or it was no more done before', async () => {
    const api = await counting(2, 'To do', { 1: { status: 'doing', progress: 40 } });
    press('Save');
    await closed();
    expect(sent(api)).toHaveLength(1);
    expect(progress(api)).toEqual([40, 0, 0, 0]);
    press('More for New website');
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Plan settings' }));
    await screen.findByRole('dialog', { name: 'Plan settings' });
    part('Statuses');
    press('Add a status');
    type(status(4).getByLabelText('Name'), 'Handed over');
    await choose(status(4).getByRole('combobox', { name: /^Counts as/ }), 'Done');
    await choose(status(3).getByRole('combobox', { name: /^Counts as/ }), 'In progress');
    press('Save');
    await closed();
    expect([sent(api).length, sent(api, true).length]).toEqual([2, 0]);
  });
});

describe('a status that is replaced by one of another category', () => {
  const REVIEW = { key: 'review', name: 'Review', color: '#aa33cc', category: 'doing' as const };
  const asking = () => screen.findByRole('dialog', { name: 'Save these changes?' });

  it('says how many tasks are done by the one that is chosen, and only then', async () => {
    const plans = server();
    Object.assign(plans.tasks.get(taskId(2)) ?? {}, { status: 'doing', progress: 40 });
    const { api } = await dialog({ server: plans }, 'Statuses');
    fireEvent.click(status(2).getByRole('button', { name: 'Remove status' }));
    press('Save');
    const question = await asking();
    const instead = within(question).getByRole('combobox', { name: /“In progress” goes, but 2 tasks have it/ });
    expect(question.textContent).not.toContain('100%');
    await choose(instead, 'Done');
    expect(question.textContent).toContain('2 tasks go to 100%.');
    await choose(instead, 'To do');
    expect(question.textContent).not.toContain('100%');
    await choose(instead, 'Done');
    press('Yes, save');
    await closed();
    expect([...api.server.tasks.values()].map((task) => task.progress)).toEqual([100, 100, 0, 0]);
  });

  it('counts each task once where the other counts as something else from now on, too', async () => {
    const plans = server({ statuses: [...STATUSES, REVIEW] });
    Object.assign(plans.tasks.get(taskId(4)) ?? {}, { status: 'review', progress: 30 });
    Object.assign(plans.tasks.get(taskId(2)) ?? {}, { status: 'review', progress: 10 });
    const { api } = await dialog({ server: plans }, 'Statuses');
    await choose(status(2).getByRole('combobox', { name: /^Counts as/ }), 'Done');
    fireEvent.click(status(4).getByRole('button', { name: 'Remove status' }));
    press('Save');
    const question = await asking();
    await choose(within(question).getByRole('combobox'), 'In progress');
    // One has it already, and two get it.
    expect(question.textContent).toContain('“In progress” counts as “Done” from now on: 1 task goes to 100%.');
    expect(question.textContent).toContain('2 tasks go to 100%.');
    press('Yes, save');
    await closed();
    expect([...api.server.tasks.values()].filter((task) => task.progress === 100)).toHaveLength(3);
  });
});

describe('its words', () => {
  it('are ours until others are typed, and then stand on the page', async () => {
    const { api } = await dialog({}, 'Words');
    const group = screen.getByLabelText('Word for “group”') as HTMLInputElement;
    expect(group.value).toBe('');
    expect(group.placeholder).toBe('group');
    type(screen.getByLabelText('Word for “task”'), ' step ');
    type(screen.getByLabelText('Word for “tasks”'), 'steps');
    press('Save');
    await closed();
    expect(sent(api)).toEqual([{ words: { task: 'step', tasks: 'steps' }, revision: 1 }]);
    expect(await screen.findByRole('link', { name: 'Add step' })).toBeTruthy();
    expect(screen.getByRole('table', { name: 'Steps' })).toBeTruthy();
  });

  it('leave none of ours on the pages of a plan with “Phase” and “Gate”', async () => {
    const words = { group: 'Phase', groups: 'Phases', milestone: 'Gate', milestones: 'Gates' };
    const plans = server({ words });
    Object.assign(plans.tasks.get(taskId(2)) as object, { milestone: true });
    const ours = /\b(group|milestone)s?\b/i;
    const view = await open({ server: plans });
    const text = () =>
      `${document.body.textContent} ${document.body.innerHTML.match(/(aria-label|title|placeholder)="[^"]*"/g)}`;
    expect(text()).toContain('Gate');
    expect(text()).not.toMatch(ours);
    for (const name of ['House', 'Pour', 'Dig']) {
      press(name);
      await screen.findByRole('dialog');
      expect(text()).not.toMatch(ours);
      press('Cancel');
      await closed();
    }
    view.unmount();
  });
});

describe('when somebody else was faster', () => {
  it('says so, keeps what was typed, and reads theirs when asked, without the rest', async () => {
    const { api, plans } = await dialog();
    type(field(1).getByLabelText('Label'), 'Mine');
    part('Words');
    type(screen.getByLabelText('Word for “task”'), 'step');
    plans.settings('u-ben', { fields: [COST, SIZE, PLACE] });
    press('Save');
    const stale = await screen.findByText(/Somebody else has changed these settings/);
    part('Fields');
    expect((field(1).getByLabelText('Label') as HTMLInputElement).value).toBe('Mine');
    await waitFor(() => expect(stale.closest('.MuiAlert-root')?.textContent).toContain('Fields'));
    press('Read them again');
    await waitFor(() => expect((field(3).getByLabelText('Label') as HTMLInputElement).value).toBe('Place'));
    expect((field(1).getByLabelText('Label') as HTMLInputElement).value).toBe('Cost');
    expect((screen.getByLabelText('Word for “task”') as HTMLInputElement).value).toBe('step');
    press('Save');
    await closed();
    expect(sent(api).at(-1)).toEqual({ words: { task: 'step' }, revision: 2 });
    expect(api.server.plan.settings.fields).toHaveLength(3);
  });

  it('shows their change on the page as it comes', async () => {
    const { api, plans } = await open();
    plans.settings('u-ben', { words: { tasks: 'steps' } });
    act(() => api.stream.heard(PLAN, { revision: 2 }));
    expect(await screen.findByRole('table', { name: 'Steps' })).toBeTruthy();
  });
});

describe('saved without a connection', () => {
  /** What is sent is lost until the connection is `back`; then `answer` is the server's. */
  function cutOff(api: Api, answer: (body: SettingsPatch) => Response) {
    let lost = true;
    api.route('PATCH /api/v1/plugins/products/gantt/plans/{plan_id}/settings', (request) => {
      if (lost) throw new TypeError('Failed to fetch');
      return answer(request.body as SettingsPatch);
    });
    return () => {
      lost = false;
      act(() => void window.dispatchEvent(new Event('online')));
    };
  }
  const WAITS = 'No answer yet: your change is kept and sent again. Until then, you can only read here.';
  const settings = () => screen.queryByRole('dialog', { name: 'Plan settings' });

  it('and refused later as somebody else was faster, they stay with all that was typed, and can be saved then', async () => {
    const { api, plans } = await dialog();
    const back = cutOff(api, () => refused(412, 'products.gantt_plan_stale'));
    type(field(1).getByLabelText('Label'), 'Mine');
    part('Words');
    type(screen.getByLabelText('Word for “task”'), 'step');
    press('Save');
    await screen.findByText(WAITS);
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
    plans.settings('u-ben', { fields: [COST, SIZE, PLACE] });
    back();
    await screen.findByText(/Somebody else has changed these settings/);
    expect(screen.queryByText(WAITS)).toBeNull();
    expect(screen.getAllByRole('alert')).toHaveLength(1);
    expect(screen.queryByText(/wasn’t saved/)).toBeNull();
    part('Fields');
    expect((field(1).getByLabelText('Label') as HTMLInputElement).value).toBe('Mine');
    // What was typed is unsaved again, so leaving asks.
    press('Cancel');
    expect(await screen.findByText('Discard your changes?')).toBeTruthy();
    press('Keep editing');
    api.route('PATCH /api/v1/plugins/products/gantt/plans/{plan_id}/settings', (request) =>
      json(plans.settings('u-alice', request.body as SettingsPatch)),
    );
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Read them again' }).hasAttribute('disabled')).toBe(false),
    );
    press('Read them again');
    press('Save');
    await closed();
    expect(plans.plan.settings).toMatchObject({ fields: [COST, SIZE, PLACE], words: { task: 'step' } });
  });

  it('they are only to read until the answer comes, and then can be changed again with all that is in them', async () => {
    const { api } = await dialog();
    const back = cutOff(api, () => refused(422, 'validation_failed', { errors: [] }));
    type(field(1).getByLabelText('Label'), 'Mine');
    press('Save');
    await screen.findByText(WAITS);
    const controls = () =>
      screen.getAllByRole('tab').flatMap((tab) => {
        fireEvent.click(tab);
        const panel = screen.getByRole('tabpanel', { name: tab.textContent ?? '' });
        return [
          ...panel.querySelectorAll<HTMLElement>('input:not([type="hidden"]), textarea, button, [role="combobox"]'),
        ].filter((control) => !control.closest('[aria-hidden="true"]') && control.tagName !== 'SUMMARY');
      });
    // What only opens what is folded away (“More”) is for reading, too.
    const folds = (control: HTMLElement) => control.matches('button[aria-expanded]');
    const isOff = (control: HTMLElement) =>
      control.hasAttribute('disabled') || control.getAttribute('aria-disabled') === 'true';
    const all = controls();
    expect(all.length).toBeGreaterThan(30);
    expect(all.filter((control) => !isOff(control) && !folds(control)).map((control) => control.outerHTML)).toEqual([]);
    back();
    await waitFor(() => expect(screen.queryByText(WAITS)).toBeNull());
    part('Fields');
    const label = field(1).getByLabelText('Label') as HTMLInputElement;
    expect([label.disabled, label.value]).toEqual([false, 'Mine']);
    expect(isOff(field(1).getByRole('button', { name: 'Move down' }))).toBe(false);
    part('Statuses');
    expect(isOff(status(1).getByLabelText('Name'))).toBe(false);
    part('Words');
    expect(isOff(screen.getByLabelText('Word for “task”'))).toBe(false);
  });

  it('and refused later for what is in them, they say so where it is', async () => {
    const { api } = await dialog();
    const errors = [{ code: 'value.invalid', path: ['body', 'fields', 0, 'label'], params: {} }];
    const back = cutOff(api, () => refused(422, 'validation_failed', { errors }));
    type(field(1).getByLabelText('Label'), 'X');
    part('Words');
    press('Save');
    await screen.findByText(WAITS);
    back();
    await waitFor(() => expect(screen.getByRole('tab', { name: 'Fields' }).getAttribute('aria-selected')).toBe('true'));
    const label = field(1).getByLabelText('Label') as HTMLInputElement;
    await waitFor(() => expect(label.getAttribute('aria-invalid')).toBe('true'));
    expect(label.value).toBe('X');
    expect(screen.queryByText(WAITS)).toBeNull();
    expect(screen.queryByText(/wasn’t saved/)).toBeNull();
    expect(screen.getByRole('button', { name: 'Save' })).toBeTruthy();
    // It was sent once more when the connection was back, and not again for the message.
    expect(sent(api).length).toBe(2);
  });

  it('close once they are saved', async () => {
    const { api, plans } = await dialog();
    const back = cutOff(api, (body) => json(plans.settings('u-alice', body)));
    type(field(1).getByLabelText('Label'), 'Costs');
    press('Save');
    await screen.findByText(WAITS);
    expect(settings()).toBeTruthy();
    back();
    await closed();
    expect(screen.getByText('Plan settings saved.')).toBeTruthy();
    expect(plans.plan.settings.fields[0]?.label).toBe('Costs');
  });

  it('and closed meanwhile, the page says that they were refused', async () => {
    const { api } = await dialog();
    const back = cutOff(api, () => refused(412, 'products.gantt_plan_stale'));
    type(field(1).getByLabelText('Label'), 'Costs');
    press('Save');
    await screen.findByText(WAITS);
    fireEvent.click(screen.getAllByRole('button', { name: 'Close' }).at(-1) as HTMLElement);
    await closed();
    back();
    expect(await screen.findByText(/“Plan settings” wasn’t saved/)).toBeTruthy();
    expect(settings()).toBeNull();
  });
});
