/**
 * Pasting into a plan (M12 spec §5.1): what was read is shown with what couldn't be, before anything is saved; it goes
 * where the dialog says, as one change that one undo takes back; and five numbers go into a column.
 */
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createAppTranslator } from '../src/i18n';
import { type CopiedFrom, writeCopied } from '../src/products/gantt/copy-write';
import type { Operation, Task } from '../src/products/gantt/data';
import { pasteColumns } from '../src/products/gantt/paste-columns';
import { withWords } from '../src/products/gantt/words';
import { paste } from './clipboard';
import { choose, chosen, mouse } from './controls';
import { json, refused } from './fake-api';
import { type GanttWorld, ganttWorld, PLAN, PlanServer, STATUSES, settingsOut, taskId, taskOut } from './gantt';
import { chart, charted } from './gantt-element';
import { renderApp } from './render';

vi.mock('@open-scheduler/elements/gantt', async () => (await import('./gantt-element')).define());

const OWN = 'application/vnd.open-scheduler.gantt+json';
const CHANGES = 'POST /api/v1/plugins/products/gantt/plans/{plan_id}/changes';
const COST = { key: 'cost', label: 'Cost', type: 'number' };

/** "House" with Roof and Walls, and "Paint" beside it. */
const server = (plan: ConstructorParameters<typeof PlanServer>[0] = {}) =>
  new PlanServer({ settings: settingsOut({ statuses: STATUSES, fields: [COST] }), ...plan }, [
    taskOut(1, { name: 'House' }),
    taskOut(2, { name: 'Roof', parent_id: taskId(1), fields: { cost: 30 } }),
    taskOut(3, { name: 'Walls', parent_id: taskId(1) }),
    taskOut(6, { name: 'Paint' }),
  ]);

async function open(options: GanttWorld = {}, query = '') {
  mouse();
  const api = ganttWorld({ ...options, server: options.server ?? server() });
  const view = renderApp(`/o/a/gantt?plan=${PLAN}${query}`, api, { strict: true });
  await screen.findByRole('heading', { level: 1, name: 'New website' });
  await waitFor(() => expect(document.querySelector('[aria-busy="true"]')).toBeNull());
  if (!query.includes('view=list')) await charted();
  return { api, ...view };
}
type World = ReturnType<typeof ganttWorld>;
const operations = (api: World) =>
  api.requests
    .filter(({ method, path }) => method === 'POST' && path.endsWith('/changes'))
    .map((request) => (request.body as { operations: Operation[] }).operations);
const cell = (id: number, key: string | null) => act(() => chart().focusCell(taskId(id), key));
const dialog = (name = 'Paste tasks') => screen.findByRole('dialog', { name });
const closed = () => waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
const press = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }));
const names = () => chart().tasks.map(({ name }) => name);
/** The cells of a table in the dialog, line by line. */
const table = (name: string) =>
  [...screen.getByRole('table', { name }).querySelectorAll('tr')].map((row) =>
    [...row.children].map((each) => each.textContent?.trim()),
  );
const where = () => screen.getByRole('combobox', { name: 'Where' });
const FOUND = 'What is added';
const UNREAD = 'What can’t be taken over';
const LIST = 'Task\tStart\tEnd\r\nCellar\t2027-03-01\t2027-03-05\r\n  Dig\t2027-03-01\t2027-03-02\r\nLoft\t\t\r\n';

/** Somebody else deletes a task, and the page hears of it. */
async function remove(api: World, id: number) {
  const { version, name } = api.server.tasks.get(taskId(id)) as Task;
  const { revision } = api.server.change('u-ben', taskId(800 + id), [{ op: 'task.delete', id: taskId(id), version }]);
  act(() => api.stream.heard(PLAN, { revision }));
  await waitFor(() => expect(names()).not.toContain(name));
}

async function fromMenu() {
  press('More for New website');
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Paste tasks…' }));
  await dialog();
  return screen.getByRole('textbox', { name: 'Copied rows' });
}

beforeEach(() => localStorage.clear());
afterEach(() => vi.unstubAllGlobals());

describe('pasting with the key', () => {
  it('goes to its place in the plan under a filter too, and says once what of it isn’t shown', async () => {
    await open();
    press(/^Filter/);
    fireEvent.change(await screen.findByRole('searchbox', { name: 'Search in the names' }), {
      target: { value: 'oof' },
    });
    await screen.findByRole('button', { name: 'Filter (1)' });
    fireEvent.pointerDown(document.body);
    await closed();
    await waitFor(() => expect(names()).toEqual(['House', 'Roof']));
    cell(2, 'name');
    act(() => void paste('Flat roof\nCellar\nLoft\n'));
    await dialog();
    expect(chosen(where())).toBe('After “Roof”');
    press('Add 3 tasks');
    await closed();
    await screen.findByText('Added 3 tasks.');
    expect(screen.getAllByText(/is in the plan, but not shown/).map((each) => each.textContent)).toEqual([
      '“Cellar” is in the plan, but not shown with this filter.',
    ]);
    expect(names()).toEqual(['House', 'Roof', 'Flat roof']);
    fireEvent.click(screen.getAllByRole('button', { name: 'Show all tasks' })[0] as HTMLElement);
    await waitFor(() => expect(names()).toEqual(['House', 'Roof', 'Flat roof', 'Cellar', 'Loft', 'Walls', 'Paint']));
  });

  it('shows what will be made and where, and adds it as one change that one undo takes back', async () => {
    const { api } = await open();
    cell(3, 'name');
    act(() => void expect(paste(LIST)).toBe(true));
    await dialog();
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(screen.getByText('3 tasks, 1 group among them.')).toBeTruthy();
    expect(table(FOUND)).toEqual([
      ['Task', 'Start', 'End'],
      ['Cellar', '', ''],
      ['Dig', 'Mar 1, 2027', 'Mar 2, 2027'],
      ['Loft', 'No date', ''],
    ]);
    expect(chosen(where())).toBe('After “Walls”');
    expect(operations(api)).toEqual([]);
    press('Add 3 tasks');
    await closed();
    const [sent = []] = operations(api);
    const [cellar, dig, loft] = sent.map((each) => ('id' in each ? each.id : ''));
    expect(sent).toEqual([
      { op: 'task.add', id: cellar, parent_id: taskId(1), after_id: taskId(3), name: 'Cellar' },
      { op: 'task.add', id: dig, parent_id: cellar, name: 'Dig', start: '2027-03-01', end: '2027-03-03' },
      { op: 'task.add', id: loft, parent_id: taskId(1), after_id: cellar, name: 'Loft', unscheduled: true },
    ]);
    const said = await screen.findByText('Added 3 tasks.');
    expect(names()).toEqual(['House', 'Roof', 'Walls', 'Cellar', 'Dig', 'Loft', 'Paint']);
    // The first new one has the focus.
    await waitFor(() => expect(chart().selected).toEqual([cellar]));
    fireEvent.click(within(said.closest('.MuiAlert-root') as HTMLElement).getByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(names()).toEqual(['House', 'Roof', 'Walls', 'Paint']));
  });

  it('says how many of them are groups', async () => {
    await open();
    act(() => void paste('A\n  B\nC\n  D\n'));
    await dialog();
    expect(screen.getByText('4 tasks, 2 groups among them.')).toBeTruthy();
  });

  it('goes into a group that is chosen, or to the end', async () => {
    const { api } = await open();
    cell(1, 'name');
    act(() => void paste('Cellar'));
    await dialog();
    expect(chosen(where())).toBe('After “House”');
    await choose(where(), 'In “House”');
    press('Add 1 task');
    await closed();
    expect(operations(api)[0]).toMatchObject([{ op: 'task.add', parent_id: taskId(1), name: 'Cellar' }]);
    expect(operations(api)[0]?.[0]).not.toHaveProperty('after_id');
    await screen.findByText('Added “Cellar”.');
    cell(6, 'name');
    act(() => void paste('Last'));
    await dialog();
    await choose(where(), 'At the end');
    press('Add 1 task');
    await closed();
    expect(operations(api)[1]?.[0]).toEqual({ op: 'task.add', id: expect.any(String), name: 'Last' });
  });

  it('says what couldn’t be read, where and why, and makes the task all the same', async () => {
    const { api } = await open();
    act(() => void paste('Task\tStart\tCost\tColour\nCellar\tsoon\tmuch\tred\n'));
    await dialog();
    expect(table(UNREAD)).toEqual([
      ['Row', 'Column', 'Text', 'Why'],
      ['1', '', 'Colour', 'Not a column of this plan'],
      ['2, Cellar', 'Start', 'soon', 'Not a date'],
      ['2, Cellar', 'Cost', 'much', 'Not a number'],
    ]);
    press('Add 1 task');
    await closed();
    expect(operations(api)[0]).toEqual([{ op: 'task.add', id: expect.any(String), name: 'Cellar', unscheduled: true }]);
  });

  it('asks how dates and numbers are meant where both are possible, and changes the table at once', async () => {
    await open();
    act(() => void paste('Task\tStart\tCost\nCellar\t3/4/2027\t1.200\n'));
    await dialog();
    expect(table(FOUND)[1]).toEqual(['Cellar', 'Mar 4, 2027', '1.2']);
    await choose(screen.getByRole('combobox', { name: '“3/4/2027” is' }), 'April 3, 2027');
    expect(table(FOUND)[1]).toEqual(['Cellar', 'Apr 3, 2027', '1.2']);
    await choose(screen.getByRole('combobox', { name: '“1.200” is' }), '1200');
    expect(table(FOUND)[1]).toEqual(['Cellar', 'Apr 3, 2027', '1,200']);
    // Still asked: the choice doesn't go with the doubt.
    expect(screen.getByRole('combobox', { name: '“3/4/2027” is' })).toBeTruthy();
  });

  it('asks nothing that is clear, but always whether the first line is a header', async () => {
    await open();
    act(() => void paste('Task\tStart\nCellar\t2027-03-04\n'));
    await dialog();
    expect(screen.queryByRole('combobox', { name: /is$/ })).toBeNull();
    const header = screen.getByRole('checkbox', { name: 'The first line is a header' }) as HTMLInputElement;
    expect(header.checked).toBe(true);
    fireEvent.click(header);
    expect(
      table(FOUND)
        .slice(1)
        .map(([name]) => name),
    ).toEqual(['Task', 'Cellar']);
    press('Add 2 tasks');
    await closed();
  });

  it('shows the first 50 of many, and says before what one change can’t take', async () => {
    await open();
    const many = Array.from({ length: 2100 }, (_, n) => `T${n + 1}`).join('\n');
    act(() => void paste(many));
    await dialog();
    expect(table(FOUND)).toHaveLength(51);
    expect(screen.getByText('and 1,950 more')).toBeTruthy();
    expect(
      screen.getByText('There are 2,100 rows, and 2,000 can be added at once. Paste the others afterwards.'),
    ).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Add 2,000 tasks' })).toBeTruthy();
  });

  it('shows the first 20 of what it can’t take', async () => {
    await open();
    act(() => void paste(`Task\tCost\n${Array.from({ length: 25 }, (_, n) => `T${n}\tmuch`).join('\n')}`));
    await dialog();
    expect(table(UNREAD)).toHaveLength(21);
    expect(screen.getByText('and 5 more')).toBeTruthy();
  });

  it('says that indents made with a button aren’t copied, where a list has no group', async () => {
    await open();
    const hint = /^All on one level\. Indents made with a spreadsheet’s indent button aren’t copied/;
    for (const [text, there] of [
      ['Cellar\nDig', true],
      ['Cellar\n  Dig', false],
      ['Cellar', false],
    ] as const) {
      act(() => void paste(text));
      await dialog();
      expect([text, screen.queryByText(hint) !== null]).toEqual([text, there]);
      press('Cancel');
      await closed();
    }
  });

  it('has one table, and around it a part that scrolls and that the keyboard gets to', async () => {
    await open();
    act(() => void paste(LIST));
    await dialog();
    expect(screen.getAllByLabelText(FOUND)).toEqual([screen.getByRole('table', { name: FOUND })]);
    const frame = screen.getByRole('group', { name: 'Table to scroll' });
    expect(frame.tabIndex).toBe(0);
    expect(frame.contains(screen.getByRole('table', { name: FOUND }))).toBe(true);
  });

  it('says so when the chosen row is deleted meanwhile, and where the tasks go then', async () => {
    const { api } = await open();
    cell(6, 'name');
    act(() => void paste('Cellar'));
    await dialog();
    expect(screen.queryByText(/was deleted meanwhile/)).toBeNull();
    await remove(api, 6);
    await screen.findByText('“Paint” was deleted meanwhile: what you paste goes to the end.');
    expect(screen.queryByRole('combobox', { name: 'Where' })).toBeNull();
    press('Add 1 task');
    await closed();
    expect(operations(api).at(-1)).toEqual([{ op: 'task.add', id: expect.any(String), name: 'Cellar' }]);
  });

  it('does and says nothing for who can’t change the plan, in the history, in a field and in a dialog', async () => {
    const reader = await open({ server: server({ own_role: 'viewer' }) });
    cell(3, 'name');
    expect(paste(LIST)).toBe(false);
    reader.unmount();
    const archived = await open({ server: server({ archived: true }) });
    cell(3, 'name');
    expect(paste(LIST)).toBe(false);
    archived.unmount();
    await open();
    act(() => void paste(LIST));
    await dialog();
    expect(paste('Other')).toBe(false);
    press('Cancel');
    await closed();
    fireEvent.click(screen.getByRole('button', { name: 'History' }));
    await waitFor(() => expect(document.querySelector('os-gantt')).toBeNull());
    expect(paste(LIST)).toBe(false);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('says so when there is nothing to paste, as after copying a picture', async () => {
    await open();
    act(() => void expect(paste({ 'text/html': '<img src=x>' })).toBe(true));
    await screen.findByText('There is nothing in the clipboard that can be pasted here.');
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});

describe('tasks dated before the plan starts', () => {
  const EARLY = [
    'Task\tStart\tEnd\tProgress',
    'Dig\t2026-11-03\t2026-11-05\t',
    'Pour\t2026-11-06\t2026-11-20\t40%',
    'Roof\t2026-12-01\t2026-12-04\t',
    'Paint\t2027-03-08\t2027-03-09\t',
  ].join('\n');
  const keep = /^To have .* set an earlier start for the plan/;

  it('are counted before, with the day they go to, and a manager hears how to keep their dates', async () => {
    await open();
    act(() => void paste(EARLY));
    await dialog();
    screen.getByText('2 tasks are dated before the plan starts on Mar 1, 2027: they will stand there.');
    screen.getByText(
      'To have them at their own dates, set an earlier start for the plan afterwards: “⋯”, “Edit”. ' +
        'What has no date of its own then starts earlier too.',
    );
    expect(table(FOUND).slice(1)).toEqual([
      ['Dig', 'Nov 3, 2026 → Mar 1, 2027', 'Nov 5, 2026 → Mar 3, 2027', ''],
      // It has started: it keeps its date.
      ['Pour', 'Nov 6, 2026', 'Nov 20, 2026', '40%'],
      ['Roof', 'Dec 1, 2026 → Mar 1, 2027', 'Dec 4, 2026 → Mar 4, 2027', ''],
      ['Paint', 'Mar 8, 2027', 'Mar 9, 2027', ''],
    ]);
  });

  it('are one by its name, and an editor isn’t sent where only managers can go', async () => {
    await open({ server: server({ own_role: 'editor' }), make: false });
    act(() => void paste('Dig\t2026-11-03'));
    await dialog();
    screen.getByText('“Dig” is dated before the plan starts on Mar 1, 2027: it will stand there.');
    expect(screen.queryByText(keep)).toBeNull();
  });

  it('are those after the end of a plan planned back', async () => {
    await open({ server: server({ direction: 'backward', anchor: '2027-07-01' }) });
    act(() => void paste('Task\tStart\tEnd\nGate\t2027-07-02\t2027-07-05'));
    await dialog();
    screen.getByText('“Gate” is dated after the plan ends on Jun 30, 2027: it will stand there.');
    screen.getByText(
      'To have it at its own date, set a later end for the plan afterwards: “⋯”, “Edit”. ' +
        'What has no date of its own then ends later too.',
    );
    expect(table(FOUND)[1]).toEqual(['Gate', 'Jul 2, 2027 → Jun 27, 2027', 'Jul 5, 2027 → Jun 30, 2027']);
  });

  it('are nothing to speak of where there are none, and where they go into a parked group', async () => {
    await open();
    act(() => void paste(LIST));
    await dialog();
    expect(screen.queryByText(/before the plan starts|^To have/)).toBeNull();
    press('Cancel');
    await closed();
    cleanup();
    const parked = server();
    (parked.tasks.get(taskId(1)) as Task).parked = true;
    await open({ server: parked });
    cell(2, 'name');
    act(() => void paste('Dig\t2026-11-03'));
    await dialog();
    expect(chosen(where())).toBe('After “Roof”');
    expect(screen.queryByText(/before the plan starts/)).toBeNull();
    expect(table(FOUND)[1]).toEqual(['Dig', 'Nov 3, 2026']);
    await choose(where(), 'At the end');
    expect(screen.getByText(/before the plan starts/)).toBeTruthy();
  });

  it('are said of cells too', async () => {
    await open();
    cell(2, 'start');
    act(() => void paste('2026-11-03\n2026-11-05'));
    await dialog();
    screen.getByText('2 tasks are dated before the plan starts on Mar 1, 2027: they will stand there.');
    screen.getByText(keep);
  });

  it('are promised no day in cells where a link holds them too', async () => {
    const linked = server();
    linked.links.set(taskId(90), {
      id: taskId(90),
      source_id: taskId(3),
      target_id: taskId(2),
      type: 'fs',
      lag: 0,
      broken: false,
    });
    await open({ server: linked });
    cell(2, 'start');
    act(() => void paste('2026-11-03\n2026-11-05'));
    await dialog();
    screen.getByText(
      '2 tasks are dated before the plan starts on Mar 1, 2027: they will stand there, or later where a link holds them.',
    );
    screen.getByText(/^To have them at their own dates, as far as links allow, set an earlier start for the plan/);
    expect(table('What changes')[1]).toEqual(['Roof', 'Not before Mar 1, 2027 instead of Nov 3, 2026']);
  });
});

describe('new tasks dated before the plan starts, in a group that a link holds', () => {
  it('are promised no day', async () => {
    const linked = server();
    linked.links.set(taskId(90), {
      ...{ id: taskId(90), source_id: taskId(6), target_id: taskId(1), type: 'fs', lag: 0, broken: false },
    });
    await open({ server: linked });
    cell(2, 'name');
    act(() => void paste('Task\tStart\tEnd\nShelves\t2026-11-03\t2026-11-05'));
    await dialog();
    screen.getByText(/^“Shelves” is dated before the plan starts on .+: it will stand there, or later where a link/);
    await choose(screen.getByRole('combobox', { name: 'Where' }), 'At the end');
    screen.getByText(/^“Shelves” is dated before the plan starts on .+: it will stand there\.$/);
  });
});

describe('pasting from the menu', () => {
  it('has a field for it, says how, and reads what is in it at once', async () => {
    const { api } = await open({ server: server({ own_role: 'editor' }), make: false }, '&view=list');
    const field = await fromMenu();
    expect(
      screen.getByText(
        /^Copy rows in Excel, .+ then paste them here\. The first line can name the columns: Task, Start, /,
      ),
    ).toBeTruthy();
    const add = screen.getByRole('button', { name: 'Add tasks' });
    expect(add.hasAttribute('disabled')).toBe(true);
    fireEvent.change(field, { target: { value: 'Cellar\nLoft' } });
    await waitFor(() => expect(table(FOUND).slice(1)).toEqual([['Cellar'], ['Loft']]));
    expect(screen.queryByRole('combobox', { name: 'Where' })).toBeNull();
    press('Add 2 tasks');
    await closed();
    expect(operations(api)[0]).toMatchObject([{ name: 'Cellar' }, { name: 'Loft' }]);
    const added = await screen.findByRole('button', { name: /^Cellar/ });
    await waitFor(() => expect(document.activeElement).toBe(added));
  });

  it('asks before what was typed is given up', async () => {
    await open();
    fireEvent.input(await fromMenu(), { target: { value: 'Cellar' } });
    press('Cancel');
    await screen.findByText('Discard your changes?');
  });

  it('is not there in an archived plan, and in the history', async () => {
    const archived = await open({ server: server({ archived: true }) });
    press('More for New website');
    await screen.findByRole('menu');
    expect(screen.queryByRole('menuitem', { name: 'Paste tasks…' })).toBeNull();
    archived.unmount();
    await open({ server: server({ own_role: 'editor' }), make: false }, '&view=list');
    expect(screen.getByRole('button', { name: 'More for New website' })).toBeTruthy();
    press('History');
    await waitFor(() => expect(screen.queryByRole('button', { name: /^View: / })).toBeNull());
    press('More for New website');
    const entries = within(await screen.findByRole('menu')).getAllByRole('menuitem');
    expect(entries.map((entry) => entry.textContent)).toEqual(['Marked periods']);
  });
});

describe('from another plan', () => {
  const RISK = { key: 'risk', label: 'Risk', type: 'text' };
  const tasks: Task[] = [
    taskOut(61, { name: 'Shop', group: true, note: 'By May' }),
    taskOut(62, { name: 'Shelves', parent_id: taskId(61), status: 'doing', progress: 20, fields: { risk: 'high' } }),
    taskOut(63, { name: 'Till', parent_id: taskId(61), fields: { risk: 'low', cost: 5 } }),
  ];
  function copied(these: readonly Task[] = tasks) {
    const t = withWords(createAppTranslator('en').t, 'en', {});
    const from: CopiedFrom = {
      unit: 'day',
      zone: 'UTC',
      today: '2027-03-10',
      byId: new Map(tasks.map((task) => [task.id, task])),
      links: [{ id: taskId(70), source_id: taskId(62), target_id: taskId(63), type: 'fs', lag: 0, broken: false }],
      says: { yes: 'yes', no: 'no' },
    };
    const columns = pasteColumns({ t, unit: 'day' }, settingsOut({ statuses: STATUSES, fields: [COST, RISK] }));
    const { text, own } = writeCopied(these, columns, 'en', from);
    return { 'text/plain': text, [OWN]: own };
  }

  it('brings links and notes, and lists once what this plan doesn’t have', async () => {
    const { api } = await open();
    act(() => void paste(copied()));
    await dialog();
    expect(screen.getByText('“Risk” isn’t a field here. 2 values stay out.')).toBeTruthy();
    expect(screen.getByText('These come along: 1 link, 1 note.')).toBeTruthy();
    // Our own format says itself what is what.
    expect(screen.queryByRole('checkbox', { name: 'The first line is a header' })).toBeNull();
    press('Add 3 tasks');
    await closed();
    const [sent = []] = operations(api);
    expect(sent.map(({ op }) => op)).toEqual(['task.add', 'task.add', 'task.add', 'task.change', 'link.add']);
    expect(sent[1]).toMatchObject({ name: 'Shelves', status: 'doing', progress: 20 });
    expect(sent[3]).toMatchObject({ note: 'By May' });
    expect(names()).toEqual(['House', 'Roof', 'Walls', 'Paint', 'Shop', 'Shelves', 'Till']);
  });

  it('says what moves along by a link with a task dated before the plan starts', async () => {
    await open();
    const [shelves, till] = tasks.slice(1).map((task) => ({ ...task, start: '2026-11-03', end: '2026-11-04' }));
    act(() => void paste(copied([{ ...(shelves as Task), status: 'todo', progress: 0 }, till as Task])));
    await dialog();
    screen.getByText(
      '“Shelves” is dated before the plan starts on Mar 1, 2027: it will stand there. What is linked to it moves too.',
    );
    expect(table(FOUND).map((row) => row[1])).toEqual(['Start', 'Nov 3, 2026 → Mar 1, 2027', 'By its links']);
  });

  it('names what one change has no room for', async () => {
    await open();
    const many = Array.from({ length: 2000 }, (_, n) => taskOut(1000 + n, { name: `T${n}`, milestone: true }));
    const gates = many.map((task, n) => ({ ...task, milestone_at: n === 0 ? ('start' as const) : ('end' as const) }));
    act(() => void paste(copied(gates)));
    await dialog();
    screen.getByText('There are too many at once. On 1 task this is missing: milestone at start of the day.');
  });

  it('needs no word on indents: its tasks say themselves what they are in', async () => {
    await open();
    act(() => void paste(copied(tasks.slice(1))));
    await dialog();
    expect(table(FOUND).slice(1)).toHaveLength(2);
    expect(screen.queryByText(/^All on one level/)).toBeNull();
  });

  it('does so through the menu’s field too, until the text there is changed', async () => {
    await open();
    const field = await fromMenu();
    const carried = copied();
    act(() => {
      field.focus();
      // The field takes the text itself, as the browser puts it there.
      expect(paste(carried)).toBe(false);
      fireEvent.change(field, { target: { value: carried['text/plain'] } });
    });
    await screen.findByText('“Risk” isn’t a field here. 2 values stay out.');
    fireEvent.change(field, { target: { value: 'Shop' } });
    await waitFor(() => expect(table(FOUND).slice(1)).toEqual([['Shop']]));
    expect(screen.queryByText(/isn’t a field here/)).toBeNull();
  });
});

describe('into the cells', () => {
  it('goes down the rows that are seen, after asking, and one undo takes it back', async () => {
    const { api } = await open();
    act(() => {
      chart().folded = [];
    });
    cell(2, 'field:cost');
    act(() => void paste('1200,5\r\nmany\r\n7\r\n'));
    await dialog();
    const into = screen.getByRole('radio', { name: 'Write into the cells from “Roof”, “Cost”' }) as HTMLInputElement;
    expect(into.checked).toBe(true);
    expect(screen.getByText('2 cells change.')).toBeTruthy();
    expect(table('What changes')).toEqual([
      ['Task', 'Cost'],
      ['Roof', '30 → 1,200.5'],
      ['Paint', '7'],
    ]);
    expect(table(UNREAD)[1]).toEqual(['2, Walls', 'Cost', 'many', 'Not a number']);
    press('Write 2 cells');
    await closed();
    expect(operations(api)).toEqual([
      [
        { op: 'task.change', id: taskId(2), version: 1, fields: { cost: 1200.5 } },
        { op: 'task.change', id: taskId(6), version: 1, fields: { cost: 7 } },
      ],
    ]);
    const said = await screen.findByText('Wrote 2 cells.');
    fireEvent.click(within(said.closest('.MuiAlert-root') as HTMLElement).getByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(api.server.tasks.get(taskId(2))?.fields).toEqual({ cost: 30 }));
  });

  it('says that an empty cell changes nothing, where that is so', async () => {
    await open();
    const hint = 'Where a copied cell is empty, the cell here stays as it is.';
    cell(2, 'field:cost');
    act(() => void paste('\r\n7\r\n'));
    await dialog();
    expect(screen.getByText(hint)).toBeTruthy();
    press('Cancel');
    await closed();
    act(() => void paste('5\r\n7\r\n'));
    await dialog();
    expect(screen.queryByText(hint)).toBeNull();
  });

  it('stays with its rows when the one it begins at is deleted meanwhile', async () => {
    const { api } = await open();
    cell(2, 'field:cost');
    act(() => void paste('5\r\n7\r\n'));
    await dialog();
    await remove(api, 2);
    await waitFor(() =>
      expect(table('What changes')).toEqual([
        ['Task', 'Cost'],
        ['Walls', '7'],
      ]),
    );
    expect(table(UNREAD)[1]).toEqual(['1', '', '5', 'This task was deleted meanwhile']);
    expect(screen.getByRole('radio', { name: 'Write into the cells from “Roof”, “Cost”' })).toBeTruthy();
  });

  it('can become new tasks all the same', async () => {
    await open();
    cell(2, 'field:cost');
    act(() => void paste('A\nB'));
    await dialog();
    fireEvent.click(screen.getByRole('radio', { name: 'Add as new tasks' }));
    expect(table(FOUND).slice(1)).toEqual([['A'], ['B']]);
    expect(screen.getByRole('button', { name: 'Add 2 tasks' })).toBeTruthy();
  });

  it('takes one value into one cell without a dialog, and says what it can’t read', async () => {
    const { api } = await open();
    cell(3, 'field:cost');
    act(() => void paste('1,200.5\n'));
    await screen.findByText('“Walls”, “Cost”: 1,200.5.');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(operations(api)).toEqual([[{ op: 'task.change', id: taskId(3), version: 1, fields: { cost: 1200.5 } }]]);
    act(() => void paste('many'));
    await screen.findByText('“many” wasn’t written into “Walls”, “Cost”: Not a number.');
    // A group has the sum of what is in it.
    cell(1, 'field:cost');
    act(() => void paste('5'));
    await screen.findByText('“5” wasn’t written into “House”, “Cost”: Nothing can be entered here.');
    expect(operations(api)).toHaveLength(1);
  });
});

describe('what the server says', () => {
  const pasteOne = async () => {
    act(() => void paste('Cellar\nLoft'));
    await dialog();
    press('Add 2 tasks');
  };
  /** Answers a change as the server does that couldn't put these where they were to go. */
  const holding = (api: World, ...names: string[]) =>
    api.route(CHANGES, (request) => {
      const { id, operations: sent } = request.body as { id: string; operations: never[] };
      const notes = names.map((name, n) =>
        n % 2 === 0
          ? { code: 'products.gantt_held_by_plan', task_id: taskId(n), params: { name } }
          : { code: 'products.gantt_held_by_link', task_id: taskId(n), params: { name, by: 'Dig' } },
      );
      return json({ ...api.server.change('u-alice', id, sent), notes });
    });
  const CANT =
    '“Cellar” can’t be there: that’s before the plan starts or after it ends. It’s now as close as the plan allows.';

  it('of dates that didn’t hold is said after new tasks, the first in words and the rest counted', async () => {
    const { api } = await open();
    holding(api, 'Cellar');
    await pasteOne();
    await closed();
    await screen.findByText(`Added 2 tasks. ${CANT}`);
    holding(api, 'Cellar', 'Loft', 'Roof');
    await pasteOne();
    await closed();
    await screen.findByText(`Added 2 tasks. ${CANT} 2 more tasks aren’t at the given date either.`);
  });

  it('of dates that didn’t hold is said after several cells, and after one, with the day it is at', async () => {
    const { api } = await open();
    holding(api, 'Cellar', 'Loft');
    cell(2, 'start');
    act(() => void paste('2027-03-08\n2027-03-09'));
    await dialog();
    press('Write 2 cells');
    await closed();
    await screen.findByText(`Wrote 2 cells. ${CANT} 1 more task isn’t at the given date either.`);
    api.route(CHANGES, (request) => {
      const { id } = request.body as { id: string };
      // A link keeps it on March 4.
      const held = [{ op: 'task.place', id: taskId(6), version: 1, start: '2027-03-04' }] as const;
      const notes = [{ code: 'products.gantt_held_by_link', task_id: taskId(6), params: { name: 'Paint', by: 'Dig' } }];
      return json({ ...api.server.change('u-alice', id, held), notes });
    });
    cell(6, 'start');
    act(() => void paste('2027-03-02'));
    await screen.findByText(
      '“Paint”, “Start”: Mar 4, 2027. “Paint” can’t be there because of its link with “Dig”. ' +
        'It’s now as close as the link allows.',
    );
  });

  it('of dates that didn’t hold is said when the answer comes late too', async () => {
    const { api } = await open();
    let lost = true;
    api.route(CHANGES, (request) => {
      if (lost) throw new TypeError('Failed to fetch');
      const { id, operations: sent } = request.body as { id: string; operations: never[] };
      const notes = [{ code: 'products.gantt_held_by_plan', task_id: taskId(1), params: { name: 'Cellar' } }];
      return json({ ...api.server.change('u-alice', id, sent), notes });
    });
    await pasteOne();
    await screen.findByText(/^No answer yet/);
    lost = false;
    act(() => void window.dispatchEvent(new Event('online')));
    await closed();
    await screen.findByText(`Added 2 tasks. ${CANT}`);
    // By then the dialog may have been closed.
    lost = true;
    await pasteOne();
    await screen.findByText(/^No answer yet/);
    fireEvent.click(screen.getAllByRole('button', { name: 'Close' }).at(-1) as HTMLElement);
    await closed();
    await waitFor(() => expect(screen.queryByText(`Added 2 tasks. ${CANT}`)).toBeNull());
    lost = false;
    act(() => void window.dispatchEvent(new Event('online')));
    await screen.findByText(`Added 2 tasks. ${CANT}`);
  });

  it('stands at the row it is about, and nothing is lost', async () => {
    const { api } = await open();
    const errors = [{ code: 'value.invalid', path: ['body', 'operations', 1, 'name'], params: {} }];
    api.route(CHANGES, () => refused(422, 'validation_failed', { errors }));
    await pasteOne();
    await screen.findByText(/^“Loft”: /);
    const row = screen.getByRole('table', { name: FOUND }).querySelector('tr:has([data-refused])');
    expect(row?.textContent).toContain('Loft');
    expect(screen.getByRole('button', { name: 'Add 2 tasks' }).hasAttribute('disabled')).toBe(false);
  });

  it('is said in one sentence where it is about many, such as that the plan is full', async () => {
    const { api } = await open();
    const errors = [0, 1].map((n) => ({
      code: 'products.gantt_plan_full',
      path: ['body', 'operations', n, 'id'],
      params: { max: 5000 },
    }));
    api.route(CHANGES, () => refused(422, 'validation_failed', { errors }));
    await pasteOne();
    expect(await screen.findAllByText(/^“Cellar”: /)).toHaveLength(1);
    expect(screen.queryByText(/^“Loft”: /)).toBeNull();
    expect(screen.getByRole('table', { name: FOUND }).querySelectorAll('[data-refused]')).toHaveLength(2);
  });

  it('is kept without a connection, only to read, and a second try has the same ids', async () => {
    const { api } = await open();
    let lost = true;
    api.route(CHANGES, (request) => {
      if (lost) throw new TypeError('Failed to fetch');
      const { id, operations: sent } = request.body as { id: string; operations: never[] };
      return json(api.server.change('u-alice', id, sent));
    });
    await pasteOne();
    await screen.findByText(/^No answer yet/);
    expect(screen.queryByRole('button', { name: /^Add/ })).toBeNull();
    lost = false;
    act(() => void window.dispatchEvent(new Event('online')));
    await closed();
    await screen.findByText('Added 2 tasks.');
    expect(new Set(operations(api).map((each) => JSON.stringify(each))).size).toBe(1);
    expect(names().filter((name) => name === 'Cellar')).toHaveLength(1);
  });

  it('opens it again when it refuses late', async () => {
    const { api } = await open();
    let lost = true;
    api.route(CHANGES, () => {
      if (lost) throw new TypeError('Failed to fetch');
      return refused(422, 'validation_failed', {
        errors: [{ code: 'value.invalid', path: ['body', 'operations', 0, 'name'], params: {} }],
      });
    });
    await pasteOne();
    await screen.findByText(/^No answer yet/);
    lost = false;
    act(() => void window.dispatchEvent(new Event('online')));
    await screen.findByText(/^“Cellar”: /);
    expect(screen.getByRole('button', { name: 'Add 2 tasks' })).toBeTruthy();
  });
});
