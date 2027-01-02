/**
 * `<os-gantt>`: a plan's tasks as a table and a chart (M12 spec §5.3), on Bryntum Gantt Community. Data goes in and
 * events come out: it loads nothing, and never works out a date. A host hands it tasks and links, listens for what the
 * planner's hand did, asks its server, hands over what the server changed (`apply`), and then answers (`detail.done`).
 *
 * Until the answer a bar stays where it was dropped, paler. On a no it goes back to the dates the host gave last, and
 * the host's message shows. Every change waits while the pointer is down or a bar waits (`queue.ts`).
 */
import { browserZone, canonicalLocale, createTranslator, isZone, type Translator } from '@open-scheduler/core';
import { ensureIconFont } from '../assets';
import { applyBryntumLocale } from '../bryntum-locale';
import { NARROW_PX, Narrow } from '../narrow';
import { RowHeight } from '../row-height';
import { skipScrollMeasure } from '../scroll-measure';
import { parseTheme } from '../theme';
import { type ToastKind, Toasts } from '../toast';
import { watchTaps } from '../touch';
import { ganttSheets } from './assets';
import { Chart, type ChartSettings, defaultTooltip } from './chart';
import { tableColumns } from './columns';
import { afterEdit, asksFor, type Move, typed } from './edits';
import { Hands } from './hands';
import { Plan, spanText } from './model';
import { type Accepted, type Batch, ChangeQueue, PATIENCE_MS } from './queue';
import type {
  GanttChanges,
  GanttColumn,
  GanttDone,
  GanttLink,
  GanttTask,
  GanttUnit,
  GanttZoom,
  OsGanttEventMap,
  OsGanttEventName,
} from './types';
import { parseZoom } from './zoom';

const ATTRIBUTES = ['unit', 'time-zone', 'locale', 'theme', 'read-only', 'show-critical', 'today', 'zoom'] as const;
/** Properties a page may set before this script has run; they're set again once the element knows them. */
const PROPERTIES = [
  'tasks',
  'links',
  'columns',
  'tooltip',
  'unit',
  'timeZone',
  'locale',
  'theme',
  'readOnly',
  'showCritical',
  'today',
  'zoom',
] as const;

const ROW = 36;

/** What is asked: an event's detail without its `done`. */
type Question<N extends OsGanttEventName> = Omit<OsGanttEventMap[N], 'done'>;

interface Asked {
  /** The task that waits. */
  id: string | null;
  dropped?: Accepted;
  end?: (ok: boolean) => void | Promise<void>;
  /** What the live region says once it's done and drawn. */
  said: () => string;
}

/**
 * What of the settings is laid down in the widget. It seldom changes, so the widget is made anew then, with the same
 * rows folded and in view.
 */
function madeOf({ clock, translator, columns, readOnly, rowHeight, narrow }: ChartSettings): string {
  return JSON.stringify([clock, translator.locale, columns, readOnly, rowHeight, narrow]);
}

export class OsGantt extends HTMLElement {
  static readonly observedAttributes: readonly string[] = ATTRIBUTES;

  readonly #root: ShadowRoot;
  readonly #frame: HTMLElement;
  readonly #box: HTMLElement;
  readonly #live: HTMLElement;
  readonly #toasts: Toasts;
  readonly #plan = new Plan();
  readonly #queue: ChangeQueue;
  #chart: Chart | undefined;
  #hands: Hands | undefined;
  /** What the widget was made with: another one needs a new widget. */
  #made = '';
  #narrow: Narrow | undefined;
  #rowHeight: RowHeight | undefined;
  #columns: readonly GanttColumn[] | undefined;
  #tasks: readonly GanttTask[] = [];
  #links: readonly GanttLink[] = [];
  #tooltip: ((id: string) => string) | undefined;
  #t: Translator = createTranslator('en');
  #scrolled: Promise<unknown> = Promise.resolve();
  /** The dates in view that the host was told last; and whether it's about to be told. */
  #shown = '';
  #telling = false;
  /** The task whose row was just moved: the focus stays on it, and it's brought into view. */
  #follow: string | undefined;
  /** The names of the tasks the reader asked to delete, until they're gone. */
  readonly #deleting = new Map<string, string>();

  constructor() {
    super();
    this.#root = this.attachShadow({ mode: 'open' });
    this.#root.adoptedStyleSheets = ganttSheets(parseTheme(this.getAttribute('theme')));
    const make = (className: string) => {
      const made = this.ownerDocument.createElement('div');
      made.className = className;
      return made;
    };
    this.#frame = make('os-frame osg');
    this.#box = make('os-root osg-box');
    this.#live = make('osg-live');
    this.#live.setAttribute('role', 'status');
    this.#frame.append(this.#box, this.#live);
    this.#root.append(this.#frame);
    this.#toasts = new Toasts(this.#frame);
    watchTaps(this.#root);
    this.#queue = new ChangeQueue({
      apply: (batch) => this.#apply(batch),
      above: (id) => this.#plan.above(id),
      failed: () => this.#chart?.repair(),
    });
  }

  connectedCallback(): void {
    for (const name of PROPERTIES) {
      if (!Object.hasOwn(this, name)) continue;
      const own = this as unknown as Record<string, unknown>;
      const value = own[name];
      delete own[name];
      own[name] = value;
    }
    ensureIconFont(this.ownerDocument);
    skipScrollMeasure(this.ownerDocument);
    const look = () => void this.#queue.look();
    // Measured here, before the first widget: one made for a wide page would be made again at once.
    const width = this.#frame.offsetWidth;
    this.#narrow ??= new Narrow(this.#frame, look, width > 0 && width < NARROW_PX);
    this.#rowHeight ??= new RowHeight(this.#frame, look);
    // Taken out and put back: the plan shows at once, as the queue may be waiting for an answer.
    if (!this.#chart && this.#made !== '') {
      const settings = this.#settings();
      this.#made = madeOf(settings);
      void this.#make(settings, false);
    }
    look();
  }

  disconnectedCallback(): void {
    this.#narrow?.disconnect();
    this.#rowHeight?.disconnect();
    this.#narrow = undefined;
    this.#rowHeight = undefined;
    this.#toasts.clear();
    this.#shown = ''; // told again to whoever listens once it's back
    this.#putAway();
  }

  attributeChangedCallback(name: string, before: string | null, value: string | null): void {
    if (before === value) return;
    if (name === 'theme') this.#root.adoptedStyleSheets = ganttSheets(parseTheme(value));
    else if (this.isConnected) void this.#queue.look();
  }

  // Properties

  /** All tasks of the plan. Setting them keeps what is the same as it is; for a few changes there's `apply`. */
  get tasks(): readonly GanttTask[] {
    return this.#tasks;
  }

  set tasks(value: readonly GanttTask[] | null | undefined) {
    this.#tasks = value ?? [];
    void this.#queue.replace({ tasks: this.#tasks });
  }

  get links(): readonly GanttLink[] {
    return this.#links;
  }

  set links(value: readonly GanttLink[] | null | undefined) {
    this.#links = value ?? [];
    void this.#queue.replace({ links: this.#links });
  }

  /** The table's columns; without any: the name, the start, the duration and how much is done. */
  get columns(): readonly GanttColumn[] | undefined {
    return this.#columns;
  }

  set columns(value: readonly GanttColumn[] | null | undefined) {
    this.#columns = value ?? undefined;
    void this.#queue.look();
  }

  /** What a bar's tooltip says: text, in lines. Without it the task's name, dates and deadline. */
  get tooltip(): ((id: string) => string) | undefined {
    return this.#tooltip;
  }

  set tooltip(value: ((id: string) => string) | null | undefined) {
    this.#tooltip = value ?? undefined;
  }

  /** `day` (the default): the plan counts calendar days; `time`: minutes. */
  get unit(): GanttUnit {
    return this.getAttribute('unit')?.trim().toLowerCase() === 'time' ? 'time' : 'day';
  }

  set unit(value: GanttUnit | null | undefined) {
    this.#reflect('unit', value);
  }

  /** The zone a time plan is shown in, such as `Europe/Berlin`; the browser's own without one. */
  get timeZone(): string {
    const zone = this.getAttribute('time-zone')?.trim() ?? '';
    return zone !== '' && isZone(zone) ? zone : browserZone();
  }

  set timeZone(value: string | null | undefined) {
    this.#reflect('time-zone', value);
  }

  /** A language tag for the texts and dates; `en` without one. */
  get locale(): string {
    return canonicalLocale(this.getAttribute('locale'));
  }

  set locale(value: string | null | undefined) {
    this.#reflect('locale', value);
  }

  /** `light` (the default), `dark`, or `auto` for the system's. */
  get theme(): string {
    return parseTheme(this.getAttribute('theme'));
  }

  set theme(value: string | null | undefined) {
    this.#reflect('theme', value);
  }

  /** Nothing can be changed, only looked at and opened. */
  get readOnly(): boolean {
    return this.#flag('read-only');
  }

  set readOnly(value: boolean | null | undefined) {
    this.#reflect('read-only', value ? '' : null);
  }

  /** Shows the critical path. */
  get showCritical(): boolean {
    return this.#flag('show-critical');
  }

  set showCritical(value: boolean | null | undefined) {
    this.#reflect('show-critical', value ? '' : null);
  }

  /** The day (or in a time plan the instant) of the today line; none without it. */
  get today(): string | undefined {
    return this.getAttribute('today')?.trim() || undefined;
  }

  set today(value: string | null | undefined) {
    this.#reflect('today', value);
  }

  get zoom(): GanttZoom {
    return parseZoom(this.getAttribute('zoom'), this.unit);
  }

  set zoom(value: GanttZoom | null | undefined) {
    this.#reflect('zoom', value);
  }

  #flag(name: string): boolean {
    const value = this.getAttribute(name)?.trim().toLowerCase();
    return value !== undefined && value !== 'false' && value !== 'off';
  }

  #reflect(name: string, value: string | null | undefined): void {
    if (value === null || value === undefined) this.removeAttribute(name);
    else this.setAttribute(name, value);
  }

  /** Whether the reader types into a cell, also while the chart draws its rows anew under it. */
  get editing(): boolean {
    return this.#chart?.editing ?? false;
  }

  // Methods

  /**
   * Changes some tasks and links; the rest stays as it is. Call it before `detail.done`, so the bar goes straight to
   * where the server put it. What comes while the pointer is down or a bar waits is drawn afterwards, together.
   */
  apply(changed: GanttChanges): void {
    void this.#queue.add(changed);
  }

  /** Brings a task into view. */
  scrollToTask(id: string): void {
    this.#scroll((chart) => chart.scrollTo(id));
  }

  /** Brings a day or a moment into view, in the middle of the chart. */
  scrollToDate(moment: string): void {
    this.#scroll((chart) => chart.scrollToMoment(moment));
  }

  /** Shows what comes next, or with -1 what was before: almost a screen of it, as far as there are dates. */
  scrollByPage(by: 1 | -1): void {
    this.#scroll(async (chart) => {
      const [start, end] = await chart.page(by);
      const { clock, translator } = chart.settings;
      this.#say(spanText({ start, end, milestone: false }, clock, translator.locale));
    });
  }

  /** One after the other, and after what is drawn first: a slow one never takes the reader back from the next. */
  #scroll(to: (chart: Chart) => Promise<void>): void {
    const drawn = this.#queue.add({});
    this.#scrolled = Promise.all([drawn, this.#scrolled])
      .then(() => this.#chart && to(this.#chart))
      // The widget may go in the middle of it, for another one or with the element.
      .catch(() => undefined);
  }

  /** Puts the keyboard on a task's bar, or on its name if it has no dates. */
  focusTask(id: string): void {
    void this.#queue.add({}).then(() => this.#chart?.focusOn(id));
  }

  // The chart

  #settings(): ChartSettings {
    const { unit, locale, timeZone } = this;
    const zone = unit === 'time' ? timeZone : 'UTC';
    if (this.#t.locale !== locale) this.#t = createTranslator(locale);
    return {
      clock: { unit, zone },
      translator: this.#t,
      columns: tableColumns(this.#columns, this.#t),
      zoom: this.zoom,
      today: this.today,
      readOnly: this.readOnly,
      showCritical: this.showCritical,
      rowHeight: this.#rowHeight?.read() || ROW,
      narrow: this.#narrow?.narrow ?? false,
    };
  }

  async #apply(batch: Batch): Promise<void> {
    const diff = this.#plan.change(batch);
    if (!this.isConnected) return;
    const settings = this.#settings();
    const { zoom } = settings;
    const made = madeOf(settings);
    const chart = this.#chart;
    if (!chart || made !== this.#made) {
      this.#made = made;
      await this.#make(settings, diff.fresh);
      return;
    }
    if (zoom !== chart.settings.zoom) chart.zoom(settings);
    await chart.show(diff, settings);
    const gone = diff.removed.flatMap((id) => this.#deleting.get(id) ?? []);
    for (const id of diff.removed) this.#deleting.delete(id);
    if (gone.length > 0) this.#say(this.#t.t('gantt.said.deleted', { count: gone.length, name: gone[0] }));
    const follow = this.#follow;
    this.#follow = undefined;
    if (follow !== undefined && chart.focus()?.id === follow) await chart.focusOn(follow, chart.focus()?.columnId);
  }

  async #make(settings: ChartSettings, fresh: boolean): Promise<void> {
    const before = this.#chart;
    const folded = before?.collapsed();
    const focus = before?.focus();
    const middle = !fresh && before ? before.moment(before.gantt.timeAxisSubGridElement.scrollLeft) : undefined;
    const top = before?.gantt.scrollable.y ?? 0;
    this.#putAway();
    applyBryntumLocale(settings.translator.locale);
    const chart: Chart = new Chart(
      this.#box,
      {
        plan: this.#plan,
        settings,
        pending: (id) => this.#queue.waits(id),
        tooltip: (id) => {
          const task = this.#plan.task(id);
          return task ? (this.#tooltip?.(id) ?? defaultTooltip(task, chart.settings)) : '';
        },
        typed: (id, column, value) => this.#typed(id, column, value),
        moved: () => this.#tellShown(),
      },
      folded,
    );
    this.#chart = chart;
    this.#hands = new Hands(this.#frame, chart, this.#plan, this.#queue, {
      place: (task, to, lands, end) =>
        this.#ask(
          'os-gantt-place',
          { id: task.id, ...to },
          {
            id: task.id,
            dropped: lands,
            ...(end && { end }),
            said: () => this.#placedText(task.id),
          },
        ),
      draw: (id, start, end, settled) =>
        this.#ask(
          'os-gantt-draw',
          { id, start, end },
          {
            id,
            dropped: { start, end },
            end: settled,
            said: () => (id === null ? this.#t.t('gantt.said.added') : this.#placedText(id)),
          },
        ),
      link: (source, target, type, settled) =>
        this.#ask(
          'os-gantt-link',
          { source, target, type },
          {
            id: null,
            end: settled,
            said: () => this.#t.t('gantt.said.linked', { from: this.#nameOf(source), to: this.#nameOf(target) }),
          },
        ),
      move: (task, to) => this.#move(task, to),
      remove: (ids) => {
        for (const id of ids) {
          this.#deleting.set(id, this.#nameOf(id));
          // The host has no way to say no: after a while a deletion of it is somebody else's.
          setTimeout(() => this.#deleting.delete(id), PATIENCE_MS);
        }
        this.#emit('os-gantt-delete', { ids });
      },
      open: (id) => this.#emit('os-gantt-open', { id }),
      openLink: (id) => this.#emit('os-gantt-open-link', { id }),
      nothing: (task, why) => this.#say(this.#t.t(`gantt.said.${why}`, { name: task.name })),
    });
    await chart.commit();
    if (this.#chart !== chart) return;
    if (middle !== undefined) await chart.showAgain(middle, top);
    if (focus) await chart.focusOn(focus.id, focus.columnId);
  }

  /** Tells the host which dates are in view, at most once a frame and only when they're others. */
  #tellShown(): void {
    if (this.#telling) return;
    this.#telling = true;
    requestAnimationFrame(() => {
      this.#telling = false;
      if (!this.#chart || !this.isConnected) return;
      const shown = this.#chart.shown();
      if (!shown) return;
      const [start, end] = shown;
      if (this.#shown === `${start} ${end}`) return;
      this.#shown = `${start} ${end}`;
      this.#emit('os-gantt-shown', { start, end });
    });
  }

  #putAway(): void {
    const finishing = this.#hands?.destroy();
    this.#chart?.destroy(finishing);
    this.#hands = undefined;
    this.#chart = undefined;
  }

  // What the hand did

  #emit<N extends OsGanttEventName>(name: N, detail: OsGanttEventMap[N]): void {
    this.dispatchEvent(new CustomEvent(name, { detail, bubbles: true, composed: true }));
  }

  /** Asks the host, and lets the chart wait for its answer. */
  #ask<N extends OsGanttEventName>(name: N, question: Question<N>, asked: Asked): void {
    const { id, dropped, end } = asked;
    const done: GanttDone = this.#queue.wait(id, {
      ...(dropped && { dropped }),
      ...(end && { end }),
      answered: (ok, message, arrival) => {
        if (arrival === 'silence') this.#toast(this.#t.t('gantt.no_answer'), 'error');
        else if (message) this.#toast(message, ok ? 'info' : 'error');
        else if (!ok && !arrival) this.#say(this.#t.t('gantt.refused'));
        void this.#queue.add({}).then(() => {
          if (ok) this.#say(asked.said());
          if (id !== null) this.#hands?.goOn(id, ok);
        });
      },
    });
    this.#emit(name, { ...question, done } as unknown as OsGanttEventMap[N]);
  }

  #move(task: GanttTask, to: Move): void {
    this.#follow = task.id;
    this.#ask(
      'os-gantt-move',
      { id: task.id, ...to },
      {
        id: task.id,
        dropped: to,
        said: () => {
          const parent = this.#plan.parent(task.id);
          const siblings = this.#plan.children(parent);
          return this.#t.t('gantt.said.moved', {
            name: this.#nameOf(task.id),
            place: siblings.indexOf(task.id) + 1,
            count: siblings.length,
            inside: parent === null ? 'no' : 'yes',
            group: parent === null ? '' : this.#nameOf(parent),
          });
        },
      },
    );
  }

  /** A cell was typed into, and shows it, paler, until the answer. */
  #typed(id: string | null, column: GanttColumn, value: unknown): void {
    const chart = this.#chart;
    if (!chart) return;
    const { clock } = chart.settings;
    const task = id === null ? undefined : chart.task(id);
    const answer = typed(column, value, clock, task);
    if (!asksFor(column.key, answer)) return;
    if (id === null) {
      const name = String(answer ?? '');
      const question = { id: null, name, start: null, end: null };
      const shown = chart.adding(name);
      this.#ask('os-gantt-draw', question, { id, end: () => shown, said: () => this.#t.t('gantt.said.added') });
      return;
    }
    if (!task) return; // deleted meanwhile: there's nothing left to change
    const dropped = afterEdit(task, column.key, answer, clock);
    const shown = chart.preview(id, dropped);
    this.#ask(
      'os-gantt-edit',
      { id, key: column.key, value: answer },
      {
        id,
        dropped,
        end: () => shown,
        said: () => this.#t.t('gantt.said.edited', { name: this.#nameOf(id), column: column.label }),
      },
    );
  }

  // What the reader is told

  #nameOf(id: string): string {
    return this.#plan.task(id)?.name ?? '';
  }

  #placedText(id: string): string {
    const task = this.#plan.task(id);
    if (!task) return '';
    const { clock } = this.#settings();
    const span = spanText(task, clock, this.#t.locale) || this.#t.t('gantt.no_dates');
    return this.#t.t('gantt.said.placed', { name: task.name, span });
  }

  /** For a screen reader. The same words twice are said twice: the second time with a space more. */
  #say(text: string): void {
    this.#live.textContent = this.#live.textContent === text ? `${text}\u00a0` : text;
  }

  #toast(text: string, kind: ToastKind): void {
    this.#toasts.show(text, { kind, closeLabel: this.#t.t('ui.close') });
  }
}
