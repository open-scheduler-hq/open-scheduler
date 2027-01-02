/**
 * The menu of a plan's row where a view hides, sorts or groups rows (M12 spec §5.1): nobody deletes, parks or brings
 * back what they don't see without being told, a heading has no menu, and "2 tasks parked" filters the plan by them.
 * And what the menu has of the clipboard: to copy, for everybody, and to paste below a task.
 */
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NARROW_QUERY } from '../src/shell/narrow';
import { type Carried, copy } from './clipboard';
import { chosen, mouse } from './controls';
import { json } from './fake-api';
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
import { mediaOf } from './pointer';
import { renderApp } from './render';

vi.mock('@open-scheduler/elements/gantt', async () => (await import('./gantt-element')).define());

const ONE = '/api/v1/plugins/products/gantt/plans/{plan_id}';
const OWN = 'application/vnd.open-scheduler.gantt+json';

/** Groups "House" (Roof, Walls) and "Garden" (Path), and "Paint" beside them; `parked`: those of them that are. */
const server = (plan: ConstructorParameters<typeof PlanServer>[0] = {}, parked: readonly number[] = []) =>
  new PlanServer(
    { settings: settingsOut({ statuses: STATUSES }), ...plan },
    [
      taskOut(1, { name: 'House' }),
      taskOut(2, { name: 'Roof', parent_id: taskId(1), status: 'doing' }),
      taskOut(3, { name: 'Walls', parent_id: taskId(1), status: 'todo' }),
      taskOut(4, { name: 'Garden' }),
      taskOut(5, { name: 'Path', parent_id: taskId(4), status: 'todo' }),
      taskOut(6, { name: 'Paint', status: 'done' }),
    ].map((task, n) => ({ ...task, parked: parked.includes(n + 1) })),
  );

/** A view that is chosen as soon as it is read. */
const views = [
  viewOut(1, { name: 'Roofs', settings: { filter: { text: 'roof', match: 'all', conditions: [] } } }),
  viewOut(2, { name: 'By name', settings: { sort: [{ key: 'name', down: false }] } }),
  viewOut(3, { name: 'By status', settings: { groupBy: 'status' } }),
];

async function open(options: GanttWorld & { view?: string } = {}, query = '') {
  const { view, ...world } = options;
  mouse();
  const plans = world.server ?? server();
  const api = ganttWorld({ views, ...world, server: plans });
  const page = renderApp(`/o/a/gantt?plan=${PLAN}${query}`, api, { strict: true });
  await screen.findByRole('heading', { level: 1, name: 'New website' });
  await waitFor(() => expect(document.querySelector('[aria-busy="true"]')).toBeNull());
  if (query === '' && !matchMedia(NARROW_QUERY).matches) await charted();
  if (view) {
    fireEvent.click(screen.getByRole('button', { name: /^(View|Ansicht): / }));
    fireEvent.click(within(await screen.findByRole('menu')).getByRole('menuitemradio', { name: new RegExp(view) }));
    await noMenu();
  }
  return { api, plans, ...page };
}
const LIST = '&view=list';

type World = ReturnType<typeof ganttWorld>;
const operations = (api: World) =>
  api.requests
    .filter((request) => request.method === 'POST' && request.path.endsWith('/changes'))
    .map((request) => (request.body as { operations: unknown[] }).operations);

/** The chart asks for the menu of `id`, with the rows `among` chosen; whether the page took it. */
function askFor(id: string, among: readonly string[] = [id]): boolean {
  const detail = { id, ids: among, x: 40, y: 60 };
  const event = new CustomEvent('os-gantt-menu', { detail, bubbles: true, cancelable: true });
  act(() => void chart().dispatchEvent(event));
  return event.defaultPrevented;
}
const ask = (n: number, among: number[] = [n]) => askFor(taskId(n), among.map(taskId));
const fire = (name: string, detail: object) =>
  act(() => void chart().dispatchEvent(new CustomEvent(name, { detail: { ...detail, done: () => undefined } })));
/** What a reader of the screen hears of them: without the keys at their end. */
const entries = () =>
  screen.getAllByRole('menuitem').map((entry) => {
    const heard = entry.cloneNode(true) as HTMLElement;
    for (const keys of heard.querySelectorAll('[aria-hidden="true"]')) keys.remove();
    return heard.textContent;
  });
const choose = (name: string) => fireEvent.click(screen.getByRole('menuitem', { name }));
const noMenu = () => waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
const closed = () => waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
const press = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }));
const names = () => chart().tasks.map(({ name }) => name);
const rows = () => [...document.querySelectorAll<HTMLElement>('main tr[data-row]')].map((row) => row.dataset.row);
/** The sentence that says what was done, as a whole. */
const said = (text: string) => screen.findByText(text, { selector: '[role="status"], [role="status"] *' });
const sentences = () =>
  [...document.querySelectorAll('main [role="status"]')].map((each) => each.textContent).filter(Boolean);

/** The browser's `execCommand`, which fires its `copy` where the focus is. */
function clipboard() {
  const carried: (Carried | null)[] = [];
  document.execCommand = vi.fn(() => {
    carried.push(copy());
    return true;
  });
  return { own: () => JSON.parse(carried.at(-1)?.[OWN] ?? '{}') as { tasks: { name: string }[] } };
}

beforeEach(() => localStorage.clear());
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('“2 tasks parked”', () => {
  const PARKED = '2 tasks parked';

  it('filters the chart by them, and the focus is on “Filter”, as after the filter itself', async () => {
    await open({ server: server({}, [4, 6]) });
    press(PARKED);
    await waitFor(() => expect(names()).toEqual(['Garden', 'Path', 'Paint']));
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Filter (1)' }));
    press('Filter (1)');
    const panel = within(await screen.findByRole('dialog', { name: 'Filter' }));
    expect(chosen(panel.getByRole('combobox', { name: 'Column' }))).toBe('Parked');
    expect(chosen(panel.getByRole('combobox', { name: 'Value' }))).toBe('Yes');
  });

  it('filters the list alike, and stays there', async () => {
    const { location } = await open({ server: server({}, [4, 6]) }, LIST);
    press(PARKED);
    await waitFor(() => expect(rows()).toEqual([4, 5, 6].map(taskId)));
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Filter (1)' }));
    expect(location()).toContain('view=list');
  });

  it('takes the place of another filter, and leaves the order and the columns', async () => {
    await open({ server: server({}, [4, 6]), view: 'By name' });
    press('Filter');
    fireEvent.change(await screen.findByRole('searchbox'), { target: { value: 'roof' } });
    await screen.findByRole('button', { name: 'Filter (1)' });
    fireEvent.pointerDown(document.body);
    await closed();
    press(PARKED);
    await waitFor(() => expect(names()).toEqual(['Garden', 'Path', 'Paint']));
    press('Show all tasks');
    await waitFor(() => expect(names()[0]).toBe('House'));
  });

  it('leads from the history to them', async () => {
    const { location } = await open({ server: server({}, [4, 6]) }, '&view=history');
    press(PARKED);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Filter (1)' })).toBe(document.activeElement));
    expect(location()).not.toContain('view=');
    await waitFor(() => expect(names()).toEqual(['Garden', 'Path', 'Paint']));
  });

  it('does on a phone what it does elsewhere', async () => {
    vi.stubGlobal(
      'matchMedia',
      mediaOf((query) => query === NARROW_QUERY),
    );
    await open({ server: server({}, [4, 6]) });
    press(PARKED);
    await waitFor(() => expect(rows()).toEqual([4, 5, 6].map(taskId)));
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Filter (1)' }));
  });
});

describe('a heading', () => {
  it('has no menu on the chart, nor is it one of the chosen rows', async () => {
    await open({ view: 'By status' });
    await waitFor(() => expect(names()[0]).toBe('To do (2)'));
    const heading = chart().tasks[0]?.id ?? '';
    expect(askFor(heading)).toBe(false);
    expect(screen.queryByRole('menu')).toBeNull();
    expect(askFor(taskId(3), [heading, taskId(3)])).toBe(true);
    expect(screen.getByRole('menu', { name: 'More for Walls' })).toBeTruthy();
  });

  it('has neither a button nor a menu in the list, whose tasks have both', async () => {
    await open({ view: 'By status' }, LIST);
    const heading = (await screen.findByRole('button', { name: 'To do (2)' })).closest('tr') as HTMLElement;
    expect(within(heading).getAllByRole('button')).toHaveLength(1);
    expect(fireEvent.contextMenu(heading.firstElementChild as Element)).toBe(true); // the browser's own comes
    expect(screen.queryByRole('menu')).toBeNull();
    press('More for Walls');
    expect(screen.getByRole('menu', { name: 'More for Walls' })).toBeTruthy();
  });
});

describe('what a filter hides', () => {
  const HIDDEN = '1 of them isn’t shown at the moment.';

  it('is counted before and after a group is deleted from its menu', async () => {
    const { api } = await open({ view: 'Roofs' });
    ask(1);
    choose('Delete');
    expect(screen.getByText(`Delete “House” with everything in it (2 tasks)? ${HIDDEN}`)).toBeTruthy();
    choose('Yes, delete it');
    await said('3 tasks deleted. 1 of them wasn’t shown.');
    expect(operations(api)).toEqual([[{ op: 'task.delete', id: taskId(1), version: 1 }]]);
  });

  it('is counted when several are deleted', async () => {
    await open({ view: 'Roofs' });
    ask(1, [1, 2]);
    choose('Delete 2 tasks');
    expect(screen.getByText(`1 task that is in them goes too. ${HIDDEN}`)).toBeTruthy();
    choose('Yes, delete them');
    await said('3 tasks deleted. 1 of them wasn’t shown.');
  });

  it('is said after the Delete key and after the task’s dialog too', async () => {
    await open({ view: 'Roofs' });
    fire('os-gantt-delete', { ids: [taskId(1)] });
    const question = await screen.findByRole('dialog', { name: 'Delete' });
    fireEvent.click(within(question).getByRole('button', { name: /^Yes/ }));
    await said('3 tasks deleted. 1 of them wasn’t shown.');
    fireEvent.click(screen.getAllByRole('button', { name: 'Undo' }).at(-1) as HTMLElement);
    await said('Undone.');
    await closed();
    fire('os-gantt-open', { id: taskId(1) });
    const dialog = within(await screen.findByRole('dialog', { name: /House/ }));
    fireEvent.click(dialog.getByRole('button', { name: /^Delete/ }));
    fireEvent.click(dialog.getByRole('button', { name: 'Delete' }));
    await said('3 tasks deleted. 1 of them wasn’t shown.');
  });

  it('is asked about before a group is parked and brought back, and said after', async () => {
    const { api } = await open({ view: 'Roofs' });
    ask(1);
    choose('Park');
    expect(screen.getByText(`Park “House” with everything in it (2 tasks)? ${HIDDEN}`)).toBeTruthy();
    expect(operations(api)).toEqual([]);
    choose('Yes, park');
    await said(`Parked “House” with everything in it (2 tasks). ${HIDDEN}`);
    ask(1);
    choose('Bring back');
    expect(screen.getByText(`Bring back “House” with everything in it (2 tasks)? ${HIDDEN}`)).toBeTruthy();
    choose('Yes, bring back');
    await said(`Brought back “House” with everything in it (2 tasks). ${HIDDEN}`);
    expect(operations(api).flat()).toEqual([
      { op: 'task.change', id: taskId(1), version: 1, parked: true },
      { op: 'task.change', id: taskId(1), version: 2, parked: false },
    ]);
  });

  it('is counted with the group of a task that is parked with it, and with several', async () => {
    await open({ view: 'Roofs', server: server({}, [1]) });
    ask(2);
    choose('Bring back “House”');
    expect(screen.getByText(`Bring back “House” with everything in it (2 tasks)? ${HIDDEN}`)).toBeTruthy();
    choose('Yes, bring back');
    await said(`Brought back “House” with everything in it (2 tasks). ${HIDDEN}`);
    ask(1, [1, 2]);
    choose('Park 2 tasks');
    expect(screen.getByText(`1 task that is in them is parked too. ${HIDDEN}`)).toBeTruthy();
    choose('Yes, park');
    await said(`3 tasks parked. ${HIDDEN}`);
    ask(1, [1, 4]);
    choose('Bring back 1 task');
    expect(screen.getByText(`Bring back “House” with everything in it (2 tasks)? ${HIDDEN}`)).toBeTruthy();
  });

  it('asks nothing where all of it has a row', async () => {
    const { api } = await open({ view: 'By name' });
    ask(1);
    choose('Park');
    await said('Parked “House”.');
    expect(operations(api)).toHaveLength(1);
  });

  it('is said too of what parking moved through its links', async () => {
    const plans = server();
    await open({
      server: plans,
      view: 'Roofs',
      more: {
        // The fake server moves nothing by links: here Path and Paint stand after Roof.
        [`POST ${ONE}/changes`]: ({ body }) => {
          const { id, operations: asked } = body as { id: string; operations: Parameters<PlanServer['change']>[2] };
          const answer = plans.change('u-alice', id, asked);
          const moved = [5, 6].flatMap((n) => plans.tasks.get(taskId(n)) ?? []);
          for (const task of moved) Object.assign(task, { start: '2027-04-05', end: '2027-04-08' });
          answer.tasks = [...answer.tasks.filter(({ id: of }) => !moved.some((task) => task.id === of)), ...moved];
          return json(structuredClone(answer));
        },
      },
    });
    ask(2);
    choose('Park');
    await said('Parked “Roof”. That also changed 2 tasks that aren’t shown at the moment.');
  });

  it('says where a new one comes in a plan that is sorted, and that it has no row in one that is filtered', async () => {
    const { api } = await open({ view: 'By name' });
    ask(3);
    choose('Add task below');
    expect((await screen.findByRole('dialog')).textContent).toContain(
      'In the plan’s own order it comes right below “Walls”.',
    );
    press('Cancel');
    await closed();
    fireEvent.click(screen.getByRole('button', { name: /^View: / }));
    fireEvent.click(within(await screen.findByRole('menu')).getByRole('menuitemradio', { name: /Roofs/ }));
    await noMenu();
    ask(2);
    choose('Add task below');
    await screen.findByRole('dialog');
    fireEvent.change(screen.getByLabelText(/^Name/), { target: { value: 'Chimney' } });
    press('Add');
    await closed();
    const notice = await screen.findByText('“Chimney” is in the plan, but not shown with this filter.');
    expect(operations(api)).toEqual([[expect.objectContaining({ parent_id: taskId(1), after_id: taskId(2) })]]);
    // The chart has no row to give the focus to.
    await waitFor(() => expect(document.activeElement?.contains(notice)).toBe(true));
    expect(document.activeElement).not.toBe(document.body);
  });
});

describe('the clipboard in the menu', () => {
  const EVERY = [
    'Edit',
    'Add task below',
    'Add task in it',
    'Copy',
    'Paste below…',
    'Duplicate task',
    'Park',
    'Delete',
  ];

  it('copies the task, a group with what is in it, and says so', async () => {
    const taken = clipboard();
    await open();
    ask(6);
    expect(entries()).toEqual(EVERY);
    choose('Copy');
    await said('Copied “Paint”.');
    expect(taken.own().tasks.map(({ name }) => name)).toEqual(['Paint']);
    ask(1);
    choose('Copy');
    await said('Copied 3 tasks.');
    expect(taken.own().tasks.map(({ name }) => name)).toEqual(['House', 'Roof', 'Walls']);
  });

  it('copies all that are chosen', async () => {
    const taken = clipboard();
    await open();
    ask(6, [6, 3, 5]);
    expect(entries()).toEqual(['Copy 3 tasks', 'Park 3 tasks', 'Delete 3 tasks']);
    choose('Copy 3 tasks');
    await said('Copied 3 tasks.');
    expect(taken.own().tasks.map(({ name }) => name)).toEqual(['Walls', 'Path', 'Paint']);
  });

  it('pastes below the task through the dialog’s field', async () => {
    const { api } = await open();
    ask(3);
    choose('Paste below…');
    fireEvent.change(await screen.findByRole('textbox', { name: 'Copied rows' }), { target: { value: 'Cellar' } });
    expect(chosen(screen.getByRole('combobox', { name: 'Where' }))).toBe('After “Walls”');
    press('Add 1 task');
    await said('Added “Cellar”.');
    expect(operations(api)).toEqual([[expect.objectContaining({ parent_id: taskId(1), after_id: taskId(3) })]]);
    expect(screen.getAllByRole('button', { name: 'Undo' })).toHaveLength(2); // the bar's, and the one beside it
  });

  for (const { who, plan } of [
    { who: 'a viewer', plan: { own_role: 'viewer' as const } },
    { who: 'everybody in an archived plan', plan: { archived: true } },
  ]) {
    it(`lets ${who} copy, and nothing else`, async () => {
      const taken = clipboard();
      const first = await open({ server: server(plan) });
      expect(ask(6)).toBe(true);
      expect(entries()).toEqual(['Copy']);
      choose('Copy');
      await said('Copied “Paint”.');
      expect(taken.own().tasks).toHaveLength(1);
      ask(6, [5, 6]);
      expect(entries()).toEqual(['Copy 2 tasks']);
      first.unmount();
      await open({ server: server(plan) }, LIST);
      press('More for Paint');
      expect(entries()).toEqual(['Copy']);
      fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' });
      await noMenu();
      // Marked text keeps the browser's menu.
      const cell = document.querySelector(`tr[data-row="${taskId(6)}"] td`) as Element;
      window.getSelection()?.selectAllChildren(cell);
      fireEvent.pointerDown(cell, { button: 2, pointerType: 'mouse' });
      expect(fireEvent.contextMenu(cell)).toBe(true);
      expect(screen.queryByRole('menu')).toBeNull();
      window.getSelection()?.removeAllRanges();
    });
  }

  for (const { on, platform, language, keys } of [
    { on: 'Windows', platform: 'Win32', language: 'en' as const, keys: ['Ctrl+C', 'Ctrl+V'] },
    { on: 'a Mac', platform: 'MacIntel', language: 'en' as const, keys: ['⌘C', '⌘V'] },
    { on: 'a German keyboard', platform: 'Linux x86_64', language: 'de' as const, keys: ['Strg+C', 'Strg+V'] },
  ]) {
    it(`says the keys of ${on} beside them`, async () => {
      vi.spyOn(navigator, 'platform', 'get').mockReturnValue(platform);
      await open({ language });
      ask(6);
      const shown = screen.getAllByRole('menuitem').flatMap((entry) => {
        const at = entry.querySelector('[aria-hidden="true"]');
        return at ? [[at.textContent, entry.getAttribute('aria-keyshortcuts')]] : [];
      });
      const held = platform === 'MacIntel' ? 'Meta' : 'Control';
      expect(shown).toEqual([
        [keys[0], `${held}+C`],
        [keys[1], `${held}+V`],
      ]);
    });
  }

  it('has other words for a second task like the first', async () => {
    await open({ language: 'de' });
    ask(6);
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
    choose('Aufgabe duplizieren');
    const dialog = within(await screen.findByRole('dialog', { name: 'Aufgabe duplizieren' }));
    fireEvent.click(dialog.getByRole('button', { name: 'Duplizieren' }));
    await said('„Paint“ dupliziert als „Paint (Kopie)“.');
  });
});

it('says one sentence at a time: what was done last', async () => {
  clipboard();
  await open();
  ask(6);
  choose('Park');
  await said('Parked “Paint”.');
  ask(3);
  choose('Copy');
  await said('Copied “Walls”.');
  expect(sentences()).toEqual(['Copied “Walls”.']);
  ask(3);
  choose('Duplicate task');
  fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Duplicate' }));
  await said('“Walls” duplicated as “Walls (copy)”.');
  expect(sentences()).toEqual(['“Walls” duplicated as “Walls (copy)”.']);
  ask(3);
  choose('Park');
  await said('Parked “Walls”.');
  expect(sentences()).toEqual(['Parked “Walls”.']);
});
