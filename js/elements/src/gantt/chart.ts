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
import { type BarContext, barLabel, barLook } from './bars';
import { atEnd, type CellContext, canEdit, cellText, cellValue, columnWidth, percentText } from './columns';
import { readLength, writeLength } from './edits';
import {
  type Clock,
  inView,
  momentMs,
  momentText,
  type Plan,
  type PlanDiff,
  STEP,
  shift,
  spanText,
  toDate,
  toText,
  withAccepted,
} from './model';
import { TodayLine } from './overlay';
import type { Accepted } from './queue';
import { type GanttColumn, type GanttLink, type GanttTask, type GanttZoom, ZOOMS } from './types';
import { Typing } from './typing';
import { type Axis, axisFor, before, END, FIRST, including, presetFor, presetId, tickAt } from './zoom';

/** The last row's ID: "Add a task". It's no task of the plan, and no ID a host would use. */
export const ADD_ROW = 'osg-add-a-task';

export interface ChartSettings {
  clock: Clock;
  translator: Translator;
  columns: readonly GanttColumn[];
  zoom: GanttZoom;
  today: string | undefined;
  readOnly: boolean;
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
  /** A cell was typed into; `id` null: a name in the last row. */
  typed: (id: string | null, column: GanttColumn, value: unknown) => void;
  /** Other dates may be in view. */
  moved: () => void;
}

/** What we use beyond Bryntum's typings. */
interface Hidden {
  project: { commitAsync: () => Promise<unknown> };
  focusedCell?: { id?: string; record?: TaskModel; columnId?: string } | null;
  scrollable: { element: HTMLElement };
  rowManager: { bottomRow?: { bottom: number } };
  presets: { getById(id: string): object };
}

/** Where the keyboard is: on a bar, or in a cell of the table. */
export interface Focus {
  id: string;
  /** Undefined on a bar. */
  columnId?: string;
}

const TYPES = { ss: 0, sf: 1, fs: 2, ff: 3 } as const;

const columnId = (column: GanttColumn) => `osg-${column.key}`;

export class Chart {
  readonly gantt: Gantt;
  readonly #options: ChartOptions;
  readonly #today: TodayLine;
  readonly #typing: Typing;
  readonly #resized: ResizeObserver;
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

  constructor(box: HTMLElement, options: ChartOptions, collapsed: ReadonlySet<string> = new Set()) {
    this.#options = options;
    const { plan, settings } = options;
    this.#settings = settings;
    const { clock, translator, zoom, today } = settings;
    const reach = plan.reach(clock);
    this.#axis = axisFor(zoom, clock, translator.locale, reach, today);
    this.#findBroken();
    this.gantt = this.#make(box, collapsed);
    this.#watchColumns();
    this.#typing = new Typing(this.gantt);
    this.#today = new TodayLine(box.ownerDocument);
    this.gantt.timeAxisSubGridElement.prepend(...this.#today.elements);
    const draw = () => {
      this.#drawToday();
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

  /** Takes the widget away: at once, or out of sight until `finishing`. */
  destroy(finishing?: Promise<void>): void {
    this.#resized.disconnect();
    if (!finishing) {
      this.gantt.destroy();
      return;
    }
    this.gantt.element.remove();
    const soon = new Promise((resolve) => setTimeout(resolve, 1000)); // should Bryntum never say so
    void Promise.race([finishing, soon]).then(() => this.gantt.destroy());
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

  /** The moment at `px` on the plan's step: the nearest, or the last before it, or the first after it. */
  moment(px: number, which: 'nearest' | 'before' | 'after' = 'nearest'): string {
    const { clock } = this.#settings;
    const step = STEP[clock.unit];
    const inside = Math.max(0, px);
    const guess = this.gantt.timeAxisViewModel.getDateFromPosition(inside) ?? this.gantt.endDate;
    let at = toText(guess, clock);
    // Bryntum's way back from pixels to dates is a pixel or two off where ticks differ in length, as quarters do.
    const off = (moment: string) => Math.abs((this.x(moment) ?? Number.POSITIVE_INFINITY) - inside);
    for (const by of [step, -step]) {
      for (let next = shift(at, by, clock); off(next) < off(at); next = shift(at, by, clock)) at = next;
    }
    if (which === 'nearest') return at;
    const is = this.x(at) ?? inside;
    if (which === 'before' && is > inside) return shift(at, -step, clock);
    return which === 'after' && is < inside ? shift(at, step, clock) : at;
  }

  // Changes

  /** Draws what changed in the plan. */
  async show(diff: PlanDiff, settings: ChartSettings): Promise<void> {
    const { gantt } = this;
    const { plan } = this.#options;
    const focus = this.focus();
    const at = focus && this.#visibleIndex(focus.id);
    // Until a commit a record still compares with the dates before its drag, and a way back to them is no change to it.
    await this.commit();
    if (gantt.isDestroyed) return;
    this.#settings = settings;
    this.#asked.clear();
    const added = this.#adding !== undefined;
    this.#adding = undefined;
    this.#findBroken();
    const moved = diff.added.length + diff.removed.length + diff.arranged.length > 0;
    const rows = () => {
      this.#fitAxis(diff.fresh);
      return this.#showRows(diff, added);
    };
    const types = moved ? await this.#typing.around(rows) : await rows();
    if (gantt.isDestroyed) return;
    this.#drawToday();
    if (diff.fresh && plan.reach(settings.clock)) this.#toBegin();
    if (!types && focus) await this.#keepFocus(focus, at ?? -1);
    await this.repair();
  }

  async #showRows(diff: PlanDiff, added: boolean): Promise<void> {
    const { gantt } = this;
    gantt.suspendRefresh();
    try {
      if (diff.fresh) {
        this.#linkLooks.clear();
        gantt.taskStore.data = this.#rows(new Set());
        gantt.dependencyStore.data = this.#links();
      } else {
        this.#showTasks(diff);
        this.#showLinks(diff);
        const last = added && this.record(ADD_ROW);
        if (last) gantt.refreshRow(last);
      }
      await this.commit();
    } finally {
      if (!gantt.isDestroyed) await gantt.resumeRefresh(true);
    }
  }

  /**
   * Should the chart's rows ever differ from the plan's, whatever the cause, they are all set anew. The console says so:
   * it's a fault of ours.
   */
  async repair(): Promise<void> {
    const { gantt } = this;
    if (gantt.isDestroyed || this.#rowsArePlans()) return;
    console.error('<os-gantt> the chart’s rows differed from the plan’s, and were set anew');
    const [folded, focus] = [this.collapsed(), this.focus()];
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
    if (focus && !typing && !gantt.isDestroyed) await this.focusOn(focus.id, focus.columnId);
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
    const { clock, translator, zoom, today } = settings;
    const reach = this.#options.plan.reach(clock);
    this.#axis = axisFor(zoom, clock, translator.locale, reach, today);
    const [first, last] = reach?.map((moment) => toDate(moment, clock)) ?? [];
    const away = first && last ? last <= from || first >= to : true;
    if (away) this.#axis = including(this.#axis, zoom, translator.locale, middle, middle);
    const { startDate, endDate } = this.#axis;
    const [least, most] = away ? [startDate, endDate] : [first ?? startDate, last ?? endDate];
    const centerDate = new Date(Math.min(Math.max(+middle, +least), +most));
    // The preset's own record: for one given as an object, Bryntum does nothing and says nothing.
    const preset = this.#hidden.presets.getById(presetId(zoom));
    this.gantt.zoomTo({ preset, startDate, endDate, centerDate } as unknown as Parameters<Gantt['zoomTo']>[0]);
    this.#drawToday();
  }

  /** The groups that are folded. */
  collapsed(): Set<string> {
    const folded = new Set<string>();
    for (const { id } of this.#options.plan.tasks()) {
      const record = this.record(id);
      if (record && !record.isLeaf && !record.isExpanded(this.gantt.taskStore)) folded.add(id);
    }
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

  /** Whether the reader types into a cell. */
  get editing(): boolean {
    return this.#typing.open;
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

  /** The first and the last day in view, or in a time plan the moments at the edges; nothing of a chart without room. */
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
    const { startDate, endDate } = including(this.#axis, zoom, translator.locale, from, to);
    if (+startDate === +this.#axis.startDate && +endDate === +this.#axis.endDate) return;
    this.#axis = { startDate, endDate };
    void this.gantt.setTimeSpan(startDate, endDate, { maintainVisibleStart: true });
  }

  /** Shows a new widget where the one before it stood. */
  async showAgain(start: string, top: number): Promise<void> {
    const date = toDate(start, this.#settings.clock);
    if (date) this.#reach(date, date);
    if (date) await this.gantt.scrollToDate(date, { block: 'start', animate: false });
    if (!this.gantt.isDestroyed) this.gantt.scrollable.y = top;
  }

  /**
   * Puts the keyboard on a task: on its bar, or on its name if it has none. Not while somebody types, who may have begun
   * while the row was brought into view: what they type next would be lost.
   */
  async focusOn(id: string, columnId?: string): Promise<void> {
    const record = this.record(id);
    if (!record || this.editing) return;
    await this.gantt.expandTo(record);
    await this.gantt.scrollRowIntoView(record, { block: 'nearest', animate: false });
    if (columnId === undefined) {
      if (record.startDate) await this.gantt.scrollTaskIntoView(record, { block: 'nearest', animate: false });
    }
    if (this.editing) return;
    if (columnId === undefined) {
      const bar = this.bar(id);
      if (bar) return bar.focus();
    }
    // Bryntum's `focusCell` does nothing where it believes the cell has the focus already.
    this.#cell({ id, columnId: columnId ?? 'osg-name' })?.focus();
  }

  /** Opens a cell's editor, `text` being the letter it is opened by. Returns whether it took the key (`Typing.edit`). */
  edit(id: string, columnId: string, text = ''): boolean {
    const record = this.record(id);
    return record !== undefined && this.#typing.edit(record, columnId, text);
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

  #tableWidth(): number {
    const { columns, narrow, clock } = this.#settings;
    if (narrow) return 148;
    return columns.reduce((width, column) => width + columnWidth(column, clock.unit), 0);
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
      width: name && narrow ? 148 : columnWidth(column, clock.unit),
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
      cellCls: name ? 'osg-name-cell' : '',
      renderer: ({ record }: { record: TaskModel }) => this.#drawCell(String(record.id), column),
      // The editor closes at once, so the next cell can be typed into while the host still thinks about this one.
      finalizeCellEdit: ({ record, value }: { record: TaskModel; value: unknown }) => {
        this.#options.typed(record.id === ADD_ROW ? null : String(record.id), column, value);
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

  /** What may be edited, and what an editor starts with, is the plan's to say. */
  #watchColumns(): void {
    const { plan } = this.#options;
    for (const made of (this.gantt.columns as unknown as { allRecords: EditedColumn[] }).allRecords) {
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
    const { t } = this.#settings.translator;
    if (id === ADD_ROW) {
      if (column.key !== 'name') return { children: [] };
      if (this.#adding !== undefined) return { tag: 'span', className: 'osg-cell osg-pending', text: this.#adding };
      return {
        className: 'osg-add',
        children: [
          { tag: 'i', className: 'osg-icon osg-icon-add', 'aria-hidden': 'true' },
          { tag: 'span', text: t('gantt.add') },
        ],
      } as DomConfig;
    }
    const task = this.task(id);
    if (!task) return { children: [] };
    if (column.key === 'number') return { tag: 'span', text: this.#options.plan.numberOf(id) };
    const classes = ['osg-cell'];
    if (task.group) classes.push('osg-cell-group');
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
    if (look.color) renderData.style = `--osg-bar: ${look.color}`;
    renderData.ariaLabel = barLabel(task, context);
    const parts = look.parts as DomConfig[];
    if (!readOnly && task.editable && !task.group && !task.milestone) {
      parts.push({ className: 'osg-grip' }, { className: 'osg-grip osg-grip-end' });
    }
    return parts;
  }

  #drawToday(): void {
    const { today, clock, translator } = this.#settings;
    const left = today === undefined ? undefined : this.x(today);
    const end = today && clock.unit === 'day' ? this.x(shift(today, 1, clock)) : undefined;
    this.#today.draw(
      left,
      left === undefined || end === undefined ? 0 : end - left,
      translator.t(clock.unit === 'day' ? 'gantt.today' : 'gantt.now'),
    );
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
    return this.#settings.readOnly ? nest(null) : [...nest(null), this.#addRow()];
  }

  #addRow(): object {
    return { id: ADD_ROW, name: this.#settings.translator.t('gantt.add'), manuallyScheduled: true, cls: 'osg-add-row' };
  }

  #showTasks(diff: PlanDiff): void {
    const { plan } = this.#options;
    const store = this.gantt.taskStore;
    const root = store.rootNode as TaskModel;
    for (const id of diff.changed) {
      const task = plan.task(id);
      if (!task) continue;
      const { id: _, ...row } = this.#row(task) as { id: string };
      this.record(id)?.set(row);
    }
    for (const id of diff.added) {
      const task = plan.task(id);
      const parent = plan.parent(id);
      if (task) (parent === null ? root : this.record(parent))?.appendChild({ ...this.#row(task), expanded: true });
    }
    for (const parentId of diff.arranged) {
      const parent = parentId === null ? root : this.record(parentId);
      if (!parent) continue;
      plan.children(parentId).forEach((id, place) => {
        const there = (parent.children as TaskModel[] | undefined)?.[place];
        const record = this.record(id);
        if (record && there !== record) parent.insertChild(record, there ?? undefined);
      });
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

  #fitAxis(fresh: boolean): void {
    const { clock, translator, zoom, today } = this.#settings;
    const reach = this.#options.plan.reach(clock);
    const axis = axisFor(zoom, clock, translator.locale, reach, today, fresh ? undefined : this.#axis);
    if (+axis.startDate === +this.#axis.startDate && +axis.endDate === +this.#axis.endDate) return;
    this.#axis = axis;
    void this.gantt.setTimeSpan(axis.startDate, axis.endDate, { maintainVisibleStart: true });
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
    return (this.gantt.element.getRootNode() as ShadowRoot | Document).activeElement;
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
  style: unknown;
  ariaLabel?: string;
}

interface LengthField {
  input?: HTMLInputElement;
  setError(error: string, silent: boolean): void;
  clearError(error: string, silent: boolean): void;
}

interface EditedColumn {
  id: string;
  canEdit: (record?: TaskModel) => boolean;
  getRawValue: (record: TaskModel) => unknown;
}

interface Dragged {
  startDate: Date;
  endDate: Date;
  taskRecord?: TaskModel;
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
