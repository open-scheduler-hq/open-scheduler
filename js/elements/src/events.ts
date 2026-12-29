/** The DOM events the elements dispatch (M1 spec §6.3, M5 spec §2.1). They bubble and leave the shadow root. */
import type {
  Booking,
  BookingAction,
  BookingWrite,
  Filter,
  GroupBy,
  Problem,
  SeriesWrite,
  UtilizationMode,
  Warning,
} from '@open-scheduler/core';
import type { CalendarView } from './calendar-options';
import type { View } from './options';

export interface OsTimelineEventMap {
  /**
   * The server accepted a booking, an edit, or a status change from the menu (approve, decline, cancel; `booking` then
   * has its new `status`, and `warnings` is empty). `created` tells a new booking from the rest.
   */
  'os-booking-saved': { booking: BookingWrite; warnings: Warning[]; created: boolean };
  'os-booking-deleted': { id: string };
  /**
   * The server accepted a series (M5 spec §7.3): a new one, its changes (after a schedule change, `series` is the new
   * series), or a status change of its occurrences. `created` tells a new series from the rest.
   */
  'os-series-saved': { series: SeriesWrite; created: boolean };
  /** The user deleted a series: its occurrences that hadn't started went with it. */
  'os-series-deleted': { id: string };
  /**
   * The server (or the element itself) refused an edit; the bar went back. A page that says it itself calls
   * `preventDefault()`: the element then shows no message of its own. So it is with `os-error`.
   */
  'os-booking-rejected': { problem: Problem; message: string };
  /** Something else failed, e.g. loading the timeline. */
  'os-error': { problem: Problem; message: string };
  /**
   * The element has read what it shows: at first, each time it reads again, and when the user is back at days it has
   * after a read of others failed. A page that said an `os-error` itself takes it back then.
   */
  'os-loaded': Record<string, never>;
  /**
   * The stream of changes brought something (one's own changes come back on it too), or was away and the element read
   * again: a page that shows more of the workspace beside the element reads that again, instead of holding a stream of
   * its own. It comes for each message, so a page waits for a burst to end.
   */
  'os-live-change': Record<string, never>;
  /**
   * The view, its visible range, the grouping or the utilization strip changed (M5 spec §2.1, §14), not at the first
   * render. `date` is the day the view's period is taken from, as the `date` attribute takes it; `start` and `end` are
   * that whole period (the day, week, month or year the title names), after a move and after a scroll alike;
   * `visibleStart` and `visibleEnd` what's on screen, which may be a part of it or reach past it; `utilization` is the
   * strip's mode, `off` while it doesn't show.
   */
  'os-view-change': {
    view: View;
    date: string;
    start: Date;
    end: Date;
    visibleStart: Date;
    visibleEnd: Date;
    groupBy: GroupBy;
    utilization: UtilizationMode;
  };
  /**
   * The user changed the filter (M5 spec §8.2), or another workspace dropped the parts it doesn't have. The element
   * doesn't keep it: a page that wants it does.
   */
  'os-filter-change': { filter: Filter };
  /**
   * The user drew a new booking, or double-clicked an empty spot (`end` is then `start`), and the element is about to
   * open its form. A page with a form of its own calls `preventDefault()`: the element then opens nothing and takes
   * the drawn bar off. `resources` are the ids of the row, or of the one resource a calendar shows.
   */
  'os-new-booking': { resources: string[]; start: Date; end: Date };
  /**
   * The user opened a booking (a double click, a tap, Enter, or Edit in its menu), and the element is about to open its
   * form. A page with a form of its own calls `preventDefault()`: the element then opens nothing. `allowed` is what the
   * user may do with the booking.
   */
  'os-open-booking': { booking: Booking; allowed: readonly BookingAction[] };
  /**
   * The user moved a booking or changed its length, and the element is about to save it, or to ask first
   * (`confirm-moves`). A page that doesn't want it there calls `preventDefault()`: nothing is asked or saved then, the
   * booking goes back, and the page says why. `booking` is as it was, `start` and `end` are the times that would be
   * saved; dropped on another row, it goes from `fromResourceId` to `toResourceId` (a calendar has no rows).
   */
  'os-move-booking': {
    booking: Booking;
    start: Date;
    end: Date;
    fromResourceId?: string;
    toResourceId?: string;
  };
  /**
   * One click of a mouse on a booking: the element itself does nothing then. A page that opens bookings with one click
   * opens its own form, or the element's with `openBooking(id)`.
   */
  'os-booking-click': { booking: Booking; allowed: readonly BookingAction[] };
  /**
   * With `open-resources`, the user pressed a resource's name (a click, a tap, or Enter on its cell): the page shows
   * what it is, such as its details in a dialog. The element itself opens nothing. `resource` is its id.
   */
  'os-open-resource': { resource: string };
}

export type OsTimelineEventName = keyof OsTimelineEventMap;

/** The DOM events `<os-booking-form>` dispatches (M5 spec §2.1, §4). They bubble and leave the shadow root. */
export interface OsBookingFormEventMap {
  /**
   * The server accepted the form's booking, edit, or status change (approve, decline, cancel; `warnings` is then
   * empty); `created` tells a new booking from the rest.
   */
  'os-booking-saved': OsTimelineEventMap['os-booking-saved'];
  /** The user deleted the booking from the form. */
  'os-booking-deleted': OsTimelineEventMap['os-booking-deleted'];
  /** The server accepted the form's series, its changes or a status change of its occurrences (spec §7.3). */
  'os-series-saved': OsTimelineEventMap['os-series-saved'];
  /** The user deleted the series from the form. */
  'os-series-deleted': OsTimelineEventMap['os-series-deleted'];
  /**
   * The user clicked the form's Close button; the host takes it away. Escape doesn't send it: a view's sheet takes the
   * key itself, and asks as Close does before what was entered goes.
   */
  'os-close': Record<string, never>;
  /**
   * The form's booking type or picked resources changed, at first too: a host shows what goes with
   * them, e.g. `<os-balances>` for the one person the form books.
   */
  'os-draft-change': { bookingType: string | null; resources: string[] };
  /** Loading failed, e.g. the workspace couldn't be read. */
  'os-error': OsTimelineEventMap['os-error'];
}

export type OsBookingFormEventName = keyof OsBookingFormEventMap;

/** The DOM events `<os-list>` dispatches (M5 spec §12): the timeline's, with the list's window as its view. */
export interface OsListEventMap {
  'os-booking-saved': OsTimelineEventMap['os-booking-saved'];
  'os-booking-deleted': OsTimelineEventMap['os-booking-deleted'];
  'os-series-saved': OsTimelineEventMap['os-series-saved'];
  'os-series-deleted': OsTimelineEventMap['os-series-deleted'];
  'os-booking-rejected': OsTimelineEventMap['os-booking-rejected'];
  'os-error': OsTimelineEventMap['os-error'];
  'os-loaded': OsTimelineEventMap['os-loaded'];
  'os-live-change': OsTimelineEventMap['os-live-change'];
  /**
   * The window moved (Back, Forward, Today, or `from` and `to`), not at the first render (Decision 12): `date` is its
   * first day, `start` and `end` the instants its first day starts and its last day ends (in the display zone),
   * as the timeline's are. A list has no grouping.
   */
  'os-view-change': { view: 'list'; date: string; start: Date; end: Date };
  'os-filter-change': OsTimelineEventMap['os-filter-change'];
  'os-open-booking': OsTimelineEventMap['os-open-booking'];
}

export type OsListEventName = keyof OsListEventMap;

/** The DOM events `<os-calendar>` dispatches (M5 spec §11): the timeline's, and the resources the user picked. */
export interface OsCalendarEventMap {
  'os-booking-saved': OsTimelineEventMap['os-booking-saved'];
  'os-booking-deleted': OsTimelineEventMap['os-booking-deleted'];
  'os-series-saved': OsTimelineEventMap['os-series-saved'];
  'os-series-deleted': OsTimelineEventMap['os-series-deleted'];
  'os-booking-rejected': OsTimelineEventMap['os-booking-rejected'];
  'os-error': OsTimelineEventMap['os-error'];
  'os-loaded': OsTimelineEventMap['os-loaded'];
  'os-live-change': OsTimelineEventMap['os-live-change'];
  /**
   * The view or its range changed (Decision 12), not at the first render: `date` is the calendar's day, as the `date`
   * attribute takes it; `start` and `end` the whole period the title names, as the timeline's are; `visibleStart` and
   * `visibleEnd` the range the calendar draws (a month's whole weeks).
   */
  'os-view-change': {
    view: CalendarView;
    date: string;
    start: Date;
    end: Date;
    visibleStart: Date;
    visibleEnd: Date;
  };
  'os-filter-change': OsTimelineEventMap['os-filter-change'];
  /**
   * The user picked other resources (Decision 4): their ids in the tree's order; none means all. A page that keeps it
   * sets the `resources` attribute to them, comma-separated.
   */
  'os-resources-change': { resources: string[] };
  'os-new-booking': OsTimelineEventMap['os-new-booking'];
  'os-open-booking': OsTimelineEventMap['os-open-booking'];
  'os-move-booking': OsTimelineEventMap['os-move-booking'];
  'os-booking-click': OsTimelineEventMap['os-booking-click'];
}

export type OsCalendarEventName = keyof OsCalendarEventMap;

export interface OsBalancesEventMap {
  /** Reading the balances failed: the element shows a line saying so. */
  'os-error': OsTimelineEventMap['os-error'];
  /** The balances were read, at first or again. */
  'os-loaded': OsTimelineEventMap['os-loaded'];
}

export type OsBalancesEventName = keyof OsBalancesEventMap;

/** Every element's events; an event two elements send has either's detail. */
type EventMaps = OsTimelineEventMap | OsBookingFormEventMap | OsListEventMap | OsCalendarEventMap | OsBalancesEventMap;
type EventName =
  | keyof OsTimelineEventMap
  | keyof OsBalancesEventMap
  | keyof OsBookingFormEventMap
  | keyof OsListEventMap
  | keyof OsCalendarEventMap;
type DetailOf<K extends EventName> = EventMaps extends infer M ? (M extends Record<K, infer D> ? D : never) : never;

declare global {
  /**
   * The elements' events on `addEventListener`, typed for a TypeScript page: an event two elements send has either's
   * detail (`os-view-change`'s `view` tells them apart).
   */
  interface HTMLElementEventMap {
    'os-booking-saved': CustomEvent<OsTimelineEventMap['os-booking-saved']>;
    'os-booking-deleted': CustomEvent<OsTimelineEventMap['os-booking-deleted']>;
    'os-booking-rejected': CustomEvent<OsTimelineEventMap['os-booking-rejected']>;
    'os-series-saved': CustomEvent<OsTimelineEventMap['os-series-saved']>;
    'os-series-deleted': CustomEvent<OsTimelineEventMap['os-series-deleted']>;
    'os-error': CustomEvent<OsTimelineEventMap['os-error']>;
    'os-loaded': CustomEvent<OsTimelineEventMap['os-loaded']>;
    'os-live-change': CustomEvent<OsTimelineEventMap['os-live-change']>;
    'os-view-change': CustomEvent<
      OsTimelineEventMap['os-view-change'] | OsListEventMap['os-view-change'] | OsCalendarEventMap['os-view-change']
    >;
    'os-filter-change': CustomEvent<OsTimelineEventMap['os-filter-change']>;
    'os-resources-change': CustomEvent<OsCalendarEventMap['os-resources-change']>;
    'os-new-booking': CustomEvent<OsTimelineEventMap['os-new-booking']>;
    'os-open-booking': CustomEvent<OsTimelineEventMap['os-open-booking']>;
    'os-move-booking': CustomEvent<OsTimelineEventMap['os-move-booking']>;
    'os-booking-click': CustomEvent<OsTimelineEventMap['os-booking-click']>;
    'os-open-resource': CustomEvent<OsTimelineEventMap['os-open-resource']>;
    'os-close': CustomEvent<OsBookingFormEventMap['os-close']>;
    'os-draft-change': CustomEvent<OsBookingFormEventMap['os-draft-change']>;
  }
}

/** The dispatched event; a page's `preventDefault()` counts only for a `cancelable` one. */
export function emit<K extends EventName>(
  target: EventTarget,
  type: K,
  detail: DetailOf<K>,
  options: { cancelable?: boolean } = {},
): CustomEvent<DetailOf<K>> {
  const event = new CustomEvent(type, { detail, bubbles: true, composed: true, ...options });
  target.dispatchEvent(event);
  return event;
}
