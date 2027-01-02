/** The table's columns (M12 spec §5.1): which there are, what their cells say and what can be typed into them. */
import { formatLocale, type Translator, wordsLocale } from '@open-scheduler/core';
import { type Clock, lastDay, milestoneDay, momentText } from './model';
import type { GanttColumn, GanttTask, GanttUnit, GanttWords } from './types';

export interface CellContext {
  clock: Clock;
  translator: Translator;
}

/** What the columns that read the task itself are like, unless the host says otherwise. */
const BUILT_IN: Readonly<
  Record<string, { width: number; times?: number; editor?: GanttColumn['editor']; end?: boolean }>
> = {
  number: { width: 56 },
  name: { width: 240, editor: 'text' },
  start: { width: 132, times: 196, editor: 'date' },
  end: { width: 132, times: 196, editor: 'date' },
  duration: { width: 92, times: 128, editor: 'number', end: true },
  progress: { width: 68, editor: 'number', end: true },
  deadline: { width: 132, times: 196, editor: 'date' },
};

/** A group's dates and progress come from what is in it (spec §3.2, §3.8). */
const FROM_BELOW: readonly string[] = ['start', 'end', 'duration', 'progress'];

const DAY = /^\d{4}-\d\d-\d\d$/;

function builtIn(key: string, t: Translator['t']): GanttColumn {
  const editor = BUILT_IN[key]?.editor;
  return { key, label: t(`gantt.column.${key}`), ...(editor && { editor }) };
}

/** The host's columns, or ours without any. The name is always among them: it holds the tree. */
export function tableColumns(given: readonly GanttColumn[] | undefined, { t }: Translator): GanttColumn[] {
  if (!given || given.length === 0) return ['name', 'start', 'duration', 'progress'].map((key) => builtIn(key, t));
  const columns = [...new Map(given.toReversed().map((column) => [column.key, column])).values()].reverse();
  return columns.some((column) => column.key === 'name') ? columns : [builtIn('name', t), ...columns];
}

/** In a time plan (`times`) the dates are longer: they have times. */
export function columnWidth(column: GanttColumn, unit: GanttUnit): number {
  const own = BUILT_IN[column.key];
  return column.width ?? (unit === 'time' ? own?.times : undefined) ?? own?.width ?? 120;
}

/** Whether a column's texts stand at its end, as numbers do, one under the other. */
export function atEnd(column: GanttColumn): boolean {
  return BUILT_IN[column.key]?.end ?? column.editor === 'number';
}

/** What the cell's editor starts with: a number, a day or moment as text, an option's value, or a text. */
export function cellValue(task: GanttTask, column: GanttColumn, { clock }: CellContext): string | number | null {
  switch (column.key) {
    case 'number':
      return null;
    case 'name':
      return task.name;
    case 'start':
      return task.start && task.milestone && clock.unit === 'day' ? milestoneDay(task) : task.start;
    case 'end':
      return task.end && clock.unit === 'day' ? (task.milestone ? milestoneDay(task) : lastDay(task.end)) : task.end;
    case 'duration':
      return task.duration;
    case 'progress':
      return task.progress;
    case 'deadline':
      return task.deadline;
  }
  const text = task.cells?.[column.key] ?? '';
  if (text === '') return null;
  return column.editor === 'number' && Number.isFinite(Number(text)) ? Number(text) : text;
}

/** What the cell says. The outline number isn't here: it's the plan's to know. */
export function cellText(task: GanttTask, column: GanttColumn, context: CellContext): string {
  if (task.heading && column.key !== 'name') return '';
  const { clock, translator } = context;
  const tag = formatLocale(translator.locale);
  const value = cellValue(task, column, context);
  if (value === null) return '';
  switch (column.key) {
    case 'name':
      return task.name;
    case 'start':
    case 'end':
    case 'deadline':
      return momentText(String(value), clock, translator.locale);
    case 'duration':
      return task.duration > 0 ? durationText(task.duration, context) : '';
    case 'progress':
      return percentText(task.progress, translator);
  }
  if (typeof value === 'number') return new Intl.NumberFormat(tag, { maximumFractionDigits: 20 }).format(value);
  if (column.editor === 'date') return DAY.test(value) ? momentText(value, clock, translator.locale) : value;
  if (column.editor === 'select') return column.options?.find((option) => option.value === value)?.label ?? value;
  return value;
}

/** What the chart says of tasks, in the host's words where it has some. */
export function aboutTasks(
  { t, locale }: Translator,
  words: GanttWords | undefined,
  key: 'add' | 'said.added' | 'said.deleted',
  params: { count?: number; name?: string } = {},
): string {
  if (!words) return t(`gantt.${key}`, params);
  const text = t(`gantt.own.${key}`, { ...words, ...params });
  // A word is written as in the middle of a sentence. What was deleted may begin with a name, which stays as it is.
  return key === 'said.deleted' ? text : text.charAt(0).toLocaleUpperCase(locale) + text.slice(1);
}

export function percentText(percent: number, translator: Translator): string {
  return new Intl.NumberFormat(formatLocale(translator.locale), { style: 'percent' }).format(percent / 100);
}

/** "5 days", or a time plan's minutes as "1 hr, 30 mins". */
export function durationText(duration: number, { clock, translator }: CellContext): string {
  if (clock.unit === 'day') return translator.t('gantt.days', { count: duration });
  const words = wordsLocale(translator.locale);
  const parts = [
    ['hour', Math.floor(duration / 60)],
    ['minute', duration % 60],
  ] as const;
  const said = parts
    .filter(([, amount]) => amount > 0)
    .map(([unit, amount]) =>
      new Intl.NumberFormat(words, { style: 'unit', unit, unitDisplay: 'short' }).format(amount),
    );
  return new Intl.ListFormat(words, { style: 'short', type: 'unit' }).format(said);
}

/** Whether the reader may type into this cell, in a chart that isn't read-only. */
export function canEdit(task: GanttTask, column: GanttColumn): boolean {
  if (task.heading || !task.editable || !column.editor || column.key === 'number') return false;
  if (task.locked?.includes(column.key)) return false;
  if (task.group && FROM_BELOW.includes(column.key)) return false;
  return !(task.milestone && (column.key === 'duration' || column.key === 'end'));
}
