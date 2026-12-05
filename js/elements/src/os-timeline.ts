/**
 * `<os-timeline>`: one workspace's bookings on Bryntum Scheduler Community, in a shadow DOM (spec §6.3).
 *
 * Every change is sent to the server before it becomes final: a drag, resize or editor save waits for the answer, keeps
 * the change on 2xx and snaps back otherwise, with the translated message in a toast. After a 412 (or a booking that's
 * gone) the timeline loads again.
 *
 * Bryntum's texts follow one locale per page (its `LocaleManager` is global), so two timelines with different `locale`
 * attributes share the last one's Bryntum texts; our own messages follow each element's attribute.
 *
 * Times show in a display zone (M2 spec §10.2): the `time-zone` attribute's, else the workspace's. Each resource row
 * shades its non-working time and hatches the blocked periods over it, every row has a line at the current time, and
 * drags and resizes snap to the booking type's grid (§10.3, §10.4).
 *
 * A booking that waits for approval shows hatched; its menu approves, declines or cancels it after a dialog that asks
 * for an optional comment (§5.2). A declined or cancelled booking leaves the timeline.
 *
 * While it's on a page it follows the workspace's changes (M3 spec §6.6; attribute `live`, on unless `false` or
 * `off`): bookings others make, move or remove show as they happen, and a small "offline" mark shows while the stream
 * is down. A bar the user drags, resizes, edits or changes keeps what the user sees until they're done, and loads
 * wait for them too.
 *
 * UI plugins (M4 spec §10) add to it through its `registry` (`defaultRegistry` unless set): a second line on bars,
 * tooltip lines, items in the booking menu, and buttons in a toolbar of our own above the timeline. Their texts, and the
 * server plugins' (`GET /v1/plugins`), join the element's messages.
 *
 * The toolbar starts with our own controls (M5 spec §8–§10; `controls="off"` leaves them to the page): Today, Back and
 * Forward, the period's title and the view (day, week, month, year), "Group by" (the workspace tree, a resource field,
 * or none) with Expand all and Collapse all, and the Filter. The `filter` and `groupBy` properties set them, and
 * `os-view-change` and `os-filter-change` tell the page what the user changed.
 */
import { LocaleManager, type MenuItemEntry, type Model, StringHelper } from '@bryntum/core-community';
// Grid registers its tree column and tree feature when these modules load, and Scheduler's entry doesn't import them.
import '@bryntum/grid-community/lib/Grid/column/TreeColumn.js';
import '@bryntum/grid-community/lib/Grid/feature/Tree.js';
import type { ColumnStore, Row } from '@bryntum/grid-community';
import type {
  AssignmentModel,
  EventModel,
  ProjectModelCommunity,
  ResourceModel,
  ViewPreset,
} from '@bryntum/scheduler-community';
import { Scheduler } from '@bryntum/scheduler-community';
// Bryntum's German texts; English is built in.
import '@bryntum/scheduler-community/lib/Scheduler/localization/De.js';
import {
  type AssignmentRow,
  type Booking,
  type BookingContext,
  type BookingRows,
  type BookingType,
  cleanFilter,
  compileFilter,
  createApiClient,
  createTranslator,
  type DialogOptions,
  defaultRegistry,
  type EditResult,
  type Failure,
  type Filter,
  type FilterBooking,
  filterFields,
  filterParts,
  finestGrid,
  type GroupBy,
  gridOf,
  isEmptyFilter,
  isShown,
  isZone,
  knownGrouping,
  type LiveChange,
  type Locale,
  loadServerPlugins,
  localProblem,
  NO_SERVER_PLUGINS,
  type Problem,
  ProblemError,
  pluginMessages,
  type RangeRow,
  type Registry,
  type ResourceRow,
  type SchedulerData,
  type ServerPlugins,
  type StatusAction,
  subscribe,
  type Timeline,
  TimelineController,
  type Translator,
  textFieldKeys,
  type ViewContext,
  type Warning,
  type WorkspaceAction,
} from '@open-scheduler/core';
import { ensureIconFont, styleSheet } from './assets';
import { barHtml, isInert, markerLines, privateName, workspaceLine } from './bar';
import { askComment } from './comment';
import { barLine, runAction, tooltipLines, visibleActions } from './contributions';
import { Controls } from './controls';
import { daysText } from './days';
import { openDialog } from './dialog';
import { emit, type OsTimelineEventMap } from './events';
import { type FilterChoices, FilterPanel } from './filter-panel';
import { drawnDraft, type FormRequest, type OpenForm, openBookingForm } from './form/open';
import { OsBookingForm } from './form/os-booking-form';
import { endingProblem, Throttle } from './live';
import { ATTRIBUTES, readOptions, type TimelineOptions, type View } from './options';
import { viewPreset } from './presets';
import { covers, isoDate, loadWindow, periodTitle, type Range, step, visibleRange } from './range';
import { type Resolution, rangeAt, rangesHtml, resolutionFor } from './ranges';
import { allowedOf, dialogTexts, EDIT_ITEM, ITEM_RIGHTS, MENU_ITEMS, STATUS_ACTIONS, statusItems } from './status';
import { storeEvent } from './store';
import { putTimes } from './times';
import { type ToastKind, Toasts } from './toast';
import { Toolbar } from './toolbar';

export type HeaderSource = () => Record<string, string> | Promise<Record<string, string>>;

const BRYNTUM_LOCALES: Record<Locale, string> = { en: 'En', de: 'De' };
/** Bryntum's `En` starts weeks on Sunday and `De` on Monday; the week view follows. */
const WEEK_STARTS: Record<Locale, number> = { en: 0, de: 1 };
const RANGE_DEBOUNCE_MS = 200;
/** The current-time line moves every minute. */
const CLOCK_MS = 60_000;
/** Live changes that ask for it load the timeline again, at most once a second (M3 spec §6.6). */
const RELOAD_EVERY_MS = 1000;
/** Plugins' items in the booking menu come after the core's: Bryntum's Delete sits at 500 (docs/bryntum.md). */
const PLUGIN_MENU_WEIGHT = 600;
const NAME_COLUMN_WIDTH = 220;
/** The id of our filter on the stores (M5 spec §8.1). */
const FILTER_ID = 'os-filter';
/** The year view draws whole days (M5 spec §10). */
const YEAR_RESOLUTION: Resolution = { unit: 'day', increment: 1 };
const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;

/** What Bryntum's async finalize hooks hand us (the typings call some of these `object`). */
interface FinalizeContext {
  async: boolean;
  finalize: (ok: boolean) => void;
  eventRecord: EventModel;
  startDate: Date;
  endDate: Date;
}

interface DropContext extends FinalizeContext {
  resourceRecord?: ResourceModel;
  newResource?: ResourceModel;
}

interface DeleteContext {
  finalize: (ok: boolean) => void;
}

/** How an accepted edit settles: `held`, the booking whose live changes wait until the answer is in. */
interface Settling {
  held?: string;
}

/** The schedule tooltip's hook for a message under its time (missing from Bryntum's config typings). */
type TipText = (date: Date, event: Event | undefined, resourceRecord: ResourceModel | undefined) => string;

function isBusy(record: Model | undefined): boolean {
  return record?.get('busy') === true;
}

/** A busy block, a private block or another workspace's booking: never dragged, edited or offered a menu. */
function isInertRecord(record: Model | undefined): boolean {
  return isInert(record?.get('busy'), record?.get('kind'));
}

function isBookable(record: Model | undefined | null): boolean {
  return Boolean(record) && record?.get('bookable') !== false;
}

/**
 * A drag or drag-create validator's answer. Bryntum accepts `{ valid, message }` from both (the drag-create typings
 * say `boolean` only) and puts the message into its tooltip as HTML, so it's encoded.
 */
function bookableRow(record: Model | undefined | null, message: string): boolean {
  if (isBookable(record)) return true;
  return { valid: false, message: StringHelper.encodeHtml(message) } as unknown as boolean;
}

export class OsTimeline extends HTMLElement {
  static readonly observedAttributes: readonly string[] = ATTRIBUTES;

  readonly #root: ShadowRoot;
  readonly #container: HTMLDivElement;
  readonly #toasts: Toasts;
  readonly #toolbar: Toolbar;
  /** The UI registry whose contributions show (M4 spec §10), and how to stop listening to it. */
  #registry: Registry = defaultRegistry;
  #unsubscribe: (() => void) | undefined;
  /** The server's plugins and their texts in the element's locale (spec §10.3); a newer request wins. */
  #serverPlugins: ServerPlugins = NO_SERVER_PLUGINS;
  #pluginsToken = 0;
  /** The `api-base` they came from, and whether the last request for them failed (a reload asks again). */
  #pluginsFrom: string | undefined;
  #pluginsFailed = false;
  /** Bumped when plugins' texts may have changed; the translator holds those of `#translatorTexts`. */
  #textsVersion = 0;
  #translatorTexts = -1;
  #textsPending = false;
  #repaintPending = false;
  /** What the user may do in the workspace, from the last load (M3 spec §3.8). */
  #workspaceActions: readonly WorkspaceAction[] = [];
  #translator: Translator = createTranslator('en');
  #options: TimelineOptions | undefined;
  #getHeaders: HeaderSource | undefined;
  #controller: TimelineController | undefined;
  #scheduler: Scheduler | undefined;
  /** The window the stores hold, and the latest range Bryntum showed. */
  #loaded: Range | undefined;
  #visible: Range | undefined;
  #loadToken = 0;
  #pendingEdits = 0;
  #deferredLoad: 'range' | 'reload' | undefined;
  #rangeTimer: ReturnType<typeof setTimeout> | undefined;
  #scheduled = false;
  #rebuildClient = true;
  #warnedMissing = false;
  /** The form's sheet while it's open (M5 spec §6). */
  #sheet: OpenForm | undefined;
  /** Whether the bar Bryntum is about to make comes from a double click, not from drawing. */
  #doubleClicked = false;
  /** Non-working time and blocked periods by row id, from the last load. */
  #ranges: Record<string, RangeRow[]> = {};
  /** Whether the user may book here, from the last load (M3 spec §3.8); until it says so, nothing is drawn. */
  #canBook = false;
  #clock: ReturnType<typeof setInterval> | undefined;
  #warnedZone: string | undefined;
  /** The stream the element follows, with the controller it feeds (M3 spec §6.6). */
  #live: { controller: TimelineController; stop: AbortController } | undefined;
  /** The "offline" mark, shown while the stream is down. */
  readonly #offline: HTMLDivElement;
  readonly #reloadSoon = new Throttle(() => void this.#requestLoad('reload'), RELOAD_EVERY_MS);
  /** Holds on the bars the user drags, resizes or changes, and the open form: their changes and loads wait. */
  #holding = 0;
  #dragHold: (() => void) | undefined;
  #resizeHold: (() => void) | undefined;
  /** What waits until nothing keeps loads waiting: a resync of the stream. */
  readonly #idleWaiters: Array<() => void> = [];
  /** Our controls in the toolbar, and the filter's panel (M5 spec §8.2, §9, §10). */
  readonly #controls: Controls;
  readonly #panel: FilterPanel;
  /** The view shown: the `view` attribute's until the user picks another. */
  #view: View = 'month';
  /** The filter and the grouping (M5 spec §8, §9). The element doesn't store them; a page that wants them does. */
  #filter: Filter = {};
  /** The workspace whose read the filter was last checked against: another one keeps only what it knows. */
  #filterWorkspace: string | undefined;
  #groupBy: GroupBy = 'tree';
  /** The rows collapsed in each grouping, for the element's life; the grouping whose rows the stores hold. */
  readonly #collapsed = new Map<GroupBy, Set<string>>();
  #storeGrouping: GroupBy | undefined;
  #expandable = false;
  #warnedGroup: string | undefined;
  /** The filter waits while a drag or resize holds a bar or an edit is open, so the row dropped on stays till then. */
  #refilterPending = false;
  #refilterQueued = false;
  /** `os-view-change`: its debounce, and the view the page last heard of (none before the first load). */
  #viewTimer: ReturnType<typeof setTimeout> | undefined;
  #reportedView: string | undefined;
  /** Whether the user or the page moved the view since the last report: a change, even before the first report. */
  #viewMoved = false;

  constructor() {
    super();
    this.#root = this.attachShadow({ mode: 'open' });
    this.#root.adoptedStyleSheets = [styleSheet()];
    this.#container = this.ownerDocument.createElement('div');
    this.#container.className = 'os-root';
    // The toolbar and the timeline share a column of their own, whatever `display` the page gives the element.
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
        view: (view) => this.#pickView(view),
        groupBy: (groupBy) => void this.#regroup(groupBy),
        expandAll: () => void this.#tree()?.expandAll(),
        collapseAll: () => void this.#tree()?.collapseAll(),
        toggleFilter: (anchor) => this.#panel.toggle(anchor, this.#filter, this.#filterChoices()),
      },
      this.#words,
    );
    this.#panel = new FilterPanel((filter) => this.#userFilter(filter), this.#words);
    this.#offline = this.ownerDocument.createElement('div');
    this.#offline.className = 'os-offline';
    this.#offline.setAttribute('role', 'status');
    this.#offline.hidden = true;
    this.#root.append(this.#offline);
    this.#toasts = new Toasts(this.#root);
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

  /** The UI registry whose contributions the timeline shows (M4 spec §10.3); `defaultRegistry` unless set. */
  get registry(): Registry {
    return this.#registry;
  }

  set registry(value: Registry | null | undefined) {
    const registry = value ?? defaultRegistry;
    if (registry === this.#registry) return;
    this.#registry = registry;
    if (!this.isConnected) return;
    this.#unsubscribe?.();
    this.#unsubscribe = registry.subscribe(this.#onRegistryChange);
    this.#onRegistryChange();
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

  /**
   * The rows' grouping (M5 spec §9): `tree` (the default), `none`, or the key of a resource field that isn't private. A
   * key the workspace's resources don't have shows the tree, with a warning in the console.
   */
  get groupBy(): GroupBy {
    return this.#groupBy;
  }

  set groupBy(value: unknown) {
    void this.#regroup(typeof value === 'string' && value.trim() !== '' ? value.trim() : 'tree');
  }

  /** Opens a modal dialog in the element (M4 spec §10.3): answers the id of the action that closed it, or null. */
  dialog(options: DialogOptions): Promise<string | null> {
    return openDialog(this.#root, options);
  }

  connectedCallback(): void {
    ensureIconFont(this.ownerDocument);
    this.ownerDocument.addEventListener('visibilitychange', this.#onVisibility);
    this.#unsubscribe?.();
    this.#unsubscribe = this.#registry.subscribe(this.#onRegistryChange);
    this.#textsVersion++; // the registry may have changed while the element was off the page
    this.#upgrade('registry');
    this.#upgrade('getHeaders');
    this.#upgrade('filter');
    this.#upgrade('groupBy');
    this.#schedule();
  }

  disconnectedCallback(): void {
    this.ownerDocument.removeEventListener('visibilitychange', this.#onVisibility);
    this.#unsubscribe?.();
    this.#unsubscribe = undefined;
    this.#pluginsToken++;
    this.#serverPlugins = NO_SERVER_PLUGINS;
    this.#pluginsFrom = undefined;
    this.#pluginsFailed = false;
    this.#workspaceActions = [];
    // A dialog off the page would never answer: it closes, answering null, and what waited for it goes on.
    for (const dialog of this.#root.querySelectorAll('dialog')) dialog.close();
    this.#toolbar.render([], this.#t('ui.toolbar'));
    this.#loadToken++;
    this.#stopLive();
    this.#reloadSoon.cancel();
    clearTimeout(this.#rangeTimer);
    clearTimeout(this.#viewTimer);
    this.#reportedView = undefined; // back on a page, its first render is no change
    this.#viewMoved = false;
    this.#storeGrouping = undefined;
    this.#panel.close();
    clearInterval(this.#clock);
    this.#clock = undefined;
    this.#toasts.clear();
    this.#scheduler?.destroy();
    this.#scheduler = undefined;
    this.#loaded = undefined;
    this.#visible = undefined;
    this.#options = undefined;
    // The bars the user was busy with went with the scheduler; back on a page, a new controller starts afresh.
    this.#releaseDrag();
    this.#releaseResize();
    this.#sheet?.close();
    for (const wake of this.#idleWaiters.splice(0)) wake(); // a waiting resync gives up: the timeline is gone
    this.#rebuildClient = true;
  }

  attributeChangedCallback(name: string, oldValue: string | null, newValue: string | null): void {
    if (oldValue === newValue) return;
    if (['api-base', 'workspace', 'credentials', 'time-zone'].includes(name)) this.#rebuildClient = true;
    this.#schedule();
  }

  /** Loads the timeline again, e.g. after the host changed bookings through the API. */
  async reload(): Promise<void> {
    await this.#requestLoad('reload');
  }

  /** A property a page set before the element was defined hides its accessor: it goes through the accessor now. */
  #upgrade(name: 'registry' | 'getHeaders' | 'filter' | 'groupBy'): void {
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
    const read = readOptions((name) => this.getAttribute(name));
    if ('missing' in read) {
      if (!this.#warnedMissing) console.warn(`<os-timeline> needs the ${read.missing.join(' and ')} attribute.`);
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
      this.#stopLive();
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
      void this.#loadPlugins(options.locale);
    } else if (before?.locale !== options.locale) {
      void this.#loadPlugins(options.locale); // their texts in the new language
    }
    if (options.live) this.#startLive();
    else this.#stopLive();
    // `view` and `date` move the view, unless they name the view and the day it shows already: a page that copies
    // os-view-change into them keeps the user where they scrolled. Another language keeps the period the user is on
    // (its weeks may start elsewhere).
    const anchor = this.#anchor();
    const shown = options.view === this.#view && anchor !== undefined && isoDate(anchor) === isoDate(options.date);
    const moved =
      (before === undefined || before.view !== options.view || before.date.getTime() !== options.date.getTime()) &&
      !shown;
    if (!this.#scheduler) {
      this.#view = options.view;
      const visible = visibleRange(options.view, options.date, this.#weekStart());
      this.#scheduler = this.#createScheduler(options.view, visible);
      this.#visible = visible;
    } else if (moved) {
      this.#go(options.view, visibleRange(options.view, options.date, this.#weekStart()));
    } else if (before && before.locale !== options.locale && anchor) {
      // The middle of the period shown: a week from Sunday becomes the week from Monday that holds most of it.
      const shown = visibleRange(this.#view, anchor, WEEK_STARTS[before.locale]);
      const middle = new Date((shown.start.getTime() + shown.end.getTime()) / 2);
      this.#go(this.#view, visibleRange(this.#view, middle, this.#weekStart()));
    }
    this.#toolbar.showControls(options.controls);
    if (!options.controls) this.#panel.close();
    this.#renderControls();
    await this.#requestLoad(this.#loaded === undefined ? 'reload' : 'range');
  }

  /** `#t` as a function to hand on. */
  #words = (code: string, params?: Record<string, unknown>): string => this.#t(code, params);

  #t(code: string, params?: Record<string, unknown>): string {
    return this.#translator.t(code, params);
  }

  /** An unknown zone shows the workspace's (spec §10.2); a host developer gets told once. */
  #checkZone(zone: string | null): void {
    if (zone === null || zone.toLowerCase() === 'local' || isZone(zone) || this.#warnedZone === zone) return;
    this.#warnedZone = zone;
    console.warn(`<os-timeline> doesn't know the time zone "${zone}"; it shows the workspace's.`);
  }

  /**
   * Our messages follow the element's locale, with the plugins' texts (M4 spec §9.3), and show times in the display
   * zone once it's known.
   */
  #syncTranslator(locale: Locale): void {
    const zone = this.#controller?.zone;
    const current = this.#translator;
    if (current.locale === locale && current.timeZone === zone && this.#translatorTexts === this.#textsVersion) return;
    this.#translatorTexts = this.#textsVersion;
    const messages = pluginMessages(this.#registry, this.#serverPlugins, locale);
    this.#translator = createTranslator(locale, { ...(zone === undefined ? {} : { timeZone: zone }), messages });
  }

  #applyLocale(locale: Locale): void {
    this.#syncTranslator(locale);
    void LocaleManager.applyLocale(BRYNTUM_LOCALES[locale]);
    this.#retext();
  }

  /** Our texts on screen, again in the translator's words: the offline mark, the toolbar, the name column, blocks. */
  #retext(): void {
    if (!this.#offline.hidden) this.#showOffline(true);
    this.#renderToolbar();
    this.#panel.close(); // its texts were the old language's
    this.#renderControls();
    const scheduler = this.#scheduler;
    if (!scheduler) return;
    const column = (scheduler.columns as ColumnStore).first as unknown as { text: string } | undefined;
    if (column) column.text = this.#t('ui.name');
    scheduler.eventStore.forEach((record: Model) => {
      if (isBusy(record)) record.set('name', this.#t('ui.busy'));
      else if (record.get('kind') === 'private') record.set('name', privateName(record.get('label'), this.#words));
    });
  }

  #createScheduler(view: View, visible: Range): Scheduler {
    const scheduler = new Scheduler({
      appendTo: this.#container,
      rootElement: this.#root,
      height: '100%',
      // Bryntum's CSS check would load Font Awesome and its CSS from CDNs; everything is bundled instead.
      detectCSSCompatibilityIssues: false,
      // A year shows its twelve months and moves by Back and Forward; the rest scroll on (M5 spec §10).
      infiniteScroll: view !== 'year',
      // Drags and resizes snap while they move, to the booking type's grid (M2 spec §10.4).
      snap: true,
      viewPreset: viewPreset(view),
      startDate: visible.start,
      endDate: visible.end,
      visibleDate: { date: visible.start, block: 'start' },
      // A filter applies to rows and bars that arrive later too (M5 spec §8.1; off by default in Bryntum).
      resourceStore: { tree: true, reapplyFilterOnAdd: true, reapplyFilterOnUpdate: true },
      eventStore: { reapplyFilterOnAdd: true, reapplyFilterOnUpdate: true },
      listeners: {
        // In the config, so every row gets its layer. Its `source` is the grid's row manager (docs/bryntum.md).
        renderRow: ({ row, record }: { row: Row; record: Model }) => this.#paintRow(row, String(record.id)),
      },
      columns: [{ type: 'tree', field: 'name', text: this.#t('ui.name'), width: NAME_COLUMN_WIDTH, editable: false }],
      eventRenderer: ({ eventRecord }: { eventRecord: EventModel }) =>
        barHtml(
          eventRecord.name ?? '',
          eventRecord.get('seriesId'),
          StringHelper.encodeHtml,
          this.#barExtra(eventRecord),
        ),
      features: {
        tree: true,
        cellEdit: false,
        cellMenu: false,
        eventTooltip: { template: ({ eventRecord }: { eventRecord: EventModel }) => this.#tooltip(eventRecord) },
        eventMenu: {
          items: {
            showDetails: false,
            unassignEvent: false,
            copyEvent: false,
            cutEvent: false,
            ...this.#bookingMenuItems(),
          },
          processItems: this.#processMenu,
        },
        scheduleMenu: { items: { addEvent: false } },
        eventDrag: {
          copyKey: '',
          validatorFn: ({ newResource }: { newResource?: ResourceModel }) =>
            bookableRow(newResource, this.#t('ui.group_not_bookable')),
        },
        eventDragCreate: {
          disabled: true, // until a load says the user may book here
          validatorFn: ({ resourceRecord }: { resourceRecord?: ResourceModel }) =>
            bookableRow(resourceRecord, this.#t('ui.group_not_bookable')),
        },
        // Bookings open in <os-booking-form> instead (M5 spec §6).
        eventEdit: false,
      },
    });
    // Attached here rather than in the config: the typings describe some of these payloads more loosely than Bryntum
    // sends them (docs/bryntum.md), and our handlers name only the fields they read.
    scheduler.on({
      beforeEventDropFinalize: this.#onDrop,
      afterEventDrop: this.#onDropRefused,
      beforeEventResizeFinalize: this.#onResize,
      beforeDragCreateFinalize: this.#onDragCreate,
      // A double click on an empty spot creates a booking there: not on a group row, and only for a user who may book
      // here (docs/bryntum.md).
      beforeAutoCreate: this.#onAutoCreate,
      // A drawn or double-clicked bar stays while the form for its booking is open (M5 spec §6).
      eventAutoCreated: this.#onCreated,
      eventDblClick: ({ eventRecord }: { eventRecord: EventModel }) => this.#openBooking(eventRecord),
      // Enter on a focused bar opens it too: with Bryntum's editor off, nothing else does (docs/bryntum.md).
      eventKeyDown: this.#onBarKey,
      beforeEventDelete: this.#onDelete,
      visibleDateRangeChange: this.#onRange,
      // A drag or resize snaps to its booking's type; afterwards, and for drawing, the finest grid applies.
      beforeEventDrag: this.#snapToType,
      beforeEventResize: this.#snapToType,
      eventDragAbort: this.#snapToFinest,
      eventResizeEnd: this.#snapToFinest,
      beforeDragCreate: this.#onDrawStart,
      presetChange: this.#snapToFinest,
    });
    scheduler.on('afterEventDrop', this.#snapToFinest);
    // Live changes to a bar wait while the user drags or resizes it (M3 spec §6.6). A drag that started ends in a drop
    // (valid or not, after its finalize), an abort or a reset; every resize ends in `eventResizeEnd` (docs/bryntum.md).
    scheduler.on({
      eventDragStart: this.#holdDrag,
      afterEventDrop: this.#releaseDrag,
      eventDragAbort: this.#releaseDrag,
      eventDragReset: this.#releaseDrag,
      eventResizeStart: this.#holdResize,
      eventResizeEnd: this.#releaseResize,
    });
    // What a row shows depends on the bars it holds: a change to them applies the filter again (M5 spec §8.1).
    scheduler.eventStore.on('change', this.#refilterSoon);
    scheduler.assignmentStore.on('change', this.#refilterSoon);
    // Hovering the empty schedule names the holiday, exception or blocked period under the pointer.
    const scheduleTooltip = scheduler.features.scheduleTooltip as unknown as { getText: TipText };
    scheduleTooltip.getText = (date, event, resourceRecord) => this.#rangeText(date, event, resourceRecord);
    clearInterval(this.#clock);
    this.#clock = setInterval(this.#repaintRanges, CLOCK_MS);
    return scheduler;
  }

  /** Edit, which opens the form (M5 spec §6), then approve, decline and cancel (M2 spec §5.2), before Bryntum's Delete. */
  #bookingMenuItems(): Record<string, object> {
    const edit = ({ eventRecord }: { eventRecord: EventModel }) => this.#openBooking(eventRecord);
    const { id, text, icon, weight } = EDIT_ITEM;
    return Object.fromEntries([
      [id, { text: this.#t(text), icon, weight, onItem: edit }],
      ...STATUS_ACTIONS.map((action) => {
        const item = MENU_ITEMS[action];
        const onItem = ({ eventRecord }: { eventRecord: EventModel }) => void this.#changeStatus(action, eventRecord);
        return [item.id, { text: this.#t(item.text), icon: item.icon, weight: item.weight, onItem }];
      }),
    ]);
  }

  /**
   * Busy blocks, private blocks and other workspaces' bookings get no menu. A booking's menu offers what its status
   * allows and the user may do (M3 spec §3.8), in the element's language. Bryntum shows no menu when every item is
   * hidden.
   */
  #processMenu = ({ eventRecord, items }: { eventRecord: EventModel; items: Record<string, MenuItemEntry> }) => {
    if (isInertRecord(eventRecord)) return false;
    const allowed = allowedOf(eventRecord.get('allowed'));
    const offered = statusItems(eventRecord.get('status'), allowed);
    for (const action of STATUS_ACTIONS) {
      const item = items[MENU_ITEMS[action].id];
      if (typeof item !== 'object' || item === null) continue;
      item.text = this.#t(MENU_ITEMS[action].text);
      item.hidden = !offered[action] || eventRecord.isCreating;
    }
    const edit = items[EDIT_ITEM.id];
    if (typeof edit === 'object' && edit !== null) edit.text = this.#t(EDIT_ITEM.text);
    for (const [id, action] of Object.entries(ITEM_RIGHTS)) {
      const item = items[id];
      if (typeof item === 'object' && item !== null && !allowed.includes(action)) item.hidden = true;
    }
    this.#addPluginItems(eventRecord, items);
    return true;
  };

  /** The booking actions plugins offer for this booking, after the core's items (M4 spec §10.2). */
  #addPluginItems(record: EventModel, items: Record<string, MenuItemEntry>): void {
    const actions = this.#registry.list('bookingActions', this.#serverPlugins.names);
    if (actions.length === 0) return;
    const ctx = this.#bookingContext(record);
    if (!ctx) return;
    visibleActions(this.#registry, actions, ctx).forEach((action, index) => {
      // A string `text` is encoded by Bryntum (docs/bryntum.md).
      items[`osPlugin${index}`] = {
        text: this.#t(action.label),
        weight: PLUGIN_MENU_WEIGHT + index,
        separator: index === 0,
        onItem: () => void runAction(this.#registry, action, ctx, this.#actionFailed),
      };
    });
  }

  /** Drawing a booking and double-click creating need `book` (M3 spec §3.8). */
  #applyActions(scheduler: Scheduler, actions: readonly WorkspaceAction[]): void {
    this.#workspaceActions = actions;
    this.#canBook = actions.includes('book');
    const create = scheduler.features.eventDragCreate as { disabled: boolean } | undefined;
    if (create) create.disabled = !this.#canBook;
  }

  /** A private block's tooltip says its label and times; another workspace's booking's also names its workspace. */
  #tooltip(record: EventModel): string {
    const encode = StringHelper.encodeHtml;
    if (isBusy(record)) return encode(this.#t('ui.busy_load', { load: record.get('load') }));
    const when = new Intl.DateTimeFormat(this.#translator.locale, { dateStyle: 'medium', timeStyle: 'short' });
    const lines = [`<strong>${encode(record.name ?? '')}</strong>`];
    if (record.get('kind') === 'other') lines.push(...workspaceLine(record.get('workspaceName'), this.#words, encode));
    lines.push(...markerLines(record.get('status'), record.get('seriesId'), (code) => this.#t(code), encode));
    if (record.startDate instanceof Date && record.endDate instanceof Date) {
      // A day-based type's booking reads as the days it includes (M2 spec §10.4).
      const granularity = this.#typeOf(record.get('bookingTypeId'))?.granularity;
      const days = (granularity === 'day' || granularity === 'half_day') && this.#showsWorkspaceZone();
      const text = days
        ? daysText(record.startDate, record.endDate, this.#translator.locale)
        : when.formatRange(record.startDate, record.endDate);
      lines.push(encode(text));
    }
    const description = record.get('description');
    if (typeof description === 'string' && description !== '') lines.push(encode(description));
    lines.push(...this.#pluginLines(record));
    return lines.join('<br>');
  }

  // --- UI plugins (M4 spec §10) ------------------------------------------------------------------------------

  /**
   * The server's plugins and their texts in `locale`; then what shows from them follows. A request that fails keeps
   * what the element had from the same API (their texts perhaps in the language before), and a reload asks again.
   */
  async #loadPlugins(locale: Locale): Promise<void> {
    const controller = this.#controller;
    const from = this.#options?.apiBase;
    if (!controller) return;
    const token = ++this.#pluginsToken;
    const plugins = await loadServerPlugins(controller.client, locale);
    if (token !== this.#pluginsToken) return;
    this.#pluginsFailed = plugins === null;
    if (plugins === null && from === this.#pluginsFrom) return;
    this.#serverPlugins = plugins ?? NO_SERVER_PLUGINS; // another API's plugins aren't this one's
    this.#pluginsFrom = from;
    this.#textsChanged();
  }

  /** Asks for the server's plugins again if the last request failed: on a reload, and when the stream resyncs. */
  #retryPlugins(): void {
    const options = this.#options;
    if (this.#pluginsFailed && options) void this.#loadPlugins(options.locale);
  }

  /** The registry changed: what shows from it follows, once however many contributions changed together. */
  #onRegistryChange = (): void => {
    if (this.#textsPending) return;
    this.#textsPending = true;
    queueMicrotask(() => {
      this.#textsPending = false;
      this.#textsChanged();
    });
  };

  /** Plugins' contributions or texts changed: the translator takes the texts again, and the timeline shows them. */
  #textsChanged(): void {
    this.#textsVersion++;
    const options = this.#options;
    if (!options) return;
    this.#syncTranslator(options.locale);
    this.#retext();
    this.#repaintBars();
  }

  /** Renders the bars again, for their plugin lines; while the user is busy with one, once they're done. */
  #repaintBars(): void {
    if (!this.#scheduler || this.#repaintPending) return;
    if (!this.#busy()) {
      this.#scheduler.refreshRows();
      return;
    }
    this.#repaintPending = true;
    this.#idleWaiters.push(() => {
      this.#repaintPending = false;
      this.#scheduler?.refreshRows();
    });
  }

  /** What a contribution about the view gets (spec §10.2); undefined until a workspace shows. */
  #viewContext(): ViewContext | undefined {
    const controller = this.#controller;
    const visible = this.#visible;
    if (!controller || !visible) return undefined;
    return {
      workspaceId: controller.workspaceId,
      workspace: structuredClone(controller.workspace),
      actions: [...this.#workspaceActions],
      // Bryntum's dates show the display zone's wall clock; a contribution gets the instants they mean (review I1).
      range: { start: controller.fromDisplay(visible.start), end: controller.fromDisplay(visible.end) },
      client: controller.client,
      translator: this.#translator,
      t: (code, params) => this.#translator.t(code, params),
      toast: (message, kind) => this.#toast(message, kind),
      dialog: (options) => this.dialog(options),
      reload: () => this.reload(),
    };
  }

  /**
   * What a contribution about a booking gets: copies of the booking as the timeline last saw it and of its type, and
   * what the user may do with it. None for a bar that isn't one of the workspace's bookings, or not yet saved.
   */
  #bookingContext(record: EventModel): BookingContext | undefined {
    if (isInertRecord(record) || record.isCreating) return undefined;
    const booking = this.#controller?.known(String(record.id));
    const view = this.#viewContext();
    if (!booking || !view) return undefined;
    const type = this.#typeOf(booking.booking_type_id);
    return {
      ...view,
      booking: structuredClone(booking),
      type: type && structuredClone(type),
      allowed: allowedOf(record.get('allowed')),
    };
  }

  /** A plugin's second line on a booking's bar, or ''. */
  #barExtra(record: EventModel): string {
    const active = this.#serverPlugins.names;
    if (this.#registry.list('barText', active).length === 0) return '';
    const ctx = this.#bookingContext(record);
    return ctx ? barLine(this.#registry, active, ctx, StringHelper.encodeHtml) : '';
  }

  /** Plugins' lines in a booking's tooltip. */
  #pluginLines(record: EventModel): string[] {
    const active = this.#serverPlugins.names;
    if (this.#registry.list('tooltipLines', active).length === 0) return [];
    const ctx = this.#bookingContext(record);
    return ctx ? tooltipLines(this.#registry, active, ctx, StringHelper.encodeHtml) : [];
  }

  /** The toolbar's buttons: the toolbar actions visible now, in the element's language (spec §10.3). */
  #renderToolbar(): void {
    const ctx = this.#viewContext();
    const actions = this.#registry.list('toolbarActions', this.#serverPlugins.names);
    const shown = ctx && actions.length > 0 ? visibleActions(this.#registry, actions, ctx) : [];
    const items = shown.map((action) => ({
      id: action.id,
      text: this.#t(action.label),
      run: () => {
        const now = this.#viewContext();
        if (now) void runAction(this.#registry, action, now, this.#actionFailed);
      },
    }));
    this.#toolbar.render(items, this.#t('ui.toolbar'));
  }

  /** A plugin's toast; a kind it doesn't know is `info`. */
  #toast(message: unknown, kind: unknown): void {
    const shown: ToastKind = kind === 'warning' || kind === 'error' ? kind : 'info';
    this.#toasts.show(String(message), { kind: shown, closeLabel: this.#t('ui.close') });
  }

  /** A plugin's action failed (it's logged): the user is told something went wrong. */
  #actionFailed = (): void => {
    this.#toast(this.#t('unknown'), 'error');
  };

  // --- Loading -------------------------------------------------------------------------------------------------

  #onRange = ({ new: range }: { new: { startDate: Date; endDate: Date } }): void => {
    const scheduler = this.#scheduler;
    // A year is loaded whole, whatever part of it a narrow element shows.
    this.#visible =
      this.#view === 'year' && scheduler
        ? { start: scheduler.startDate, end: scheduler.endDate }
        : { start: range.startDate, end: range.endDate };
    this.#renderControls(); // the title follows what's visible
    this.#viewSoon();
    clearTimeout(this.#rangeTimer);
    this.#rangeTimer = setTimeout(() => {
      this.#renderToolbar(); // `visible` may depend on the range
      void this.#requestLoad('range');
    }, RANGE_DEBOUNCE_MS);
  };

  /**
   * `range` loads only when the visible range left the loaded window; `reload` always. Waits for open edits and for
   * the bars the user is busy with.
   */
  async #requestLoad(kind: 'range' | 'reload'): Promise<void> {
    if (kind === 'reload') this.#retryPlugins();
    if (this.#busy()) {
      this.#deferredLoad = kind === 'reload' || this.#deferredLoad === 'reload' ? 'reload' : 'range';
      return;
    }
    const options = this.#options;
    const visible = this.#visible;
    if (!options || !visible) return;
    if (kind === 'range' && covers(this.#loaded, visible)) return;
    await this.#load(loadWindow(options.view, visible));
  }

  /** Whether the stores hold the window now: false when the load failed, or a newer load or a teardown won. */
  async #load(window: Range): Promise<boolean> {
    const controller = this.#controller;
    const scheduler = this.#scheduler;
    if (!controller || !scheduler) return false;
    const token = ++this.#loadToken;
    try {
      const asked = this.#groupBy;
      const data = await controller.load(window.start, window.end, {
        locale: this.#options?.locale ?? 'en',
        groupBy: asked,
        noValue: this.#noValue,
      });
      if (token !== this.#loadToken || this.#scheduler !== scheduler) return false;
      const read = controller.timeline;
      if (read) this.#groupBy = this.#known(this.#groupBy, read);
      // The grouping may have changed while the read was on its way, or not be the workspace's.
      const resources =
        this.#groupBy === asked ? data.resources : (controller.rows(this.#groupBy, this.#noValue) ?? data.resources);
      this.#ranges = data.ranges;
      this.#applyActions(scheduler, data.actions);
      await (scheduler.project as ProjectModelCommunity).loadInlineData(this.#storeData(data, scheduler, resources));
      this.#loaded = window;
      this.#syncTranslator(this.#translator.locale);
      this.#snapToFinest();
      this.#repaintRanges();
      this.#startLive();
      this.#renderToolbar();
      if (read) this.#keepKnownFilter(read);
      this.#applyFilter(); // the rows' bars are known now
      this.#renderControls();
      this.#viewSoon();
      return true;
    } catch (error) {
      if (token !== this.#loadToken) return false;
      if (!(error instanceof ProblemError)) console.error(error);
      const problem = error instanceof ProblemError ? error.problem : localProblem('unknown', 0);
      this.#fail('os-error', problem);
      return false;
    }
  }

  /** What the stores load: `resources`, the grouping's rows, with the rows the user collapsed collapsed. */
  #storeData(data: SchedulerData, scheduler: Scheduler, resources: ResourceRow[]) {
    const perEvent = new Map<string, AssignmentRow[]>();
    for (const assignment of data.assignments) {
      const own = perEvent.get(assignment.eventId);
      if (own) own.push(assignment);
      else perEvent.set(assignment.eventId, [assignment]);
    }
    const events = data.events.map((event) => storeEvent(event, perEvent.get(event.id) ?? [], this.#words));
    return { resources: this.#keepCollapsed(scheduler, resources), events, assignments: data.assignments };
  }

  /**
   * The rows of the current grouping, with its groups the user collapsed collapsed: each grouping keeps its own for
   * the element's life (M5 spec §9). Remembers which the stores hold now first.
   */
  #keepCollapsed(scheduler: Scheduler, rows: ResourceRow[]): ResourceRow[] {
    if (this.#storeGrouping !== undefined) this.#collapsed.set(this.#storeGrouping, this.#collapsedRows(scheduler));
    this.#storeGrouping = this.#groupBy;
    const collapsed = this.#collapsed.get(this.#groupBy) ?? new Set<string>();
    this.#expandable = rows.some((row) => (row.children?.length ?? 0) > 0);
    const keep = (list: ResourceRow[]): ResourceRow[] =>
      list.map((row) => ({
        ...row,
        expanded: !collapsed.has(row.id),
        ...(row.children ? { children: keep(row.children) } : {}),
      }));
    return keep(rows);
  }

  /** The rows collapsed in the stores, the ones a filter hides too. */
  #collapsedRows(scheduler: Scheduler): Set<string> {
    const collapsed = new Set<string>();
    const store = scheduler.resourceStore;
    store.traverse(
      (record: Model) => {
        if (!record.isLeaf && !record.isExpanded(store)) collapsed.add(String(record.id));
      },
      undefined,
      undefined,
      { includeFilteredOutRecords: true },
    );
    return collapsed;
  }

  // --- Views, grouping and the filter (M5 spec §8–§10) ----------------------------------------------------------

  #weekStart(): number {
    return WEEK_STARTS[this.#options?.locale ?? 'en'];
  }

  /**
   * The moment the view's period is taken from: the year's start, else half a tick into the visible range, so a tick
   * scrolled partly out of view doesn't count.
   */
  #anchor(): Date | undefined {
    const visible = this.#visible;
    if (!visible) return undefined;
    if (this.#view === 'year') return visible.start;
    const half = (this.#view === 'day' ? HOUR_MS : DAY_MS) / 2;
    return new Date(Math.min(visible.start.getTime() + half, visible.end.getTime()));
  }

  /** Shows `range` in `view`: a year spans its twelve months without infinite scrolling; the rest scroll to its start. */
  #go(view: View, range: Range): void {
    const scheduler = this.#scheduler;
    if (!scheduler) return;
    const changed = view !== this.#view;
    this.#view = view;
    const yearly = view === 'year';
    if (scheduler.infiniteScroll === yearly) scheduler.infiniteScroll = !yearly;
    if (changed) scheduler.viewPreset = { ...viewPreset(view), options: {} };
    if (yearly) scheduler.setTimeSpan(range.start, range.end);
    else void scheduler.scrollToDate(range.start, { block: 'start' });
    this.#visible = range;
    this.#viewMoved = true;
    this.#snapToFinest();
    this.#renderControls();
    this.#viewSoon();
  }

  /** Today: the period of the view that holds today, in the display zone. */
  #today(): void {
    const now = this.#controller?.toDisplay(new Date()) ?? new Date();
    this.#go(this.#view, visibleRange(this.#view, now, this.#weekStart()));
    void this.#requestLoad('range');
  }

  /** Back (-1) and Forward (1): the period before or after the one shown. */
  #stepBy(count: number): void {
    const anchor = this.#anchor();
    if (!anchor) return;
    this.#go(this.#view, step(this.#view, anchor, count, this.#weekStart()));
    void this.#requestLoad('range');
  }

  /** Another view, of the period that holds the one shown. */
  #pickView(view: View): void {
    const anchor = this.#anchor();
    if (!anchor || view === this.#view) return;
    this.#go(view, visibleRange(view, anchor, this.#weekStart()));
    void this.#requestLoad('range');
  }

  /** Our controls, in the element's language. */
  #renderControls(): void {
    const read = this.#controller?.timeline;
    const anchor = this.#anchor();
    const fields = read ? filterFields(read) : [];
    this.#controls.render({
      view: this.#view,
      title: anchor
        ? periodTitle(this.#view, visibleRange(this.#view, anchor, this.#weekStart()), this.#translator)
        : '',
      groupBy: this.#groupBy,
      groupings: [
        { value: 'tree', label: this.#t('ui.group.tree') },
        ...fields.map((field) => ({ value: field.key, label: field.label })),
        { value: 'none', label: this.#t('ui.group.none') },
      ],
      filterCount: filterParts(this.#filter),
      expandable: this.#expandable,
    });
  }

  /** Tells the page the view, its range or the grouping changed, once the changes settle (M5 spec §2.1). */
  #viewSoon(): void {
    clearTimeout(this.#viewTimer);
    this.#viewTimer = setTimeout(() => this.#reportView(), RANGE_DEBOUNCE_MS);
  }

  #reportView(): void {
    const controller = this.#controller;
    const visible = this.#visible;
    const anchor = this.#anchor();
    if (!controller || !visible || !anchor || this.#loaded === undefined) return;
    const detail = {
      view: this.#view,
      date: isoDate(anchor),
      start: controller.fromDisplay(visible.start),
      end: controller.fromDisplay(visible.end),
      groupBy: this.#groupBy,
    };
    const key = JSON.stringify(detail);
    // The first render is no change, unless the user or the page moved the view while it settled.
    const first = this.#reportedView === undefined && !this.#viewMoved;
    this.#viewMoved = false;
    if (key === this.#reportedView) return;
    this.#reportedView = key;
    if (!first) emit(this, 'os-view-change', detail);
  }

  /** The grid's tree feature: Expand all and Collapse all. */
  #tree(): { expandAll(): Promise<void>; collapseAll(): Promise<void> } | undefined {
    return this.#scheduler as unknown as { expandAll(): Promise<void>; collapseAll(): Promise<void> } | undefined;
  }

  /** The name of the group of resources without a value, e.g. "No Department". */
  #noValue = (label: string): string => this.#t('ui.group.no_value', { label });

  /** `wanted`, if the read's resources have it to group by; else the tree, with a warning once. */
  #known(wanted: GroupBy, read: Timeline): GroupBy {
    const known = knownGrouping(wanted, filterFields(read));
    if (known !== wanted && this.#warnedGroup !== wanted) {
      this.#warnedGroup = wanted;
      console.warn(
        `<os-timeline> can't group by "${wanted}": no resource field of the workspace that isn't private has that key. It shows the workspace tree.`,
      );
    }
    return known;
  }

  /** Shows the rows of another grouping, from the last read: no request (M5 spec §9). */
  async #regroup(wanted: GroupBy): Promise<void> {
    const controller = this.#controller;
    const read = controller?.timeline;
    const groupBy = read ? this.#known(wanted, read) : wanted;
    if (groupBy === this.#groupBy) {
      this.#renderControls(); // the picker goes back to the grouping shown
      return;
    }
    this.#groupBy = groupBy;
    this.#viewMoved = true;
    const scheduler = this.#scheduler;
    const rows = controller?.rows(groupBy, this.#noValue);
    if (scheduler && rows) {
      // Bars stay: the resource rows keep their resource ids (docs/bryntum.md).
      await scheduler.resourceStore.loadDataAsync(this.#keepCollapsed(scheduler, rows));
      this.#applyFilter();
    }
    this.#renderControls();
    this.#viewSoon();
  }

  /** The filter's choices: the fields of the tree's resource types, and the workspace's booking types. */
  #filterChoices(): FilterChoices {
    const read = this.#controller?.timeline;
    return read ? { fields: filterFields(read), types: read.booking_types } : { fields: [], types: [] };
  }

  /** The user changed the filter in the panel. */
  /**
   * A read of another workspace keeps the parts of the filter it knows: the text, "Only mine", and its own fields
   * and types. Other workspaces' types and fields would hide everything, for a reason the panel can't show; the page
   * hears what's left.
   */
  #keepKnownFilter(read: Timeline): void {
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
      ...(fields.length > 0 ? { fields: Object.fromEntries(fields) } : {}),
      ...(bookingTypes.length > 0 ? { bookingTypes } : {}),
    });
    if (JSON.stringify(kept) === JSON.stringify(cleanFilter(filter))) return; // the same, in the same order
    this.#filter = kept;
    this.#panel.sync(kept);
    emit(this, 'os-filter-change', { filter: structuredClone(kept) as Filter });
  }

  #userFilter(filter: Filter): void {
    this.#filter = filter;
    this.#applyFilter();
    this.#renderControls();
    emit(this, 'os-filter-change', { filter: structuredClone(filter) as Filter });
  }

  /** Whether the filter waits: a drag or resize holds a bar, or an edit is on its way to the server. */
  #filterWaits(): boolean {
    return this.#dragHold !== undefined || this.#resizeHold !== undefined || this.#pendingEdits > 0;
  }

  #refilterIfPending(): void {
    if (!this.#refilterPending || this.#filterWaits()) return;
    this.#refilterPending = false;
    this.#applyFilter();
  }

  /** A change to the bars applies the filter again, once the change is done. */
  #refilterSoon = ({ action }: { action?: string } = {}): void => {
    if (action === 'filter' || action === 'sort' || action === 'group' || isEmptyFilter(this.#filter)) return;
    if (this.#refilterQueued) return;
    this.#refilterQueued = true;
    queueMicrotask(() => {
      this.#refilterQueued = false;
      this.#applyFilter();
    });
  };

  /**
   * The filter through the stores (M5 spec §8.1), not the paid EventFilter: bars by type and "Only mine", rows by their
   * names, fields and the bars they hold. Bryntum keeps a group row while a row inside it shows (docs/bryntum.md). A bar
   * being drawn always shows; the form is open on it.
   */
  #applyFilter(): void {
    const scheduler = this.#scheduler;
    const read = this.#controller?.timeline;
    if (!scheduler || !read) return;
    if (this.#filterWaits()) {
      this.#refilterPending = true;
      return;
    }
    const filter = compileFilter(this.#filter, { userId: read.user.id, textFields: textFieldKeys(read) });
    const bookings = this.#filterBookings(scheduler);
    const events = scheduler.eventStore;
    if (this.#filter.bookingTypes !== undefined || this.#filter.mine === true) {
      events.filter({
        id: FILTER_ID,
        filterBy: (record: Model) =>
          (record as EventModel).isCreating ||
          filter.bookingShown(bookings.byEvent.get(String(record.id)) ?? this.#filterBooking(scheduler, record, [])),
      });
    } else if (events.filters.getBy('id', FILTER_ID)) {
      events.removeFilter(FILTER_ID);
    }
    const rows = scheduler.resourceStore;
    if (filter.rowsActive) {
      rows.filter({
        id: FILTER_ID,
        // A group row shows while a row inside it does; it never matches by itself.
        filterBy: (record: Model) =>
          isBookable(record) &&
          filter.rowShown(
            { name: String(record.get('name') ?? ''), fields: record.get('fields') ?? {}, bookable: true },
            bookings.byResource.get(String(record.get('resourceId') ?? record.id)) ?? [],
          ),
      });
    } else if (rows.filters.getBy('id', FILTER_ID)) {
      rows.removeFilter(FILTER_ID);
    }
  }

  /** What the filter reads of every bar, by bar and by the resources it's on. */
  #filterBookings(scheduler: Scheduler): {
    byEvent: Map<string, FilterBooking>;
    byResource: Map<string, FilterBooking[]>;
  } {
    const resourcesOf = new Map<string, string[]>();
    for (const assignment of scheduler.assignmentStore.allRecords as AssignmentModel[]) {
      const eventId = String(assignment.eventId);
      const list = resourcesOf.get(eventId) ?? [];
      list.push(String(assignment.resourceId));
      resourcesOf.set(eventId, list);
    }
    const byEvent = new Map<string, FilterBooking>();
    const byResource = new Map<string, FilterBooking[]>();
    for (const [eventId, resources] of resourcesOf) {
      const record = scheduler.eventStore.getById(eventId) as Model | undefined;
      if (!record) continue;
      const booking = this.#filterBooking(scheduler, record, resources);
      byEvent.set(eventId, booking);
      for (const resourceId of resources) {
        const list = byResource.get(resourceId) ?? [];
        list.push(booking);
        byResource.set(resourceId, list);
      }
    }
    return { byEvent, byResource };
  }

  /** A bar as the filter reads it; a busy, private or other workspace's block follows its row. */
  #filterBooking(scheduler: Scheduler, record: Model, resources: readonly string[]): FilterBooking {
    if (isInertRecord(record)) return { kind: 'block', resourceUserIds: [] };
    const userOf = (id: string) => (scheduler.resourceStore.getById(id) as Model | undefined)?.get('userId') ?? null;
    return {
      kind: 'booking',
      bookingTypeId: record.get('bookingTypeId'),
      description: record.get('description'),
      bookedFor: record.get('bookedFor'),
      createdBy: record.get('createdBy'),
      resourceUserIds: resources.map(userOf),
    };
  }

  // --- Edits -------------------------------------------------------------------------------------------------

  #onDrop = ({ context }: { context: DropContext }): void => {
    context.async = true;
    const record = context.eventRecord;
    const drag = this.#scheduler?.features.eventDrag as { mode?: string } | undefined;
    if (isInertRecord(record) || drag?.mode === 'copy' || !isBookable(context.newResource)) {
      context.finalize(false); // copies aren't supported yet; inert bars and groups never move
      return;
    }
    const from = context.resourceRecord?.id;
    const to = context.newResource?.id;
    const swap = from !== undefined && to !== undefined && from !== to;
    void this.#edit(
      (controller) =>
        controller.move(String(record.id), {
          start: context.startDate,
          end: context.endDate,
          ...(swap ? { fromResourceId: String(from), toResourceId: String(to) } : {}),
        }),
      (ok) => context.finalize(ok),
      { held: String(record.id) },
    );
  };

  /**
   * Bryntum refuses a drop on a resource the booking already has by itself (it never assigns one event twice to a
   * resource), before `beforeEventDropFinalize`. Say why, as the server would have.
   */
  #onDropRefused = ({
    valid,
    context,
    resourceRecord,
    eventRecords,
  }: {
    valid: boolean;
    context?: { newResource?: ResourceModel };
    resourceRecord?: ResourceModel;
    eventRecords?: EventModel[];
  }): void => {
    const target = context?.newResource;
    const [record] = eventRecords ?? [];
    if (valid || !target || !record || target.id === resourceRecord?.id) return;
    if (!record.resources.some((resource) => resource.id === target.id)) return;
    this.#reject({ ok: false, problem: localProblem('booking.duplicate_resource'), reload: false });
  };

  #onResize = ({ context }: { context: FinalizeContext }): void => {
    context.async = true;
    const id = String(context.eventRecord.id);
    void this.#edit(
      (controller) => controller.move(id, { start: context.startDate, end: context.endDate }),
      (ok) => context.finalize(ok),
      { held: id },
    );
  };

  /** Drawing a booking only opens the form (M5 spec §6); saving it there creates the booking. */
  #onDragCreate = ({
    context,
    eventRecord,
    resourceRecord,
  }: {
    context: FinalizeContext;
    eventRecord: EventModel;
    resourceRecord?: ResourceModel;
  }): void => {
    if (!isBookable(resourceRecord)) {
      context.async = true;
      context.finalize(false);
      return;
    }
    this.#markDrawn(eventRecord);
  };

  /** A drawn bar shows as the workspace's first type until the form says otherwise. */
  #markDrawn(record: EventModel): void {
    const [type] = this.#controller?.bookingTypes ?? [];
    if (type) record.set({ bookingTypeId: type.id, name: type.name, eventColor: type.color });
  }

  #onBarKey = ({ eventRecords, event }: { eventRecords: EventModel[]; event: KeyboardEvent }): void => {
    if (event.key !== 'Enter' || event.defaultPrevented) return;
    const record = this.#scheduler?.resolveEventRecord(event) ?? eventRecords[0]; // the focused bar, else the selected
    if (!record) return;
    event.preventDefault();
    this.#openBooking(record);
  };

  /** Drawing starts: what follows is a drawn range, not a double click. */
  #onDrawStart = (): void => {
    this.#doubleClicked = false;
    this.#snapToFinest();
  };

  /**
   * A double click on an empty spot creates a booking there (docs/bryntum.md): not on a group row, and only for a user
   * who may book here.
   */
  #onAutoCreate = ({ resourceRecord }: { resourceRecord?: ResourceModel }): boolean => {
    const creates = this.#canBook && isBookable(resourceRecord);
    this.#doubleClicked = creates;
    return creates;
  };

  /**
   * Bryntum made a bar, drawn or double-clicked: it stays while the form for the new booking is open. A double-clicked
   * one's booking lasts one step of its type's grid, which the form gives an end that isn't after the start.
   */
  #onCreated = ({ eventRecord, resourceRecord }: { eventRecord: EventModel; resourceRecord?: ResourceModel }) => {
    const controller = this.#controller;
    const doubleClicked = this.#doubleClicked;
    this.#doubleClicked = false;
    const start = eventRecord.startDate;
    const end = eventRecord.endDate;
    if (!controller || !resourceRecord || !(start instanceof Date) || !(end instanceof Date)) {
      this.#removeBooking(String(eventRecord.id));
      return;
    }
    this.#markDrawn(eventRecord);
    const draft = drawnDraft({
      typeId: controller.bookingTypes[0]?.id,
      resourceId: String(resourceRecord.id),
      start,
      end: doubleClicked ? start : end,
      toUtc: (shown) => controller.fromDisplay(shown),
    });
    this.#openForm({ draft }, eventRecord);
  };

  /** A booking's form: read-only when the user may not update it (the form decides); nothing for other bars. */
  #openBooking(record: EventModel): void {
    if (isInertRecord(record) || !this.#controller?.known(String(record.id))) return;
    this.#openForm({ bookingId: String(record.id) });
  }

  /**
   * Opens the form in a sheet (M5 spec §6), with the timeline's read as its context. While it's open, the booking's
   * live changes and loads wait: a load would replace the stores, and with them a drawn bar. However it closes, a
   * drawn bar the form didn't save goes, and the waits end.
   */
  #openForm(request: FormRequest, drawn?: EventModel): void {
    const controller = this.#controller;
    if (!controller || this.#sheet) {
      if (drawn) this.#removeBooking(String(drawn.id));
      return;
    }
    const registry = this.ownerDocument.defaultView?.customElements ?? customElements;
    if (!registry.get('os-booking-form')) registry.define('os-booking-form', OsBookingForm);
    const release = 'bookingId' in request ? this.#hold(request.bookingId) : () => undefined;
    const busy = this.#busyUntil();
    let saved = false;
    const sheet = openBookingForm({
      host: this.#root,
      locale: this.#translator.locale,
      registry: this.#registry,
      context: { controller, timeline: controller.timeline },
      request,
      saved: (detail) => {
        saved = true;
        void this.#formSaved(detail, drawn).catch((error: unknown) => console.error(error));
      },
      deleted: (detail) => {
        this.#removeBooking(detail.id);
        emit(this, 'os-booking-deleted', detail);
      },
      // A series write adds and removes occurrences its answer doesn't list: the view reads its window again. A bar
      // drawn for a new series goes when the sheet closes; the reload brings the occurrences.
      seriesSaved: (detail) => {
        void this.reload().catch((error: unknown) => console.error(error));
        emit(this, 'os-series-saved', detail);
      },
      seriesDeleted: (detail) => {
        void this.reload().catch((error: unknown) => console.error(error));
        emit(this, 'os-series-deleted', detail);
      },
      failed: (detail) => emit(this, 'os-error', detail),
    });
    this.#sheet = sheet;
    void sheet.closed.then(() => {
      if (this.#sheet === sheet) this.#sheet = undefined;
      if (drawn && !saved) this.#removeBooking(String(drawn.id));
      release();
      busy();
    });
  }

  /**
   * The form saved a booking, an edit or a status change: the server's version takes the bar's place (a drawn bar's
   * too), or the bar goes when the booking no longer shows (declined, cancelled); then the page hears of it.
   */
  async #formSaved(detail: OsTimelineEventMap['os-booking-saved'], drawn?: EventModel): Promise<void> {
    const { warnings: _warnings, usage: _usage, ...booking } = detail.booking;
    if (drawn && drawn.id !== booking.id) this.#removeBooking(String(drawn.id));
    if (isShown(booking.status)) await this.#applyBooking(booking);
    else this.#removeBooking(booking.id);
    this.#warn(detail.warnings);
    emit(this, 'os-booking-saved', detail);
  }

  #typeOf(typeId: unknown): BookingType | undefined {
    return this.#controller?.bookingTypes.find((type) => type.id === typeId);
  }

  /** Whether the timeline shows the workspace's zone, whose days day-based types are made of. */
  #showsWorkspaceZone(): boolean {
    const controller = this.#controller;
    return controller?.workspaceZone !== undefined && controller.zone === controller.workspaceZone;
  }

  #onDelete = ({ eventRecords, context }: { eventRecords: EventModel[]; context: DeleteContext }): boolean => {
    const [record] = eventRecords;
    if (eventRecords.length !== 1 || !record || isInertRecord(record)) return false;
    if (record.isCreating) return true; // still being drawn: not on the server yet
    const id = String(record.id);
    const controller = this.#controller;
    if (!controller) return false;
    this.#pendingEdits++;
    const release = this.#hold(id);
    void controller
      .remove(id)
      .then((result) => {
        context.finalize(result.ok);
        if (result.ok) emit(this, 'os-booking-deleted', { id });
        else this.#reject(result);
      })
      .finally(() => {
        release();
        this.#editDone();
      });
    return false;
  };

  /**
   * Approve, decline or cancel (M2 spec §5.2): asks for an optional comment, then sends it. A booking that still shows
   * takes the server's version (approved: no longer hatched); a declined or cancelled one leaves the timeline. Either
   * way `os-booking-saved` tells the host the new status.
   */
  async #changeStatus(action: StatusAction, record: EventModel): Promise<void> {
    if (isInertRecord(record) || record.isCreating) return;
    const id = String(record.id);
    // The user decides on the booking as it shows: its live changes wait for the dialog and the answer.
    const release = this.#hold(id);
    try {
      const answer = await askComment(
        this.#root,
        dialogTexts(action, (code) => this.#t(code)),
      );
      const controller = this.#controller;
      if (!answer || !controller) return;
      this.#pendingEdits++;
      try {
        const result = await controller[action](id, answer.comment);
        if (!result.ok) {
          this.#reject(result);
          return;
        }
        if (result.shown) await this.#applyBooking(result.booking);
        else this.#removeBooking(id);
        emit(this, 'os-booking-saved', { booking: result.booking, warnings: [], created: false });
      } catch (error) {
        this.#reject({ ok: false, problem: localProblem('unknown', 0), reload: true });
        console.error(error);
      } finally {
        this.#editDone();
      }
    } finally {
      release();
    }
  }

  /** A booking that no longer shows leaves the event and assignment stores. */
  #removeBooking(id: string): void {
    const scheduler = this.#scheduler;
    if (!scheduler) return;
    const { eventStore, assignmentStore } = scheduler;
    const assignments = assignmentStore.query(
      (record: Model) => String((record as AssignmentModel).eventId) === id,
    ) as AssignmentModel[];
    if (assignments.length > 0) assignmentStore.remove(assignments);
    const event = eventStore.getById(id);
    if (event) eventStore.remove(event);
  }

  /** Sends a drag or a resize, then lets Bryntum keep or revert it, then brings the stores in line with the answer. */
  async #edit(
    send: (controller: TimelineController) => Promise<EditResult>,
    finalize: (ok: boolean) => void,
    options: Settling = {},
  ): Promise<void> {
    const controller = this.#controller;
    if (!controller) {
      finalize(false);
      return;
    }
    this.#pendingEdits++;
    const release = options.held === undefined ? undefined : this.#hold(options.held);
    try {
      const result = await send(controller);
      if (!result.ok) {
        finalize(false);
        this.#reject(result);
        return;
      }
      const { warnings: _warnings, ...booking } = result.booking;
      await this.#settle(finalize, booking);
      this.#warn(result.warnings);
      emit(this, 'os-booking-saved', {
        booking: result.booking,
        warnings: result.warnings,
        created: false,
      });
    } catch (error) {
      finalize(false);
      this.#reject({ ok: false, problem: localProblem('unknown', 0), reload: true });
      console.error(error);
    } finally {
      release?.();
      this.#editDone();
    }
  }

  #editDone(): void {
    this.#pendingEdits--;
    this.#refilterIfPending();
    this.#loadIfIdle();
  }

  /** Whether an edit is open, or the user is busy with a bar: loads wait. */
  #busy(): boolean {
    return this.#pendingEdits > 0 || this.#holding > 0;
  }

  /** Once nothing keeps loads waiting: what waited for that, and the load that did. */
  #loadIfIdle(): void {
    if (this.#busy()) return;
    for (const wake of this.#idleWaiters.splice(0)) wake();
    if (!this.#deferredLoad) return;
    const kind = this.#deferredLoad;
    this.#deferredLoad = undefined;
    void this.#requestLoad(kind);
  }

  /** Lets Bryntum keep its edit, then shows the server's version of the booking. */
  async #settle(finalize: (ok: boolean) => void, booking: Booking): Promise<void> {
    finalize(true);
    await this.#applyBooking(booking);
  }

  /** The server's version of a booking replaces whatever Bryntum shows for it. */
  async #applyBooking(booking: Booking, provisional?: EventModel): Promise<void> {
    const controller = this.#controller;
    if (controller) await this.#putRows(controller.rowsFor(booking), provisional);
  }

  /**
   * A bar's rows from the server replace whatever Bryntum shows for it. `provisional` is the bar a new booking was
   * drawn as; it gives way. A bar that changes kind (a booking that turns private) starts afresh, so no field of the
   * old kind stays.
   */
  async #putRows(rows: BookingRows, provisional?: EventModel): Promise<void> {
    const scheduler = this.#scheduler;
    if (!scheduler) return;
    const { eventStore, assignmentStore } = scheduler;
    const id = rows.event.id;
    if (provisional && provisional.id !== id) eventStore.remove(provisional);
    const { startDate, endDate, ...event } = storeEvent(rows.event, rows.assignments, this.#words);
    let existing = eventStore.getById(id) as EventModel | undefined;
    if (existing && existing.get('kind') !== event.kind) {
      this.#removeBooking(id);
      existing = undefined;
    }
    if (existing) existing.set(event);
    else eventStore.add({ ...event, startDate, endDate });
    const wanted = new Map(rows.assignments.map((row) => [String(row.id), String(row.resourceId)]));
    // A row stays when the server has it, by id, on the same resource. A drag moves its row to the new resource in
    // place, keeping the old id, so that row goes too and the server's takes its place.
    const stale = (
      assignmentStore.query((record: Model) => String((record as AssignmentModel).eventId) === id) as AssignmentModel[]
    ).filter((assignment) => wanted.get(String(assignment.id)) !== String(assignment.resourceId));
    // Bryntum removes a bar whose last row goes (removeUnassignedEvent, read at each removal and not in its types;
    // docs/bryntum.md): not while its rows change.
    const unassigned = eventStore as unknown as { removeUnassignedEvent: boolean };
    const removes = unassigned.removeUnassignedEvent;
    unassigned.removeUnassignedEvent = false;
    try {
      if (stale.length > 0) assignmentStore.remove(stale);
      assignmentStore.add(rows.assignments.filter((row) => !assignmentStore.getById(row.id)));
    } finally {
      unassigned.removeUnassignedEvent = removes;
    }
    // Past the engine, which may still hold Bryntum's own version of the edit (docs/bryntum.md).
    if (existing) await putTimes(scheduler.project as ProjectModelCommunity, existing, startDate, endDate);
  }

  // --- Live updates (M3 spec §6.6) -----------------------------------------------------------------------------

  /**
   * Follows the workspace's stream while the element is on a page, its tab shows and `live` is on, once a load said
   * where from. A hidden tab lets its stream go: browsers allow six connections per host over HTTP/1.1.
   */
  #startLive(): void {
    const controller = this.#controller;
    const after = controller?.lastSeq;
    if (!controller || after === undefined || !this.#options?.live || !this.isConnected) return;
    if (this.ownerDocument.visibilityState === 'hidden') return;
    if (this.#live?.controller === controller) return;
    this.#stopLive();
    const live = { controller, stop: new AbortController() };
    this.#live = live;
    const current = () => this.#live === live;
    subscribe(
      controller.client,
      controller.workspaceId,
      {
        ops: (seq, ops) => {
          if (current()) this.#applyChange(controller, controller.apply(seq, ops));
        },
        status: (online) => {
          if (current()) this.#showOffline(!online);
        },
        resync: () => this.#resync(controller),
        end: (ending, problem) => {
          if (!current()) return;
          this.#live = undefined; // a later load tries again
          this.#showOffline(false);
          this.#fail('os-error', problem ?? endingProblem(ending));
        },
      },
      { after, signal: live.stop.signal },
    ).catch((error: unknown) => console.error(error));
  }

  #stopLive(): void {
    this.#live?.stop.abort();
    this.#live = undefined;
    this.#showOffline(false);
  }

  /** The tab was hidden, or shows again: the stream goes, or comes back and catches up after the last change. */
  #onVisibility = (): void => {
    if (this.ownerDocument.visibilityState === 'hidden') this.#stopLive();
    else this.#startLive();
  };

  /**
   * The stream restarted (M3 spec §6.5): once the user is done with the bars they hold and edits are answered, loads
   * the timeline again, which also brings changes to the host's own rules, and the stream goes on after it.
   */
  async #resync(controller: TimelineController): Promise<number> {
    if (this.#busy()) await new Promise<void>((resolve) => this.#idleWaiters.push(resolve));
    const options = this.#options;
    const visible = this.#visible;
    if (controller !== this.#controller || !options || !visible) throw new Error('the timeline changed');
    this.#retryPlugins();
    if (!(await this.#load(loadWindow(options.view, visible)))) throw new Error('the timeline did not load');
    const seq = controller.lastSeq;
    if (seq === undefined) throw new Error('the timeline did not load');
    return seq;
  }

  /** Brings the stores in line with a live change from `controller`, if it's still the element's. */
  #applyChange(controller: TimelineController, change: LiveChange): void {
    if (controller !== this.#controller || !this.#scheduler) return;
    for (const id of change.remove) this.#removeBooking(id);
    for (const rows of change.put) void this.#putRows(rows).catch((error: unknown) => console.error(error));
    if (change.reload.length > 0) this.#reloadSoon.call();
  }

  /** Keeps a booking as the view shows it until the returned function is called (once is enough; more do nothing). */
  #hold(id: string): () => void {
    const controller = this.#controller;
    if (!controller) return () => undefined;
    controller.hold(id);
    this.#holding++;
    let held = true;
    return () => {
      if (!held) return;
      held = false;
      this.#holding--;
      this.#applyChange(controller, controller.release(id));
      this.#loadIfIdle();
    };
  }

  /** Keeps loads waiting until the returned function is called (once is enough; more do nothing). */
  #busyUntil(): () => void {
    this.#holding++;
    let busy = true;
    return () => {
      if (!busy) return;
      busy = false;
      this.#holding--;
      this.#loadIfIdle();
    };
  }

  /** Holds the bars of `records` that are bookings on the server; returns the release of them all. */
  #holdAll(records: readonly EventModel[]): () => void {
    const releases = records
      .filter((record) => !record.isCreating && !isInertRecord(record))
      .map((record) => this.#hold(String(record.id)));
    return () => {
      for (const release of releases) release();
    };
  }

  #holdDrag = ({ eventRecords }: { eventRecords?: EventModel[] }): void => {
    this.#releaseDrag();
    this.#dragHold = this.#holdAll(eventRecords ?? []);
  };

  #releaseDrag = (): void => {
    const release = this.#dragHold;
    this.#dragHold = undefined;
    release?.();
    this.#refilterIfPending();
  };

  #holdResize = ({ eventRecord }: { eventRecord?: EventModel }): void => {
    this.#releaseResize();
    this.#resizeHold = this.#holdAll(eventRecord ? [eventRecord] : []);
  };

  #releaseResize = (): void => {
    const release = this.#resizeHold;
    this.#resizeHold = undefined;
    release?.();
    this.#refilterIfPending();
  };

  /** The "offline" mark, in the element's language; its title says what it means. */
  #showOffline(on: boolean): void {
    this.#offline.textContent = this.#t('ui.offline');
    this.#offline.title = this.#t('ui.offline_detail');
    this.#offline.hidden = !on;
  }

  // --- Ranges, the current time and snapping -------------------------------------------------------------------

  /**
   * Puts the row's layer first in its time-axis cell, behind the bookings (docs/bryntum.md), and paints it. Rows that
   * render while the scheduler is being built hold no data yet; the first load renders them again.
   */
  #paintRow(row: Row, rowId: string): void {
    const scheduler = this.#scheduler;
    if (!scheduler) return;
    const cell = row.getCell(scheduler.timeAxisColumn.id);
    if (!cell) return;
    let layer = cell.firstElementChild as HTMLElement | null;
    if (!layer?.classList.contains('os-ranges')) {
      layer = cell.ownerDocument.createElement('div');
      layer.className = 'os-ranges';
      cell.prepend(layer);
    }
    layer.dataset.row = rowId;
    this.#paintLayer(scheduler, layer);
  }

  #paintLayer(scheduler: Scheduler, layer: HTMLElement): void {
    const { startDate, endDate } = scheduler.timeAxis;
    layer.innerHTML = rangesHtml(
      this.#ranges[layer.dataset.row ?? ''] ?? [],
      { start: startDate, end: endDate },
      (date) => scheduler.getCoordinateFromDate(date, true),
      this.#controller?.toDisplay(new Date()),
      this.#t('ui.now'),
    );
  }

  /** Every row's layer again: after a load, and every minute for the current-time line. Bryntum's rows stay as they are. */
  #repaintRanges = (): void => {
    const scheduler = this.#scheduler;
    if (!scheduler) return;
    for (const layer of this.#root.querySelectorAll<HTMLElement>('.os-ranges')) this.#paintLayer(scheduler, layer);
  };

  /** The name of the holiday, exception or blocked period under the pointer, encoded, or nothing. */
  #rangeText(date: Date, domEvent: Event | undefined, resource: ResourceModel | undefined): string {
    const scheduler = this.#scheduler;
    if (!scheduler || !resource) return '';
    // Bryntum rounds `date` down to the time resolution; the pointer's own time is exact.
    const exact = (domEvent && scheduler.getDateFromDomEvent(domEvent)) || date;
    const range = rangeAt(this.#ranges[String(resource.id)] ?? [], exact);
    if (!range) return '';
    return StringHelper.encodeHtml(range.kind === 'blocked' ? this.#t('ui.blocked', { name: range.name }) : range.name);
  }

  /** The view's own resolution, for types without a grid. */
  #presetResolution(): Resolution | undefined {
    const preset = this.#scheduler?.viewPreset as ViewPreset | undefined;
    return preset?.timeResolution as Resolution | undefined;
  }

  #setResolution(resolution: Resolution | undefined): void {
    const scheduler = this.#scheduler;
    const wanted = resolution ?? this.#presetResolution();
    if (!scheduler || !wanted) return;
    const current = scheduler.timeResolution;
    if (typeof current === 'object' && current.unit === wanted.unit && current.increment === wanted.increment) return;
    scheduler.timeResolution = { unit: wanted.unit, increment: wanted.increment };
  }

  /** A drag or resize snaps to its booking's type (M2 spec §10.4). */
  #snapToType = ({ eventRecord }: { eventRecord: EventModel }): void => {
    const type = this.#typeOf(eventRecord.get('bookingTypeId'));
    this.#setResolution(type && resolutionFor(gridOf(type)));
  };

  /** Drawing snaps to the finest grid among the workspace's types. */
  #snapToFinest = (): void => {
    if (this.#view === 'year') this.#setResolution(YEAR_RESOLUTION);
    else this.#setResolution(resolutionFor(finestGrid(this.#controller?.bookingTypes ?? [])));
  };

  #warn(warnings: readonly Warning[]): void {
    if (warnings.length === 0) return;
    const text = warnings.map((warning) => this.#t(warning.code, warning.params)).join('\n');
    this.#toasts.show(text, { kind: 'warning', closeLabel: this.#t('ui.close') });
  }

  #reject(failure: Failure): void {
    this.#fail('os-booking-rejected', failure.problem);
    if (!failure.reload) return;
    void this.#requestLoad('reload');
  }

  #fail(type: 'os-booking-rejected' | 'os-error', problem: Problem): void {
    const message = this.#translator.formatProblem(problem);
    this.#toasts.show(message, { kind: 'error', closeLabel: this.#t('ui.close') });
    emit(this, type, { problem, message });
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'os-timeline': OsTimeline;
  }
  interface HTMLElementEventMap {
    'os-booking-saved': CustomEvent<OsTimelineEventMap['os-booking-saved']>;
    'os-booking-deleted': CustomEvent<OsTimelineEventMap['os-booking-deleted']>;
    'os-booking-rejected': CustomEvent<OsTimelineEventMap['os-booking-rejected']>;
    'os-error': CustomEvent<OsTimelineEventMap['os-error']>;
  }
}
