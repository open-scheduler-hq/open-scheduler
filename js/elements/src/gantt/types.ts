/**
 * What `<os-gantt>` takes and what it tells (M12 spec §5.3). The element loads nothing and calculates no date: a host
 * gives it tasks and links, and it says what the planner's hand did.
 *
 * Dates are texts: in a day plan calendar days (`2027-03-15`), in a time plan instants (`2027-03-15T08:00:00Z`). An
 * `end` is exclusive: a task of 5 days from 1 March ends on `2027-03-06`, and shows 5 March as its last day.
 */

/** A day plan counts calendar days, a time plan minutes. */
export type GanttUnit = 'day' | 'time';

export const ZOOMS = ['hour', 'day', 'week', 'month', 'quarter', 'year'] as const;
export type GanttZoom = (typeof ZOOMS)[number];

export interface GanttTask {
  id: string;
  /** The group it's in; null at the top. */
  parentId: string | null;
  name: string;
  milestone: boolean;
  group: boolean;
  /** Null: without dates yet. A milestone's `start` and `end` are the same: the moment it stands at. */
  start: string | null;
  end: string | null;
  /** In days, or in minutes in a time plan. */
  duration: number;
  /** 0 to 100. */
  progress: number;
  critical: boolean;
  /** Ends after its deadline. */
  late: boolean;
  /** In the plan, but left out of everything. */
  parked: boolean;
  /** Whether the reader may change it. */
  editable: boolean;
  /** A CSS color (`#1565c0`), or the plan's own. */
  color: string | null;
  /** In a day plan the last day it may end on. */
  deadline: string | null;
  /** The text beside its bar; its name without one. */
  label?: string;
  /** The values of the host's own columns, by their key. */
  cells?: Record<string, string>;
  /** Its place among its siblings; without, as they come in the list, and a new one last. */
  position?: number;
  /** In a day plan, whether a milestone stands at the end of its day, as they do by default, or at its start. */
  milestoneAt?: 'end' | 'start';
  /** Greyed: the row is only there for what is below it, as a group of which a filter shows one task. */
  dimmed?: boolean;
  /** An open group, whatever the reader folded, as where a filter found something in it. Without, it's as they left it. */
  unfolded?: boolean;
  /** No task, but a heading over those in it, as where a host groups them by status: only its name shows, and it folds.
   * Nothing else can be done with it, whatever `editable` says. */
  heading?: boolean;
  /** The columns, by their keys, whose cell can't be typed into on this task, as where a group shows a total. */
  locked?: readonly string[];
  /** What the `number` column shows, as where a filter leaves rows out; without, its place among the rows. */
  number?: string;
}

/** A period marked behind the bars, such as a trade fair or a summer break. One that is over before it starts isn't. */
export interface GanttPeriod {
  id: string;
  name: string;
  /** A CSS color, or the chart's own. */
  color: string | null;
  start: string;
  /** Exclusive, as a task's. */
  end: string;
}

/** Finish to start, start to start, finish to finish, start to finish. */
export type GanttLinkType = 'fs' | 'ss' | 'ff' | 'sf';

export interface GanttLink {
  id: string;
  source: string;
  target: string;
  type: GanttLinkType;
  lag: number;
  /** A fixed or started task stands earlier than this link asks. */
  broken: boolean;
}

export interface GanttOption {
  value: string;
  label: string;
}

/**
 * A column of the table. `number`, `name`, `start`, `end`, `duration`, `progress` and `deadline` read the task itself;
 * any other key reads `cells`, where a value is written as its editor has it: a date as `YYYY-MM-DD`, a number with a
 * point, one of `options` by its `value`. Without an editor the text shows as it is.
 */
export interface GanttColumn {
  key: string;
  label: string;
  /** In pixels. */
  width?: number;
  editor?: 'text' | 'number' | 'date' | 'select';
  options?: GanttOption[];
}

/** What a host calls its tasks, one and several of them, such as "step" and "steps". */
export interface GanttWords {
  task: string;
  tasks: string;
}

export interface GanttChanges {
  tasks?: readonly GanttTask[];
  links?: readonly GanttLink[];
  deletedTasks?: readonly string[];
  deletedLinks?: readonly string[];
}

/**
 * The host's answer. `true` keeps what the hand did, or what `apply` brought meanwhile; `false` puts it back to what
 * the host gave last. `message` is shown and read out either way.
 */
export type GanttDone = (ok: boolean, message?: string) => void;

export interface OsGanttEventMap {
  /** A bar was dragged (`start`), its end was pulled (`end`, `duration`), or its start (all three). */
  'os-gantt-place': { id: string; start?: string; end?: string; duration?: number; done: GanttDone };
  'os-gantt-link': { source: string; target: string; type: GanttLinkType; done: GanttDone };
  /**
   * A cell was typed into: `value` as the column's editor writes it, null for an emptied one. As in a task, an `end` is
   * exclusive (the day after the one typed), and the `start` of a milestone at a day's end is that moment: also the day
   * after the one typed.
   */
  'os-gantt-edit': { id: string; key: string; value: string | number | null; done: GanttDone };
  /** A row goes into `parentId`, after `afterId`, or first there. */
  'os-gantt-move': { id: string; parentId: string | null; afterId: string | null; done: GanttDone };
  /** Dates were drawn for a task without any, or (`id` null) a new one was drawn, or named in the last row. */
  'os-gantt-draw': { id: string | null; start: string | null; end: string | null; name?: string; done: GanttDone };
  /** Other dates came into view: the first and the last day of them, or in a time plan the moments at its edges. */
  'os-gantt-shown': { start: string; end: string };
  /** A column was pulled to this width, in pixels. It stays so wide while the chart has the same columns. */
  'os-gantt-resize': { key: string; width: number };
  'os-gantt-open': { id: string };
  'os-gantt-open-link': { id: string };
  'os-gantt-delete': { ids: string[] };
  /**
   * A menu was asked for on a task's row or bar: with the right button, the menu key, Shift+F10 or a finger held there.
   * `x` and `y`: where, in the window. `ids`: the chosen tasks if this is one of them, else this one. A page that shows
   * a menu calls the event's `preventDefault`; otherwise the browser shows its own.
   */
  'os-gantt-menu': { id: string; ids: string[]; x: number; y: number };
}

export type OsGanttEventName = keyof OsGanttEventMap;
