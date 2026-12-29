/**
 * The timeline response → plain rows for Bryntum's tree resource store, event store and assignment store (spec §6.2).
 *
 * - Rows: resource nodes use the resource id (bookable, even with children); group nodes use the node id and are not
 *   bookable. Groups always have `children`, so they show as folders; resources only when they have any.
 * - Events: one per booking; one assignment per booking resource (`<bookingId>:<resourceId>`), so a booking with
 *   several resources shows on each of their rows. A booking that waits for approval has the class `os-pending`;
 *   an occurrence of a series (M2 spec §7.1) has `os-occurrence` and its `seriesId`.
 *   The timeline only shows bookings that count, requested or confirmed (M2 spec §5.1).
 * - What the user may do (M3 spec §3.8): each event carries its booking's `allowed` actions, and without `update` it is
 *   read-only, so Bryntum neither drags nor resizes it and opens its editor only to show it. `actions` says what the
 *   user may do in the workspace.
 * - Who sees what (M3 spec §4.7): the workspace's bookings the user may not view come as private blocks, read-only
 *   events `os-private` named by their type's label (or the UI's word for "Private"); other workspaces' bookings the
 *   user may view, as read-only events `os-other` named by their type, with their workspace's name, on this tree's
 *   rows only. Neither carries `allowed`.
 * - Busy blocks (the load of other workspaces' bookings the user may not view) become grey read-only events
 *   `busy:<n>`.
 * - Ranges (M2 spec §10.3): per resource row, its calendar's non-working time and the blocked periods over it.
 *
 * Every Date shows the display zone's wall clock in its local fields (M2 spec §10.2): Bryntum lays them out as they
 * are.
 */
import type {
  Booking,
  BookingAction,
  BookingType,
  OtherBookingType,
  OtherWorkspace,
  PrivateBooking,
  Timeline,
  WorkspaceAction,
} from '../api/types';
import { wallClock } from '../time/zone';
import { type GroupBy, groupRows, treeRows } from './grouping';
import { type HandoverState, handoverState } from './handover';

export interface ResourceRow {
  id: string;
  name: string;
  nodeId: string;
  resourceId: string | null;
  bookable: boolean;
  expanded: boolean;
  capacity?: number;
  /** The resource's field values; empty for a group row (what a filter reads, M5 spec §8.1). */
  fields: Record<string, unknown>;
  /** The user this resource is; null for a group row or a resource that isn't a person. */
  userId: string | null;
  children?: ResourceRow[];
}

export interface EventRow {
  id: string;
  name: string;
  startDate: Date;
  endDate: Date;
  busy: boolean;
  eventColor?: string | undefined;
  bookingTypeId?: string;
  status?: Booking['status'];
  /** The series of an occurrence; null for a single booking. */
  seriesId?: string | null;
  /** The approval stage a request waits at (M8 spec §3.5); null for any other booking. */
  approvalStage?: string | null;
  version?: number;
  description?: string | null;
  draggable?: boolean;
  resizable?: boolean;
  readOnly?: boolean;
  cls?: string;
  load?: number;
  /** What the user may do with the booking. */
  allowed?: BookingAction[];
  /** A bar that isn't one of the workspace's bookings the user may view (M3 spec §4.7). */
  kind?: 'private' | 'other';
  /** A private block's label; empty: the UI's word for "Private". */
  label?: string;
  /** The workspace of another workspace's booking. */
  workspaceName?: string;
  /** Whom the booking is for, and who made it: what "Only mine" reads (M5 spec §8.1). */
  bookedFor?: string | null;
  createdBy?: string | null;
  /** The loan's state when the row was made (M8 spec §5.1); `none` without a handover. */
  handover?: HandoverState;
  /** Not yet firm (M8 spec §7.1): drawn hatched, said in the tooltip, what "Hide tentative" reads. */
  tentative?: boolean;
}

export interface AssignmentRow {
  id: string;
  eventId: string;
  resourceId: string;
  amount: number | null;
}

/** Time drawn behind a row's bookings: non-working time, or a blocked period. */
export interface RangeRow {
  start: Date;
  end: Date;
  kind: 'off' | 'holiday' | 'exception' | 'blocked';
  /** A holiday's, exception's or blocked period's name; empty for plain time off. */
  name: string;
}

export interface SchedulerData {
  resources: ResourceRow[];
  events: EventRow[];
  assignments: AssignmentRow[];
  /** By row id; rows without any are left out. */
  ranges: Record<string, RangeRow[]>;
  /** What the user may do in the workspace. */
  actions: WorkspaceAction[];
}

export interface BookingRows {
  event: EventRow;
  assignments: AssignmentRow[];
}

export interface MappingOptions {
  /** The text on busy blocks, e.g. a translated "Busy". */
  busyName?: string;
  /** The text on private blocks without a label, e.g. a translated "Private". */
  privateName?: string;
  /** The display zone, an IANA name; default: the workspace's. */
  zone?: string;
  /** The rows' grouping (M5 spec §9): `tree` (the default), `none` or a field's key. */
  groupBy?: GroupBy;
  /** The name of the group of resources without a value, e.g. a translated "No Department". */
  noValue?: (label: string) => string;
}

export function assignmentId(bookingId: string, resourceId: string): string {
  return `${bookingId}:${resourceId}`;
}

/** Whether a booking with `status` shows on the timeline: requested or confirmed (M2 spec §5.1). */
export function isShown(status: Booking['status']): boolean {
  return status === 'requested' || status === 'confirmed';
}

function shown(iso: string, zone: string | undefined): Date {
  return zone === undefined ? new Date(iso) : wallClock(new Date(iso), zone);
}

/**
 * One booking's rows, given what the user may do with it; with a `zone`, its times as that zone's wall clock.
 */
export function bookingRows(
  booking: Booking,
  type: BookingType | undefined,
  allowed: readonly BookingAction[],
  zone?: string,
  now: Date = new Date(),
): BookingRows {
  const editable = allowed.includes('update');
  const handover = handoverState(booking, now);
  return {
    event: {
      id: booking.id,
      name: type?.name ?? '',
      startDate: shown(booking.start, zone),
      endDate: shown(booking.end, zone),
      busy: false,
      eventColor: type?.color,
      bookingTypeId: booking.booking_type_id,
      status: booking.status,
      seriesId: booking.series_id ?? null,
      approvalStage: booking.approval_stage ?? null,
      version: booking.version,
      description: booking.description,
      bookedFor: booking.booked_for,
      createdBy: booking.created_by,
      tentative: booking.tentative === true,
      cls: classes(booking, now),
      ...(handover === 'none' ? {} : { handover }),
      allowed: [...allowed],
      readOnly: !editable,
      draggable: editable,
      resizable: editable,
    },
    assignments: booking.resources.map((allocation) => ({
      id: assignmentId(booking.id, allocation.resource_id),
      eventId: booking.id,
      resourceId: allocation.resource_id,
      amount: allocation.amount ?? null,
    })),
  };
}

/** A booking the user may not view (M3 spec §4.7): read-only, named by its type's label or `privateName`. */
export function privateRows(block: PrivateBooking, privateName: string, zone: string): BookingRows {
  return {
    event: {
      id: block.id,
      name: block.label || privateName,
      label: block.label,
      startDate: shown(block.start, zone),
      endDate: shown(block.end, zone),
      draggable: false,
      resizable: false,
      readOnly: true,
      cls: 'os-private',
      busy: false,
      kind: 'private',
    },
    assignments: block.resources.map((allocation) => ({
      id: assignmentId(block.id, allocation.resource_id),
      eventId: block.id,
      resourceId: allocation.resource_id,
      amount: allocation.amount ?? null,
    })),
  };
}

/**
 * Another workspace's booking the user may view (M3 spec §4.7): read-only, named and coloured by its type, with its
 * workspace's name; only on `rows`, this tree's resources.
 */
export function otherRows(
  booking: Booking,
  type: OtherBookingType | undefined,
  workspace: OtherWorkspace | undefined,
  rows: { has(resourceId: string): boolean },
  zone: string,
): BookingRows {
  return {
    event: {
      id: booking.id,
      name: type?.name ?? '',
      startDate: shown(booking.start, zone),
      endDate: shown(booking.end, zone),
      busy: false,
      eventColor: type?.color,
      status: booking.status,
      seriesId: booking.series_id ?? null,
      description: booking.description,
      tentative: booking.tentative === true,
      cls: ['os-other', classes(booking)].filter((name) => name !== '').join(' '),
      readOnly: true,
      draggable: false,
      resizable: false,
      kind: 'other',
      workspaceName: workspace?.name ?? '',
    },
    assignments: booking.resources
      .filter((allocation) => rows.has(allocation.resource_id))
      .map((allocation) => ({
        id: assignmentId(booking.id, allocation.resource_id),
        eventId: booking.id,
        resourceId: allocation.resource_id,
        amount: allocation.amount ?? null,
      })),
  };
}

/**
 * `os-pending` for a booking that waits for approval, `os-tentative` for one that isn't firm yet (M8 spec §7.1),
 * `os-occurrence` for an occurrence of a series; for a loan (M8 spec §5.1), `os-checked-out` while it's out and
 * `os-overdue` too once it's past its end, by `now`.
 */
function classes(booking: Booking, now: Date = new Date()): string {
  const names: string[] = [];
  if (booking.status === 'requested') names.push('os-pending');
  if (booking.tentative === true) names.push('os-tentative');
  if (booking.series_id) names.push('os-occurrence');
  const state = handoverState(booking, now);
  if (state === 'checked_out' || state === 'overdue') names.push('os-checked-out');
  if (state === 'overdue') names.push('os-overdue');
  return names.join(' ');
}

function resourceRows(rows: readonly ResourceRow[]): ResourceRow[] {
  return rows.flatMap((row) => [...(row.resourceId === null ? [] : [row]), ...resourceRows(row.children ?? [])]);
}

function ranges(timeline: Timeline, rows: readonly ResourceRow[], zone: string): Record<string, RangeRow[]> {
  const byCalendar = new Map<string, RangeRow[]>();
  for (const part of timeline.non_working) {
    const parts = byCalendar.get(part.calendar_id) ?? [];
    parts.push({ start: shown(part.start, zone), end: shown(part.end, zone), kind: part.kind, name: part.name });
    byCalendar.set(part.calendar_id, parts);
  }
  const blocked = timeline.blocked_periods.map((period) => ({
    nodes: new Set(period.node_ids),
    range: {
      start: shown(period.start, zone),
      end: shown(period.end, zone),
      kind: 'blocked',
      name: period.name,
    } as RangeRow,
  }));
  const parents = new Map(timeline.nodes.map((node) => [node.id, node.parent_id]));
  const resources = new Map(timeline.resources.map((resource) => [resource.id, resource]));
  const types = new Map(timeline.resource_types.map((type) => [type.id, type]));
  const result: Record<string, RangeRow[]> = {};
  for (const row of resourceRows(rows)) {
    const resource = row.resourceId === null ? undefined : resources.get(row.resourceId);
    const calendar = resource?.calendar_id ?? types.get(resource?.resource_type_id ?? '')?.calendar_id ?? null;
    const path = new Set<string>(); // the row's node and every node above it
    for (let node: string | null | undefined = row.nodeId; node && !path.has(node); node = parents.get(node)) {
      path.add(node);
    }
    const over = blocked.filter(({ nodes }) => nodes.size === 0 || [...nodes].some((node) => path.has(node)));
    const all = [...(calendar === null ? [] : (byCalendar.get(calendar) ?? [])), ...over.map(({ range }) => range)];
    if (all.length > 0) result[row.id] = all;
  }
  return result;
}

export function toSchedulerData(timeline: Timeline, options: MappingOptions = {}): SchedulerData {
  const zone = options.zone ?? timeline.workspace.time_zone;
  const types = new Map(timeline.booking_types.map((type) => [type.id, type]));
  const events: EventRow[] = [];
  const assignments: AssignmentRow[] = [];
  for (const booking of timeline.bookings) {
    const allowed = timeline.allowed[booking.id] ?? []; // the server lists every booking it shows
    const rows = bookingRows(booking, types.get(booking.booking_type_id), allowed, zone);
    events.push(rows.event);
    assignments.push(...rows.assignments);
  }
  for (const block of timeline.private_bookings) {
    const rows = privateRows(block, options.privateName ?? '', zone);
    events.push(rows.event);
    assignments.push(...rows.assignments);
  }
  const otherTypes = new Map(timeline.other_booking_types.map((type) => [type.id, type]));
  const otherWorkspaces = new Map(timeline.other_workspaces.map((workspace) => [workspace.id, workspace]));
  const treeResources = new Set(timeline.resources.map((resource) => resource.id));
  for (const booking of timeline.others) {
    const type = otherTypes.get(booking.booking_type_id);
    const rows = otherRows(booking, type, otherWorkspaces.get(booking.workspace_id), treeResources, zone);
    events.push(rows.event);
    assignments.push(...rows.assignments);
  }
  timeline.busy.forEach((block, index) => {
    const id = `busy:${index}`;
    events.push({
      id,
      name: options.busyName ?? '',
      startDate: shown(block.start, zone),
      endDate: shown(block.end, zone),
      draggable: false,
      resizable: false,
      readOnly: true,
      cls: 'os-busy',
      busy: true,
      load: block.load,
    });
    assignments.push({ id, eventId: id, resourceId: block.resource_id, amount: block.load });
  });
  // Ranges follow each resource's place in the workspace tree, whatever the grouping shows.
  const tree = treeRows(timeline);
  const grouped = options.groupBy === undefined || options.groupBy === 'tree';
  const resources = grouped ? tree : groupRows(timeline, options.groupBy ?? 'tree', options.noValue ?? ((l) => l));
  return { resources, events, assignments, ranges: ranges(timeline, tree, zone), actions: [...timeline.actions] };
}
