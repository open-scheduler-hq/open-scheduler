/**
 * `<os-calendar>`: one workspace's bookings on Bryntum Calendar Community, in a shadow DOM (M5 spec §11).
 *
 * Its views are Calendar's day, week, month, year and agenda (`view`; without it a week, or the agenda when the element
 * is under 600 px wide at its first render). The agenda shows a month (Decision 3). Weeks start as the locale says.
 *
 * `resources` (ids, comma-separated) and the toolbar's picker choose whose bookings show; without them all of the
 * workspace's do. A booking shows once, however many of them it has. With exactly one resource picked, its busy blocks
 * and other workspaces' bookings on it show too, read-only (Decision 4), so a borrower sees whether it's free, and so do
 * its closed hours, holidays and blocked periods, as behind its row on the timeline (`closed.ts`). While the
 * calendar shows the workspace's zone, a day type's booking is an all-day entry, and so is a half-day type's or any
 * other entry's that runs from midnight to midnight (Decision 5, `isAllDay`). An entry says whose it is before its name,
 * as the timeline's row does, unless the one resource picked says it: "Anna Schmidt: Vacation".
 *
 * Every change goes through the API, as on the timeline (spec §2.2): a drag or a resize waits for the server and keeps
 * the change only when it agrees, else the entry goes back with the message; drawing, or a double click on an empty spot,
 * opens the booking form, and so does a double click on a booking or Enter on it (Decision 6). The booking menu and
 * tooltip are the timeline's, with the plugins' items and lines. Bookings others make, change or remove show as they
 * happen (attribute `live`), and the entry the user drags or resizes keeps what they see until they're done.
 *
 * Our toolbar replaces Calendar's (Decision 2): Today, Back and Forward, the period's title, the view, the resource
 * picker and the Filter, then the plugins' buttons; `controls="off"` leaves them to the page. `os-view-change`,
 * `os-filter-change` and `os-resources-change` tell the page what the user changed.
 *
 * Bryntum's texts follow one locale per page (its `LocaleManager` is global, Decision 14); our own follow `locale`.
 */

import type { AssignmentModel, Calendar, EventModel, ResourceModel } from '@bryntum/calendar-community';
import CalendarWidget from '@bryntum/calendar-community/lib/Calendar/view/Calendar.js';
import { type MenuItemEntry, type Model, StringHelper } from '@bryntum/core-community';
// Bryntum's German texts (Calendar's, with the Scheduler's and Grid's they build on); English is built in.
import '@bryntum/calendar-community/lib/Calendar/localization/De.js';
import '@bryntum/calendar-community/lib/Calendar/localization/EnGb.js';
import type { AssignmentStore, EventStore, ProjectModelCommunity } from '@bryntum/scheduler-community';
import {
  type Booking,
  type BookingContext,
  type BookingRows,
  type BookingType,
  cleanFilter,
  compileFilter,
  createApiClient,
  type DialogOptions,
  defaultRegistry,
  type Failure,
  type Filter,
  type FilterEntry,
  filterFields,
  filterParts,
  type HandoverAction,
  isZone,
  type LoadKind,
  listMatcher,
  localProblem,
  openTypes,
  ProblemError,
  type RangeRow,
  type Registry,
  type SchedulerData,
  type SessionHost,
  type StatusAction,
  type Timeline,
  TimelineController,
  textFieldKeys,
  ViewSession,
  weekStartDay,
} from '@open-scheduler/core';
import { ensureIconFont } from '../assets';
import { barHtml, isInert, privateName } from '../bar';
import { applyBryntumLocale } from '../bryntum-locale';
import {
  CALENDAR_ATTRIBUTES,
  CALENDAR_VIEWS,
  type CalendarOptions,
  type CalendarView,
  readCalendarOptions,
} from '../calendar-options';
import { askComment } from '../comment';
import { Controls } from '../controls';
import { openDialog } from '../dialog';
import { emit, type OsCalendarEventMap } from '../events';
import { type FilterChoices, FilterPanel } from '../filter-panel';
import { drawnDraft } from '../form/open';
import { NARROW_PX } from '../narrow';
import { dayAsked, type HeaderSource } from '../options';
import { covers, isoDate, loadWindow, longestTitle, periodTitle, type Range, step, visibleRange } from '../range';
import { ResourcePicker } from '../resource-picker';
import { skipScrollMeasure } from '../scroll-measure';
import { allowedOf, dialogTexts, isHandover } from '../status';
import { type StoredEvent, storeEvent } from '../store';
import { parseTheme, showTheme } from '../theme';
import { Toolbar } from '../toolbar';
import { isTap, watchTaps } from '../touch'; // under it, without a `view`, the calendar starts as the agenda (§11.1)
import { bookingMenuEntries, keepMenuPoint, putMenuEntries } from '../views/booking-menu';
import { bookingTooltip, dayBased, recordWaiting, tipRecord } from '../views/booking-tooltip';
import { putRows, type RowStores, removeRows } from '../views/bryntum-rows';
import { FormSheet, type SheetHost } from '../views/form-sheet';
import { ViewMessages } from '../views/messages';
import { askDelete, mayMove, type QuestionsHost } from '../views/questions';
import { type PluginsHost, ViewPlugins } from '../views/view-plugins';
import { agendaTime } from './agenda';
import { isAllDay } from './all-day';
import { calendarSheets } from './assets';
import { dayRangesHtml, wholeDay } from './closed';

const RANGE_DEBOUNCE_MS = 200;
/** How often the clock is asked whether the day has changed. */
const CLOCK_MS = 60_000;
/** Live changes that ask for it load the calendar again, at most once a second (M3 spec §6.6). */
const RELOAD_EVERY_MS = 1000;
/** The id of our filter on the event store (spec §8.1, §11.1). */
const FILTER_ID = 'os-filter';
/** The rows there are before the first read. */
const NO_ROWS: Pick<Timeline, 'nodes' | 'resources'> = { nodes: [], resources: [] };

/** What Calendar's drag events hand us (the typings name more). */
interface DragInfo {
  eventRecord: EventModel;
  newStartDate: Date;
  newEndDate: Date;
}

/** Calendar's `drag.newName`: the name of an entry it's about to draw, before it's in a store. */
type DrawnName = (record: EventModel) => string;

/** A day of a view, as Calendar hands it to `dayCellRenderer` with the config of its element. */
interface DayCell {
  /** Its midnight. */
  date: Date;
  /** 0 (Sunday) to 6. */
  day: number;
  /** In the month: whether the day is drawn as non-working; what the renderer sets here holds. */
  isNonWorking: boolean;
}

interface DayConfig {
  className: Record<string, unknown>;
  title?: string | null;
  children: Record<string, unknown>;
}

/** What Calendar calls with each entry's config, for its features to add to. */
type EntryGenerated = (renderData: { eventRecord: EventModel }, config: Record<string, unknown>) => void;

/** What `beforeEventDelete` gives: `finalize(true)` takes the entries out of the store, `finalize(false)` keeps them. */
interface DeleteContext {
  finalize(removeRecords?: boolean): void;
}

/** Busy blocks, private blocks and other workspaces' bookings: never dragged, edited or offered a menu. */
function isInertRecord(record: Model | undefined): boolean {
  return isInert(record?.get('busy'), record?.get('kind'));
}

/** Busy blocks and other workspaces' bookings: they show only with one resource picked (Decision 4). */
function isBusyEntry(record: Model): boolean {
  return record.get('busy') === true || record.get('kind') === 'other';
}

export class OsCalendar extends HTMLElement {
  static readonly observedAttributes: readonly string[] = CALENDAR_ATTRIBUTES;

  readonly #root: ShadowRoot;
  readonly #container: HTMLDivElement;
  readonly #toolbar: Toolbar;
  readonly #controls: Controls;
  readonly #panel: FilterPanel;
  readonly #picker: ResourcePicker;
  readonly #plugins: ViewPlugins = new ViewPlugins(this.#pluginsHost());
  readonly #session: ViewSession = new ViewSession(this.#sessionHost(), { reloadEveryMs: RELOAD_EVERY_MS });
  readonly #sheet: FormSheet = new FormSheet(this.#sheetHost());
  readonly #messages: ViewMessages;
  #options: CalendarOptions | undefined;
  #getHeaders: HeaderSource | undefined;
  #controller: TimelineController | undefined;
  #calendar: Calendar | undefined;
  /** Ends the listeners that guard the views' late scroll (`#guardLateScroll`). */
  #lateScroll: AbortController | undefined;
  /** The view shown: the `view` attribute's until the user picks another. */
  #view: CalendarView = 'week';
  /** The window the stores hold, and the range Calendar shows (a month's six weeks). */
  #loaded: Range | undefined;
  #visible: Range | undefined;
  /** The window of the load on its way. `due`: a reload, or in the place of one, so it isn't let go (`#letGo`). */
  #loading: { window: Range; due: boolean } | undefined;
  #loadToken = 0;
  #rangeTimer: ReturnType<typeof setTimeout> | undefined;
  #scheduled = false;
  #rebuildClient = true;
  #warnedMissing = false;
  #warnedZone: string | undefined;
  /** Whether the user may book here, from the last load (M3 spec §3.8); until it says so, nothing is drawn. */
  #canBook = false;
  #filter: Filter = {};
  /** The workspace whose read the filter and the picked resources were last checked against. */
  #filterWorkspace: string | undefined;
  /** The resources whose bookings show (Decision 4); none: all of them. */
  #picked: string[] = [];
  /** When each resource is closed or blocked, from the last load; and the resource whose ranges the days show. */
  #ranges: Record<string, RangeRow[]> = {};
  #rangesOf: string | undefined;
  /** The hold on the entry the user drags or resizes, and its end. */
  #dragHold: (() => void) | undefined;
  #refilterPending = false;
  #repaintPending = false;
  #refilterQueued = false;
  /** `os-view-change`: its debounce, and the view the page last heard of (none before the first load). */
  #viewTimer: ReturnType<typeof setTimeout> | undefined;
  /** Asks each minute whether the day has changed, which only a drawing shows. */
  #clock: ReturnType<typeof setInterval> | undefined;
  #drawnDay = '';
  /** Today by the clock known when the calendar was made, where the page names no day; until the first read. */
  #openedOn: Date | undefined;
  #reportedView: string | undefined;
  #viewMoved = false;
  /**
   * Whether the page (its `view`) or the user picked the view: the workspace's `views.range` then no longer moves it;
   * and the range the element last followed.
   */
  #viewPicked = false;
  #rangeFollowed: string | null | undefined;

  constructor() {
    super();
    this.#root = this.attachShadow({ mode: 'open' });
    keepMenuPoint(this.#root); // menus from a held finger or the keyboard stay open (views/booking-menu.ts)
    watchTaps(this.#root); // a tap opens a booking, whatever the browser's click says (touch.ts)
    this.#root.adoptedStyleSheets = calendarSheets(parseTheme(this.getAttribute('theme')));
    this.#container = this.ownerDocument.createElement('div');
    this.#container.className = 'os-root';
    const frame = this.ownerDocument.createElement('div');
    frame.className = 'os-frame';
    frame.append(this.#container);
    this.#root.append(frame);
    this.#toolbar = new Toolbar(frame, this.#container);
    this.#controls = new Controls(
      this.#toolbar.controls,
      {
        today: () => this.#today(),
        back: () => this.#stepBy(-1),
        forward: () => this.#stepBy(1),
        view: (view) => {
          const known = CALENDAR_VIEWS.find((one) => one === view);
          if (known) {
            this.#viewPicked = true;
            this.#pickView(known);
          }
        },
        toggleFilter: (anchor) => this.#panel.toggle(anchor, this.#filter, this.#filterChoices()),
        toggleResources: (anchor) => this.#picker.toggle(anchor, this.#picked, this.#controller?.timeline ?? NO_ROWS),
      },
      this.#words,
      { navigation: true, views: CALENDAR_VIEWS, grouping: false, resources: true },
    );
    this.#panel = new FilterPanel((filter) => this.#userFilter(filter), this.#words);
    this.#picker = new ResourcePicker((resources) => this.#userResources(resources), this.#words);
    this.#messages = new ViewMessages(this, this.#root, (type) => this.#plugins.wordsFor(type));
  }

  /** What the session needs of the calendar (M5 spec §2.2). */
  #sessionHost(): SessionHost {
    const view = this;
    return {
      get controller() {
        return view.#controller;
      },
      load: (kind) => this.#loadFor(kind),
      put: (rows) => this.#putRows(rows),
      remove: (id) => this.#removeBooking(id),
      offline: (on) => this.#messages.offline(on),
      refused: (failure, type) => this.#reject(failure, type),
      saved: (detail) => emit(this, 'os-booking-saved', detail),
      deleted: (id) => emit(this, 'os-booking-deleted', { id }),
      warned: (warnings, type) => this.#messages.warned(warnings, type),
      failed: (problem) => this.#messages.failed(problem),
      streamed: () => emit(this, 'os-live-change', {}),
      settled: () => this.#refilterIfPending(),
    };
  }

  /** What the plugins need of the calendar. */
  #pluginsHost(): PluginsHost {
    const view = this;
    return {
      get controller() {
        return view.#controller;
      },
      get options() {
        return view.#options;
      },
      get visible() {
        return view.#visible;
      },
      toast: (message, kind) => this.#messages.toast(message, kind),
      dialog: (options) => this.dialog(options),
      reload: () => this.reload(),
      actionFailed: () => this.#messages.actionFailed(),
      textsChanged: () => {
        this.#retext();
        this.#repaintEntries();
      },
    };
  }

  /** What the form's sheet needs of the calendar. */
  #sheetHost(): SheetHost {
    const view = this;
    return {
      element: this,
      get root() {
        return view.#root;
      },
      get controller() {
        return view.#controller;
      },
      get locale() {
        return view.#plugins.translator.locale;
      },
      get theme() {
        return parseTheme(view.getAttribute('theme')); // a theme change reads no options (attributeChangedCallback)
      },
      get registry() {
        return view.#plugins.registry;
      },
      get session() {
        return view.#session;
      },
      put: (booking) => this.#applyBooking(booking),
      remove: (id) => this.#removeBooking(id),
      warned: (warnings, type) => this.#messages.warned(warnings, type),
      reload: () => this.reload(),
    };
  }

  /** Extra request headers, e.g. `() => ({ Authorization: 'Bearer …' })`. Never put tokens in attributes. */
  get getHeaders(): HeaderSource | undefined {
    return this.#getHeaders;
  }

  set getHeaders(value: HeaderSource | undefined) {
    this.#getHeaders = value;
    this.#rebuildClient = true;
    this.#schedule();
  }

  /** The UI registry whose contributions the calendar shows (M4 spec §10.3); `defaultRegistry` unless set. */
  get registry(): Registry {
    return this.#plugins.registry;
  }

  set registry(value: Registry | null | undefined) {
    this.#plugins.setRegistry(value ?? defaultRegistry, this.isConnected);
  }

  /**
   * The filter (M5 spec §8.1): what a page sets applies at once, cleaned of what isn't a filter; the user's changes come
   * as `os-filter-change`. Reading gives a copy.
   */
  get filter(): Filter {
    return structuredClone(this.#filter) as Filter;
  }

  set filter(value: unknown) {
    this.#filter = cleanFilter(value);
    this.#panel.sync(this.#filter);
    this.#applyFilter();
    this.#renderControls();
  }

  /** Opens a modal dialog in the element (M4 spec §10.3): answers the id of the action that closed it, or null. */
  dialog(options: DialogOptions): Promise<string | null> {
    return openDialog(this.#root, options);
  }

  connectedCallback(): void {
    ensureIconFont(this.ownerDocument);
    skipScrollMeasure(this.ownerDocument);
    this.ownerDocument.addEventListener('visibilitychange', this.#onVisibility);
    this.#plugins.connect();
    this.#upgrade('registry');
    this.#upgrade('getHeaders');
    this.#upgrade('filter');
    this.#schedule();
  }

  disconnectedCallback(): void {
    this.ownerDocument.removeEventListener('visibilitychange', this.#onVisibility);
    this.#plugins.disconnect();
    // A dialog off the page would never answer: it closes, answering null, and what waited for it goes on.
    for (const dialog of this.#root.querySelectorAll('dialog')) dialog.close();
    this.#toolbar.render([], this.#t('ui.toolbar'), this.#t('ui.toolbar.more'));
    this.#loadToken++;
    this.#loading = undefined;
    this.#session.stopLive();
    clearTimeout(this.#rangeTimer);
    clearTimeout(this.#viewTimer);
    clearInterval(this.#clock);
    this.#reportedView = undefined;
    this.#viewMoved = false;
    this.#panel.close();
    this.#picker.close();
    this.#messages.clear();
    this.#releaseDrag();
    this.#sheet.close();
    this.#lateScroll?.abort();
    this.#lateScroll = undefined;
    this.#calendar?.destroy();
    this.#calendar = undefined;
    this.#loaded = undefined;
    this.#visible = undefined;
    this.#options = undefined;
    this.#session.reset();
    this.#rebuildClient = true;
  }

  attributeChangedCallback(name: string, oldValue: string | null, newValue: string | null): void {
    if (oldValue === newValue) return;
    if (name === 'theme') {
      // A repaint, nothing to load (M5 spec §16.3).
      const theme = parseTheme(newValue);
      showTheme(this.#root, calendarSheets(theme), theme);
      return;
    }
    if (['api-base', 'workspace', 'credentials', 'time-zone'].includes(name)) this.#rebuildClient = true;
    this.#schedule();
  }

  /** Loads the calendar again, e.g. after the host changed bookings through the API. */
  async reload(): Promise<void> {
    await this.#session.requestLoad('reload');
  }

  /**
   * Opens the element's own form for a booking it shows, as a double click does but without `os-open-booking`: for a
   * page that opens some of its bookings itself. A booking it doesn't show, or a form open already: nothing happens.
   */
  openBooking(id: string): void {
    if (this.#controller?.known(id)) this.#sheet.openOwn(id);
  }

  /** A property a page set before the element was defined hides its accessor: it goes through the accessor now. */
  #upgrade(name: 'registry' | 'getHeaders' | 'filter'): void {
    if (!Object.hasOwn(this, name)) return;
    const own = this as unknown as Record<string, unknown>;
    const value = own[name];
    delete own[name];
    own[name] = value;
  }

  /** Several attribute changes in one task apply together. */
  #schedule(): void {
    if (this.#scheduled) return;
    this.#scheduled = true;
    queueMicrotask(() => {
      this.#scheduled = false;
      if (this.isConnected) void this.#apply();
    });
  }

  async #apply(): Promise<void> {
    const read = readCalendarOptions((name) => this.getAttribute(name), new Date(), this.#controller?.workspaceZone);
    if ('missing' in read) {
      if (!this.#warnedMissing) console.warn(`<os-calendar> needs the ${read.missing.join(' and ')} attribute.`);
      this.#warnedMissing = true;
      return;
    }
    const options = read.options;
    const before = this.#options;
    this.#options = options;
    this.#checkZone(options.timeZone);
    if (before?.locale !== options.locale) {
      this.#applyLocale(options.locale);
      if (before) this.#loaded = undefined; // holiday names come in the page's language: load them again
    }
    if (this.#rebuildClient || !this.#controller) {
      this.#rebuildClient = false;
      this.#session.stopLive();
      const client = createApiClient({
        baseUrl: options.apiBase,
        credentials: options.credentials,
        ...(this.#getHeaders ? { getHeaders: this.#getHeaders } : {}),
      });
      this.#controller = new TimelineController({
        client,
        workspaceId: options.workspaceId,
        timeZone: options.timeZone,
      });
      this.#loaded = undefined;
      void this.#plugins.load(options.locale);
    } else if (before?.locale !== options.locale) {
      void this.#plugins.load(options.locale);
    }
    if (options.live) this.#startLive();
    else this.#session.stopLive();
    // `resources` picks when it changes (or at first); the user's picks stay otherwise.
    if (before === undefined || before.resources.join(',') !== options.resources.join(',')) {
      this.#picked = [...options.resources];
      this.#picker.sync(this.#picked);
      this.#applyFilter();
    }
    // `view` and `date` move the calendar, unless they name what it shows already: a page that copies os-view-change
    // into them keeps the user where they are.
    const calendar = this.#calendar;
    const wanted = options.view ?? (calendar ? this.#view : this.#firstView());
    const shown =
      calendar !== undefined &&
      wanted === this.#view &&
      isoDate(this.#shownDate() ?? options.date) === isoDate(options.date);
    const moved = (before === undefined || before.view !== options.view || dayAsked(before, options)) && !shown;
    if (!calendar) {
      this.#view = wanted;
      this.#calendar = this.#createCalendar(wanted, options.date);
      this.#openedOn = options.dateGiven ? undefined : options.date;
    } else if (moved) {
      this.#go(wanted, options.date);
    } else if (before && before.locale !== options.locale) {
      (calendar as unknown as { weekStartDay: number }).weekStartDay = this.#weekStart();
    }
    this.#toolbar.showControls(options.controls);
    if (!options.controls) {
      this.#panel.close();
      this.#picker.close();
    }
    this.#renderControls();
    await this.#session.requestLoad(this.#loaded === undefined ? 'reload' : 'range');
  }

  /** Without a `view`: a week, or the agenda in a narrow element (spec §11.1). */
  #firstView(): CalendarView {
    const width = this.getBoundingClientRect().width;
    return width > 0 && width < NARROW_PX ? 'agenda' : 'week';
  }

  /** `#t` as a function to hand on. */
  #words = (code: string, params?: Record<string, unknown>): string => this.#t(code, params);

  #t(code: string, params?: Record<string, unknown>): string {
    return this.#plugins.t(code, params);
  }

  /** An unknown zone shows the workspace's (M2 spec §10.2); a host developer gets told once. */
  #checkZone(zone: string | null): void {
    if (zone === null || zone.toLowerCase() === 'local' || isZone(zone) || this.#warnedZone === zone) return;
    this.#warnedZone = zone;
    console.warn(`<os-calendar> doesn't know the time zone "${zone}"; it shows the workspace's.`);
  }

  #applyLocale(locale: string): void {
    this.#plugins.syncTranslator(locale);
    applyBryntumLocale(locale);
    this.#retext();
  }

  /** Our texts on screen, again in the translator's words: the toolbar, the popovers, the blocks' names. */
  #retext(): void {
    this.#messages.retext();
    this.#renderToolbar();
    this.#offerChoices(true);
    this.#renderControls();
    this.#calendar?.eventStore.forEach((record: Model) => {
      if (record.get('busy') === true) record.set('name', this.#t('ui.busy'));
      else if (record.get('kind') === 'private') record.set('name', privateName(record.get('label'), this.#words));
    });
  }

  /** The day the calendar is on. */
  #shownDate(): Date | undefined {
    const date = this.#calendar?.date;
    return date instanceof Date ? date : undefined;
  }

  /** The tag's first day of the week (M5 spec §15.2), whatever Bryntum's locale says. */
  #weekStart(): number {
    return weekStartDay(this.#options?.locale ?? 'en');
  }

  // --- The calendar ------------------------------------------------------------------------------------------

  #createCalendar(view: CalendarView, date: Date): Calendar {
    const calendar = new CalendarWidget({
      appendTo: this.#container,
      rootElement: this.#root,
      height: '100%',
      // Bryntum's CSS check would load Font Awesome and its CSS from CDNs; everything is bundled instead.
      detectCSSCompatibilityIssues: false,
      date,
      mode: view,
      // Our toolbar takes the place of Calendar's (Decision 2); the sidebar's resource filter is paid.
      tbar: null,
      sidebar: false,
      weekStartDay: this.#weekStart(),
      // The agenda shows a month (Decision 3; Bryntum's default is a year), without its own menu of ranges, which would
      // leave our toolbar stepping by months through a year.
      modes: {
        agenda: { range: 'month', listRangeMenu: null, eventTimeRenderer: this.#agendaTime },
        day: { dayCellRenderer: this.#dayColumn },
        week: { dayCellRenderer: this.#dayColumn },
        month: { dayCellRenderer: this.#monthDay },
      },
      // An entry says what the timeline's bar says: the name (a plugin's for the booking, else the type's), a repeat
      // marker, and the plugins' line (M4 spec §10.2). A DomConfig, since Calendar would encode a string whose record's
      // name holds no HTML.
      modeDefaults: {
        isToday: (day: Date) => isoDate(day) === isoDate(this.#now()),
        eventRenderer: ({ eventRecord }: { eventRecord: EventModel }) => ({
          class: 'os-entry',
          html: this.#entryHtml(eventRecord),
        }),
      },
      // A filter applies to entries that arrive later too (off by default in Bryntum).
      eventStore: { reapplyFilterOnAdd: true, reapplyFilterOnUpdate: true },
      features: {
        // Bookings open in <os-booking-form> instead (M5 spec §6).
        eventEdit: false,
        eventMenu: {
          items: { editEvent: false, deleteEvent: false, duplicate: false },
          processItems: this.#processMenu,
        },
        // On hover, as on the timeline (Calendar's default is a click), and saying what the timeline's says: our lines
        // are the content, under no title of Calendar's. The tip's Edit and Delete tools go: Delete would take the entry
        // out of the store without asking the server (docs/bryntum.md).
        eventTooltip: {
          showOn: 'hover',
          renderer: ({ eventRecord }: { eventRecord: EventModel }) => this.#tooltip(eventRecord),
          titleRenderer: () => '',
          tooltip: { tools: { edit: false, delete: false } },
        },
        scheduleMenu: false,
        drag: { creatable: false }, // until a load says the user may book here
      },
    } as unknown as ConstructorParameters<typeof CalendarWidget>[0]);
    // What it takes for now: the day and week views mark today and draw the line of the time by it.
    Object.defineProperty(calendar, 'dateTimeNow', { configurable: true, get: () => this.#now() });
    this.#drawnDay = isoDate(this.#now());
    clearInterval(this.#clock);
    this.#clock = setInterval(this.#dayPassed, CLOCK_MS);
    // Attached here rather than in the config: the typings describe some payloads more loosely than Calendar sends them.
    calendar.on({
      beforeDragMove: this.#onDragStart,
      beforeDragResize: this.#onDragStart,
      beforeDragMoveEnd: this.#onMoveEnd,
      beforeDragResizeEnd: this.#onDragEnd,
      beforeDragCreateEnd: this.#onDrawn,
      beforeAutoCreate: this.#onAutoCreate,
      eventDblClick: ({ eventRecord }: { eventRecord: EventModel }) => this.#openBooking(eventRecord),
      // A tap opens it too: a touch screen sends no double click (M5 spec §16.2).
      eventClick: ({ eventRecord, domEvent }: { eventRecord: EventModel; domEvent: Event }) => {
        if (isTap(domEvent)) this.#openBooking(eventRecord);
        else this.#clicked(eventRecord);
      },
      eventKeyDown: this.#onEntryKey,
      // Delete and Backspace on an entry (Scheduler's EventNavigation, which Calendar has): the server decides.
      beforeEventDelete: this.#onDelete,
      dateRangeChange: this.#onRange,
      activeItemChange: this.#onMode,
    });
    // What shows depends on the entries' resources: a change to them applies the filter again.
    calendar.eventStore.on('change', this.#refilterSoon);
    calendar.assignmentStore.on('change', this.#refilterSoon);
    this.#guardLateScroll(calendar);
    this.#labelEntries(calendar);
    return calendar;
  }

  /** An entry's label (`Vacation,Monday 14th December …`) starts with what the entry says, not with its record's name. */
  #labelEntries(calendar: Calendar): void {
    const chained = calendar as unknown as { onEventDataGenerated?: EntryGenerated };
    const generated = chained.onEventDataGenerated;
    chained.onEventDataGenerated = (renderData, config) => {
      generated?.call(calendar, renderData, config);
      const { eventRecord } = renderData;
      const [label, name] = [config['aria-label'], `${eventRecord.name},`];
      if (typeof label !== 'string' || !label.startsWith(name)) return;
      config['aria-label'] = `${this.#entryName(eventRecord)},${label.slice(name.length)}`;
    };
  }

  /**
   * A day or week view scrolls to 7 AM once, at its first layout. When it can't scroll that far, Bryntum waits up to
   * 2.5 s for the bookings and the all-day row, then scrolls as far as it can (docs/bryntum.md): under a pointer that's
   * already pressing, that moves the entry being dragged. So a view the user has pressed, scrolled, touched or typed in
   * stays where it is; the first layout's own scroll is unchanged.
   */
  #guardLateScroll(calendar: Calendar): void {
    this.#lateScroll?.abort();
    const listening = new AbortController();
    this.#lateScroll = listening;
    const activeView = () => (calendar as unknown as { activeView?: object }).activeView;
    const touched = new WeakSet<object>();
    const guarded = new WeakSet<object>();
    const mark = () => {
      const view = activeView();
      if (view) touched.add(view);
    };
    for (const type of ['pointerdown', 'wheel', 'touchstart', 'keydown']) {
      this.#container.addEventListener(type, mark, { capture: true, passive: true, signal: listening.signal });
    }
    const guard = () => {
      const view = activeView() as { doScrollToVisibleStartTime?: (position: number) => void } | undefined;
      const late = view?.doScrollToVisibleStartTime;
      if (!view || typeof late !== 'function' || guarded.has(view)) return;
      guarded.add(view);
      view.doScrollToVisibleStartTime = function (this: object, position: number) {
        if (!touched.has(this)) late.call(this, position);
      };
    };
    guard();
    calendar.on({ activeItemChange: guard });
  }

  #stores(): RowStores | undefined {
    const calendar = this.#calendar;
    if (!calendar) return undefined;
    // Calendar's stores are subclasses of Scheduler's (docs/bryntum.md).
    return {
      eventStore: calendar.eventStore as unknown as EventStore,
      assignmentStore: calendar.assignmentStore as unknown as AssignmentStore,
      project: calendar.project as unknown as ProjectModelCommunity,
      decorate: this.#decorate,
    };
  }

  /** The ranges of the one resource picked, as its busy blocks (Decision 4); undefined with none or several. */
  #pickedRanges(): readonly RangeRow[] | undefined {
    const [picked, ...more] = this.#picked;
    return picked === undefined || more.length > 0 ? undefined : (this.#ranges[picked] ?? []);
  }

  /** The time beside an entry in the agenda, under one of its days (agenda.ts). */
  #agendaTime = (record: EventModel, day: Date): string => {
    const type = record.get('busy') || record.get('kind') ? undefined : this.#typeOf(record.get('bookingTypeId'));
    return agendaTime(
      {
        start: record.startDate as Date,
        end: record.endDate as Date,
        halves: type?.granularity === 'half_day' && this.#showsWorkspaceZone(),
      },
      day,
      { t: this.#words, locale: this.#plugins.translator.locale },
    );
  };

  /** A day's column: the picked resource's ranges, instead of Calendar's weekend, under the entries. */
  #dayColumn = ({ date }: DayCell, config: DayConfig): DayConfig => {
    const ranges = this.#pickedRanges();
    if (!ranges) return config;
    config.className['b-non-working-day'] = false;
    config.children = {
      ranges: { className: 'os-ranges', html: dayRangesHtml(ranges, date) },
      ...config.children,
    };
    return config;
  };

  /** A month's day: drawn as non-working when the picked resource is closed all day, not on every weekend. */
  #monthDay = (cell: DayCell, config: DayConfig): void => {
    const ranges = this.#pickedRanges();
    if (!ranges) return;
    const { closed, blocked, names } = wholeDay(ranges, cell.date);
    cell.isNonWorking = closed;
    config.className['os-blocked-day'] = blocked;
    if (names.length > 0) config.title = names.join(', ');
  };

  /** The resources of an entry, as the resources' order has them; '' when the one resource picked says it. */
  #whose(record: EventModel): string {
    if (this.#picked.length === 1 || record.isCreating) return '';
    const resources = [...(record.resources as unknown as ResourceModel[])];
    if (resources.length > 1) {
      const places = new Map((this.#controller?.timeline?.resources ?? []).map(({ id }, index) => [id, index]));
      const place = (resource: Model) => places.get(String(resource.id)) ?? places.size;
      resources.sort((a, b) => place(a) - place(b));
    }
    return resources.map(({ name }) => name).join(', ');
  }

  /** What an entry is called: its name (a plugin's for the booking, else the type's), after whose it is. */
  #entryName(record: EventModel): string {
    const name = this.#plugins.barName(() => this.#bookingContext(record)) || (record.name ?? '');
    const whose = this.#whose(record);
    return whose ? `${whose}: ${name}` : name;
  }

  /** What an entry says: what it's called, a repeat marker and the plugins' line. */
  #entryHtml(record: EventModel): string {
    return barHtml(
      this.#entryName(record),
      record.get('seriesId'),
      StringHelper.encodeHtml,
      this.#plugins.barLine(() => this.#bookingContext(record)),
    );
  }

  /** Whole days are all-day entries while the calendar shows the workspace's zone (Decision 5, `isAllDay`). */
  #decorate = (event: StoredEvent): StoredEvent => {
    const type = event.busy || event.kind ? undefined : this.#typeOf(event.bookingTypeId);
    const { startDate, endDate } = event;
    const allDay =
      startDate instanceof Date &&
      endDate instanceof Date &&
      isAllDay(type?.granularity, startDate, endDate, this.#showsWorkspaceZone());
    return { ...event, allDay } as StoredEvent;
  };

  #typeOf(typeId: unknown): BookingType | undefined {
    return this.#controller?.bookingTypes.find((type) => type.id === typeId);
  }

  /** Whether the calendar shows the workspace's zone, whose days day-based types are made of. */
  #showsWorkspaceZone(): boolean {
    const controller = this.#controller;
    return controller?.workspaceZone !== undefined && controller.zone === controller.workspaceZone;
  }

  /**
   * Busy blocks, private blocks and other workspaces' bookings get no menu. A booking's menu (the views' shared one,
   * M5 spec §2.2) offers what its status allows and the user may do, Delete among them, then the plugins' items.
   */
  #processMenu = ({ eventRecord, items }: { eventRecord: EventModel; items: Record<string, MenuItemEntry> }) => {
    const id = String(eventRecord.id);
    const entries = bookingMenuEntries(
      {
        status: eventRecord.get('status'),
        allowed: eventRecord.get('allowed'),
        inert: isInertRecord(eventRecord),
        creating: Boolean(eventRecord.isCreating),
        waiting: recordWaiting(eventRecord, (typeId) => this.#typeOf(typeId), this.#words),
        start: eventRecord.startDate as Date,
      },
      (code) => this.#t(code),
      {
        edit: () => this.#openBooking(eventRecord),
        status: (action) => void this.#changeStatus(action, id),
        ...(this.#options?.deletable ? { remove: () => void this.#remove(id) } : {}),
        plugins: this.#plugins.menuItems(() => this.#bookingContext(eventRecord)),
      },
    );
    if (!entries) return false;
    putMenuEntries(items, entries);
    return true;
  };

  /** The entries again, e.g. with a plugin's lines; after an edit on its way, which a repaint would disturb. */
  #repaintEntries(): void {
    if (!this.#calendar || this.#repaintPending) return;
    // Every view drawn so far: one that isn't on screen would keep its old picture, and Bryntum draws it once it is
    // shown. The days' heads over a week, with the entries of whole days, are a view of their own.
    type Drawn = { refresh?: () => void; allDayEvents?: Drawn };
    const repaint = () => {
      for (const view of (this.#calendar?.views ?? []) as unknown as Drawn[]) {
        view.refresh?.();
        view.allDayEvents?.refresh?.();
      }
    };
    if (!this.#session.busy) {
      repaint();
      return;
    }
    this.#repaintPending = true;
    void this.#session.whenIdle().then(() => {
      this.#repaintPending = false;
      repaint();
    });
  }

  /** An entry's tooltip (the views' shared one, M5 spec §2.2). */
  #tooltip(record: EventModel): string {
    return bookingTooltip(tipRecord(record), {
      whose: this.#whose(record),
      t: this.#words,
      locale: this.#plugins.translator.locale,
      encode: StringHelper.encodeHtml,
      typeOf: (typeId) => this.#typeOf(typeId),
      dayBased: (typeId) => dayBased(this.#typeOf(typeId)?.granularity, this.#showsWorkspaceZone()),
      pluginLines: () => this.#plugins.tooltipLines(() => this.#bookingContext(record)),
    });
  }

  /** What a contribution about a booking gets; none for an entry that isn't one of the workspace's bookings. */
  #bookingContext(record: EventModel): BookingContext | undefined {
    if (isInertRecord(record) || record.isCreating) return undefined;
    return this.#plugins.bookingContext(String(record.id), record.get('allowed'));
  }

  #renderToolbar(): void {
    this.#toolbar.render(this.#plugins.toolbarItems(), this.#t('ui.toolbar'), this.#t('ui.toolbar.more'));
  }

  // --- Loading -------------------------------------------------------------------------------------------------

  #onRange = ({ new: range }: { new: { startDate: Date; endDate: Date } }): void => {
    this.#visible = { start: range.startDate, end: range.endDate };
    this.#renderControls();
    this.#viewSoon();
    clearTimeout(this.#rangeTimer);
    this.#rangeTimer = setTimeout(() => {
      this.#renderToolbar(); // `visible` may depend on the range
      void this.#session.requestLoad('range');
    }, RANGE_DEBOUNCE_MS);
  };

  /** Calendar changed its mode by itself (e.g. a day's number in the month opens the day). */
  #onMode = (): void => {
    const mode = CALENDAR_VIEWS.find((one) => one === this.#calendar?.mode);
    if (!mode || mode === this.#view) return;
    this.#view = mode;
    this.#viewMoved = true;
    this.#renderControls();
    this.#viewSoon();
  };

  /** The session's load: `range` only when Calendar's range left the loaded window; `reload` always. */
  async #loadFor(kind: LoadKind): Promise<boolean> {
    if (kind === 'reload') this.#plugins.retry();
    const visible = this.#visible ?? this.#calendarRange();
    if (!this.#options || !visible) return false;
    this.#visible = visible;
    if (kind === 'range' && covers(this.#loaded, visible) && this.#letGo(visible)) {
      this.#messages.back();
      return true;
    }
    const loading = { window: loadWindow(this.#view, visible), due: kind === 'reload' || this.#loading?.due === true };
    this.#loading = loading;
    try {
      return await this.#load(loading.window, visible);
    } finally {
      if (this.#loading === loading) this.#loading = undefined;
    }
  }

  /** The range Calendar shows now, before it told us. */
  #calendarRange(): Range | undefined {
    const view = (this.#calendar as unknown as { activeView?: { startDate?: Date; endDate?: Date } })?.activeView;
    return view?.startDate && view.endDate ? { start: view.startDate, end: view.endDate } : undefined;
  }

  /**
   * The reader is back at what the view has. A read on its way for other days is let go: its answer would take the
   * place of what's shown, and its failure be told of it. False when it stands for one that is due wherever the reader
   * is.
   */
  #letGo(visible: Range): boolean {
    const stray = this.#loading;
    if (!stray || covers(stray.window, visible)) return true;
    if (stray.due) return false;
    this.#loading = undefined;
    this.#loadToken++;
    this.#controller?.dropLoad();
    return true;
  }

  /**
   * Whether the stores hold the window now, read for the days `visible` in it: false when the load failed, or a newer
   * load or a teardown won.
   */
  async #load(window: Range, visible: Range): Promise<boolean> {
    const controller = this.#controller;
    const calendar = this.#calendar;
    if (!controller || !calendar) return false;
    const token = ++this.#loadToken;
    try {
      const data = await controller.load(window.start, window.end, {
        locale: this.#options?.locale ?? 'en',
        groupBy: 'none',
      });
      if (token !== this.#loadToken || this.#calendar !== calendar) return false;
      this.#plugins.workspaceActions = data.actions;
      this.#canBook = data.actions.includes('book');
      const drag = calendar.features.drag as unknown as { creatable: boolean; newName?: DrawnName | null } | undefined;
      if (drag) {
        drag.creatable = this.#canBook;
        // Without a type to name it by, a drawn entry keeps Bryntum's "New event".
        drag.newName = this.#drawnType() ? this.#nameDrawn : null;
      }
      this.#ranges = data.ranges;
      this.#rangesOf = undefined; // drawn again below, with the filter
      const project = calendar.project as unknown as ProjectModelCommunity;
      await project.loadInlineData(this.#storeData(data));
      this.#loaded = window;
      this.#plugins.syncTranslator(this.#plugins.translator.locale);
      this.#startLive();
      this.#renderToolbar();
      const read = controller.timeline;
      if (read) this.#keepKnown(read);
      this.#offerChoices(); // opened before the read
      this.#applyFilter();
      if (read) this.#followRange(read.workspace.views?.range ?? null);
      this.#followDay();
      this.#renderControls();
      this.#viewSoon();
      this.#messages.loaded();
      return true;
    } catch (error) {
      if (token !== this.#loadToken) return false;
      if (!(error instanceof ProblemError)) console.error(error);
      const problem = error instanceof ProblemError ? error.problem : localProblem('unknown', 0);
      // By the days shown: the window has more around them, which the view may never have had.
      this.#messages.failed(problem, !covers(this.#loaded, visible));
      return false;
    }
  }

  /** What the stores load: the resources, flat, and every entry with its own resources. */
  #storeData(data: SchedulerData) {
    const perEvent = new Map<string, SchedulerData['assignments']>();
    for (const assignment of data.assignments) {
      const own = perEvent.get(assignment.eventId);
      if (own) own.push(assignment);
      else perEvent.set(assignment.eventId, [assignment]);
    }
    const events = data.events.map((event) =>
      this.#decorate(storeEvent(event, perEvent.get(event.id) ?? [], this.#words)),
    );
    const read = this.#controller?.timeline;
    const resources = (read?.resources ?? []).map((resource) => ({ id: resource.id, name: resource.name }));
    return { resources, events, assignments: data.assignments };
  }

  // --- Views and navigation (Decision 2) -----------------------------------------------------------------------

  /** Shows `view` at `date`. */
  #go(view: CalendarView, date: Date): void {
    const calendar = this.#calendar;
    if (!calendar) return;
    this.#view = view;
    if (calendar.mode !== view) calendar.mode = view;
    calendar.date = date;
    this.#viewMoved = true;
    this.#renderControls();
    this.#viewSoon();
  }

  /** Today's mark moves on at the display zone's midnight; not under an entry that is dragged, but a minute later. */
  #dayPassed = (): void => {
    const day = isoDate(this.#now());
    if (day === this.#drawnDay || this.#dragHold) return;
    this.#drawnDay = day;
    this.#repaintEntries();
  };

  /** Now, on the clock of the display zone: Bryntum's calendar only knows the browser's. */
  #now(): Date {
    return this.#controller?.toDisplay(new Date()) ?? new Date();
  }

  #today(): void {
    const now = this.#now();
    this.#go(this.#view, new Date(now.getFullYear(), now.getMonth(), now.getDate()));
  }

  /** Back (-1) and Forward (1): the period before or after the one shown. */
  #stepBy(count: number): void {
    const date = this.#shownDate();
    if (!date) return;
    this.#go(this.#view, step(this.#view, date, count, this.#weekStart()).start);
  }

  /** Another view, of the day the calendar is on. */
  /**
   * The workspace's `views.range` (day, week, month or year) as the view, unless the page or the user picked one; a
   * read that brings the same range changes nothing. The move reads its window once more when it needs to.
   */
  #followRange(range: string | null): void {
    if (range === this.#rangeFollowed) return;
    this.#rangeFollowed = range;
    // A narrow element's agenda stays: the workspace's range is for wide ones.
    if (this.#viewPicked || this.#options?.view || this.#view === 'agenda') return;
    const view = CALENDAR_VIEWS.find((one) => one === range && one !== 'agenda');
    if (!view || view === this.#view) return;
    // At once: Calendar slides from view to view, and here nobody has asked for the one that would slide away.
    const layout = this.#calendar?.viewContainer.layout as { animateCardChange?: boolean } | undefined;
    const slides = layout?.animateCardChange;
    if (layout) layout.animateCardChange = false;
    this.#pickView(view);
    if (layout) layout.animateCardChange = slides;
  }

  /** The first read tells the workspace's zone, where today may be another day than the one opened on. */
  #followDay(): void {
    const [opened, shown] = [this.#openedOn, this.#shownDate()];
    this.#openedOn = undefined;
    if (!opened || this.#options?.dateGiven) return;
    if (!shown || isoDate(shown) !== isoDate(opened)) return; // the user moved on
    if (isoDate(this.#now()) === isoDate(opened)) return;
    const moved = this.#viewMoved;
    this.#today();
    this.#viewMoved = moved; // still the first render, which is no change for the page
  }

  #pickView(view: CalendarView): void {
    const date = this.#shownDate();
    if (!date || view === this.#view) return;
    this.#go(view, date);
  }

  #renderControls(): void {
    const date = this.#shownDate();
    this.#controls.render({
      view: this.#view,
      title: date
        ? periodTitle(this.#view, visibleRange(this.#view, date, this.#weekStart()), this.#plugins.translator)
        : '',
      longestTitle: date ? longestTitle(this.#view, date, this.#plugins.translator) : '',
      filterCount: filterParts(this.#filter),
      resourceCount: this.#picked.length,
    });
  }

  #viewSoon(): void {
    clearTimeout(this.#viewTimer);
    this.#viewTimer = setTimeout(() => this.#reportView(), RANGE_DEBOUNCE_MS);
  }

  /** Tells the page the view or its range changed (Decision 12), not at the first render. */
  #reportView(): void {
    const controller = this.#controller;
    const visible = this.#visible;
    const date = this.#shownDate();
    if (!controller || !visible || !date || this.#loaded === undefined) return;
    const period = visibleRange(this.#view, date, this.#weekStart());
    const detail: OsCalendarEventMap['os-view-change'] = {
      view: this.#view,
      date: isoDate(date),
      start: controller.fromDisplay(period.start),
      end: controller.fromDisplay(period.end),
      visibleStart: controller.fromDisplay(visible.start),
      visibleEnd: controller.fromDisplay(visible.end),
    };
    const key = JSON.stringify(detail);
    const first = this.#reportedView === undefined && !this.#viewMoved;
    this.#viewMoved = false;
    if (key === this.#reportedView) return;
    this.#reportedView = key;
    if (!first) emit(this, 'os-view-change', detail);
  }

  // --- The filter and the resources (spec §8, §11.1) ------------------------------------------------------------

  /** Has the open panel and the open picker offer what is read now, with `words` in the element's texts as they are. */
  #offerChoices(words = false): void {
    this.#panel.offer(this.#filter, this.#filterChoices(), words);
    this.#picker.offer(this.#picked, this.#controller?.timeline ?? NO_ROWS, words);
  }

  #filterChoices(): FilterChoices {
    const read = this.#controller?.timeline;
    return read ? { fields: filterFields(read), types: read.booking_types } : { fields: [], types: [] };
  }

  /**
   * A read of another workspace keeps the parts of the filter it knows, and the picked resources it has; the page hears
   * what's left (as on the timeline).
   */
  #keepKnown(read: Timeline): void {
    const before = this.#filterWorkspace;
    this.#filterWorkspace = read.workspace.id;
    if (before === undefined || before === read.workspace.id) return;
    const filter = this.#filter;
    const keys = new Set([...filterFields(read).map((field) => field.key), ...textFieldKeys(read)]);
    const types = new Set(read.booking_types.map((type) => type.id));
    const fields = Object.entries(filter.fields ?? {}).filter(([key]) => keys.has(key));
    const bookingTypes = (filter.bookingTypes ?? []).filter((id) => types.has(id));
    const kept = cleanFilter({
      text: filter.text,
      mine: filter.mine,
      hideTentative: filter.hideTentative,
      ...(fields.length > 0 ? { fields: Object.fromEntries(fields) } : {}),
      ...(bookingTypes.length > 0 ? { bookingTypes } : {}),
    });
    if (JSON.stringify(kept) !== JSON.stringify(cleanFilter(filter))) {
      this.#filter = kept;
      this.#panel.sync(kept);
      emit(this, 'os-filter-change', { filter: structuredClone(kept) as Filter });
    }
    const known = new Set(read.resources.map((resource) => resource.id));
    const picked = this.#picked.filter((id) => known.has(id));
    if (picked.length !== this.#picked.length) {
      this.#picked = picked;
      this.#picker.sync(picked);
      emit(this, 'os-resources-change', { resources: [...picked] });
    }
  }

  #userFilter(filter: Filter): void {
    this.#filter = filter;
    this.#applyFilter();
    this.#renderControls();
    emit(this, 'os-filter-change', { filter: structuredClone(filter) as Filter });
  }

  #userResources(resources: string[]): void {
    this.#picked = resources;
    this.#applyFilter();
    this.#renderControls();
    emit(this, 'os-resources-change', { resources: [...resources] });
  }

  /** The filter waits while the user drags or resizes an entry, or an edit is on its way to the server. */
  #filterWaits(): boolean {
    return this.#dragHold !== undefined || this.#session.editing;
  }

  #refilterIfPending(): void {
    if (!this.#refilterPending || this.#filterWaits()) return;
    this.#refilterPending = false;
    this.#applyFilter();
  }

  /** A change to the entries or their resources applies the filter again, once the change is done. */
  #refilterSoon = ({ action }: { action?: string } = {}): void => {
    if (action === 'filter' || action === 'sort' || action === 'group') return;
    if (this.#refilterQueued) return;
    this.#refilterQueued = true;
    queueMicrotask(() => {
      this.#refilterQueued = false;
      this.#applyFilter();
    });
  };

  /**
   * Which entries show (spec §8.1, §11.1), through the store's filter: the picked resources' bookings (all of them
   * when none is picked), busy entries only for exactly one picked resource, and the filter as the list applies it
   * (`listMatches`) on the resources the calendar shows them for.
   */
  #applyFilter(): void {
    const calendar = this.#calendar;
    const read = this.#controller?.timeline;
    if (!calendar || !read) return;
    if (this.#filterWaits()) {
      this.#refilterPending = true;
      return;
    }
    const matches = listMatcher(
      compileFilter(this.#filter, { userId: read.user.id, textFields: textFieldKeys(read) }),
      read,
    );
    const resourcesOf = new Map<string, string[]>();
    for (const assignment of calendar.assignmentStore.allRecords as AssignmentModel[]) {
      const eventId = String(assignment.eventId);
      const list = resourcesOf.get(eventId) ?? [];
      list.push(String(assignment.resourceId));
      resourcesOf.set(eventId, list);
    }
    const picked = new Set(this.#picked);
    // Always on: busy entries show only for exactly one picked resource.
    calendar.eventStore.filter({
      id: FILTER_ID,
      filterBy: (record: Model) => this.#shows(record, resourcesOf.get(String(record.id)) ?? [], picked, matches),
    });
    // The days show the ranges of the one resource picked, and the entries say whose they are without one.
    const rangesOf = this.#picked.length === 1 ? (this.#picked[0] as string) : '';
    if (rangesOf !== this.#rangesOf) {
      this.#rangesOf = rangesOf;
      this.#repaintEntries();
    }
  }

  #shows(
    record: Model,
    resources: readonly string[],
    picked: ReadonlySet<string>,
    matches: (entry: FilterEntry) => boolean,
  ): boolean {
    const on = picked.size === 0 ? resources : resources.filter((id) => picked.has(id));
    if (isBusyEntry(record)) {
      if (picked.size !== 1 || on.length === 0) return false;
    } else if (on.length === 0) {
      return false;
    }
    const block = isInertRecord(record);
    return matches({
      kind: block ? 'private' : 'booking',
      typeId: String(record.get('bookingTypeId') ?? ''),
      fullDescription: String(record.get('description') ?? ''),
      bookedForId: (record.get('bookedFor') as string | null | undefined) ?? null,
      createdById: (record.get('createdBy') as string | null | undefined) ?? null,
      resourceIds: [...on],
      tentative: record.get('tentative') === true,
    });
  }

  // --- Edits (spec §11.2) -----------------------------------------------------------------------------------

  /**
   * A drag or a resize starts: busy, private and other workspaces' entries never move; a booking's live changes wait
   * till the user lets go (M3 spec §6.6).
   */
  #onDragStart = ({ eventRecord }: { eventRecord?: EventModel }): boolean => {
    if (!eventRecord || isInertRecord(eventRecord)) return false;
    this.#holdDrag(String(eventRecord.id));
    return true;
  };

  /**
   * Holds an entry while it's dragged. Calendar says nothing when a drag is given up, so the hold ends when the pointer
   * comes up or Escape is pressed, after a drop's own hold (the edit's) took over.
   */
  #holdDrag(id: string): void {
    this.#releaseDrag();
    const document = this.ownerDocument;
    const release = this.#session.hold(id);
    const end = () =>
      setTimeout(() => {
        if (this.#dragHold === done) this.#releaseDrag();
      });
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') end();
    };
    const done = () => {
      document.removeEventListener('pointerup', end, true);
      document.removeEventListener('pointercancel', end, true);
      document.removeEventListener('keydown', onKey, true);
      release();
    };
    document.addEventListener('pointerup', end, true);
    document.addEventListener('pointercancel', end, true);
    document.addEventListener('keydown', onKey, true);
    this.#dragHold = done;
  }

  #releaseDrag(): void {
    const done = this.#dragHold;
    this.#dragHold = undefined;
    done?.();
    this.#refilterIfPending();
  }

  /**
   * A drop or a resize: the entry stays where the user left it until the server answers (Calendar awaits the promise);
   * it keeps the change when the server agrees, and the server's version (its times on the type's grid) then shows. The
   * page is asked before the server is, and with `confirm-moves` the user too.
   */
  #onDragEnd = ({ eventRecord, newStartDate, newEndDate }: DragInfo): Promise<boolean> => {
    const id = String(eventRecord.id);
    if (isInertRecord(eventRecord)) {
      this.#releaseDrag();
      return Promise.resolve(false);
    }
    const change = { start: newStartDate, end: newEndDate };
    const answer = new Promise<boolean>((resolve) => {
      void this.#session.edit(
        (controller) => controller.move(id, change),
        (ok) => resolve(ok),
        {
          held: id,
          ask: (changed) => mayMove(this.#questions(), id, change, this.#options?.confirmMoves === true, changed),
        },
      );
    });
    this.#releaseDrag(); // the edit holds the booking now
    return answer;
  };

  /**
   * A drop: an entry that kept its length ends where its clock says (`draggedEnd`). Calendar itself adds the milliseconds
   * of the browser's zone, and gives an all-day entry dropped on an hour another length, which stays.
   */
  #onMoveEnd = (info: DragInfo): Promise<boolean> => {
    const { eventRecord, newStartDate, newEndDate } = info;
    const length = (eventRecord.endDate as Date).getTime() - (eventRecord.startDate as Date).getTime();
    const kept = newEndDate.getTime() - newStartDate.getTime() === length;
    const end = kept ? this.#controller?.draggedEnd(String(eventRecord.id), newStartDate) : undefined;
    return this.#onDragEnd({ ...info, newEndDate: end ?? newEndDate });
  };

  /** The type a drawn booking starts with: the workspace's first one open to new bookings (M8 spec §7.3), as the form. */
  #drawnType(): BookingType | undefined {
    return openTypes(this.#controller?.bookingTypes ?? [])[0];
  }

  /**
   * A drawn entry shows its type's name and colour from the first move on. Calendar calls this before it draws the
   * entry, which it then never renders from its record again (docs/bryntum.md).
   */
  #nameDrawn: DrawnName = (record) => {
    const type = this.#drawnType();
    if (type) record.set({ bookingTypeId: type.id, eventColor: type.color });
    return type?.name ?? '';
  };

  /**
   * The form's type, at first and as the user picks another: the drawn entry shows as one of it, as the timeline's bar
   * does. Calendar never renders it from its record again (`#nameDrawn`), so what it says is changed where it stands.
   */
  #markDrawn(record: EventModel, type: BookingType | undefined): void {
    if (!type || record.get('bookingTypeId') === type.id) return;
    const before = `${record.name},`;
    record.set({ bookingTypeId: type.id, name: type.name, eventColor: type.color });
    for (const entry of this.#root.querySelectorAll<HTMLElement>('.b-cal-tentative-event')) {
      const text = entry.querySelector('.os-entry');
      if (text) text.innerHTML = this.#entryHtml(record);
      entry.style.setProperty('--b-primary', type.color);
      // "Sick leave, 10:00 to 11:00": the times after the name stay.
      const label = entry.getAttribute('aria-label') ?? '';
      if (label.startsWith(before)) entry.setAttribute('aria-label', `${type.name},${label.slice(before.length)}`);
    }
  }

  /**
   * Drawing opens the form with the drawn times, and the picked resource when exactly one is picked (Decision 6). The
   * drawn entry stays while the form is open; it always goes, since the booking that stays is the server's.
   */
  #onDrawn = ({ eventRecord, newStartDate, newEndDate }: DragInfo): Promise<boolean> => {
    const controller = this.#controller;
    if (!controller || !this.#canBook) return Promise.resolve(false);
    return new Promise<boolean>((resolve) => {
      this.#sheet.open(
        { draft: this.#draft(newStartDate, newEndDate) },
        {
          id: String(eventRecord.id),
          discard: () => resolve(false),
          typed: (typeId) => this.#markDrawn(eventRecord, this.#typeOf(typeId)),
        },
      );
    });
  };

  /**
   * A double click on an empty spot opens the form there, with one step of the first type's grid (Decision 6); Calendar
   * makes nothing. A drag that starts drawing comes here too: it goes on when the user may book.
   */
  #onAutoCreate = ({ domEvent, startDate }: { domEvent?: Event; startDate?: Date }): boolean => {
    if (domEvent?.type !== 'dblclick') return this.#canBook;
    if (this.#canBook && this.#controller && startDate instanceof Date) {
      this.#sheet.open({ draft: this.#draft(startDate, startDate) });
    }
    return false;
  };

  #draft(start: Date, end: Date) {
    const controller = this.#controller;
    const [only] = this.#picked.length === 1 ? this.#picked : [];
    return drawnDraft({
      resourceId: only,
      start,
      end,
      toUtc: (shown) => controller?.fromDisplay(shown) ?? shown,
    });
  }

  #onEntryKey = ({ eventRecord, domEvent }: { eventRecord?: EventModel; domEvent?: KeyboardEvent }): void => {
    if (domEvent?.key !== 'Enter' || domEvent.defaultPrevented || !eventRecord) return;
    domEvent.preventDefault();
    this.#openBooking(eventRecord);
  };

  /**
   * Delete or Backspace on an entry: Bryntum would take it out of the store at once. The user is asked, then the server,
   * and the entry goes only when both agree; other entries can't be deleted, nor any with `deletable="off"`.
   */
  #onDelete = ({ eventRecords, context }: { eventRecords: EventModel[]; context: DeleteContext }): boolean => {
    const [record] = eventRecords;
    if (eventRecords.length !== 1 || !record || isInertRecord(record) || !this.#options?.deletable) return false;
    if (!this.#controller?.known(String(record.id))) return false;
    void this.#remove(String(record.id), (ok) => context.finalize(ok));
    return false;
  };

  /** Deletes a booking once the user says yes. */
  #remove(id: string, finalize?: (ok: boolean) => void): Promise<void> {
    return this.#session.remove(id, finalize, (changed) => askDelete(this.#questions(), id, changed));
  }

  #questions(): QuestionsHost {
    return { root: this.#root, controller: this.#controller, plugins: this.#plugins };
  }

  /** One click of a mouse on a booking: the page is told, the element itself does nothing. */
  #clicked(record: EventModel): void {
    const booking = isInertRecord(record) ? undefined : this.#controller?.known(String(record.id));
    if (booking) emit(this, 'os-booking-click', { booking, allowed: allowedOf(record.get('allowed')) });
  }

  /** A booking's form: read-only when the user may not update it (the form decides); nothing for other entries. */
  #openBooking(record: EventModel): void {
    if (isInertRecord(record) || !this.#controller?.known(String(record.id))) return;
    this.#sheet.open({ bookingId: String(record.id) });
  }

  /** Approve, decline or cancel (M2 spec §5.2): a comment first, then the session sends it. */
  /** A status action asks for a comment first; a handover from the menu sends at once. */
  async #changeStatus(action: StatusAction | HandoverAction, id: string): Promise<void> {
    await this.#session.changeStatus(action, id, () =>
      isHandover(action)
        ? Promise.resolve({})
        : askComment(
            this.#root,
            dialogTexts(action, (code) => this.#t(code)),
          ),
    );
  }

  /** A booking that no longer shows leaves the stores. */
  #removeBooking(id: string): void {
    const stores = this.#stores();
    if (stores) removeRows(stores, id);
  }

  /** The server's version of a booking replaces whatever the calendar shows for it. */
  async #applyBooking(booking: Booking): Promise<void> {
    const controller = this.#controller;
    if (controller) await this.#putRows(controller.rowsFor(booking));
  }

  async #putRows(rows: BookingRows): Promise<void> {
    const stores = this.#stores();
    if (stores) await putRows(stores, rows, this.#words);
  }

  /** A refusal or failure: its message and event, and a reload when the server's state is unknown or moved. */
  #reject(failure: Failure, type?: string): void {
    this.#messages.refused(failure, type);
    if (failure.reload) void this.#session.requestLoad('reload');
  }

  // --- Live updates (M3 spec §6.6) -----------------------------------------------------------------------------

  #startLive(): void {
    this.#session.startLive(
      Boolean(this.#options?.live) && this.isConnected,
      this.ownerDocument.visibilityState !== 'hidden',
    );
  }

  #onVisibility = (): void => {
    if (this.ownerDocument.visibilityState === 'hidden') this.#session.stopLive();
    else this.#startLive();
  };
}

declare global {
  interface HTMLElementTagNameMap {
    'os-calendar': OsCalendar;
  }
}
