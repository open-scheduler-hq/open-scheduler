/**
 * The rows a view shows of a plan (M12 spec §5.1): a filter keeps the groups above a match, sorting is the reader's
 * language's with empty values last, grouped tasks stand under headings, and a view outlives the fields it names.
 */
import { describe, expect, it } from 'vitest';
import { inOrder } from '../src/products/gantt/plan-store';
import {
  type Condition,
  type FieldDef,
  type PlanTask,
  type Row,
  type RowsContext,
  rowsOf,
  type ViewSettings,
  valueReader,
  viewIn,
} from '../src/products/gantt/rows';
import { taskId, taskOut } from './gantt';

const FIELDS: FieldDef[] = [
  { key: 'budget', label: 'Budget', type: 'number' },
  { key: 'client', label: 'Client', type: 'text' },
  { key: 'signed', label: 'Signed', type: 'boolean' },
  { key: 'visit', label: 'Visit', type: 'date' },
  {
    key: 'risk',
    label: 'Risk',
    type: 'select',
    options: [
      { value: 'low', label: 'Niedrig' },
      { value: 'high', label: 'Hoch' },
    ],
  },
  {
    key: 'places',
    label: 'Places',
    type: 'select',
    multiple: true,
    options: [
      { value: 'n', label: 'North' },
      { value: 's', label: 'South' },
    ],
  },
];

const CONTEXT: RowsContext = {
  tag: 'en',
  unit: 'day',
  zone: 'Europe/Berlin',
  today: '2027-03-10',
  fields: FIELDS,
  statuses: [
    { key: 'todo', name: 'To do' },
    { key: 'doing', name: 'In progress' },
    { key: 'done', name: 'Done' },
  ],
  headings: {
    empty: 'None',
    yes: 'Yes',
    no: 'No',
    critical: 'Critical',
    notCritical: 'Not critical',
    late: 'Late',
    notLate: 'Not late',
  },
};

const view = (overrides: Partial<ViewSettings> = {}): ViewSettings => ({
  columns: [{ key: 'name' }],
  filter: { text: '', match: 'all', conditions: [] },
  sort: [],
  groupBy: null,
  colorBy: 'none',
  zoom: 'week',
  critical: false,
  ...overrides,
});

const only = (...conditions: Condition[]) => view({ filter: { text: '', match: 'all', conditions } });
const containing = (text: string) => view({ filter: { text, match: 'all', conditions: [] } });

const task = (n: number, name: string, overrides: Partial<PlanTask> = {}): PlanTask => ({
  ...taskOut(n, { name }),
  ...overrides,
});
const under = (n: number) => ({ parent_id: taskId(n) });

/** Each row as a line: `>` for each level, the greyed ones in brackets, a heading with its count. */
const lines = (rows: readonly Row[]) =>
  rows.map((row) => {
    if (row.kind === 'heading') return `${row.label} (${row.count})`;
    return `${'>'.repeat(row.depth)}${row.dimmed ? `[${row.task.name}]` : row.task.name}`;
  });
const shown = (tasks: readonly PlanTask[], settings: ViewSettings, context: Partial<RowsContext> = {}) =>
  lines(rowsOf(tasks, settings, { ...CONTEXT, ...context }));

/** Design (Concept, Screens (Phone)), Build (Shop), Öffnen. */
const PLAN: PlanTask[] = [
  task(1, 'Design', { group: true, status: null }),
  task(2, 'Concept', under(1)),
  task(3, 'Screens', { ...under(1), group: true, status: null }),
  task(4, 'Phone', { ...under(3), status: 'doing' }),
  task(5, 'Build', { group: true, status: null }),
  task(6, 'Shop', { ...under(5), status: 'done' }),
  task(7, 'Öffnen', { status: 'done' }),
];

describe('the tree', () => {
  it('shows every task in its place without filter, sorting or grouping', () => {
    expect(shown(PLAN, view())).toEqual(['Design', '>Concept', '>Screens', '>>Phone', 'Build', '>Shop', 'Öffnen']);
  });

  it('hands out the tasks themselves, not copies', () => {
    const [first] = rowsOf(PLAN, view(), CONTEXT);
    expect(first?.kind === 'task' && first.task).toBe(PLAN[0]);
  });

  it('takes a task whose group isn’t among them as one at the top', () => {
    expect(shown([task(2, 'Concept', under(1))], view())).toEqual(['Concept']);
  });

  it('is the same in whichever order the tasks come, as the store’s map has a new group after what is in it', () => {
    // A position counts in its own group alone.
    const positions = [1, 1, 2, 1, 2, 1, 3];
    const plan = PLAN.map((each, n) => ({ ...each, position: positions[n] ?? 0, parked: each.name === 'Screens' }));
    const views = [
      view(),
      containing('phone'),
      only({ key: 'number', op: 'contains', value: '1.2' }),
      only({ key: 'parked', op: 'is', value: true }),
      view({ sort: [{ key: 'number', down: true }] }),
      view({ groupBy: 'status' }),
      view({ groupBy: 'critical', sort: [{ key: 'number', down: false }] }),
    ];
    const numbers = (tasks: readonly PlanTask[]) => {
      const read = valueReader(tasks, CONTEXT);
      return plan.map((each) => [read(each, 'number'), read(each, 'parked')]);
    };
    expect(numbers(plan).map(([number]) => number)).toEqual(['1', '1.1', '1.2', '1.2.1', '2', '2.1', '3']);
    for (const order of ['7654321', '4361275', '2143657', '1243567']) {
      const mixed = [...order].map((n) => plan[Number(n) - 1] as PlanTask);
      for (const one of views) expect(shown(mixed, one), order).toEqual(shown(plan, one));
      expect(numbers(mixed), order).toEqual(numbers(plan));
    }
  });

  it('has tasks at one position in the order that the store gives them', () => {
    const same = [5, 3, 1, 4, 2].map((n) => task(n, `T${n}`, { position: 0, parent_id: n > 3 ? taskId(3) : null }));
    expect(shown(same, view())).toEqual(['T1', 'T2', 'T3', '>T4', '>T5']);
    expect(rowsOf(same, view(), CONTEXT).map((row) => row.kind === 'task' && row.task)).toEqual(inOrder(same));
  });

  it('is there where tasks are in each other, which no plan can have: nothing waits for ever', () => {
    const circle = [task(1, 'A', under(2)), task(2, 'B', under(1)), task(3, 'C')];
    expect(shown(circle, view({ sort: [{ key: 'number', down: false }] }))).toEqual(['C']);
    expect(circle.map((each) => valueReader(circle, CONTEXT)(each, 'parked'))).toEqual([false, false, false]);
  });
});

describe('a filter', () => {
  it('keeps the groups above a match, greyed, and no other', () => {
    expect(shown(PLAN, containing('phone'))).toEqual(['[Design]', '>[Screens]', '>>Phone']);
  });

  it('doesn’t grey a group that matches itself, nor bring what is in it', () => {
    expect(shown(PLAN, containing('screens'))).toEqual(['[Design]', '>Screens']);
  });

  it('finds a name whatever its case, accents and the spaces around what was typed', () => {
    expect(shown(PLAN, containing(' offnen '))).toEqual(['Öffnen']);
    expect(shown(PLAN, containing('ÖFF'))).toEqual(['Öffnen']);
    expect(shown([task(1, 'Straße'), task(2, 'Cafe')], containing('STRASSE'))).toEqual(['Straße']);
    expect(shown([task(1, 'Straße'), task(2, 'Cafe')], containing('café'))).toEqual(['Cafe']);
  });

  it('needs all of the conditions, or any of them, and the text either way', () => {
    const conditions: Condition[] = [
      { key: 'status', op: 'is', value: 'done' },
      { key: 'name', op: 'contains', value: 'o' },
    ];
    const by = (match: 'all' | 'any', text = '') => shown(PLAN, view({ filter: { text, match, conditions } }));
    expect(by('all')).toEqual(['[Build]', '>Shop', 'Öffnen']);
    expect(by('any')).toEqual(['[Design]', '>Concept', '>[Screens]', '>>Phone', '[Build]', '>Shop', 'Öffnen']);
    expect(by('any', 'concept')).toEqual(['[Design]', '>Concept']);
  });

  it('shows nothing where nothing matches', () => {
    expect(rowsOf(PLAN, containing('nowhere'), CONTEXT)).toEqual([]);
  });

  it('leaves out a condition that nothing was entered for yet', () => {
    const all = shown(PLAN, view());
    expect(shown(PLAN, only({ key: 'status', op: 'is' }))).toEqual(all);
    expect(shown(PLAN, only({ key: 'status', op: 'is', value: [] }))).toEqual(all);
    expect(shown(PLAN, only({ key: 'name', op: 'contains', value: ' ' }))).toEqual(all);
    expect(shown(PLAN, only({ key: 'start', op: 'before', value: '2027-02-30' }))).toEqual(all);
    expect(shown(PLAN, only({ key: 'progress', op: 'less', value: '' }))).toEqual(all);
  });
});

describe('a condition', () => {
  const names = (tasks: readonly PlanTask[], condition: Condition, context: Partial<RowsContext> = {}) =>
    rowsOf(tasks, only(condition), { ...CONTEXT, ...context }).flatMap((row) =>
      row.kind === 'task' && !row.dimmed ? [row.task.name] : [],
    );

  it('takes one value or one of several', () => {
    expect(names(PLAN, { key: 'status', op: 'is', value: 'doing' })).toEqual(['Phone']);
    expect(names(PLAN, { key: 'status', op: 'is', value: ['doing', 'done'] })).toEqual(['Phone', 'Shop', 'Öffnen']);
  });

  it('on the status says nothing of a group, which has none of its own', () => {
    expect(names(PLAN, { key: 'status', op: 'isNot', value: ['doing', 'done'] })).toEqual(['Concept']);
    expect(names(PLAN, { key: 'status', op: 'empty' })).toEqual([]);
  });

  it('compares a text whatever its case and accents', () => {
    expect(names(PLAN, { key: 'name', op: 'is', value: 'SHOP' })).toEqual(['Shop']);
    expect(names(PLAN, { key: 'name', op: 'isNot', value: ['shop', 'design', 'build', 'screens'] })).toEqual([
      'Concept',
      'Phone',
      'Öffnen',
    ]);
  });

  it('on a day is before or after it, never with that day itself', () => {
    const tasks = [14, 15, 16].map((day) =>
      task(day, `${day}`, { start: `2027-03-${day}`, last_day: `2027-03-${day}` }),
    );
    expect(names(tasks, { key: 'start', op: 'before', value: '2027-03-15' })).toEqual(['14']);
    expect(names(tasks, { key: 'start', op: 'after', value: '2027-03-15' })).toEqual(['16']);
    expect(names(tasks, { key: 'start', op: 'is', value: '2027-03-15' })).toEqual(['15']);
    expect(names(tasks, { key: 'start', op: 'isNot', value: '2027-03-15' })).toEqual(['14', '16']);
  });

  it('on an end takes a day plan’s last day, as it is shown', () => {
    const tasks = [task(1, 'A', { end: '2027-03-16', last_day: '2027-03-15' })];
    expect(names(tasks, { key: 'end', op: 'is', value: '2027-03-15' })).toEqual(['A']);
    expect(names(tasks, { key: 'end', op: 'after', value: '2027-03-15' })).toEqual([]);
  });

  it('on a day takes a time plan’s moments by the plan’s own clock', () => {
    // Berlin is an hour ahead of UTC: the 15th begins there at 23:00 of the 14th.
    const moments = ['2027-03-14T22:55:00Z', '2027-03-14T23:00:00Z', '2027-03-15T22:55:00Z', '2027-03-15T23:00:00Z'];
    const tasks = moments.map((start, n) => task(n, String(n), { start }));
    const time = { unit: 'time' as const, today: '2027-03-10T08:00:00Z' };
    expect(names(tasks, { key: 'start', op: 'before', value: '2027-03-15' }, time)).toEqual(['0']);
    expect(names(tasks, { key: 'start', op: 'is', value: '2027-03-15' }, time)).toEqual(['1', '2']);
    expect(names(tasks, { key: 'start', op: 'after', value: '2027-03-15' }, time)).toEqual(['3']);
  });

  it('on a number is less or more, never with the number itself', () => {
    const tasks = [30, 40, 50].map((progress) => task(progress, String(progress), { progress }));
    expect(names(tasks, { key: 'progress', op: 'less', value: 40 })).toEqual(['30']);
    expect(names(tasks, { key: 'progress', op: 'more', value: 40 })).toEqual(['50']);
    expect(names(tasks, { key: 'progress', op: 'is', value: 40 })).toEqual(['40']);
  });

  it('on a number, a day or a text never takes an empty one but for “empty” and “isn’t”', () => {
    const tasks = [task(1, 'none'), task(2, 'some', { fields: { budget: 0, visit: '2027-03-01', client: 'Acme' } })];
    const by = (key: string, op: Condition['op'], value?: Condition['value']) =>
      names(tasks, { key: `field:${key}`, op, ...(value !== undefined && { value }) });
    expect(by('budget', 'less', 5)).toEqual(['some']);
    expect(by('budget', 'empty')).toEqual(['none']);
    expect(by('budget', 'notEmpty')).toEqual(['some']);
    expect(by('budget', 'isNot', 0)).toEqual(['none']);
    expect(by('visit', 'before', '2027-04-01')).toEqual(['some']);
    expect(by('client', 'contains', 'acm')).toEqual(['some']);
    expect(by('client', 'empty')).toEqual(['none']);
  });

  it('takes an emptied text and an empty list for no value', () => {
    const tasks = [task(1, 'A', { fields: { client: '', places: [] } })];
    expect(names(tasks, { key: 'field:client', op: 'empty' })).toEqual(['A']);
    expect(names(tasks, { key: 'field:places', op: 'empty' })).toEqual(['A']);
  });

  it('on yes or no tells an answered no from no answer', () => {
    const tasks = [
      task(1, 'open'),
      task(2, 'no', { fields: { signed: false } }),
      task(3, 'yes', { fields: { signed: true } }),
    ];
    expect(names(tasks, { key: 'field:signed', op: 'is', value: true })).toEqual(['yes']);
    expect(names(tasks, { key: 'field:signed', op: 'is', value: false })).toEqual(['no']);
    expect(names(tasks, { key: 'field:signed', op: 'isNot', value: true })).toEqual(['open', 'no']);
  });

  it('on a choice takes its value, and “contains” what is read of it', () => {
    const tasks = [
      task(1, 'A', { fields: { risk: 'low', places: ['n', 's'] } }),
      task(2, 'B', { fields: { risk: 'high', places: ['s'] } }),
    ];
    expect(names(tasks, { key: 'field:risk', op: 'is', value: 'low' })).toEqual(['A']);
    expect(names(tasks, { key: 'field:risk', op: 'contains', value: 'hoc' })).toEqual(['B']);
    expect(names(tasks, { key: 'field:places', op: 'is', value: 'n' })).toEqual(['A']);
    expect(names(tasks, { key: 'field:places', op: 'isNot', value: 'n' })).toEqual(['B']);
    expect(names(tasks, { key: 'field:places', op: 'contains', value: 'sou' })).toEqual(['A', 'B']);
  });

  it('on a number field reads a group’s total, and says nothing of a group without one', () => {
    const tasks = [
      task(1, 'With', { group: true, totals: { budget: 900 } }),
      task(2, 'Small', { ...under(1), fields: { budget: 100 } }),
      task(3, 'Without', { group: true }),
    ];
    expect(names(tasks, { key: 'field:budget', op: 'more', value: 500 })).toEqual(['With']);
    expect(names(tasks, { key: 'field:budget', op: 'empty' })).toEqual([]);
  });

  it('on the marks: critical, late, parked with what is in a parked group, milestone', () => {
    const tasks = [
      task(1, 'Over', { end: '2027-03-05', last_day: '2027-03-04' }),
      task(2, 'Ahead', { end: '2027-03-20', last_day: '2027-03-19', critical: true }),
      task(3, 'Put aside', { end: '2027-03-20', last_day: '2027-03-19', group: true, parked: true }),
      task(4, 'In it', { ...under(3), end: '2027-03-20', last_day: '2027-03-19', milestone: true }),
    ];
    expect(names(tasks, { key: 'late', op: 'is', value: true })).toEqual(['Over']);
    expect(names(tasks, { key: 'critical', op: 'is', value: true })).toEqual(['Ahead']);
    expect(names(tasks, { key: 'parked', op: 'is', value: true })).toEqual(['Put aside', 'In it']);
    expect(names(tasks, { key: 'milestone', op: 'is', value: true })).toEqual(['In it']);
  });

  it('on the number takes the one the plan’s tree gives, whatever is shown', () => {
    expect(names(PLAN, { key: 'number', op: 'is', value: '1.2.1' })).toEqual(['Phone']);
  });
});

describe('sorting', () => {
  const sorted = (tasks: readonly PlanTask[], ...sort: ViewSettings['sort']) => shown(tasks, view({ sort }));

  it('keeps the tree: what is in a group is sorted there, at every level, groups among tasks', () => {
    // As the table has them: Build (Shop (Till, Shelf), Apse), Attic, Design (Concept).
    const tasks = [
      task(1, 'Build', { group: true }),
      task(2, 'Shop', { ...under(1), group: true }),
      task(3, 'Till', under(2)),
      task(4, 'Shelf', under(2)),
      task(5, 'Apse', under(1)),
      task(6, 'Attic'),
      task(7, 'Design', { group: true }),
      task(8, 'Concept', under(7)),
    ];
    expect(sorted(tasks, { key: 'name', down: false })).toEqual([
      'Attic',
      'Build',
      '>Apse',
      '>Shop',
      '>>Shelf',
      '>>Till',
      'Design',
      '>Concept',
    ]);
    expect(sorted(tasks, { key: 'name', down: true })).toEqual([
      'Design',
      '>Concept',
      'Build',
      '>Shop',
      '>>Till',
      '>>Shelf',
      '>Apse',
      'Attic',
    ]);
  });

  it('puts a group where its own values do, a total among them, and last without one', () => {
    const tasks = [
      task(1, 'No total', { group: true, status: null }),
      task(2, 'Dear', { ...under(1), fields: { budget: 1000 } }),
      task(3, 'Total', { group: true, totals: { budget: 50 } }),
      task(4, 'Part', { ...under(3), fields: { budget: 50 } }),
      task(5, 'Cheap', { fields: { budget: 10 } }),
      task(6, 'Middle', { fields: { budget: 100 } }),
    ];
    const by = (down: boolean) => sorted(tasks, { key: 'field:budget', down });
    expect(by(false)).toEqual(['Cheap', 'Total', '>Part', 'Middle', 'No total', '>Dear']);
    expect(by(true)).toEqual(['Middle', 'Total', '>Part', 'Cheap', 'No total', '>Dear']);
  });

  it('is by the reader’s language, and by the numbers in a name', () => {
    const names = ['Zebra', 'Öl', 'Ofen', 'Raum 10', 'Raum 9', 'ähnlich'].map((name, n) => task(n, name));
    const by = (tag: string) => shown(names, view({ sort: [{ key: 'name', down: false }] }), { tag });
    expect(by('de')).toEqual(['ähnlich', 'Ofen', 'Öl', 'Raum 9', 'Raum 10', 'Zebra']);
    expect(by('sv')).toEqual(['Ofen', 'Raum 9', 'Raum 10', 'Zebra', 'ähnlich', 'Öl']);
  });

  it('puts empty values last, up and down', () => {
    const tasks = [
      task(1, 'none'),
      task(2, 'five', { fields: { budget: 5 } }),
      task(3, 'ten', { fields: { budget: 10 } }),
    ];
    expect(sorted(tasks, { key: 'field:budget', down: false })).toEqual(['five', 'ten', 'none']);
    expect(sorted(tasks, { key: 'field:budget', down: true })).toEqual(['ten', 'five', 'none']);
  });

  it('keeps the table’s order among equals, up and down', () => {
    const tasks = [1, 2, 3, 4].map((n) => task(n, `T${n}`, { progress: n === 3 ? 50 : 20 }));
    expect(sorted(tasks, { key: 'progress', down: false })).toEqual(['T1', 'T2', 'T4', 'T3']);
    expect(sorted(tasks, { key: 'progress', down: true })).toEqual(['T3', 'T1', 'T2', 'T4']);
  });

  it('goes by the second where the first is equal', () => {
    const tasks = [task(1, 'B', { progress: 20 }), task(2, 'C', { progress: 10 }), task(3, 'A', { progress: 20 })];
    expect(sorted(tasks, { key: 'progress', down: true }, { key: 'name', down: false })).toEqual(['A', 'B', 'C']);
  });

  it('puts statuses and choices in the order the plan has them, not by their letters', () => {
    const tasks = [
      task(1, 'A', { status: 'done', fields: { risk: 'high' } }),
      task(2, 'B', { status: 'todo', fields: { risk: 'low' } }),
      task(3, 'C', { status: 'doing' }),
    ];
    expect(sorted(tasks, { key: 'status', down: false })).toEqual(['B', 'C', 'A']);
    expect(sorted(tasks, { key: 'field:risk', down: false })).toEqual(['B', 'A', 'C']);
  });

  it('puts numbers as an outline does: 1.2 before 1.10', () => {
    const many = Array.from({ length: 11 }, (_, n) => task(n + 2, `T${n + 1}`, under(1)));
    const tasks = [task(1, 'All', { group: true }), ...many];
    const names = many.map(({ name }) => `>${name}`);
    expect(sorted(tasks, { key: 'number', down: false })).toEqual(['All', ...names]);
    expect(sorted(tasks, { key: 'number', down: true })).toEqual(['All', ...names.reverse()]);
  });

  it('puts what is marked first', () => {
    const tasks = [task(1, 'A'), task(2, 'B', { critical: true })];
    expect(sorted(tasks, { key: 'critical', down: false })).toEqual(['B', 'A']);
  });

  it('keeps the groups above a match, greyed, in their sorted places', () => {
    const settings = { ...containing('o'), sort: [{ key: 'name' as const, down: true }] };
    expect(shown(PLAN, settings)).toEqual([
      'Öffnen',
      '[Design]',
      '>[Screens]',
      '>>Phone',
      '>Concept',
      '[Build]',
      '>Shop',
    ]);
  });

  it('takes a task whose group isn’t among them as one at the top', () => {
    const tasks = [task(2, 'B', under(1)), task(3, 'A')];
    expect(sorted(tasks, { key: 'name', down: false })).toEqual(['A', 'B']);
  });

  it('goes as deep as a plan can', () => {
    const deep = Array.from({ length: 5000 }, (_, n) => task(n, `T${n}`, n > 0 ? under(n - 1) : {}));
    const rows = rowsOf(deep, view({ sort: [{ key: 'name', down: true }] }), CONTEXT);
    expect(rows.map((row) => row.kind === 'task' && row.depth)).toEqual(deep.map((_, n) => n));
  });
});

describe('grouping', () => {
  const grouped = (tasks: readonly PlanTask[], groupBy: ViewSettings['groupBy'], more: Partial<ViewSettings> = {}) =>
    shown(tasks, view({ groupBy, ...more }));

  it('puts tasks under headings with their count, without the tree and its groups', () => {
    expect(grouped(PLAN, 'status')).toEqual([
      'To do (1)',
      'Concept',
      'In progress (1)',
      'Phone',
      'Done (2)',
      'Shop',
      'Öffnen',
    ]);
  });

  it('gives each heading a key of its own, the value’s', () => {
    const tasks = [task(1, 'A', { status: 'doing' }), task(2, 'B', { status: null })];
    const keys = rowsOf(tasks, view({ groupBy: 'status' }), CONTEXT).flatMap((row) =>
      row.kind === 'heading' ? [row.key] : [],
    );
    expect(keys).toEqual(['doing', '']);
  });

  it('sorts under each heading', () => {
    const sort = [{ key: 'name' as const, down: true }];
    expect(grouped(PLAN, 'status', { sort }).slice(-3)).toEqual(['Done (2)', 'Shop', 'Öffnen']);
    expect(grouped(PLAN, 'status', { sort: [{ key: 'name', down: false }] }).slice(-3)).toEqual([
      'Done (2)',
      'Öffnen',
      'Shop',
    ]);
  });

  it('turns the headings round when it is sorted down by the same', () => {
    expect(
      grouped(PLAN, 'status', { sort: [{ key: 'status', down: true }] }).filter((line) => line.endsWith(')')),
    ).toEqual(['Done (2)', 'In progress (1)', 'To do (1)']);
  });

  it('has only the headings of what matches', () => {
    const { filter } = containing('phone');
    expect(grouped(PLAN, 'status', { filter })).toEqual(['In progress (1)', 'Phone']);
  });

  it('says what has no value last, and a group only where it has a value of its own', () => {
    const tasks = [
      task(1, 'Phase', { group: true, fields: { client: 'Zoo' } }),
      task(2, 'A', under(1)),
      task(3, 'Rest', { group: true }),
      task(4, 'B', { ...under(3), fields: { client: 'Acme' } }),
    ];
    expect(grouped(tasks, 'field:client')).toEqual(['Acme (1)', 'B', 'Zoo (1)', 'Phase', 'None (1)', 'A']);
  });

  it('says choices, several of them, yes and no, numbers and days as they are read', () => {
    const tasks = [
      task(1, 'A', {
        fields: { risk: 'high', places: ['n', 's'], signed: false, budget: 1200.5, visit: '2027-03-09' },
      }),
      task(2, 'B', { fields: { risk: 'low', places: ['n'], signed: true, budget: 30, visit: '2027-03-10' } }),
    ];
    expect(grouped(tasks, 'field:risk')).toEqual(['Niedrig (1)', 'B', 'Hoch (1)', 'A']);
    expect(grouped(tasks, 'field:places')).toEqual(['North (1)', 'B', 'North, South (1)', 'A']);
    expect(grouped(tasks, 'field:signed')).toEqual(['Yes (1)', 'B', 'No (1)', 'A']);
    expect(grouped(tasks, 'field:budget')).toEqual(['30 (1)', 'B', '1,200.5 (1)', 'A']);
    expect(grouped(tasks, 'field:visit')).toEqual(['Mar 9, 2027 (1)', 'A', 'Mar 10, 2027 (1)', 'B']);
  });

  it('takes the same choices for the same, in whichever order they were made', () => {
    const tasks = [task(1, 'A', { fields: { places: ['s', 'n'] } }), task(2, 'B', { fields: { places: ['n', 's'] } })];
    expect(grouped(tasks, 'field:places')).toEqual(['North, South (2)', 'A', 'B']);
    expect(shown(tasks, view({ sort: [{ key: 'field:places', down: false }] }))).toEqual(['A', 'B']);
  });

  it('puts critical and late tasks first, and a group only where its own deadline is missed', () => {
    const over = { end: '2027-03-05', last_day: '2027-03-04' };
    const tasks = [
      task(1, 'Phase', { group: true, critical: true, deadline: '2027-03-01', ...over }),
      task(2, 'A', { ...under(1), critical: true, ...over }),
      task(3, 'Fine', { group: true, end: '2027-03-20', last_day: '2027-03-19' }),
      task(4, 'B', { ...under(3), end: '2027-03-20', last_day: '2027-03-19' }),
    ];
    expect(grouped(tasks, 'critical')).toEqual(['Critical (1)', 'A', 'Not critical (1)', 'B']);
    expect(grouped(tasks, 'late')).toEqual(['Late (2)', 'Phase', 'A', 'Not late (1)', 'B']);
  });

  it('calls a choice that isn’t offered any more by its value, after the others', () => {
    const tasks = [task(1, 'A', { fields: { risk: 'gone' } }), task(2, 'B', { fields: { risk: 'high' } })];
    expect(grouped(tasks, 'field:risk')).toEqual(['Hoch (1)', 'B', 'gone (1)', 'A']);
  });
});

it('reads no value where a task has none, whatever the field’s key is', () => {
  const fields: FieldDef[] = [{ key: 'constructor', label: 'Constructor', type: 'text' }];
  const tasks = [
    task(1, 'A', { fields: {} }),
    task(2, 'B', { fields: { constructor: 'Acme' } }),
    task(3, 'C', { group: true, totals: {} }),
  ];
  const settings = view({ groupBy: 'field:constructor' });
  expect(shown(tasks, settings, { fields })).toEqual(['Acme (1)', 'B', 'None (1)', 'A']);
  expect(shown(tasks, only({ key: 'field:constructor', op: 'empty' }), { fields })).toEqual(['A', 'C']);
});

describe('a view that names a field that isn’t there any more', () => {
  const gone = view({
    columns: [{ key: 'name' }, { key: 'field:gone', width: 80 }, { key: 'field:budget' }],
    filter: {
      text: '',
      match: 'any',
      conditions: [
        { key: 'field:gone', op: 'is', value: 'x' },
        { key: 'status', op: 'is', value: 'done' },
      ],
    },
    sort: [
      { key: 'field:gone', down: false },
      { key: 'name', down: true },
    ],
    groupBy: 'field:gone',
    colorBy: 'field:gone',
  });

  it('works without it', () => {
    expect(shown(PLAN, gone)).toEqual(['Öffnen', '[Build]', '>Shop']);
    expect(shown(PLAN, view({ groupBy: 'field:gone' }))).toEqual(shown(PLAN, view()));
    expect(shown(PLAN, only({ key: 'field:gone', op: 'notEmpty' }))).toEqual(shown(PLAN, view()));
  });

  it('is given without it, and untouched when nothing is gone', () => {
    expect(viewIn(gone, FIELDS)).toMatchObject({
      columns: [{ key: 'name' }, { key: 'field:budget' }],
      filter: { match: 'any', conditions: [{ key: 'status', op: 'is', value: 'done' }] },
      sort: [{ key: 'name', down: true }],
      groupBy: null,
      colorBy: 'none',
    });
    const whole = view({ groupBy: 'field:client', colorBy: 'field:risk', sort: [{ key: 'field:budget', down: true }] });
    expect(viewIn(whole, FIELDS)).toEqual(whole);
  });
});

describe('what an older or a newer version has left', () => {
  const whole = shown(PLAN, view());
  const other = (key: string) => key as 'status';

  it('is a column that isn’t known: it filters, sorts and groups nothing', () => {
    expect(shown(PLAN, only({ key: other('owner'), op: 'is', value: 'x' }))).toEqual(whole);
    expect(shown(PLAN, only({ key: other('owner'), op: 'empty' }))).toEqual(whole);
    expect(shown(PLAN, view({ sort: [{ key: other('owner'), down: true }] }))).toEqual(whole);
    expect(shown(PLAN, view({ groupBy: other('owner') }))).toEqual(whole);
    expect(shown(PLAN, view({ groupBy: other('constructor') }))).toEqual(whole);
    const key = other('owner');
    expect(viewIn(view({ columns: [{ key }, { key: 'name' }], colorBy: key }), FIELDS)).toEqual(view());
  });

  it('is a view without some of its parts, or with others in their place', () => {
    for (const old of [
      {},
      { filter: {} },
      { filter: null, sort: null, groupBy: 5 },
      { sort: [null], filter: { conditions: [null, 5] } },
    ]) {
      expect(shown(PLAN, old as unknown as ViewSettings), JSON.stringify(old)).toEqual(whole);
    }
    for (const none of [{}, null, undefined]) {
      expect(viewIn(none, FIELDS)).toEqual(view({ columns: [] }));
      expect(rowsOf(PLAN, none, CONTEXT)).toEqual(rowsOf(PLAN, view(), CONTEXT));
    }
    expect(viewIn({ zoom: 'minute' as 'hour' }, FIELDS).zoom).toBe('week');
    const condition = { key: 'name', op: 'contains', value: 'phone' };
    const old = { filter: { conditions: [condition] } } as unknown as ViewSettings;
    expect(shown(PLAN, old)).toEqual(['[Design]', '>[Screens]', '>>Phone']);
  });

  it('is a value that its field can’t have: it counts as none', () => {
    const bad = (key: string, ...values: unknown[]) =>
      values.map((value, n) => task(n, `T${n}`, { fields: { [key]: value } }));
    const dates = bad('visit', '2027-03-05', 'soon', 5, '2027-02-30', { at: 1 });
    expect(shown(dates, view({ groupBy: 'field:visit' }))).toEqual([
      'Mar 5, 2027 (1)',
      'T0',
      'None (4)',
      'T1',
      'T2',
      'T3',
      'T4',
    ]);
    expect(shown(dates, only({ key: 'field:visit', op: 'empty' }))).toEqual(['T1', 'T2', 'T3', 'T4']);
    const numbers = bad('budget', 'x', Number.NaN, 7, '5');
    expect(shown(numbers, view({ sort: [{ key: 'field:budget', down: true }] }))).toEqual(['T2', 'T0', 'T1', 'T3']);
    expect(shown(bad('signed', 'yes', true), only({ key: 'field:signed', op: 'empty' }))).toEqual(['T0']);
    expect(shown(bad('risk', 5, 'low'), only({ key: 'field:risk', op: 'empty' }))).toEqual(['T0']);
    const group = [task(1, 'G', { group: true, fields: { visit: 'soon' } }), task(2, 'A', under(1))];
    expect(shown(group, view({ groupBy: 'field:visit' }))).toEqual(['None (1)', 'A']);
  });
});

it('looks at the group above a task a few times, however deep the plan is', () => {
  let looked = 0;
  const deep = Array.from({ length: 2000 }, (_, n) => {
    const parent = n > 0 ? taskId(n - 1) : null;
    const one = task(n, `T${n}`, { parked: n === 1000 });
    return Object.defineProperty(one, 'parent_id', {
      get: () => {
        looked += 1;
        return parent;
      },
    });
  });
  const settings = only({ key: 'parked', op: 'is', value: true });
  const rows = rowsOf(deep, { ...settings, sort: [{ key: 'number', down: true }] }, CONTEXT);
  expect(rows.filter((row) => row.kind === 'task' && !row.dimmed)).toHaveLength(1000);
  expect(looked).toBeLessThan(20 * deep.length);
});

it('takes under 50 ms for 5,000 tasks, in a plan of times too', () => {
  const tasks: PlanTask[] = Array.from({ length: 5000 }, (_, n) => {
    const group = n % 50 === 0;
    const day = String((n % 28) + 1).padStart(2, '0');
    return task(n, `Aufgabe ${(n * 7919) % 5000} prüfen`, {
      group,
      parent_id: group ? null : taskId(n - (n % 50)),
      start: `2027-03-${day}T08:00:00Z`,
      end: `2027-04-${day}T08:00:00Z`,
      status: group ? null : (['todo', 'doing', 'done'][n % 3] as string),
      fields: { budget: n % 977, client: `Kunde ${n % 300}`, signed: n % 2 === 0 },
    });
  });
  const settings = view({
    filter: {
      text: 'prufen',
      match: 'any',
      conditions: [
        { key: 'start', op: 'after', value: '2027-03-02' },
        { key: 'field:client', op: 'contains', value: 'kunde' },
        { key: 'late', op: 'is', value: true },
      ],
    },
    sort: [
      { key: 'field:client', down: false },
      { key: 'field:budget', down: true },
      { key: 'name', down: false },
    ],
    groupBy: 'status',
  });
  const context = { ...CONTEXT, unit: 'time' as const, today: '2027-03-10T08:00:00Z', tag: 'de' };
  // The processor's time, and the best of a few: what else the machine does isn't measured.
  const best = (one: ViewSettings) =>
    Math.min(
      ...Array.from({ length: 7 }, () => {
        const begun = process.cpuUsage();
        expect(rowsOf(tasks, one, context).length).toBeGreaterThan(4000);
        const { user, system } = process.cpuUsage(begun); // in millionths of a second
        return (user + system) / 1000;
      }),
    );
  expect(best(settings)).toBeLessThan(50);
  expect(best({ ...settings, groupBy: null })).toBeLessThan(50);
  expect(best({ ...settings, sort: [], groupBy: null })).toBeLessThan(50);
});
