/**
 * The plan as the chart needs it (M12 spec §3.1, §5.3): dates as texts on one side, Bryntum's Dates on the other, whose
 * local fields are what is shown; and the tasks' tree. Every test of dates runs in four zones (`test:zones`).
 */
import { afterEach, describe, expect, it } from 'vitest';
import {
  type Clock,
  inView,
  lastDay,
  length,
  momentText,
  Plan,
  rising,
  shift,
  spanText,
  toDate,
  toText,
} from '../src/gantt/model';
import { batch, byId, close, link, task } from './gantt-fixtures';

const DAYS: Clock = { unit: 'day', zone: 'UTC' };
const BERLIN: Clock = { unit: 'time', zone: 'Europe/Berlin' };
const ZONES = ['UTC', 'America/Los_Angeles', 'Pacific/Kiritimati', 'Africa/Cairo', 'Australia/Lord_Howe'];

const zone = process.env.TZ;
afterEach(() => {
  process.env.TZ = zone;
});

describe.each(ZONES)('with the reader in %s', (reader) => {
  it('a day stays the day it is, there and back', () => {
    process.env.TZ = reader;
    // Every day of a year, those on which the clocks change among them: Cairo's 30 April 2027 has no midnight.
    for (let at = Date.UTC(2027, 0, 1); at < Date.UTC(2028, 0, 1); at += 86_400_000) {
      const day = new Date(at).toISOString().slice(0, 10);
      const date = toDate(day, DAYS);
      expect(date && [date.getFullYear(), date.getMonth() + 1, date.getDate()]).toEqual(day.split('-').map(Number));
      expect(date && toText(date, DAYS)).toBe(day);
    }
  });

  it('a date a few hours beside midnight is the nearest day', () => {
    process.env.TZ = reader;
    expect(toText(new Date(2027, 5, 9, 23), DAYS)).toBe('2027-06-10');
    expect(toText(new Date(2027, 5, 10, 1), DAYS)).toBe('2027-06-10');
  });

  it('what is in view ends with the last day there is something of', () => {
    process.env.TZ = reader;
    const january = [new Date(2027, 0, 1), new Date(2027, 1, 1)] as const;
    expect(inView(...january, DAYS)).toEqual(['2027-01-01', '2027-01-31']);
    expect(inView(new Date(2027, 0, 31, 13), new Date(2027, 1, 28, 13), DAYS)).toEqual(['2027-01-31', '2027-02-28']);
    // A time plan's: the evening of 2 March in Berlin, up to midnight.
    const evening = inView(new Date(2027, 2, 2, 18, 2), new Date(2027, 2, 3), BERLIN);
    expect(evening).toEqual(['2027-03-02T17:00:00Z', '2027-03-02T22:55:00Z']);
  });

  it('a time shows the plan’s clock, and comes back as the same instant on the 5-minute step', () => {
    process.env.TZ = reader;
    const date = toDate('2027-06-10T07:15:00Z', BERLIN);
    expect(date && [date.getDate(), date.getHours(), date.getMinutes()]).toEqual([10, 9, 15]);
    expect(date && toText(date, BERLIN)).toBe('2027-06-10T07:15:00Z');
    expect(toText(new Date(2027, 5, 10, 9, 17), BERLIN)).toBe('2027-06-10T07:15:00Z');
  });

  it('says a task’s days with its last one included', () => {
    process.env.TZ = reader;
    expect(close(spanText(task('a'), DAYS, 'en-GB'))).toBe('1–5 Mar 2027');
    expect(spanText(task('a', { end: '2027-03-02' }), DAYS, 'de')).toBe('1. März 2027');
  });
});

describe('dates', () => {
  it('takes nothing that is no date', () => {
    expect(toDate('', DAYS)).toBe(null);
    expect(toDate('1.3.2027', DAYS)).toBe(null);
    expect(toDate('2027-02-30', DAYS)).toBe(null);
    expect(toDate('soon', BERLIN)).toBe(null);
  });

  it('ends on the day before its end', () => {
    expect(lastDay('2027-03-01')).toBe('2027-02-28');
    expect(lastDay('2028-03-01')).toBe('2028-02-29');
  });

  it('says a milestone’s day, at its end as by default, or at its start', () => {
    const end = task('m', { milestone: true, start: '2027-03-16', end: '2027-03-16', duration: 0 });
    expect(spanText(end, DAYS, 'en-GB')).toBe('15 Mar 2027');
    expect(spanText({ ...end, milestoneAt: 'start' }, DAYS, 'en-GB')).toBe('16 Mar 2027');
  });

  it('says a time plan’s times by its clock', () => {
    const show = task('s', { start: '2027-06-10T07:15:00Z', end: '2027-06-10T09:45:00Z', duration: 150 });
    expect(close(spanText(show, BERLIN, 'en-GB'))).toBe('10 Jun 2027, 09:15–11:45');
    // No zero before the hour on a clock with AM and PM.
    expect(close(spanText(show, BERLIN, 'en-US')).replace(/\s/g, ' ')).toBe('Jun 10, 2027, 9:15–11:45 AM');
    expect(momentText(show.start ?? '', BERLIN, 'en-US').replace(/\s/g, ' ')).toBe('Jun 10, 2027, 9:15 AM');
  });

  it('says nothing of a task without dates', () => {
    expect(spanText(task('u', { start: null, end: null }), DAYS, 'en-GB')).toBe('');
  });

  it('counts calendar days, and minutes that pass: four hours across the clock change are four', () => {
    expect(length('2027-03-26', '2027-03-31', DAYS)).toBe(5);
    expect(length('2027-03-28T00:00:00Z', '2027-03-28T04:00:00Z', BERLIN)).toBe(240);
  });

  it('moves by units', () => {
    expect(shift('2027-02-28', 1, DAYS)).toBe('2027-03-01');
    expect(shift('2027-03-01', -1, DAYS)).toBe('2027-02-28');
    expect(shift('2027-03-28T00:55:00Z', 5, BERLIN)).toBe('2027-03-28T01:00:00Z');
  });
});

describe('rising', () => {
  /** The most of `places` that stand in rising order, by trying all. */
  const most = (places: readonly number[], above = -1): number =>
    places.reduce(
      (best, place, at) => (place > above ? Math.max(best, 1 + most(places.slice(at + 1), place)) : best),
      0,
    );

  it('leaves as many where they are as can stay, so that one that goes far is the only one to go', () => {
    const rows = Array.from({ length: 2000 }, (_, at) => at);
    expect(rising([...rows.slice(1), 0]).size).toBe(1999);
    expect(rising([1999, ...rows.slice(0, -1)]).has(0)).toBe(false);
    expect([...rising([0, 1, -1, 2])].sort()).toEqual([0, 1, 3]); // -1: one that isn't there yet
    expect(rising([]).size).toBe(0);
    expect(rising([-1, -1]).size).toBe(0);
  });

  it('is the most there are, in any order', () => {
    let state = 7;
    const roll = (below: number) => {
      state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
      return Math.floor((state / 2_147_483_648) * below);
    };
    for (let n = 0; n < 300; n++) {
      const left = Array.from({ length: roll(9) }, (_, at) => at);
      const places: number[] = [];
      while (left.length > 0) places.push(...(roll(4) === 0 ? [-1] : left.splice(roll(left.length), 1)));
      const stay = [...rising(places)].sort((a, b) => a - b).map((at) => places[at] ?? -1);
      expect(stay, String(places)).toEqual([...stay].sort((a, b) => a - b));
      expect(stay, String(places)).not.toContain(-1);
      expect(stay.length, String(places)).toBe(most(places));
    }
  });
});

describe('the plan', () => {
  const phase = task('p', { group: true });
  const tasks = [phase, task('a', { parentId: 'p' }), task('b', { parentId: 'p' }), task('c')];
  const filled = () => {
    const plan = new Plan();
    plan.change(batch({ allTasks: tasks, allLinks: [link('l', 'a', 'b'), link('k', 'b', 'c')] }));
    return plan;
  };

  it('keeps the tree in the order of the list', () => {
    const plan = filled();
    expect(plan.children(null)).toEqual(['p', 'c']);
    expect(plan.children('p')).toEqual(['a', 'b']);
    expect(plan.above('a')).toEqual(['p']);
    expect(plan.numberOf('b')).toBe('1.2');
  });

  it('goes by `position` where it’s given', () => {
    const plan = new Plan();
    plan.change(batch({ allTasks: [task('a', { position: 2 }), task('b', { position: 1 }), task('c')] }));
    expect(plan.children(null)).toEqual(['b', 'a', 'c']);
    plan.change(batch({ tasks: byId(task('a', { position: 0 })) }));
    expect(plan.children(null)).toEqual(['a', 'b', 'c']);
  });

  it('starts anew with a plan of other tasks, and otherwise tells only what differs', () => {
    const plan = new Plan();
    expect(plan.change(batch({ allTasks: tasks })).fresh).toBe(true);
    const diff = plan.change(batch({ allTasks: [phase, { ...tasks[1], name: 'New' } as never, task('d')] }));
    expect(diff).toMatchObject({ fresh: false, changed: ['a'], added: ['d'] });
    expect([...diff.removed].sort()).toEqual(['b', 'c']);
    expect(plan.change(batch({ allTasks: [task('x')] })).fresh).toBe(true);
  });

  it('tells nothing when nothing changed', () => {
    const plan = filled();
    const diff = plan.change(batch({ allTasks: tasks.map((one) => ({ ...one })), tasks: byId(task('c')) }));
    expect(diff).toMatchObject({ fresh: false, changed: [], added: [], removed: [], arranged: [] });
  });

  it('puts a new task last in its group, and one that changes its group too', () => {
    const plan = filled();
    const diff = plan.change(batch({ tasks: byId(task('n', { parentId: 'p' }), task('c', { parentId: 'p' })) }));
    expect(plan.children('p')).toEqual(['a', 'b', 'c', 'n']);
    expect(diff.arranged).toEqual([null, 'p']);
  });

  it('removes what is below a deleted group, and the links of what is gone', () => {
    const plan = filled();
    const diff = plan.change(batch({ deletedTasks: new Set(['p']) }));
    expect([...diff.removed].sort()).toEqual(['a', 'b', 'p']);
    expect(plan.children(null)).toEqual(['c']);
    expect([...diff.linksRemoved].sort()).toEqual(['k', 'l']);
  });

  it('still knows a task that the last change took out, as it was', () => {
    const plan = new Plan();
    plan.change(batch({ allTasks: [task('group', { group: true }), task('one', { parentId: 'group' }), task('two')] }));
    plan.change(batch({ deletedTasks: new Set(['group']) }));
    expect(plan.gone('one')).toMatchObject({ id: 'one', parentId: 'group' });
    expect(plan.gone('two')).toBe(undefined);
    plan.change(batch({ tasks: byId(task('two', { name: 'Other' })) }));
    expect(plan.gone('one')).toBe(undefined);
  });

  it('lets nothing be changed about a heading, whatever its host says', () => {
    const plan = new Plan();
    plan.change(batch({ allTasks: [task('todo', { heading: true }), task('one', { parentId: 'todo' })] }));
    plan.change(batch({ tasks: byId(task('done', { heading: true })) }));
    expect(['todo', 'done', 'one'].map((id) => plan.task(id)?.editable)).toEqual([false, false, true]);
  });

  it('removes a task with its group that had changed just before, unless it had left the group', () => {
    const changed = (parentId: string | null) => {
      const plan = filled();
      plan.change(
        batch({
          tasks: byId(task('a', { parentId, name: 'New' }), task('n', { parentId: 'a' })),
          deletedTasks: new Set(['p']),
        }),
      );
      return plan.children(null);
    };
    expect(changed('p')).toEqual(['c']);
    expect(changed(null)).toEqual(['a', 'c']); // out of the group, and still before C in the list
  });

  it('counts a move the host agreed to before the deletions of the same batch', () => {
    const moved = (id: string, parentId: string | null, afterId: string, deleted: string) => {
      const plan = filled();
      plan.change(batch({ deletedTasks: new Set([deleted]), settled: new Map([[id, { parentId, afterId }]]) }));
      return [plan.children(null), plan.task(id)?.parentId];
    };
    expect(moved('c', 'p', 'a', 'p'), 'into the deleted group').toEqual([[], undefined]);
    expect(moved('a', null, 'c', 'p'), 'out of it').toEqual([['c', 'a'], null]);
    expect(moved('a', null, 'c', 'a'), 'but deleted itself').toEqual([['p', 'c'], undefined]);
  });

  it('keeps a link back until both its ends are there', () => {
    const plan = filled();
    plan.change(batch({ links: byId(link('n', 'a', 'later')) }));
    expect(plan.link('n')).toBe(undefined);
    const diff = plan.change(batch({ tasks: byId(task('later')) }));
    expect(diff.linksChanged).toEqual(['n']);
  });

  it('shows a task whose group isn’t there, or is below itself, at the top', () => {
    const plan = new Plan();
    plan.change(
      batch({
        allTasks: [task('a', { parentId: 'gone' }), task('b', { parentId: 'c' }), task('c', { parentId: 'b' })],
      }),
    );
    expect(plan.children(null)).toEqual(['a', 'b']);
    expect(plan.children('b')).toEqual(['c']);
  });

  it('takes what the host agreed to, and draws a bar again that was put back', () => {
    const plan = filled();
    const settled = new Map([
      ['a', { start: '2027-03-04', end: '2027-03-09', duration: 5 }],
      ['c', null],
      ['gone', null],
    ]);
    const diff = plan.change(batch({ settled }));
    expect(plan.task('a')?.start).toBe('2027-03-04');
    expect(diff.changed).toEqual(['a', 'c']);
  });

  it('takes a row’s new place', () => {
    const plan = filled();
    plan.change(batch({ settled: new Map([['c', { parentId: 'p', afterId: 'a' }]]) }));
    expect(plan.children('p')).toEqual(['a', 'c', 'b']);
    plan.change(batch({ settled: new Map([['b', { parentId: 'p', afterId: null }]]) }));
    expect(plan.children('p')).toEqual(['b', 'a', 'c']);
  });

  it('takes a row’s new place among numbered ones', () => {
    const plan = new Plan();
    plan.change(batch({ allTasks: ['a', 'b', 'c'].map((id, position) => task(id, { position })) }));
    plan.change(batch({ settled: new Map([['c', { parentId: null, afterId: 'a' }]]) }));
    expect(plan.children(null)).toEqual(['a', 'c', 'b']);
  });

  it('knows from when to when it runs, deadlines included', () => {
    const plan = filled();
    plan.change(batch({ tasks: byId(task('c', { deadline: '2027-04-02' }), task('u', { start: null, end: null })) }));
    expect(plan.reach(DAYS)).toEqual(['2027-03-01', '2027-04-03']);
    expect(new Plan().reach(DAYS)).toBe(undefined);
  });
});
