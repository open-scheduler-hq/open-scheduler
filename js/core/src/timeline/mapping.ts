/**
 * The timeline response → plain rows for Bryntum's tree resource store, event store and assignment store (spec §6.2).
 *
 * - Rows: resource nodes use the resource id (bookable, even with children); group nodes use the node id and are not
 *   bookable. Groups always have `children`, so they show as folders; resources only when they have any.
 * - Events: one per booking; one assignment per booking resource (`<bookingId>:<resourceId>`), so a booking with
 *   several resources shows on each of their rows.
 * - Busy blocks (load from other workspaces) become grey read-only events `busy:<n>`.
 */
import type { Booking, BookingType, Timeline, TreeNode } from '../api/types';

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
  version?: number;
  description?: string | null;
  draggable?: boolean;
  resizable?: boolean;
  readOnly?: boolean;
  cls?: string;
  load?: number;
}

export interface AssignmentRow {
  id: string;
  eventId: string;
  resourceId: string;
  amount: number | null;
}

export interface SchedulerData {
  resources: ResourceRow[];
  events: EventRow[];
  assignments: AssignmentRow[];
}

export interface BookingRows {
  event: EventRow;
  assignments: AssignmentRow[];
}

export interface MappingOptions {
  /** The text on busy blocks, e.g. a translated "Busy". */
  busyName?: string;
}

export function assignmentId(bookingId: string, resourceId: string): string {
  return `${bookingId}:${resourceId}`;
}

export function bookingRows(booking: Booking, type: BookingType | undefined): BookingRows {
  return {
    event: {
      id: booking.id,
      name: type?.name ?? '',
      startDate: new Date(booking.start),
      endDate: new Date(booking.end),
      busy: false,
      eventColor: type?.color,
      bookingTypeId: booking.booking_type_id,
      version: booking.version,
      description: booking.description,
    },
    assignments: booking.resources.map((allocation) => ({
      id: assignmentId(booking.id, allocation.resource_id),
      eventId: booking.id,
      resourceId: allocation.resource_id,
      amount: allocation.amount ?? null,
    })),
  };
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

export function toSchedulerData(timeline: Timeline, options: MappingOptions = {}): SchedulerData {
  const types = new Map(timeline.booking_types.map((type) => [type.id, type]));
  const events: EventRow[] = [];
  const assignments: AssignmentRow[] = [];
  for (const booking of timeline.bookings) {
    const rows = bookingRows(booking, types.get(booking.booking_type_id));
    events.push(rows.event);
    assignments.push(...rows.assignments);
  }
  timeline.busy.forEach((block, index) => {
    const id = `busy:${index}`;
    events.push({
      id,
      name: options.busyName ?? '',
      startDate: new Date(block.start),
      endDate: new Date(block.end),
      draggable: false,
      resizable: false,
      readOnly: true,
      cls: 'os-busy',
      busy: true,
      load: block.load,
    });
    assignments.push({ id, eventId: id, resourceId: block.resource_id, amount: block.load });
  });
  return { resources: treeRows(timeline), events, assignments };
}
