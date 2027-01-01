'use client';
/** @open-scheduler/react/gantt: `<Gantt>`, on Bryntum Gantt Community (an optional peer dependency). */
import type {
  GanttColumn,
  GanttLink,
  GanttTask,
  GanttUnit,
  GanttZoom,
  OsGanttEventMap,
} from '@open-scheduler/elements/gantt';
import { component } from './component.js';
import type { CommonProps, EventProps, Flag, Theme } from './types.js';

export type GanttProps = CommonProps &
  EventProps<OsGanttEventMap> & {
    /** All tasks of the plan. For a few changes there's the element's `apply`, through the `ref`. */
    tasks?: readonly GanttTask[];
    links?: readonly GanttLink[];
    columns?: readonly GanttColumn[];
    /** What a bar's tooltip says: text, in lines. */
    tooltip?: (id: string) => string;
    unit?: GanttUnit;
    /** The zone a time plan is shown in. */
    timeZone?: string;
    /** A BCP 47 tag: `de`, `en-GB`, `en-US`. */
    locale?: string;
    theme?: Theme;
    zoom?: GanttZoom;
    /** The day, or in a time plan the instant, of the today line. */
    today?: string;
    readOnly?: Flag;
    showCritical?: Flag;
  };

/** `<os-gantt>`: a plan's tasks as a table and a chart. Each `on…` event brings a `done` that wants an answer. */
export const Gantt = component<GanttProps>('os-gantt', () => import('@open-scheduler/elements/gantt'), [
  'tasks',
  'links',
  'columns',
  'tooltip',
]);
