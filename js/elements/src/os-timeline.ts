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
 * tooltip lines, items in the booking menu, and buttons in a toolbar of our own above the timeline, which shows only
 * when it has buttons. Their texts, and the server plugins' (`GET /v1/plugins`), join the element's messages.
 */
import { LocaleManager, type MenuItemEntry, type Model, Store, StringHelper } from '@bryntum/core-community';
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
  createApiClient,
  createTranslator,
  type DialogOptions,
  defaultRegistry,
  type EditResult,
  type Failure,
  finestGrid,
  gridOf,
  isZone,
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
  TimelineController,
  type Translator,
  type ViewContext,
  type Warning,
  type WorkspaceAction,
} from '@open-scheduler/core';
import { ensureIconFont, styleSheet } from './assets';
import { barHtml, isInert, markerLines, privateName, workspaceLine } from './bar';
import { askComment } from './comment';
import { barLine, runAction, tooltipLines, visibleActions } from './contributions';
import { daysFields, daysText, refitFields, type Span, spanFromFields } from './days';
import { openDialog } from './dialog';
import { createInput, type EditorValues, followTypeDefault, updatePatch } from './edits';
import { emit, type OsTimelineEventMap } from './events';
import { endingProblem, Throttle } from './live';
import { ATTRIBUTES, readOptions, type TimelineOptions, type View } from './options';
import { covers, loadWindow, type Range, visibleRange } from './range';
import { type Resolution, rangeAt, rangesHtml, resolutionFor } from './ranges';
import { allowedOf, BRYNTUM_ITEMS, dialogTexts, MENU_ITEMS, STATUS_ACTIONS, statusItems } from './status';
import { storeEvent } from './store';
import { putTimes } from './times';
import { type ToastKind, Toasts } from './toast';
import { Toolbar } from './toolbar';

export type HeaderSource = () => Record<string, string> | Promise<Record<string, string>>;

const PRESETS: Record<View, { base: string; tickWidth?: number }> = {
  week: { base: 'dayAndWeek' },
  month: { base: 'dayAndMonth', tickWidth: 40 },
};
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

interface SaveContext {
  async?: boolean;
  finalize: (ok: boolean) => void;
}

interface DeleteContext {
  finalize: (ok: boolean) => void;
}

interface TypeChange {
  value: unknown;
  oldValue: unknown;
  userAction?: boolean;
}

/** The event editor, a Bryntum popup: whether it saves, deletes, cancels or is closed by code, it hides. */
interface EditorPopup {
  widgetMap: EditorFields;
  on: (event: 'hide', handler: () => void) => void;
}

interface EditorFields {
  typeField?: { label: string; on: (event: 'change', handler: (change: TypeChange) => void) => void };
  descriptionField?: { label: string };
  amountField?: { label: string; placeholder: string; hidden: boolean; value: number | null };
  /** Bryntum's date fields, each partnered with a time field: the two share one full Date. */
  startDateField?: { value: Date | null };
  endDateField?: { value: Date | null };
  startTimeField?: { hidden: boolean; step: unknown };
  endTimeField?: { hidden: boolean; step: unknown };
}

/**
 * How an accepted edit settles: `provisional` is the bar a new booking was drawn as; `fromEditor`, saved there; `held`,
 * the booking whose live changes wait until the answer is in.
 */
interface Settling {
  provisional?: EventModel;
  fromEditor?: boolean;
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
  /** The booking types of the workspace, for the editor's type field. */
  readonly #types = new Store({ data: [] });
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
  /** The booking in the editor, and the editors whose type field we listen to. */
  #editing: EventModel | undefined;
  readonly #watchedEditors = new WeakSet<object>();
  /** For a booking in the editor: its fields as the editor opened, and its times. Undefined for a new booking. */
  #opened: { fields: Span; span: Span } | undefined;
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
  /** Holds on the bars the user drags, resizes, edits or changes, and the open editor: their changes and loads wait. */
  #holding = 0;
  #dragHold: (() => void) | undefined;
  #resizeHold: (() => void) | undefined;
  #editorHold: (() => void) | undefined;
  /** What waits until nothing keeps loads waiting: a resync of the stream. */
  readonly #idleWaiters: Array<() => void> = [];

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
    this.#releaseEditor();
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
  #upgrade(name: 'registry' | 'getHeaders'): void {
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
    const visible = visibleRange(options.view, options.date, WEEK_STARTS[options.locale]);
    const moved =
      before === undefined ||
      before.view !== options.view ||
      before.date.getTime() !== options.date.getTime() ||
      before.locale !== options.locale;
    if (!this.#scheduler) {
      this.#scheduler = this.#createScheduler(options.view, visible);
    } else if (moved) {
      this.#scheduler.viewPreset = { ...PRESETS[options.view], options: {} };
      void this.#scheduler.scrollToDate(visible.start, { block: 'start' });
    }
    if (moved || this.#loaded === undefined) this.#visible = visible;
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
      infiniteScroll: true,
      // Drags and resizes snap while they move, to the booking type's grid (M2 spec §10.4).
      snap: true,
      viewPreset: PRESETS[view],
      startDate: visible.start,
      endDate: visible.end,
      visibleDate: { date: visible.start, block: 'start' },
      resourceStore: { tree: true },
      listeners: {
        // In the config, so every row gets its layer. Its `source` is the grid's row manager (docs/bryntum.md).
        renderRow: ({ row, record }: { row: Row; record: Model }) => this.#paintRow(row, String(record.id)),
      },
      columns: [{ type: 'tree', field: 'name', text: this.#t('ui.name'), width: 220, editable: false }],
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
            ...this.#statusMenuItems(),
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
        eventEdit: {
          items: {
            nameField: null,
            resourceField: null,
            typeField: {
              type: 'combo',
              name: 'bookingTypeId',
              label: this.#t('ui.type'),
              weight: 50,
              store: this.#types,
              valueField: 'id',
              displayField: 'name',
              editable: false,
              required: true,
            },
            descriptionField: { type: 'textarea', name: 'description', label: this.#t('ui.description'), weight: 700 },
            amountField: { type: 'number', name: 'amount', label: this.#t('ui.amount'), weight: 750, min: 0 },
          },
        },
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
      beforeAutoCreate: ({ resourceRecord }: { resourceRecord?: ResourceModel }) =>
        this.#canBook && isBookable(resourceRecord),
      beforeEventEdit: ({ eventRecord }: { eventRecord: EventModel }) => !isInertRecord(eventRecord),
      beforeEventEditShow: this.#onEditorShow,
      beforeEventSave: this.#onSave,
      beforeEventDelete: this.#onDelete,
      visibleDateRangeChange: this.#onRange,
      // A drag or resize snaps to its booking's type; afterwards, and for drawing, the finest grid applies.
      beforeEventDrag: this.#snapToType,
      beforeEventResize: this.#snapToType,
      eventDragAbort: this.#snapToFinest,
      eventResizeEnd: this.#snapToFinest,
      beforeDragCreate: this.#snapToFinest,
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
    // Hovering the empty schedule names the holiday, exception or blocked period under the pointer.
    const scheduleTooltip = scheduler.features.scheduleTooltip as unknown as { getText: TipText };
    scheduleTooltip.getText = (date, event, resourceRecord) => this.#rangeText(date, event, resourceRecord);
    clearInterval(this.#clock);
    this.#clock = setInterval(this.#repaintRanges, CLOCK_MS);
    return scheduler;
  }

  /** Approve, decline and cancel (M2 spec §5.2), between Bryntum's Edit and Delete. */
  #statusMenuItems(): Record<string, object> {
    return Object.fromEntries(
      STATUS_ACTIONS.map((action) => {
        const { id, text, icon, weight } = MENU_ITEMS[action];
        const onItem = ({ eventRecord }: { eventRecord: EventModel }) => void this.#changeStatus(action, eventRecord);
        return [id, { text: this.#t(text), icon, weight, onItem }];
      }),
    );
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
    for (const [id, action] of Object.entries(BRYNTUM_ITEMS)) {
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
    this.#visible = { start: range.startDate, end: range.endDate };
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
      const data = await controller.load(window.start, window.end, { locale: this.#options?.locale ?? 'en' });
      if (token !== this.#loadToken || this.#scheduler !== scheduler) return false;
      this.#types.data = controller.bookingTypes.map((type) => ({ id: type.id, name: type.name, color: type.color }));
      this.#ranges = data.ranges;
      this.#applyActions(scheduler, data.actions);
      await (scheduler.project as ProjectModelCommunity).loadInlineData(this.#storeData(data, scheduler));
      this.#loaded = window;
      this.#syncTranslator(this.#translator.locale);
      this.#snapToFinest();
      this.#repaintRanges();
      this.#startLive();
      this.#renderToolbar();
      return true;
    } catch (error) {
      if (token !== this.#loadToken) return false;
      if (!(error instanceof ProblemError)) console.error(error);
      const problem = error instanceof ProblemError ? error.problem : localProblem('unknown', 0);
      this.#fail('os-error', problem);
      return false;
    }
  }

  /** Rows for the stores, keeping the rows the user collapsed collapsed. */
  #storeData(data: SchedulerData, scheduler: Scheduler) {
    const collapsed = new Set<string>();
    scheduler.resourceStore.traverse((record: Model) => {
      if (!record.isLeaf && !record.isExpanded(scheduler.resourceStore)) collapsed.add(String(record.id));
    });
    const keep = (rows: ResourceRow[]): ResourceRow[] =>
      rows.map((row) => ({
        ...row,
        expanded: !collapsed.has(row.id),
        ...(row.children ? { children: keep(row.children) } : {}),
      }));
    const perEvent = new Map<string, AssignmentRow[]>();
    for (const assignment of data.assignments) {
      const own = perEvent.get(assignment.eventId);
      if (own) own.push(assignment);
      else perEvent.set(assignment.eventId, [assignment]);
    }
    const events = data.events.map((event) => storeEvent(event, perEvent.get(event.id) ?? [], this.#words));
    return { resources: keep(data.resources), events, assignments: data.assignments };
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

  /** Drawing a booking only opens the editor; saving it creates the booking. */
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
    const [type] = this.#controller?.bookingTypes ?? [];
    if (type) {
      // The editor shows the type's default amount, so what it shows is what gets booked.
      eventRecord.set({ bookingTypeId: type.id, name: type.name, eventColor: type.color, amount: type.default_amount });
    }
  };

  #onEditorShow = ({ editor, eventRecord }: { editor: EditorPopup; eventRecord: EventModel }) => {
    this.#editing = eventRecord;
    // The editor saves against the version it opened with: live changes to the booking wait until it closes. So do
    // loads, which would close it and lose what the user typed, also on a new booking, which holds no bar.
    this.#releaseEditor();
    const held = this.#holdAll([eventRecord]);
    const busy = this.#busyUntil();
    this.#editorHold = () => {
      held();
      busy();
    };
    const fields = editor.widgetMap;
    const { typeField, descriptionField, amountField } = fields;
    if (!this.#watchedEditors.has(editor)) {
      this.#watchedEditors.add(editor);
      editor.on('hide', this.#releaseEditor);
      typeField?.on('change', ({ value, oldValue, userAction }) => {
        if (!userAction) return;
        // On a new booking the amount follows the chosen type's default until the user picks an amount.
        if (amountField && this.#editing?.isCreating) {
          amountField.value = followTypeDefault(
            amountField.value,
            this.#defaultAmount(oldValue),
            this.#defaultAmount(value),
          );
        }
        // Switching to or from a day type switches the end between the last day included and the end itself.
        const after = this.#typeOf(value);
        const shown = this.#fieldsOf(fields);
        if (shown) {
          this.#setFields(fields, refitFields(shown, this.#showsDays(this.#typeOf(oldValue)), this.#showsDays(after)));
        }
        this.#fitTimeFields(fields, after);
      });
    }
    if (typeField) typeField.label = this.#t('ui.type');
    if (descriptionField) descriptionField.label = this.#t('ui.description');
    if (amountField) {
      amountField.label = this.#t('ui.amount');
      amountField.placeholder = this.#t('ui.full_capacity');
      amountField.hidden = !eventRecord.isCreating && eventRecord.assignments.length > 1;
    }
    // A day type's editor shows the last day included (M2 spec §10.4). The fields hold what Bryntum loaded.
    const type = this.#typeOf(eventRecord.get('bookingTypeId'));
    const span = { start: eventRecord.startDate as Date, end: eventRecord.endDate as Date };
    if (this.#showsDays(type)) this.#setFields(fields, daysFields(span));
    this.#opened = eventRecord.isCreating ? undefined : { fields: this.#fieldsOf(fields) ?? span, span };
    // Bryntum sets the time fields' step from the time resolution after this event (docs/bryntum.md).
    queueMicrotask(() => this.#fitTimeFields(fields, type));
  };

  #defaultAmount(typeId: unknown): number | null {
    return this.#typeOf(typeId)?.default_amount ?? null;
  }

  #typeOf(typeId: unknown): BookingType | undefined {
    return this.#controller?.bookingTypes.find((type) => type.id === typeId);
  }

  /** Whether the timeline shows the workspace's zone, whose days day-based types are made of. */
  #showsWorkspaceZone(): boolean {
    const controller = this.#controller;
    return controller?.workspaceZone !== undefined && controller.zone === controller.workspaceZone;
  }

  /**
   * Whether the editor shows a type's bookings as whole days, with the last day included and no times: `day` types,
   * in the workspace's zone. In another zone their days don't fall on the shown days, so times show as for others.
   */
  #showsDays(type: BookingType | undefined): boolean {
    return type?.granularity === 'day' && this.#showsWorkspaceZone();
  }

  #fieldsOf(fields: EditorFields): Span | undefined {
    const start = fields.startDateField?.value;
    const end = fields.endDateField?.value;
    return start instanceof Date && end instanceof Date ? { start, end } : undefined;
  }

  /** The start first: Bryntum then moves the end to keep the duration, and the end is set after it. */
  #setFields(fields: EditorFields, span: Span): void {
    if (fields.startDateField) fields.startDateField.value = new Date(span.start.getTime());
    if (fields.endDateField) fields.endDateField.value = new Date(span.end.getTime());
  }

  /** The time fields step by the type's grid (half days: 12 hours), and hide while the editor shows whole days. */
  #fitTimeFields(fields: EditorFields, type: BookingType | undefined): void {
    const own = (type && resolutionFor(gridOf(type))) ?? this.#presetResolution();
    const step = own && own.unit !== 'day' ? `${own.increment}${own.unit}` : undefined;
    for (const field of [fields.startTimeField, fields.endTimeField]) {
      if (!field) continue;
      field.hidden = this.#showsDays(type);
      if (step) field.step = step;
    }
  }

  #onSave = ({
    eventRecord,
    resourceRecords,
    values,
    context,
  }: {
    eventRecord: EventModel;
    resourceRecords?: ResourceModel[];
    values: EditorValues;
    context: SaveContext;
  }): void => {
    context.async = true;
    const finalize = (ok: boolean) => context.finalize(ok);
    const controller = this.#controller;
    const id = String(eventRecord.id);
    const known = eventRecord.isCreating ? undefined : controller?.known(id);
    if (!controller || (!eventRecord.isCreating && !known)) {
      finalize(false);
      if (controller) this.#reject({ ok: false, problem: localProblem('not_found', 404), reload: true });
      return;
    }
    // The fields show display-zone times, or whole days for a day type; a field left alone keeps the booking's time.
    // What's sent is UTC, on the type's grid in the workspace's zone (M2 spec §10.2, §10.4).
    const typeId = values.bookingTypeId || known?.booking_type_id || '';
    const fields = {
      start: values.startDate ?? (eventRecord.startDate as Date),
      end: values.endDate ?? (eventRecord.endDate as Date),
    };
    const span = spanFromFields(fields, this.#showsDays(this.#typeOf(typeId)), known ? this.#opened : undefined);
    const times = controller.timesToSend(typeId, span.start, span.end, known);
    const edited = { ...values, startDate: times.start, endDate: times.end };
    if (!known) {
      const resource = resourceRecords?.[0] ?? eventRecord.resource;
      const input = createInput(edited, String(resource?.id ?? ''));
      void this.#edit((controller) => controller.create(input), finalize, {
        provisional: eventRecord,
        fromEditor: true,
      });
      return;
    }
    const patch = updatePatch(edited, {
      bookingTypeId: known.booking_type_id,
      startDate: new Date(known.start),
      endDate: new Date(known.end),
      description: known.description ?? null,
      resources: known.resources.map((allocation) => ({
        resource_id: allocation.resource_id,
        amount: allocation.amount ?? null,
      })),
    });
    if (Object.keys(patch).length === 0) {
      // Nothing to send, but Bryntum still writes the fields to the bar (a day type's end on its last day).
      this.#pendingEdits++;
      void this.#settle(finalize, known, { fromEditor: true })
        .catch((error: unknown) => console.error(error))
        .finally(() => this.#editDone());
      return;
    }
    void this.#edit((controller) => controller.update(id, patch), finalize, { fromEditor: true, held: id });
  };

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

  /**
   * Sends one edit, then lets Bryntum keep or revert it, then brings the stores in line with the server's answer.
   * `provisional` is the bar a new booking was drawn as; it gives way to the saved booking.
   */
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
      await this.#settle(finalize, booking, options);
      this.#warn(result.warnings);
      emit(this, 'os-booking-saved', {
        booking: result.booking,
        warnings: result.warnings,
        created: options.provisional !== undefined,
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

  /**
   * Lets Bryntum keep its edit, then shows the server's version of the booking. Bryntum writes the editor's fields to
   * the bar as it keeps an edit made there, and they can differ from the server's version (a day type's end on its
   * last day), so the bar redraws once, with both in.
   */
  async #settle(finalize: (ok: boolean) => void, booking: Booking, options: Settling): Promise<void> {
    const scheduler = options.fromEditor ? this.#scheduler : undefined;
    scheduler?.suspendRefresh();
    try {
      finalize(true);
      await this.#applyBooking(booking, options.provisional);
    } finally {
      if (scheduler && !scheduler.isDestroyed) void scheduler.resumeRefresh(true);
    }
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
    const wanted = new Map(rows.assignments.map((row) => [row.id, row.resourceId]));
    const stale = (
      assignmentStore.query((record: Model) => String((record as AssignmentModel).eventId) === id) as AssignmentModel[]
    ).filter((assignment) => wanted.get(String(assignment.id)) !== String(assignment.resourceId));
    if (stale.length > 0) assignmentStore.remove(stale);
    assignmentStore.add(rows.assignments.filter((row) => !assignmentStore.getById(row.id)));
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
  };

  #holdResize = ({ eventRecord }: { eventRecord?: EventModel }): void => {
    this.#releaseResize();
    this.#resizeHold = this.#holdAll(eventRecord ? [eventRecord] : []);
  };

  #releaseResize = (): void => {
    const release = this.#resizeHold;
    this.#resizeHold = undefined;
    release?.();
  };

  #releaseEditor = (): void => {
    const release = this.#editorHold;
    this.#editorHold = undefined;
    release?.();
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
    this.#setResolution(resolutionFor(finestGrid(this.#controller?.bookingTypes ?? [])));
  };

  #warn(warnings: readonly Warning[]): void {
    if (warnings.length === 0) return;
    const text = warnings.map((warning) => this.#t(warning.code, warning.params)).join('\n');
    this.#toasts.show(text, { kind: 'warning', closeLabel: this.#t('ui.close') });
  }

  #reject(failure: Failure): void {
    this.#fail('os-booking-rejected', failure.problem);
    if (!failure.reload) return;
    const editor = this.#scheduler?.features.eventEdit?.editor as
      | { isVisible?: boolean; close?: () => void }
      | undefined;
    if (editor?.isVisible) editor.close?.();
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
