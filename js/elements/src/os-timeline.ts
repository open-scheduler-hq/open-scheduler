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
 * UI plugins (M4 spec §10) add to it through its `registry` (`defaultRegistry` unless set): a second line on bars (and
 * a booking's name in place of its type's, M10 spec §6.3), tooltip lines, items in the booking menu, and buttons in a
 * toolbar of our own above the timeline. Their texts, and the server plugins' (`GET /v1/plugins`), join the element's
 * messages.
 *
 * The toolbar starts with our own controls (M5 spec §8–§10; `controls="off"` leaves them to the page): Today, Back and
 * Forward, the period's title and the view (day, week, month, year), "Group by" (the workspace tree, a resource field,
 * or none) with Expand all and Collapse all, and the Filter. The `filter` and `groupBy` properties set them, and
 * `os-view-change` and `os-filter-change` tell the page what the user changed.
 */
import { DomHelper, type MenuItemEntry, type Model, StringHelper, Tooltip } from '@bryntum/core-community';
// Grid registers its tree column and tree feature when these modules load, and Scheduler's entry doesn't import them.
import '@bryntum/grid-community/lib/Grid/column/TreeColumn.js';
import '@bryntum/grid-community/lib/Grid/feature/Tree.js';
import type { ColumnStore, Row } from '@bryntum/grid-community';
import type {
  AssignmentModel,
  EventModel,
  ProjectModelCommunity,
  ResourceModel,
  Scheduler,
  SchedulerConfig,
  ViewPreset,
} from '@bryntum/scheduler-community';
// Bryntum's German texts; English is built in.
import '@bryntum/scheduler-community/lib/Scheduler/localization/De.js';
import '@bryntum/scheduler-community/lib/Scheduler/localization/EnGb.js';
import {
  type AssignmentRow,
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
  type FilterBooking,
  filterFields,
  filterParts,
  finestGrid,
  type GroupBy,
  gridOf,
  groupingFields,
  groupLeft,
  groupUtilization,
  type HandoverAction,
  ImageCache,
  isEmptyFilter,
  isZone,
  knownGrouping,
  type LoadKind,
  leftApplies,
  localProblem,
  type MoveChange,
  networkProblem,
  type OverdueTail,
  openTypes,
  dateFormat as osDateFormat,
  overdueTails,
  ProblemError,
  peakLevel,
  type RangeRow,
  type Registry,
  type ResourceRow,
  readUtilization,
  type SchedulerData,
  type SessionHost,
  type StatusAction,
  type Timeline,
  TimelineController,
  type Translator,
  textFieldKeys,
  type Utilization,
  UtilizationFeed,
  type UtilizationLevel,
  type UtilizationMode,
  type UtilizationValue,
  type UtilizationWindow,
  unitLabel,
  unitsLeft,
  utilizationAlt,
  utilizationCells,
  utilizationLeft,
  utilizationPercent,
  utilizationStep,
  utilizationText,
  ViewSession,
  type Workspace,
  type WorkspaceAction,
  weekStartDay,
} from '@open-scheduler/core';
import { ensureIconFont, viewSheets } from './assets';
import { barHtml, isInert, privateName } from './bar';
import { applyBryntumLocale } from './bryntum-locale';
import { askComment } from './comment';
import { Controls, timelineParts } from './controls';
import { daysText, dayText, lastDay } from './days';
import { openDialog } from './dialog';
import { EmptyRows } from './empty-rows';
import { emit, type OsTimelineEventMap } from './events';
import { filterChoices } from './filter-choices';
import { type FilterChoices, FilterPanel } from './filter-panel';
import { drawnDraft, type FormRequest } from './form/open';
import { gestureOn } from './gesture';
import { Narrow } from './narrow';
import {
  ATTRIBUTES,
  dayAsked,
  type HeaderSource,
  readOptions,
  type TimelineOptions,
  utilizationValue,
  VIEWS,
  type View,
} from './options';
import { viewPreset, weekDay, yearDay } from './presets';
import {
  afterYear,
  covers,
  dayOpensAt,
  daysOfYear,
  isoDate,
  loadWindow,
  longestTitle,
  midnightNear,
  opensAt,
  periodTitle,
  type Range,
  step,
  visibleRange,
  weekHeader,
  wholeDays,
  withPeriod,
  yearShows,
} from './range';
import { inDays, inWholeDays, opensOn, type Resolution, rangeAt, rangesHtml, resolutionFor, tailsHtml } from './ranges';
import { type Ground, nearer, pixels, type Span } from './reach';
import { NameWidth, RowHeight, TextSize, TIMELINE_ROW } from './row-height';
import { skipScrollMeasure } from './scroll-measure';
import { allowedOf, dialogTexts, ITEM_RIGHTS, isHandover } from './status';
import { SteadyScheduler } from './steady-scheduler';
import { storeEvent } from './store';
import { LONG_ON_WIDE, syllables } from './syllables';
import { parseTheme, showTheme } from './theme';
import { Toolbar } from './toolbar';
import { isTap, watchTaps } from './touch';
import { MIN_TEXT_WIDTH, utilizationHtml, utilizationPeriod } from './utilization';
import { bookingMenuEntries, keepMenuPoint, putMenuEntries } from './views/booking-menu';
import { bookingTooltip, dayBased, recordWaiting, tipRecord } from './views/booking-tooltip';
import { putRows, type RowStores, removeRows } from './views/bryntum-rows';
import { type Drawn, FormSheet, type SheetHost } from './views/form-sheet';
import { ViewMessages } from './views/messages';
import { askDelete, mayMove, type QuestionsHost } from './views/questions';
import { principalNames, resourcePicture, resourceTooltipHtml } from './views/resource-tooltip';
import { type PluginsHost, ViewPlugins } from './views/view-plugins';
import { followViews } from './views-follow';

export type { HeaderSource } from './options';

const RANGE_DEBOUNCE_MS = 200;
/** The current-time line moves every minute. */
const CLOCK_MS = 60_000;
/** Live changes that ask for it load the timeline again, at most once a second (M3 spec §6.6). */
const RELOAD_EVERY_MS = 1000;
/** The name column’s width in a text of the usual size: a name two groups deep fits. */
const NAME_COLUMN_WIDTH = 260;
/** That usual size: a page's 16 px, or less. */
const USUAL_TEXT = 16;
/** The name column's width while the element is narrow (M5 spec §16.1). */
const NARROW_NAME_COLUMN_WIDTH = 120;
/** The id of our filter on the stores (M5 spec §8.1). */
const FILTER_ID = 'os-filter';
/** The year view draws whole days (M5 spec §10). */
const YEAR_RESOLUTION: Resolution = { unit: 'day', increment: 1 };
const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;
/** The hour a day opens for that isn't today and whose rows have no opening hours. */
const MORNING = 8;
/** The least room to place a period in, in pixels, where the rows have less than a day (`#roomy`). */
const ROOM = 100;
/** How often a move to a period scrolls before it leaves the view where it is (`#scrollTo`). */
const SCROLL_TRIES = 8;

/**
 * Pixels a tick's width may differ by and still be the same: Bryntum works it out again now and then, as 100 after
 * 99.99999999999999. Over a year's days it's less than a pixel, which is what the smallest new width changes.
 */
const SAME_TICK = 0.001;
/** Pixels an edge of the axis may stand beside a midnight and count as there: a scroll lands on whole pixels. */
const BESIDE = 2;

/** Where the time axis starts on the page, and how wide it and its ticks are. */
interface AxisPlace {
  left: number;
  tick: number;
}

function axisPlace(scheduler: Scheduler): AxisPlace {
  const { element } = scheduler.timeAxisSubGrid;
  const left = element.getBoundingClientRect().left + window.scrollX;
  return { left, tick: scheduler.tickSize };
}

/** What we use of Bryntum's time axis column that its typings leave out. */
interface AxisColumn {
  element?: HTMLElement;
  L(key: 'L{TimeAxisColumn.ariaLabel}'): (start: string, end: string) => string;
  updateHeaderAriaLabel: () => void;
}

/** A bar as Bryntum is about to draw it. */
type BarRender = Parameters<NonNullable<SchedulerConfig['eventRenderer']>>[0];

/** A booking's time, as `reach.ts` reads it. */
const spanOf = (event: Pick<EventModel, 'startDate' | 'endDate'>): Span => ({
  start: Number(event.startDate ?? Number.NaN),
  end: Number(event.endDate ?? Number.NaN),
});

/** What we use of Bryntum's time axis model that its typings leave out. */
/** The period a view opened on or moved to last, the day it was taken around, and the day (or hour) it put first. */
interface Opened {
  range: Range;
  around: Date | undefined;
  start: Date;
  /** The day a year narrower than its months has on screen: today, after Today. */
  shows?: Date | undefined;
  /** Whether a read said when a day's rows open (`#hourOf`): it moves the day there once, not with each read after. */
  read?: boolean;
  /** Whether the element has shown since (`#roomy`): a scroll while it's hidden lands anywhere. */
  placed: boolean;
}

/**
 * The bars' margins in a row (Bryntum's `resourceMargin`): with the utilization strip on, bars end 18 px above the row's
 * bottom and the 14 px strip sits in that band (M5 spec §14), both higher in a larger text (`#stripMargin`). `null` would
 * keep the old value (docs/bryntum.md).
 */
const PLAIN_MARGIN = { start: 10, end: 10 };
const STRIP_HEIGHT = 14;
/** What is free over and under the strip, together. */
const STRIP_AIR = 4;
/** What a row needs besides the lines of a name: its own line, at its end. */
const ROW_LINE = 1;
/**
 * The strip reads the window the bars were loaded for, for at most 399 days: the API takes 400, and a clock
 * change can make 400 days of the display zone an hour more.
 */
const UTILIZATION_DAYS = 399;
/** Store changes that don't change bookings: loads (the load reads again itself), filters, sorts, commits. */
const QUIET_ACTIONS = new Set(['dataset', 'relatedstoredataset', 'read', 'filter', 'sort', 'group', 'clearchanges']);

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

/** The schedule tooltip's hook for a message under its time (missing from Bryntum's config typings). */
type TipText = (date: Date, event: Event | undefined, resourceRecord: ResourceModel | undefined) => string;
/**
 * The schedule tooltip's own parts we touch (docs/bryntum.md): its tip, made at the first paint, which asks `getHtml`
 * at each pointer move, and the row it last built its text for.
 */
interface ScheduleTip {
  getText: TipText;
  generateTipContent: (at: { date: Date; event?: Event; resourceRecord?: ResourceModel }) => string;
  clockTemplate: ClockTemplate;
  messageTemplate: (data: { message: string }) => string;
  /** The time its content was last made for: it's made again once the pointer is over another. */
  lastTime: Date;
  hoverTip?: { getHtml: (context: { event?: Event }) => unknown };
  lastResourceId: unknown;
}

/** A date with its little calendar or clock, as Bryntum's tips show it. */
interface ClockTemplate {
  template: (data: { date: Date; text: string; cls?: string }) => string;
}

/** What drags, resizes or draws a bar: its tip shows a start and an end (docs/bryntum.md). */
interface SpanTip {
  clockTemplate: ClockTemplate;
  tooltipTemplate: (data: SpanTipData) => string;
}

/** A part of a name in its cell: text, or an element as Bryntum's `DomConfig` has it. */
type NamePart = string | { tag: string; class: string; children?: NamePart[] };

/** How Bryntum's tips write an end; not in the typings (docs/bryntum.md). */
interface SaysEnds {
  getFormattedEndDate: (end: Date, start: Date) => string;
}

interface SpanTipData {
  eventRecord?: EventModel;
  startDate: Date;
  endDate: Date;
  startClockHtml: string;
  endClockHtml: string;
}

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
  readonly #toolbar: Toolbar;
  readonly #frame: HTMLElement;
  /** Watches the element's width while it's on a page (M5 spec §16.1). */
  #narrow: Narrow | undefined;
  /** The height the page sets for a row, watched while the element is on a page (M11 spec §4). */
  #pageRow: RowHeight | undefined;
  /** The width the name column has for the page's text, and the one it got last: the user may drag it to another. */
  /** The timeline's text: its rows' parts grow with one that is larger than usual. */
  #text: TextSize | undefined;
  /** How high the strip is, and for a text of which size (`#stripMargin`). */
  #stripFits = STRIP_HEIGHT;
  #stripPage = USUAL_TEXT;
  #nameRoom: NameWidth | undefined;
  #nameGiven: number | undefined;
  /** Whether a name takes two lines before it is cut. */
  #shortNames = false;
  /** The words a plugin says under names, watched for the lines they take. */
  #notes: ResizeObserver | undefined;
  /** The page's properties read here rather than in the stylesheet, while the rows are drawn (`#pageValue`). */
  readonly #pageValues = new Map<string, string>();
  /** For each row drawn just now, what ground is beside its bars (`#groundOf`). */
  readonly #grounds = new Map<string, (bar: Span) => Ground>();
  /** The UI plugins: the registry, the server's plugins and the translator with their texts (M4 spec §10). */
  readonly #plugins: ViewPlugins = new ViewPlugins(this.#pluginsHost());
  /** The edit path the views share (M5 spec §2.2): loads, edits, holds and the stream. */
  readonly #session: ViewSession = new ViewSession(this.#sessionHost(), { reloadEveryMs: RELOAD_EVERY_MS });
  /** The form's sheet (M5 spec §6). */
  readonly #sheet: FormSheet = new FormSheet(this.#sheetHost());
  /** Toasts, the "offline" mark, and the events of refusals and failures. */
  readonly #messages: ViewMessages;
  #repaintPending = false;
  #options: TimelineOptions | undefined;
  #getHeaders: HeaderSource | undefined;
  #controller: TimelineController | undefined;
  #scheduler: Scheduler | undefined;
  /** The tree column's tooltip of a resource; destroyed with the scheduler. */
  #resourceTip: Tooltip | undefined;
  /** The pictures the tooltip shows, as `blob:` URLs fetched with the element's client; revoked on teardown. */
  #images: ImageCache | undefined;
  /** The window the stores hold, and the latest range Bryntum showed. */
  #loaded: Range | undefined;
  /**
   * The load on its way, and its window: a range inside it waits for it instead of asking again. `due`: it's a reload,
   * or came in the place of one, so it isn't let go (`#letGo`).
   */
  #loading: { window: Range; due: boolean; done: Promise<boolean> } | undefined;
  #visible: Range | undefined;
  #loadToken = 0;
  /** Counts the moves to a period, so only the latest one scrolls again (`#scrollTo`). */
  #move = 0;
  /** Whether the latest move is on its way: what's on screen meanwhile isn't where the user scrolled. */
  #moving = false; // and `#heading` the day it goes to
  #heading: Date | undefined;
  #opened: Opened | undefined;
  /** Today by the clock known when the timeline was made, where the page names no day; until the first read. */
  #openedOn: Date | undefined;
  /** Watches the time axis's width, which the days on screen depend on. */
  #axis: ResizeObserver | undefined;
  /** The axis's width when it last changed. */
  #axisWas: number | undefined;
  /** The time axis when the user took hold of a bar (`#daysMoved`). */
  #heldAt: AxisPlace | undefined;
  /** The axis got another width while a bar was held: a week's days share it once the bar is let go. */
  #shareLater = false;
  /** How wide the rows' scrollbar was when it last showed. */
  #scrollbar: number | undefined;
  #rangeTimer: ReturnType<typeof setTimeout> | undefined;
  #scheduled = false;
  #rebuildClient = true;
  #warnedMissing = false;
  /** Whether the bar Bryntum is about to make comes from a double click, not from drawing. */
  #doubleClicked = false;
  /** Non-working time and blocked periods by row id, from the last load. */
  #ranges: Record<string, RangeRow[]> = {};
  /** Whether the user may book here, from the last load (M3 spec §3.8); until it says so, nothing is drawn. */
  #canBook = false;
  #clock: ReturnType<typeof setInterval> | undefined;
  #warnedZone: string | undefined;
  /** The holds on the bars the user drags or resizes: their changes and loads wait. */
  #dragHold: (() => void) | undefined;
  #resizeHold: (() => void) | undefined;
  /** Our controls in the toolbar, and the filter's panel (M5 spec §8.2, §9, §10). */
  readonly #controls: Controls;
  readonly #panel: FilterPanel;
  /** What stands in the rows' place while there is none. */
  readonly #emptyRows: EmptyRows;
  /** The view shown: the `view` attribute's until the user picks another. */
  #view: View = 'month';
  /** The filter and the grouping (M5 spec §8, §9). The element doesn't store them; a page that wants them does. */
  #filter: Filter = {};
  /** The workspace whose read the filter was last checked against: another one keeps only what it knows. */
  #filterWorkspace: string | undefined;
  #groupBy: GroupBy = 'tree';
  /** The rows collapsed in each grouping, for the element's life; the grouping whose rows the stores hold. */
  readonly #collapsed = new Map<GroupBy, Set<string>>();
  /** The grouping and row filter whose matches the timeline last opened the collapsed groups for, as JSON. */
  #openedFor = '';
  /** The day the year view was last opened around, by the user, the page or Today (`afterYear`). */
  #yearAround: Date | undefined;
  #storeGrouping: GroupBy | undefined;
  #expandable = false;
  #warnedGroup: string | undefined;
  /** The filter waits while a drag or resize holds a bar or an edit is open, so the row dropped on stays till then. */
  #refilterPending = false;
  /** Other rows were asked for (a search, a grouping), and aren't drawn yet: they start with the first one. */
  #rowsAsked = false;
  /** The ids of the rows the filter shows; undefined without one. */
  #rowsShown: string | undefined;
  #refilterQueued = false;
  /** `os-view-change`: its debounce, and the view the page last heard of (none before the first load). */
  #viewTimer: ReturnType<typeof setTimeout> | undefined;
  #reportedView: string | undefined;
  /** The days the user scrolled a year to, as it named them (its own first day opens it), and the last one it named. */
  readonly #yearDays = new Set<string>();
  #yearDay: string | undefined;
  /** Whether the user or the page moved the view since the last report: a change, even before the first report. */
  #viewMoved = false;
  /**
   * The utilization strip (M5 spec §14): whether it shows; the `utilization` attribute's value it last followed (the
   * toggle and the property hold until that changes); the last answer and its entries by resource; and what the feed
   * reads, so a new window reads at once and a new step, controller or week start clears the strip first.
   */
  #utilization: UtilizationMode = 'off';
  /** What the toggle turns on: the workspace's or the page's last mode that wasn't off. */
  #utilizationOn: 'percent' | 'left' = 'percent';
  /**
   * The settings the page or the user picked: the workspace's `views` no longer moves them;
   * and the `views` the element last followed, so a read that brings the same ones changes nothing.
   */
  readonly #picked = { view: false, groupBy: false, utilization: false };
  #viewsFollowed: string | undefined;
  /** The overdue tails (decision 27) by resource, as of the last repaint; their key, to repaint when they change. */
  #tails = new Map<string, OverdueTail[]>();
  #tailsKey = '';
  #utilizationAttribute: string | null | undefined;
  #utilizationAnswer: Utilization | null = null;
  #utilizationEntries = new Map<string, Utilization['resources'][number]>();
  #utilizationKey: string | undefined;
  #utilizationSource: { controller: TimelineController; kind: string } | undefined;
  readonly #utilizationFeed = new UtilizationFeed(
    (window, signal) => this.#readUtilization(window, signal),
    (data) => {
      this.#paintUtilization(data);
      if (data) this.#messages.stripOver();
    },
    {
      failed: (error) =>
        this.#messages.stripFailed(error instanceof ProblemError ? error.problem : networkProblem(error)),
    },
  );
  /** The answer's buckets' starts, as instants, for the bucket under the pointer. */
  #utilizationStarts: number[] = [];
  /** The answer's buckets by name ("Wed, Dec 16"), in the language they were made in (`#periodAt`). */
  #periodNames: { answer: Utilization | null; translator: Translator; weekStart: number; names: string[] } | undefined;
  /** The tip whose `getHtml` is watched, and what the pointer was over at its last move. */
  #watchedTip: object | undefined;
  #tipKey = '';

  constructor() {
    super();
    this.#root = this.attachShadow({ mode: 'open' });
    keepMenuPoint(this.#root); // menus from a held finger or the keyboard stay open (views/booking-menu.ts)
    watchTaps(this.#root); // a tap opens a booking, whatever the browser's click says (touch.ts)
    this.#root.adoptedStyleSheets = viewSheets(parseTheme(this.getAttribute('theme')));
    this.#container = this.ownerDocument.createElement('div');
    this.#container.className = 'os-root';
    // The toolbar and the timeline share a column of their own, whatever `display` the page gives the element.
    const frame = this.ownerDocument.createElement('div');
    frame.className = 'os-frame os-timeline';
    frame.append(this.#container);
    this.#root.append(frame);
    this.#frame = frame;
    this.#toolbar = new Toolbar(frame, this.#container);
    this.#controls = new Controls(
      this.#toolbar.controls,
      {
        today: () => this.#today(),
        back: () => this.#stepBy(-1),
        forward: () => this.#stepBy(1),
        view: (view) => {
          const known = VIEWS.find((one) => one === view);
          if (known) {
            this.#picked.view = true;
            this.#pickView(known);
          }
        },
        groupBy: (groupBy) => {
          this.#picked.groupBy = true;
          void this.#regroup(groupBy);
        },
        expandAll: () => void this.#tree()?.expandAll(),
        collapseAll: () => void this.#tree()?.collapseAll(),
        toggleFilter: (anchor) => this.#panel.toggle(anchor, this.#filter, this.#filterChoices()),
        toggleUtilization: () => {
          this.#picked.utilization = true;
          this.#setUtilization(this.#utilization === 'off' ? this.#utilizationOn : 'off', true);
        },
      },
      this.#words,
    );
    this.#panel = new FilterPanel((filter) => this.#userFilter(filter), this.#words);
    this.#emptyRows = new EmptyRows(frame, () => this.#clearFilter(), this.#words);
    this.#messages = new ViewMessages(this, this.#root, (type) => this.#plugins.wordsFor(type));
  }

  /** What the session needs of the timeline (M5 spec §2.2). */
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

  /** What the plugins need of the timeline. */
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
        return view.#shownDays();
      },
      toast: (message, kind) => this.#messages.toast(message, kind),
      dialog: (options) => this.dialog(options),
      reload: () => this.reload(),
      actionFailed: () => this.#messages.actionFailed(),
      textsChanged: () => {
        this.#retext();
        this.#repaintBars();
      },
    };
  }

  /** What the form's sheet needs of the timeline. */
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

  /** The UI registry whose contributions the timeline shows (M4 spec §10.3); `defaultRegistry` unless set. */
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
    const before = JSON.stringify(this.#filter);
    this.#filter = cleanFilter(value);
    this.#panel.sync(this.#filter);
    if (JSON.stringify(this.#filter) !== before) this.#rowsAsked = true; // not a page that only draws again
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
    this.#picked.groupBy = true;
    void this.#regroup(typeof value === 'string' && value.trim() !== '' ? value.trim() : 'tree');
  }

  /**
   * What each row's utilization strip says (M5 spec §14): `off`, `percent` or `left`. The
   * `utilization` attribute sets it, else the workspace's `views.utilization`; the toolbar's toggle and this property
   * (also `true` and `false`) change it until the attribute changes again.
   */
  get utilization(): UtilizationMode {
    return this.#utilization;
  }

  set utilization(value: unknown) {
    this.#picked.utilization = true;
    this.#setUtilization(utilizationValue(value), true);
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
      if (this.#scheduler) this.#scheduler.rowHeight = pixels ?? TIMELINE_ROW;
      this.#fitRows();
      this.#repaintBars(); // the names with words under them ask again whether both fit
    });
    this.#text ??= new TextSize(this.#frame, () => {
      this.#fitRows();
      // A week's days share the axis as far as each holds its name. Where the axis has another width too, as in an
      // element that shows just now, its own observer places the period, once Bryntum knows that width.
      if (this.#scheduler && this.#axisWidth(this.#scheduler) === this.#axisWas) this.#refit();
    });
    this.#notes ??= new ResizeObserver((entries) => this.#wrapNoted(entries));
    this.#nameRoom ??= new NameWidth(this.#frame, () => {
      if (this.#nameColumn?.width !== this.#nameGiven) return; // the user dragged it
      const short = this.#shortNames;
      this.#fitNames();
      if (short !== this.#shortNames) this.#repaintBars(); // the names break at other places
    });
    this.ownerDocument.addEventListener('visibilitychange', this.#onVisibility);
    this.#plugins.connect(); // the registry may have changed while the element was off the page
    this.#upgrade('registry');
    this.#upgrade('getHeaders');
    this.#upgrade('filter');
    this.#upgrade('groupBy');
    this.#upgrade('utilization');
    this.#schedule();
  }

  disconnectedCallback(): void {
    this.ownerDocument.removeEventListener('visibilitychange', this.#onVisibility);
    this.#narrow?.disconnect();
    this.#narrow = undefined;
    this.#pageRow?.disconnect();
    this.#pageRow = undefined;
    this.#nameRoom?.disconnect();
    this.#nameRoom = undefined;
    this.#text?.disconnect();
    this.#text = undefined;
    this.#notes?.disconnect();
    this.#notes = undefined;
    this.#plugins.disconnect();
    // A dialog off the page would never answer: it closes, answering null, and what waited for it goes on.
    for (const dialog of this.#root.querySelectorAll('dialog')) dialog.close();
    this.#toolbar.render([], this.#t('ui.toolbar'), this.#t('ui.toolbar.more'));
    this.#loadToken++;
    this.#loading = undefined;
    this.#stopLive();
    clearTimeout(this.#rangeTimer);
    clearTimeout(this.#viewTimer);
    this.#reportedView = undefined; // back on a page, its first render is no change
    this.#viewMoved = false;
    this.#storeGrouping = undefined;
    this.#stopUtilization();
    this.#panel.close();
    clearInterval(this.#clock);
    this.#clock = undefined;
    this.#messages.clear();
    this.#resourceTip?.destroy();
    this.#resourceTip = undefined;
    this.#images?.dispose();
    this.#images = undefined;
    this.#axis?.disconnect();
    this.#axis = undefined;
    this.#axisWas = undefined;
    this.#scheduler?.destroy();
    this.#scheduler = undefined;
    this.#sayEmpty();
    this.#loaded = undefined;
    this.#visible = undefined;
    this.#yearDays.clear();
    this.#yearDay = undefined;
    this.#options = undefined;
    // The bars the user was busy with went with the scheduler; back on a page, a new controller starts afresh.
    this.#releaseDrag();
    this.#releaseResize();
    this.#sheet.close();
    this.#session.reset(); // a waiting resync gives up: the timeline is gone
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

  /** Loads the timeline again, e.g. after the host changed bookings through the API. */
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
  #upgrade(name: 'registry' | 'getHeaders' | 'filter' | 'groupBy' | 'utilization'): void {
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
    const read = readOptions((name) => this.getAttribute(name), new Date(), this.#controller?.workspaceZone);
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
      if (before) this.#loaded = this.#loading = undefined; // holiday names come in the page's language: load them again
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
      this.#images?.dispose();
      this.#images = new ImageCache(client);
      this.#loaded = this.#loading = undefined;
      void this.#plugins.load(options.locale);
    } else if (before?.locale !== options.locale) {
      void this.#plugins.load(options.locale); // their texts in the new language
    }
    if (options.live) this.#startLive();
    else this.#stopLive();
    // `view` and `date` move the view, unless they name the view and the day it shows already: a page that copies
    // os-view-change into them keeps the user where they scrolled. Another language keeps the period the user is on
    // (its weeks may start elsewhere). A year moves a day with every few pixels: the day it named last is where it is,
    // though the user may be further on by now, and one it named before is the way back there.
    const anchor = this.#anchor();
    const day = isoDate(options.date);
    const named = options.view === 'year' && this.#yearDays.has(day);
    const late = options.view === 'year' && day === this.#yearDay;
    const shown = options.view === this.#view && anchor !== undefined && (isoDate(anchor) === day || late);
    const moved = (before === undefined || before.view !== options.view || dayAsked(before, options)) && !shown;
    if (!this.#scheduler) {
      this.#view = options.view;
      const visible = visibleRange(options.view, options.date, this.#weekStart());
      this.#scheduler = this.#createScheduler(options.view, visible);
      this.#resourceTip = this.#createResourceTip(this.#scheduler);
      this.#visible = visible;
      const placed = this.#roomy(this.#scheduler);
      this.#opened = { range: visible, around: options.date, start: visible.start, placed };
      this.#refit();
      this.#axis = new ResizeObserver(() => this.#axisChanged());
      this.#axis.observe(this.#scheduler.timeAxisSubGrid.element);
      this.#yearAround = options.date;
      this.#openedOn = options.dateGiven ? undefined : options.date;
    } else if (moved) {
      this.#go(options.view, visibleRange(options.view, options.date, this.#weekStart()), options.date);
      if (named) this.#backTo(options.date);
    } else if (before && before.locale !== options.locale && anchor && this.#view !== 'year') {
      // The middle of the period shown: a week from Sunday becomes the week from Monday that holds most of it.
      const shown = visibleRange(this.#view, anchor, weekStartDay(before.locale));
      const middle = new Date((shown.start.getTime() + shown.end.getTime()) / 2);
      this.#go(this.#view, visibleRange(this.#view, middle, this.#weekStart()), this.#unmoved()?.around ?? anchor);
    }
    // The attribute sets the strip when it changes; absent at first, it leaves what the property set.
    const attribute = this.getAttribute('utilization');
    if (attribute !== this.#utilizationAttribute) {
      const first = this.#utilizationAttribute === undefined;
      this.#utilizationAttribute = attribute;
      if (options.utilization !== null) {
        this.#picked.utilization = true;
        this.#setUtilization(options.utilization, !first);
      } else if (!first) {
        // Taken away: the workspace's setting again.
        this.#picked.utilization = false;
        this.#setUtilization(this.#workspaceViews().utilization ?? 'off', true);
      }
    }
    if (options.viewGiven) this.#picked.view = true;
    if (before && `${before.resources}` !== `${options.resources}`) this.#rowsAsked = true; // the page's own search
    const limits = ({ resources, resourcesIfBooked }: TimelineOptions) => `${resources};${resourcesIfBooked}`;
    if (before && limits(before) !== limits(options)) this.#applyFilter();
    if (before && before.openResources !== options.openResources) this.#repaintBars(); // the names with them
    this.#setParts();
    this.#toolbar.showControls(options.controls);
    if (!options.controls) this.#panel.close();
    this.#renderControls();
    this.#sayEmpty(); // another workspace isn't read yet; the controls may be gone
    await this.#session.requestLoad(this.#loaded === undefined ? 'reload' : 'range');
  }

  /** `#t` as a function to hand on. */
  #words = (code: string, params?: Record<string, unknown>): string => this.#t(code, params);

  #t(code: string, params?: Record<string, unknown>): string {
    return this.#plugins.t(code, params);
  }

  /** An unknown zone shows the workspace's (spec §10.2); a host developer gets told once. */
  #checkZone(zone: string | null): void {
    if (zone === null || zone.toLowerCase() === 'local' || isZone(zone) || this.#warnedZone === zone) return;
    this.#warnedZone = zone;
    console.warn(`<os-timeline> doesn't know the time zone "${zone}"; it shows the workspace's.`);
  }

  /**
   * The tag's words, Bryntum's locale and the first day of the week (M5 spec §15): Bryntum's locale is the page's,
   * so the scheduler gets the tag's own `weekStartDay`.
   */
  #applyLocale(locale: string): void {
    this.#plugins.syncTranslator(locale);
    applyBryntumLocale(locale);
    this.#applyWeekStart(weekStartDay(locale));
    this.#retext();
  }

  /**
   * The first day of the week, on the scheduler and on its time axis: the axis takes the scheduler's only when it's
   * made, and keeps its own after (docs/bryntum.md). Built again, the axis draws its week ticks from the new day, as
   * Bryntum's own locale change does.
   */
  #applyWeekStart(day: number): void {
    const scheduler = this.#scheduler as unknown as
      | {
          weekStartDay: number;
          timeAxis: { weekStartDay: number; autoAdjust: boolean; reconfigure(config: object): void };
        }
      | undefined;
    if (!scheduler) return;
    scheduler.weekStartDay = day;
    const axis = scheduler.timeAxis;
    if (axis.weekStartDay === day) return;
    axis.weekStartDay = day;
    const autoAdjust = axis.autoAdjust;
    axis.reconfigure({ autoAdjust: false });
    axis.autoAdjust = autoAdjust;
  }

  /** Our texts on screen, again in the translator's words: the offline mark, the toolbar, the name column, blocks. */
  #retext(): void {
    this.#messages.retext();
    this.#renderToolbar();
    this.#panel.offer(this.#filter, this.#filterChoices(), true);
    this.#renderControls();
    this.#sayEmpty();
    const scheduler = this.#scheduler;
    if (!scheduler) return;
    const column = (scheduler.columns as ColumnStore).first as unknown as { text: string } | undefined;
    if (column) column.text = this.#t('ui.name');
    scheduler.eventStore.forEach((record: Model) => {
      if (isBusy(record)) record.set('name', this.#t('ui.busy'));
      else if (record.get('kind') === 'private') record.set('name', privateName(record.get('label'), this.#words));
    });
  }

  /**
   * A resource row's tooltip on the tree column: its name, what a plugin says under it, first picture and fields, after
   * a 500 ms hover; none for a group row. Its picture comes through the element's client, never an `<img>` URL.
   */
  #createResourceTip(scheduler: Scheduler): Tooltip {
    return new Tooltip({
      forElement: scheduler.element,
      forSelector: '.b-tree-cell',
      hoverDelay: 500,
      hideDelay: 100,
      showOnHover: true,
      cls: 'os-resource-tooltip',
      maxWidth: 320,
      getHtml: async ({ activeTarget }) => {
        // Bryntum asks again on another locale, over no row then.
        const record = activeTarget ? (scheduler.getRecordFromElement(activeTarget) as Model | undefined) : undefined;
        const resourceId = record?.get('resourceId') as string | null | undefined;
        const read = this.#controller?.timeline;
        const resource = resourceId ? read?.resources.find((r) => r.id === resourceId) : undefined;
        if (!read || !resource) return '';
        const types = read.resource_types ?? [];
        const picture = resourcePicture(resource, types);
        const url = picture && this.#images ? await this.#images.url(picture) : null;
        const locale = this.#options?.locale ?? 'en';
        const note = this.#plugins.resourceNote(() => resource);
        const deps = { locale, encode: StringHelper.encodeHtml, names: principalNames(read), note };
        return resourceTooltipHtml(resource, types, deps, url);
      },
    });
  }

  #createScheduler(view: View, visible: Range): Scheduler {
    const rowHeight = this.#pageRow?.read();
    const scheduler = new SteadyScheduler({
      appendTo: this.#container,
      rootElement: this.#root,
      height: '100%',
      emptyText: '', // ours stands there (`#sayEmpty`)
      ...(rowHeight === undefined ? {} : { rowHeight }),
      // Bryntum's CSS check would load Font Awesome and its CSS from CDNs; everything is bundled instead.
      detectCSSCompatibilityIssues: false,
      infiniteScroll: true, // every view scrolls on into the days before and after (M5 spec §10)
      // Bryntum's own zoom leaves the view the toolbar names; the wheel with Ctrl, and a pinch, are the browser's zoom.
      zoomOnMouseWheel: false,
      zoomOnTimeAxisDoubleClick: false,
      // A week's and a year's days get their width from us (`#shareAxis`). Bryntum's fitting also gives the finest snap
      // a pixel: in a workspace that books by the minute, a day got 1440 px as soon as the axis was laid out again.
      suppressFit: true,
      // Drags and resizes snap while they move, to the booking type's grid (M2 spec §10.4).
      snap: true,
      ...(this.#utilization !== 'off' ? { resourceMargin: this.#stripMargin() } : {}),
      // The tag's first day (M5 spec §15.2), whatever Bryntum's locale says: its week rows and the week view follow.
      weekStartDay: this.#weekStart(),
      viewPreset: this.#preset(view),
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
      columns: [
        {
          type: 'tree',
          field: 'name',
          text: this.#t('ui.name'),
          width: this.#nameWidth(),
          // Bryntum's tree column holds at least 150 px, more than a narrow element gives it (M5 spec §16.1).
          minWidth: NARROW_NAME_COLUMN_WIDTH,
          editable: false,
          renderer: ({ value, record }: { value: unknown; record: Model }) =>
            this.#nameCell(String(value ?? ''), record),
        },
      ],
      eventRenderer: (bar: BarRender) => {
        const { eventRecord } = bar;
        this.#reach(bar);
        return barHtml(
          this.#plugins.barName(() => this.#bookingContext(eventRecord)) || (eventRecord.name ?? ''),
          eventRecord.get('seriesId'),
          StringHelper.encodeHtml,
          this.#barExtra(eventRecord),
          true,
        );
      },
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
      // A tap opens it too: a touch screen sends no double click (M5 spec §16.2).
      eventClick: ({ eventRecord, event }: { eventRecord: EventModel; event: Event }) => {
        if (isTap(event)) this.#openBooking(eventRecord);
        else this.#clicked(eventRecord);
      },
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
    scheduler.element.addEventListener('click', this.#openResource);
    scheduler.element.addEventListener('keydown', this.#openResource);
    (scheduler.timeAxisColumn as unknown as AxisColumn).updateHeaderAriaLabel = this.#nameAxis;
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
    scheduler.on({
      eventDragStart: this.#holdAxis,
      eventResizeStart: this.#holdAxis,
      dragCreateStart: this.#holdAxis,
      afterEventDrop: this.#barLetGo,
      eventDragAbort: this.#barLetGo,
      eventDragReset: this.#barLetGo,
      eventResizeEnd: this.#barLetGo,
      afterDragCreate: this.#barLetGo,
    });
    // What a row shows depends on the bars it holds: a change to them applies the filter again (M5 spec §8.1).
    scheduler.eventStore.on('change', this.#refilterSoon);
    scheduler.assignmentStore.on('change', this.#refilterSoon);
    // Before Bryntum draws what changed: it does on the same event, which comes before `change`.
    scheduler.eventStore.on({ changePreCommit: this.#forgetGrounds, prio: 100 });
    scheduler.assignmentStore.on({ changePreCommit: this.#forgetGrounds, prio: 100 });
    // An edit, a snap-back or a live change may change utilization: the strip reads again once they settle (§14).
    scheduler.eventStore.on('change', this.#utilizationChanged);
    scheduler.eventStore.on('change', this.#tailsChanged);
    scheduler.assignmentStore.on('change', this.#utilizationChanged);
    // Hovering the empty schedule names the holiday, exception or blocked period under the pointer.
    const scheduleTooltip = scheduler.features.scheduleTooltip as unknown as ScheduleTip;
    scheduleTooltip.getText = (date, event, resourceRecord) => {
      this.#watchTip(scheduleTooltip);
      return this.#rangeText(date, event, resourceRecord);
    };
    this.#sayDays(scheduler, scheduleTooltip);
    scheduler.element.addEventListener('focusout', ({ target }) => this.#leftBar(scheduler, target as Element));
    clearInterval(this.#clock);
    this.#clock = setInterval(this.#repaintRanges, CLOCK_MS);
    return scheduler;
  }

  /**
   * A bar the keyboard gives the focus shows its tip. Bryntum hides one only as the pointer moves on (docs/bryntum.md),
   * so the tip goes here with the focus, unless the pointer is on the bar.
   */
  #leftBar(scheduler: Scheduler, left: Element): void {
    const { tooltip } = scheduler.features.eventTooltip as unknown as { tooltip?: Tooltip };
    if (tooltip?.isVisible && left.contains(tooltip.activeTarget) && !left.matches(':hover')) void tooltip.hide();
  }

  /**
   * Where the timeline snaps to days, its tips name days, not midnights: the one under the pointer, and those of a bar
   * being drawn, moved or resized as the days it takes, the last one included.
   */
  #sayDays(scheduler: Scheduler, hover: ScheduleTip): void {
    const snapsToDays = () => inDays(scheduler.timeResolution as Resolution);
    const locale = () => this.#plugins.translator.locale;
    const ownHover = hover.generateTipContent.bind(hover);
    hover.generateTipContent = (at) => {
      if (!snapsToDays()) return ownHover(at);
      hover.lastTime = at.date;
      const message = hover.getText(at.date, at.event, at.resourceRecord);
      return (
        hover.clockTemplate.template({ date: at.date, text: dayText(at.date, locale()) }) +
        (message && hover.messageTemplate({ message }))
      );
    };
    const { eventDrag, eventResize, eventDragCreate } = scheduler.features;
    for (const feature of [eventDrag, eventResize, eventDragCreate] as unknown as SpanTip[]) {
      const own = feature.tooltipTemplate;
      feature.tooltipTemplate = (data) => {
        if (!snapsToDays())
          return own(feature === (eventDrag as unknown) ? this.#sayDraggedEnd(scheduler, data) : data);
        const { startDate: date, endDate } = data;
        const text = daysText(date, endDate, locale());
        return own({ ...data, startClockHtml: feature.clockTemplate.template({ date, text }), endClockHtml: '' });
      };
    }
  }

  /** A dragged bar's tip says the end its drop will send (`draggedEnd`), where the clocks change on the way. */
  #sayDraggedEnd(scheduler: Scheduler, data: SpanTipData): SpanTipData {
    const { eventRecord, startDate, endDate } = data;
    const end = eventRecord && this.#controller?.draggedEnd(String(eventRecord.id), startDate);
    if (!end || end.getTime() === endDate.getTime()) return data;
    const { clockTemplate } = scheduler.features.eventDrag as unknown as SpanTip;
    const text = (scheduler as unknown as SaysEnds).getFormattedEndDate(end, startDate);
    const endClockHtml = clockTemplate.template({ date: end, text, cls: 'b-sch-tooltip-end-date' });
    return { ...data, endDate: end, endClockHtml };
  }

  /**
   * Busy blocks, private blocks and other workspaces' bookings get no menu. A booking's menu (the views' shared one,
   * M5 spec §2.2) offers what its status allows and the user may do (M3 spec §3.8), in the element's language, before
   * Bryntum's Delete; then the plugins' items. Bryntum shows no menu when every item is hidden.
   */
  #processMenu = ({ eventRecord, items }: { eventRecord: EventModel; items: Record<string, MenuItemEntry> }) => {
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
        status: (action) => void this.#changeStatus(action, eventRecord),
        plugins: this.#plugins.menuItems(() => this.#bookingContext(eventRecord)),
      },
    );
    if (!entries) return false;
    putMenuEntries(items, entries);
    const allowed = allowedOf(eventRecord.get('allowed'));
    for (const [id, action] of Object.entries(ITEM_RIGHTS)) {
      const item = items[id];
      if (typeof item === 'object' && item !== null && !allowed.includes(action)) item.hidden = true;
    }
    const { deleteEvent } = items;
    if (typeof deleteEvent === 'object' && deleteEvent !== null && !this.#options?.deletable) deleteEvent.hidden = true;
    return true;
  };

  /** Drawing a booking and double-click creating need `book` (M3 spec §3.8). */
  #applyActions(scheduler: Scheduler, actions: readonly WorkspaceAction[]): void {
    this.#plugins.workspaceActions = actions;
    this.#canBook = actions.includes('book');
    const create = scheduler.features.eventDragCreate as { disabled: boolean } | undefined;
    if (create) create.disabled = !this.#canBook;
  }

  /** A bar's tooltip (the views' shared one, M5 spec §2.2). */
  #tooltip(record: EventModel): string {
    return bookingTooltip(tipRecord(record), {
      t: this.#words,
      locale: this.#plugins.translator.locale,
      encode: StringHelper.encodeHtml,
      // A day-based type's booking reads as the days it includes (M2 spec §10.4).
      typeOf: (typeId) => this.#typeOf(typeId),
      dayBased: (typeId) => dayBased(this.#typeOf(typeId)?.granularity, this.#showsWorkspaceZone()),
      pluginLines: () => this.#pluginLines(record),
    });
  }

  // --- UI plugins (M4 spec §10) ------------------------------------------------------------------------------

  /** Renders the bars again, for their plugin lines; while the user is busy with one, once they're done. */
  #repaintBars(): void {
    if (!this.#scheduler || this.#repaintPending) return;
    if (!this.#session.busy) {
      this.#scheduler.refreshRows();
      return;
    }
    this.#repaintPending = true;
    void this.#session.whenIdle().then(() => {
      this.#repaintPending = false;
      this.#scheduler?.refreshRows();
    });
  }

  /**
   * What a contribution about a booking gets (spec §10.2). None for a bar that isn't one of the workspace's bookings, or
   * not yet saved.
   */
  #bookingContext(record: EventModel): BookingContext | undefined {
    if (isInertRecord(record) || record.isCreating) return undefined;
    return this.#plugins.bookingContext(String(record.id), record.get('allowed'));
  }

  /** A plugin's second line on a booking's bar, or ''. */
  #barExtra(record: EventModel): string {
    return this.#plugins.barLine(() => this.#bookingContext(record));
  }

  /** Plugins' lines in a booking's tooltip. */
  #pluginLines(record: EventModel): string[] {
    return this.#plugins.tooltipLines(() => this.#bookingContext(record));
  }

  /** The toolbar's buttons: the toolbar actions visible now, in the element's language (spec §10.3). */
  #renderToolbar(): void {
    this.#toolbar.render(this.#plugins.toolbarItems(), this.#t('ui.toolbar'), this.#t('ui.toolbar.more'));
  }

  // --- Loading -------------------------------------------------------------------------------------------------

  #onRange = ({ new: range }: { new: { startDate: Date; endDate: Date } }): void => {
    this.#visible = { start: range.startDate, end: range.endDate };
    this.#renderControls(); // the title follows what's visible
    this.#viewSoon();
    clearTimeout(this.#rangeTimer);
    this.#rangeTimer = setTimeout(() => {
      this.#renderToolbar(); // `visible` may depend on the range
      void this.#session.requestLoad('range'); // a load, or none needed, brings the strip along (#loadFor)
    }, RANGE_DEBOUNCE_MS);
  };

  /**
   * The session's load (it waits for open edits and for the bars the user is busy with): `range` loads only when the
   * visible range left the loaded window; `reload` always, and asks for the server's plugins again if that failed.
   */
  async #loadFor(kind: LoadKind): Promise<boolean> {
    if (kind === 'reload') this.#plugins.retry();
    const options = this.#options;
    const visible = this.#visible;
    if (!options || !visible) return false;
    if (kind === 'range' && covers(this.#loaded, visible) && this.#letGo(visible)) {
      this.#syncUtilization(); // reads only if its step or week start changed
      // Other days, without a read: other rows of those that show only while something is booked in them.
      if (this.#options?.resourcesIfBooked.length) this.#applyFilter(true);
      this.#messages.back();
      return true;
    }
    // The view settles while its first load is on its way, which a slow answer turned into a second load of it all.
    if (kind === 'range' && this.#loading && covers(this.#loading.window, visible)) return this.#loading.done;
    const window = loadWindow(this.#view, visible); // the view shown, which the user may have picked
    const due = kind === 'reload' || this.#loading?.due === true;
    const loading = { window, due, done: this.#load(window, visible) };
    this.#loading = loading;
    try {
      return await loading.done;
    } finally {
      if (this.#loading === loading) this.#loading = undefined;
    }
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
      const regrouped = read ? this.#followViews(read.workspace) : undefined;
      this.#followDay();
      // The grouping may have changed while the read was on its way, or not be the workspace's.
      const resources =
        this.#groupBy === asked ? data.resources : (controller.rows(this.#groupBy, this.#noValue) ?? data.resources);
      this.#ranges = data.ranges;
      this.#applyActions(scheduler, data.actions);
      if (this.#loaded === undefined) this.#rowsAsked = true; // the first read, or another workspace's
      this.#keepPlace(scheduler, !this.#rowsAsked);
      await (scheduler.project as ProjectModelCommunity).loadInlineData(this.#storeData(data, scheduler, resources));
      this.#keepPlace(scheduler, false);
      this.#loaded = window;
      this.#plugins.syncTranslator(this.#plugins.translator.locale);
      this.#snapToFinest();
      this.#refreshTails(false);
      this.#repaintRanges();
      this.#openedRead();
      this.#syncUtilization(true);
      this.#startLive();
      this.#renderToolbar();
      if (read) this.#keepKnownFilter(read);
      this.#panel.offer(this.#filter, this.#filterChoices()); // opened before the read
      if (regrouped) await regrouped;
      this.#applyFilter(); // the rows' bars are known now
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
    return weekStartDay(this.#options?.locale ?? 'en');
  }

  /**
   * The moment the view's period is taken from: half a tick into the visible range, so a tick scrolled partly out of
   * view doesn't count.
   */
  #anchor(): Date | undefined {
    const visible = this.#visible;
    if (!visible) return undefined;
    const half = (this.#view === 'day' ? HOUR_MS : DAY_MS) / 2;
    return new Date(Math.min(visible.start.getTime() + half, visible.end.getTime()));
  }

  /**
   * The view's whole period, with what is on screen beyond it. Of a year scrolled on, the days on screen: with its
   * whole period they'd be more than the server gives at once.
   */
  #shownDays(): Range | undefined {
    const [visible, anchor] = [this.#visible, this.#anchor()];
    if (visible && this.#view === 'year') return this.#unmoved()?.range ?? wholeDays(visible);
    return visible && anchor && withPeriod(visible, visibleRange(this.#view, anchor, this.#weekStart()));
  }

  /** The scale of `view`, with the days of a week and a month as wide as the page wants them (`--os-day-width`). */
  #preset(view: View): Record<string, unknown> {
    return viewPreset(view, pixels(this.#pageValue('--os-day-width')), (start) =>
      weekHeader(start, this.#plugins.translator, this.#weekStart()),
    );
  }

  /**
   * Where a week or a month opens: on its first day, or as far on as it takes for `around`, the day it was taken
   * around, and the days after it to be on screen, and today where both fit (M5 spec §10); on `around` itself where two
   * or three days fit, or the rows have less room than one. A day opens on its first hour, or as far on as it takes for
   * the hour that matters (`#hourOf`) and what follows it.
   */
  #opensAt(range: Range, around: Date | undefined, shows?: Date): Date {
    const scheduler = this.#scheduler;
    const wanted = this.#view === 'year' ? shows : around;
    if (!scheduler || (!wanted && this.#view !== 'day')) return range.start;
    // Made while the element was hidden, the scheduler has one day as wide as the axis until its first move.
    const tick = Math.min(scheduler.tickSize, (scheduler.viewPreset as ViewPreset).tickWidth);
    // Seven that share the axis are seven, whatever a division leaves of the last one.
    const fits = Math.floor(this.#axisWidth(scheduler) / tick + SAME_TICK);
    if (this.#view === 'year') return shows ? yearShows(range, shows, fits) : range.start;
    if (this.#view === 'day') return dayOpensAt(range, this.#hourOf(range), fits);
    return around ? opensAt(range, [this.#now(), around], this.#roomy(scheduler) ? Math.max(fits, 1) : 0) : range.start;
  }

  /** The hour of `day` to have on screen: now, when it's today; else when the first row opens; else the morning. */
  #hourOf(day: Range): Date {
    const now = this.#now();
    if (day.start <= now && now < day.end) return now;
    const shown = new Set(this.#options?.resources);
    const rows = Object.entries(this.#ranges).filter(([id]) => shown.size === 0 || shown.has(id));
    const opens = opensOn(
      rows.map(([, ranges]) => ranges),
      day,
    );
    return opens ?? new Date(day.start.getFullYear(), day.start.getMonth(), day.start.getDate(), MORNING);
  }

  /**
   * After a read: a day opened before it goes to the hour the read gave it, its rows' opening hours or now in the
   * workspace's zone, unless the user scrolled on. Once: a later read leaves the view where it is.
   */
  #openedRead(): void {
    if (this.#view !== 'day' || !this.#opened || this.#opened.read) return;
    this.#opened = { ...this.#opened, read: true };
    this.#refit();
  }

  /** The period the view opened, while it's still where it opened, or on its way there: not once the user scrolled on. */
  #unmoved(): Opened | undefined {
    const [opened, anchor] = [this.#opened, this.#anchor()];
    if (!opened || !anchor) return undefined;
    if (this.#moving || !opened.placed) return opened;
    // A day's place is its hour. The anchor is half a tick on.
    const stays =
      this.#view === 'day'
        ? Math.abs(anchor.getTime() - HOUR_MS / 2 - opened.start.getTime()) < HOUR_MS / 2
        : isoDate(anchor) === isoDate(opened.start);
    return stays ? opened : undefined;
  }

  /**
   * The time axis's width, as if the rows' scrollbar were beside it: its coming and going, as groups open and close,
   * moves no day. 0 while the element is hidden.
   */
  #axisWidth(scheduler: Scheduler): number {
    const axis = scheduler.timeAxisSubGrid.element.clientWidth;
    const rows = (scheduler.scrollable as unknown as { element: HTMLElement }).element; // not in its types
    const beside = rows.offsetWidth - rows.clientWidth;
    if (beside > 0) this.#scrollbar = beside;
    // Bryntum measures its width in the page, whose own styles for scrollbars don't reach in here.
    return axis === 0 || beside > 0 ? axis : axis - (this.#scrollbar ?? DomHelper.scrollBarWidth);
  }

  /**
   * Whether the axis has room for a day (a day view: an hour), or for a part of a wide one, so a period can be placed
   * on it. A tab opened in the background may be drawn in a window of a pixel or two. Bryntum lays out no more than a
   * few days around that, shows others of them once the window has its size, and that isn't the user scrolling on.
   */
  #roomy(scheduler: Scheduler): boolean {
    const { tickWidth } = scheduler.viewPreset as ViewPreset;
    return this.#axisWidth(scheduler) >= Math.min(scheduler.tickSize, tickWidth, ROOM);
  }

  /**
   * The axis's width changed: with the element's or the name column's, or as the element was hidden or shown. A move it
   * was hidden in the middle of, or made while hidden, is placed once it's shown. A bar the user holds goes back where
   * its days moved from under the pointer; otherwise the view stays where it is for as long as they hold it (M5 spec
   * §10). Another height alone, a line that appears on the page, moves no day.
   */
  #axisChanged(): void {
    const scheduler = this.#scheduler;
    if (!scheduler) return;
    const width = this.#axisWidth(scheduler);
    if (width === this.#axisWas) return;
    this.#axisWas = width;
    if (width > 0) {
      this.#checkHeld(scheduler);
      this.#refit();
      return;
    }
    if (this.#moving && this.#opened) this.#opened = { ...this.#opened, placed: false };
  }

  /**
   * Puts a bar the user holds back where it was if other days are under the pointer now (`#daysMoved`). Bryntum reads a
   * held bar's dates off the axis as it is now, so it would land weeks from where the user put it.
   */
  #checkHeld(scheduler: Scheduler): void {
    const gesture = gestureOn(scheduler);
    if (!gesture || !this.#daysMoved(scheduler)) return;
    gesture.abort();
    scheduler.refresh(); // Bryntum slides a dragged bar back to the pixels it came from, not to its days
  }

  /**
   * Whether other days are under the pointer than when the user took hold of a bar, for another reason than their own
   * scrolling: the axis moved on the page (a name column that got another width), or its days got another width,
   * as when the page picks another view.
   */
  #daysMoved(scheduler: Scheduler): boolean {
    const held = this.#heldAt;
    if (!held) return false;
    const { left, tick } = axisPlace(scheduler);
    return Math.abs(left - held.left) >= 1 || Math.abs(tick - held.tick) > SAME_TICK;
  }

  /** A drag, a resize or a drawing starts. */
  #holdAxis = (): void => {
    if (!this.#scheduler) return;
    this.#heldAt = axisPlace(this.#scheduler);
    // Before Bryntum's own listeners: not every move of the axis changes its width, which `#axisChanged` waits for. A
    // drop needs no check: it takes the days the last move showed.
    window.addEventListener('pointermove', this.#pointerMoved, true);
  };

  /** A drag, a resize or a drawing ended, also one that was taken back. */
  #barLetGo = (): void => {
    // Once Bryntum, which says so in the midst of it, is done with the bar.
    if (this.#shareLater) setTimeout(() => this.#shareAgain());
  };

  /**
   * After a gesture, for a width the axis got during it: a week's or a year's days share it, from the first one on
   * screen. No other view moves: the bar just let go stays in sight, and only the next new width opens the period
   * again.
   */
  #shareAgain(): void {
    const scheduler = this.#scheduler;
    if (!scheduler || !this.#roomy(scheduler) || gestureOn(scheduler)) return;
    this.#shareLater = false;
    const opened = this.#unmoved();
    const first = opened?.start ?? (this.#moving ? this.#heading : this.#visible?.start);
    if (!first || !this.#shareAxis(scheduler)) return;
    if (!opened) this.#opened = undefined;
    void this.#scrollTo(first);
  }

  #pointerMoved = (): void => {
    if (this.#scheduler && gestureOn(this.#scheduler)) this.#checkHeld(this.#scheduler);
    else window.removeEventListener('pointermove', this.#pointerMoved, true);
  };

  /**
   * Opens the period again for the axis's width now, unless the user scrolled on: then a week whose days get another
   * width keeps the first one on screen. Not while the user holds a bar over the days (`#shareAgain`).
   */
  #refit(): void {
    const scheduler = this.#scheduler;
    if (!scheduler || !this.#roomy(scheduler)) return;
    this.#shareLater = gestureOn(scheduler) !== undefined;
    if (this.#shareLater) return;
    const opened = this.#unmoved();
    // The width may change again on the way there: a window dragged by its edge does with every step.
    const first = this.#moving ? this.#heading : this.#visible?.start;
    const shared = this.#shareAxis(scheduler);
    if (!opened) {
      if (!shared || !first) return;
      this.#opened = undefined; // on its way back to where the user went, the view isn't on its way to where it opened
      void this.#scrollTo(first);
      return;
    }
    const start = this.#opensAt(opened.range, opened.around, opened.shows);
    if (opened.placed && !shared && start.getTime() === opened.start.getTime()) return;
    this.#opened = { ...opened, start, placed: true };
    this.#visible = { start, end: opened.range.end };
    void this.#scrollTo(start);
  }

  /**
   * The seven days of a week share the axis where they nearly fit (`weekDay`), and a year's days always, down to the
   * least they may be (`yearDay`); answers whether their width changed.
   * Bryntum's own fitting would also change what a drag snaps to (`suppressFit`), so the width is set.
   */
  #shareAxis(scheduler: Scheduler, range = this.#opened?.range ?? this.#visible): boolean {
    const yearly = this.#view === 'year';
    const axis = yearly || this.#view === 'week' ? this.#axisWidth(scheduler) : 0;
    if (axis <= 0) return false;
    const width = yearly
      ? yearDay(axis, range ? daysOfYear(range.start) : 365)
      : weekDay(axis, (scheduler.viewPreset as ViewPreset).tickWidth, this.#textPixels());
    if (Math.abs(scheduler.tickSize - width) <= SAME_TICK) return false;
    scheduler.tickSize = width;
    return true;
  }

  /**
   * Shows `range` in `view`, scrolled to its start, or on to `around` (`#opensAt`): the day the range was taken around,
   * which a year, opening on its first day, keeps for the view after it. A year wider than the axis opens as far on as
   * `shows` needs, if that's given.
   */
  #go(view: View, range: Range, around?: Date, shows?: Date): void {
    const scheduler = this.#scheduler;
    if (!scheduler) return;
    if (view === 'year' && around) this.#yearAround = around;
    const changed = view !== this.#view;
    this.#view = view;
    if (changed) scheduler.viewPreset = { ...this.#preset(view), options: {} };
    this.#move++; // an earlier move's second scroll is off
    this.#moving = false;
    this.#shareAxis(scheduler, range);
    const start = this.#opensAt(range, around, shows);
    void this.#scrollTo(start);
    this.#visible = { start, end: range.end };
    const inside = around && around >= range.start && around < range.end; // not after another first day of the week
    const read = covers(this.#loaded, range); // its opening hours are known already
    this.#opened = { range, around: inside ? around : undefined, start, shows, read, placed: this.#roomy(scheduler) };
    this.#viewMoved = true;
    this.#snapToFinest();
    this.#dropOtherKind();
    this.#renderControls();
    this.#viewSoon();
  }

  /**
   * Scrolls to `start`, again while that lands elsewhere: after another view, Bryntum may still shift its time axis
   * over the next frames. A scroll worked out before a shift can end a month early, and one asked for during a shift may
   * not move at all, so where it landed counts only once it stayed for a frame. Hidden in the middle of a scroll and
   * shown again, the axis may stand where it should while Bryntum draws another place: a scroll
   * to where it stands tells Bryntum nothing, so each further try starts a pixel off.
   */
  async #scrollTo(start: Date): Promise<void> {
    const scheduler = this.#scheduler;
    const move = ++this.#move;
    const current = () => move === this.#move && this.#scheduler === scheduler; // not moved on, nor torn down
    const near = (this.#view === 'day' ? HOUR_MS : DAY_MS) / 2;
    const there = () => {
      const shown = scheduler?.visibleDateRange as { startDate: Date } | undefined;
      return !shown || Math.abs(shown.startDate.getTime() - start.getTime()) < near;
    };
    this.#moving = true;
    this.#heading = start;
    for (let tries = 0; tries < SCROLL_TRIES && scheduler && current(); tries++) {
      if (tries > 0) scheduler.timeAxisSubGrid.element.scrollLeft -= 1;
      await scheduler.scrollToDate(start, { block: 'start' });
      await new Promise((resolve) => setTimeout(resolve, 20)); // about a frame, in a page in the background too
      if (current() && there()) break;
    }
    if (move === this.#move) this.#moving = false;
  }

  /** A year, just gone to, with `day` first again: a day the user had scrolled to. */
  #backTo(day: Date): void {
    this.#opened = undefined;
    this.#visible = { start: day, end: new Date(day.getFullYear() + 1, day.getMonth(), day.getDate()) };
    this.#renderControls();
    void this.#scrollTo(day);
  }

  /** Now, in the display zone. */
  #now(): Date {
    return this.#controller?.toDisplay(new Date()) ?? new Date();
  }

  /** Today: the period of the view that holds today, in the display zone. */
  #today(): void {
    const now = this.#now();
    this.#go(this.#view, visibleRange(this.#view, now, this.#weekStart()), now, now);
    void this.#session.requestLoad('range');
  }

  /** Back (-1) and Forward (1): the period before or after the one shown. */
  #stepBy(count: number): void {
    const anchor = this.#anchor();
    if (!anchor) return;
    this.#go(this.#view, step(this.#view, anchor, count, this.#weekStart()));
    void this.#session.requestLoad('range');
  }

  /**
   * Another view, around the day the one shown was opened on, or once the user scrolled on, the first on screen; from
   * a year still where it opened, around the day `afterYear` says.
   */
  #pickView(view: View): void {
    const anchor = this.#anchor();
    if (!anchor || view === this.#view) return;
    const opened = this.#unmoved();
    const from =
      this.#view === 'year' && opened
        ? afterYear(opened.range.start, this.#yearAround, this.#now())
        : (opened?.around ?? anchor);
    this.#go(view, visibleRange(view, from, this.#weekStart()), from);
    void this.#session.requestLoad('range');
  }

  /** Our controls, in the element's language. */
  /**
   * Narrow (M5 spec §16.1): the toolbar folds into "⋯" but for Today, Back and Forward and the period, the picker leaves
   * the year out unless it shows, and the name
   * column is 120 px; widening brings them back. CSS follows the frame's `os-narrow` class. The filter's panel closes
   * either way: it was placed under a Filter button that moves into or out of the menu.
   */
  #narrowChanged(narrow: boolean): void {
    this.#panel.close();
    this.#frame.classList.toggle('os-narrow', narrow);
    this.#toolbar.narrow = narrow;
    this.#setParts(narrow);
    this.#fitNames();
    this.#repaintBars(); // the names too: they break at other places
    this.#renderControls();
  }

  /** Which controls show: narrow, without the year; without the Utilization toggle where the page said `none`. */
  #setParts(narrow = this.#narrow?.narrow ?? false): void {
    this.#controls.parts = timelineParts({ narrow, utilization: this.#options?.utilizationToggle ?? true });
  }

  /**
   * A name in its cell, with what a plugin says under it. A word longer than a line may break at its syllables, at marks
   * without a text of their own: what is read, searched and copied is the name. Bryntum takes a string as text, and a
   * list as what stands in the cell.
   */
  #nameCell(name: string, record: Model): string | NamePart[] {
    const pieces = this.#shortNames ? syllables(name) : syllables(name, LONG_ON_WIDE);
    const parts = pieces.flatMap((piece, index): NamePart[] =>
      index === 0 ? [piece] : [{ tag: 'span', class: 'os-break' }, piece],
    );
    const id = record.get('resourceId') as string | null | undefined;
    if (!id) return pieces.length === 1 ? name : parts;
    const own: NamePart[] = this.#options?.openResources
      ? [{ tag: 'span', class: 'os-open-resource', children: parts }]
      : parts;
    const note = this.#plugins.resourceNote(() => this.#controller?.resource(id));
    if (note !== '') {
      return [
        { tag: 'span', class: 'os-noted-name', children: own },
        { tag: 'span', class: 'os-resource-note', children: [note] },
      ];
    }
    return own === parts && pieces.length === 1 ? name : own;
  }

  /** The timeline's text, in px. */
  #textPixels(): number {
    return Number.parseFloat(getComputedStyle(this.#frame).fontSize) || USUAL_TEXT;
  }

  /** After another row height or text size: how many lines a name has, and how high the strip is. */
  #fitRows(): void {
    this.#wrapNames();
    const was = this.#stripFits;
    const margin = this.#stripMargin();
    if (this.#utilization === 'off') return;
    if (this.#scheduler && was !== this.#stripFits) this.#scheduler.resourceMargin = margin;
    this.#repaintRanges(); // the percentages are drawn for the text's size
  }

  /** Whether a row holds a name's two lines, as the stylesheet has them; if not, each name keeps one. */
  #wrapNames(): void {
    const { lineHeight } = getComputedStyle(this.#frame);
    const text = this.#textPixels();
    const apart = Math.min(Number.parseFloat(lineHeight) || 1.25 * text, Math.max(28, 1.75 * text));
    const row = this.#pageRow?.peek() ?? TIMELINE_ROW;
    this.#frame.classList.toggle('os-wrap-names', 2 * (this.#shortNames ? 1.2 * text : apart) + ROW_LINE <= row);
  }

  /**
   * Whether a name's second line fits over the words under it. In a short column those take two lines as well, but a
   * name that needs its second comes first where the row can't hold all four: then the words keep to one.
   */
  #wrapNoted(notes: readonly ResizeObserverEntry[]): void {
    const found = notes.flatMap(({ target: note, contentRect }) => {
      const [name, row] = [note.previousElementSibling, note.closest('.b-grid-row')];
      if (name && row) return [{ name, note, row, told: contentRect.height }];
      this.#notes?.unobserve(note); // its row is gone
      return [];
    });
    // First all as they are by themselves, then all are measured: the page is laid out once for that.
    for (const { name, note } of found) {
      name.classList.remove('os-wraps');
      note.classList.remove('os-one-line');
    }
    const fits = found.map(({ name, note, row, told }) => {
      const room = row.clientHeight - ROW_LINE - 2 * Number.parseFloat(getComputedStyle(name).lineHeight);
      const [all, line] = [note.getBoundingClientRect().height, Number.parseFloat(getComputedStyle(note).lineHeight)];
      const cut = all > room && line <= room && name.scrollWidth > name.clientWidth;
      return { name, note, cut, wraps: cut || all <= room, moved: Math.abs((cut ? line : all) - told) > 0.5 };
    });
    for (const { name, note, cut, wraps, moved } of fits) {
      name.classList.toggle('os-wraps', wraps);
      note.classList.toggle('os-one-line', cut);
      // Its new height is this very answer: told of it at once, the browser would report a loop to the page.
      if (moved) this.#notes?.unobserve(note);
    }
    const again = fits.filter(({ moved }) => moved);
    if (again.length === 0) return;
    requestAnimationFrame(() => {
      for (const { note } of again) if (note.isConnected) this.#notes?.observe(note);
    });
  }

  /** A resource's name was pressed, or Enter on its cell: the page is told, the element itself does nothing. */
  #openResource = (event: Event): void => {
    const target = event.target instanceof Element ? event.target : null;
    if (event.type === 'keydown') {
      const named = target?.matches('.b-tree-cell') && target.querySelector('.os-open-resource');
      if ((event as KeyboardEvent).key !== 'Enter' || !named) return;
      event.preventDefault();
    } else if (!target?.closest('.os-open-resource')) {
      return;
    }
    const record = target && (this.#scheduler?.getRecordFromElement(target as HTMLElement) as Model | undefined);
    const resource = record?.get('resourceId') as string | null | undefined;
    if (resource) emit(this, 'os-open-resource', { resource });
  };

  /**
   * As wide as the page's text needs it (`NameWidth`); while the element is hidden, as for a text of the usual size. With
   * less room than a wide element's column has in such a text, most names need two lines (`os-short-names`).
   */
  #nameWidth(): number {
    const narrow = this.#narrow?.narrow ?? false;
    this.#nameGiven = this.#nameRoom?.read() ?? (narrow ? NARROW_NAME_COLUMN_WIDTH : NAME_COLUMN_WIDTH);
    const text = this.#textPixels();
    this.#shortNames = narrow || this.#nameGiven < Math.floor((NAME_COLUMN_WIDTH / USUAL_TEXT) * text);
    this.#frame.classList.toggle('os-short-names', this.#shortNames);
    this.#wrapNames();
    return this.#nameGiven;
  }

  get #nameColumn(): { id: string | number; width: number } | undefined {
    const columns = this.#scheduler?.columns as ColumnStore | undefined;
    return columns?.first as unknown as { id: string | number; width: number } | undefined;
  }

  #fitNames(): void {
    const column = this.#nameColumn;
    if (column) column.width = this.#nameWidth();
  }

  #renderControls(): void {
    const read = this.#controller?.timeline;
    const anchor = this.#anchor();
    const fields = read ? groupingFields(read) : []; // a list field can't group (M8 spec §2.2)
    this.#controls.render({
      view: this.#view,
      title: anchor
        ? periodTitle(this.#view, visibleRange(this.#view, anchor, this.#weekStart()), this.#plugins.translator)
        : '',
      longestTitle: anchor ? longestTitle(this.#view, anchor, this.#plugins.translator) : '',
      groupBy: this.#groupBy,
      groupings: [
        { value: 'tree', label: this.#t('ui.group.tree') },
        ...fields.map((field) => ({ value: field.key, label: field.label })),
        { value: 'none', label: this.#t('ui.group.none') },
      ],
      filterCount: filterParts(this.#filter),
      expandable: this.#expandable,
      utilization: this.#utilization !== 'off',
    });
    this.#nameAxis();
  }

  /**
   * Names the time axis after the days on screen, in a day view the hours, for screen readers. In place of Bryntum's
   * own (`#createScheduler`), which names it once, before the view is where it opens, and by the hour: "00:00 to
   * 00:00" in a year.
   */
  #nameAxis = (): void => {
    const scheduler = this.#scheduler;
    const shown = scheduler?.visibleDateRange as { startDate: Date; endDate: Date } | undefined;
    const column = scheduler?.timeAxisColumn as unknown as AxisColumn | undefined;
    if (!shown || !column?.element) return;
    const hours = this.#view === 'day';
    const days = { start: shown.startDate, end: shown.endDate };
    const { start, end } = this.#view === 'year' ? wholeDays(days) : days;
    const { format } = osDateFormat(this.#plugins.translator.locale, {
      dateStyle: 'medium',
      ...(hours ? { timeStyle: 'short' } : {}),
    });
    const name = column.L('L{TimeAxisColumn.ariaLabel}');
    column.element.setAttribute('aria-label', name(format(start), format(hours ? end : lastDay(start, end))));
  };

  /** Tells the page the view, its range or the grouping changed, once the changes settle (M5 spec §2.1). */
  #viewSoon(): void {
    clearTimeout(this.#viewTimer);
    this.#viewTimer = setTimeout(() => this.#reportView(), RANGE_DEBOUNCE_MS);
  }

  #reportView(): void {
    const controller = this.#controller;
    const anchor = this.#anchor();
    const scheduler = this.#scheduler;
    const shown = scheduler?.visibleDateRange as { startDate: Date; endDate: Date } | undefined;
    if (!controller || !scheduler || !shown || !anchor || this.#loaded === undefined) return;
    const beside =
      (BESIDE * (shown.endDate.getTime() - shown.startDate.getTime())) / (this.#axisWidth(scheduler) || Infinity);
    const period = visibleRange(this.#view, anchor, this.#weekStart());
    const detail: OsTimelineEventMap['os-view-change'] = {
      view: this.#view,
      date: isoDate(anchor),
      start: controller.fromDisplay(period.start),
      end: controller.fromDisplay(period.end),
      visibleStart: controller.fromDisplay(midnightNear(shown.startDate, beside)),
      visibleEnd: controller.fromDisplay(midnightNear(shown.endDate, beside)),
      groupBy: this.#groupBy,
      utilization: this.#utilization,
    };
    const key = JSON.stringify(detail);
    // The first render is no change, unless the user or the page moved the view while it settled.
    const first = this.#reportedView === undefined && !this.#viewMoved;
    this.#viewMoved = false;
    if (key === this.#reportedView) return;
    this.#reportedView = key;
    if (detail.view === 'year') {
      this.#yearDay = detail.date;
      if (detail.date !== isoDate(period.start)) this.#yearDays.add(detail.date);
    }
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
    const known = knownGrouping(wanted, groupingFields(read));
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
      this.#rowsAsked = true;
      // Bars stay: the resource rows keep their resource ids (docs/bryntum.md).
      await scheduler.resourceStore.loadDataAsync(this.#keepCollapsed(scheduler, rows));
      this.#applyFilter();
    }
    this.#renderControls();
    this.#viewSoon();
  }

  /** The filter's choices: the fields of the shown rows' resource types, and the workspace's booking types. */
  #filterChoices(): FilterChoices {
    return filterChoices(this.#controller?.timeline, this.#options?.resources, this.#filter);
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
      hideTentative: filter.hideTentative,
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
    this.#rowsAsked = true;
    this.#applyFilter();
    this.#renderControls();
    emit(this, 'os-filter-change', { filter: structuredClone(filter) as Filter });
  }

  /** Whether the filter waits: a drag or resize holds a bar, or an edit is on its way to the server. */
  #filterWaits(): boolean {
    return this.#dragHold !== undefined || this.#resizeHold !== undefined || this.#session.editing;
  }

  #refilterIfPending(): void {
    if (!this.#refilterPending || this.#filterWaits()) return;
    this.#refilterPending = false;
    this.#applyFilter();
  }

  /** A change to the bars applies the filter again, once the change is done. */
  #refilterSoon = ({ action }: { action?: string } = {}): void => {
    if (action === 'filter' || action === 'sort' || action === 'group') return;
    if (isEmptyFilter(this.#filter) && !this.#options?.resourcesIfBooked.length) return;
    if (this.#refilterQueued) return;
    this.#refilterQueued = true;
    queueMicrotask(() => {
      this.#refilterQueued = false;
      this.#applyFilter(true);
    });
  };

  /**
   * The filter through the stores (M5 spec §8.1), not the paid EventFilter: bars by type and "Only mine", rows by their
   * names, fields and the bars they hold. Bryntum keeps a group row while a row inside it shows (docs/bryntum.md). A bar
   * being drawn always shows; the form is open on it. The page's `resources` and `resources-if-booked` limit the rows
   * the same way, beside the reader's filter: they aren't counted on the button, and Clear leaves them.
   *
   * `sameRows`: the rows are the ones it was applied to before, so nothing is drawn again if it shows the same ones.
   */
  #applyFilter(sameRows = false): void {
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
    if (this.#filter.bookingTypes !== undefined || this.#filter.mine === true || this.#filter.hideTentative === true) {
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
    const limit = new Set(this.#options?.resources);
    const ifBooked = new Set(this.#options?.resourcesIfBooked);
    const booked = ifBooked.size > 0 ? this.#bookedNow(scheduler) : new Set<string>();
    this.#keepPlace(scheduler, !this.#rowsAsked);
    if (filter.rowsActive || limit.size > 0 || ifBooked.size > 0) {
      // A group row shows while a row inside it does; it never matches by itself.
      const shows = (record: Model) => {
        if (!isBookable(record)) return false;
        const resourceId = String(record.get('resourceId') ?? record.id);
        if (limit.size > 0 && !limit.has(resourceId)) return false;
        const held = bookings.byResource.get(resourceId) ?? [];
        if (ifBooked.has(resourceId) && !booked.has(resourceId)) return false;
        return filter.rowShown(
          { name: String(record.get('name') ?? ''), fields: record.get('fields') ?? {}, bookable: true },
          held,
        );
      };
      const shown: string[] = [];
      rows.traverse(
        (record: Model) => {
          if (shows(record)) shown.push(String(record.id));
        },
        undefined,
        undefined,
        { includeFilteredOutRecords: true },
      );
      const ids = shown.join();
      if (!sameRows || this.#rowsAsked || ids !== this.#rowsShown) {
        this.#rowsShown = ids;
        const hold = this.#rowsAsked ? undefined : this.#holdRows(scheduler);
        rows.filter({ id: FILTER_ID, filterBy: shows });
        hold?.();
        // Bryntum stays where it is when the filter takes out one block of rows.
        if (this.#rowsAsked) scheduler.scrollable.y = 0;
      }
    } else if (rows.filters.getBy('id', FILTER_ID)) {
      this.#rowsShown = undefined;
      rows.removeFilter(FILTER_ID);
    }
    this.#keepPlace(scheduler, false);
    this.#rowsAsked = false;
    if (filter.rowsActive) this.#openMatches(scheduler);
    else this.#openedFor = '';
    // A group's strip counts the members the filter shows: it changes without a read (§14).
    if (this.#utilizationAnswer) this.#repaintRanges();
    this.#sayEmpty();
  }

  /**
   * Bryntum draws from the first row again after a read and after a filter. `keep`: not after the next, which nobody
   * asked for: somebody's booking, a booking moved, other days.
   */
  #keepPlace(scheduler: Scheduler, keep: boolean): void {
    // Its types have it only among the options.
    (scheduler as unknown as { preserveScrollOnDatasetChange: boolean }).preserveScrollOnDatasetChange = keep;
  }

  /**
   * Remembers which rows are on screen and where: what this returns scrolls by the height of those that came or went
   * above them. The first whole one counts, not one of which only an edge shows. Not from the very top, where the first
   * row stays the first.
   */
  #holdRows(scheduler: Scheduler): () => void {
    // Not in its types.
    const { rowManager } = scheduler as unknown as {
      rowManager: {
        rows: { id: string | number; top: number; bottom: number }[];
        getRecordCoords(id: string | number, local: boolean): { top: number } | null;
      };
    };
    const { y } = scheduler.scrollable;
    if (y <= 0) return () => {};
    const seen = rowManager.rows
      .filter((row) => row.bottom > y)
      .map(({ id, top }) => ({ id, top }))
      .sort((a, b) => Number(a.top < y) - Number(b.top < y) || a.top - b.top);
    return () => {
      // `includes` counts rows the filter has taken out, too.
      const first = seen.find(({ id }) => scheduler.resourceStore.indexOf(id) > -1);
      const now = first && rowManager.getRecordCoords(first.id, true);
      if (now && now.top !== first.top) scheduler.scrollable.y = y + now.top - first.top;
    };
  }

  /**
   * Says why there is no row, once a read has shown that: the reader's filter leaves none, or there are no resources,
   * at least none of those the page shows.
   */
  #sayEmpty(): void {
    const rows = this.#scheduler?.resourceStore;
    const read = this.#controller?.timeline;
    if (!rows || rows.count > 0 || !read || !this.#loaded) {
      this.#emptyRows.show(null);
      return;
    }
    const limit = new Set(this.#options?.resources);
    const some = read.resources.some(({ id }) => limit.size === 0 || limit.has(id));
    // Without our controls the page has its own for the filter.
    this.#emptyRows.show(some && !isEmptyFilter(this.#filter) ? 'filtered' : 'empty', this.#options?.controls);
  }

  /** As the panel's Clear; the button that did it is gone then, so the rows take its focus. */
  #clearFilter(): void {
    this.#panel.sync({});
    this.#userFilter({});
    this.#scheduler?.focus();
  }

  /**
   * A new search, another row filter or another grouping opens the collapsed groups that hold its matches, so they
   * show; the same filter applied again (after a load, a live change) leaves alone what the user collapsed since.
   */
  #openMatches(scheduler: Scheduler): void {
    const { text = '', fields = {} } = this.#filter;
    const key = JSON.stringify({ groupBy: this.#groupBy, text, fields });
    if (key === this.#openedFor) return;
    this.#openedFor = key;
    const store = scheduler.resourceStore;
    const hidden: Model[] = [];
    store.traverse((record: Model) => {
      if (!isBookable(record)) return;
      let parent = record.parent as Model | undefined;
      while (parent && !parent.isRoot) {
        if (!parent.isExpanded(store)) {
          hidden.push(record);
          return;
        }
        parent = parent.parent as Model | undefined;
      }
    });
    if (hidden.length > 0) {
      void (scheduler as unknown as { expandTo(records: Model[], scroll?: boolean): Promise<void> })
        .expandTo(hidden, false)
        .catch((error: unknown) => console.error(error));
    }
  }

  /**
   * The resources with a bar in the days shown. Those read around them don't count: how far they reach depends on the
   * way the reader came.
   */
  #bookedNow(scheduler: Scheduler): Set<string> {
    const days = this.#view === 'year' ? this.#visible : this.#shownDays(); // of a year, no more than that is read
    const booked = new Set<string>();
    for (const { eventId, resourceId } of scheduler.assignmentStore.allRecords as AssignmentModel[]) {
      const bar = scheduler.eventStore.getById(eventId) as EventModel | undefined;
      const [start, end] = [bar?.startDate, bar?.endDate];
      if (!(start instanceof Date) || !(end instanceof Date)) continue;
      if (!days || (start < days.end && end > days.start)) booked.add(String(resourceId));
    }
    return booked;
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
      tentative: record.get('tentative') === true,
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
    this.#sendMove(context, String(record.id), {
      start: context.startDate,
      end: this.#controller?.draggedEnd(String(record.id), context.startDate) ?? context.endDate,
      ...(swap ? { fromResourceId: String(from), toResourceId: String(to) } : {}),
    });
  };

  /** Sends a drag or a resize the page lets pass, with `confirm-moves` once the user says yes; else the bar goes back. */
  #sendMove(context: FinalizeContext, id: string, change: MoveChange): void {
    void this.#session.edit(
      (controller) => controller.move(id, change),
      (ok) => context.finalize(ok),
      {
        held: id,
        ask: (changed) => mayMove(this.#questions(), id, change, this.#options?.confirmMoves === true, changed),
      },
    );
  }

  #questions(): QuestionsHost {
    return { root: this.#root, controller: this.#controller, plugins: this.#plugins };
  }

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
    this.#sendMove(context, String(context.eventRecord.id), { start: context.startDate, end: context.endDate });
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

  /** A drawn bar shows as the workspace's first type open to new bookings (M8 spec §7.3), then as the form's. */
  #markDrawn(record: EventModel, type = openTypes(this.#controller?.bookingTypes ?? [])[0]): void {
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
      resourceId: String(resourceRecord.id),
      start,
      end: doubleClicked ? start : end,
      toUtc: (shown) => controller.fromDisplay(shown),
    });
    this.#openForm({ draft }, eventRecord);
  };

  /** One click of a mouse on a booking: the page is told, the element itself does nothing. */
  #clicked(record: EventModel): void {
    const booking = isInertRecord(record) ? undefined : this.#controller?.known(String(record.id));
    if (booking) emit(this, 'os-booking-click', { booking, allowed: allowedOf(record.get('allowed')) });
  }

  /** A booking's form: read-only when the user may not update it (the form decides); nothing for other bars. */
  #openBooking(record: EventModel): void {
    if (isInertRecord(record) || !this.#controller?.known(String(record.id))) return;
    this.#openForm({ bookingId: String(record.id) });
  }

  /**
   * Opens the form in a sheet (M5 spec §6), with the timeline's read as its context (the views' shared sheet, spec
   * §2.2). A drawn bar the form doesn't save goes when it closes.
   */
  #openForm(request: FormRequest, drawn?: EventModel): void {
    const bar: Drawn | undefined = drawn && {
      id: String(drawn.id),
      discard: () => this.#removeBooking(String(drawn.id)),
      typed: (typeId) => this.#markDrawn(drawn, this.#typeOf(typeId)),
    };
    this.#sheet.open(request, bar);
  }

  #typeOf(typeId: unknown): BookingType | undefined {
    return this.#controller?.bookingTypes.find((type) => type.id === typeId);
  }

  /** Whether the timeline shows the workspace's zone, whose days day-based types are made of. */
  #showsWorkspaceZone(): boolean {
    const controller = this.#controller;
    return controller?.workspaceZone !== undefined && controller.zone === controller.workspaceZone;
  }

  /** The menu's Delete: Bryntum's own, which takes the bar off only when the user and the server say yes. */
  #onDelete = ({ eventRecords, context }: { eventRecords: EventModel[]; context: DeleteContext }): boolean => {
    const [record] = eventRecords;
    if (eventRecords.length !== 1 || !record || isInertRecord(record)) return false;
    if (record.isCreating) return true; // still being drawn: not on the server yet
    if (!this.#controller) return false;
    const id = String(record.id);
    const ask = (changed: AbortSignal) => askDelete(this.#questions(), id, changed);
    void this.#session.remove(id, (ok) => context.finalize(ok), ask);
    return false;
  };

  /**
   * Approve, decline or cancel (M2 spec §5.2): asks for an optional comment, then the session sends it (M5 spec §2.2).
   */
  /** A status action asks for a comment first; a handover from the menu sends at once. */
  async #changeStatus(action: StatusAction | HandoverAction, record: EventModel): Promise<void> {
    if (isInertRecord(record) || record.isCreating) return;
    await this.#session.changeStatus(action, String(record.id), () =>
      isHandover(action)
        ? Promise.resolve({})
        : askComment(
            this.#root,
            dialogTexts(action, (code) => this.#t(code)),
          ),
    );
  }

  /** A booking that no longer shows leaves the event and assignment stores. */
  #removeBooking(id: string): void {
    const scheduler = this.#scheduler;
    if (scheduler) removeRows(scheduler, id);
  }

  /** The server's version of a booking replaces whatever Bryntum shows for it. */
  async #applyBooking(booking: Booking, provisional?: EventModel): Promise<void> {
    const controller = this.#controller;
    if (controller) await this.#putRows(controller.rowsFor(booking), provisional);
  }

  /** A bar's rows from the server replace whatever Bryntum shows for it (`provisional`: a drawn bar, which goes). */
  async #putRows(rows: BookingRows, provisional?: EventModel): Promise<void> {
    const scheduler = this.#scheduler;
    if (scheduler) await putRows(this.#stores(scheduler), rows, this.#words, provisional);
  }

  #stores(scheduler: Scheduler): RowStores {
    const { eventStore, assignmentStore } = scheduler;
    return { eventStore, assignmentStore, project: scheduler.project as ProjectModelCommunity };
  }

  // --- Live updates (M3 spec §6.6) -----------------------------------------------------------------------------

  /**
   * Follows the workspace's stream while the element is on a page, its tab shows and `live` is on, once a load said
   * where from (the session decides the rest).
   */
  #startLive(): void {
    this.#session.startLive(
      Boolean(this.#options?.live) && this.isConnected,
      this.ownerDocument.visibilityState !== 'hidden',
    );
  }

  #stopLive(): void {
    this.#session.stopLive();
  }

  /** The tab was hidden, or shows again: the stream goes, or comes back and catches up after the last change. */
  #onVisibility = (): void => {
    if (this.ownerDocument.visibilityState === 'hidden') this.#stopLive();
    else this.#startLive();
  };

  /** Holds the bars of `records` that are bookings on the server; returns the release of them all. */
  #holdAll(records: readonly EventModel[]): () => void {
    const ids = records
      .filter((record) => !record.isCreating && !isInertRecord(record))
      .map((record) => String(record.id));
    return this.#session.holdAll(ids);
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

  // --- Ranges, the current time and snapping -------------------------------------------------------------------

  /**
   * Puts the row's layer first in its time-axis cell, behind the bookings (docs/bryntum.md), and paints it. Rows that
   * render while the scheduler is being built hold no data yet; the first load renders them again.
   */
  #paintRow(row: Row, rowId: string): void {
    const scheduler = this.#scheduler;
    if (!scheduler) return;
    const note = row.getCell(String(this.#nameColumn?.id))?.querySelector('.os-resource-note');
    if (note) {
      this.#notes?.unobserve(note); // one it knows is told again: another name, or a higher row
      this.#notes?.observe(note);
    }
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
    const axis = { start: startDate, end: endDate };
    const x = (date: Date) => scheduler.getCoordinateFromDate(date, true);
    const row = layer.dataset.row ?? '';
    const ranges = this.#ranges[row] ?? [];
    // The strip lies over the shading (whose nights would stripe it), under the current-time line.
    layer.innerHTML =
      rangesHtml(this.#wholeDays() ? inWholeDays(ranges) : ranges, axis, x, undefined) +
      this.#tailsHtml(scheduler, row, axis, x) +
      this.#stripHtml(scheduler, row, axis, x) +
      rangesHtml([], axis, x, this.#controller?.toDisplay(new Date()), this.#t('ui.now'));
  }

  /**
   * Whether the page wants a month and a year shaded by the day (`--os-day-step: 1`); a day and a week have room for
   * the hours.
   */
  #wholeDays(): boolean {
    return (this.#view === 'month' || this.#view === 'year') && this.#pageValue('--os-day-step') === '1';
  }

  /** What the page sets `property` to, `''` for nothing: read once for all rows and bars drawn together. */
  #pageValue(property: string): string {
    if (this.#pageValues.size === 0) queueMicrotask(() => this.#pageValues.clear());
    let value = this.#pageValues.get(property);
    if (value === undefined) {
      value = getComputedStyle(this.#container).getPropertyValue(property).trim();
      this.#pageValues.set(property, value);
    }
    return value;
  }

  /**
   * With `--os-bar-reach`, a bar no wider than it is marked, with how much of the ground beside it is its own. A bar's
   * width comes out a little more or less by where it starts, so half a pixel is no difference.
   */
  #reach({ eventRecord, resourceRecord, renderData }: BarRender): void {
    const reach = pixels(this.#pageValue('--os-bar-reach'));
    const { width, wrapperCls, wrapperStyle } = renderData;
    // Bryntum hands on a list of classes and a text of styles; its types also name what a renderer may put instead.
    if (reach === 0 || width > reach + 0.5) return;
    if (typeof wrapperCls === 'string' || typeof wrapperStyle !== 'string') return;
    const bar = spanOf(eventRecord);
    if (!(bar.end > bar.start)) return;
    const beside = this.#groundOf(resourceRecord)(bar);
    const free = (time: number) => Math.min(width * (time / (bar.end - bar.start)), reach);
    const [before, after] = [free(beside.before), free(beside.after)];
    wrapperCls.add('os-slim');
    renderData.wrapperStyle = `${wrapperStyle};--free-before:${before}px;--free-after:${after}px`;
  }

  /** The ground beside a row's bars: worked out once for all of them drawn together, and again after a change. */
  #groundOf(row: BarRender['resourceRecord']): (bar: Span) => Ground {
    if (this.#grounds.size === 0) queueMicrotask(this.#forgetGrounds);
    const key = String(row.id);
    let ground = this.#grounds.get(key);
    if (!ground) {
      ground = nearer(row.events.map(spanOf));
      this.#grounds.set(key, ground);
    }
    return ground;
  }

  readonly #forgetGrounds = (): void => this.#grounds.clear();

  /** Every row's layer again: after a load, and every minute for the current-time line. Bryntum's rows stay as they are. */
  #repaintRanges = (): void => {
    const scheduler = this.#scheduler;
    if (!scheduler) return;
    this.#refreshTails(false); // the tails reach to now
    for (const layer of this.#root.querySelectorAll<HTMLElement>('.os-ranges')) this.#paintLayer(scheduler, layer);
  };

  /** The name of the holiday, exception or blocked period under the pointer, encoded, or nothing. */
  #rangeText(date: Date, domEvent: Event | undefined, resource: ResourceModel | undefined): string {
    const scheduler = this.#scheduler;
    if (!scheduler || !resource) return '';
    // Bryntum rounds `date` down to the time resolution; the pointer's own time is exact.
    const exact = (domEvent && scheduler.getDateFromDomEvent(domEvent)) || date;
    const range = rangeAt(this.#ranges[String(resource.id)] ?? [], exact);
    const lines: string[] = [];
    if (range) lines.push(range.kind === 'blocked' ? this.#t('ui.blocked', { name: range.name }) : range.name);
    // The tip can't tell the strip's band from the rest of the row (docs/bryntum.md): any free space shows its line.
    const strip = this.#stripText(scheduler, String(resource.id), exact);
    if (strip) lines.push(strip);
    return lines.map((line) => StringHelper.encodeHtml(line)).join('<br>');
  }

  // --- The workspace's view settings ----------------------------------------------

  /** The workspace's `views` as the last read brought them; none before the first read. */
  #workspaceViews(): NonNullable<Workspace['views']> {
    return this.#controller?.timeline?.workspace.views ?? {};
  }

  /**
   * Applies the workspace's `views` to what the page and the user didn't pick: the strip, the grouping and the
   * view's range. A read that brings the same `views` changes nothing, so a toolbar pick stays. A range moves the view
   * (and reads its window once more); a grouping answers its promise once the rows are in.
   */
  #followViews(workspace: Workspace): Promise<void> | undefined {
    const followed = followViews(workspace.views ?? {}, {
      picked: this.#picked,
      view: this.#view,
      groupBy: this.#groupBy,
      followed: this.#viewsFollowed,
      date: this.#options?.dateGiven ? this.#options.date : this.#now(),
      anchor: this.#anchor(),
    });
    if (!followed) return undefined;
    this.#viewsFollowed = followed.key;
    if (followed.utilizationOn) this.#utilizationOn = followed.utilizationOn;
    if (followed.utilization) this.#setUtilization(followed.utilization, false);
    if (followed.range) {
      const { view, anchor } = followed.range;
      this.#go(view, visibleRange(view, anchor, this.#weekStart()), anchor);
      void this.#session.requestLoad('range');
    }
    return followed.groupBy ? this.#regroup(followed.groupBy) : undefined;
  }

  /** The first read tells the workspace's zone, where today may be another day than the one opened on. */
  #followDay(): void {
    const [opened, around] = [this.#openedOn, this.#unmoved()?.around];
    this.#openedOn = undefined;
    if (!opened || this.#options?.dateGiven) return;
    if (!around || isoDate(around) !== isoDate(opened)) return; // the user moved on
    if (isoDate(this.#now()) === isoDate(opened)) return;
    const moved = this.#viewMoved;
    this.#today();
    this.#viewMoved = moved; // still the first render, which is no change for the page
  }

  // --- Overdue tails ---------------------------------------------------------------------

  /**
   * The overdue loans' tails, by resource, as of now. `repaint`: draw the rows again when they changed (a booking was
   * checked out, returned or moved); the clock's repaint and a load draw them anyway.
   */
  #refreshTails(repaint: boolean): void {
    const controller = this.#controller;
    const tails = new Map<string, OverdueTail[]>();
    for (const tail of controller ? overdueTails(controller.knownBookings(), new Date()) : []) {
      const own = tails.get(tail.resourceId);
      if (own) own.push(tail);
      else tails.set(tail.resourceId, [tail]);
    }
    const key = JSON.stringify([...tails].map(([id, own]) => [id, own.map((tail) => tail.bookingId)]));
    this.#tails = tails;
    if (key === this.#tailsKey) return;
    this.#tailsKey = key;
    if (repaint) this.#repaintRanges();
  }

  /** A booking changed: its tail may come or go. Loads, filters and sorts don't count. */
  #tailsChanged = ({ action }: { action?: string } = {}): void => {
    if (action !== undefined && QUIET_ACTIONS.has(action)) return;
    queueMicrotask(() => this.#refreshTails(true));
  };

  /** A row's tails, each up to now, at the display zone's wall clock, titled "Overdue since …". */
  #tailsHtml(scheduler: Scheduler, rowId: string, axis: Range, x: (date: Date) => number): string {
    const controller = this.#controller;
    const record = scheduler.resourceStore.getById(rowId) as Model | undefined;
    if (!controller || !record || !isBookable(record)) return '';
    const tails = this.#tails.get(String(record.get('resourceId') ?? record.id));
    if (!tails) return '';
    const locale = this.#plugins.translator.locale;
    const format = osDateFormat(locale, { dateStyle: 'medium', timeStyle: 'short' });
    const now = controller.toDisplay(new Date());
    const spans = tails.map((tail) => {
      const start = controller.toDisplay(tail.start);
      return { start, end: now, title: this.#t('ui.overdue_since', { end: format.format(start) }) };
    });
    return tailsHtml(spans, axis, x);
  }

  // --- Utilization (M5 spec §14) ---------------------------------------------------------------------------------

  /**
   * Shows, hides or switches the strip (percent or units left); `moved` when the user or the page did it, not the
   * attribute's first value.
   */
  #setUtilization(mode: UtilizationMode, moved: boolean): void {
    if (mode === this.#utilization) return;
    const was = this.#utilization !== 'off';
    const on = mode !== 'off';
    this.#utilization = mode;
    if (mode !== 'off') this.#utilizationOn = mode;
    const scheduler = this.#scheduler;
    // Bars lose or get back the strip's band; `null` would keep the old margin (docs/bryntum.md).
    if (scheduler && on !== was) scheduler.resourceMargin = on ? this.#stripMargin() : PLAIN_MARGIN;
    if (on && !was) this.#syncUtilization();
    else if (!on) this.#endUtilization();
    else this.#repaintRanges(); // another text in the same cells
    if (moved) this.#viewMoved = true;
    this.#renderControls();
    this.#viewSoon();
  }

  /**
   * The bars' margins over the strip, which is made as high as they leave it: higher in a text larger than usual, but
   * never a larger part of the row than it has at 60 px.
   */
  #stripMargin(): { start: number; end: number } {
    const row = this.#pageRow?.peek() ?? TIMELINE_ROW;
    this.#stripPage = this.#textPixels();
    const most = Math.min(this.#stripPage / USUAL_TEXT, row / TIMELINE_ROW);
    this.#stripFits = Math.round(STRIP_HEIGHT * Math.max(1, most));
    this.#frame.style.setProperty('--strip-height', `${this.#stripFits}px`);
    return { start: PLAIN_MARGIN.start, end: this.#stripFits + STRIP_AIR };
  }

  /** The strip's kind: its step and the day weeks start on. */
  #utilizationKind(): string {
    return `${utilizationStep(this.#view)}|${this.#weekStart()}`;
  }

  /**
   * The strip reads the window the bars were loaded for: after each load again (`reload`), else when that
   * window, the kind or the controller changed. Another kind or controller clears the strip first, so no cells of the
   * old kind stay.
   */
  #syncUtilization(reload = false): void {
    const controller = this.#controller;
    const loaded = this.#loaded;
    if (this.#utilization === 'off' || !this.#scheduler || !controller || loaded === undefined) {
      if (this.#utilization === 'off') this.#endUtilization();
      return;
    }
    const window = this.#utilizationWindow(controller, loaded);
    const kind = this.#utilizationKind();
    const source = this.#utilizationSource;
    const same = source?.controller === controller && source.kind === kind;
    if (!same) {
      this.#utilizationSource = { controller, kind };
      this.#paintUtilization(null);
    }
    const key = `${kind}|${window.start.toISOString()}|${window.end.toISOString()}`;
    if (!same || reload || key !== this.#utilizationKey) {
      this.#utilizationKey = key;
      this.#utilizationFeed.show(window);
    }
  }

  /** The view's step or week start changed: its cells go now; the load the move brings reads the new kind. */
  #dropOtherKind(): void {
    const source = this.#utilizationSource;
    if (!source || source.kind === this.#utilizationKind()) return;
    this.#stopUtilization();
  }

  /** The strip is off: that it couldn't be read is over too. */
  #endUtilization(): void {
    this.#stopUtilization();
    this.#messages.stripOver();
  }

  /** No reads and no strip until it's shown again. */
  #stopUtilization(): void {
    this.#utilizationFeed.stop();
    this.#utilizationKey = undefined;
    this.#utilizationSource = undefined;
    if (this.#utilizationAnswer) this.#paintUtilization(null);
  }

  /** The loaded window, for at most 399 days, as instants. */
  #utilizationWindow(controller: TimelineController, loaded: Range): UtilizationWindow {
    const end = Math.min(loaded.end.getTime(), loaded.start.getTime() + UTILIZATION_DAYS * DAY_MS);
    return { start: controller.fromDisplay(loaded.start), end: controller.fromDisplay(new Date(end)) };
  }

  #readUtilization(window: UtilizationWindow, signal: AbortSignal): Promise<Utilization> {
    const controller = this.#controller;
    if (!controller) return Promise.reject(new Error('<os-timeline> has no workspace to read'));
    // Bryntum's week start counts from Sunday (0); the API's from Monday (1) to Sunday (7).
    return readUtilization(controller, window, utilizationStep(this.#view), this.#weekStart() || 7, signal);
  }

  #paintUtilization(data: Utilization | null): void {
    this.#utilizationAnswer = data;
    this.#utilizationEntries = new Map((data?.resources ?? []).map((entry) => [entry.resource_id, entry]));
    this.#utilizationStarts = (data?.buckets ?? []).map((bucket) => Date.parse(bucket.start));
    this.#repaintRanges();
  }

  /** The index of the answer's bucket at `at` (the display zone's wall clock), or -1. */
  #bucketAt(at: Date): number {
    const controller = this.#controller;
    const buckets = this.#utilizationAnswer?.buckets;
    if (!controller || !buckets) return -1;
    const utc = controller.fromDisplay(at).getTime();
    const starts = this.#utilizationStarts;
    let [low, high] = [0, starts.length];
    while (low < high) {
      const middle = (low + high) >> 1;
      if ((starts[middle] ?? 0) <= utc) low = middle + 1;
      else high = middle;
    }
    const index = low - 1;
    const bucket = buckets[index];
    return bucket && utc < Date.parse(bucket.end) ? index : -1;
  }

  /**
   * Bryntum builds the tip's text again only when the pointer's time, rounded to the resolution, or its row changes. A
   * strip cell or a range may end in between (6 PM in New York for Berlin's days): when what the pointer is over
   * changes, the tip forgets its row, so it builds the text again (docs/bryntum.md).
   */
  #watchTip(feature: ScheduleTip): void {
    const tip = feature.hoverTip;
    if (!tip || this.#watchedTip === tip) return;
    this.#watchedTip = tip;
    const own = tip.getHtml;
    tip.getHtml = (context) => {
      const key = this.#pointerKey(context.event);
      if (key !== this.#tipKey) {
        this.#tipKey = key;
        feature.lastResourceId = undefined;
      }
      return own(context);
    };
  }

  /** What the pointer is over, for the tip: its row, the range and the strip's bucket there. */
  #pointerKey(event: Event | undefined): string {
    const scheduler = this.#scheduler;
    if (!scheduler || !event) return '';
    const resource = scheduler.resolveResourceRecord(event) as ResourceModel | null | undefined;
    const at = scheduler.getDateFromDomEvent(event);
    if (!resource || !at) return '';
    const ranges = this.#ranges[String(resource.id)] ?? [];
    const range = rangeAt(ranges, at);
    return `${resource.id}|${range ? ranges.indexOf(range) : -1}|${this.#bucketAt(at)}`;
  }

  /** Bookings changed: read again once the changes settle. Loads, filters and sorts don't count. */
  #utilizationChanged = ({ action }: { action?: string } = {}): void => {
    if (action !== undefined && QUIET_ACTIONS.has(action)) return;
    this.#utilizationFeed.changed();
  };

  /**
   * A row's values: a resource row's own, or a group row's, from the distinct resources of the bookable rows the
   * filter shows under it (Bryntum's `traverse` skips filtered-out records).
   */
  #rowUtilization(
    scheduler: Scheduler,
    rowId: string,
  ):
    | {
        record: Model;
        values: UtilizationValue[];
        entry?: Utilization['resources'][number];
        members?: Utilization['resources'][number][];
      }
    | undefined {
    const record = scheduler.resourceStore.getById(rowId) as Model | undefined;
    if (!record) return undefined;
    if (isBookable(record)) {
      const entry = this.#utilizationEntries.get(String(record.get('resourceId') ?? record.id));
      return entry && { record, values: entry.values, entry };
    }
    const members = new Set<string>();
    (record as unknown as { traverse(visit: (node: Model) => void, skipSelf: boolean): void }).traverse((node) => {
      if (isBookable(node)) members.add(String(node.get('resourceId') ?? node.id));
    }, true);
    const entries = [...members].flatMap((id) => {
      const entry = this.#utilizationEntries.get(id);
      return entry ? [entry] : [];
    });
    return { record, values: groupUtilization(entries.map((entry) => entry.values)), members: entries };
  }

  #stripHtml(scheduler: Scheduler, rowId: string, axis: Range, x: (date: Date) => number): string {
    const answer = this.#utilizationAnswer;
    const controller = this.#controller;
    if (this.#utilization === 'off' || !answer || !controller) return '';
    const found = this.#rowUtilization(scheduler, rowId);
    if (!found) return '';
    const translator = this.#plugins.translator;
    const { locale } = translator;
    const name = String(found.record.get('name') ?? '');
    const cells = utilizationCells(answer, found.values, (utc) => controller.toDisplay(utc));
    const left = this.#utilization === 'left' ? this.#leftTexts(found) : undefined;
    return utilizationHtml(cells, axis, x, {
      group: !found.entry,
      minText: MIN_TEXT_WIDTH,
      page: this.#stripPage,
      widest: left ? '' : utilizationPercent(locale, 1),
      text: (value, index) =>
        left?.[index]?.text ?? (value.ratio === null ? '' : utilizationPercent(locale, value.ratio)),
      level: (_, index) => left?.[index]?.level,
      alt: (value, index, level) =>
        utilizationAlt(translator, name, this.#periodAt(index), value, level, left?.[index]?.text),
    });
  }

  /** The name of the answer's bucket `index`, made once for all the rows: each cell's text alternative has it. */
  #periodAt(index: number): string {
    const answer = this.#utilizationAnswer;
    const translator = this.#plugins.translator;
    const weekStart = this.#weekStart();
    let names = this.#periodNames;
    if (names?.answer !== answer || names.translator !== translator || names.weekStart !== weekStart) {
      names = { answer, translator, weekStart, names: [] };
      this.#periodNames = names;
    }
    const day = answer?.buckets[index]?.start.slice(0, 10);
    if (!answer || day === undefined) return '';
    names.names[index] ??= utilizationPeriod(translator, answer.step, day, weekStart);
    return names.names[index];
  }

  /**
   * "3 of 5" per bucket, for a resource counted in whole units, or a group whose members all
   * are, with the level of the most out at once; undefined for the others (hours, shares, a mix),
   * which say their percentage.
   */
  #leftTexts(found: {
    entry?: Utilization['resources'][number];
    members?: Utilization['resources'][number][];
  }): ({ text: string; level: UtilizationLevel } | undefined)[] | undefined {
    const translator = this.#plugins.translator;
    const said = (left: number, capacity: number) => ({
      text: utilizationLeft(translator, left, capacity),
      level: peakLevel(capacity - left, capacity),
    });
    const { entry, members } = found;
    if (entry) {
      if (!leftApplies(entry.capacity, entry.capacity_unit)) return undefined;
      return entry.values.map((value) => {
        const left = unitsLeft(entry.capacity, value);
        if (left === null) return undefined;
        // Over capacity, "0 of 5" in the over colour.
        const peak = value.peak ?? entry.capacity - left;
        return { text: utilizationLeft(translator, left, entry.capacity), level: peakLevel(peak, entry.capacity) };
      });
    }
    if (!members?.length || !members.every((member) => leftApplies(member.capacity, member.capacity_unit))) {
      return undefined;
    }
    return groupLeft(members).map((sum) => (sum ? said(sum.left, sum.capacity) : undefined));
  }

  /** The hover line of the row's cell at `at` (§14): "Alice, Wed, Dec 9: 120 of 100 % booked (120%)". */
  #stripText(scheduler: Scheduler, rowId: string, at: Date): string {
    const answer = this.#utilizationAnswer;
    const controller = this.#controller;
    if (this.#utilization === 'off' || !answer || !controller) return '';
    const found = this.#rowUtilization(scheduler, rowId);
    if (!found) return '';
    // The cell at the pointer's instant, named by its own day: the workspace's, wherever it's shown.
    const cell = utilizationCells(answer, found.values, (utc) => utc)[this.#bucketAt(at)];
    if (!cell) return '';
    const translator = this.#plugins.translator;
    const period = utilizationPeriod(translator, answer.step, cell.day, this.#weekStart());
    const name = String(found.record.get('name') ?? '');
    const entry = found.entry;
    const subject = entry ? { name, capacity: entry.capacity, unit: entry } : { name };
    const left =
      this.#utilization === 'left' &&
      entry &&
      leftApplies(entry.capacity, entry.capacity_unit) &&
      cell.value.state === 'working'
        ? unitsLeft(entry.capacity, cell.value)
        : null;
    if (entry && left !== null) {
      const amount = new Intl.NumberFormat(translator.locale, { maximumFractionDigits: 1 });
      return translator.t('ui.utilization.left_cell', {
        name,
        period,
        left: amount.format(left),
        capacity: amount.format(entry.capacity),
        unit: unitLabel(entry, translator.locale, entry.capacity),
      });
    }
    return utilizationText(translator, subject, period, cell.value);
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

  /** A refusal or failure: its message and event, and a reload when the server's state is unknown or moved. */
  #reject(failure: Failure, type?: string): void {
    this.#messages.refused(failure, type);
    if (!failure.reload) return;
    void this.#session.requestLoad('reload');
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'os-timeline': OsTimeline;
  }
}
