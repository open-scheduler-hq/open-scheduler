/**
 * What the planner's hand does on the chart: Bryntum's gestures (dragging, drawing dates on a row without any,
 * pulling a link), our own (pulling a start or an end, moving a row, drawing below the last row), and the keys. None
 * changes the plan: each asks the host (M12 spec §3.5, §5.3).
 */
import type { TaskModel } from '@bryntum/gantt-community';
import { isTap } from '../touch';
import { ADD_ROW, type Chart } from './chart';
import { canEdit } from './columns';
import { type Direction, landed, linkType, type Move, moveBy, moveTo, type Placed, placed, type Where } from './edits';
import { follow, starts } from './gestures';
import { type KeyAction, keyAction } from './keys';
import { type MenuAsked, watchMenu } from './menu';
import { type Plan, STEP, shift, spanText, toText } from './model';
import type { Accepted, ChangeQueue } from './queue';
import type { GanttLinkType, GanttTask } from './types';

/** What the element does with it. `end` runs once the answer is in, before anything is drawn. */
export interface Asks {
  place: (task: GanttTask, to: Placed, lands: Accepted, end?: (ok: boolean) => Promise<void>) => void;
  draw: (id: string | null, start: string, end: string, settled: (ok: boolean) => void | Promise<void>) => void;
  link: (source: string, target: string, type: GanttLinkType, settled: () => void) => void;
  move: (task: GanttTask, to: Move) => void;
  remove: (ids: string[]) => void;
  open: (id: string) => void;
  openLink: (id: string) => void;
  /** Whether the page shows a menu. */
  menu: (asked: MenuAsked) => boolean;
  /** Says why a key did nothing: the row can't go there, the task isn't the reader's to change, or no row moves. */
  nothing: (task: GanttTask, why: 'stays' | 'fixed' | 'order') => void;
}

interface DropContext {
  taskRecord: TaskModel;
  taskRecords?: TaskModel[];
  startDate: Date;
  endDate: Date;
  valid: boolean;
  async?: boolean;
  finalize: (ok: boolean) => Promise<void> | void;
}

const MOUSE = ['mouseover', 'mouseout', 'mousemove', 'mousedown', 'mouseup', 'click'] as const;

export class Hands {
  readonly #chart: Chart;
  readonly #plan: Plan;
  readonly #queue: ChangeQueue;
  readonly #asks: Asks;
  /** What lies over the chart and the table: a tip, and the line where a row will go. */
  readonly #over: HTMLElement;
  readonly #tip: HTMLElement;
  /** Steps asked for by key while the one before still waited. */
  readonly #steps = new Map<string, number>();
  readonly #gone = new AbortController();
  #stop: (() => void) | undefined;
  #finishing: Promise<void> | undefined;

  constructor(over: HTMLElement, chart: Chart, plan: Plan, queue: ChangeQueue, asks: Asks) {
    this.#over = over;
    this.#chart = chart;
    this.#plan = plan;
    this.#queue = queue;
    this.#asks = asks;
    this.#tip = over.ownerDocument.createElement('div');
    this.#tip.className = 'osg-tip';
    this.#tip.setAttribute('aria-hidden', 'true');
    watchMenu(chart, asks.menu, this.#gone.signal);
    this.#listen();
    this.#bryntum();
  }

  /** Resolves once Bryntum is done with a bar just let go, if there is one: it still needs its widget for that. */
  destroy(): Promise<void> | undefined {
    this.#stop?.();
    this.#gone.abort();
    this.#tip.remove();
    this.#queue.release();
    return this.#finishing;
  }

  get #clock() {
    return this.#chart.settings.clock;
  }

  #listen(): void {
    const { gantt } = this.#chart;
    const { signal } = this.#gone;
    const chart = gantt.element;
    const axis = gantt.timeAxisSubGridElement;
    const first = { capture: true, signal };

    chart.addEventListener('pointerdown', (event) => this.#press(event), first);
    // Bryntum's hover code throws for a row or bar whose task has just gone (Firefox sends it one such event).
    for (const type of MOUSE) {
      chart.addEventListener(
        type,
        (event) => {
          const at = (event.target as Element).closest<HTMLElement>('.b-gantt-task-wrap, .b-grid-row');
          const id = at?.dataset.taskId ?? at?.dataset.id;
          if (id !== undefined && !this.#chart.record(id)) event.stopPropagation();
        },
        first,
      );
    }
    // A finger scrolls the chart; Bryntum would also drag bars with it, after a hold.
    for (const type of ['pointerdown', 'touchstart'] as const) {
      axis.addEventListener(
        type,
        (event) => {
          if (event.type === 'touchstart' || isTap(event)) event.stopPropagation();
        },
        { capture: true, passive: true, signal },
      );
    }
    axis.addEventListener('pointerdown', (event) => this.#pressAxis(event), first);
    chart.addEventListener('pointerdown', (event) => this.#pressTable(event), { signal });
    chart.addEventListener('keydown', (event) => this.#key(event), first);
  }

  /** Nothing is applied until the pointer is up, or gone without a word. */
  #press(event: PointerEvent): void {
    if ((event.target as Element).closest('.b-sch-terminal')) this.#clearLine();
    this.#queue.press(this.#chart.taskAt(event.target as Element)?.id ?? null);
    const over = new AbortController();
    const up = () => {
      over.abort();
      setTimeout(() => this.#queue.release(), 0); // after whatever else hears of it, such as Bryntum's drop
    };
    const options = { capture: true, signal: AbortSignal.any([over.signal, this.#gone.signal]) };
    for (const type of ['pointerup', 'pointercancel', 'blur']) window.addEventListener(type, up, options);
    window.addEventListener('pointermove', (moved) => moved.buttons === 0 && up(), options);
    // Bryntum's drags hear Escape at the chart's root or the document, where its own key map no longer lets it through
    // once a bar or a cell has the focus. Only they hear it, not the dialog the chart is in.
    const { element } = this.#chart.gantt;
    const giveUp = (key: KeyboardEvent) => {
      if (key.key !== 'Escape' || this.#chart.editing) return;
      eat(key);
      for (const at of new Set([element.getRootNode(), element.ownerDocument])) {
        at.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape' }));
      }
    };
    element.addEventListener('keydown', giveUp, options);
  }

  /**
   * Takes away the line of the link pulled before. Bryntum does so 200 ms after the answer, also when the next one is
   * being pulled by then, which then misses what the pointer comes to next: its link could go to a bar's wrong end.
   */
  #clearLine(): void {
    const pulls = this.#chart.gantt.features.dependencies as unknown as {
      connector?: HTMLElement | null;
      creationData?: unknown;
      removeConnectorTimeout?: unknown;
      clearTimeout(timeout: unknown): void;
    };
    if (!pulls.connector || pulls.creationData) return;
    pulls.clearTimeout(pulls.removeConnectorTimeout);
    pulls.connector.remove();
    pulls.connector = null;
  }

  // Bryntum's gestures

  #bryntum(): void {
    const { gantt } = this.#chart;
    const free = ({ taskRecord, taskRecords }: { taskRecord?: TaskModel; taskRecords?: TaskModel[] }) => {
      const record = taskRecord ?? taskRecords?.[0];
      return record !== undefined && !this.#queue.waits(String(record.id));
    };
    const store = gantt.dependencyStore as unknown as {
      isValidDependencyToCreate: (from: unknown, to: unknown) => boolean;
    };
    // Otherwise Bryntum refuses some links itself, without a word. The host knows better, and says why.
    const linkable = (of: unknown) => this.#plan.task(String(id(of)))?.editable === true;
    store.isValidDependencyToCreate = (from, to) => id(from) !== id(to) && linkable(from) && linkable(to);
    let dragged = '';
    const listeners = {
      beforeDependencyCreateDrag: ({ source }: { source: TaskModel }) => linkable(source),
      beforeTaskDrag: (event: Parameters<typeof free>[0]) => {
        const may = free(event);
        if (may) dragged = String((event.taskRecord ?? event.taskRecords?.[0])?.id);
        return may;
      },
      // Given up while it glided back from the drag before, a bar would stay where it was gripped.
      taskDragReset: () => this.#chart.straighten(dragged),
      taskDragAbortFinalized: () => this.#chart.straighten(dragged),
      beforeDragCreate: (event: { taskRecord: TaskModel }) => {
        const task = this.#plan.task(String(event.taskRecord.id));
        // Bryntum has given the row its dates by now, but while it draws rows anew not always the bar: it would fail.
        const drawn = gantt.getElementFromTaskRecord(event.taskRecord as never) != null;
        return drawn && free(event) && (event.taskRecord.id === ADD_ROW || task?.editable === true);
      },
      beforeTaskDropFinalize: ({ context }: { context: DropContext }) => {
        const record = context.taskRecords?.[0] ?? context.taskRecord;
        this.#dropped(record, toText(context.startDate, this.#clock), context);
      },
      beforeDragCreateFinalize: ({ context }: { context: DropContext }) => this.#drawn(context),
      beforeDependencyCreateFinalize: (pulled: {
        source: TaskModel;
        target: TaskModel;
        fromSide?: string;
        toSide?: string;
      }) =>
        new Promise<boolean>((resolve) => {
          const [source, target] = [String(pulled.source.id), String(pulled.target.id)];
          // A row that is just going may still be on the chart: nothing is asked about it.
          if (!linkable(source) || !linkable(target)) return resolve(false);
          // Never Bryntum's own link: the line comes with the host's.
          this.#asks.link(
            source,
            target,
            linkType(pulled.fromSide, pulled.toSide),
            () => this.#gone.signal.aborted || resolve(false), // gone with the widget, which can't take an answer
          );
        }),
      dependencyClick: ({ dependency }: { dependency: { id: string } }) => this.#asks.openLink(String(dependency.id)),
      taskDblClick: ({ taskRecord }: { taskRecord: TaskModel }) => this.#open(taskRecord),
      taskClick: ({ taskRecord, event }: { taskRecord: TaskModel; event: Event }) => {
        if (isTap(event)) this.#open(taskRecord);
      },
      cellDblClick: ({ record, column }: { record: TaskModel; column: { id: string } }) => {
        const task = this.#plan.task(String(record.id));
        const ours = this.#chart.column(String(column.id));
        if (task && ours && (this.#chart.settings.readOnly || !canEdit(task, ours))) this.#open(record);
      },
    };
    gantt.on(listeners as unknown as Parameters<typeof gantt.on>[0]);
  }

  #open(record: TaskModel): void {
    const task = this.#plan.task(String(record.id));
    if (task) this.#openTask(task);
  }

  #openTask(task: GanttTask): void {
    if (task.heading) void this.#chart.fold(task.id);
    else this.#asks.open(task.id);
  }

  /** A bar was let go. Bryntum leaves it there, and it stays, paler, until the host answers. */
  #dropped(record: TaskModel, start: string, context: DropContext): void {
    const task = this.#plan.task(String(record.id));
    const change = task && placed(task, { start }, this.#clock);
    if (!task || !change) {
      context.valid = false; // not to another day: back to exactly where it was
      return;
    }
    const over = this.#once('afterTaskDrop').then(() => {
      this.#finishing = undefined;
    });
    this.#finishing = over;
    const lands = landed(task, change, this.#clock);
    this.#chart.note(task.id, lands);
    this.#asks.place(task, change, lands, () => over);
  }

  /** Dates were drawn on a row without any, or on the last one. Here Bryntum holds the bar itself until the answer. */
  #drawn(context: DropContext): void {
    const row = String(context.taskRecord.id);
    const added = row === ADD_ROW;
    context.async = true;
    this.#chart.bar(row)?.classList.add('osg-pending');
    const [start, end] = [toText(context.startDate, this.#clock), toText(context.endDate, this.#clock)];
    this.#asks.draw(added ? null : row, start, end, async (ok) => {
      if (this.#gone.signal.aborted) return; // it went with the widget
      await context.finalize(ok && !added); // the last row stays without dates: the new task has its own
    });
  }

  /** Bryntum ends a drag in a few steps of its own. */
  #once(event: string): Promise<void> {
    return new Promise((resolve) => {
      const { gantt } = this.#chart;
      gantt.on({ [event]: () => resolve(), once: true } as unknown as Parameters<typeof gantt.on>[0]);
    });
  }

  // Our own gestures

  #pressAxis(event: PointerEvent): void {
    if (!starts(event) || this.#chart.settings.readOnly) return;
    const target = event.target as Element;
    const grip = target.closest('.osg-grip');
    if (grip) this.#pullEdge(event, grip, grip.classList.contains('osg-grip-end') ? 'end' : 'start');
    else if (!target.closest('.b-grid-row, .b-gantt-task-wrap, .b-sch-dependency, .b-sch-dependency-arrow')) {
      this.#drawBelow(event);
    }
  }

  get #sideways() {
    const axis = this.#chart.gantt.timeAxisSubGridElement;
    return {
      along: 'x' as const,
      box: () => axis.getBoundingClientRect(),
      scrollBy: (x: number) => {
        axis.scrollLeft += x;
      },
    };
  }

  /** Pulls a bar's start or end. Bryntum's free tier pulls only ends, and there Escape doesn't give up. */
  #pullEdge(event: PointerEvent, grip: Element, edge: 'start' | 'end'): void {
    const chart = this.#chart;
    const task = chart.taskAt(grip);
    const bar = grip.closest<HTMLElement>('.b-gantt-task-wrap');
    const from = task?.start ? chart.x(task.start) : undefined;
    const until = task?.end ? chart.x(task.end) : undefined;
    if (!task?.start || !task.end || !bar || from === undefined || until === undefined) return;
    event.preventDefault();
    event.stopPropagation(); // Bryntum would drag the whole bar
    if (this.#queue.waits(task.id)) return;
    const held = chart.along(event.clientX) - (edge === 'start' ? from : until);
    const was = { left: bar.style.insetInlineStart, width: bar.style.width };
    const { start, end } = task;
    let change: Placed | undefined;
    this.#stop = follow(event, {
      edges: this.#sideways,
      move: (at) => {
        const moment = chart.pulled(chart.along(at.x) - held, edge, start, end);
        change = placed(task, edge === 'start' ? { start: moment, end } : { end: moment }, this.#clock);
        const [first, last] = [change?.start ?? start, change?.end ?? end];
        const left = chart.x(first) ?? from;
        bar.style.insetInlineStart = `${left}px`;
        bar.style.width = `${(chart.x(last) ?? until) - left}px`;
        this.#say(at.x, at.y, first, last);
      },
      drop: () => {
        if (!change) return;
        const lands = landed(task, change, this.#clock);
        const shown = chart.preview(task.id, lands);
        this.#asks.place(task, change, lands, () => shown);
      },
      end: (dropped) => {
        this.#tip.remove();
        if (dropped && change) return;
        bar.style.insetInlineStart = was.left;
        bar.style.width = was.width;
      },
    });
  }

  /** Draws a new task in the free space below the last row. In a fixed order of rows there's no place for one. */
  #drawBelow(event: PointerEvent): void {
    const chart = this.#chart;
    const axis = chart.gantt.timeAxisSubGridElement;
    if (chart.settings.fixedOrder || event.clientY - axis.getBoundingClientRect().top < chart.bottom) return;
    event.preventDefault();
    event.stopPropagation(); // the grid would move the focus to its last row, and scroll there
    const from = chart.along(event.clientX);
    const ghost = this.#over.ownerDocument.createElement('div');
    ghost.className = 'osg-ghost';
    ghost.style.top = `${chart.bottom}px`;
    ghost.style.height = `${chart.settings.rowHeight}px`;
    let [start, end] = ['', ''];
    const place = () => {
      const left = chart.x(start) ?? 0;
      ghost.style.insetInlineStart = `${left}px`;
      ghost.style.width = `${(chart.x(end) ?? left) - left}px`;
    };
    this.#stop = follow(event, {
      edges: this.#sideways,
      start: () => axis.append(ghost),
      move: (at) => {
        const to = chart.along(at.x);
        start = chart.moment(Math.min(from, to), 'before');
        end = chart.moment(Math.max(from, to), 'after');
        if (start === end) end = chart.pulled(from, 'end', start, end);
        place();
        this.#say(at.x, at.y, start, end);
      },
      drop: () => {
        ghost.classList.add('osg-pending');
        const unpin = chart.pin(place); // the reader may look elsewhere until the answer
        this.#asks.draw(null, start, end, () => {
          unpin();
          ghost.remove();
        });
      },
      end: (dropped) => {
        this.#tip.remove();
        if (!dropped) ghost.remove();
      },
    });
  }

  /** Moves a row, as Bryntum's own way is in its paid tier. */
  #pressTable(event: PointerEvent): void {
    const chart = this.#chart;
    const cell = (event.target as Element).closest('.osg-name-cell');
    if (!starts(event) || !cell || (event.target as Element).closest('.b-tree-expander, .b-editor')) return;
    const task = chart.taskAt(cell);
    const { readOnly, fixedOrder } = chart.settings;
    if (!task?.editable || readOnly || fixedOrder || this.#queue.waits(task.id)) return;
    const body = chart.gantt.timeAxisSubGridElement.parentElement ?? chart.gantt.element;
    const root = chart.gantt.element.getRootNode() as ShadowRoot | Document;
    const line = this.#over.ownerDocument.createElement('div');
    line.className = 'osg-drop';
    const column = cell.getBoundingClientRect();
    let to: Move | undefined;
    this.#stop = follow(event, {
      threshold: 6,
      edges: {
        along: 'y',
        box: () => this.#rowsBox(),
        scrollBy: (_, y) => {
          const { scrollable } = chart.gantt;
          scrollable.y += y;
        },
      },
      start: () => {
        body.classList.add('osg-moving');
        this.#over.append(line);
      },
      move: (at) => {
        const row = root.elementFromPoint(column.left + column.width / 2, at.y)?.closest<HTMLElement>('.b-grid-row');
        const goes = row && this.#goes(task.id, row, at.y);
        to = goes?.to;
        line.hidden = !to;
        if (!to || !row || !goes) return;
        const box = row.getBoundingClientRect();
        const over = this.#over.getBoundingClientRect();
        const into = goes.where === 'into';
        line.classList.toggle('osg-into', into);
        line.style.top = `${(goes.where === 'after' ? box.bottom : box.top) - over.top}px`;
        line.style.height = into ? `${box.height}px` : '';
        line.style.left = `${column.left - over.left}px`;
        line.style.width = `${column.width}px`;
      },
      drop: () => {
        if (to) this.#asks.move(task, to);
      },
      end: () => {
        body.classList.remove('osg-moving');
        line.remove();
      },
    });
  }

  #goes(moved: string, row: HTMLElement, y: number): { to: Move | undefined; where: Where } | undefined {
    if (row.dataset.id === ADD_ROW) {
      const last = this.#plan.children(null).at(-1);
      return last === undefined ? undefined : { to: moveTo(this.#plan, moved, last, 'after'), where: 'before' };
    }
    const target = this.#chart.taskAt(row);
    if (!target) return undefined;
    const box = row.getBoundingClientRect();
    const down = (y - box.top) / box.height;
    const where: Where = down < 0.3 ? 'before' : down > 0.7 ? 'after' : 'into';
    return { to: moveTo(this.#plan, moved, target.id, where), where };
  }

  /** Where the rows are in the window, without the headers. */
  #rowsBox(): DOMRect {
    return this.#chart.scroller.getBoundingClientRect();
  }

  /** The dates so far, beside the pointer. */
  #say(x: number, y: number, start: string | null, end: string | null): void {
    const { translator } = this.#chart.settings;
    const box = this.#over.getBoundingClientRect();
    this.#tip.textContent = spanText({ start, end, milestone: false }, this.#clock, translator.locale);
    this.#tip.style.left = `${Math.min(x - box.left + 14, box.width - 180)}px`;
    this.#tip.style.top = `${y - box.top + 18}px`;
    if (!this.#tip.isConnected) this.#over.append(this.#tip);
  }

  // Keys

  #key(event: KeyboardEvent): void {
    const chart = this.#chart;
    if (chart.editing) return;
    const focus = chart.focus();
    const action = focus && keyAction(event, focus.columnId === undefined ? 'bar' : 'cell');
    if (!action) return;
    // Bryntum counts the next task as focused already, and what is typed isn't meant for that.
    if (chart.focusGoes) {
      eat(event);
      return;
    }
    if (focus.id === ADD_ROW) {
      if (action.do !== 'edit' && action.do !== 'type') return;
      const types = action.do === 'type'; // what is typed goes on into the editor
      if (chart.edit(ADD_ROW, 'osg-name', types ? event : undefined) || !types) eat(event);
      return;
    }
    const task = this.#plan.task(focus.id);
    if (!task || (action.do === 'fold' && !chart.folds(task.id))) return;
    const column = chart.column(focus.columnId);
    const types = action.do === 'type' && column && !chart.settings.readOnly && canEdit(task, column);
    if (types && focus.columnId !== undefined) {
      // It goes on into the editor.
      if (chart.edit(task.id, focus.columnId, event)) eat(event);
      return;
    }
    eat(event);
    this.#do(action, task, focus.columnId, event.key);
  }

  #do(action: KeyAction, task: GanttTask, columnId: string | undefined, key: string): void {
    const { readOnly, fixedOrder } = this.#chart.settings;
    const free = !readOnly && task.editable;
    // There's nothing to change about it.
    if (task.heading && action.do !== 'open' && action.do !== 'fold' && key !== 'Enter') {
      this.#asks.nothing(task, action.do === 'move' ? 'order' : 'fixed');
      return;
    }
    switch (action.do) {
      case 'open':
        this.#openTask(task);
        break;
      case 'edit':
      case 'type':
        this.#edit(task, columnId, key);
        break;
      case 'fold':
        void this.#chart.fold(task.id);
        break;
      case 'delete':
        this.#remove(task);
        break;
      case 'move':
        if (free && !fixedOrder) this.#moveBy(task, action.how);
        else this.#asks.nothing(task, free ? 'order' : 'fixed');
        break;
      case 'shift':
        if (free) this.#step(task, action.by);
        else this.#asks.nothing(task, 'fixed');
    }
  }

  /** Types into the cell. Where nothing can be typed, Enter opens the task. */
  #edit(task: GanttTask, columnId: string | undefined, key: string): void {
    const { settings } = this.#chart;
    const column = this.#chart.column(columnId);
    if (column && columnId !== undefined && !settings.readOnly && canEdit(task, column)) {
      this.#chart.edit(task.id, columnId);
    } else if (key === 'Enter') this.#openTask(task);
    else this.#asks.nothing(task, 'fixed');
  }

  /** The chosen tasks that are shown, if this is one of them. */
  #remove(task: GanttTask): void {
    const { settings } = this.#chart;
    // On a task that stays, nothing goes: the others selected would be a surprise.
    if (!task.editable || settings.readOnly) {
      this.#asks.nothing(task, 'fixed');
      return;
    }
    const chosen = this.#chart.selected();
    const ids = chosen.includes(task.id) ? chosen : [task.id];
    this.#asks.remove(ids.filter((one) => this.#plan.task(one)?.editable));
  }

  #moveBy(task: GanttTask, how: Direction): void {
    if (this.#queue.waits(task.id)) return;
    const to = moveBy(this.#plan, task.id, how);
    if (to) this.#asks.move(task, to);
    else this.#asks.nothing(task, 'stays');
  }

  /** Moves a task by steps. Those pressed while the host still thinks about the one before are asked for together. */
  #step(task: GanttTask, by: number): void {
    if (!task.start) {
      this.#asks.nothing(task, 'stays');
      return;
    }
    if (this.#queue.waits(task.id)) {
      this.#steps.set(task.id, (this.#steps.get(task.id) ?? 0) + by);
      return;
    }
    const start = shift(task.start, by * STEP[this.#clock.unit], this.#clock);
    const lands = landed(task, { start }, this.#clock);
    const shown = this.#chart.preview(task.id, lands);
    this.#asks.place(task, { start }, lands, () => shown);
  }

  /** After a task's answer: the steps asked for meanwhile. */
  goOn(id: string, ok: boolean): void {
    const more = this.#steps.get(id);
    this.#steps.delete(id);
    const task = this.#plan.task(id);
    if (ok && more && task) this.#step(task, more);
  }
}

function id(of: unknown): unknown {
  return (of as { id?: unknown } | null)?.id ?? of;
}

function eat(event: Event): void {
  event.preventDefault();
  event.stopImmediatePropagation();
}
