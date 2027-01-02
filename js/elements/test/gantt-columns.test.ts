/** The table's columns (M12 spec §5.1): which there are, what their cells say, and which can be typed into. */
import { describe, expect, it } from 'vitest';
import { type CellContext, canEdit, cellText, cellValue, tableColumns } from '../src/gantt/columns';
import type { GanttColumn } from '../src/gantt/types';
import { english, german, task } from './gantt-fixtures';

const days: CellContext = { clock: { unit: 'day', zone: 'UTC' }, translator: english };
const times: CellContext = { clock: { unit: 'time', zone: 'Europe/Berlin' }, translator: english };
const column = (key: string, more: Partial<GanttColumn> = {}): GanttColumn => ({ key, label: key, ...more });

describe('the columns', () => {
  it('are name, start, days and progress when the host names none', () => {
    expect(tableColumns(undefined, english).map(({ key, label }) => [key, label])).toEqual([
      ['name', 'Task'],
      ['start', 'Start'],
      ['duration', 'Duration'],
      ['progress', 'Progress'],
    ]);
  });

  it('always have the name, which holds the tree', () => {
    expect(tableColumns([column('cost')], english).map((one) => one.key)).toEqual(['name', 'cost']);
    expect(tableColumns([column('number'), column('name')], english).map((one) => one.key)).toEqual(['number', 'name']);
  });

  it('leave out a second one of the same key', () => {
    expect(tableColumns([column('name'), column('a'), column('a')], english)).toHaveLength(2);
  });
});

describe('a cell', () => {
  const dig = task('dig', { progress: 40, deadline: '2027-03-08' });

  it('says the task’s own values in the reader’s language, the last day for an end', () => {
    expect(cellText(dig, column('start'), days)).toBe('1 Mar 2027');
    expect(cellText(dig, column('end'), days)).toBe('5 Mar 2027');
    expect(cellText(dig, column('duration'), days)).toBe('5 days');
    expect(cellText(dig, column('progress'), days)).toBe('40%');
    expect(cellText(dig, column('deadline'), days)).toBe('8 Mar 2027');
    expect(cellText(dig, column('duration'), { ...days, translator: german })).toBe('5 Tage');
  });

  it('says a time plan’s times by its clock, and minutes as hours', () => {
    const show = task('s', { start: '2027-03-15T08:30:00Z', end: '2027-03-15T10:00:00Z', duration: 90 });
    expect(cellText(show, column('start'), times)).toMatch(/15 Mar 2027, 09:30/);
    expect(cellText(show, column('duration'), times)).toBe('1 hr, 30 mins');
  });

  it('leaves empty what a task doesn’t have', () => {
    const open = task('o', { start: null, end: null, duration: 0 });
    for (const key of ['start', 'end', 'duration', 'deadline', 'cost'])
      expect(cellText(open, column(key), days)).toBe('');
    expect(cellText(task('m', { milestone: true, duration: 0 }), column('duration'), days)).toBe('');
  });

  it('says a host’s value as its editor has it, a broken one as it is', () => {
    const cells = { cost: '1200.5', due: '2027-03-08', kind: 'x', note: '<b>n</b>', odd: 'soon' };
    const row = task('a', { cells });
    const number = column('cost', { editor: 'number' });
    expect(cellText(row, number, days)).toBe('1,200.5');
    expect(cellText(row, number, { ...days, translator: german })).toBe('1.200,5');
    expect(cellText(row, column('due', { editor: 'date' }), days)).toBe('8 Mar 2027');
    expect(cellText(row, column('kind', { editor: 'select', options: [{ value: 'x', label: 'Extra' }] }), days)).toBe(
      'Extra',
    );
    expect(cellText(row, column('note'), days)).toBe('<b>n</b>');
    expect(cellText(row, column('odd', { editor: 'number' }), days)).toBe('soon');
    expect(cellText(row, column('odd', { editor: 'date' }), days)).toBe('soon');
  });

  it('gives its editor the value behind the text', () => {
    expect(cellValue(dig, column('end'), days)).toBe('2027-03-05');
    expect(cellValue(dig, column('duration'), days)).toBe(5);
    expect(cellValue(dig, column('progress'), days)).toBe(40);
    expect(cellValue(task('a', { cells: { cost: '3.5' } }), column('cost', { editor: 'number' }), days)).toBe(3.5);
    expect(cellValue(dig, column('cost', { editor: 'number' }), days)).toBe(null);
  });

  it('starts a milestone’s editor on the day that its cell says', () => {
    const start = column('start', { editor: 'date' });
    const at = { milestone: true, start: '2027-03-06', end: '2027-03-06', duration: 0 };
    expect(cellText(task('m', at), start, days)).toBe('5 Mar 2027');
    expect(cellValue(task('m', at), start, days)).toBe('2027-03-05');
    expect(cellValue(task('m', { ...at, milestoneAt: 'start' }), start, days)).toBe('2027-03-06');
  });

  it('can be typed into where the column has an editor and the task takes it', () => {
    const typing = (key: string) => column(key, { editor: key === 'name' ? 'text' : 'number' });
    expect(canEdit(dig, typing('duration'))).toBe(true);
    expect(canEdit(dig, column('duration'))).toBe(false);
    expect(canEdit({ ...dig, editable: false }, typing('name'))).toBe(false);
    // A group's dates and progress are its tasks', and a milestone has no duration (spec §3.2, §3.8).
    const group = task('g', { group: true });
    for (const key of ['start', 'end', 'duration', 'progress']) expect(canEdit(group, typing(key))).toBe(false);
    expect(canEdit(group, typing('name'))).toBe(true);
    expect(canEdit(group, typing('deadline'))).toBe(true);
    expect(canEdit(task('m', { milestone: true }), typing('duration'))).toBe(false);
    expect(canEdit(dig, typing('number'))).toBe(false);
  });

  it('can’t be typed into where the task has locked the cell, and only there', () => {
    const typing = (key: string) => column(key, { editor: key === 'name' ? 'text' : 'number' });
    const total = task('g', { group: true, cells: { cost: '40' }, locked: ['cost', 'name'] });
    expect(canEdit(total, typing('cost'))).toBe(false);
    expect(canEdit(total, typing('name'))).toBe(false);
    expect(canEdit(total, typing('hours'))).toBe(true);
    expect(canEdit({ ...total, locked: [] }, typing('cost'))).toBe(true);
    expect(canEdit(task('d'), typing('cost'))).toBe(true);
  });
});
