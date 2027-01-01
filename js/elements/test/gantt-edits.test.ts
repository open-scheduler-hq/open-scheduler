/** What the planner's hand did, as the events say it (M12 spec §3.5, §5.3). */
import { describe, expect, it } from 'vitest';
import {
  afterEdit,
  asksFor,
  landed,
  linkType,
  moveBy,
  moveTo,
  placed,
  readDay,
  typed,
  writeLength,
} from '../src/gantt/edits';
import { type Clock, Plan, toDay } from '../src/gantt/model';
import { batch, task } from './gantt-fixtures';

const DAYS: Clock = { unit: 'day', zone: 'UTC' };
const TIMES: Clock = { unit: 'time', zone: 'Europe/Berlin' };

describe('a bar', () => {
  const bar = task('a');

  it('that was dragged tells its start alone', () => {
    expect(placed(bar, { start: '2027-03-04' }, DAYS)).toEqual({ start: '2027-03-04' });
  });

  it('whose end was pulled tells the end and how long it is', () => {
    expect(placed(bar, { end: '2027-03-09' }, DAYS)).toEqual({ end: '2027-03-09', duration: 8 });
  });

  it('whose start was pulled tells all three, as the end stays', () => {
    expect(placed(bar, { start: '2027-03-03', end: bar.end ?? '' }, DAYS)).toEqual({
      start: '2027-03-03',
      end: '2027-03-06',
      duration: 3,
    });
  });

  it('tells nothing when it’s where it was', () => {
    expect(placed(bar, { start: '2027-03-01' }, DAYS)).toBe(undefined);
    expect(placed(bar, { end: '2027-03-06' }, DAYS)).toBe(undefined);
  });

  it('is never shorter than one unit', () => {
    expect(placed(bar, { end: '2027-03-01' }, DAYS)).toEqual({ end: '2027-03-02', duration: 1 });
    expect(placed(bar, { start: '2027-03-20', end: '2027-03-06' }, DAYS)).toMatchObject({ start: '2027-03-05' });
    const show = task('s', { start: '2027-03-28T00:00:00Z', end: '2027-03-28T04:00:00Z', duration: 240 });
    expect(placed(show, { end: '2027-03-27T23:00:00Z' }, TIMES)).toEqual({ end: '2027-03-28T00:05:00Z', duration: 5 });
  });
});

describe('a link', () => {
  it('has its type from the ends it was pulled from and to', () => {
    expect(linkType('end', 'start')).toBe('fs');
    expect(linkType('start', 'start')).toBe('ss');
    expect(linkType('end', 'end')).toBe('ff');
    expect(linkType('start', 'end')).toBe('sf');
    expect(linkType('right', 'left')).toBe('fs');
    expect(linkType(undefined, undefined)).toBe('fs');
  });
});

describe('a row', () => {
  //  p ─ a, b ─ b1 ;  c ;  d
  const plan = new Plan();
  plan.change(
    batch({
      allTasks: [
        task('p', { group: true }),
        task('a', { parentId: 'p' }),
        task('b', { parentId: 'p', group: true }),
        task('b1', { parentId: 'b' }),
        task('c'),
        task('d'),
      ],
    }),
  );

  it('goes into the row above it, and out after its group', () => {
    expect(moveBy(plan, 'c', 'in')).toEqual({ parentId: 'p', afterId: 'b' });
    expect(moveBy(plan, 'd', 'in')).toEqual({ parentId: 'c', afterId: null });
    expect(moveBy(plan, 'a', 'out')).toEqual({ parentId: null, afterId: 'p' });
  });

  it('goes up and down among its siblings', () => {
    expect(moveBy(plan, 'b', 'up')).toEqual({ parentId: 'p', afterId: null });
    expect(moveBy(plan, 'd', 'up')).toEqual({ parentId: null, afterId: 'p' });
    expect(moveBy(plan, 'a', 'down')).toEqual({ parentId: 'p', afterId: 'b' });
  });

  it('stays where there is nowhere to go', () => {
    expect(moveBy(plan, 'p', 'in')).toBe(undefined);
    expect(moveBy(plan, 'p', 'out')).toBe(undefined);
    expect(moveBy(plan, 'p', 'up')).toBe(undefined);
    expect(moveBy(plan, 'd', 'down')).toBe(undefined);
    expect(moveBy(plan, 'gone', 'up')).toBe(undefined);
  });

  it('is dropped before, after and into another', () => {
    expect(moveTo(plan, 'd', 'c', 'before')).toEqual({ parentId: null, afterId: 'p' });
    expect(moveTo(plan, 'd', 'p', 'before')).toEqual({ parentId: null, afterId: null });
    expect(moveTo(plan, 'd', 'a', 'after')).toEqual({ parentId: 'p', afterId: 'a' });
    expect(moveTo(plan, 'd', 'p', 'into')).toEqual({ parentId: 'p', afterId: 'b' });
  });

  it('isn’t dropped into itself or what is below it, nor where it is', () => {
    expect(moveTo(plan, 'p', 'p', 'after')).toBe(undefined);
    expect(moveTo(plan, 'p', 'b1', 'after')).toBe(undefined);
    expect(moveTo(plan, 'b', 'b1', 'into')).toBe(undefined);
    expect(moveTo(plan, 'c', 'p', 'after')).toBe(undefined);
    expect(moveTo(plan, 'c', 'd', 'before')).toBe(undefined);
  });
});

describe('a typed value', () => {
  it('is whole for a duration, and a step at least', () => {
    const column = { key: 'duration', label: '', editor: 'number' } as const;
    expect([2.4, 0.2, 2.5].map((value) => typed(column, value, DAYS))).toEqual([2, 1, 3]);
    expect([7, 1, 93].map((value) => typed(column, value, TIMES))).toEqual([5, 5, 95]);
  });

  it('is a length as people write it', () => {
    const column = { key: 'duration', label: '', editor: 'number' } as const;
    const days = { '7': 7, '2.4': 2, '2,5': 3, '3 days': 3, '1 week': 7, '2w': 14, '1 week 2 days': 9, '2 Wochen': 14 };
    for (const [text, value] of Object.entries(days)) expect(typed(column, text, DAYS), text).toBe(value);
    for (const text of ['0', '-2', 'soon', '3 hours', '1 2', '1:30', '3 x'])
      expect(typed(column, text, DAYS), text).toBe(null);
    // A time plan's plain number is hours, as in the task's form.
    const times = {
      ...{ '3': 180, '1.5': 90, '1:30': 90, '0:05': 5, '90 min': 90, '1h 30m': 90, '1 h 30': 90, '1 hr, 30 mins': 90 },
      ...{ '2 Std.': 120, '1 Std., 30 Min.': 90, '1 day': 1440, '7 min': 5 },
    };
    for (const [text, value] of Object.entries(times)) expect(typed(column, text, TIMES), text).toBe(value);
    for (const text of ['1:75', '0:00', 'min', '1:2:3']) expect(typed(column, text, TIMES), text).toBe(null);
  });

  it('starts as it can be typed again', () => {
    expect([5, 12].map((days) => writeLength(days, DAYS))).toEqual(['5', '12']);
    expect([5, 90, 180, 1500].map((minutes) => writeLength(minutes, TIMES))).toEqual(['0:05', '1:30', '3:00', '25:00']);
  });

  it('asks for nothing where a task can’t be without', () => {
    expect(['name', 'start', 'end', 'duration', 'progress'].some((key) => asksFor(key, null))).toBe(false);
    expect(asksFor('deadline', null) && asksFor('owner', null) && asksFor('name', 'A')).toBe(true);
  });

  it('reads a day as the field writes it, in shorter forms too', () => {
    const read = (text: string, sample: string) => {
      const day = readDay(text, sample, 2027);
      return day && toDay(day);
    };
    const [british, german, american] = ['22/11/2033', '22.11.2033', '11/22/2033'];
    for (const text of ['19/02/2027', '19/2/27', '19.2.2027', '19-02-2027', ' 19/2 ', '2027-02-19']) {
      expect(read(text, british), text).toBe('2027-02-19');
    }
    expect(read('19.2.', german)).toBe('2027-02-19');
    expect(read('2/19/27', american)).toBe('2027-02-19');
    expect(read('29/02/2028', british)).toBe('2028-02-29');
  });

  it('is never another day than the one typed', () => {
    for (const text of [
      '30/02/2027',
      '19/13/2027',
      '2/19/2027',
      '0/1/2027',
      '2027-02-30',
      '19',
      'soon',
      '',
      '1/2/3/4',
    ]) {
      expect(readDay(text, '22/11/2033', 2027), text).toBe(null);
    }
    // On the way to a whole year: Bryntum's date picker can't take the year 202.
    for (const text of ['19/2/2', '19/2/202', '19/2/0202', '19/2/20271']) {
      expect(readDay(text, '22/11/2033', 2027), text).toBe(null);
    }
    // Bryntum reads 19 January here.
    expect(readDay('19 Feb 2027', '22/11/2033', 2027)).toBe(null);
  });

  it('is what the column’s editor writes', () => {
    expect(typed({ key: 'name', label: '', editor: 'text' }, '  Dig ', DAYS)).toBe('Dig');
    expect(typed({ key: 'owner', label: '', editor: 'text' }, ' ', DAYS)).toBe(null);
    expect(typed({ key: 'duration', label: '', editor: 'number' }, 7, DAYS)).toBe(7);
    expect(typed({ key: 'cost', label: '', editor: 'number' }, undefined, DAYS)).toBe(null);
    expect(typed({ key: 'due', label: '', editor: 'date' }, new Date(2027, 2, 15), DAYS)).toBe('2027-03-15');
    expect(typed({ key: 'kind', label: '', editor: 'select' }, 'x', DAYS)).toBe('x');
  });

  it('for the end is the day after the last one, as `end` is everywhere', () => {
    expect(typed({ key: 'end', label: '', editor: 'date' }, new Date(2027, 2, 15), DAYS)).toBe('2027-03-16');
  });

  it('for the start of a milestone at a day’s end is the moment: the day after the one typed', () => {
    const start = { key: 'start', label: '', editor: 'date' } as const;
    const day = new Date(2027, 2, 15);
    const at = (more: object) => task('m', { milestone: true, ...more });
    expect(typed(start, day, DAYS, at({}))).toBe('2027-03-16');
    expect(typed(start, day, DAYS, at({ milestoneAt: 'start' }))).toBe('2027-03-15');
    expect(typed(start, day, DAYS, task('a'))).toBe('2027-03-15');
  });

  it('for a time plan’s start is an instant by the plan’s clock, for a column of the host’s a day', () => {
    const at = new Date(2027, 2, 15, 9, 30);
    expect(typed({ key: 'start', label: '', editor: 'date' }, at, TIMES)).toBe('2027-03-15T08:30:00Z');
    expect(typed({ key: 'end', label: '', editor: 'date' }, at, TIMES)).toBe('2027-03-15T08:30:00Z');
    expect(typed({ key: 'due', label: '', editor: 'date' }, at, TIMES)).toBe('2027-03-15');
  });
});

describe('what the plan keeps when the host only agrees', () => {
  const bar = task('a', { cells: { cost: '1', owner: 'Ada' } });

  it('a dragged bar keeps its length, also across a clock change', () => {
    expect(landed(bar, { start: '2027-03-04' }, DAYS)).toEqual({ start: '2027-03-04', end: '2027-03-09' });
    const show = task('s', { start: '2027-03-27T00:00:00Z', end: '2027-03-27T04:00:00Z', duration: 240 });
    expect(landed(show, { start: '2027-03-28T00:00:00Z' }, TIMES).end).toBe('2027-03-28T04:00:00Z');
  });

  it('a pulled end or start is what it was let go at', () => {
    expect(landed(bar, { end: '2027-03-09', duration: 8 }, DAYS)).toMatchObject({ end: '2027-03-09', duration: 8 });
  });

  it('a typed value, with what goes with it', () => {
    expect(afterEdit(bar, 'name', 'Dig', DAYS)).toEqual({ name: 'Dig' });
    expect(afterEdit(bar, 'start', '2027-03-04', DAYS)).toEqual({ start: '2027-03-04', end: '2027-03-09' });
    expect(afterEdit(bar, 'end', '2027-03-09', DAYS)).toEqual({ end: '2027-03-09', duration: 8 });
    // An end before the start is the host's to refuse; until then no length below zero shows.
    expect(afterEdit(bar, 'end', '2027-02-09', DAYS)).toEqual({ end: '2027-02-09' });
    expect(afterEdit(bar, 'duration', 2, DAYS)).toEqual({ end: '2027-03-03', duration: 2 });
    expect(afterEdit(task('u', { start: null, end: null }), 'duration', 2, DAYS)).toEqual({ duration: 2 });
    expect(afterEdit(bar, 'deadline', null, DAYS)).toEqual({ deadline: null });
    expect(afterEdit(bar, 'cost', 2.5, DAYS)).toEqual({ cells: { cost: '2.5' } });
  });
});
