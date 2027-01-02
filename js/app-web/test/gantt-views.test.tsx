/**
 * A plan's page with its views (M12 spec §5.1): the menu and the dialogs that save one, the filter, sorting, grouping
 * and colors on the chart and in the list, what the browser keeps, and that nobody loses what a filter hides.
 */

import type { GanttChanges, GanttTask } from '@open-scheduler/elements/gantt';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ViewSettings } from '../src/products/gantt/rows';
import { NARROW_QUERY } from '../src/shell/narrow';
import { choose, mouse } from './controls';
import { json, refused } from './fake-api';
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
import { mediaOf, windowOf } from './pointer';
import { renderApp } from './render';

const ONE = '/api/v1/plugins/products/gantt/plans/{plan_id}';
const RISK = {
  key: 'risk',
  label: 'Risk',
  type: 'select',
  options: [
    { value: 'low', label: 'Low' },
    { value: 'high', label: 'High' },
  ],
};

/** Groups "House" (Roof, Walls) and "Garden" (Path), and "Paint" beside them. */
const server = (plan: ConstructorParameters<typeof PlanServer>[0] = {}) =>
  new PlanServer({ settings: settingsOut({ statuses: STATUSES, fields: [RISK] }), ...plan }, [
    taskOut(1, { name: 'House' }),
    taskOut(2, { name: 'Roof', parent_id: taskId(1), status: 'doing', fields: { risk: 'high' } }),
    taskOut(3, { name: 'Walls', parent_id: taskId(1), status: 'todo' }),
    taskOut(4, { name: 'Garden' }),
    taskOut(5, { name: 'Path', parent_id: taskId(4), status: 'todo' }),
    taskOut(6, { name: 'Paint', status: 'done', fields: { risk: 'low' } }),
  ]);

type Chart = HTMLElement & { tasks: GanttTask[]; columns: { key: string; width: number }[]; words?: unknown };

/** The element as far as the page sees it: it has the tasks it was given, with what was changed since, in their order. */
vi.mock('@open-scheduler/elements/gantt', () => {
  class Element extends HTMLElement {
    #tasks = new Map<string, GanttTask>();
    constructor() {
      super();
      // Given before the element was defined: an own property, which would hide the one below.
      const { tasks } = this;
      if (!Object.hasOwn(this, 'tasks')) return;
      delete (this as { tasks?: unknown }).tasks;
      this.tasks = tasks;
    }
    set tasks(tasks: readonly GanttTask[]) {
      this.#tasks = new Map(tasks.map((task) => [task.id, task]));
    }
    get tasks(): GanttTask[] {
      const all = [...this.#tasks.values()].sort((a, b) => (a.position ?? 0) - (b.position ?? 0));
      const under = (parent: string | null): GanttTask[] =>
        all.filter(({ parentId }) => parentId === parent).flatMap((task) => [task, ...under(task.id)]);
      return under(null);
    }
    apply({ tasks = [], deletedTasks = [] }: GanttChanges) {
      for (const id of deletedTasks) this.#tasks.delete(id);
      for (const task of tasks) this.#tasks.set(task.id, task);
    }
  }
  if (!customElements.get('os-gantt')) customElements.define('os-gantt', Element);
  return {};
});

const chart = () => document.querySelector('os-gantt') as unknown as Chart;
const names = () => chart().tasks.map(({ name }) => name);
const button = (name: string | RegExp) => screen.getByRole('button', { name });
const press = (name: string | RegExp) => fireEvent.click(button(name));
const dialogIs = (name: string) => screen.findByRole('dialog', { name });
const closed = () => waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
const text = (sentence: string | RegExp) => screen.findByText(sentence);

const filter = (words: string): ViewSettings['filter'] => ({ text: words, match: 'all', conditions: [] });
const column = (key: string) => ({ key }) as ViewSettings['columns'][number];

async function open(options: GanttWorld = {}, query = '') {
  mouse();
  const plans = options.server ?? server();
  const api = ganttWorld({ ...options, server: plans });
  const view = renderApp(`/o/a/gantt?plan=${PLAN}${query}`, api, { strict: true });
  await screen.findByRole('heading', { level: 1, name: 'New website' });
  await waitFor(() => expect(document.querySelector('[aria-busy="true"]')).toBeNull());
  // The element is loaded with the chart: until it is, nobody hears what it says.
  if (!matchMedia(NARROW_QUERY).matches) {
    await waitFor(() => expect(chart()?.tasks?.length).toBeGreaterThan(0));
    await waitFor(() => expect(typeof (chart() as unknown as { apply?: unknown }).apply).toBe('function'));
  }
  return { api, plans, ...view };
}

async function menu() {
  press(/^View: /);
  return screen.findByRole('menu');
}
const radios = (open: HTMLElement) =>
  within(open)
    .getAllByRole('menuitemradio')
    .map((each) => `${each.textContent}${each.getAttribute('aria-checked') === 'true' ? ' ✓' : ''}`);
async function pick(name: string | RegExp, role = 'menuitem') {
  fireEvent.click(within(await menu()).getByRole(role, { name }));
  await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
}
const view = (name: string) => pick(new RegExp(`^${name}`), 'menuitemradio');

/** Opens the filter and searches in the names. */
async function search(words: string) {
  press(/^Filter/);
  fireEvent.change(await screen.findByRole('searchbox', { name: 'Search in the names' }), { target: { value: words } });
  await screen.findByRole('button', { name: 'Filter (1)' });
}
/** Presses elsewhere in the page, as on the way to another button. */
async function leave() {
  fireEvent.pointerDown(document.body);
  await closed();
}

const sent = (api: ReturnType<typeof ganttWorld>, method: string, end: RegExp) =>
  api.requests.filter((request) => request.method === method && end.test(request.path));

beforeEach(() => localStorage.clear());
afterEach(() => vi.unstubAllGlobals());

describe('a plan’s views', () => {
  const views = () => [
    viewOut(1, {
      name: 'Costs',
      settings: { filter: filter('pa'), columns: [column('number'), column('name'), column('end')] },
    }),
    viewOut(2, { name: 'For the client', shared: true, mine: false, settings: { groupBy: 'status' } }),
  ];

  it('are in the menu behind the whole plan, one’s own before the shared ones', async () => {
    await open({ views: views() });
    const open_ = await menu();
    expect(radios(open_)).toEqual(['All tasks ✓', 'Costs', 'For the clientshared']);
    // The plan as it is can't be changed, renamed or deleted.
    expect(
      within(open_)
        .getAllByRole('menuitem')
        .map((each) => each.textContent),
    ).toEqual(['Save as…', 'Columns…', 'Sorting and grouping…', 'Color by…']);
  });

  it('show what they say once chosen, with their name where the bar has room', async () => {
    await open({ views: views() });
    await view('Costs');
    await waitFor(() => expect(names()).toEqual(['Garden', 'Path', 'Paint']));
    expect(chart().columns.map(({ key }) => key)).toEqual(['number', 'name', 'end']);
    expect(chart().tasks.map(({ number, dimmed }) => [number, dimmed ?? false])).toEqual([
      ['2', true],
      ['2.1', false],
      ['3', false],
    ]);
    expect(button('View: Costs').textContent).toBe('View');
  });

  it('have their name on the button from 1440 px on, and “Critical path” a button of its own', async () => {
    vi.stubGlobal('matchMedia', mediaOf(windowOf(1440)));
    await open({ views: views() });
    await view('Costs');
    expect((await screen.findByRole('button', { name: 'View: Costs' })).textContent).toBe('View: Costs');
    press('Critical path');
    await waitFor(() => expect(chart().hasAttribute('show-critical')).toBe(true));
    // The zoom and the critical path alone don't make it a changed view.
    expect(button('View: Costs')).toBeTruthy();
    expect(within(await menu()).queryByRole('menuitemcheckbox')).toBeNull();
  });

  it('save what shows now as a new one, which is chosen then', async () => {
    const { api } = await open();
    await search('paint');
    await leave();
    await pick('Save as…');
    const dialog = await dialogIs('Save as a new view');
    fireEvent.change(within(dialog).getByLabelText(/^Name/), { target: { value: 'Painting' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    await closed();
    await text('View “Painting” saved.');
    expect(sent(api, 'POST', /views$/)[0]?.body).toMatchObject({
      name: 'Painting',
      shared: false,
      settings: { filter: filter('paint'), columns: [], sort: [], groupBy: null, colorBy: 'status', zoom: 'week' },
    });
    expect(button('View: Painting')).toBeTruthy();
    expect(names()).toEqual(['Paint']);
  });

  it('say at the name what is wrong with it, and keep what was typed', async () => {
    const { api } = await open({ views: views() });
    await pick('Save as…');
    const dialog = await dialogIs('Save as a new view');
    const save = within(dialog).getByRole('button', { name: 'Save' });
    fireEvent.click(save);
    await within(dialog).findByText('Enter a name.');
    fireEvent.change(within(dialog).getByLabelText(/^Name/), { target: { value: 'costs' } });
    fireEvent.click(save);
    await within(dialog).findByText(/Costs/);
    expect(within(dialog).getByLabelText(/^Name/).getAttribute('aria-invalid')).toBe('true');
    expect((within(dialog).getByLabelText(/^Name/) as HTMLInputElement).value).toBe('costs');
    api.views.max = 1;
    fireEvent.change(within(dialog).getByLabelText(/^Name/), { target: { value: 'Another' } });
    fireEvent.click(save);
    await within(dialog).findByText(/\b1\b/);
    expect(api.views.items).toHaveLength(2);
  });

  it('save a change in one’s own at once, and in a shared one after saying for whom', async () => {
    const { api } = await open({ views: views() });
    await view('Costs');
    await pick('Color by…');
    const colors = await dialogIs('Color by');
    fireEvent.click(within(colors).getByRole('radio', { name: 'Critical path' }));
    fireEvent.click(within(colors).getByRole('button', { name: 'Apply' }));
    await closed();
    await screen.findByRole('button', { name: 'View: Costs, changed' });
    await pick('Save changes to “Costs”');
    await text('View “Costs” saved.');
    expect(sent(api, 'PATCH', /views/)[0]?.body).toMatchObject({ settings: { colorBy: 'critical' } });
    await screen.findByRole('button', { name: 'View: Costs' });

    await view('For the client');
    await search('roof');
    await leave();
    await pick('Save changes to “For the client”');
    const shared = await dialogIs('Save changes to “For the client”');
    within(shared).getByText('This view is shared: it changes for everybody who can see the plan.');
    expect(sent(api, 'PATCH', /views/)).toHaveLength(1);
    fireEvent.click(within(shared).getByRole('button', { name: 'Save' }));
    await closed();
    await screen.findByRole('button', { name: 'View: For the client' });
    expect(api.views.items[1]?.settings.filter.text).toBe('roof');
  });

  it('can be put back as they were saved, and what was dropped be brought back', async () => {
    await open({ views: views() });
    await view('Costs');
    await search('roof');
    await leave();
    await view('All tasks');
    await text('Your changes to “Costs” weren’t saved.');
    expect(names()).toHaveLength(6);
    press('Bring them back');
    await waitFor(() => expect(names()).toEqual(['House', 'Roof']));
    await pick('Discard changes');
    await waitFor(() => expect(names()).toEqual(['Garden', 'Path', 'Paint']));
  });

  it('are renamed and deleted in a dialog, which says whom it concerns', async () => {
    const { api } = await open({ views: views() });
    await view('For the client');
    await pick('Rename or delete…');
    let dialog = await dialogIs('View “For the client”');
    within(dialog).getByText('This view is shared: whatever you change here, changes for everybody.');
    fireEvent.change(within(dialog).getByLabelText(/^Name/), { target: { value: 'Client' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    await closed();
    await screen.findByRole('button', { name: 'View: Client' });

    await pick('Rename or delete…');
    dialog = await dialogIs('View “Client”');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete view' }));
    await text('Delete the view “Client” for everybody? Nothing in the plan goes with it.');
    const again = screen.getAllByRole('button', { name: 'Delete view' });
    fireEvent.click(again[again.length - 1] as HTMLElement);
    await text('View “Client” deleted.');
    await closed();
    expect(api.views.items.map(({ name }) => name)).toEqual(['Costs']);
    expect(button('View: All tasks')).toBeTruthy();
    // They did it themselves: nobody has to tell them that it's gone.
    expect(screen.queryByText(/has been deleted/)).toBeNull();
  });

  it('are shared from that dialog, and stand in the menu by their names as soon as they are renamed', async () => {
    const own = ['Costs', 'Doors', 'Roofs'].map((name, n) => viewOut(n + 1, { name }));
    let asked = 0;
    const { api } = await open({
      views: own,
      // What is read after that never comes: the menu has what the answer said.
      more: { [`GET ${ONE}/views`]: () => (++asked > 2 ? new Promise(() => undefined) : json({ items: own })) },
    });
    await view('Doors');
    await pick('Rename or delete…');
    const dialog = await dialogIs('View “Doors”');
    fireEvent.change(within(dialog).getByLabelText(/^Name/), { target: { value: 'Hall' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    await closed();
    await screen.findByRole('button', { name: 'View: Hall' });
    expect(radios(await menu())).toEqual(['All tasks', 'Costs', 'Hall ✓', 'Roofs']);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Rename or delete…' }));
    const again = await dialogIs('View “Hall”');
    fireEvent.click(within(again).getByRole('checkbox', { name: /^Share/ }));
    fireEvent.click(within(again).getByRole('button', { name: 'Save' }));
    await closed();
    expect(sent(api, 'PATCH', /views/).map(({ body }) => body)).toEqual([{ name: 'Hall' }, { shared: true }]);
    expect(radios(await menu())).toEqual(['All tasks', 'Costs', 'Roofs', 'Hallshared ✓']);
  });

  it('let who only reads the plan have some of their own, and change no shared one', async () => {
    await open({ views: views(), server: server({ own_role: 'viewer' }) });
    await view('For the client');
    await search('roof');
    await leave();
    const entries = within(await menu())
      .getAllByRole('menuitem')
      .map((each) => each.textContent);
    expect(entries).not.toContain('Save changes to “For the client”');
    expect(entries).not.toContain('Rename or delete…');
    fireEvent.click(screen.getByRole('menuitem', { name: 'Save as…' }));
    const dialog = await dialogIs('Save as a new view');
    expect(within(dialog).queryByRole('checkbox')).toBeNull();
  });

  it('wait in their dialog while there is no connection, and a late refusal finds everything typed', async () => {
    let down = true;
    await open({
      more: {
        [`POST ${ONE}/views`]: () => {
          if (down) throw new TypeError('no network');
          return refused(409, 'products.gantt_too_many_views', { params: { max: 100 } });
        },
      },
    });
    await pick('Save as…');
    const dialog = await dialogIs('Save as a new view');
    const name = () => within(dialog).getByLabelText(/^Name/) as HTMLInputElement;
    fireEvent.change(name(), { target: { value: 'Mine' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(name().disabled).toBe(true));
    expect(within(dialog).queryByRole('button', { name: 'Save' })).toBeNull();
    down = false;
    act(() => void window.dispatchEvent(new Event('online')));
    await within(dialog).findByText(/100/);
    expect([name().disabled, name().value]).toEqual([false, 'Mine']);
  });

  it('lead nobody away who closed the dialog before the connection was back', async () => {
    let down = true;
    const world: { api?: ReturnType<typeof ganttWorld> } = {};
    const { api } = await open({
      views: views(),
      more: {
        [`POST ${ONE}/views`]: ({ body }) => {
          if (down || !world.api) throw new TypeError('no network');
          return json(world.api.views.add(body as Parameters<typeof world.api.views.add>[0]), 201);
        },
      },
    });
    world.api = api;
    await pick('Save as…');
    const dialog = await dialogIs('Save as a new view');
    fireEvent.change(within(dialog).getByLabelText(/^Name/), { target: { value: 'Mine' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(within(dialog).queryByRole('button', { name: 'Save' })).toBeNull());
    fireEvent.click(within(dialog).getAllByRole('button', { name: 'Close' }).at(-1) as HTMLElement);
    await closed();
    await view('Costs');
    down = false;
    act(() => void window.dispatchEvent(new Event('online')));
    await text('View “Mine” saved.');
    expect(radios(await menu())).toEqual(['All tasks', 'Costs ✓', 'Mine', 'For the clientshared']);
  });
});

describe('what the browser keeps', () => {
  it('is the view and what was changed in it, nothing of the plan', async () => {
    const views = [viewOut(1, { name: 'Costs' })];
    const first = await open({ views });
    await view('Costs');
    await search('roof');
    first.unmount();
    const kept = localStorage.getItem(`os.gantt-view.u-alice.${PLAN}`);
    expect(JSON.parse(String(kept))).toEqual({ view: taskId(801), changed: { filter: filter('roof') }, widths: {} });
    await open({ views });
    await screen.findByRole('button', { name: 'View: Costs, changed' });
    expect(names()).toEqual(['House', 'Roof']);
  });

  it('has the widths of the plan as it is, and a view gets them as a change', async () => {
    await open({ views: [viewOut(1, { name: 'Costs' })] });
    const pull = (width: number) =>
      act(() => void chart().dispatchEvent(new CustomEvent('os-gantt-resize', { detail: { key: 'start', width } })));
    const width = () => chart().columns.find(({ key }) => key === 'start')?.width;
    pull(180);
    await waitFor(() => expect(width()).toBe(180));
    expect(button('View: All tasks')).toBeTruthy();
    await view('Costs');
    pull(200);
    await screen.findByRole('button', { name: 'View: Costs, changed' });
    await waitFor(() => expect(width()).toBe(200));
  });

  it('leaves “End” out where the chart has no room for it, and not out of a view that is saved then', async () => {
    const { api } = await open({ views: [viewOut(1, { name: 'Costs' })] });
    const keys = () => chart().columns.map(({ key }) => key);
    const roomless = ['number', 'name', 'start', 'duration', 'progress', 'status', 'field:risk'];
    const every = ['number', 'name', 'start', 'end', 'duration', 'progress', 'status', 'field:risk'];
    const pull = (width: number) =>
      act(() => void chart().dispatchEvent(new CustomEvent('os-gantt-resize', { detail: { key: 'start', width } })));
    const named = (method: string) =>
      (sent(api, method, /views/)[0]?.body as { settings: ViewSettings } | undefined)?.settings.columns;
    expect(keys()).toEqual(roomless);
    pull(180);
    await pick('Save as…');
    const dialog = await dialogIs('Save as a new view');
    fireEvent.change(within(dialog).getByLabelText(/^Name/), { target: { value: 'Wide' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    await closed();
    await screen.findByRole('button', { name: 'View: Wide' });
    expect(named('POST')?.map(({ key }) => key)).toEqual(every);
    expect(named('POST')?.find(({ key }) => key === 'start')?.width).toBe(180);
    expect(keys()).toEqual(roomless);

    await view('Costs');
    pull(200);
    await pick('Save changes to “Costs”');
    await text('View “Costs” saved.');
    expect(named('PATCH')?.map(({ key }) => key)).toEqual(every);
    expect(keys()).toEqual(roomless);
  });

  it('keeps nothing of how wide a phone’s only column is', async () => {
    vi.stubGlobal(
      'matchMedia',
      mediaOf((query) => query === NARROW_QUERY),
    );
    await open({ views: [viewOut(1, { name: 'Costs' })] }, '&view=chart');
    await waitFor(() => expect(typeof (chart() as unknown as { apply?: unknown }).apply).toBe('function'));
    await view('Costs');
    const width = { key: 'name', width: 90 };
    act(() => void chart().dispatchEvent(new CustomEvent('os-gantt-resize', { detail: width })));
    await screen.findByRole('button', { name: 'View: Costs' });
    expect(JSON.parse(String(localStorage.getItem(`os.gantt-view.u-alice.${PLAN}`)))).toEqual({
      view: taskId(801),
      changed: {},
      widths: {},
    });
  });

  it('shows the plan as it is once the view was deleted, and says so', async () => {
    const { api } = await open({
      views: [viewOut(1, { name: 'Costs', shared: true, settings: { filter: filter('pa') } })],
    });
    await view('Costs');
    await waitFor(() => expect(names()).toHaveLength(3));
    api.views.items = [];
    const before = api.requests.length;
    act(() => api.stream.heard(PLAN, { revision: 1, views: true }));
    await text('The view you had chosen has been deleted. You now see the whole plan.');
    expect(names()).toHaveLength(6);
    // The views alone were read again.
    const read = api.requests.slice(before).map(({ path }) => path.split('/').pop());
    expect([...new Set(read)]).toEqual(['views']);
    expect(screen.queryByRole('button', { name: 'Bring them back' })).toBeNull(); // nothing was changed in it
  });

  it('keeps what was changed in a view that somebody deletes, until the reader wants it or chooses another', async () => {
    const shared = () => viewOut(1, { name: 'Team', shared: true, settings: { groupBy: 'status' } });
    const said = 'The view you had chosen has been deleted. You now see the whole plan. Your unsaved changes are kept.';
    const { api } = await open({ views: [shared(), viewOut(2, { name: 'Costs' })] });
    const gone = async () => {
      api.views.items = api.views.items.filter(({ name }) => name !== 'Team');
      act(() => api.stream.heard(PLAN, { revision: 1, views: true }));
      await text(said);
      expect(names()).toHaveLength(6);
    };
    await view('Team');
    await search('pa');
    await leave();
    await gone();
    expect(button('View: All tasks')).toBeTruthy();
    // Another zoom, or a column pulled wider, is no answer to that.
    await pick('Critical path', 'menuitemcheckbox');
    const width = { key: 'name', width: 300 };
    act(() => void chart().dispatchEvent(new CustomEvent('os-gantt-resize', { detail: width })));
    await waitFor(() => expect(chart().columns.find(({ key }) => key === 'name')?.width).toBe(300));
    press('Bring them back');
    await waitFor(() => expect(names()).toEqual(['Garden', 'Path', 'Paint']));
    expect(screen.queryByText(said)).toBeNull();
    expect(button('View: All tasks, changed')).toBeTruthy();
    expect(chart().hasAttribute('show-critical')).toBe(true); // and what came since is still there

    api.views.items.push(shared());
    act(() => api.stream.heard(PLAN, { revision: 1, views: true }));
    await pick('Discard changes');
    await waitFor(async () => expect(radios(await menu())).toContain('Teamshared'));
    fireEvent.click(screen.getByRole('menuitemradio', { name: /^Team/ }));
    await search('roof');
    await leave();
    await gone();
    await view('Costs');
    await waitFor(() => expect(screen.queryByText(said)).toBeNull());
    expect(screen.queryByRole('button', { name: 'Bring them back' })).toBeNull();
  });

  it('keeps one’s own changes when somebody else saves the view', async () => {
    const { api } = await open({ views: [viewOut(1, { name: 'Costs', shared: true })] });
    await view('Costs');
    await search('pa');
    const saved = api.views.items[0];
    if (saved) saved.settings = { ...saved.settings, filter: filter('roof'), colorBy: 'none' };
    act(() => api.stream.heard(PLAN, { revision: 1, views: true }));
    await waitFor(() => expect(screen.queryByRole('list', { name: 'What the colors mean' })).toBeNull());
    expect(names()).toEqual(['Garden', 'Path', 'Paint']);
  });

  it('says it when the views can’t be read, and has them once they can', async () => {
    const views = [viewOut(1, { name: 'Costs' })];
    const first = await open({ views });
    await view('Costs');
    await search('roof');
    first.unmount();
    let down = true;
    await open({
      views,
      more: {
        [`GET ${ONE}/views`]: () =>
          down
            ? refused(500, 'internal')
            : new Response(JSON.stringify({ items: views }), { headers: { 'content-type': 'application/json' } }),
      },
    });
    await text('Your views couldn’t be read, so you see the whole plan.');
    expect(names()).toHaveLength(6);
    // What is changed meanwhile is for now: the view waits as it was left.
    await search('pa');
    await leave();
    await waitFor(() => expect(names()).toEqual(['Garden', 'Path', 'Paint']));
    down = false;
    press('Try again');
    await screen.findByRole('button', { name: 'View: Costs, changed' });
    await waitFor(() => expect(names()).toEqual(['House', 'Roof']));
  });

  it('says it too where the whole plan was chosen anyway', async () => {
    let down = true;
    await open({
      more: {
        [`GET ${ONE}/views`]: () =>
          down ? refused(500, 'internal') : json({ items: [viewOut(1, { name: 'Costs' })] }),
      },
    });
    await text('Your saved views couldn’t be loaded.');
    down = false;
    press('Try again');
    await waitFor(() => expect(screen.queryByText('Your saved views couldn’t be loaded.')).toBeNull());
    expect(radios(await menu())).toEqual(['All tasks ✓', 'Costs']);
  });

  it('has the views it had while they can’t be read once more', async () => {
    const views = [viewOut(1, { name: 'Costs', settings: { filter: filter('pa') } })];
    let down = false;
    let failed = 0;
    const { api } = await open({
      views,
      more: {
        [`GET ${ONE}/views`]: () => {
          if (!down) return json({ items: views });
          failed += 1;
          return refused(500, 'internal');
        },
      },
    });
    await view('Costs');
    down = true;
    act(() => api.stream.heard(PLAN, { revision: 1, views: true }));
    await waitFor(() => expect(failed).toBeGreaterThan(0));
    await act(async () => undefined);
    expect(radios(await menu())).toEqual(['All tasks', 'Costs ✓']);
    expect(names()).toEqual(['Garden', 'Path', 'Paint']);
  });
});

describe('the filter of a plan', () => {
  it('applies at once, says why the rows stand still, and goes with “Show all tasks”', async () => {
    await open();
    expect(chart().hasAttribute('fixed-order')).toBe(false);
    await search('path');
    await waitFor(() => expect(names()).toEqual(['Garden', 'Path']));
    expect(chart().tasks.map(({ dimmed, unfolded }) => [dimmed, unfolded])).toEqual([
      [true, true],
      [undefined, undefined],
    ]);
    expect(chart().hasAttribute('fixed-order')).toBe(true);
    await text('Rows can’t be moved while the plan is filtered, sorted or grouped.');
    press('Show all tasks');
    await waitFor(() => expect(names()).toHaveLength(6));
    expect(chart().hasAttribute('fixed-order')).toBe(false);
    expect((screen.getByRole('searchbox') as HTMLInputElement).value).toBe('');
  });

  it('has conditions, each with what makes sense for its column', async () => {
    await open();
    press('Filter');
    const panel = within(await dialogIs('Filter'));
    fireEvent.click(panel.getByRole('button', { name: 'Add a condition' }));
    const row = (n: number) => within(panel.getByRole('group', { name: `Condition ${n}` }));
    // It begins with the status; without a value it asks nothing yet.
    expect(names()).toHaveLength(6);
    await waitFor(() => expect(document.activeElement).toBe(row(1).getByRole('combobox', { name: 'Column' })));
    fireEvent.mouseDown(row(1).getByRole('combobox', { name: 'Value' }));
    fireEvent.click(await screen.findByRole('option', { name: 'In progress' }));
    fireEvent.click(screen.getByRole('option', { name: 'Done' }));
    fireEvent.keyDown(screen.getByRole('listbox'), { key: 'Escape' });
    await waitFor(() => expect(names()).toEqual(['House', 'Roof', 'Paint']));
    // Escape closed the list, not the panel.
    await waitFor(() => expect(screen.queryByRole('listbox')).toBeNull());
    expect(button('Filter (1)')).toBeTruthy();
    fireEvent.click(panel.getByRole('button', { name: 'Add a condition' }));
    await choose(row(2).getByRole('combobox', { name: 'Column' }), 'Risk');
    await choose(row(2).getByRole('combobox', { name: 'Comparison' }), 'is empty');
    expect(row(2).queryByRole('combobox', { name: 'Value' })).toBeNull();
    await waitFor(() => expect(button('Filter (2)')).toBeTruthy());
    await text('The filter finds nothing in this plan.');
    await choose(panel.getByRole('combobox', { name: 'What has to be true' }), 'Any of these');
    await waitFor(() => expect(names()).toHaveLength(6));
    fireEvent.click(row(2).getByRole('button', { name: 'Remove condition 2' }));
    await waitFor(() => expect(names()).toEqual(['House', 'Roof', 'Paint']));
    await choose(row(1).getByRole('combobox', { name: 'Column' }), 'Task');
    fireEvent.mouseDown(row(1).getByRole('combobox', { name: 'Comparison' }));
    expect((await screen.findAllByRole('option')).map((each) => each.textContent)).toEqual(['contains', 'is', 'isn’t']);
  });

  it('closes with Escape and gives the focus back; a press in the page closes it too', async () => {
    await open();
    await search('roof');
    fireEvent.keyDown(screen.getByRole('searchbox'), { key: 'Escape' });
    await closed();
    expect(document.activeElement).toBe(button('Filter (1)'));
    press('Filter (1)');
    await dialogIs('Filter');
    fireEvent.pointerDown(document.body);
    await closed();
    // It still applies.
    expect(names()).toEqual(['House', 'Roof']);
  });

  it('says how many it finds, once the typing has stopped', async () => {
    await open();
    await search('pa');
    const said = () => screen.getAllByRole('status').map((each) => each.textContent);
    expect(said()).not.toContain('2 tasks found');
    await waitFor(() => expect(said()).toContain('2 tasks found'), { timeout: 2000 });
  });

  it('that finds nothing leaves one sentence in the place of the chart', async () => {
    await open();
    await search('nobody');
    await text('The filter finds nothing in this plan.');
    // Whoever types in the filter goes on typing there.
    expect(document.activeElement?.closest('[role="dialog"]')).toBeTruthy();
    press('Show all tasks');
    await waitFor(() => expect(screen.queryByText('The filter finds nothing in this plan.')).toBeNull());
    expect(names()).toHaveLength(6);
  });

  it('gives the focus to that sentence when somebody else’s change takes the last row from under it', async () => {
    const { api, plans } = await open();
    await search('roof');
    await leave();
    chart().tabIndex = -1;
    chart().focus();
    expect(document.activeElement).toBe(chart());
    // Nobody tells the chart that the row goes, as it stays as it is: so whatever is typed there is ended first.
    const ended: boolean[] = [];
    const finishEditing = () => void ended.push(screen.queryByText('The filter finds nothing in this plan.') === null);
    Object.assign(chart(), { finishEditing });
    plans.change('u-bea', 'hers', [{ op: 'task.change', id: taskId(2), version: 1, name: 'Top' }]);
    act(() => api.stream.heard(PLAN, { revision: plans.plan.revision }));
    const sentence = await text('The filter finds nothing in this plan.');
    await waitFor(() => expect(document.activeElement?.contains(sentence)).toBe(true));
    expect(document.activeElement).not.toBe(document.body);
    // On the words, not on the button: who types on presses nothing.
    expect(document.activeElement?.matches('button')).toBe(false);
    expect(ended[0]).toBe(true);
  });

  it('is a dialog over the page on a phone, and works on the list', async () => {
    vi.stubGlobal(
      'matchMedia',
      mediaOf((query) => query === NARROW_QUERY),
    );
    await open();
    press('Filter');
    fireEvent.change(await screen.findByRole('searchbox'), { target: { value: 'roof' } });
    await waitFor(() => expect(screen.getAllByText('1 task found').length).toBeGreaterThan(0));
    press('Show');
    await closed();
    await waitFor(() => expect(screen.queryByText('Walls')).toBeNull());
    expect(screen.getByText('Roof')).toBeTruthy();
    expect(screen.getByText('Only what the filter finds is shown.')).toBeTruthy();
  });
});

describe('what a filter hides', () => {
  it('is not among the tasks without a date, and its colors aren’t explained', async () => {
    const plans = server();
    for (const n of [2, 3])
      Object.assign(plans.tasks.get(taskId(n)) ?? {}, { start: null, end: null, last_day: null, unscheduled: true });
    await open({ server: plans });
    const undated = () =>
      screen.queryAllByRole('button', { name: /^Give “/ }).map((each) => each.getAttribute('aria-label'));
    const legend = () =>
      within(screen.getByRole('list', { name: 'What the colors mean' }))
        .getAllByRole('listitem')
        .map((each) => each.textContent);
    expect(undated()).toEqual(['Give “Roof” a date', 'Give “Walls” a date']);
    expect(legend()).toEqual(['To do', 'In progress', 'Done']);
    await search('roof');
    await waitFor(() => expect(undated()).toEqual(['Give “Roof” a date']));
    expect(legend()).toEqual(['In progress']);
  });

  const fire = (name: string, detail: object) =>
    act(() => void chart().dispatchEvent(new CustomEvent(name, { detail: { ...detail, done: () => undefined } })));

  it('is counted before a group is deleted with it', async () => {
    const { plans } = await open();
    await search('roof');
    await leave();
    fire('os-gantt-delete', { ids: [taskId(1)] });
    await text(/1 of them isn’t shown at the moment\./);
    expect(plans.tasks.size).toBe(6);
  });

  it('is counted in the question of the group’s own dialog too', async () => {
    await open();
    await search('roof');
    await leave();
    fire('os-gantt-open', { id: taskId(1) });
    const dialog = await screen.findByRole('dialog', { name: /House/ });
    fireEvent.click(within(dialog).getByRole('button', { name: /^Delete/ }));
    await text(/1 of them isn’t shown at the moment\./);
  });

  it('is said after a group was moved with it, beside “Undo”', async () => {
    await open();
    await search('roof');
    await leave();
    fire('os-gantt-edit', { id: taskId(1), key: 'start', value: '2027-04-01' });
    await text('“House” changed, and with it 1 task that isn’t shown at the moment.');
  });

  it('is said after a group was moved elsewhere or parked, too', async () => {
    await open();
    const filters = async (words: string) => {
      await search(words);
      await leave();
    };
    await filters('roof');
    const said = '“House” changed, and with it 1 task that isn’t shown at the moment.';
    // By the keyboard, or a page that knows nothing of the fixed order.
    fire('os-gantt-move', { id: taskId(1), parentId: null, afterId: taskId(4) });
    await text(said);
    fireEvent.click(screen.getAllByRole('button', { name: 'Undo' })[0] as HTMLElement);
    await waitFor(() => expect(screen.queryByText(said)).toBeNull());
    fire('os-gantt-open', { id: taskId(1) });
    const dialog = await screen.findByRole('dialog', { name: /House/ });
    fireEvent.click(within(dialog).getByRole('checkbox', { name: /^Parked/ }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    await closed();
    // One sentence has all of it, also what parking is said with.
    await text('Parked “House” with everything in it (2 tasks). 1 of them isn’t shown at the moment.');
    expect(screen.queryByText(said)).toBeNull();
  });

  it('is said of what moved through its links, each once, and not of what only has less spare time', async () => {
    const plans = server();
    const { api } = await open({
      server: plans,
      more: {
        // The fake server moves nothing by links: here Walls and Path stand after Roof, and Path in "Garden".
        [`POST ${ONE}/changes`]: ({ body }) => {
          const { id, operations } = body as { id: string; operations: Parameters<PlanServer['change']>[2] };
          const answer = plans.change('u-alice', id, operations);
          const moved = [3, 4, 5].flatMap((n) => plans.tasks.get(taskId(n)) ?? []);
          for (const task of moved) Object.assign(task, { start: '2027-04-05', end: '2027-04-08', slack: 1 });
          const ids = new Set(moved.map((task) => task.id));
          answer.tasks = [
            ...answer.tasks.filter((task) => !ids.has(task.id)),
            ...structuredClone([...moved, { ...(plans.tasks.get(taskId(6)) as (typeof moved)[0]), slack: 9 }]),
          ];
          return json(answer);
        },
      },
    });
    await search('roof');
    await leave();
    fire('os-gantt-place', { id: taskId(2), start: '2027-04-01' });
    await text('“Roof” changed, and with it 2 tasks that aren’t shown at the moment.');
    expect(screen.queryByText(/is in the plan/)).toBeNull();
    expect(sent(api, 'POST', /changes$/)).toHaveLength(1);
  });

  it('is said of a task that was added or changed and isn’t shown', async () => {
    await open();
    await search('roof');
    await leave();
    fire('os-gantt-draw', { id: null, name: 'Chimney', start: null, end: null });
    await text('“Chimney” is in the plan, but not shown with this filter.');
    fire('os-gantt-edit', { id: taskId(2), key: 'name', value: 'Top' });
    await text('“Top” is in the plan, but not shown with this filter.');
    fireEvent.click(screen.getAllByRole('button', { name: 'Show all tasks' })[0] as HTMLElement);
    await waitFor(() => expect(names()).toContain('Top'));
    expect(screen.queryByText(/is in the plan/)).toBeNull();
  });
});

describe('sorted, grouped and colored', () => {
  async function arrange(set: (dialog: ReturnType<typeof within>) => Promise<void>) {
    await pick('Sorting and grouping…');
    const dialog = within(await dialogIs('Sorting and grouping'));
    await set(dialog);
    fireEvent.click(dialog.getByRole('button', { name: 'Apply' }));
    await closed();
  }

  it('sorts within each group, by up to three columns', async () => {
    await open();
    await arrange(async (dialog) => {
      expect(dialog.queryByLabelText('Then by')).toBeNull();
      await choose(dialog.getByLabelText('Sorted by'), 'Task');
      await choose(dialog.getByLabelText('Direction'), 'Descending');
      expect(dialog.getByLabelText('Then by')).toBeTruthy();
    });
    await waitFor(() => expect(names()).toEqual(['Paint', 'House', 'Walls', 'Roof', 'Garden', 'Path']));
    // The plan's numbers, not the rows'.
    expect(chart().tasks.map(({ number }) => number)).toEqual(['3', '1', '1.2', '1.1', '2', '2.1']);
  });

  it('groups under headings with how many are in each, on the chart and in the list', async () => {
    await open();
    await arrange((dialog) => choose(dialog.getByLabelText('Grouped by'), 'Status'));
    await waitFor(() =>
      expect(names()).toEqual(['To do (2)', 'Walls', 'Path', 'In progress (1)', 'Roof', 'Done (1)', 'Paint']),
    );
    const [first, second] = chart().tasks;
    expect(first).toMatchObject({ heading: true, editable: false, start: null });
    expect(second?.parentId).toBe(first?.id);
    press('List');
    const heading = await screen.findByRole('button', { name: 'To do (2)' });
    expect(screen.queryByText('House')).toBeNull();
    fireEvent.click(heading);
    expect(heading.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByText('Walls')).toBeNull();
    expect(screen.getByText('Roof')).toBeTruthy();
  });

  it('takes the last task off the chart too', async () => {
    const plans = new PlanServer({ settings: settingsOut({ statuses: STATUSES }) }, [taskOut(1, { name: 'Dig' })]);
    await open({
      server: plans,
      views: [viewOut(1, { name: 'Sorted', settings: { sort: [{ key: 'name', down: false }] } })],
    });
    await view('Sorted');
    await waitFor(() => expect(names()).toEqual(['Dig']));
    act(() => void chart().dispatchEvent(new CustomEvent('os-gantt-delete', { detail: { ids: [taskId(1)] } })));
    await waitFor(() => expect(plans.tasks.size).toBe(0));
    await waitFor(() => expect(names()).toEqual([]));
  });

  it('opens no dialog for a heading', async () => {
    const page = await open({ views: [viewOut(1, { name: 'Costs', settings: { groupBy: 'status' } })] });
    await view('Costs');
    await waitFor(() => expect(names()[0]).toBe('To do (2)'));
    const before = page.location();
    act(() => void chart().dispatchEvent(new CustomEvent('os-gantt-open', { detail: { id: chart().tasks[0]?.id } })));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(page.location()).toBe(before);
    act(() => void chart().dispatchEvent(new CustomEvent('os-gantt-open', { detail: { id: chart().tasks[1]?.id } })));
    await screen.findByRole('dialog', { name: /Walls/ });
    expect(page.location()).toContain('task=');
  });

  it('moves no row from a task’s dialog either while they aren’t in the plan’s order, and says why', async () => {
    await open({ views: [viewOut(1, { name: 'Sorted', settings: { sort: [{ key: 'name', down: false }] } })] });
    const why = 'Rows can’t be moved while the plan is filtered, sorted or grouped.';
    const moves = async () => {
      act(() => void chart().dispatchEvent(new CustomEvent('os-gantt-open', { detail: { id: taskId(3) } })));
      const dialog = await screen.findByRole('dialog', { name: /Walls/ });
      const up = within(dialog).getByRole('button', { name: 'Move up' }) as HTMLButtonElement;
      const out = within(dialog).getByRole('button', { name: 'Move out one level' }) as HTMLButtonElement;
      const now = [up.disabled, out.disabled, within(dialog).queryByText(why) !== null];
      fireEvent.click(within(dialog).getAllByRole('button', { name: 'Close' }).at(-1) as HTMLElement);
      await closed();
      return now;
    };
    expect(await moves()).toEqual([false, false, false]);
    await view('Sorted');
    expect(await moves()).toEqual([true, true, true]);
  });

  it('colors the bars by the plan’s own choices, and says under the chart what they mean', async () => {
    await open();
    const legend = () =>
      within(screen.getByRole('list', { name: 'What the colors mean' }))
        .getAllByRole('listitem')
        .map((each) => each.textContent);
    expect(legend()).toEqual(['To do', 'In progress', 'Done']);
    await pick('Color by…');
    const dialog = within(await dialogIs('Color by'));
    fireEvent.click(dialog.getByRole('radio', { name: 'Risk' }));
    fireEvent.click(dialog.getByRole('button', { name: 'Apply' }));
    await closed();
    expect(legend()).toEqual(['Low', 'High', 'No value']);
    const colors = chart().tasks.map(({ color }) => color);
    expect(new Set(colors.filter(Boolean)).size).toBe(3);
    press('List');
    expect(legend()).toEqual(['Low', 'High', 'No value']);
  });

  it('has the columns that are ticked, in their order', async () => {
    await open();
    await pick('Columns…');
    const dialog = within(await dialogIs('Columns'));
    expect((dialog.getByRole('checkbox', { name: 'Task' }) as HTMLInputElement).disabled).toBe(true);
    for (const name of ['Start', 'Duration']) fireEvent.click(dialog.getByRole('checkbox', { name }));
    fireEvent.click(dialog.getByRole('checkbox', { name: 'Slack' }));
    fireEvent.click(dialog.getByRole('button', { name: 'Move “Risk” up' }));
    fireEvent.click(dialog.getByRole('button', { name: 'Apply' }));
    await closed();
    await waitFor(() =>
      expect(chart().columns.map(({ key }) => key)).toEqual([
        ...['number', 'name', 'progress', 'field:risk', 'status', 'slack'],
      ]),
    );
  });
});

it('calls a task on the chart as the plan does', async () => {
  const settings = settingsOut({ statuses: STATUSES, words: { task: 'step', tasks: 'steps' } });
  await open({ server: server({ settings }) });
  expect(chart().words).toEqual({ task: 'step', tasks: 'steps' });
  expect(button('View: All steps')).toBeTruthy();
});
