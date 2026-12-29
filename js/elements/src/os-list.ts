/**
 * `<os-list>`: one workspace's bookings as a list, on Bryntum Grid Community in a shadow DOM (M5 spec §12).
 *
 * A row per booking in a window of days (`from` and `to`, the last day included; without them today and the 89 days
 * after it), read through the timeline read: the status, the type, the resources, the times, who it's for, who made it,
 * the description and the custom fields, as their cells show them. Private bookings are rows with their label and
 * times only. Back, Forward and Today move the window by its length.
 *
 * `status="requested"` makes it the approvals inbox: the workspace's requests at any date, up to 1,000 (it says so when
 * there are more), with no navigation. `status="overdue"` reads the same way: the loans still out past their end, at
 * any date. `status="confirmed"` narrows the window's rows; `mine` narrows them to the
 * user's.
 *
 * Every change goes through the API, as on the timeline (spec §2.2): a row's menu edits (in the booking form),
 * approves, declines, cancels or deletes it, and plugins add their items; a double-click or Enter opens the form.
 * Bookings others make, change or remove show as they happen (attribute `live`), and a row whose menu or form is open
 * keeps what the user sees until they're done. The filter (§8) applies with the grid's own filter row, and the toolbar
 * holds the plugins' buttons.
 *
 * Bryntum's texts follow one locale per page (its `LocaleManager` is global): `<os-list>` and `<os-timeline>` on one
 * page share them. Our own texts follow each element's `locale`.
 */
import { type Menu, type MenuItemEntry, type Model, type Store, StringHelper } from '@bryntum/core-community';
import type { Column, ColumnStore, Grid } from '@bryntum/grid-community';
import GridView from '@bryntum/grid-community/lib/Grid/view/Grid.js';
// Bryntum's German texts (Grid's and Core's); English is built in.
import '@bryntum/grid-community/lib/Grid/localization/De.js';
import '@bryntum/grid-community/lib/Grid/localization/EnGb.js';
import {
  type Booking,
  type BookingContext,
  type BookingRows,
  bookingRow,
  cleanFilter,
  compileFilter,
  createApiClient,
  type DialogOptions,
  dateFormat,
  defaultRegistry,
  type Failure,
  type Filter,
  filterFields,
  filterParts,
  foldText,
  type HandoverAction,
  handsOver,
  INBOX_LIMIT,
  isEmptyFilter,
  isGuest,
  isZone,
  type ListColumn,
  type ListRow,
  type ListWindow,
  type LoadKind,
  listColumns,
  listMatcher,
  listWindow,
  localProblem,
  ProblemError,
  privateRow,
  type Registry,
  readInbox,
  type SessionHost,
  type StatusAction,
  stepWindow,
  type Timeline,
  TimelineController,
  textFieldKeys,
  ViewSession,
  type WaitingFor,
} from '@open-scheduler/core';
import { ensureIconFont, viewSheets } from './assets';
import { applyBryntumLocale } from './bryntum-locale';
import { askComment } from './comment';
import { Controls } from './controls';
import { openDialog } from './dialog';
import { emit, type OsListEventMap } from './events';
import { type FilterChoices, FilterPanel } from './filter-panel';
import { LIST_ATTRIBUTES, type ListOptions, listSorters, parseSort, readListOptions } from './list-options';
import { FIELD_PREFIX, type StoreRow, storeRow } from './list-rows';
import { Narrow } from './narrow';
import type { HeaderSource } from './options';
import { isoDate } from './range';
import { LIST_ROW, RowHeight } from './row-height';
import { skipScrollMeasure } from './scroll-measure';
import { dialogTexts, isHandover, statusText } from './status';
import { parseTheme, showTheme } from './theme';
import { Toolbar } from './toolbar';
import { isTap, watchTaps } from './touch';
import { bookingMenuEntries, keepMenuPoint, putMenuEntries } from './views/booking-menu';
import { FormSheet, type SheetHost } from './views/form-sheet';
import { ViewMessages } from './views/messages';
import { askDelete, type QuestionsHost } from './views/questions';
import { type PluginsHost, ViewPlugins } from './views/view-plugins';

/** Live changes that ask for it read the list again, at most once a second (M3 spec §6.6). */
const RELOAD_EVERY_MS = 1000;
/** The ids of our filters on the grid's store, beside the filter row's (spec §8.1, §12.1). */
const FILTER_ID = 'os-filter';
const STATUS_ID = 'os-status';
/** A custom field's column and record field: `field_<key>`. */
/** What a narrow list shows (M5 spec §16.1). */
const NARROW_COLUMNS = new Set(['status', 'typeName', 'start', 'resources']);
/** The status icons (Bryntum's Font Awesome classes). */
const STATUS_ICONS: Record<string, string> = { requested: 'b-icon b-icon-clock', confirmed: 'b-icon b-icon-check' };
const DAY_MS = 86_400_000;
/**
 * The longest window one read covers before the workspace's zone is known: the controller widens a window read in the
 * browser's zone by up to 26 hours on each side, within the server's 400 days. A longer one is read again once the
 * zone is known, so its last day isn't cut.
 */
const SAFE_FIRST_READ_DAYS = 397;

/** The fields the store's records have; the custom fields' are added as columns ask for them. */
const STORE_FIELDS = [
  'kind',
  'status',
  'typeId',
  'typeName',
  'color',
  'resourceIds',
  'resources',
  { name: 'start', type: 'date' },
  { name: 'end', type: 'date' },
  'startText',
  'endText',
  'bookedForId',
  'createdById',
  'bookedFor',
  'createdBy',
  'description',
  'fullDescription',
  'allowed',
  'seriesId',
  'version',
  { name: 'waiting', type: 'object' },
  'handover',
  'tentative',
  'cls', // a tentative booking's row class (M8 spec §7.1)
];

export class OsList extends HTMLElement {
  static readonly observedAttributes: readonly string[] = LIST_ATTRIBUTES;

  readonly #root: ShadowRoot;
  readonly #container: HTMLDivElement;
  readonly #note: HTMLParagraphElement;
  readonly #toolbar: Toolbar;
  readonly #frame: HTMLElement;
  /** Watches the element's width while it's on a page (M5 spec §16.1). */
  #narrow: Narrow | undefined;
  /** The height the page sets for a row, watched while the element is on a page (M11 spec §4). */
  #pageRow: RowHeight | undefined;
  /** The columns narrowing hid, which widening shows again. */
  #narrowHidden: string[] = [];
  readonly #controls: Controls;
  readonly #panel: FilterPanel;
  readonly #plugins: ViewPlugins = new ViewPlugins(this.#pluginsHost());
  readonly #session: ViewSession = new ViewSession(this.#sessionHost(), { reloadEveryMs: RELOAD_EVERY_MS });
  readonly #sheet: FormSheet = new FormSheet(this.#sheetHost());
  readonly #messages: ViewMessages;
  #options: ListOptions | undefined;
  #getHeaders: HeaderSource | undefined;
  #controller: TimelineController | undefined;
  #grid: Grid | undefined;
  /** The window shown (not in the inbox). */
  #window: ListWindow | undefined;
  /** What the rows hold: the window's dates, or `inbox`; undefined until a read put them there. */
  #loaded: string | undefined;
  /** What the read on its way is of. `due`: it's a reload, or came in the place of one: it isn't let go (`#letGo`). */
  #loading: { wanted: string; due: boolean } | undefined;
  /** Whether the inbox has read its requests: it then shows them at any date, and its plugins get no range. */
  #inboxRead = false;
  /** Whether the inbox has requests past its limit. */
  #more = false;
  #loadToken = 0;
  #scheduled = false;
  #rebuildClient = true;
  #warnedMissing = false;
  #warnedZone: string | undefined;
  #warnedCut: string | undefined;
  /** The custom field columns shown, by key. */
  #fieldColumns: ListColumn[] = [];
  /** Whether the last read had a type that hands over: the Handover column followed it. */
  #handoverWanted = false;
  #filter: Filter = {};
  /** The workspace the filter's fields and types were the user's choice for. */
  #filterWorkspace: string | undefined;
  /** The release of the row whose menu is open. */
  #menuHold: (() => void) | undefined;
  /** The window last told to the page; the first render tells nothing. */
  #reportedView: string | undefined;
  /** The user or the page moved the window before the first read: that read tells the page. */
  #viewMoved = false;

  constructor() {
    super();
    this.#root = this.attachShadow({ mode: 'open' });
    keepMenuPoint(this.#root); // menus from a held finger or the keyboard stay open (views/booking-menu.ts)
    watchTaps(this.#root); // a tap opens a booking, whatever the browser's click says (touch.ts)
    this.#root.adoptedStyleSheets = viewSheets(parseTheme(this.getAttribute('theme')));
    this.#container = this.ownerDocument.createElement('div');
    this.#container.className = 'os-root';
    this.#container.addEventListener('keydown', this.#onKey);
    const frame = this.ownerDocument.createElement('div');
    frame.className = 'os-frame';
    this.#note = this.ownerDocument.createElement('p');
    this.#note.className = 'os-note';
    this.#note.setAttribute('role', 'status');
    this.#note.hidden = true;
    frame.append(this.#note, this.#container);
    this.#root.append(frame);
    this.#frame = frame;
    this.#toolbar = new Toolbar(frame, this.#note);
    this.#controls = new Controls(
      this.#toolbar.controls,
      {
        today: () => this.#today(),
        back: () => this.#moveWindow(-1),
        forward: () => this.#moveWindow(1),
        toggleFilter: (anchor) => this.#panel.toggle(anchor, this.#filter, this.#filterChoices()),
      },
      this.#words,
      { navigation: true, views: [], grouping: false },
    );
    this.#panel = new FilterPanel((filter) => this.#userFilter(filter), this.#words);
    this.#messages = new ViewMessages(this, this.#root, (type) => this.#plugins.wordsFor(type));
  }

  /** What the session needs of the list (M5 spec §2.2). */
  #sessionHost(): SessionHost {
    const view = this;
    return {
      get controller() {
        return view.#controller;
      },
      load: (kind) => this.#loadFor(kind),
      put: async (rows) => this.#putRows(rows),
      remove: (id) => this.#removeRow(id),
      offline: (on) => this.#messages.offline(on),
      refused: (failure, type) => this.#reject(failure, type),
      saved: (detail) => emit(this, 'os-booking-saved', detail),
      deleted: (id) => emit(this, 'os-booking-deleted', { id }),
      warned: (warnings, type) => this.#messages.warned(warnings, type),
      failed: (problem) => this.#messages.failed(problem),
      streamed: () => emit(this, 'os-live-change', {}),
      settled: () => undefined,
    };
  }

  /** What the plugins need of the list. */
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
        const window = view.#window;
        if (view.#isInbox()) return view.#inboxRead ? null : undefined;
        return window && { start: window.start, end: window.end };
      },
      toast: (message, kind) => this.#messages.toast(message, kind),
      dialog: (options) => this.dialog(options),
      reload: () => this.reload(),
      actionFailed: () => this.#messages.actionFailed(),
      textsChanged: () => {
        this.#retext();
      },
    };
  }

  /** What the form's sheet needs of the list. */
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
      put: async (booking) => this.#putBooking(booking),
      remove: (id) => this.#removeRow(id),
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

  /** The UI registry whose contributions the list shows (M4 spec §10.3); `defaultRegistry` unless set. */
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

  /**
   * The columns the rows sort by: the `sort` attribute as a list of column ids, each
   * ascending. Setting an array or a comma list writes the attribute; null or an empty list removes it.
   */
  get sort(): string[] | null {
    return parseSort(this.getAttribute('sort') ?? '');
  }

  set sort(value: string | readonly string[] | null | undefined) {
    const text = (Array.isArray(value) ? value.join(',') : String(value ?? '')).trim();
    if (text === '') this.removeAttribute('sort');
    else this.setAttribute('sort', text);
  }

  /** Opens a modal dialog in the element (M4 spec §10.3): answers the id of the action that closed it, or null. */
  dialog(options: DialogOptions): Promise<string | null> {
    return openDialog(this.#root, options);
  }

  connectedCallback(): void {
    ensureIconFont(this.ownerDocument);
    skipScrollMeasure(this.ownerDocument);
    this.#narrow ??= new Narrow(
      this.#frame,
      (narrow) => this.#narrowChanged(narrow),
      this.#frame.classList.contains('os-narrow'),
    );
    this.#pageRow ??= new RowHeight(this.#frame, (pixels) => {
      if (this.#grid) this.#grid.rowHeight = pixels ?? LIST_ROW;
    });
    this.ownerDocument.addEventListener('visibilitychange', this.#onVisibility);
    this.#plugins.connect();
    this.#upgrade('registry');
    this.#upgrade('getHeaders');
    this.#upgrade('filter');
    this.#schedule();
  }

  disconnectedCallback(): void {
    this.ownerDocument.removeEventListener('visibilitychange', this.#onVisibility);
    this.#narrow?.disconnect();
    this.#narrow = undefined;
    this.#pageRow?.disconnect();
    this.#pageRow = undefined;
    this.#plugins.disconnect();
    for (const dialog of this.#root.querySelectorAll('dialog')) dialog.close();
    this.#toolbar.render([], this.#t('ui.toolbar'), this.#t('ui.toolbar.more'));
    this.#loadToken++;
    this.#loading = undefined;
    this.#session.stopLive();
    this.#panel.close();
    this.#messages.clear();
    this.#releaseMenu();
    this.#grid?.destroy();
    this.#grid = undefined;
    this.#narrowHidden = [];
    this.#fieldColumns = [];
    this.#handoverWanted = false;
    this.#loaded = undefined;
    this.#window = undefined;
    this.#options = undefined;
    this.#reportedView = undefined;
    this.#viewMoved = false;
    this.#sheet.close();
    this.#session.reset();
    this.#rebuildClient = true;
  }

  attributeChangedCallback(name: string, oldValue: string | null, newValue: string | null): void {
    if (oldValue === newValue) return;
    if (name === 'theme') {
      // A repaint, nothing to load (M5 spec §16.3).
      const theme = parseTheme(newValue);
      showTheme(this.#root, viewSheets(theme), theme);
      return;
    }
    if (['api-base', 'workspace', 'credentials', 'time-zone'].includes(name)) this.#rebuildClient = true;
    this.#schedule();
  }

  /** Reads the list again, e.g. after the host changed bookings through the API. */
  async reload(): Promise<void> {
    await this.#session.requestLoad('reload');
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
    const read = readListOptions((name) => this.getAttribute(name));
    if ('missing' in read) {
      if (!this.#warnedMissing) console.warn(`<os-list> needs the ${read.missing.join(' and ')} attribute.`);
      this.#warnedMissing = true;
      return;
    }
    const options = read.options;
    const before = this.#options;
    this.#options = options;
    this.#checkZone(options.timeZone);
    if (before?.locale !== options.locale) this.#applyLocale(options.locale);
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
    } else if (before && before.locale !== options.locale) {
      void this.#plugins.load(options.locale);
    }
    if (options.live) this.#startLive();
    else this.#session.stopLive();
    // `from` and `to` set the window when they change (or at first): the user's Back and Forward stay otherwise.
    if (!this.#window || before?.from !== options.from || before?.to !== options.to) {
      const shown = this.#window;
      const window = listWindow(options.from, options.to, this.#todayShown());
      this.#warnCut(window, options);
      if (shown && (shown.from !== window.from || shown.to !== window.to)) this.#viewMoved = true;
      this.#window = window;
    }
    if (!this.#grid) {
      this.#grid = this.#createGrid();
      this.#fitColumns();
      this.#applySort(options.sort);
    } else if (before?.sort?.join(',') !== options.sort?.join(',')) {
      this.#applySort(options.sort);
    }
    this.#controls.parts = { navigation: !this.#isInbox(), views: [], grouping: false };
    this.#toolbar.showControls(options.controls);
    if (!options.controls) this.#panel.close();
    this.#applyStatus();
    this.#renderControls();
    this.#renderNote();
    if (before && before.locale !== options.locale) this.#fill(); // the cells' dates and numbers in the new language
    await this.#session.requestLoad(this.#loaded === undefined ? 'reload' : 'range');
  }

  /** The approvals inbox, or the overdue loans: read at any date, with no window to move. */
  #isInbox(): boolean {
    return this.#allDates() !== undefined;
  }

  #allDates(): 'inbox' | 'overdue' | undefined {
    const status = this.#options?.status;
    return status === 'requested' ? 'inbox' : status === 'overdue' ? 'overdue' : undefined;
  }

  /** The inbox's text, or the overdue list's. */
  #inboxText(key: 'title' | 'empty' | 'more'): string {
    return `ui.list.${this.#allDates() === 'overdue' ? 'overdue' : 'inbox'}_${key}`;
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
    console.warn(`<os-list> doesn't know the time zone "${zone}"; it shows the workspace's.`);
  }

  /** A window over the read's limit is cut (Decision 7); a host developer gets told once per window. */
  #warnCut(window: ListWindow, options: ListOptions): void {
    const key = `${options.from} ${options.to}`;
    if (!window.cut || this.#warnedCut === key) return;
    this.#warnedCut = key;
    console.warn(`<os-list> shows at most 400 days: from ${window.from} to ${window.to}.`);
  }

  #applyLocale(locale: string): void {
    this.#plugins.syncTranslator(locale);
    applyBryntumLocale(locale);
    this.#retext();
  }

  /** Our texts on screen, again in the translator's words. */
  #retext(): void {
    this.#messages.retext();
    this.#renderToolbar();
    this.#panel.offer(this.#filter, this.#filterChoices(), true);
    this.#renderControls();
    this.#renderNote();
    const grid = this.#grid;
    if (!grid) return;
    const columns = grid.columns as ColumnStore;
    for (const [id, code] of Object.entries(this.#columnTexts())) {
      const column = columns.getById(id) as Column | undefined;
      if (column) column.text = this.#t(code);
    }
    grid.emptyText = this.#t(this.#isInbox() ? this.#inboxText('empty') : 'ui.list.empty');
    grid.refreshRows();
  }

  #columnTexts(): Record<string, string> {
    return {
      status: 'ui.list.status',
      typeName: 'ui.type',
      resources: 'ui.list.resources',
      start: 'ui.list.start',
      end: 'ui.list.end',
      bookedFor: 'ui.list.for',
      createdBy: 'ui.list.created_by',
      description: 'ui.description',
      handover: 'ui.handover.column',
    };
  }

  // --- The grid --------------------------------------------------------------------------------------------------

  #createGrid(): Grid {
    const texts = this.#columnTexts();
    const t = (id: string) => this.#t(texts[id] ?? id);
    const rowHeight = this.#pageRow?.read();
    const shown = (field: string) => (record: Model) => String(record.get(field) ?? '');
    return new GridView({
      appendTo: this.#container,
      rootElement: this.#root,
      height: '100%',
      ...(rowHeight === undefined ? {} : { rowHeight }),
      // Bryntum's CSS check would load Font Awesome and its CSS from CDNs; everything is bundled instead.
      detectCSSCompatibilityIssues: false,
      emptyText: this.#t(this.#isInbox() ? this.#inboxText('empty') : 'ui.list.empty'),
      // Rows that come or change live are filtered and sorted as the rest (Grid's store skips them otherwise).
      store: {
        fields: STORE_FIELDS,
        reapplyFilterOnAdd: true,
        reapplyFilterOnUpdate: true,
        reapplySortersOnAdd: true,
        reapplySortersOnUpdate: true,
      },
      // Each at least as wide as its usual texts, and a share of what a wide page has left.
      columns: [
        {
          id: 'status',
          field: 'status',
          text: t('status'),
          flex: 2, // a request says whom it waits for
          minWidth: 150,
          htmlEncode: false,
          renderer: ({ record }: { record: Model }) => this.#statusHtml(record),
          filterable: textFilter((record) => this.#statusText(record)),
        },
        {
          id: 'typeName',
          field: 'typeName',
          text: t('typeName'),
          flex: 1,
          minWidth: 170,
          htmlEncode: false,
          renderer: ({ record }: { record: Model }) => typeHtml(record),
          filterable: textFilter(shown('typeName')),
        },
        {
          id: 'resources',
          field: 'resources',
          text: t('resources'),
          flex: 2,
          minWidth: 160,
          filterable: textFilter(shown('resources')),
        },
        {
          id: 'start',
          field: 'start',
          text: t('start'),
          flex: 1,
          minWidth: 180,
          renderer: ({ record }: { record: Model }) => String(record.get('startText') ?? ''),
          filterable: textFilter(shown('startText')),
        },
        {
          id: 'end',
          field: 'end',
          text: t('end'),
          flex: 1,
          minWidth: 180,
          renderer: ({ record }: { record: Model }) => String(record.get('endText') ?? ''),
          filterable: textFilter(shown('endText')),
        },
        {
          id: 'bookedFor',
          field: 'bookedFor',
          text: t('bookedFor'),
          flex: 1,
          minWidth: 150,
          filterable: textFilter(shown('bookedFor')),
        },
        {
          id: 'createdBy',
          field: 'createdBy',
          text: t('createdBy'),
          flex: 1,
          minWidth: 150,
          hidden: true,
          filterable: textFilter(shown('createdBy')),
        },
        {
          id: 'description',
          field: 'description',
          text: t('description'),
          flex: 1,
          minWidth: 160,
          hidden: true,
          filterable: textFilter(shown('description')),
        },
        {
          // Shown once a type hands over: Checked out, Returned, Overdue, or nothing.
          id: 'handover',
          field: 'handover',
          text: t('handover'),
          flex: 1,
          minWidth: 140,
          hidden: true,
          renderer: ({ record }: { record: Model }) => this.#handoverText(record),
          filterable: textFilter((record) => this.#handoverText(record)),
        },
      ],
      features: {
        cellEdit: false,
        sort: 'start',
        filterBar: true,
        columnPicker: true,
        columnResize: true,
        stripe: true,
        cellMenu: {
          // Grid's own items edit the store; changes go through the API (spec §12.2).
          items: { removeRow: false, cut: false, copy: false, paste: false },
          processItems: this.#processMenu,
        },
      },
      listeners: {
        cellDblClick: ({ record }: { record: Model }) => this.#openRecord(record),
        // A tap opens it too: a touch screen sends no double click (M5 spec §16.2).
        cellClick: ({ record, event }: { record: Model; event: Event }) => {
          if (isTap(event)) this.#openRecord(record);
        },
        cellMenuShow: ({ record, menu }: { record: Model; menu: Menu }) => this.#holdForMenu(record, menu),
      },
    });
  }

  #store(): Store | undefined {
    return this.#grid?.store as Store | undefined;
  }

  /** The rows sorted by `sort`'s columns, each ascending; without it, by start. */
  #applySort(sort: readonly string[] | null): void {
    const columns = this.#grid?.columns as ColumnStore | undefined;
    const store = this.#store();
    if (!columns || !store) return;
    const known = (columns.records as Column[]).map((column) => ({
      id: String(column.id),
      field: String(column.field ?? ''),
    }));
    void store.sort(listSorters(sort, known));
  }

  /** The status, and the stage a request waits at (M8 spec §3.5): what the cell and its filter read. */
  #statusText(record: Model): string {
    const waiting = (record.get('waiting') as WaitingFor | null | undefined) ?? null;
    return statusText(String(record.get('status') ?? ''), waiting, this.#words);
  }

  #statusHtml(record: Model): string {
    const status = String(record.get('status') ?? '');
    if (status === '') return '';
    const icon = STATUS_ICONS[status];
    const text = cellText(this.#statusText(record));
    // "Tentative" beside the status (M8 spec §7.1), a mark of its own: the status stays what it is.
    const tentative =
      record.get('tentative') === true
        ? ` <span class="os-tentative-mark">${StringHelper.encodeHtml(this.#t('ui.tentative'))}</span>`
        : '';
    return `${icon ? `<i class="${icon} os-status-icon" aria-hidden="true"></i> ` : ''}${text}${tentative}`;
  }

  #narrowChanged(narrow: boolean): void {
    this.#frame.classList.toggle('os-narrow', narrow);
    this.#fitColumns();
  }

  /**
   * Narrow (M5 spec §16.1), the list shows Status, Type, Start and Resources; the rest wait in the column picker.
   * Widening shows again what narrowing hid.
   */
  #fitColumns(): void {
    const columns = this.#grid?.columns as ColumnStore | undefined;
    if (!columns) return;
    if (this.#narrow?.narrow) {
      columns.forEach((record) => {
        const column = record as unknown as Column;
        const id = String(column.id);
        if (NARROW_COLUMNS.has(id) || column.hidden) return;
        column.hidden = true;
        this.#narrowHidden.push(id);
      });
      return;
    }
    for (const id of this.#narrowHidden) {
      const column = columns.getById(id) as Column | undefined;
      if (column) column.hidden = false;
    }
    this.#narrowHidden = [];
  }

  /** A row's handover, in words; nothing for none. */
  #handoverText(record: Model): string {
    const state = String(record.get('handover') ?? 'none');
    return state === 'none' ? '' : this.#t(`ui.handover.${state}`);
  }

  /**
   * The Handover column shows when the read's types start handing over, and hides when none does; in between, the
   * user's own choice in the column menu stays.
   */
  #syncHandoverColumn(read: Timeline): void {
    const column = (this.#grid?.columns as ColumnStore | undefined)?.getById('handover') as Column | undefined;
    const wanted = handsOver(read);
    if (!column || wanted === this.#handoverWanted) return;
    this.#handoverWanted = wanted;
    column.hidden = !wanted;
  }

  /** The custom field columns follow the read's types: one per key, its label the first type's (spec §12.1). */
  #syncFieldColumns(read: Timeline): void {
    const grid = this.#grid;
    if (!grid) return;
    const wanted = listColumns(read);
    const same =
      wanted.length === this.#fieldColumns.length &&
      wanted.every((column, index) => {
        const known = this.#fieldColumns[index];
        return known?.key === column.key && known.label === column.label;
      });
    if (same) return;
    const store = this.#store();
    const model = store?.modelClass as unknown as { addField(field: string): void; fieldMap: Record<string, unknown> };
    const columns = grid.columns as ColumnStore;
    const keep = new Set(wanted.map((column) => column.key));
    for (const gone of this.#fieldColumns.filter((column) => !keep.has(column.key))) {
      const column = columns.getById(`${FIELD_PREFIX}${gone.key}`);
      if (column) columns.remove(column);
    }
    for (const column of wanted) {
      const id = `${FIELD_PREFIX}${column.key}`;
      if (model && !model.fieldMap[id]) model.addField(id);
      const existing = columns.getById(id) as Column | undefined;
      if (existing) {
        existing.text = column.label;
        continue;
      }
      columns.add({
        id,
        field: id,
        text: column.label,
        flex: 1,
        minWidth: 150,
        hidden: true,
        filterable: textFilter((record) => String(record.get(id) ?? '')),
      });
    }
    this.#fieldColumns = wanted;
  }

  /** A row as the store holds it (`storeRow`), with this list's custom columns. */
  #storeRow(row: ListRow): StoreRow {
    return storeRow(
      row,
      this.#fieldColumns.map((column) => column.key),
    );
  }

  #rowOptions() {
    const controller = this.#controller;
    return {
      zone: controller?.zone ?? controller?.workspaceZone ?? 'UTC',
      locale: this.#plugins.translator.locale,
      privateName: this.#t('ui.private'),
      halfDays: { am: this.#t('ui.form.morning'), pm: this.#t('ui.form.afternoon') },
      nameOf: (id: string | null) => (isGuest(id) ? this.#t('ui.visitor') : (controller?.nameOf(id) ?? id ?? '')),
    };
  }

  /** Whether a row is in the window shown (the read may be wider: before the zone is known it's widened). */
  #inWindow(row: ListRow): boolean {
    // The inbox and the overdue loans read at any date.
    if (this.#isInbox()) return true;
    const window = this.#window;
    return window !== undefined && row.start < window.end && row.end > window.start;
  }

  /** The rows from the controller's state: after a read, and in a new language. */
  #fill(): void {
    const store = this.#store();
    const read = this.#controller?.timeline;
    if (!store || !read || this.#loaded === undefined) return;
    this.#syncFieldColumns(read);
    this.#syncHandoverColumn(read);
    const options = this.#rowOptions();
    const rows = [
      ...read.bookings.map((booking) => bookingRow(read, booking, options)),
      ...read.private_bookings.map((block) => privateRow(read, block, options)),
    ].filter((row) => this.#inWindow(row));
    store.data = rows.map((row) => this.#storeRow(row));
    this.#applyStatus();
    this.#applyFilter();
  }

  // --- Loading -------------------------------------------------------------------------------------------------

  /** The view's state for the rows: the window's dates, or the inbox. */
  #wanted(): string | undefined {
    const all = this.#allDates();
    if (all) return all;
    const window = this.#window;
    return window && `${window.from} ${window.to}`;
  }

  async #loadFor(kind: LoadKind): Promise<boolean> {
    if (kind === 'reload') this.#plugins.retry();
    const wanted = this.#wanted();
    if (!wanted || !this.#options) return false;
    if (kind === 'range' && this.#loaded === wanted && this.#letGo(wanted)) {
      this.#messages.back();
      return true;
    }
    // The inbox reads in steps, and the first has taken the controller's bookings: only another read brings those back.
    const due = kind === 'reload' || this.#isInbox() || this.#loading?.due === true;
    const loading = { wanted, due };
    this.#loading = loading;
    try {
      return await this.#load(wanted);
    } finally {
      if (this.#loading === loading) this.#loading = undefined;
    }
  }

  /**
   * The reader is back at what the view has. A read on its way for anything else is let go: its answer would take the
   * place of what's shown, and its failure be told of it. False when it stands for one that is due wherever the reader
   * is.
   */
  #letGo(wanted: string): boolean {
    const stray = this.#loading;
    if (!stray || stray.wanted === wanted) return true;
    if (stray.due) return false;
    this.#loading = undefined;
    this.#loadToken++;
    this.#controller?.dropLoad();
    return true;
  }

  /** Whether the rows hold what's wanted now: false when the read failed, or a newer read or a teardown won. */
  async #load(wanted: string): Promise<boolean> {
    const controller = this.#controller;
    const grid = this.#grid;
    const window = this.#window;
    if (!controller || !grid || !window) return false;
    const token = ++this.#loadToken;
    const locale = this.#options?.locale ?? 'en';
    const current = () => token === this.#loadToken && this.#grid === grid && this.#controller === controller;
    try {
      if (wanted === 'inbox' || wanted === 'overdue') {
        // One day's read gives the types, the tree, the user and the stream's start; then the requests (or the late
        // loans) at any date.
        const today = this.#todayShown();
        const day = { start: today, end: new Date(today.getFullYear(), today.getMonth(), today.getDate() + 1) };
        await controller.load(day.start, day.end, { locale });
        if (!current()) return false;
        const inbox = await readInbox(controller.client, controller.workspaceId, { overdue: wanted === 'overdue' });
        if (!current()) return false;
        controller.takeList(inbox);
        this.#inboxRead = true;
        this.#more = inbox.more;
      } else {
        const zoneKnown = controller.zone !== undefined;
        await controller.load(window.start, window.end, { locale });
        if (!current()) return false;
        if (!zoneKnown && window.days > SAFE_FIRST_READ_DAYS) {
          await controller.load(window.start, window.end, { locale });
          if (!current()) return false;
        }
        this.#more = false;
      }
      const read = controller.timeline;
      if (!read) return false;
      this.#plugins.workspaceActions = read.actions;
      this.#loaded = wanted;
      this.#plugins.syncTranslator(this.#plugins.translator.locale);
      this.#keepKnownFilter(read);
      this.#panel.offer(this.#filter, this.#filterChoices()); // opened before the read
      this.#fill();
      this.#startLive();
      this.#renderToolbar();
      this.#renderControls();
      this.#renderNote();
      this.#reportView();
      this.#messages.loaded();
      return true;
    } catch (error) {
      if (!current()) return false;
      if (!(error instanceof ProblemError)) console.error(error);
      const problem = error instanceof ProblemError ? error.problem : localProblem('unknown', 0);
      this.#messages.failed(problem, this.#loaded !== wanted);
      return false;
    }
  }

  /** Today in the display zone, as a wall-clock midnight. */
  #todayShown(): Date {
    const now = this.#controller?.toDisplay(new Date()) ?? new Date();
    return new Date(now.getFullYear(), now.getMonth(), now.getDate());
  }

  // --- Rows from the server ------------------------------------------------------------------------------------

  /** A booking's rows from a live change or an edit: its list row replaces what the grid shows, or it goes. */
  #putRows(rows: BookingRows): void {
    const controller = this.#controller;
    const id = rows.event.id;
    const kind = rows.event.kind;
    if (rows.event.busy || kind === 'other') return; // busy blocks and other workspaces' bookings aren't listed
    if (kind === undefined) {
      const booking = controller?.known(id);
      if (booking) this.#putBooking(booking);
      else this.#removeRow(id);
      return;
    }
    const read = controller?.timeline;
    const block = read?.private_bookings.find((known) => known.id === id);
    if (!read || !block) {
      this.#removeRow(id);
      return;
    }
    this.#putRow(privateRow(read, block, this.#rowOptions()));
  }

  /** The server's version of a booking: its row in the list, or none when it's outside the window. */
  #putBooking(booking: Booking): void {
    const read = this.#controller?.timeline;
    if (!read) return;
    this.#putRow(bookingRow(read, booking, this.#rowOptions()));
  }

  #putRow(row: ListRow): void {
    const store = this.#store();
    if (!store || this.#loaded === undefined) return;
    if (!this.#inWindow(row)) {
      this.#removeRow(row.id);
      return;
    }
    const stored = this.#storeRow(row);
    const existing = store.getById(row.id) as Model | undefined;
    if (existing) existing.set(stored);
    else store.add(stored);
  }

  #removeRow(id: string): void {
    const store = this.#store();
    const record = store?.getById(id) as Model | undefined;
    if (store && record) store.remove(record);
  }

  // --- Acting on rows (spec §12.2) -----------------------------------------------------------------------------

  #processMenu = ({ record, items }: { record: Model; items: Record<string, MenuItemEntry> }): boolean => {
    const id = String(record.id);
    const entries = bookingMenuEntries(
      {
        status: record.get('status'),
        allowed: record.get('allowed'),
        inert: record.get('kind') !== 'booking',
        creating: false,
        start: record.get('start') as Date,
      },
      (code) => this.#t(code),
      {
        edit: () => this.#openRecord(record),
        status: (action) => void this.#changeStatus(action, id),
        remove: () => void this.#session.remove(id, undefined, (changed) => askDelete(this.#questions(), id, changed)),
        plugins: this.#plugins.menuItems(() => this.#bookingContext(record)),
      },
    );
    if (!entries) return false;
    putMenuEntries(items, entries);
    return true;
  };

  #questions(): QuestionsHost {
    return { root: this.#root, controller: this.#controller, plugins: this.#plugins };
  }

  /** A row whose menu is open keeps what the user sees until the menu closes (spec §12.3). */
  #holdForMenu(record: Model, menu: Menu): void {
    this.#releaseMenu();
    if (record.get('kind') !== 'booking') return;
    const release = this.#session.hold(String(record.id));
    let released = false;
    const done = () => {
      if (released) return;
      released = true;
      if (this.#menuHold === done) this.#menuHold = undefined;
      release();
    };
    this.#menuHold = done;
    menu.on({ hide: done, destroy: done, once: true });
  }

  #releaseMenu(): void {
    this.#menuHold?.();
  }

  /** What a contribution about a row's booking gets; none for a private row. */
  #bookingContext(record: Model): BookingContext | undefined {
    if (record.get('kind') !== 'booking') return undefined;
    return this.#plugins.bookingContext(String(record.id), record.get('allowed'));
  }

  /** Opens the form on a row's booking (spec §6); a private row has none. */
  #openRecord(record: Model): void {
    if (record.get('kind') !== 'booking' || !this.#controller?.known(String(record.id))) return;
    this.#sheet.open({ bookingId: String(record.id) });
  }

  /** Enter on a row opens its form, as a double-click does; not in the filter row's fields. */
  #onKey = (event: KeyboardEvent): void => {
    if (event.key !== 'Enter' || event.defaultPrevented) return;
    const target = event.composedPath()[0];
    if (!(target instanceof Element) || target.closest('input, textarea, select, button')) return;
    const row = target.closest('.b-grid-row');
    const id = row?.getAttribute('data-id');
    const record = id ? (this.#store()?.getById(id) as Model | undefined) : undefined;
    if (!record) return;
    event.preventDefault();
    this.#openRecord(record);
  };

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

  /** A refusal or failure: its message and event, and a read again when the server's state is unknown or moved. */
  #reject(failure: Failure, type?: string): void {
    this.#messages.refused(failure, type);
    if (failure.reload) void this.#session.requestLoad('reload');
  }

  // --- The window and the controls -----------------------------------------------------------------------------

  #today(): void {
    const window = this.#window;
    if (!window || this.#isInbox()) return;
    const today = this.#todayShown();
    const last = new Date(today.getFullYear(), today.getMonth(), today.getDate() + window.days - 1);
    this.#go(listWindow(isoDate(today), isoDate(last), today));
  }

  #moveWindow(count: number): void {
    const window = this.#window;
    if (!window || this.#isInbox()) return;
    this.#go(stepWindow(window, count));
  }

  #go(window: ListWindow): void {
    const shown = this.#window;
    if (shown && shown.from === window.from && shown.to === window.to) return;
    this.#window = window;
    if (this.#reportedView === undefined) this.#viewMoved = true;
    this.#renderControls();
    void this.#session.requestLoad('range');
  }

  #renderControls(): void {
    this.#controls.render({ view: 'list', title: this.#title(), filterCount: filterParts(this.#filter) });
  }

  #title(): string {
    if (this.#isInbox()) return this.#t(this.#inboxText('title'));
    const window = this.#window;
    if (!window) return '';
    const last = new Date(window.end.getTime() - DAY_MS / 2);
    return dateFormat(this.#plugins.translator.locale, { dateStyle: 'medium' }).formatRange(
      window.start,
      new Date(last.getFullYear(), last.getMonth(), last.getDate()),
    );
  }

  /** The inbox says when it shows only the first requests (spec §12.1). */
  #renderNote(): void {
    const more = this.#isInbox() && this.#more;
    this.#note.hidden = !more;
    this.#note.textContent = more ? this.#t(this.#inboxText('more'), { count: INBOX_LIMIT }) : '';
  }

  /** The toolbar's buttons: the toolbar actions visible now, in the element's language (M4 spec §10.3). */
  #renderToolbar(): void {
    this.#toolbar.render(this.#plugins.toolbarItems(), this.#t('ui.toolbar'), this.#t('ui.toolbar.more'));
  }

  /** Tells the page the window moved (Decision 12), not at the first read; the inbox has no window. */
  #reportView(): void {
    const controller = this.#controller;
    const window = this.#window;
    if (!controller || !window || this.#isInbox()) return;
    const detail: OsListEventMap['os-view-change'] = {
      view: 'list',
      date: window.from,
      start: controller.fromDisplay(window.start),
      end: controller.fromDisplay(window.end),
    };
    const key = JSON.stringify(detail);
    const first = this.#reportedView === undefined && !this.#viewMoved;
    this.#viewMoved = false;
    if (key === this.#reportedView) return;
    this.#reportedView = key;
    if (!first) emit(this, 'os-view-change', detail);
  }

  // --- The filter (spec §8, §12.1) -----------------------------------------------------------------------------

  #filterChoices(): FilterChoices {
    const read = this.#controller?.timeline;
    return read ? { fields: filterFields(read), types: read.booking_types } : { fields: [], types: [] };
  }

  /** A read of another workspace keeps the parts of the filter it knows; the page hears what's left. */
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
      hideTentative: filter.hideTentative,
      ...(fields.length > 0 ? { fields: Object.fromEntries(fields) } : {}),
      ...(bookingTypes.length > 0 ? { bookingTypes } : {}),
    });
    if (JSON.stringify(kept) === JSON.stringify(cleanFilter(filter))) return;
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

  /** The filter as a store filter of its own, beside the filter row's: a row shows when its booking would on the timeline. */
  #applyFilter(): void {
    const store = this.#store();
    const read = this.#controller?.timeline;
    if (!store || !read) return;
    if (isEmptyFilter(this.#filter)) {
      if (store.filters.getBy('id', FILTER_ID)) store.removeFilter(FILTER_ID);
      return;
    }
    const matches = listMatcher(
      compileFilter(this.#filter, { userId: read.user.id, textFields: textFieldKeys(read) }),
      read,
    );
    store.filter({ id: FILTER_ID, filterBy: (record: Model) => matches(listRowOf(record)) });
  }

  /**
   * `status` and `mine` narrow the rows, as a store filter of their own (spec §12.1). What `mine` needs of the read is
   * gathered once per pass, from the read the rows came from (it's applied again with each fill, as the filter is).
   */
  #applyStatus(): void {
    const store = this.#store();
    const options = this.#options;
    if (!store || !options) return;
    const status = options.status;
    const mine = options.mine;
    if (status === null && !mine) {
      if (store.filters.getBy('id', STATUS_ID)) store.removeFilter(STATUS_ID);
      return;
    }
    const read = mine ? this.#controller?.timeline : undefined;
    const isMine =
      read && listMatcher(compileFilter({ mine: true }, { userId: read.user.id, textFields: new Set() }), read);
    store.filter({
      id: STATUS_ID,
      filterBy: (record: Model) => {
        if (status === 'overdue') {
          if (record.get('handover') !== 'overdue') return false;
        } else if (status !== null && record.get('status') !== status) return false;
        if (!mine) return true;
        return isMine !== undefined && record.get('kind') === 'booking' && isMine(listRowOf(record));
      },
    });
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

/** A FilterBar filter over the text a cell shows, ignoring case and accents. */
function textFilter(shown: (record: Model) => string) {
  return ({ value, record }: { value: unknown; record: Model }): boolean => {
    const wanted = foldText(String(value ?? '').trim());
    return wanted === '' || foldText(shown(record)).includes(wanted);
  };
}

/** A text beside a mark in its cell: cut, it ends in "…" and is there to read under the pointer. */
function cellText(text: string): string {
  const safe = StringHelper.encodeHtml(text);
  return `<span class="os-cell-text" title="${safe}">${safe}</span>`;
}

function typeHtml(record: Model): string {
  const name = cellText(String(record.get('typeName') ?? ''));
  const color = String(record.get('color') ?? '');
  // Only a color the server could have stored (#rgb or #rrggbb) goes into the style.
  const dot = /^#[0-9a-f]{3}([0-9a-f]{3})?$/i.test(color)
    ? `<span class="os-type-dot" style="background:${color}" aria-hidden="true"></span>`
    : '';
  return `${dot}${name}`;
}

/** What the filter reads of a stored row. */
function listRowOf(record: Model): ListRow {
  return {
    id: String(record.id),
    kind: record.get('kind') === 'private' ? 'private' : 'booking',
    status: String(record.get('status') ?? ''),
    typeId: String(record.get('typeId') ?? ''),
    typeName: String(record.get('typeName') ?? ''),
    color: String(record.get('color') ?? ''),
    resourceIds: (record.get('resourceIds') as string[] | undefined) ?? [],
    resources: String(record.get('resources') ?? ''),
    start: record.get('start') as Date,
    end: record.get('end') as Date,
    startText: String(record.get('startText') ?? ''),
    endText: String(record.get('endText') ?? ''),
    bookedForId: (record.get('bookedForId') as string | null | undefined) ?? null,
    createdById: (record.get('createdById') as string | null | undefined) ?? null,
    bookedFor: String(record.get('bookedFor') ?? ''),
    createdBy: String(record.get('createdBy') ?? ''),
    description: String(record.get('description') ?? ''),
    fullDescription: String(record.get('fullDescription') ?? ''),
    fields: {},
    allowed: (record.get('allowed') as ListRow['allowed'] | undefined) ?? [],
    seriesId: (record.get('seriesId') as string | null | undefined) ?? null,
    version: (record.get('version') as number | null | undefined) ?? null,
    waiting: (record.get('waiting') as WaitingFor | null | undefined) ?? null,
    handover: (record.get('handover') as ListRow['handover'] | undefined) ?? 'none',
    tentative: record.get('tentative') === true,
  };
}

declare global {
  interface HTMLElementTagNameMap {
    'os-list': OsList;
  }
}
