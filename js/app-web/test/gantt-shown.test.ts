/** What a view shows of a plan, how much of a group it hides, and what the colors of the bars say (M12 spec §5.1). */
import { describe, expect, it } from 'vitest';
import { createAppTranslator } from '../src/i18n';
import type { Operation, Task, TaskLink } from '../src/products/gantt/data';
import type { ViewSettings } from '../src/products/gantt/rows';
import { changedUnseen, coloring, colorsOf, hiddenIn, shownBy } from '../src/products/gantt/shown';
import { asItIs, PALETTE } from '../src/products/gantt/view-state';
import { type Words, withWords } from '../src/products/gantt/words';
import { STATUSES, settingsOut, taskId, taskOut } from './gantt';

const words: Words = {
  t: withWords(createAppTranslator('en').t, 'en', {}),
  tag: 'en',
  unit: 'day',
  zone: 'UTC',
  today: '2027-03-04',
};
const options = ['low', 'high'].map((value) => ({ value, label: value.toUpperCase() }));
const settings = settingsOut({
  statuses: STATUSES,
  fields: [
    { key: 'risk', label: 'Risk', type: 'select', options },
    { key: 'tags', label: 'Tags', type: 'select', multiple: true, options },
    { key: 'cost', label: 'Cost', type: 'number' },
  ],
});
/** House › (Wall › Brick, Roof), Garden. */
const tasks: Task[] = [
  taskOut(1, { name: 'House', group: true, status: null }),
  taskOut(2, { name: 'Wall', group: true, status: null, parent_id: taskId(1) }),
  taskOut(3, { name: 'Brick', parent_id: taskId(2), status: 'done', fields: { risk: 'high' } }),
  taskOut(4, { name: 'Roof', parent_id: taskId(1), status: 'doing', critical: true }),
  taskOut(5, { name: 'Garden', color: '#123456' }),
];
const byId = new Map(tasks.map((task) => [task.id, task]));
const view = (more: Partial<ViewSettings> = {}): ViewSettings => ({ ...asItIs('day'), ...more });
const text = (of: string) => ({ text: of, match: 'all' as const, conditions: [] });

describe('what a view shows', () => {
  it('is everything without rows of its own where nothing is filtered, sorted or grouped', () => {
    const shown = shownBy(view({ colorBy: 'critical' }), words)({ tasks, settings });
    expect([shown.rows, shown.found, shown.has(taskId(3))]).toEqual([null, 5, true]);
  });

  it('is what the filter finds, and counts no group that is only there for it', () => {
    const shown = shownBy(view({ filter: text('brick') }), words)({ tasks, settings });
    expect(shown.rows?.length).toBe(3);
    expect([shown.found, shown.has(taskId(1)), shown.has(taskId(4))]).toEqual([1, true, false]);
  });

  it('is calculated once for the same tasks', () => {
    const of = shownBy(view({ filter: text('brick') }), words);
    expect(of({ tasks, settings })).toBe(of({ tasks, settings }));
    expect(of({ tasks: [...tasks], settings })).not.toBe(of({ tasks, settings }));
  });

  it('is still known for the tasks before, as a change is told by both', () => {
    const of = shownBy(view({ filter: text('brick') }), words);
    const [before, after] = [
      { tasks, settings },
      { tasks: [...tasks], settings },
    ];
    const first = of(before);
    const second = of(after);
    expect([of(before) === first, of(after) === second, of(before) === first]).toEqual([true, true, true]);
  });

  it('has headings that say what no value says', () => {
    const shown = shownBy(view({ groupBy: 'critical' }), words)({ tasks, settings });
    const headings = shown.rows?.flatMap((row) => (row.kind === 'heading' ? [`${row.label} ${row.count}`] : []));
    expect(headings).toEqual(['Critical 1', 'Not critical 2']);
  });
});

describe('what a filter hides in a group', () => {
  const hidden = (more: Partial<ViewSettings>, ...ids: number[]) =>
    hiddenIn(ids.map(taskId), byId, shownBy(view(more), words)({ tasks, settings }));

  it('counts everything below that has no row, each once', () => {
    expect(hidden({ filter: text('brick') }, 1)).toBe(1);
    expect(hidden({ filter: text('house') }, 1)).toBe(3);
    expect(hidden({ filter: text('house') }, 1, 2)).toBe(3);
    expect(hidden({ filter: text('brick') }, 2)).toBe(0);
  });

  it('is nothing where only the order is another one, or the groups became headings', () => {
    expect(hidden({ sort: [{ key: 'name', down: true }] }, 1)).toBe(0);
    expect(hidden({ groupBy: 'status' }, 1)).toBe(0);
    expect(hidden({ groupBy: 'status', filter: text('brick') }, 1)).toBe(1);
  });
});

describe('what a change did where a filter hides it', () => {
  const later = { start: '2027-05-03', end: '2027-05-06' };
  const link = { id: taskId(50), source_id: taskId(5), target_id: taskId(4) } as TaskLink;
  /** `changes`: what the server answers, by the task's number; `filter`: what is looked for. */
  const told = (operations: Operation[], changes: Record<number, Partial<Task>>, filter = 'garden') => {
    const answer = Object.entries(changes).map(([n, more]) => ({ ...(byId.get(taskId(Number(n))) as Task), ...more }));
    const now = new Map([...byId, ...answer.map((task) => [task.id, task] as const)]);
    const shown = shownBy(view({ filter: text(filter) }), words)({ tasks: [...now.values()], settings });
    const too = changedUnseen({ operations, was: byId, now, tasks: answer }, [link], shown);
    return too && [too.task.name, too.count];
  };
  const place: Operation = { op: 'task.place', id: taskId(5), version: 1, start: '2027-05-03' };

  it('counts what went to other dates, and neither groups nor what only got other spare time', () => {
    expect(told([place], { 5: later, 4: later, 3: { ...later, end: null }, 1: later, 2: { slack: 4 } })).toEqual([
      'Garden',
      2,
    ]);
    expect(told([place], { 5: later, 4: { slack: 4, critical: false } })).toBeNull();
    expect(told([place], { 5: later, 4: later }, '')).toBeNull(); // nothing is hidden
    expect(told([place], { 5: later, 4: later }, 'o')).toBeNull(); // "Roof" has a row
  });

  it('counts a task in the group that moved once, though its dates are others too', () => {
    const house: Operation = { op: 'task.place', id: taskId(1), version: 1, start: '2027-05-03' };
    expect(told([house], { 1: later, 3: later, 4: later, 5: later }, 'brick')).toEqual(['House', 2]);
  });

  it('is said of the task a link leads to, which isn’t counted with it', () => {
    const lag: Operation = { op: 'link.change', id: link.id, lag: 2 };
    expect(told([lag], { 4: later, 3: later })).toEqual(['Roof', 1]);
    expect(told([lag], { 4: later })).toBeNull();
    expect(told([{ op: 'link.delete', id: link.id }], { 4: later, 3: later })).toEqual(['Roof', 1]);
  });

  it('is nothing for what was deleted', () => {
    expect(told([{ op: 'task.delete', id: taskId(77), version: 1 }], { 4: later })).toBeNull();
  });
});

describe('the colors', () => {
  const colors = (colorBy: ViewSettings['colorBy']) => colorsOf(colorBy, settings, words);
  const named = (colorBy: ViewSettings['colorBy']) =>
    colors(colorBy)
      .meaning(tasks)
      .map(({ label }) => label);

  it('are those of the statuses, and a task’s own before them', () => {
    expect(tasks.map(colors('status').of)).toEqual([null, null, '#5b9a78', '#4f7cac', '#123456']);
    // In the plan's order, and only what there is.
    expect(named('status')).toEqual(['To do', 'In progress', 'Done']);
    expect(
      colors('status')
        .meaning([tasks[2] as Task])
        .map(({ key }) => key),
    ).toEqual(['done']);
  });

  it('say what is critical, whatever color a task has', () => {
    const [, , brick, roof, garden] = tasks.map(colors('critical').of);
    expect(roof).not.toBe(brick);
    expect(garden).toBe(brick);
    expect(named('critical')).toEqual(['Critical', 'Not critical']);
  });

  it('of a list of choices come from a fixed list, by the choice’s place', () => {
    const [, , brick, roof] = tasks.map(colors('field:risk').of);
    expect(brick).toBe(PALETTE[1]);
    expect(PALETTE).not.toContain(roof);
    expect(named('field:risk')).toEqual(['HIGH', 'No value']);
  });

  it('of nothing, or of a field that can’t give any, are the tasks’ own', () => {
    for (const colorBy of ['none', 'field:tags', 'field:cost', 'field:gone'] as const) {
      expect(tasks.map(colors(colorBy).of)).toEqual([null, null, null, null, '#123456']);
      expect(named(colorBy)).toEqual([]);
    }
    expect(coloring(settings.fields).map(({ key }) => key)).toEqual(['risk']);
  });
});
