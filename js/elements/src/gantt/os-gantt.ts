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
import { leaveRoot } from '../leave-root';
import { NARROW_PX, Narrow } from '../narrow';
import { RowHeight } from '../row-height';
import { skipScrollMeasure } from '../scroll-measure';
import { parseTheme } from '../theme';
import { type ToastKind, Toasts } from '../toast';
import { watchTaps } from '../touch';
import { ganttSheets } from './assets';
import { Chart, type ChartSettings, defaultTooltip, type Split } from './chart';
import { aboutTasks, canEdit, tableColumns } from './columns';
import { afterEdit, asksFor, type Move, typed } from './edits';
import { Hands } from './hands';
import { momentMs, Plan, spanText } from './model';
import { type Accepted, type Batch, ChangeQueue, PATIENCE_MS, within } from './queue';
import type {
  GanttChanges,
  GanttColumn,
  GanttDone,
  GanttLink,
  GanttPeriod,
  GanttTask,
  GanttUnit,
  GanttWords,
  GanttZoom,
  OsGanttEventMap,
  OsGanttEventName,
} from './types';
import { parseZoom } from './zoom';

const ATTRIBUTES = [
  'unit',
  'time-zone',
  'locale',
  'theme',
  'read-only',
  'fixed-order',
  'show-critical',
  'today',
  'zoom',
] as const;
/** Properties a page may set before this script has run; they're set again once the element knows them. */
const PROPERTIES = [
  'tasks',
  'links',
  'periods',
  'columns',
  'words',
  'tooltip',
  'unit',
  'timeZone',
  'locale',
  'theme',
  'readOnly',
  'fixedOrder',
  'showCritical',
  'today',
  'zoom',
] as const;

const ROW = 36;

/** How long a scroll may take before the next one goes ahead. */
const SCROLL_MS = 1000;

/** What is asked: an event's detail without its `done`. */
type Question<N extends OsGanttEventName> = Omit<OsGanttEventMap[N], 'done'>;

interface Asked {
  /** The task that waits. */
  id: string | null;
  dropped?: Accepted;
  end?: (ok: boolean) => void | Promise<void>;
  /** What the live region says once it's done and drawn. */
  said: () => string;
  /** What everybody is to read of an answer without a message, as nothing else shows what came of it. */
  unseen?: (ok: boolean) => string | undefined;
}

/**
 * What of the settings is laid down in the widget. It seldom changes, so the widget is made anew then, with the same
 * rows folded and in view.
 */
function madeOf({ clock, translator, columns, words, readOnly, rowHeight, narrow }: ChartSettings): string {
  const made = columns.map(({ width: _, ...column }) => column); // another width is given to the widget there is
  return JSON.stringify([clock, translator.locale, made, words, readOnly, rowHeight, narrow]);
}

export class OsGantt extends HTMLElement {
  static readonly observedAttributes: readonly string[] = ATTRIBUTES;

  readonly #root: ShadowRoot;
  readonly #frame: HTMLElement;
  readonly #box: HTMLElement;
  readonly #live: HTMLElement;
  /** The marked periods for a screen reader, which can't see where a band runs: a list before the chart. */
  readonly #list: HTMLElement;
  /** What it was made of. */
  #listed = '';
  readonly #toasts: Toasts;
  readonly #plan = new Plan();
  readonly #queue: ChangeQueue;
  #chart: Chart | undefined;
  #hands: Hands | undefined;
  /** What the widget was made with: another one needs a new widget. */
  #made = '';
  /** Where the reader put the splitter: there it stays, whatever the widget is made anew for. */
  #split: Split | undefined;
  /** The groups the reader folded that aren't there now, or that the host keeps open. */
  readonly #folded = new Set<string>();
  #narrow: Narrow | undefined;
  #rowHeight: RowHeight | undefined;
  #columns: readonly GanttColumn[] | undefined;
  #words: GanttWords | undefined;
  #tasks: readonly GanttTask[] = [];
  #links: readonly GanttLink[] = [];
  #periods: readonly GanttPeriod[] = [];
  #tooltip: ((id: string) => string) | undefined;
  #t: Translator = createTranslator('en');
  #scrolled: Promise<unknown> = Promise.resolve();
  /** The dates in view that the host was told last; and whether it's about to be told. */
  #shown = '';
  #telling = false;
  /** The task whose row was just moved: the focus stays on it, and it's brought into view. */
  #follow: string | undefined;
  /** What was typed last, until its answer: a chart made anew meanwhile shows it, too. */
  #edited: { id: string; to: Accepted } | undefined;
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
    this.#list = this.ownerDocument.createElement('ul');
    this.#list.className = 'osg-periods';
    this.#list.hidden = true;
    this.#frame.append(this.#list, this.#box, this.#live);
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
    this.finishEditing();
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

  /** Periods marked behind the bars, such as a trade fair. Setting them is no change of the plan, and moves no bar. */
  get periods(): readonly GanttPeriod[] {
    return this.#periods;
  }

  set periods(value: readonly GanttPeriod[] | null | undefined) {
    this.#periods = value ?? [];
    void this.#queue.look();
  }

  /** The table's columns; without any: the name, the start, the duration and how much is done. */
  get columns(): readonly GanttColumn[] | undefined {
    return this.#columns;
  }

  set columns(value: readonly GanttColumn[] | null | undefined) {
    this.#columns = value ?? undefined;
    void this.#queue.look();
  }

  /** What the chart calls a task where it speaks of one, such as in its last row; without, a task. */
  get words(): GanttWords | undefined {
    return this.#words;
  }

  set words(value: GanttWords | null | undefined) {
    this.#words = value ?? undefined;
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

  /**
   * The order of the rows is the host's, as of a filtered or sorted plan: none can be moved, and no new one is typed
   * into the last row or drawn below it. Everything else can be changed as ever.
   */
  get fixedOrder(): boolean {
    return this.#flag('fixed-order');
  }

  set fixedOrder(value: boolean | null | undefined) {
    this.#reflect('fixed-order', value ? '' : null);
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

  /** The ids of the tasks that have a row now, from the top down: not of those in a folded group, nor of headings. */
  get rows(): string[] {
    return this.#chart?.rows() ?? [];
  }

  /** Those of them that the reader selected. */
  get selected(): string[] {
    return this.#chart?.selected() ?? [];
  }

  // Methods

  /**
   * Ends what is being typed and asks for it at once, as going elsewhere does. The chart does so by itself before its
   * columns change or it leaves the page; this is for a page that takes it away and hears its events no more by then.
   * Returns what to tell the reader, as the chart can't any more, if it's nothing that can be asked for.
   */
  finishEditing(): string | undefined {
    return this.#chart?.finishNow();
  }

  /**
   * Changes some tasks and links; the rest stays as it is. Call it before `detail.done`, so the bar goes straight to
   * where the server put it. What comes while the pointer is down or a bar waits is drawn afterwards, together.
   */
  apply(changed: GanttChanges): void {
    void this.#queue.add(changed);
  }

  /** Brings a task into view: one that isn't there yet, as it waits to be drawn, once it is. */
  scrollToTask(id: string): void {
    this.#scroll(async (chart) => {
      if (chart.record(id)) return chart.scrollTo(id);
      void this.#queue.add({}).then(() => {
        // Not if the reader went elsewhere meanwhile.
        if (this.#scrolled === asked && this.#chart?.record(id)) this.scrollToTask(id);
      });
    });
    const asked = this.#scrolled;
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

  /**
   * One after the other, and not while a change is being drawn or the pointer is down: a slow one never takes the
   * reader back from the next, and one that never ends holds up no other. They don't wait for a bar's answer.
   */
  #scroll(to: (chart: Chart) => Promise<void>): void {
    this.#scrolled = this.#scrolled.then(async () => {
      await this.#queue.calm();
      const chart = this.#chart;
      if (!chart) return;
      const going = to(chart).catch((error: unknown) => {
        // The widget may go in the middle of it, for another one or with the element: that is no fault.
        if (this.#chart === chart) reportError(error);
      });
      await within(SCROLL_MS, going);
    });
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
      words: this.#words,
      zoom: this.zoom,
      today: this.today,
      periods: this.#periods
        .filter(({ start, end }) => momentMs(end) > momentMs(start))
        .sort((a, b) => momentMs(a.start) - momentMs(b.start)),
      readOnly: this.readOnly,
      fixedOrder: this.fixedOrder,
      showCritical: this.showCritical,
      rowHeight: this.#rowHeight?.read() || ROW,
      narrow: this.#narrow?.narrow ?? false,
    };
  }

  async #apply(batch: Batch): Promise<void> {
    const diff = this.#plan.change(batch);
    if (!this.isConnected) return;
    const settings = this.#settings();
    this.#listPeriods(settings);
    const { zoom } = settings;
    const made = madeOf(settings);
    const chart = this.#chart;
    if (!chart || made !== this.#made) {
      this.#made = made;
      // What is being typed is asked for while its cell is still there (M12 spec §5.3).
      const left = await chart?.finish();
      if (!this.isConnected || this.#chart !== chart) return;
      await this.#make(settings, diff.fresh, left && (left.typed || !this.#has(left.column)));
      return;
    }
    if (zoom !== chart.settings.zoom) chart.zoom(settings);
    await chart.show(diff, settings);
    const gone = diff.removed.flatMap((id) => this.#deleting.get(id) ?? []);
    for (const id of diff.removed) this.#deleting.delete(id);
    if (gone.length > 0) this.#say(this.#about('said.deleted', { count: gone.length, name: gone[0] ?? '' }));
    const follow = this.#follow;
    this.#follow = undefined;
    if (follow !== undefined && chart.focus()?.id === follow) await chart.focusOn(follow, chart.focus()?.columnId);
  }

  /** `strays`: somebody was just typing, into the chart before this one. */
  async #make(settings: ChartSettings, fresh: boolean, strays = false): Promise<void> {
    const before = this.#chart;
    const folded = before?.collapsed();
    const focus = before?.focus();
    const place = fresh ? undefined : before?.place();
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
        typed: (id, column, value, text) => this.#typed(id, column, value, text),
        lost: (id, column, text) => this.#lose(id, column, text),
        moved: () => this.#tellShown(),
        split: this.#split,
        splits: (to) => {
          this.#split = to;
        },
        folded: this.#folded,
        resized: ({ key }, width) => this.#emit('os-gantt-resize', { key, width }),
      },
      folded,
    );
    this.#chart = chart;
    if (strays) chart.stray();
    const stays = chart.stays();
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
            said: () => (id === null ? this.#about('said.added') : this.#placedText(id)),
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
      menu: (detail) =>
        !this.dispatchEvent(
          new CustomEvent('os-gantt-menu', { detail, bubbles: true, composed: true, cancelable: true }),
        ),
      nothing: (task, why) => this.#say(this.#t.t(`gantt.said.${why}`, { name: task.name })),
    });
    const edited = this.#edited;
    if (edited && this.#queue.waits(edited.id)) await chart.preview(edited.id, edited.to);
    else await chart.commit();
    if (this.#chart !== chart) return;
    if (place) await chart.showAgain(place);
    // It may be out of the page again by now.
    if (focus && this.#chart === chart && stays()) await chart.focusOn(focus.id, focus.columnId);
  }

  #listPeriods({ periods, clock, translator: { t, locale } }: ChartSettings): void {
    // Whoever reads in it stays there, and a change of tasks doesn't wait for 200 periods to be worded again.
    const listed = JSON.stringify([locale, clock, periods.map(({ name, start, end }) => [name, start, end])]);
    if (this.#listed === listed) return;
    this.#listed = listed;
    const label = t('gantt.periods');
    const lines = periods.map(({ name, start, end }) =>
      t('gantt.period', { name, span: spanText({ start, end, milestone: false }, clock, locale) }),
    );
    this.#list.hidden = lines.length === 0;
    this.#list.setAttribute('aria-label', label);
    this.#list.replaceChildren(
      ...lines.map((line) => {
        const item = this.ownerDocument.createElement('li');
        item.textContent = line;
        return item;
      }),
    );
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
    const [chart, finishing] = [this.#chart, this.#hands?.destroy()];
    this.#hands = undefined;
    this.#chart = undefined;
    chart?.destroy(finishing, () => {
      if (!this.#chart) leaveRoot(this.#root); // none has come in its place
    });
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
        else if (!ok && !arrival) {
          const lost = asked.unseen?.(false);
          if (lost) this.#toast(lost, 'error');
          else this.#say(this.#t.t('gantt.refused'));
        }
        void this.#queue.add({}).then(() => {
          const unseen = ok && !message && asked.unseen?.(true);
          if (unseen) this.#toast(unseen, 'info');
          else if (ok) this.#say(asked.said());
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

  /** A cell was typed into, and shows it, paler, until the answer. Returns what the reader is told if nobody is asked. */
  #typed(id: string | null, column: GanttColumn, value: unknown, text: string): string | undefined {
    const chart = this.#chart;
    if (!chart) return undefined;
    const { clock } = chart.settings;
    // Its row may be about to go, as somebody deleted the task or the host shows it no longer: what was typed is asked for.
    const task = id === null ? undefined : (chart.task(id) ?? this.#plan.gone(id));
    const answer = typed(column, value, clock, task);
    if (!asksFor(column.key, answer)) return undefined;
    if (id === null) {
      const name = String(answer ?? '');
      const question = { id: null, name, start: null, end: null };
      const shown = chart.adding(name);
      this.#ask('os-gantt-draw', question, { id, end: () => shown, said: () => this.#about('said.added') });
      return undefined;
    }
    if (!task) return undefined;
    if (!canEdit(task, column)) return this.#lose(id, column, text); // locked meanwhile
    const dropped = afterEdit(task, column.key, answer, clock);
    const edited = { id, to: dropped };
    this.#edited = edited;
    const shown = this.isConnected ? chart.preview(id, dropped) : undefined;
    const said = () => {
      const name = this.#nameOf(id) || (dropped.name ?? task.name);
      return this.#t.t('gantt.said.edited', { name, column: column.label });
    };
    this.#ask(
      'os-gantt-edit',
      { id, key: column.key, value: answer },
      {
        id,
        dropped,
        end: () => {
          if (this.#edited === edited) this.#edited = undefined;
          return shown;
        },
        said,
        unseen: (ok) => {
          // A task that is gone after a yes was changed out of what the page shows: that is the page's to explain.
          if (this.#has(column) && (ok || this.#plan.task(id))) return undefined;
          return ok ? said() : this.#lost(id, column, text, task.name);
        },
      },
    );
    return undefined;
  }

  /** Tells the reader that what they typed isn't saved, in their own words: they see them no more. */
  #lose(id: string, column: GanttColumn, text: string): string {
    const lost = this.#lost(id, column, text);
    this.#toast(lost, 'error');
    return lost;
  }

  #lost(id: string, column: GanttColumn, text: string, name = this.#plan.gone(id)?.name ?? ''): string {
    if (text === '') return this.#t.t('gantt.refused'); // a cell was emptied
    const task = this.#plan.task(id);
    if (!task) return this.#t.t('gantt.lost', { name, text });
    if (!this.#has(column)) return this.#t.t('gantt.lost', { name: column.label, text });
    if (!canEdit(task, column)) return this.#t.t('gantt.lost.fixed', { text });
    return this.#t.t('gantt.lost.value', { text, column: column.label });
  }

  /** Whether the page wants this column, in the chart to come as in the one there is. */
  #has({ key }: GanttColumn): boolean {
    return tableColumns(this.#columns, this.#t).some((column) => column.key === key);
  }

  // What the reader is told

  #nameOf(id: string): string {
    return this.#plan.task(id)?.name ?? '';
  }

  #about(key: 'said.added' | 'said.deleted', params?: { count: number; name: string }): string {
    return aboutTasks(this.#t, this.#words, key, params);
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
