/**
 * What pasted rows become in a plan (M12 spec §5.1): tasks in the plan's own terms with what can't be as it was given,
 * the one change that adds them, and the cells of tasks that are there already.
 */
import { describe, expect, it } from 'vitest';
import { createAppTranslator } from '../src/i18n';
import { copiedCell } from '../src/products/gantt/copy-rows';
import { type CopiedFrom, readOwn, writeCopied } from '../src/products/gantt/copy-write';
import type { Operation, Plan, Task, TaskLink } from '../src/products/gantt/data';
import { intoCells } from '../src/products/gantt/paste-cells';
import { pasteColumns } from '../src/products/gantt/paste-columns';
import { addOperations, bare, cellText, fromText, type NewLink, type NewTask } from '../src/products/gantt/paste-make';
import { fromOwn } from '../src/products/gantt/paste-own';
import { readPasted } from '../src/products/gantt/paste-read';
import { movedIn, type RunsFrom } from '../src/products/gantt/paste-stands';
import type { Key } from '../src/products/gantt/rows';
import { addDays } from '../src/products/gantt/task-form';
import { type Words, withWords } from '../src/products/gantt/words';
import { STATUSES, settingsOut, taskId, taskOut } from './gantt';

const FIELDS: Plan['settings']['fields'] = [
  { key: 'cost', label: 'Cost', type: 'number' },
  { key: 'owner', label: 'Owner', type: 'text' },
  {
    key: 'risk',
    label: 'Risk',
    type: 'select',
    options: [
      { value: 'low', label: 'Low' },
      { value: 'high', label: 'High' },
    ],
  },
];
const settings = settingsOut({ statuses: STATUSES, fields: FIELDS });

const words = (tag: 'en' | 'de' = 'en', unit: 'day' | 'time' = 'day'): Words => ({
  t: withWords(createAppTranslator(tag).t, tag, {}),
  tag,
  unit,
  zone: 'Europe/Berlin',
  today: unit === 'time' ? '2027-03-10T08:00:00Z' : '2027-03-10',
});
const SHOWN: Key[] = ['number', 'name', 'start', 'end', 'duration', 'progress', 'status'];

function read(text: string, said = words(), of = settings) {
  const pasted = readPasted(text, pasteColumns(said, of, SHOWN, true), said.tag);
  return fromText(pasted, text, said, of);
}
const lines = (...rows: string[][]) => rows.map((cells) => cells.join('\t')).join('\r\n');
const ids = (count: number) => Array.from({ length: count }, (_, n) => taskId(100 + n));
const END = { parent: null } as const;
const sent = (tasks: readonly NewTask[], place: Parameters<typeof addOperations>[2] = END) =>
  addOperations(tasks, ids(tasks.length), place).operations;

describe('text from a spreadsheet', () => {
  it('becomes one `task.add` a row, parents first, with dates as the server takes them', () => {
    const german = words('de');
    const made = read(
      lines(
        ['Vorgang', 'Anfang', 'Ende', 'Fortschritt'],
        ['Rohbau', '01.03.2027', '12.03.2027', '40%'],
        ['  Keller', '01.03.2027', '05.03.2027', '100%'],
        ['  Wände', '08.03.2027', '12.03.2027', '0%'],
        ['Dach', '15.03.2027', '', ''],
      ),
      german,
    );
    expect(made.problems).toEqual([]);
    expect(made.found).toEqual(['name', 'start', 'end', 'progress']);
    const [house, cellar, walls, roof] = ids(4);
    expect(sent(made.tasks)).toEqual([
      // A group takes its dates and its progress from what is in it.
      { op: 'task.add', id: house, name: 'Rohbau' },
      {
        op: 'task.add',
        id: cellar,
        parent_id: house,
        name: 'Keller',
        start: '2027-03-01',
        end: '2027-03-06',
        progress: 100,
      },
      {
        op: 'task.add',
        id: walls,
        parent_id: house,
        name: 'Wände',
        start: '2027-03-08',
        end: '2027-03-13',
        progress: 0,
      },
      { op: 'task.add', id: roof, name: 'Dach', start: '2027-03-15' },
    ]);
    const shown = made.tasks.map((task) => made.found.map((key) => cellText(german, settings, task, key)));
    expect(shown).toEqual([
      ['Rohbau', '', '', ''],
      ['Keller', '01.03.2027', '05.03.2027', '100\u00a0%'],
      ['Wände', '08.03.2027', '12.03.2027', '0\u00a0%'],
      // As it will be: without a length it is a day long.
      ['Dach', '15.03.2027', '15.03.2027', ''],
    ]);
  });

  it('says what contradicts itself, with the row, and leaves it out', () => {
    const made = read(
      lines(
        ['Task', 'Start', 'End', 'Duration', 'Progress', 'Status'],
        ['Back', '2027-03-10', '2027-03-08', '', '', ''],
        [''],
        ['Long', '2027-03-01', '2027-03-05', '9', '', ''],
        ['Right', '2027-03-01', '2027-03-05', '5', '', ''],
        ['Half', '', '', '2', '40%', 'Done'],
        ['Gate', '2027-03-09', '2027-03-09', '0', '50%', ''],
      ),
    );
    expect(made.problems).toEqual([
      { row: 2, name: 'Back', column: 'end', text: 'Mar 8, 2027', why: 'before' },
      { row: 4, name: 'Long', column: 'duration', text: '9 days', why: 'length' },
      { row: 6, name: 'Half', column: 'progress', text: '40%', why: 'finished' },
      { row: 7, name: 'Gate', column: 'progress', text: '50%', why: 'reached' },
    ]);
    const [back, long, right, half, gate] = ids(5);
    expect(sent(made.tasks)).toEqual([
      { op: 'task.add', id: back, name: 'Back', start: '2027-03-10' },
      { op: 'task.add', id: long, name: 'Long', start: '2027-03-01', end: '2027-03-06' },
      { op: 'task.add', id: right, name: 'Right', start: '2027-03-01', end: '2027-03-06' },
      // The others have dates: one without any stays among those without a date, and not at the plan's start.
      { op: 'task.add', id: half, name: 'Half', duration: 2, unscheduled: true, status: 'done' },
      { op: 'task.add', id: gate, name: 'Gate', milestone: true, start: '2027-03-09' },
    ]);
  });

  it('doesn’t call lengths wrong that were counted in working days', () => {
    const made = read(
      lines(['Aufgabe', 'Start', 'Ende', 'Dauer'], ['Bau', '1.3.2027', '12.3.2027', '10 Arbeitstage']),
      words('de'),
    );
    expect(made.problems).toEqual([]);
    expect(sent(made.tasks)).toEqual([
      { op: 'task.add', id: ids(1)[0], name: 'Bau', start: '2027-03-01', end: '2027-03-13' },
    ]);
  });

  it('places names alone as a new task is', () => {
    const made = read('One\nTwo\n\n');
    expect(made.found).toEqual(['name']);
    expect(sent(made.tasks)).toEqual(ids(2).map((id, n) => ({ op: 'task.add', id, name: ['One', 'Two'][n] })));
  });

  it('reads times by the plan’s clock, and a day alone as all of it', () => {
    const made = read(
      lines(
        ['Task', 'Start', 'End', 'Deadline'],
        ['Setup', '2027-03-01 08:00', '2027-03-01 10:30', '2027-03-02'],
        ['Fair', '2027-03-02', '2027-03-03', ''],
        ['Short', '2027-03-04 09:00', '', ''],
      ),
      words('en', 'time'),
    );
    expect(made.problems).toEqual([]);
    expect(sent(made.tasks)).toMatchObject([
      {
        start: '2027-03-01T07:00:00.000Z',
        end: '2027-03-01T09:30:00.000Z',
        deadline: '2027-03-02T23:00:00.000Z',
      },
      { start: '2027-03-01T23:00:00.000Z', end: '2027-03-03T23:00:00.000Z' },
      { start: '2027-03-04T08:00:00.000Z' },
    ]);
    expect(cellText(words('en', 'time'), settings, made.tasks[2] as NewTask, 'duration')).toBe('5 min');
  });

  it('keeps of a group what is its own, and names the problems of its cells by their row', () => {
    const made = read(
      lines(
        ['Task', 'Deadline', 'Cost', 'Owner', 'Parked', 'Slack', '#'],
        ['House', '2027-04-01', '900', 'Ada', 'yes', '3', '1'],
        ['  Roof', 'soon', '400', 'Ben', '', '', '1.1'],
      ),
    );
    expect(made.problems).toEqual([{ row: 3, name: 'Roof', column: 'deadline', text: 'soon', why: 'date' }]);
    expect(made.found).toEqual(['name', 'deadline', 'parked', 'field:cost', 'field:owner']);
    expect(made.workedOut).toEqual(['number', 'slack']);
    const [house, roof] = ids(2);
    expect(sent(made.tasks)).toEqual([
      { op: 'task.add', id: house, name: 'House', deadline: '2027-04-01', fields: { owner: 'Ada' } },
      { op: 'task.add', id: roof, parent_id: house, name: 'Roof', fields: { cost: 400, owner: 'Ben' } },
      // `task.add` can't park: the same change does, right after it.
      { op: 'task.change', id: house, version: 1, parked: true },
    ]);
  });
});

describe('where they go', () => {
  const rows = read('One\n  Inner\nTwo').tasks;
  const [one, inner, two] = ids(3);

  it('at the end, into a group, or right after a task and one after the other', () => {
    expect(sent(rows)).toEqual([
      { op: 'task.add', id: one, name: 'One' },
      { op: 'task.add', id: inner, parent_id: one, name: 'Inner' },
      { op: 'task.add', id: two, name: 'Two' },
    ]);
    expect(sent(rows, { parent: taskId(1) })).toMatchObject([
      { id: one, parent_id: taskId(1) },
      { id: inner, parent_id: one },
      { id: two, parent_id: taskId(1) },
    ]);
    expect(sent(rows, { parent: taskId(1), after: taskId(2) })).toEqual([
      { op: 'task.add', id: one, parent_id: taskId(1), after_id: taskId(2), name: 'One' },
      { op: 'task.add', id: inner, parent_id: one, name: 'Inner' },
      { op: 'task.add', id: two, parent_id: taskId(1), after_id: one, name: 'Two' },
    ]);
  });
});

/** House (Cellar → Walls, held by it; Gate), copied out of a plan. */
const house: Task[] = [
  taskOut(1, { name: 'House', group: true, status: null, note: 'Two floors', color: '#2e7d32', totals: { cost: 5 } }),
  taskOut(2, {
    name: 'Cellar',
    parent_id: taskId(1),
    duration: 5,
    end: '2027-03-06',
    last_day: '2027-03-05',
    bound: '2027-03-01',
    progress: 100,
    status: 'done',
    fields: { cost: 5, risk: 'high' },
  }),
  taskOut(3, {
    name: 'Walls',
    parent_id: taskId(1),
    start: '2027-03-08',
    end: '2027-03-11',
    last_day: '2027-03-10',
    duration: 3,
    bound: null,
    deadline: '2027-03-12',
    status: 'review',
    parked: true,
  }),
  taskOut(4, {
    name: 'Gate',
    parent_id: taskId(1),
    milestone: true,
    milestone_at: 'start',
    duration: 0,
    start: '2027-03-15',
    end: '2027-03-15',
    last_day: '2027-03-15',
    bound: '2027-03-15',
  }),
];
const LINKS = [
  { id: taskId(70), source_id: taskId(2), target_id: taskId(3), type: 'fs' as const, lag: 2, broken: false },
  { id: taskId(71), source_id: taskId(3), target_id: taskId(4), type: 'fs' as const, lag: 1, broken: false },
];

function copied(tasks: readonly Task[], said = words(), of = settings) {
  const from: CopiedFrom = {
    ...said,
    links: LINKS,
    byId: new Map(tasks.map((task) => [task.id, task])),
    says: { yes: 'yes', no: 'no' },
  };
  const own = readOwn(writeCopied(tasks, pasteColumns(said, of), said.tag, from).own);
  if (!own) throw new Error('not read');
  return own;
}

describe('from another plan', () => {
  const review = { key: 'review', name: 'In review', color: '#000000', category: 'doing' as const };
  const there = settingsOut({ statuses: [...STATUSES, review], fields: FIELDS });
  const into = (
    own: ReturnType<typeof copied>,
    said = words(),
    of = there,
    direction: 'forward' | 'backward' = 'forward',
  ) => fromOwn(own, pasteColumns(said, of, [], true), said, of, direction);

  it('takes links, notes, colors, milestones, what is parked and the progress along', () => {
    const made = into(copied(house, words(), there));
    expect(made.left).toEqual([]);
    const [group, cellar, walls, gate] = ids(4);
    const { operations } = addOperations(made.tasks, ids(4), END, made.links);
    expect(operations.slice(0, 7)).toEqual([
      { op: 'task.add', id: group, name: 'House', color: '#2e7d32' },
      {
        op: 'task.add',
        id: cellar,
        parent_id: group,
        name: 'Cellar',
        start: '2027-03-01',
        duration: 5,
        status: 'done',
        progress: 100,
        fields: { cost: 5, risk: 'high' },
      },
      // Only the link held it there, and holds it there again: it still follows the one before it.
      {
        op: 'task.add',
        id: walls,
        parent_id: group,
        name: 'Walls',
        duration: 3,
        deadline: '2027-03-12',
        status: 'review',
        progress: 0,
      },
      {
        op: 'task.add',
        id: gate,
        parent_id: group,
        name: 'Gate',
        milestone: true,
        start: '2027-03-15',
        status: 'todo',
        progress: 0,
      },
      { op: 'task.change', id: walls, version: 1, parked: true },
      { op: 'task.change', id: gate, version: 1, milestone_at: 'start' },
      { op: 'task.change', id: group, version: 1, note: 'Two floors' },
    ]);
    expect(operations.slice(7)).toEqual([
      { op: 'link.add', id: expect.any(String), source_id: cellar, target_id: walls, type: 'fs', lag: 2 },
      { op: 'link.add', id: expect.any(String), source_id: walls, target_id: gate, type: 'fs', lag: 1 },
    ]);
  });

  it('finds statuses and fields by their key, else by their name, and names once what isn’t there', () => {
    const own = copied(house, words(), there);
    const other = settingsOut({
      statuses: [...STATUSES, { ...review, key: 'check', name: 'in review' }],
      fields: [
        { key: 'danger', label: 'Risk', type: 'select', options: [{ value: 'h', label: 'high' }] },
        { key: 'cost', label: 'Cost', type: 'text' },
      ],
    });
    const made = into(own, words(), other);
    expect(made.tasks.map(({ status }) => status)).toEqual([null, 'done', 'check', 'todo']);
    expect(made.tasks[1]?.fields).toEqual({ danger: 'h' });
    expect(made.left).toEqual([{ why: 'kind', name: 'Cost', count: 1 }]);
    const bare = into(own, words(), settingsOut({ statuses: STATUSES }));
    expect(bare.left).toEqual([
      { why: 'field', name: 'Cost', count: 1 },
      { why: 'field', name: 'Risk', count: 1 },
      { why: 'status', name: 'In review', count: 1 },
    ]);
    // Without its status a task has the one that fits its progress.
    expect(bare.tasks[2]).toMatchObject({ status: null, progress: 0 });
  });

  it('turns days into times, and says that hours are no days', () => {
    const times = words('en', 'time');
    const made = into(copied(house, words(), there), times);
    expect(made.left).toEqual([]);
    expect(sent(made.tasks)[1]).toMatchObject({ start: '2027-02-28T23:00:00.000Z', duration: 7200 });
    expect(made.links[0]?.lag).toBe(2880);
    const hours = [
      taskOut(2, {
        name: 'Setup',
        start: '2027-03-01T07:00:00Z',
        end: '2027-03-03T09:30:00Z',
        last_day: null,
        duration: 3030,
      }),
      taskOut(3, {
        name: 'Fair',
        start: '2027-03-04T23:00:00Z',
        end: '2027-03-06T23:00:00Z',
        last_day: null,
        duration: 2880,
      }),
    ];
    const back = into(copied(hours, times, there));
    expect(back.left).toEqual([
      { why: 'hours', name: '', count: 1 },
      { why: 'lag', name: '', count: 1 },
    ]);
    // It still takes the days it is on.
    expect(sent(back.tasks)).toMatchObject([
      { start: '2027-03-01', end: '2027-03-04' },
      { start: '2027-03-05', duration: 2 },
    ]);
    expect(back.links[0]?.lag).toBe(0);
  });

  it('leaves out of one change what has no room in it, notes alone first, and counts it', () => {
    const many = Array.from({ length: 1999 }, (_, n) =>
      taskOut(1000 + n, { name: `T${n}`, ...(n < 3 && { note: 'Look' }) }),
    );
    const from: CopiedFrom = {
      ...words(),
      byId: new Map(many.map((task) => [task.id, task])),
      says: { yes: 'yes', no: 'no' },
      links: [{ id: taskId(1), source_id: taskId(1000), target_id: taskId(1001), type: 'fs', lag: 0, broken: false }],
    };
    const own = readOwn(writeCopied(many, pasteColumns(words(), there), 'en', from).own);
    const made = into(own as NonNullable<typeof own>);
    const { operations, left } = addOperations(made.tasks, ids(1999), END, made.links);
    expect(operations).toHaveLength(2000);
    // A link decides where a task stands.
    expect(operations.at(-1)?.op).toBe('link.add');
    expect(left).toEqual([{ why: 'details', name: '', missing: ['note'], count: 3 }]);
  });

  it('rather keeps what is parked or fixed than a note, and says all that is missing', () => {
    const named = (name: string, more: Partial<NewTask> = {}): NewTask => ({ ...bare(0, name, false), ...more });
    const filler = Array.from({ length: 1995 }, (_, n) => named(`T${n}`));
    const tasks = [
      named('Noted', { note: 'Look' }),
      named('Parked', { parked: true, note: 'Later' }),
      named('Fixed', { fixed: true }),
      ...filler,
    ];
    const two = addOperations(tasks, ids(tasks.length), END);
    expect(two.operations.slice(-2)).toMatchObject([{ parked: true, note: 'Later' }, { fixed: true }]);
    expect(two.about.slice(-2)).toEqual([1, 2]);
    expect(two.left).toEqual([{ why: 'details', name: '', missing: ['note'], count: 1 }]);
    const none = addOperations([...tasks, named('A'), named('B')], ids(2000), END);
    expect(none.left).toEqual([{ why: 'details', name: '', missing: ['note', 'parked', 'fixed'], count: 3 }]);
    // Then the links, then the notes, each about its own task.
    const link = (n: number): NewLink => ({ id: taskId(n), source: 3, target: n, type: 'fs', lag: 0 });
    const some = tasks.slice(0, 1996);
    const tied = addOperations(some, ids(1996), END, [link(4), link(5)]);
    expect(tied.operations.slice(-4).map(({ op }) => op)).toEqual([
      ...Array(2).fill('task.change'),
      'link.add',
      'link.add',
    ]);
    expect([tied.about.slice(-4), tied.left]).toEqual([
      [1, 2, 4, 5],
      [{ why: 'details', name: '', missing: ['note'], count: 1 }],
    ]);
    const three = addOperations(some.slice(0, 1995), ids(1995), END, [link(4), link(5)]);
    expect([three.operations.length, three.about.slice(-5), three.left]).toEqual([2000, [1, 2, 0, 4, 5], []]);
    const four = addOperations(some, ids(1996), END, [link(4), link(5), link(6)]);
    expect(four.left.map(({ why, count }) => [why, count])).toEqual([
      ['details', 1],
      ['links', 1],
    ]);
  });
});

describe('dates that the plan has no place for', () => {
  const from = (anchor: string, direction: 'forward' | 'backward' = 'forward') => ({ anchor, direction });
  const moved = (
    made: { tasks: readonly NewTask[]; links?: NewLink[] },
    plan: ReturnType<typeof from>,
    said = words(),
  ) => movedIn(made.tasks, made.links ?? [], plan, said.unit, settings);

  it('stand at its start, each with its length, but for what has started, is done or has none', () => {
    const made = read(
      lines(
        ['Task', 'Start', 'End', 'Progress', 'Status'],
        ['Dig', '2026-11-03', '2026-11-05', '', ''],
        ['Pour', '2026-11-06', '2026-11-20', '40%', ''],
        ['Order', '2026-11-06', '', '', 'Done'],
        ['Paint', '2027-03-01', '2027-03-02', '', ''],
        ['Ends in it', '2027-02-27', '2027-03-03', '', ''],
        ['Later', '', '', '', ''],
      ),
    );
    expect(moved(made, from('2027-03-01'))).toEqual({
      stands: new Map([
        [0, { start: '2027-03-01', end: '2027-03-04' }],
        [4, { start: '2027-03-01', end: '2027-03-06' }],
      ]),
      held: [0, 4],
    });
    expect(moved(made, from('2026-11-03')).held).toEqual([]);
  });

  it('stand at its end if it’s planned back, whose last day is the one before', () => {
    const made = read(
      lines(['Task', 'Start', 'End'], ['Dig', '2027-06-28', '2027-06-30'], ['Gate', '2027-07-02', '2027-07-05']),
    );
    expect(moved(made, from('2027-07-01', 'backward'))).toEqual({
      stands: new Map([[1, { start: '2027-06-27', end: '2027-07-01' }]]),
      held: [1],
    });
  });

  it('go by the moment in a plan of times, and a milestone without a length', () => {
    const times = words('en', 'time');
    const made = read(
      lines(
        ['Task', 'Start', 'End', 'Milestone'],
        ['Dig', '2027-03-01 07:00', '2027-03-01 09:00', ''],
        ['Gate', '2027-03-01 07:30', '', 'yes'],
      ),
      times,
    );
    expect(moved(made, from('2027-03-01T07:00:00Z'), times).stands).toEqual(
      new Map([
        [0, { start: '2027-03-01T07:00:00.000Z', end: '2027-03-01T09:00:00.000Z' }],
        [1, { start: '2027-03-01T07:00:00.000Z', end: '2027-03-01T07:00:00.000Z' }],
      ]),
    );
    expect(moved(made, from('2027-03-01T06:00:00Z'), times).held).toEqual([]);
  });

  it('are none for what is parked, by itself, in its group or where it goes', () => {
    const made = read(
      lines(
        ['Task', 'Start', 'End', 'Parked'],
        ['Group', '', '', 'yes'],
        ['  Dig', '2026-11-03', '2026-11-05', ''],
        ['Pour', '2026-11-03', '2026-11-05', 'yes'],
        ['Paint', '2026-11-03', '2026-11-05', ''],
      ),
    );
    expect(moved(made, from('2027-03-01')).held).toEqual([3]);
    expect(movedIn(made.tasks, [], from('2027-03-01'), 'day', settings, true).held).toEqual([]);
  });

  it('leave what hangs on them by links to those links, through groups too', () => {
    const at = (level: number, name: string, start: string | null, more: Partial<NewTask> = {}): NewTask => ({
      ...bare(level, name, start === null),
      start,
      end: start && addDays(start, 2),
      sends: { duration: 2 },
      ...more,
    });
    const tasks = [
      at(0, 'Phase', null),
      at(1, 'Dig', '2026-11-03', { sends: { start: '2026-11-03' } }),
      at(0, 'Pour', '2026-11-05'),
      at(0, 'Paint', '2026-11-07', { sends: { start: '2026-11-07' } }),
      at(0, 'Opening', '2027-06-01', { sends: { start: '2027-06-01' } }),
      at(0, 'Started', '2026-11-07', { progress: 10 }),
    ];
    const link = (source: number, target: number): NewLink => ({ id: '', source, target, type: 'fs', lag: 0 });
    const links = [link(0, 2), link(2, 3), link(3, 4), link(3, 5)];
    expect(moved({ tasks, links }, from('2027-03-01'))).toEqual({
      stands: new Map([
        [1, { start: '2027-03-01', end: '2027-03-03' }],
        [2, null],
        [3, null],
      ]),
      held: [1],
    });
    // Nothing moves the first one: what follows it stays too.
    expect(moved({ tasks, links }, from('2026-11-01')).stands).toEqual(new Map());
    // Planned back, it is the other way round.
    expect(moved({ tasks, links }, from('2026-11-08', 'backward'))).toEqual({
      stands: new Map([
        [4, { start: '2026-11-06', end: '2026-11-08' }],
        [3, null],
        [2, null],
      ]),
      held: [4],
    });
  });
});

describe('what one cell says', () => {
  it('goes as it is read, and in quotes only where it would become several cells or a formula', () => {
    const text = (owner: string) => {
      const task = taskOut(6, { fields: { owner } });
      const byId = new Map([[task.id, task]]);
      const shown = { rows: null, found: 1, filtered: false, grouped: false, has: () => true };
      const source = { words: words(), settings, tasks: [task], byId, links: [], shown, columns: SHOWN };
      return copiedCell(task.id, 'field:owner', source)?.text;
    };
    expect(text('Meier, Anna; "Ben"')).toBe('Meier, Anna; "Ben"');
    expect(text('one\ttwo')).toBe('"one\ttwo"');
    expect(text('one\n"two"')).toBe('"one\n""two"""');
    expect(text('=1+1')).toBe("'=1+1");
    expect(text('Anna,=1+1')).toBe('"Anna,=1+1"');
  });
});

describe('into the cells', () => {
  const FROM = { anchor: '2027-03-01', direction: 'forward' as const };
  const tasks = [
    taskOut(1, { name: 'Design', group: true, status: null, totals: { cost: 30 } }),
    taskOut(2, { name: 'Concept', parent_id: taskId(1), fields: { cost: 30 }, status: 'todo' }),
    taskOut(3, { name: 'Screens', parent_id: taskId(1), status: 'todo', version: 7 }),
    taskOut(4, { name: 'Gate', milestone: true, duration: 0, status: 'todo' }),
  ];
  const plan = { byId: new Map(tasks.map((task) => [task.id, task])), links: [] as TaskLink[], settings, ...FROM };
  const all = tasks.map(({ id }) => id);
  const shown: Key[] = [...SHOWN, 'field:cost', 'slack', 'field:owner'];
  const into = (text: string, id: number, key: Key, asked = {}, said = words()) =>
    intoCells(text, { id: taskId(id), key, rows: all }, shown, plan, said, asked);
  const at = (task: number): Pick<Extract<Operation, { op: 'task.change' }>, 'op' | 'id' | 'version'> => ({
    op: 'task.change',
    id: taskId(task),
    version: tasks[task - 1]?.version ?? 0,
  });

  it('goes down the rows, one change a task, and says what was there', () => {
    const made = into('1200,5\r\n800\r\n', 2, 'field:cost', {}, words('de'));
    expect(made?.operations).toEqual([
      { ...at(2), fields: { cost: 1200.5 } },
      { ...at(3), fields: { cost: 800 } },
    ]);
    expect(made?.rows.map(({ task, cells }) => [task.name, cells])).toEqual([
      ['Concept', [{ key: 'field:cost', before: '30', after: '1.200,5' }]],
      ['Screens', [{ key: 'field:cost', before: '', after: '800' }]],
    ]);
    expect(made).toMatchObject({ problems: [], columns: ['field:cost'], count: 2 });
  });

  it('leaves alone what takes nothing and what can’t be read, and says so', () => {
    const made = into('5\t1\tAda\nmany\t2\tBen\n7\t3\t\n\t\tCleo\n9\t\t\n10\t\t', 1, 'field:cost');
    // First what is about many of them: no more than some of the others are shown.
    expect(made?.problems).toEqual([
      { row: null, name: null, column: 'slack', text: '', why: 'locked' },
      { row: 5, name: null, column: null, text: '2', why: 'norow' },
      { row: 1, name: 'Design', column: 'field:cost', text: '5', why: 'locked' },
      { row: 2, name: 'Concept', column: 'field:cost', text: 'many', why: 'number' },
    ]);
    expect(made?.operations).toEqual([
      { ...at(1), fields: { owner: 'Ada' } },
      { ...at(2), fields: { owner: 'Ben' } },
      { ...at(3), fields: { cost: 7 } },
      { ...at(4), fields: { owner: 'Cleo' } },
    ]);
  });

  it('puts dates and lengths where the server takes them, never an end before its start', () => {
    const made = into('2027-03-05\t2027-03-09\n\t2027-02-01\n2027-03-20\t2027-03-21', 2, 'start');
    expect(made?.operations).toEqual([
      { op: 'task.place', id: taskId(2), version: 1, start: '2027-03-05', end: '2027-03-10' },
      { op: 'task.place', id: taskId(4), version: 1, start: '2027-03-20' },
    ]);
    expect(made?.problems).toEqual([
      { row: 2, name: 'Screens', column: 'end', text: '2027-02-01', why: 'before' },
      { row: 3, name: 'Gate', column: 'end', text: '2027-03-21', why: 'locked' },
    ]);
  });

  it('is none for a header, for more columns than there are, and for a column that nobody types into', () => {
    expect(into('Task\tCost\nA\t5', 2, 'field:cost')).toBeNull();
    expect(into('1\t2\t3\t4', 2, 'field:cost')).toBeNull();
    expect(into('5', 2, 'slack')).toBeNull();
    expect(into('5', 2, 'name')).toBeNull();
    expect(into('5', 2, 'number')).toBeNull();
  });

  it('sends nothing for a cell that says it already', () => {
    expect(into('30', 2, 'field:cost')).toMatchObject({ operations: [], count: 0, problems: [] });
  });

  it('doesn’t call a length of nothing a milestone’s', () => {
    expect(into('0', 2, 'duration')?.problems).toEqual([
      { row: 1, name: 'Concept', column: 'duration', text: '0', why: 'duration' },
    ]);
  });

  it('keeps every line at its row when one of them is deleted meanwhile', () => {
    const byId = new Map(plan.byId);
    byId.delete(taskId(2));
    const made = intoCells(
      '\n5\n6',
      { id: taskId(1), key: 'field:cost', rows: all },
      shown,
      { ...plan, byId },
      words(),
    );
    expect(made?.operations).toEqual([{ ...at(3), fields: { cost: 6 } }]);
    expect(made?.problems).toEqual([{ row: 2, name: null, column: null, text: '5', why: 'gone' }]);
    // The first one of them too.
    const first = intoCells('5\n6', { id: taskId(2), key: 'field:cost', rows: all }, shown, { ...plan, byId }, words());
    expect(first?.operations).toEqual([{ ...at(3), fields: { cost: 6 } }]);
  });

  it('says whether an empty cell leaves something as it is', () => {
    expect(into('\n5', 2, 'field:cost')?.blank).toBe(true);
    expect(into('5\n\t', 2, 'field:cost')?.blank).toBe(false);
    expect(into('5\n7', 2, 'field:cost')?.blank).toBe(false);
  });

  it('shows where a date before the plan’s start will put the task, and names it', () => {
    const made = into('2026-11-03\t2026-11-05\n2027-03-08\n2026-11-03', 2, 'start');
    expect(made?.operations[0]).toMatchObject({ start: '2026-11-03', end: '2026-11-06' });
    expect(made?.rows.map(({ cells }) => cells.map(({ before, after }) => [before, after]))).toEqual([
      // It stands at the plan's start, where it is now: no arrow from a day to the same one.
      [
        ['', 'Mar 1, 2027 instead of Nov 3, 2026'],
        ['', 'Mar 3, 2027 instead of Nov 5, 2026'],
      ],
      [['Mar 1, 2027', 'Mar 8, 2027']],
      [['', 'Mar 1, 2027 instead of Nov 3, 2026']],
    ]);
    expect(made?.held).toEqual(['Concept', 'Gate']);
    // One that has started, or starts with the same paste, stays where it is put.
    expect(into('2026-11-03\t2026-11-05\t3\t40%', 2, 'start')?.held).toEqual([]);
    expect(into('2026-11-03\t2026-11-05\t3\t\tDone', 2, 'start')?.held).toEqual([]);
    // What was done before and isn't any more can move again, but not what is only begun.
    const begun = (progress: number, status: string) => {
      const byId = new Map(plan.byId).set(taskId(2), { ...(tasks[1] as Task), progress, status });
      const cells = '2026-11-03\t2026-11-05\t3\t\tTo do';
      return intoCells(cells, { id: taskId(2), key: 'start', rows: all }, shown, { ...plan, byId }, words())?.held;
    };
    expect([begun(100, 'done'), begun(40, 'doing')]).toEqual([['Concept'], []]);
    // An end alone moves no start.
    expect(into('2027-03-09', 2, 'end')?.held).toEqual([]);
    const back = intoCells(
      '2027-03-09',
      { id: taskId(2), key: 'end', rows: all },
      shown,
      { ...plan, anchor: '2027-03-06', direction: 'backward' },
      words(),
    );
    expect([back?.held, back?.rows[0]?.cells[0]?.after]).toEqual([['Concept'], 'Mar 5, 2027 instead of Mar 9, 2027']);
  });

  it('promises no day for what a link holds too, by itself or through its group', () => {
    const link = (source: number, target: number): TaskLink => {
      return {
        id: taskId(90),
        source_id: taskId(source),
        target_id: taskId(target),
        type: 'fs',
        lag: 0,
        broken: false,
      };
    };
    const early = (links: TaskLink[], more: Partial<RunsFrom> = {}) => {
      const rows = { id: taskId(2), key: 'start' as const, rows: all };
      const made = intoCells('2026-11-03\n2027-03-08', rows, shown, { ...plan, links, ...more }, words());
      return [made?.linked, made?.rows[0]?.cells[0]];
    };
    const at = (after: string) => ({ key: 'start', before: '', after });
    const day = at('Mar 1, 2027 instead of Nov 3, 2026');
    const since = at('Not before Mar 1, 2027 instead of Nov 3, 2026');
    expect(early([link(4, 2)])).toEqual([true, since]);
    expect(early([link(4, 1)])).toEqual([true, since]);
    // What follows it, and what holds only another one that can be at its date.
    expect(early([link(2, 4)])).toEqual([false, day]);
    expect(early([link(4, 3)])).toEqual([false, day]);
    // Planned back, it is held by what comes after it.
    const back = { direction: 'backward' as const, anchor: '2026-10-31' };
    const until = at('Not after Oct 28, 2026 instead of Nov 3, 2026');
    expect(early([link(2, 4)], back)).toEqual([true, until]);
    expect(early([link(4, 2)], back)[0]).toBe(false);
  });

  describe('more than one change takes', () => {
    const many = Array.from({ length: 3000 }, (_, n) => taskOut(1000 + n, { name: `T${n + 1}` }));
    const into = (text: string, key: Key, from = 0, there = many) =>
      intoCells(
        text,
        { id: taskId(1000 + from), key, rows: many.map(({ id }) => id) },
        shown,
        { byId: new Map(there.map((task) => [task.id, task])), links: [], settings, ...FROM },
        words(),
      );

    it('stops at 2,000 lines and says how many are left and where they go on', () => {
      const made = into(Array.from({ length: 2500 }, (_, n) => String(n + 1)).join('\n'), 'field:cost');
      expect(made?.operations).toHaveLength(2000);
      expect(made?.problems).toEqual([{ row: 2001, name: 'T2001', column: null, text: '500', why: 'room' }]);
      // From one that is still there.
      const without = many.filter(({ name }) => name !== 'T2001');
      expect(into('7\n'.repeat(2500), 'field:cost', 0, without)?.problems[0]).toMatchObject({ name: 'T2002' });
    });

    it('stops before the line whose changes have no room, and never in the middle of one', () => {
      const lines = Array.from({ length: 1200 }, (_, n) => `2027-04-01\t\t\t\t${n === 0 ? '' : 'In progress'}`);
      const made = into(`${lines.join('\n')}\nsoon`, 'start');
      // 1 for the first task, 2 for each of the others.
      expect(made?.operations).toHaveLength(1999);
      expect(made?.problems).toEqual([{ row: 1001, name: 'T1001', column: null, text: '201', why: 'room' }]);
      expect(into(lines.slice(0, 1000).join('\n'), 'start')?.problems).toEqual([]);
    });

    it('doesn’t fail for a text that is far too long', () => {
      const made = into('7\n'.repeat(200_000), 'field:cost');
      expect(made?.problems.map(({ text, why }) => [text, why])).toEqual([
        ['1000', 'room'],
        ['197000', 'norow'],
      ]);
    });

    it('says both what has no room and what has no row', () => {
      const made = into(Array.from({ length: 2500 }, () => '7').join('\n'), 'field:cost', 900);
      expect(made?.problems.map(({ row, name, text, why }) => [row, name, text, why])).toEqual([
        [2001, 'T2901', '100', 'room'],
        [2101, null, '400', 'norow'],
      ]);
    });
  });
});
