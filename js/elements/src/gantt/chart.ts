/**
 * Bryntum's chart (docs/bryntum.md, "Gantt Community"): made from our plan, and changed by what differs. Bryntum never
 * calculates here: every task is `manuallyScheduled`, and gets its start and end, never a duration, as Bryntum would
 * work out the end from it again. What a bar and a cell show comes from our plan by the row's ID.
 */
import { type DomConfig, StringHelper } from '@bryntum/core-community';
import type { Gantt, TaskModel } from '@bryntum/gantt-community';
import GanttView from '@bryntum/gantt-community/lib/Gantt/view/Gantt.js';
import '@bryntum/gantt-community/lib/Gantt/localization/De.js';
import '@bryntum/gantt-community/lib/Gantt/localization/EnGb.js';
import '@bryntum/core-community/lib/Core/widget/DateTimeField.js';
import './day-field';
import '@bryntum/grid-community/lib/Grid/feature/RegionResize.js';
import { type Translator, weekStartDay } from '@open-scheduler/core';
import { type BarContext, barLabel, barLook, safeColor } from './bars';
import { aboutTasks, atEnd, type CellContext, canEdit, cellText, cellValue, columnWidth, percentText } from './columns';
import { readLength, writeLength } from './edits';
import {
  type Clock,
  inView,
  momentMs,
  momentText,
  type Plan,
  type PlanDiff,
  rising,
  shift,
  spanText,
  toDate,
  toText,
  withAccepted,
} from './model';
import { type Band, Periods, TodayLine } from './overlay';
import type { Accepted } from './queue';
import {
  type GanttColumn,
  type GanttLink,
  type GanttPeriod,
  type GanttTask,
  type GanttWords,
  type GanttZoom,
  ZOOMS,
} from './types';
import { Typing } from './typing';
import {
  type Axis,
  axisFor,
  before,
  END,
  FIRST,
  including,
  presetFor,
  presetId,
  stepOf,
  stepped,
  tickAt,
} from './zoom';

/** The last row's ID: "Add a task". It's no task of the plan, and no ID a host would use. */
export const ADD_ROW = 'osg-add-a-task';

export interface ChartSettings {
  clock: Clock;
  translator: Translator;
  columns: readonly GanttColumn[];
  words: GanttWords | undefined;
  zoom: GanttZoom;
  today: string | undefined;
  /** Those with dates, by their start. */
  periods: readonly GanttPeriod[];
  readOnly: boolean;
  /** Rows stay where they are, and there's no last one to type a new task into. */
  fixedOrder: boolean;
  showCritical: boolean;
  /** Pixels; Bryntum lays its rows out in them. */
  rowHeight: number;
  /** As on a phone: the table shows little more than the names. */
  narrow: boolean;
}

export interface ChartOptions {
  plan: Plan;
  settings: ChartSettings;
  /** Whether the task waits for the host's answer. */
  pending: (id: string) => boolean;
  /** What to say of a task when the pointer rests on its bar; text. */
  tooltip: (id: string) => string;
  /**
   * A cell was typed into; `id` null: a name in the last row. Its row or its column may be about to go. `text` is how it
   * was typed. Returns what the reader is told, if the host isn't asked for it.
   */
  typed: (id: string | null, column: GanttColumn, value: unknown, text: string) => string | undefined;
  /** Something was typed that the host can't be asked for, and it's gone now. Returns what the reader is told. */
  lost: (id: string, column: GanttColumn, text: string) => string;
  /** Other dates may be in view. */
  moved: () => void;
  /** Where the reader put the splitter, in this widget or in one before it; and that they just did. */
  split: Split | undefined;
  splits: (to: Split) => void;
  /** The groups they folded that aren't there now, or that the host keeps open. */
  folded: Set<string>;
  /** They pulled a column. */
  resized: (column: GanttColumn, width: number) => void;
}

/** How wide the reader made the table, and how much of the chart they left beside it, in pixels. */
export interface Split {
  table: number;
  chart: number;
}

/** What the reader sees, for another widget to show the same. */
export interface Place {
  /** The step of the time axis at its edge, and how many pixels of it are gone already. */
  start: string;
  into: number;
  top: number;
  /** How far the table's columns are scrolled. */
  along: number;
}

/** The table, in Bryntum's words a sub-grid. */
interface Table {
  width: number;
  collapsed: boolean;
  element: HTMLElement;
  header: { syncIntersections: () => void };
}

/** What we use beyond Bryntum's typings. */
interface Hidden {
  subGrids: { locked: Table; normal: { collapsed: boolean } };
  project: { commitAsync: () => Promise<unknown> };
  focusedCell?: { id?: string; record?: TaskModel; columnId?: string } | null;
  scrollable: { element: HTMLElement };
  rowManager: { bottomRow?: { bottom: number }; matchRowCount: (...given: unknown[]) => void };
  onFocusedRowDerender: () => void;
  presets: { getById(id: string): object };
}

/** Where the keyboard is: on a bar, or in a cell of the table. */
export interface Focus {
  id: string;
  /** Undefined on a bar. */
  columnId?: string;
}

/** About how long the unit of a step is: a day may have 23 hours. */
const STEP_MS = { day: 86_400_000, hour: 3_600_000, minute: 60_000 } as const;

const TYPES = { ss: 0, sf: 1, fs: 2, ff: 3 } as const;

/** What the reader goes elsewhere with. */
const PRESSES = ['pointerdown', 'keydown'] as const;

/** The table of a narrow element, in pixels. */
const NARROW_TABLE = 148;
/** How much of a wide element's width the table takes at most, unless the reader makes it wider. */
const TABLE_SHARE = 0.6;
/** What is left of the chart when the element gets too narrow for the width the reader gave the table. */
const CHART_LEFT = 100;

/** From so many on, rows are set all at once: one after the other each takes Bryntum 2 ms. */
const MANY_ROWS = 100;

const columnId = (column: GanttColumn) => `osg-${column.key}`;

export class Chart {
  readonly gantt: Gantt;
  readonly #options: ChartOptions;
  readonly #today: TodayLine;
  readonly #periods: Periods;
  readonly #typing: Typing;
  readonly #resized: ResizeObserver;
  readonly #boxResized: ResizeObserver;
  #split: Split | undefined;
  /** The groups the host keeps open (`unfolded`). */
  #unfolded: ReadonlySet<string>;
  /** The box's width that the table was given its width for. */
  #room: number;
  #settings: ChartSettings;
  #axis: Axis;
  /** The tasks a broken link leads to. */
  #broken: ReadonlySet<string> = new Set();
  /** How each link was drawn last. */
  readonly #linkLooks = new Map<string, string>();
  /** What the hand did and the host still thinks about: these tasks as they'd be. */
  readonly #asked = new Map<string, GanttTask>();
  /** A new task's name, typed in the last row. */
  #adding: string | undefined;
  #focusGoes = false;
  readonly #root: ShadowRoot | Document;
  /** What had the focus when it was last looked for. */
  #focused: Element | null = null;
  /** How often the reader or the page has moved the focus, or the reader has pressed somewhere, wherever in the page. */
  #moves = 0;
  /** Tab may lead out of the page: then nothing in it has the focus, as if it were lost. */
  readonly #pressed = (event: Event) => {
    if (!(event instanceof KeyboardEvent) || event.key === 'Tab') this.#moves++;
  };
  /** What puts things of ours where they belong on the time axis, which grows and changes its zoom. */
  readonly #pinned = new Set<() => void>();

  constructor(box: HTMLElement, options: ChartOptions, collapsed: ReadonlySet<string> = new Set()) {
    this.#options = options;
    const { plan, settings } = options;
    this.#settings = settings;
    this.#axis = this.#axisFor(plan.reach(settings.clock));
    this.#findBroken();
    this.#split = options.split;
    this.#unfolded = this.#keptOpen();
    this.#room = box.clientWidth;
    this.#root = box.getRootNode() as ShadowRoot | Document;
    this.gantt = this.#make(box, collapsed);
    this.#watchFocus();
    this.#watchColumns();
    this.#typing = new Typing(this.gantt, (id, columnId, text) => {
      const column = this.column(columnId);
      if (column) options.lost(id, column, text);
    });
    this.#today = new TodayLine(box.ownerDocument);
    this.#periods = new Periods(this.gantt.element);
    this.gantt.timeAxisSubGridElement.prepend(this.#periods.bands, ...this.#today.elements);
    this.gantt.element.querySelector('.b-grid-headers-normal')?.append(this.#periods.names);
    const draw = () => {
      this.#drawMarks();
      for (const place of this.#pinned) place();
      options.moved();
    };
    this.gantt.on({ presetChange: draw, timeAxisChange: draw });
    this.gantt.on({
      horizontalScroll: ({ subGrid, scrollLeft }: { subGrid: unknown; scrollLeft: number }) => {
        if (subGrid !== this.gantt.timeAxisSubGrid) return;
        this.#today.view(Math.abs(scrollLeft));
        options.moved();
      },
    });
    this.gantt.timeAxisViewModel.on('update', draw);
    draw();
    const element = this.scroller;
    const foot = () => this.#today.foot(element.scrollTop + element.clientHeight);
    element.addEventListener('scroll', foot, { passive: true });
    this.#resized = new ResizeObserver(() => {
      foot();
      options.moved();
    });
    for (const sized of [element, this.gantt.timeAxisSubGridElement]) this.#resized.observe(sized);
    this.#boxResized = new ResizeObserver(() => {
      const { clientWidth } = box;
      // Hidden, or only taller: then the reader may just be pulling the splitter.
      if (clientWidth === 0 || clientWidth === this.#room) return;
      this.#room = clientWidth;
      this.#fitTable();
    });
    this.#boxResized.observe(box);
    this.#watchSplitter();
    this.#watchWidths();
    for (const press of PRESSES) box.ownerDocument.addEventListener(press, this.#pressed, true);
  }

  get #hidden(): Hidden {
    return this.gantt as unknown as Hidden;
  }

  /** Lets Bryntum take in what was set on its records. */
  async commit(): Promise<void> {
    await this.#hidden.project.commitAsync();
  }

  get settings(): ChartSettings {
    return this.#settings;
  }

  /** What scrolls the rows up and down. */
  get scroller(): HTMLElement {
    return this.#hidden.scrollable.element;
  }

  /** Takes the widget away: at once, or out of sight until `finishing`. `gone` is called once it is. */
  destroy(finishing: Promise<void> | undefined, gone: () => void): void {
    this.#resized.disconnect();
    this.#boxResized.disconnect();
    const page = this.gantt.element.ownerDocument;
    for (const press of PRESSES) page.removeEventListener(press, this.#pressed, true);
    const destroy = () => {
      // Bryntum makes an editor for each column that is typed into, and forgets to take them along. An open one is
      // closed first: it can't be any more once it lost its input.
      const editors = this.#madeColumns.flatMap(({ data: { cellEditor } }) => (isEditor(cellEditor) ? cellEditor : []));
      for (const editor of editors) editor.cancelEdit();
      this.gantt.destroy();
      for (const editor of editors) editor.destroy();
      gone();
    };
    if (!finishing) {
      destroy();
      return;
    }
    this.gantt.element.remove();
    const soon = new Promise((resolve) => setTimeout(resolve, 1000)); // should Bryntum never say so
    void Promise.race([finishing, soon]).then(destroy);
  }

  record(id: string): TaskModel | undefined {
    return (this.gantt.taskStore.getById(id) ?? undefined) as TaskModel | undefined;
  }

  /** The task a part of the chart belongs to: a bar, or a row. */
  taskAt(element: Element | null): GanttTask | undefined {
    const at = element?.closest<HTMLElement>('.b-gantt-task-wrap, .b-grid-row');
    const id = at?.dataset.taskId ?? at?.dataset.id;
    return id === undefined ? undefined : this.#options.plan.task(id);
  }

  column(id: string | undefined): GanttColumn | undefined {
    return this.#settings.columns.find((column) => columnId(column) === id);
  }

  /** The bar of a task, if it's drawn. */
  bar(id: string): HTMLElement | undefined {
    const record = this.record(id);
    return (record && this.gantt.getElementFromTaskRecord(record, false)) ?? undefined;
  }

  /** Puts a bar where its dates are. */
  straighten(id: string): void {
    const [bar, start] = [this.bar(id), this.task(id)?.start];
    const left = start ? this.x(start) : undefined;
    if (bar && left !== undefined) bar.style.insetInlineStart = `${left}px`;
  }

  // Places on the time axis

  /** Where a moment is on the time axis, in pixels, as Bryntum places the bars; undefined outside the axis. */
  x(moment: string): number | undefined {
    const date = toDate(moment, this.#settings.clock);
    if (!date || date < this.gantt.startDate || date > this.gantt.endDate) return undefined;
    const at = this.gantt.getCoordinateFromDate(date, true);
    return at < 0 ? undefined : at;
  }

  /** How far a place in the window is along the time axis, in pixels. */
  along(clientX: number): number {
    const axis = this.gantt.timeAxisSubGridElement;
    return clientX - axis.getBoundingClientRect().left + axis.scrollLeft;
  }

  /**
   * The moment at `px`, by the zoom's steps from the start of the axis, where Bryntum counts from, too: the nearest, or
   * the last before it, or the first after it.
   */
  moment(px: number, which: 'nearest' | 'before' | 'after' = 'nearest'): string {
    return this.#stepAt(px, toText(this.gantt.startDate, this.#settings.clock), which);
  }

  /** Where a task's start or end goes when it's pulled to `px`: by the zoom's steps from where it is, in this order. */
  pulled(px: number, edge: 'start' | 'end', start: string, end: string): string {
    const { clock, zoom } = this.#settings;
    const [from, other, on] = edge === 'start' ? [start, end, -1] : [end, start, 1];
    const bound = this.x(other) ?? px;
    const near = this.#stepAt(edge === 'start' ? Math.min(px, bound) : Math.max(px, bound), from);
    // Something of the bar is left: a step or two back from its other end.
    const places = [0, 1, 2].map((by) => stepped(near, on * by, stepOf(zoom, clock.unit), clock));
    return places.find((at) => on * (momentMs(at) - momentMs(other)) > 0) ?? from;
  }

  #stepAt(px: number, from: string, which: 'nearest' | 'before' | 'after' = 'nearest'): string {
    const { clock, zoom } = this.#settings;
    const step = stepOf(zoom, clock.unit);
    const inside = Math.max(0, px);
    const there = this.gantt.timeAxisViewModel.getDateFromPosition(inside) ?? this.gantt.endDate;
    const about = Math.round((momentMs(toText(there, clock)) - momentMs(from)) / (STEP_MS[step.unit] * step.increment));
    // Bryntum's way back from pixels to dates is a pixel or two off where ticks differ in length, as quarters do; and
    // two days may be an hour more or less than 48.
    const near = [-2, -1, 0, 1, 2].flatMap((by) => {
      const moment = stepped(from, about + by, step, clock);
      const x = this.x(moment);
      return x === undefined ? [] : [{ moment, x }];
    });
    const fits = near.filter(({ x }) => which === 'nearest' || (which === 'before' ? x <= inside : x >= inside));
    const off = ({ x }: { x: number }) => Math.abs(x - inside);
    const [best] = (fits.length > 0 ? fits : near).sort((a, b) => off(a) - off(b));
    return best?.moment ?? from;
  }

  /** Calls `place` now, and whenever the time axis changes, until the function it returns is called. */
  pin(place: () => void): () => void {
    place();
    this.#pinned.add(place);
    return () => void this.#pinned.delete(place);
  }

  // Changes

  /** Draws what changed in the plan. */
  async show(diff: PlanDiff, settings: ChartSettings): Promise<void> {
    const { gantt } = this;
    const { plan } = this.#options;
    const [focus, stays] = [this.focus(), this.stays()];
    const at = focus && this.#visibleIndex(focus.id);
    const lastRow = this.record(ADD_ROW) !== undefined;
    const lastRowStays = takesNew(settings);
    this.#focusGoes = focus !== undefined && (focus.id === ADD_ROW ? !lastRowStays : diff.removed.includes(focus.id));
    // Until a commit a record still compares with the dates before its drag, and a way back to them is no change to it.
    await this.commit();
    if (gantt.isDestroyed) return;
    const before = this.#settings;
    this.#settings = settings;
    this.#fitColumns(before);
    this.#asked.clear();
    const added = this.#adding !== undefined;
    this.#adding = undefined;
    this.#findBroken();
    const moved = diff.added.length + diff.removed.length + diff.arranged.length > 0 || lastRow !== lastRowStays;
    const rows = () => {
      this.#fitAxis(diff.fresh);
      return this.#showRows(diff, added);
    };
    const goes = (id: string) => (id === ADD_ROW ? !lastRowStays : diff.removed.includes(id));
    const types = moved ? await this.#typing.around(rows, goes) : await rows();
    if (gantt.isDestroyed) return;
    this.#drawMarks();
    if (diff.fresh && plan.reach(settings.clock)) this.#toBegin();
    const kept = stays() ? focus : this.focus();
    if (!types && kept) await this.#keepFocus(kept, at ?? -1);
    await this.repair();
  }

  async #showRows(diff: PlanDiff, added: boolean): Promise<void> {
    const { gantt } = this;
    const folded = this.#foldedNow(diff);
    const { scrollLeft } = gantt.timeAxisSubGridElement;
    const top = gantt.scrollable.y;
    const anew = diff.fresh || folded !== undefined || this.#many(diff);
    gantt.suspendRefresh();
    try {
      if (anew) {
        this.#linkLooks.clear();
        gantt.taskStore.data = this.#rows(folded ?? this.collapsed());
        gantt.dependencyStore.data = this.#links();
      } else {
        this.#showTasks(diff);
        this.#showLastRow();
        this.#showLinks(diff);
        const last = added && this.record(ADD_ROW);
        if (last) gantt.refreshRow(last);
      }
      await this.commit();
    } finally {
      if (!gantt.isDestroyed) await gantt.resumeRefresh(true);
    }
    if (!anew || diff.fresh || gantt.isDestroyed) return;
    gantt.timeAxisSubGridElement.scrollLeft = scrollLeft;
    gantt.scrollable.y = top;
  }

  /** Whether so many rows come or go elsewhere that it's quicker to set them all anew. */
  #many({ arranged }: PlanDiff): boolean {
    let moved = 0;
    for (const parent of arranged) for (const { moves } of this.#placesIn(parent)) if (moves) moved++;
    return moved > MANY_ROWS;
  }

  /** The record of a group; null: what holds the rows at the top. */
  #holder(id: string | null): TaskModel | undefined {
    return id === null ? (this.gantt.taskStore.rootNode as TaskModel) : this.record(id);
  }

  /**
   * The rows of a group in the plan's order, and which of them have to go there from elsewhere: as few as will do, as
   * each takes Bryntum longer the more rows there are.
   */
  #placesIn(parent: string | null): { id: string; moves: boolean }[] {
    const rows = [...this.#options.plan.children(parent)];
    if (parent === null && this.record(ADD_ROW)) rows.push(ADD_ROW);
    const children = (this.#holder(parent)?.children ?? []) as TaskModel[];
    const places = new Map(children.map(({ id }, place) => [String(id), place]));
    const stay = rising(rows.map((id) => places.get(id) ?? -1));
    return rows.map((id, at) => ({ id, moves: !stay.has(at) }));
  }

  /** The groups that are to be open whatever the reader folded. */
  #keptOpen(): Set<string> {
    return new Set([...this.#options.plan.tasks()].flatMap(({ id, unfolded }) => (unfolded ? id : [])));
  }

  /**
   * The groups that are folded from now on, if the host opens some or lets go of them, or if folded ones come back;
   * else nothing. What the reader had folded is kept meanwhile.
   */
  #foldedNow({ added, removed }: PlanDiff): Set<string> | undefined {
    const { plan, folded: kept } = this.#options;
    const before = this.#unfolded;
    const open = this.#keptOpen();
    this.#unfolded = open;
    for (const id of removed) if (this.#isFolded(id)) kept.add(id);
    const opened = [...open].filter((id) => !before.has(id) && this.#isFolded(id));
    const back = [...kept].filter((id) => !open.has(id) && plan.task(id) && (before.has(id) || added.includes(id)));
    if (opened.length + back.length === 0) return undefined;
    const now = this.collapsed();
    for (const id of opened) {
      kept.add(id);
      now.delete(id);
    }
    for (const id of back) {
      kept.delete(id);
      now.add(id);
    }
    return now;
  }

  #isFolded(id: string): boolean {
    const record = this.record(id);
    return record !== undefined && !record.isLeaf && !record.isExpanded(this.gantt.taskStore);
  }

  /**
   * Should the chart's rows ever differ from the plan's, whatever the cause, they are all set anew. The console says
   * so: it's a fault of ours.
   */
  async repair(): Promise<void> {
    const { gantt } = this;
    this.#focusGoes = false; // each change ends here, also one that failed
    if (gantt.isDestroyed || this.#rowsArePlans()) return;
    console.error('<os-gantt> the chart’s rows differed from the plan’s, and were set anew');
    const [folded, focus, stays] = [this.collapsed(), this.focus(), this.stays()];
    const [left, top] = [gantt.timeAxisSubGridElement.scrollLeft, gantt.scrollable.y];
    const typing = await this.#typing.around(async () => {
      // Built first: should that fail, the chart stays as it is.
      this.#linkLooks.clear();
      const [rows, links] = [this.#rows(folded), this.#links()];
      gantt.suspendRefresh();
      try {
        gantt.taskStore.data = rows;
        gantt.dependencyStore.data = links;
        await this.commit();
      } finally {
        if (!gantt.isDestroyed) await gantt.resumeRefresh(true);
      }
    });
    if (focus && stays() && !typing && !gantt.isDestroyed) await this.focusOn(focus.id, focus.columnId);
    if (gantt.isDestroyed) return;
    gantt.timeAxisSubGridElement.scrollLeft = left;
    gantt.scrollable.y = top;
  }

  /** Whether the chart has the plan's rows, and each in its group. */
  #rowsArePlans(): boolean {
    const { plan } = this.#options;
    const holds = (row: TaskModel, group: string | null): boolean => {
      let tasks = 0;
      for (const child of (row.children as TaskModel[] | undefined) ?? []) {
        const id = String(child.id);
        if (id === ADD_ROW && group === null) continue;
        if (!plan.task(id) || plan.parent(id) !== group || !holds(child, id)) return false;
        tasks++;
      }
      return tasks === plan.children(group).length;
    };
    return holds(this.gantt.taskStore.rootNode as TaskModel, null);
  }

  /** A task as the chart shows it: as the plan has it, or as the hand left it while the host thinks about it. */
  task(id: string): GanttTask | undefined {
    return this.#asked.get(id) ?? this.#options.plan.task(id);
  }

  /** Shows a task as the hand left it, until the next changes: they come once the host has answered. */
  preview(id: string, to: Accepted): Promise<void> {
    this.note(id, to);
    const [task, record] = [this.#asked.get(id), this.record(id)];
    if (task && record) {
      record.set(this.#dates(task));
      this.gantt.refreshRow(record);
    }
    return this.commit();
  }

  /** The same where Bryntum moves the bar itself. */
  note(id: string, to: Accepted): void {
    const task = this.task(id);
    if (task) this.#asked.set(id, withAccepted(task, to));
  }

  /** Shows a new task's name in the last row until the task is there. */
  adding(name: string): Promise<void> {
    this.#adding = name;
    const record = this.record(ADD_ROW);
    if (record) this.gantt.refreshRow(record);
    return this.commit();
  }

  /**
   * Shows another zoom, and keeps the middle of the chart where it is, or the plan's nearest end in the middle. Where
   * nothing of the plan was in view, the reader looks at something else, which stays.
   */
  zoom(settings: ChartSettings): void {
    const middle = this.gantt.viewportCenterDate;
    const [from, to] = this.#view();
    this.#settings = settings;
    const { clock, translator, zoom } = settings;
    const reach = this.#options.plan.reach(clock);
    this.#axis = this.#axisFor(reach);
    const [first, last] = reach?.map((moment) => toDate(moment, clock)) ?? [];
    const away = first && last ? last <= from || first >= to : true;
    if (away) this.#axis = including(this.#axis, zoom, translator.locale, middle, middle);
    const { startDate, endDate } = this.#axis;
    const [least, most] = away ? [startDate, endDate] : [first ?? startDate, last ?? endDate];
    const centerDate = new Date(Math.min(Math.max(+middle, +least), +most));
    // The preset's own record: for one given as an object, Bryntum does nothing and says nothing.
    const preset = this.#hidden.presets.getById(presetId(zoom));
    this.gantt.zoomTo({ preset, startDate, endDate, centerDate } as unknown as Parameters<Gantt['zoomTo']>[0]);
    this.#drawMarks();
  }

  /** The groups that are folded. */
  collapsed(): Set<string> {
    const folded = new Set<string>();
    for (const { id } of this.#options.plan.tasks()) if (this.#isFolded(id)) folded.add(id);
    return folded;
  }

  /** Whether there is something in the row that can be folded. */
  folds(id: string): boolean {
    return this.record(id)?.isLeaf === false;
  }

  /** Folds a group, or opens it again. */
  async fold(id: string): Promise<void> {
    const record = this.record(id);
    if (!record) return;
    const focus = this.focus();
    await this.gantt.toggleCollapse(record);
    if (focus && !this.focus()) await this.focusOn(focus.id, focus.columnId);
  }

  /** The plan's tasks that have a row now, from the top down: not what is in a folded group, and no headings. */
  rows(): string[] {
    const { plan } = this.#options;
    const ids = (this.gantt.taskStore.records as TaskModel[]).map(({ id }) => String(id));
    return ids.filter((id) => plan.task(id) && !plan.task(id)?.heading);
  }

  /**
   * Those of them that are selected. One that was folded away stays selected in Bryntum's list, and nobody sees it there:
   * what is done with the selected ones leaves it alone.
   */
  selected(): string[] {
    const chosen = new Set(this.gantt.selectedRecords.map((record) => String((record as TaskModel).id)));
    return this.rows().filter((id) => chosen.has(id));
  }

  // Focus and scrolling

  focus(): Focus | undefined {
    const active = this.#active();
    if (!active || active.closest('.b-editor')) return undefined;
    const bar = active.closest<HTMLElement>('.b-gantt-task-wrap');
    if (bar?.dataset.taskId) return { id: bar.dataset.taskId };
    if (!active.closest('.b-grid-cell')) return undefined;
    const cell = this.#hidden.focusedCell;
    const id = cell?.record?.id;
    return id === undefined || !cell?.columnId ? undefined : { id: String(id), columnId: cell.columnId };
  }

  /**
   * To ask later whether the reader is still where they are now. Drawing takes a while: whoever went elsewhere since, or
   * was led there by the page, has the keyboard there, and it isn't to be put back.
   */
  stays(): () => boolean {
    const moves = this.#moved();
    return () => moves === this.#moved();
  }

  /** Whether the task with the keyboard is just being deleted: once it's gone, the keyboard goes on to the next. */
  get focusGoes(): boolean {
    return this.#focusGoes;
  }

  /** Whether the reader types into a cell. */
  get editing(): boolean {
    return this.#typing.open;
  }

  /** Ends an open editor as going elsewhere does, before another chart comes in this one's place (`Typing.finish`). */
  async finish(): Promise<{ column: GanttColumn; typed: boolean } | undefined> {
    const left = await this.#typing.finish();
    const column = this.column(left?.columnId);
    if (!left || !column) return undefined;
    if (left.typed && !this.gantt.isDestroyed) await this.commit();
    return { column, typed: left.typed };
  }

  /** The same at once, for a chart that goes with the page. Returns what the reader is told, if it can't be asked for. */
  finishNow(): string | undefined {
    const left = this.#typing.take();
    const column = left && this.column(left.columnId);
    if (!left || !column) return undefined;
    const { id, value, text, valid } = left;
    return valid ? this.#options.typed(taskId(id), column, value, text) : this.#options.lost(id, column, text);
  }

  /** What is typed for a while now was meant for the chart before this one. */
  stray(): void {
    this.#typing.stray();
  }

  async scrollTo(id: string): Promise<void> {
    const record = this.record(id);
    if (!record) return;
    await this.gantt.expandTo(record);
    const { startDate, endDate } = record;
    if (startDate) this.#reach(startDate as Date, (endDate ?? startDate) as Date);
    if (record.startDate) await this.gantt.scrollTaskIntoView(record, { block: 'center', animate: false });
    else await this.gantt.scrollRowIntoView(record, { block: 'center', animate: false });
  }

  async scrollToMoment(moment: string): Promise<void> {
    const date = toDate(moment, this.#settings.clock);
    if (!date) return;
    this.#reach(date, date);
    await this.gantt.scrollToDate(date, { block: 'center', animate: false });
  }

  /**
   * Goes on by almost a screen, later or earlier (`by` -1), also past the end of the axis, which then grows. The view
   * begins at the start of a tick, and something of what was seen before stays in it. Answers from when to when it is.
   */
  async page(by: 1 | -1): Promise<[string, string]> {
    const { clock, translator, zoom } = this.#settings;
    const [from, to] = this.#view();
    const near = new Date(+from + by * (+to - +from) * 0.85);
    const start = tickAt(near, zoom, translator.locale, by < 0);
    const wanted = by * (+start - +from) > 0 ? start : near;
    const at = new Date(Math.max(+FIRST, Math.min(+wanted, +END - (+to - +from))));
    this.#reach(at, new Date(+at + (+to - +from)));
    await this.gantt.scrollToDate(at, { block: 'start', animate: false });
    const [first, last] = this.#view();
    return [toText(first, clock), toText(last, clock)];
  }

  /** The first and the last day in view, in a time plan the moments at the edges; nothing of a chart without room. */
  shown(): [string, string] | undefined {
    if (this.gantt.timeAxisSubGridElement.clientWidth < 3) return undefined;
    return inView(...this.#view(1), this.#settings.clock); // a pixel of a day at the edge isn't seen
  }

  /** From when to when the chart shows, whatever of the plan is there; without `edge` pixels at either side. */
  #view(edge = 0): [Date, Date] {
    const { scrollLeft, clientWidth } = this.gantt.timeAxisSubGridElement;
    const at = (px: number) => this.gantt.timeAxisViewModel.getDateFromPosition(px);
    return [at(scrollLeft + edge) ?? this.gantt.startDate, at(scrollLeft + clientWidth - edge) ?? this.gantt.endDate];
  }

  /** Makes sure that the axis has these moments, before the chart goes there. */
  #reach(from: Date, to: Date): void {
    const { translator, zoom } = this.#settings;
    this.#setAxis(including(this.#axis, zoom, translator.locale, from, to));
  }

  /** Where the reader is. */
  place(): Place {
    const { scrollLeft } = this.gantt.timeAxisSubGridElement;
    const start = this.moment(scrollLeft, 'before');
    return {
      start,
      into: scrollLeft - (this.x(start) ?? scrollLeft),
      top: this.gantt.scrollable.y,
      along: this.#hidden.subGrids.locked.element.scrollLeft,
    };
  }

  /** Shows a new widget where the one before it stood. */
  async showAgain({ start, into, top, along }: Place): Promise<void> {
    const date = toDate(start, this.#settings.clock);
    if (date) this.#reach(date, date);
    if (date) await this.gantt.scrollToDate(date, { block: 'start', animate: false });
    if (this.gantt.isDestroyed) return;
    const at = this.x(start);
    if (at !== undefined) this.gantt.timeAxisSubGridElement.scrollLeft = at + into;
    this.gantt.scrollable.y = top;
    this.#hidden.subGrids.locked.element.scrollLeft = along;
  }

  /**
   * Puts the keyboard on a task: on its bar, or on its name if it has none. Not while somebody types, who may have
   * begun while the row was brought into view: what they type next would be lost. Nor when they went elsewhere
   * meanwhile.
   */
  async focusOn(id: string, columnId?: string): Promise<void> {
    const record = this.record(id);
    if (!record || this.editing) return;
    const stays = this.stays();
    await this.gantt.expandTo(record);
    await this.gantt.scrollRowIntoView(record, { block: 'nearest', animate: false });
    if (columnId === undefined) {
      if (record.startDate) await this.gantt.scrollTaskIntoView(record, { block: 'nearest', animate: false });
    }
    if (this.editing || this.gantt.isDestroyed || !stays()) return;
    if (columnId === undefined) {
      const bar = this.bar(id);
      if (bar) return this.#refocus(() => bar.focus());
    }
    const column = this.column(columnId) ? columnId : undefined; // it may be gone
    const cell = { id, columnId: column ?? 'osg-name' };
    if (!this.#cell(cell)) {
      // Only the cells of columns in view, or nearly, are there: Bryntum draws them on the scroll event, or when asked.
      await this.gantt.scrollColumnIntoView(cell.columnId, { block: 'nearest', animate: false });
      if (this.editing || this.gantt.isDestroyed || !stays()) return;
      this.#hidden.subGrids.locked.header.syncIntersections();
    }
    // Bryntum's `focusCell` does nothing where it believes the cell has the focus already.
    this.#refocus(() => this.#cell(cell)?.focus());
  }

  /** Opens a cell's editor, by typing `key` if that's given. Returns whether it took the key (`Typing.edit`). */
  edit(id: string, columnId: string, key?: KeyboardEvent): boolean {
    const record = this.record(id);
    return record !== undefined && this.#typing.edit(record, columnId, key);
  }

  #cell({ id, columnId }: { id: string; columnId: string }): HTMLElement | null | undefined {
    const record = this.record(id);
    return record && this.gantt.getCell({ record, columnId });
  }

  /** How far down the last row ends, in pixels. */
  get bottom(): number {
    return this.#hidden.rowManager.bottomRow?.bottom ?? 0;
  }

  // The widget

  #make(box: HTMLElement, collapsed: ReadonlySet<string>): Gantt {
    const { translator, zoom, clock, readOnly, rowHeight } = this.#settings;
    const { t, locale } = translator;
    const encode = (text: string) => StringHelper.encodeHtml(text).replaceAll('\n', '<br>');
    const dates = (start: Date | null, end: Date | null, milestone: boolean, of?: GanttTask) => {
      const from = start && toText(start, clock);
      const to = end ? toText(end, clock) : from;
      const milestoneAt = of?.milestoneAt;
      return encode(spanText({ start: from, end: to, milestone, ...(milestoneAt && { milestoneAt }) }, clock, locale));
    };
    const config = {
      appendTo: box,
      ariaLabel: t('gantt.label'),
      detectCSSCompatibilityIssues: false,
      rowHeight,
      barMargin: Math.max(4, Math.round(rowHeight * 0.2)),
      weekStartDay: weekStartDay(locale),
      presets: ZOOMS.map((one) => presetFor(one, clock, locale)),
      viewPreset: presetId(zoom),
      ...this.#axis,
      visibleDate: { date: this.#beginning(), block: 'start' },
      readOnly,
      snap: true,
      // By steps from where it is: what begins at 8:30 still does on another day, and on a Wednesday in another week.
      snapRelativeToEventStartDate: true,
      showUnscheduledTasks: false,
      enableEventAnimations: false,
      createTaskOnDblClick: false,
      // The zoom is the page's to say.
      zoomOnMouseWheel: false,
      zoomOnTimeAxisDoubleClick: false,
      enableDeleteKey: false,
      emptyText: '',
      project: { tasks: this.#rows(collapsed), dependencies: this.#links() },
      destroyStores: true, // the project goes with the chart
      columns: this.#settings.columns.map((column) => this.#column(column)),
      subGridConfigs: { locked: { width: this.#tableWidth() } },
      // Ours (`keys.ts`): they ask the host first.
      keyMap: { 'Alt+Shift+ArrowLeft': null, 'Alt+Shift+ArrowRight': null },
      taskRenderer: ({ taskRecord, renderData }: { taskRecord: TaskModel; renderData: RenderData }) =>
        this.#drawBar(String(taskRecord.id), renderData),
      features: {
        basicTaskEdit: false,
        taskMenu: false,
        cellMenu: false,
        headerMenu: false,
        timeAxisHeaderMenu: false,
        scheduleMenu: false,
        eventMenu: false,
        scheduleTooltip: false,
        sort: false,
        filterBar: false,
        columnPicker: false,
        columnReorder: false,
        stripe: false,
        columnLines: true,
        regionResize: true,
        // Ctrl+Enter would put what was typed into all selected rows, without asking the host.
        cellEdit: { addNewAtEnd: false, editNextOnEnterPress: false, keyMap: { 'Ctrl+Enter': null } },
        taskTooltip: {
          hoverDelay: 500,
          cls: 'osg-tooltip',
          template: ({ taskRecord }: { taskRecord: TaskModel }) => encode(this.#options.tooltip(String(taskRecord.id))),
        },
        taskDrag: {
          dragAllSelectedTasks: false,
          tooltipTemplate: ({ startDate, endDate, taskRecord }: Dragged) =>
            dates(
              startDate,
              endDate,
              taskRecord?.isMilestone ?? false,
              this.#options.plan.task(String(taskRecord?.id)),
            ),
        },
        taskResize: false, // ours pulls both ends (`hands.ts`)
        taskDragCreate: {
          tipTemplate: (data: { startDate: Date; endDate: Date }) => dates(data.startDate, data.endDate, false),
        },
        dependencies: {
          enableDelete: false,
          allowDropOnEventBar: true,
          highlightDependenciesOnEventHover: false,
          showCreationTooltip: false,
          showTooltip: false,
          clickWidth: 9,
        },
      },
    };
    return new GanttView(config as unknown as ConstructorParameters<typeof GanttView>[0]);
  }

  /** All columns, or as much of them as leaves room for the chart; or what the reader says by the splitter. */
  #tableWidth(): number {
    const { columns, narrow, clock } = this.#settings;
    if (narrow) return NARROW_TABLE;
    const [split, room] = [this.#split, this.#room || Number.POSITIVE_INFINITY]; // 0: not laid out yet
    if (split) return Math.min(split.table, room - Math.min(split.chart, CHART_LEFT));
    const all = columns.reduce((width, column) => width + columnWidth(column, clock.unit), 0);
    return Math.min(all, Math.floor(room * TABLE_SHARE));
  }

  #fitTable(): void {
    const { locked, normal } = this.#hidden.subGrids;
    // A narrow element's table stays as it is; and where a half is folded, this comes once it's unfolded.
    if (this.#settings.narrow || locked.collapsed || normal.collapsed) return;
    const width = this.#tableWidth();
    if (locked.width !== width) locked.width = width;
  }

  #watchSplitter(): void {
    const { locked } = this.#hidden.subGrids;
    let before = locked.width;
    this.gantt.on({
      splitterDragStart: () => {
        before = locked.width;
      },
      splitterDragEnd: () => {
        if (this.#settings.narrow || locked.width === before) return;
        this.#split = { table: locked.width, chart: this.#room - locked.width };
        this.#options.splits(this.#split);
      },
      subGridExpand: () => this.#fitTable(),
    } as unknown as Parameters<Gantt['on']>[0]);
  }

  #watchWidths(): void {
    const heard = ({ column: { id, width } }: { column: { id: string; width: number } }) => {
      const column = this.column(id);
      if (column && !this.#settings.narrow) this.#options.resized(column, Math.round(width));
    };
    this.gantt.on({ columnResize: heard } as unknown as Parameters<Gantt['on']>[0]);
  }

  /** Gives the columns the widths the host says now. One it says nothing new of stays as the reader pulled it. */
  #fitColumns({ columns, clock }: ChartSettings): void {
    if (this.#settings.narrow) return;
    const before = new Map(columns.map((column) => [column.key, columnWidth(column, clock.unit)]));
    let fits = true;
    for (const column of this.#settings.columns) {
      const width = columnWidth(column, this.#settings.clock.unit);
      if (before.get(column.key) === width) continue;
      const made = this.#madeColumns.find(({ id }) => id === columnId(column));
      if (made) made.width = width;
      fits = false;
    }
    if (!fits) this.#fitTable();
  }

  #column(column: GanttColumn): object {
    const { translator, narrow, clock, today } = this.#settings;
    const name = column.key === 'name';
    const day = { type: 'osganttday', thisYear: toDate(today ?? null, clock)?.getFullYear() };
    const editors: Record<NonNullable<GanttColumn['editor']>, () => object> = {
      text: () => ({ type: 'textfield' }),
      number: () => ({ type: 'numberfield', ...limits(column.key) }),
      date: () =>
        clock.unit === 'time' && (column.key === 'start' || column.key === 'end')
          ? { type: 'datetimefield', weekStartDay: weekStartDay(translator.locale), dateField: day }
          : {
              ...day,
              weekStartDay: weekStartDay(translator.locale),
              clearable: column.key === 'deadline',
            },
      select: () => ({
        type: 'combo',
        editable: false,
        clearable: true,
        items: (column.options ?? []).map(({ value, label }) => ({ value, text: label })),
      }),
    };
    return {
      id: columnId(column),
      // No task has this field: what a cell shows comes from the plan, and what was typed goes where nobody reads.
      field: columnId(column),
      // Of Bryntum's tree columns this one: without it, its chart adds one of its own.
      type: name ? 'name' : 'column',
      ...(name && { leafIconCls: null }),
      text: column.label,
      htmlEncodeHeaderText: true,
      width: name && narrow ? NARROW_TABLE : columnWidth(column, clock.unit),
      minWidth: 40,
      align: atEnd(column) ? 'end' : 'start',
      sortable: false,
      draggable: false,
      groupable: false,
      hideable: false,
      enableHeaderContextMenu: false,
      editor: column.editor ? (column.key === 'duration' ? this.#lengthField() : editors[column.editor]()) : false,
      // Bryntum's choice always believes it has something to put back first, and so never closes.
      ...(column.editor === 'select' && { revertOnEscape: false }),
      cellCls: name ? `osg-name-cell${narrow ? ' osg-name-cell-narrow' : ''}` : '',
      renderer: ({ record }: { record: TaskModel }) => this.#drawCell(String(record.id), column),
      // The editor closes at once, so the next cell can be typed into while the host still thinks about this one.
      finalizeCellEdit: (ended: { record: TaskModel; value: unknown; editorContext: object }) => {
        const { record, value, editorContext } = ended;
        if (this.#typing.asks(editorContext)) {
          this.#options.typed(taskId(String(record.id)), column, value, this.#typing.text);
        }
        return true;
      },
    };
  }

  /** A length is typed as people write it, "2 weeks" or "1:30", and stays to be corrected where it's none. */
  #lengthField(): object {
    const { clock, translator } = this.#settings;
    const hint = translator.t(`gantt.length.${clock.unit}`);
    return {
      type: 'textfield',
      checkValidity: (field: LengthField) => {
        const text = field.input?.value ?? '';
        if (text.trim() === '' || readLength(text, clock) !== null) field.clearError(hint, true);
        else field.setError(hint, true); // silently: to show it, Bryntum asks here once more
      },
    };
  }

  get #madeColumns(): EditedColumn[] {
    return (this.gantt.columns as unknown as { allRecords: EditedColumn[] }).allRecords;
  }

  /** What may be edited, and what an editor starts with, is the plan's to say. */
  #watchColumns(): void {
    const { plan } = this.#options;
    for (const made of this.#madeColumns) {
      const column = this.column(String(made.id));
      if (!column) continue;
      made.canEdit = (record) => {
        if (this.#settings.readOnly || !record) return false;
        if (record.id === ADD_ROW) return column.key === 'name';
        const task = plan.task(String(record.id));
        return task !== undefined && canEdit(task, column);
      };
      made.getRawValue = (record) => {
        const task = this.task(String(record.id));
        if (!task) return null;
        const value = cellValue(task, column, this.#cells);
        if (column.key === 'duration' && typeof value === 'number') return writeLength(value, this.#settings.clock);
        return column.editor === 'date' && typeof value === 'string' ? toDate(value, this.#settings.clock) : value;
      };
    }
  }

  get #cells(): CellContext {
    return this.#settings;
  }

  #drawCell(id: string, column: GanttColumn): DomConfig {
    if (id === ADD_ROW) {
      if (column.key !== 'name') return { children: [] };
      if (this.#adding !== undefined) return { tag: 'span', className: 'osg-cell osg-pending', text: this.#adding };
      const plus = { tag: 'i', className: 'osg-icon osg-icon-add', 'aria-hidden': 'true' } as DomConfig;
      // In an element of their own: the editor opens where the one around them begins, and that is at the words.
      return { children: [{ className: 'osg-add', children: [plus, { tag: 'span', text: this.#addText }] }] };
    }
    const task = this.task(id);
    if (!task) return { children: [] };
    const classes = ['osg-cell'];
    if (task.dimmed) classes.push('osg-cell-dimmed');
    if (column.key === 'number') {
      const number = task.heading ? '' : (task.number ?? this.#options.plan.numberOf(id));
      return { tag: 'span', className: classes.join(' '), text: number };
    }
    if (task.group && !task.dimmed) classes.push('osg-cell-group');
    if (task.parked) classes.push('osg-cell-parked');
    if (column.key === 'end' && task.late) classes.push('osg-cell-late');
    const text = cellText(task, column, this.#cells);
    const settled = this.#asked.has(id) && this.#options.plan.task(id);
    if (settled && cellText(settled, column, this.#cells) !== text) classes.push('osg-pending');
    return { tag: 'span', className: classes.join(' '), text };
  }

  #drawBar(id: string, renderData: RenderData): DomConfig[] {
    const task = this.task(id);
    if (!task) return [];
    const { readOnly } = this.#settings;
    const context: BarContext = {
      ...this.#settings,
      broken: this.#broken.has(id),
      pending: this.#options.pending(id),
      left: renderData.left,
      right: renderData.left + renderData.width,
      x: (moment) => this.x(moment),
    };
    const look = barLook(task, context);
    for (const name of look.classes) renderData.wrapperCls.add(name);
    // On what is around the bar: a milestone's own style goes to its content, where its color isn't looked for.
    if (look.color) renderData.wrapperStyle = `--osg-bar: ${look.color}`;
    renderData.ariaLabel = barLabel(task, context);
    const parts = look.parts as DomConfig[];
    if (!readOnly && task.editable && !task.group && !task.milestone) {
      parts.push({ className: 'osg-grip' }, { className: 'osg-grip osg-grip-end' });
    }
    return parts;
  }

  /** The periods and today, where the time axis has them now. */
  #drawMarks(): void {
    const { today, clock, translator } = this.#settings;
    const left = today === undefined ? undefined : this.x(today);
    const end = today && clock.unit === 'day' ? this.x(shift(today, 1, clock)) : undefined;
    this.#today.draw(
      left,
      left === undefined || end === undefined ? 0 : end - left,
      translator.t(clock.unit === 'day' ? 'gantt.today' : 'gantt.now'),
    );
    const { startDate, endDate } = this.gantt;
    const at = (date: Date) => this.gantt.getCoordinateFromDate(date, true);
    const bands = this.#settings.periods.flatMap(({ id, name, color, start, end }): Band[] => {
      const [from, to] = [toDate(start, clock), toDate(end, clock)];
      if (!from || !to || to <= startDate || from >= endDate) return [];
      const [starts, ends] = [from >= startDate, to <= endDate];
      const [left, right] = [at(starts ? from : startDate), at(ends ? to : endDate)];
      return [{ id, name, color: safeColor(color), left, right, starts, ends }];
    });
    this.#periods.draw(bands, at(endDate));
  }

  // From the plan to Bryntum's records

  #dates(task: GanttTask): object {
    const { clock } = this.#settings;
    const startDate = toDate(task.start, clock);
    const endDate = toDate(task.end, clock);
    if (!startDate || !endDate) return { startDate: null, endDate: null, duration: null };
    // An end before the start, as it can be typed: the host says what's wrong with it.
    return task.milestone || endDate < startDate
      ? { startDate, endDate: startDate, duration: 0 }
      : { startDate, endDate };
  }

  #row(task: GanttTask): object {
    const free = task.editable && !this.#settings.readOnly;
    return {
      id: task.id,
      name: task.name,
      ...this.#dates(task),
      manuallyScheduled: true,
      draggable: free,
    };
  }

  #rows(collapsed: ReadonlySet<string>): object[] {
    const { plan } = this.#options;
    const nest = (parent: string | null): object[] =>
      plan.children(parent).flatMap((id) => {
        const task = plan.task(id);
        if (!task) return [];
        const children = nest(id);
        return [{ ...this.#row(task), expanded: !collapsed.has(id), ...(children.length > 0 && { children }) }];
      });
    return takesNew(this.#settings) ? [...nest(null), this.#addRow()] : nest(null);
  }

  #addRow(): object {
    return { id: ADD_ROW, name: this.#addText, manuallyScheduled: true, cls: 'osg-add-row' };
  }

  get #addText(): string {
    return aboutTasks(this.#settings.translator, this.#settings.words, 'add');
  }

  /** The last row comes and goes with `fixedOrder`. */
  #showLastRow(): void {
    const { taskStore } = this.gantt;
    const row = this.record(ADD_ROW);
    if (row && !takesNew(this.#settings)) taskStore.remove(row);
    else if (!row && takesNew(this.#settings)) (taskStore.rootNode as TaskModel).appendChild(this.#addRow());
  }

  #showTasks(diff: PlanDiff): void {
    const { plan } = this.#options;
    const store = this.gantt.taskStore;
    for (const id of diff.changed) {
      const task = plan.task(id);
      if (!task) continue;
      const { id: _, ...row } = this.#row(task) as { id: string };
      this.record(id)?.set(row);
    }
    for (const id of diff.added) {
      const task = plan.task(id);
      if (task) this.#holder(plan.parent(id))?.appendChild({ ...this.#row(task), expanded: true });
    }
    for (const parentId of diff.arranged) {
      const parent = this.#holder(parentId);
      // From the last one on: where each goes is before the one after it.
      let after: TaskModel | undefined;
      for (const { id, moves } of this.#placesIn(parentId).reverse()) {
        const record = this.record(id);
        if (!record) continue;
        if (moves) parent?.insertChild(record, after);
        after = record;
      }
    }
    const gone = new Set(diff.removed);
    const topmost = diff.removed.filter((id) => !gone.has(String(this.record(id)?.parent?.id)));
    if (topmost.length > 0) store.remove(topmost);
  }

  #showLinks(diff: PlanDiff): void {
    const { plan } = this.#options;
    const store = this.gantt.dependencyStore;
    for (const id of diff.linksRemoved) this.#linkLooks.delete(id);
    if (diff.linksRemoved.length > 0) store.remove(diff.linksRemoved);
    for (const link of plan.links()) {
      // A link's color also changes with its tasks: both are critical, or no longer.
      const look = this.#linkLook(link);
      if (this.#linkLooks.get(link.id) === look) continue;
      this.#linkLooks.set(link.id, look);
      const { id, ...data } = this.#link(link) as { id: string };
      const record = store.getById(id);
      if (record) record.set(data);
      else store.add({ id, ...data });
    }
  }

  #links(): object[] {
    return this.#options.plan.links().map((link) => {
      this.#linkLooks.set(link.id, this.#linkLook(link));
      return this.#link(link);
    });
  }

  #link(link: GanttLink): object {
    return {
      id: link.id,
      fromEvent: link.source,
      toEvent: link.target,
      type: TYPES[link.type],
      cls: this.#linkClass(link),
    };
  }

  #linkLook(link: GanttLink): string {
    return [link.source, link.target, link.type, this.#linkClass(link)].join('\n');
  }

  #linkClass(link: GanttLink): string {
    const { plan } = this.#options;
    if (link.broken) return 'osg-broken';
    const critical = [link.source, link.target].every((id) => plan.task(id)?.critical);
    return this.#settings.showCritical && critical ? 'osg-critical' : '';
  }

  #findBroken(): void {
    this.#broken = new Set(this.#options.plan.links().flatMap((link) => (link.broken ? [link.target] : [])));
  }

  #axisFor(reach: readonly [string, string] | undefined, shown?: Axis): Axis {
    const { clock, translator, zoom, today, periods } = this.#settings;
    return axisFor(zoom, clock, translator.locale, reach, today, shown, periods);
  }

  #fitAxis(fresh: boolean): void {
    this.#setAxis(this.#axisFor(this.#options.plan.reach(this.#settings.clock), fresh ? undefined : this.#axis));
  }

  /**
   * Gives the axis other ends, and keeps what is seen in its place. Bryntum's own way, `maintainVisibleStart`, scrolls
   * while the chart is as wide as it was: where the axis grows at its start, that is often not far enough.
   */
  #setAxis(axis: Axis): void {
    const { gantt } = this;
    const { startDate } = this.#axis;
    if (+axis.startDate === +startDate && +axis.endDate === +this.#axis.endDate) return;
    this.#axis = axis;
    const scroller = gantt.timeAxisSubGridElement;
    const { scrollLeft } = scroller;
    void gantt.setTimeSpan(axis.startDate, axis.endDate);
    // A tick is as wide as before, so all there was is now as far to the right as its first day is.
    if (axis.startDate <= startDate) scroller.scrollLeft = scrollLeft + gantt.getCoordinateFromDate(startDate, true);
  }

  /** Where a plan is looked at first: shortly before today while it runs, else at its first day. */
  #beginning(): Date {
    const { clock, today, zoom } = this.#settings;
    const reach = this.#options.plan.reach(clock);
    const first = reach?.[0] ?? today;
    const runs = today && reach && momentMs(today) >= momentMs(reach[0]) && momentMs(today) < momentMs(reach[1]);
    const at = toDate(first ?? null, clock) ?? this.#axis.startDate;
    const now = (runs && toDate(today, clock)) || at;
    return before(now, 3, zoom) > at ? before(now, 3, zoom) : before(at, 0.25, zoom);
  }

  #toBegin(): void {
    void this.gantt.scrollToDate(this.#beginning(), { block: 'start', animate: false });
  }

  #active(): Element | null {
    return this.#root.activeElement;
  }

  /** Counts a move of the focus since it was last looked for. Where nothing has it, it was lost with what was removed. */
  #moved(): number {
    const { activeElement, body } = document;
    const now = this.#active() ?? (activeElement === body ? null : activeElement);
    if (now && now !== this.#focused) this.#moves++;
    this.#focused = now;
    return this.#moves;
  }

  /** Moves the focus where neither the reader nor the page does: that doesn't count. */
  #refocus(move: () => void): void {
    const moves = this.#moved();
    move();
    this.#moved();
    this.#moves = moves;
  }

  /** Bryntum moves the focus on by itself when the row that has it goes. */
  #watchFocus(): void {
    const hidden = this.#hidden;
    const { rowManager, onFocusedRowDerender: away } = hidden;
    const { matchRowCount: fewer } = rowManager;
    hidden.onFocusedRowDerender = () => this.#refocus(() => away.call(hidden));
    rowManager.matchRowCount = (...given) => this.#refocus(() => fewer.apply(rowManager, given));
  }

  #visibleIndex(id: string): number {
    const record = this.record(id);
    return record ? this.gantt.taskStore.indexOf(record) : -1;
  }

  /** After a change the focus stays on its task, wherever that went; if it's gone, it's on the one now in its place. */
  async #keepFocus(focus: Focus, index: number): Promise<void> {
    if (this.editing) return;
    const now = this.focus();
    if (now && now.id === focus.id && now.columnId === focus.columnId) {
      const { id, columnId } = focus;
      if (columnId === undefined || this.#cell({ id, columnId }) === this.#active()) return;
    }
    if (this.record(focus.id)) return this.focusOn(focus.id, focus.columnId);
    const { taskStore } = this.gantt;
    const next = taskStore.getAt(Math.min(index, taskStore.count - 1));
    if (next) await this.focusOn(String(next.id), focus.columnId);
  }
}

interface RenderData {
  left: number;
  width: number;
  wrapperCls: { add: (name: string) => void };
  wrapperStyle: unknown;
  ariaLabel?: string;
}

interface LengthField {
  input?: HTMLInputElement;
  setError(error: string, silent: boolean): void;
  clearError(error: string, silent: boolean): void;
}

interface CellEditor {
  isEditor: true;
  cancelEdit: () => void;
  destroy: () => void;
}

interface EditedColumn {
  id: string;
  width: number;
  /** Settings until the column is typed into for the first time. */
  data: { cellEditor?: object | CellEditor };
  canEdit: (record?: TaskModel) => boolean;
  getRawValue: (record: TaskModel) => unknown;
}

interface Dragged {
  startDate: Date;
  endDate: Date;
  taskRecord?: TaskModel;
}

/** The task of a row; null: none yet, in the last one. */
function taskId(row: string): string | null {
  return row === ADD_ROW ? null : row;
}

function isEditor(made: object | undefined): made is CellEditor {
  return made !== undefined && 'isEditor' in made;
}

/** Whether there's a last row, to type a new task into. */
function takesNew({ readOnly, fixedOrder }: ChartSettings): boolean {
  return !readOnly && !fixedOrder;
}

/** What can be typed for how much is done. */
function limits(key: string): object {
  if (key === 'progress') return { min: 0, max: 100, step: 5 };
  return {};
}

/** What a bar's tooltip says unless the host does: its name, its dates, and what is to know about it. */
export function defaultTooltip(task: GanttTask, { clock, translator }: CellContext): string {
  const { t, locale } = translator;
  const lines = [task.name, spanText(task, clock, locale)];
  if (task.progress > 0) lines.push(t('gantt.done', { percent: percentText(task.progress, translator) }));
  if (task.deadline) lines.push(t('gantt.deadline', { date: momentText(task.deadline, clock, locale) }));
  return lines.filter((line) => line !== '').join('\n');
}
