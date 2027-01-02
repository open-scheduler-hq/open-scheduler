/**
 * The menu of a plan's row (M12 spec §5.1), which the chart asks for and the list has a button for: what it offers to
 * whom, for one and for several, what it sends, and where the focus is after it. And what parking says: what became of
 * the task, what that did to the plan's end, and how many are parked.
 */
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Task } from '../src/products/gantt/data';
import { NARROW_QUERY } from '../src/shell/narrow';
import { mouse } from './controls';
import { json } from './fake-api';
import { type GanttWorld, ganttWorld, PLAN, PlanServer, settingsOut, taskId, taskOut } from './gantt';
import { mediaOf } from './pointer';
import { renderApp } from './render';

vi.mock('@open-scheduler/elements/gantt', () => {
  class Element extends HTMLElement {
    apply() {}
    focused: string[] = [];
    focusTask(id: string) {
      this.focused.push(id);
    }
  }
  if (!customElements.get('os-gantt')) customElements.define('os-gantt', Element);
  return {};
});

const PAGE = `/o/a/gantt?plan=${PLAN}`;
const CHANGES = 'POST /api/v1/plugins/products/gantt/plans/{plan_id}/changes';

const build = taskOut(1, { name: 'Build', group: true });
const walls = taskOut(2, { name: 'Walls', parent_id: taskId(1) });
const paint = taskOut(3, { name: 'Paint', parent_id: taskId(1) });
const opening = taskOut(4, { name: 'Opening', milestone: true, duration: 0 });
const clean = taskOut(5, { name: 'Clean' });

/** What was parked is out of the plan, whose end is the last day of the rest. */
const dates = (server: PlanServer) => {
  const last = [...server.tasks.values()].some((task) => task.parked) ? '2027-05-12' : '2027-05-17';
  return { start: '2027-03-01', end: last, last_day: last };
};
const plan = (overrides = {}, changed: Record<string, Partial<Task>> = {}) => {
  const tasks = [build, walls, paint, opening, clean].map((task) => ({ ...task, ...changed[task.name] }));
  const server = new PlanServer(
    { start: '2027-03-01', end: '2027-05-18', last_day: '2027-05-17', ...overrides },
    tasks,
  );
  server.dates = dates;
  return server;
};

async function open(options: GanttWorld = {}, query = '') {
  mouse();
  const api = ganttWorld({ server: plan(), ...options });
  const view = renderApp(`${PAGE}${query}`, api, { strict: true });
  await screen.findByRole('heading', { level: 1, name: 'New website' });
  await waitFor(() => expect(document.querySelector('[aria-busy="true"]')).toBeNull());
  return { api, ...view };
}
const LIST = '&view=list';

type World = ReturnType<typeof ganttWorld>;
const operations = (api: World) =>
  api.requests
    .filter((request) => request.method === 'POST' && request.path.endsWith('/changes'))
    .map((request) => (request.body as { operations: unknown[] }).operations);

/** The chart asks for the menu of `n`, with the rows `among` chosen; whether the page took it. */
function ask(n: number, among: number[] = [n]): boolean {
  const event = new CustomEvent('os-gantt-menu', {
    detail: { id: taskId(n), ids: among.map(taskId), x: 40, y: 60 },
    bubbles: true,
    cancelable: true,
  });
  act(() => void document.querySelector('os-gantt')?.dispatchEvent(event));
  return event.defaultPrevented;
}
/** What a reader of the screen hears of them: without the keys at their end. */
const entries = () =>
  screen.getAllByRole('menuitem').map((entry) => {
    const heard = entry.cloneNode(true) as HTMLElement;
    for (const keys of heard.querySelectorAll('[aria-hidden="true"]')) keys.remove();
    return heard.textContent;
  });
const choose = (name: string) => fireEvent.click(screen.getByRole('menuitem', { name }));
const noMenu = () => waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
const press = (name: string, scope: HTMLElement = document.body) =>
  fireEvent.click(within(scope).getByRole('button', { name }));
const plain = (text: string | null | undefined) => (text ?? '').replace(/[\u2009\u202f]/g, ' ');
/** The line that says what was done, and its "Undo". */
const line = async (text: RegExp) => {
  const said = (await screen.findByText(
    (_, each) => each?.getAttribute('role') === 'status' && text.test(plain(each.textContent)),
  )) as HTMLElement;
  const box = within(said.closest('.MuiAlert-root, p') as HTMLElement);
  return {
    text: plain(said.textContent),
    undo: () => fireEvent.click(box.getByRole('button', { name: 'Undo' })),
    /** Its "Undo", if it has one now. */
    button: () => box.queryByRole('button', { name: 'Undo' }),
  };
};
/** Something else changes the plan, and the page hears of it: another tab of the reader's, or somebody else. */
const elsewhere = (api: World, user: string, name: string) => {
  const version = task(api, 3)?.version ?? 0;
  api.server.change(user, `${user} ${name}`, [{ op: 'task.change', id: taskId(3), version, name }]);
  heard(api);
};
const heard = (api: World) => act(() => api.stream.heard(PLAN, { revision: api.server.plan.revision }));
/** Until the page has read what it heard of. */
const read = (api: World) =>
  waitFor(() => {
    const reads = api.requests.filter((request) => request.method === 'GET' && request.path.endsWith('/changes'));
    expect(reads.length).toBeGreaterThan(0);
  }).then(() => act(() => new Promise((resolve) => setTimeout(resolve, 20))));
const task = (api: World, n: number) => api.server.tasks.get(taskId(n));

afterEach(() => vi.restoreAllMocks());

describe('the menu on the chart', () => {
  it('has what can be done with a task, in the plan’s words', async () => {
    const words = { task: 'step', tasks: 'steps', group: 'stage', groups: 'stages' };
    await open({ server: plan({ settings: settingsOut({ words }) }) });
    expect(ask(5)).toBe(true);
    expect(screen.getByRole('menu', { name: 'More for Clean' })).toBeTruthy();
    expect(entries()).toEqual([
      'Edit',
      'Add step below',
      'Add step in it',
      'Copy',
      'Paste below…',
      'Duplicate step',
      'Park',
      'Delete',
    ]);
    fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' });
    await noMenu();
    ask(1);
    expect(entries()).toEqual([
      'Edit',
      'Add step below',
      'Add step in it',
      'Copy',
      'Paste below…',
      'Duplicate stage',
      'Park',
      'Delete',
    ]);
  });

  it('has the focus at once: a key pressed right after the menu key is the menu’s', async () => {
    await open();
    const detail = { id: taskId(5), ids: [taskId(5)], x: 40, y: 60 };
    // As the browser does it, without the test's own waiting for React.
    document
      .querySelector('os-gantt')
      ?.dispatchEvent(new CustomEvent('os-gantt-menu', { detail, bubbles: true, cancelable: true }));
    expect(document.activeElement?.textContent).toBe('Edit');
  });

  it('starts at its first entry again, also when the one before is still fading', async () => {
    await open();
    ask(5);
    fireEvent.keyDown(screen.getByRole('menu'), { key: 'ArrowDown' });
    fireEvent.keyDown(screen.getByRole('menu'), { key: 'ArrowDown' });
    expect(document.activeElement?.textContent).toBe('Add task in it');
    fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' });
    ask(5);
    expect(document.activeElement?.textContent).toBe('Edit');
  });

  it('puts nothing into a milestone', async () => {
    await open();
    ask(4);
    expect(entries()).toEqual([
      'Edit',
      'Add task below',
      'Copy',
      'Paste below…',
      'Duplicate milestone',
      'Park',
      'Delete',
    ]);
  });

  it('leaves the browser’s own for what is no task', async () => {
    await open();
    expect(ask(99)).toBe(false);
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('opens the task, and the dialog of its copy', async () => {
    await open();
    ask(5);
    choose('Edit');
    await noMenu();
    expect(await screen.findByRole('dialog', { name: /Clean/ })).toBeTruthy();
    press('Cancel');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    ask(1);
    choose('Duplicate group');
    expect(await screen.findByRole('dialog', { name: 'Duplicate group' })).toBeTruthy();
  });

  it('adds a task right below it, and the dialog says where', async () => {
    const { api } = await open();
    ask(2);
    choose('Add task below');
    const dialog = await screen.findByRole('dialog', { name: 'Add task' });
    expect(dialog.textContent).toContain('It comes right below “Walls”.');
    fireEvent.change(screen.getByLabelText(/^Name/), { target: { value: 'Roof' } });
    press('Add');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(operations(api)).toEqual([
      [
        {
          op: 'task.add',
          id: expect.any(String),
          name: 'Roof',
          milestone: false,
          unscheduled: false,
          parent_id: taskId(1),
          after_id: taskId(2),
        },
      ],
    ]);
    const added = [...api.server.tasks.values()].find(({ name }) => name === 'Roof')?.id;
    const chart = document.querySelector('os-gantt') as unknown as { focused: string[] };
    await waitFor(() => expect(chart.focused).toEqual([added]));
    // The button over the chart adds at the end, as ever.
    fireEvent.click(screen.getByRole('link', { name: 'Add task' }));
    expect((await screen.findByRole('dialog', { name: 'Add task' })).textContent).not.toContain('It comes');
  });

  it('says that one below a group comes after all that is in it', async () => {
    await open();
    ask(1);
    choose('Add task below');
    expect((await screen.findByRole('dialog')).textContent).toContain('It comes after “Build” and what is in it.');
  });

  describe('when the place for a new one changes while its dialog is open', () => {
    const name = (value: string) => fireEvent.change(screen.getByLabelText(/^Name/), { target: { value } });
    const below = async (api: World) => {
      ask(3);
      choose('Add task below');
      expect((await screen.findByRole('dialog')).textContent).toContain('It comes right below “Paint”.');
      name('Roof');
      return (operation: Record<string, unknown>) =>
        void api.server.change('u-ben', `theirs ${operation.op}`, [operation as never]);
    };
    const added = (api: World) => [...api.server.tasks.values()].find((each) => each.name === 'Roof');

    it('says where it goes once the task above it is gone, and adds it there', async () => {
      const { api } = await open();
      (await below(api))({ op: 'task.delete', id: taskId(3), version: 1 });
      press('Add'); // before the page has heard of it
      const said = await screen.findByText('“Paint” was deleted in the meantime. It now comes at the end of “Build”.');
      expect(said.closest('[role="status"]')).toBeTruthy();
      expect(screen.queryByRole('alert')).toBeNull();
      expect((screen.getByLabelText(/^Name/) as HTMLInputElement).value).toBe('Roof');
      press('Add');
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      expect(added(api)?.parent_id).toBe(taskId(1));
      expect(operations(api).at(-1)).toEqual([expect.not.objectContaining({ after_id: expect.anything() })]);
    });

    it('says it as soon as the page hears, and that it is the end of the plan when the group went too', async () => {
      const { api } = await open();
      (await below(api))({ op: 'task.delete', id: taskId(1), version: 1 });
      heard(api);
      await screen.findByText('“Paint” was deleted in the meantime. It now comes at the end of the plan.');
      press('Add');
      await waitFor(() => expect(added(api)?.parent_id).toBeNull());
      expect(operations(api)).toHaveLength(1);
    });

    it('goes along with the task above it into another group', async () => {
      const { api } = await open();
      (await below(api))({ op: 'task.move', id: taskId(3), version: 1, parent_id: null, after_id: taskId(4) });
      press('Add');
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      expect(operations(api).at(-1)).toEqual([expect.objectContaining({ parent_id: null, after_id: taskId(3) })]);
      expect(added(api)?.parent_id).toBeNull();
    });
  });

  for (const { what, now, why } of [
    {
      what: 'the plan is archived',
      now: { archived: true },
      why: 'This plan was archived in the meantime, so nothing in it can be changed.',
    },
    {
      what: 'the reader may only view it',
      now: { own_role: 'viewer' as const },
      why: 'You can only view this plan now.',
    },
  ]) {
    it(`keeps what was typed for a new one when ${what}`, async () => {
      const { api } = await open();
      ask(5);
      choose('Add task below');
      await screen.findByRole('dialog');
      fireEvent.change(screen.getByLabelText(/^Name/), { target: { value: 'Roof' } });
      Object.assign(api.server.plan, now);
      heard(api);
      await screen.findByText(`${why} What you typed is still here to copy.`);
      const field = screen.getByLabelText(/^Name/) as HTMLInputElement;
      expect([field.value, field.disabled]).toEqual(['Roof', true]);
      expect(screen.queryByRole('button', { name: 'Add' })).toBeNull();
      press('Close', document.querySelector('[role="dialog"] .actions') as HTMLElement);
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    });
  }

  it('opens no dialog for a new one where the reader may not add any', async () => {
    await open({ server: plan({ own_role: 'viewer' }) }, '&task=new');
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('adds one in it, and says what becomes of a plain task then', async () => {
    const { api } = await open();
    ask(1);
    choose('Add task in it');
    expect((await screen.findByRole('dialog')).textContent).toContain('It comes into “Build”, as the last one.');
    press('Cancel');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    ask(5);
    choose('Add task in it');
    const dialog = await screen.findByRole('dialog');
    expect(dialog.textContent).toContain('“Clean” becomes one of the groups then');
    fireEvent.change(screen.getByLabelText(/^Name/), { target: { value: 'Floors' } });
    press('Add');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    const [[operation]] = operations(api) as [[Record<string, unknown>]];
    expect(operation).toMatchObject({ op: 'task.add', name: 'Floors', parent_id: taskId(5) });
    expect('after_id' in operation).toBe(false);
  });

  it('closes when its task is deleted by somebody else', async () => {
    const { api } = await open();
    const before = screen.getByRole('button', { name: 'More for New website' });
    before.focus();
    ask(5);
    api.server.change('u-ben', 'theirs', [{ op: 'task.delete', id: taskId(5), version: 1 }]);
    heard(api);
    await noMenu();
    expect(document.activeElement).toBe(before);
    // It doesn't come back with the task, when they take that back.
    act(() => void api.server.takeBack('u-ben', 'theirs too', 'undo'));
    heard(api);
    await waitFor(() => expect(screen.getByText(/Mar 1 – May 17/)).toBeTruthy());
    await act(() => new Promise((resolve) => setTimeout(resolve, 30)));
    expect(screen.queryByRole('menu')).toBeNull();
  });
});

describe('deleting from it', () => {
  it('deletes a task at once, with an undo', async () => {
    const { api } = await open();
    ask(5);
    choose('Delete');
    const said = await line(/^“Clean” deleted\.$/);
    expect(operations(api)).toEqual([[{ op: 'task.delete', id: taskId(5), version: 1 }]]);
    said.button()?.focus();
    said.undo();
    await waitFor(() => expect(task(api, 5)).toBeTruthy());
    // Said where the sentence was, which has the focus now that its button is gone.
    await waitFor(() => expect(document.activeElement?.textContent).toBe('Undone.'));
  });

  it('asks before a group goes with what is in it', async () => {
    const { api } = await open();
    ask(1);
    choose('Delete');
    expect(screen.getByText('Delete “Build” with everything in it (2 tasks)?')).toBeTruthy();
    expect(operations(api)).toEqual([]);
    choose('Keep it');
    choose('Delete');
    choose('Yes, delete it');
    await line(/^3 tasks deleted\.$/);
    expect(operations(api)).toEqual([[{ op: 'task.delete', id: taskId(1), version: 1 }]]);
  });

  it('doesn’t go over what somebody changed since the menu opened', async () => {
    const { api } = await open();
    ask(5);
    api.server.change('u-ben', 'theirs', [{ op: 'task.change', id: taskId(5), version: 1, name: 'Clean all' }]);
    // The page has it already; whoever opened the menu decided before.
    heard(api);
    await read(api);
    choose('Delete');
    expect((await screen.findByText(/Clean all/, { selector: '[role="alert"]' })).textContent).toBeTruthy();
    expect(task(api, 5)).toBeTruthy();
  });
});

it('tells the server which plan was seen when a group goes: what others put into it since is theirs', async () => {
  const { api } = await open();
  const seen = api.server.plan.revision;
  ask(1);
  elsewhere(api, 'u-ben', 'Painting');
  await read(api);
  choose('Delete');
  choose('Yes, delete it');
  await waitFor(() => expect(operations(api)).toHaveLength(1));
  const sent = api.requests.filter((request) => request.method === 'POST' && request.path.endsWith('/changes'));
  expect(sent.map(({ body }) => (body as { revision: number }).revision)).toEqual([seen]);
});

describe('the “Undo” beside what was done', () => {
  for (const user of ['u-alice', 'u-ben']) {
    it(`goes when ${user} changes the plan after it, and the sentence stays`, async () => {
      const { api } = await open();
      ask(5);
      choose('Park');
      const said = await line(/^Parked “Clean”/);
      const undo = said.button();
      expect(undo).toBeTruthy();
      undo?.focus();
      elsewhere(api, user, 'Painting');
      await waitFor(() => expect(said.button()).toBeNull());
      const sentence = (await line(/^Parked “Clean”\. The plan now ends on/)).text;
      expect(sentence).toBe(said.text);
      // Who was on it is on the sentence, not at the page's top.
      expect(plain(document.activeElement?.textContent)).toBe(sentence);
      expect(task(api, 5)?.parked).toBe(true);
      const bar = screen.getByRole('button', { name: 'Undo' }) as HTMLButtonElement;
      expect(bar.disabled).toBe(false);
    });
  }

  it('leaves the focus where it is when it goes and hasn’t got it', async () => {
    const { api } = await open({}, LIST);
    fireEvent.click(screen.getByRole('button', { name: 'More for Clean' }));
    choose('Park');
    const said = await line(/^Parked “Clean”/);
    elsewhere(api, 'u-ben', 'Painting');
    await waitFor(() => expect(said.button()).toBeNull());
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'More for Clean' }));
  });
});

it('offers no “Undo” beside what was done once the plan is archived, which is no change to take back', async () => {
  const { api } = await open();
  ask(5);
  choose('Park');
  const said = await line(/^Parked “Clean”\./);
  expect(said.button()).toBeTruthy();
  heard(api); // the parking itself
  api.server.plan.archived = true;
  heard(api);
  await screen.findByText('This plan is archived, so its tasks can’t be changed.');
  expect(said.button()).toBeNull();
  expect(screen.getByText(/^Parked “Clean”\./)).toBeTruthy();
});

describe('several chosen rows', () => {
  it('are copied, parked and deleted together, and nothing else is offered', async () => {
    const { api } = await open();
    ask(2, [2, 3, 5]);
    expect(screen.getByRole('menu', { name: '3 tasks chosen' })).toBeTruthy();
    expect(entries()).toEqual(['Copy 3 tasks', 'Park 3 tasks', 'Delete 3 tasks']);
    choose('Park 3 tasks');
    await line(/^3 tasks parked\./);
    expect(operations(api)).toEqual([
      [2, 3, 5].map((n) => ({ op: 'task.change', id: taskId(n), version: 1, parked: true })),
    ]);
  });

  it('park a group once for all that is in it', async () => {
    const { api } = await open();
    ask(1, [1, 2, 5]);
    choose('Park 3 tasks');
    await line(/^3 tasks parked\./);
    expect(operations(api)).toEqual([
      [1, 5].map((n) => ({ op: 'task.change', id: taskId(n), version: 1, parked: true })),
    ]);
  });

  it('bring back a parked group, and not what is parked in it, which comes back with nothing yet', async () => {
    const { api } = await open({ server: plan({}, { Build: { parked: true }, Walls: { parked: true } }) });
    ask(1, [1, 2]);
    expect(entries()).toEqual(['Copy 2 tasks', 'Bring back 1 task', 'Delete 2 tasks']);
    expect(screen.queryByText(/^Parked with/)).toBeNull();
    choose('Bring back 1 task');
    await line(/^Brought back “Build”\./);
    expect(operations(api)).toEqual([[{ op: 'task.change', id: taskId(1), version: 1, parked: false }]]);
  });

  it('offer to bring back the group that they are all parked with', async () => {
    const { api } = await open({ server: plan({}, { Build: { parked: true } }) });
    ask(2, [2, 3]);
    expect(screen.getByText('Parked with “Build”')).toBeTruthy();
    expect(entries()).toEqual(['Copy 2 tasks', 'Bring back “Build”', 'Delete 2 tasks']);
    choose('Bring back “Build”');
    await line(/^Brought back “Build”\./);
    expect(operations(api)).toEqual([[{ op: 'task.change', id: taskId(1), version: 1, parked: false }]]);
  });

  it('offer each group that some of them are parked with', async () => {
    const more = [
      taskOut(6, { name: 'Garden', group: true, parked: true }),
      taskOut(7, { name: 'Lawn', parent_id: taskId(6) }),
    ];
    const server = new PlanServer({}, [{ ...build, parked: true }, walls, clean, ...more]);
    await open({ server });
    ask(2, [2, 5, 7]);
    expect(entries()).toEqual([
      'Copy 3 tasks',
      'Park 1 task',
      'Bring back “Build”',
      'Bring back “Garden”',
      'Delete 3 tasks',
    ]);
    expect(screen.queryByText(/^Parked with/)).toBeNull();
  });

  it('offer the one group too that only some of them are parked with, and don’t say that it is all', async () => {
    await open({ server: plan({}, { Build: { parked: true } }) });
    ask(2, [2, 5]);
    expect(entries()).toEqual(['Copy 2 tasks', 'Park 1 task', 'Bring back “Build”', 'Delete 2 tasks']);
    expect(screen.queryByText(/^Parked with/)).toBeNull();
  });

  it('leave out one that somebody deletes while the menu is open', async () => {
    const { api } = await open();
    ask(2, [2, 5]);
    api.server.change('u-ben', 'theirs', [{ op: 'task.delete', id: taskId(5), version: 1 }]);
    heard(api);
    await waitFor(() => expect(entries()).toEqual(['Copy 1 task', 'Park 1 task', 'Delete 1 task']));
    expect(screen.getByRole('menu', { name: '1 task chosen' })).toBeTruthy();
    choose('Delete 1 task');
    await line(/^“Walls” deleted/);
    expect(operations(api)).toEqual([[{ op: 'task.delete', id: taskId(2), version: 1 }]]);
  });

  it('bring back those that are parked, and park the others', async () => {
    const { api } = await open({ server: plan({}, { Walls: { parked: true } }) });
    ask(2, [2, 5]);
    expect(entries()).toEqual(['Copy 2 tasks', 'Park 1 task', 'Bring back 1 task', 'Delete 2 tasks']);
    choose('Bring back 1 task');
    await line(/^Brought back “Walls”\./);
    expect(operations(api)).toEqual([[{ op: 'task.change', id: taskId(2), version: 1, parked: false }]]);
  });

  it('send a group once for all that is in it, and say what else goes', async () => {
    const { api } = await open();
    ask(1, [1, 2, 5]);
    choose('Delete 3 tasks');
    expect(screen.getByText('1 task that is in them goes too.')).toBeTruthy();
    choose('Yes, delete them');
    await line(/^4 tasks deleted\.$/);
    expect(operations(api)).toEqual([[1, 5].map((n) => ({ op: 'task.delete', id: taskId(n), version: 1 }))]);
  });
});

describe('parking', () => {
  it('doesn’t say what moved the plan when others’ changes came along', async () => {
    const { api } = await open();
    api.server.change('u-ben', 'theirs', [{ op: 'task.change', id: taskId(3), version: 1, name: 'Painting' }]);
    ask(5);
    choose('Park');
    expect((await line(/^Parked/)).text).toBe('Parked “Clean”.');
  });

  it('says what it did to the plan’s end, and takes it back', async () => {
    const { api } = await open();
    ask(5);
    choose('Park');
    const said = await line(/^Parked “Clean”/);
    expect(said.text).toBe('Parked “Clean”. The plan now ends on May 12, 2027, 5 days earlier.');
    expect(operations(api)).toEqual([[{ op: 'task.change', id: taskId(5), version: 1, parked: true }]]);
    said.undo();
    await waitFor(() => expect(task(api, 5)?.parked).toBe(false));
  });

  it('brings back, and says nothing of an end that stays', async () => {
    const server = plan({}, { Clean: { parked: true } });
    server.dates = () => ({});
    await open({ server });
    ask(5);
    choose('Bring back');
    expect((await line(/^Brought back/)).text).toBe('Brought back “Clean”.');
  });

  it('offers below a parked group to bring that one back', async () => {
    const { api } = await open({ server: plan({}, { Build: { parked: true }, Walls: { parked: true } }) });
    ask(2);
    expect(screen.getByText('Parked with “Build”')).toBeTruthy();
    expect(entries()).toEqual([
      'Edit',
      'Add task below',
      'Add task in it',
      'Copy',
      'Paste below…',
      'Duplicate task',
      'Bring back “Build”',
      'Delete',
    ]);
    choose('Bring back “Build”');
    await line(/^Brought back “Build”\. The plan/);
    expect(operations(api)).toEqual([[{ op: 'task.change', id: taskId(1), version: 1, parked: false }]]);
  });

  it('says the start of a plan that is counted back from its end', async () => {
    const server = plan({ direction: 'backward' });
    server.dates = ({ tasks }) => ({
      start: [...tasks.values()].some((each) => each.parked) ? '2027-03-04' : '2027-03-01',
      end: '2027-05-18',
      last_day: '2027-05-17',
    });
    await open({ server });
    ask(5);
    choose('Park');
    expect((await line(/^Parked/)).text).toBe('Parked “Clean”. The plan now starts on Mar 4, 2027, 3 days later.');
  });

  it('says so of a plan that has no dates then', async () => {
    const server = plan();
    server.dates = ({ tasks }) =>
      [...tasks.values()].some((each) => each.parked)
        ? { start: null, end: null, last_day: null }
        : { start: '2027-03-01', end: '2027-03-02', last_day: '2027-03-01' };
    await open({ server });
    ask(5);
    choose('Park');
    expect((await line(/^Parked/)).text).toBe('Parked “Clean”. The plan has no dates now.');
  });

  it('says it too when the box in the task’s dialog did it', async () => {
    await open({}, LIST);
    press('Clean');
    await screen.findByRole('dialog');
    fireEvent.click(screen.getByRole('checkbox', { name: /^Parked/ }));
    press('Save');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect((await line(/^Parked/)).text).toBe('Parked “Clean”. The plan now ends on May 12, 2027, 5 days earlier.');
  });

  it('says it once the connection is back, when there was none', async () => {
    const { api } = await open();
    let lost = true;
    api.route(CHANGES, (request) => {
      if (lost) throw new TypeError('Failed to fetch');
      const { id, operations: sent } = request.body as { id: string; operations: never[] };
      return json(api.server.change('u-alice', id, sent));
    });
    ask(5);
    choose('Park');
    await screen.findByText(/No connection\. Your change is saved/);
    lost = false;
    act(() => void window.dispatchEvent(new Event('online')));
    await line(/^Parked “Clean”/);
  });

  it('says it in German', async () => {
    await open({ language: 'de' });
    ask(5);
    expect(entries()).toEqual([
      'Bearbeiten',
      'Aufgabe darunter hinzufügen',
      'Aufgabe darin hinzufügen',
      'Kopieren',
      'Darunter einfügen …',
      'Aufgabe duplizieren',
      'Zurückstellen',
      'Löschen',
    ]);
    choose('Zurückstellen');
    const said = await line(/zurückgestellt/);
    expect(said.text).toBe('„Clean“ zurückgestellt. Der Plan endet jetzt am 12.05.2027, 5 Tage früher.');
  });
});

describe('in the list', () => {
  it('each row has a button for it, which has the focus again when it closes', async () => {
    await open({}, LIST);
    const button = screen.getByRole('button', { name: 'More for Clean' });
    fireEvent.click(button);
    expect(entries()).toEqual([
      'Edit',
      'Add task below',
      'Add task in it',
      'Copy',
      'Paste below…',
      'Duplicate task',
      'Park',
      'Delete',
    ]);
    fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' });
    await noMenu();
    expect(document.activeElement).toBe(button);
    fireEvent.click(button);
    choose('Park');
    await line(/^Parked/);
    expect(document.activeElement).toBe(button);
  });

  it('comes with the right button too', async () => {
    await open({}, LIST);
    const row = document.querySelector(`tr[data-row="${taskId(5)}"] td`) as Element;
    expect(fireEvent.contextMenu(row)).toBe(false); // the browser's own stays away
    expect(screen.getByRole('menu', { name: 'More for Clean' })).toBeTruthy();
  });

  it('moves to the row that is pressed with the right button beside it', async () => {
    await open({}, LIST);
    const cell = (n: number) => document.querySelector(`tr[data-row="${taskId(n)}"] td`) as Element;
    fireEvent.contextMenu(cell(5));
    const layer = screen.getByRole('menu').closest('.MuiModal-root') as HTMLElement;
    const under = vi.fn(() => cell(3));
    Object.assign(document, { elementFromPoint: under });
    try {
      expect(fireEvent.contextMenu(layer.firstElementChild as Element, { clientX: 30, clientY: 70 })).toBe(false);
    } finally {
      Object.assign(document, { elementFromPoint: undefined });
    }
    expect(under).toHaveBeenCalledWith(30, 70);
    expect(await screen.findByRole('menu', { name: 'More for Paint' })).toBeTruthy();
    // On the menu itself it does nothing.
    fireEvent.contextMenu(screen.getByRole('menuitem', { name: 'Edit' }));
    expect(screen.getByRole('menu', { name: 'More for Paint' })).toBeTruthy();
  });

  describe('with text selected', () => {
    /** Presses the right button on `target`; whether the browser's own menu comes. `before`: what the press does. */
    const own = (target: Element, before = () => undefined as unknown) => {
      fireEvent.pointerDown(target, { button: 2, pointerType: 'mouse' });
      before();
      return fireEvent.contextMenu(target);
    };
    const select = (node: Element) => window.getSelection()?.selectAllChildren(node);
    afterEach(() => window.getSelection()?.removeAllRanges());

    it('leaves the browser’s menu, whose “Copy” is for it, and comes on every other row', async () => {
      await open({}, LIST);
      const cell = (n: number) => document.querySelector(`tr[data-row="${taskId(n)}"] td`) as Element;
      select(cell(5));
      expect(own(cell(5).querySelector('button, a') ?? cell(5))).toBe(true);
      expect(screen.queryByRole('menu')).toBeNull();
      expect(own(cell(3))).toBe(false);
      expect(screen.getByRole('menu', { name: 'More for Paint' })).toBeTruthy();
    });

    it('comes with the menu key after the browser’s was there for a text', async () => {
      await open({}, LIST);
      const cell = document.querySelector(`tr[data-row="${taskId(5)}"] td`) as Element;
      select(cell);
      expect(own(cell)).toBe(true);
      // A key presses no pointer: only the request comes.
      expect(fireEvent.contextMenu(screen.getByRole('button', { name: 'More for Clean' }))).toBe(false);
      expect(screen.getByRole('menu', { name: 'More for Clean' })).toBeTruthy();
    });

    it('comes where the press itself selects the word under it, as on a Mac', async () => {
      await open({}, LIST);
      const cell = document.querySelector(`tr[data-row="${taskId(5)}"] td`) as Element;
      expect(own(cell, () => select(cell))).toBe(false);
      expect(screen.getByRole('menu', { name: 'More for Clean' })).toBeTruthy();
    });
  });

  it('gives the focus to the next row when its own has gone', async () => {
    await open({}, LIST);
    const next = screen.getByRole('button', { name: 'More for Clean' });
    fireEvent.click(screen.getByRole('button', { name: 'More for Opening' }));
    choose('Delete');
    await line(/^“Opening” deleted/);
    await waitFor(() => expect(next.closest('tr')?.contains(document.activeElement)).toBe(true));
  });

  for (const { what, gone, to } of [
    { what: 'the row after a group and all that is in it', gone: 'Build', to: 'More for Opening' },
    { what: 'the row before, when nothing follows', gone: 'Clean', to: 'More for Opening' },
  ]) {
    it(`gives the focus to ${what}`, async () => {
      await open({}, LIST);
      const next = screen.getByRole('button', { name: to });
      fireEvent.click(screen.getByRole('button', { name: `More for ${gone}` }));
      choose('Delete');
      if (gone === 'Build') choose('Yes, delete it');
      await line(/deleted/);
      await waitFor(() => expect(next.closest('tr')?.contains(document.activeElement)).toBe(true));
    });
  }

  it('gives the focus to the sentence’s “Undo” when no row is left', async () => {
    await open({ server: new PlanServer({}, [build, walls]) }, LIST);
    fireEvent.click(screen.getByRole('button', { name: 'More for Build' }));
    choose('Delete');
    choose('Yes, delete it');
    const said = await line(/^2 tasks deleted/);
    await waitFor(() => expect(said.button()).toBe(document.activeElement));
  });

  it('isn’t there in the history', async () => {
    await open({}, '&view=history');
    expect(screen.queryByRole('button', { name: 'More for Clean' })).toBeNull();
  });
});

describe('how many are parked', () => {
  const parked = { Build: { parked: true }, Clean: { parked: true } };

  it('is said beside the plan’s dates', async () => {
    await open({ server: plan({}, parked) });
    expect(screen.getByRole('button', { name: '3 tasks parked' })).toBeTruthy(); // the group's two and the other one
  });

  it('stands before the button for what has no room, which would read as “+1 · 3 tasks”', async () => {
    // No room at all: every fact but the first is behind the button.
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(100);
    vi.spyOn(Range.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 500, 20));
    await open({ server: plan({ progress: 40 }, parked) });
    const facts = (await screen.findByRole('button', { name: '3 tasks parked' })).closest('span')?.parentElement;
    await waitFor(() => expect(facts?.textContent).toMatch(/ · 3 tasks parked\+\d$/));
  });

  it('isn’t said where there are none; a viewer sees it too', async () => {
    const none = await open();
    expect(screen.queryByRole('button', { name: /parked/ })).toBeNull();
    none.unmount();
    await open({ server: plan({ own_role: 'viewer' }, { Clean: { parked: true } }) });
    expect(screen.getByRole('button', { name: '1 task parked' })).toBeTruthy();
  });

  it('is there on a phone', async () => {
    vi.spyOn(window, 'matchMedia').mockImplementation(mediaOf((query) => query === NARROW_QUERY));
    await open({ server: plan({}, parked) });
    expect(screen.getByRole('button', { name: '3 tasks parked' })).toBeTruthy();
  });
});
