/**
 * What is drawn in and beside a bar (M12 spec §5.1): how much is done, the name, the deadline and the marks. All of it
 * is ours: in Bryntum's free tier a bar is a colored box. Each part is a plain description with its text as text, never
 * as HTML, so a name such as `<img onerror=…>` is only ever read.
 */
import type { Translator } from '@open-scheduler/core';
import { percentText } from './columns';
import { type Clock, deadlineEnd, momentText, spanText } from './model';
import type { GanttTask } from './types';

/** An element to draw, in the form Bryntum takes (its `DomConfig`), without its `html`. */
export interface Part {
  tag?: string;
  className?: string;
  text?: string;
  style?: Record<string, string>;
  children?: Part[];
  'aria-hidden'?: 'true';
}

export interface BarContext {
  clock: Clock;
  translator: Translator;
  showCritical: boolean;
  /** Whether a link into the task is broken. */
  broken: boolean;
  /** Whether it waits for the host's answer. */
  pending: boolean;
  /** Where the bar starts and ends on the time axis, in pixels. */
  left: number;
  right: number;
  /** Where a moment is on the time axis, in pixels; undefined outside it. */
  x: (moment: string) => number | undefined;
}

export interface BarLook {
  classes: string[];
  color: string | undefined;
  parts: Part[];
}

type Mark = 'critical' | 'late' | 'broken' | 'parked';

function marksOf(task: GanttTask, { showCritical, broken }: BarContext): Mark[] {
  const marks: [Mark, boolean][] = [
    ['critical', showCritical && task.critical],
    ['late', task.late],
    ['broken', broken],
    ['parked', task.parked],
  ];
  return marks.flatMap(([mark, on]) => (on ? [mark] : []));
}

export function barLook(task: GanttTask, context: BarContext): BarLook {
  const marks = marksOf(task, context);
  const parts: Part[] = [];
  if (!task.milestone && task.progress > 0) {
    parts.push({ className: 'osg-done', style: { width: `${Math.min(task.progress, 100)}%` } });
  }
  const deadline = task.deadline ? context.x(deadlineEnd(task.deadline, context.clock)) : undefined;
  if (deadline !== undefined) {
    parts.push({
      className: task.late ? 'osg-deadline osg-missed' : 'osg-deadline',
      style: { insetInlineStart: `${deadline - context.left}px` },
    });
  }
  const beside = besideDeadline(deadline, context);
  parts.push({
    className: 'osg-beside',
    ...(beside !== undefined && { style: { insetInlineStart: `${beside}px` } }),
    children: [
      { tag: 'span', className: 'osg-name', text: task.label ?? task.name },
      ...marks.map((mark) => ({
        tag: 'span',
        className: `osg-mark osg-mark-${mark}`,
        children: [
          { tag: 'i', className: `osg-icon osg-icon-${mark}`, 'aria-hidden': 'true' as const },
          { tag: 'span', text: context.translator.t(`gantt.${mark}`) },
        ],
      })),
    ],
  });
  const classes = marks.map((mark) => `osg-${mark}`);
  if (task.group) classes.push('osg-group');
  if (task.milestone) classes.push('osg-milestone');
  if (context.pending) classes.push('osg-pending');
  if (task.dimmed) classes.push('osg-dimmed');
  return { classes, color: safeColor(task.color), parts };
}

/** Where the name begins if the deadline stands right after the bar, where the name would be: behind the deadline. */
function besideDeadline(deadline: number | undefined, { left, right }: BarContext): number | undefined {
  const near = deadline !== undefined && deadline > right && deadline < right + 200;
  return near ? deadline - left + 8 : undefined;
}

/** A bar's name for a screen reader: everything that is drawn, in words. */
export function barLabel(task: GanttTask, context: BarContext): string {
  const { clock, translator } = context;
  const said = [task.label ?? task.name, spanText(task, clock, translator.locale)];
  if (task.progress > 0) said.push(translator.t('gantt.done', { percent: percentText(task.progress, translator) }));
  if (task.deadline) {
    said.push(translator.t('gantt.deadline', { date: momentText(task.deadline, clock, translator.locale) }));
  }
  said.push(...marksOf(task, context).map((mark) => translator.t(`gantt.${mark}`)));
  return said.filter((text) => text !== '').join(', ');
}

const COLOR = /^(#[0-9a-f]{3,8}|[a-z]{3,30}|(rgb|hsl|hwb|lab|lch|oklab|oklch)a?\([-+\d\s.,%/a-z]+\))$/i;

/** `color` if it's one and nothing else: a style could also load something from another host. */
export function safeColor(color: string | null): string | undefined {
  return color !== null && COLOR.test(color) ? color : undefined;
}
