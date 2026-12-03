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
 * - Busy blocks (load from other workspaces) become grey read-only events `busy:<n>`.
 * - Ranges (M2 spec §10.3): per resource row, its calendar's non-working time and the blocked periods over it.
 *
 * Every Date shows the display zone's wall clock in its local fields (M2 spec §10.2): Bryntum lays them out as they
 * are.
 */
import type { Booking, BookingAction, BookingType, Timeline, TreeNode, WorkspaceAction } from '../api/types';
import { wallClock } from '../time/zone';

export interface ResourceRow {
  id: string;
  name: string;
  nodeId: string;
  resourceId: string | null;
  bookable: boolean;
  expanded: boolean;
  capacity?: number;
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
  version?: number;
  description?: string | null;
  draggable?: boolean;
  resizable?: boolean;
  readOnly?: boolean;
  cls?: string;
  load?: number;
  /** What the user may do with the booking. */
  allowed?: BookingAction[];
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
  /** The display zone, an IANA name; default: the workspace's. */
  zone?: string;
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
): BookingRows {
  const editable = allowed.includes('update');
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
      version: booking.version,
      description: booking.description,
      cls: classes(booking),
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

/** `os-pending` for a booking that waits for approval, `os-occurrence` for an occurrence of a series. */
function classes(booking: Booking): string {
  const names: string[] = [];
  if (booking.status === 'requested') names.push('os-pending');
  if (booking.series_id) names.push('os-occurrence');
  return names.join(' ');
}

function byPosition(a: TreeNode, b: TreeNode): number {
  return a.position - b.position || a.id.localeCompare(b.id);
}

function treeRows(timeline: Timeline): ResourceRow[] {
  const resources = new Map(timeline.resources.map((resource) => [resource.id, resource]));
  const children = new Map<string | null, TreeNode[]>();
  for (const node of timeline.nodes) {
    const siblings = children.get(node.parent_id) ?? [];
    siblings.push(node);
    children.set(node.parent_id, siblings);
  }

  function rows(parentId: string | null): ResourceRow[] {
    const result: ResourceRow[] = [];
    for (const node of (children.get(parentId) ?? []).sort(byPosition)) {
      const below = rows(node.id);
      if (node.resource_id === null) {
        result.push({
          id: node.id,
          name: node.label ?? '',
          nodeId: node.id,
          resourceId: null,
          bookable: false,
          expanded: true,
          children: below,
        });
        continue;
      }
      const resource = resources.get(node.resource_id);
      if (!resource) continue;
      result.push({
        id: resource.id,
        name: resource.name,
        nodeId: node.id,
        resourceId: resource.id,
        bookable: true,
        expanded: true,
        capacity: resource.capacity,
        ...(below.length > 0 ? { children: below } : {}),
      });
    }
    return result;
  }

  return rows(null);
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
  const resources = treeRows(timeline);
  return { resources, events, assignments, ranges: ranges(timeline, resources, zone), actions: [...timeline.actions] };
}
