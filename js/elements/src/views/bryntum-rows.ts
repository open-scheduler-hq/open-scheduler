/**
 * A booking's rows in Bryntum's stores, shared by the timeline and the calendar (M5 spec §2.2): the server's version
 * replaces what the store shows, and a booking that no longer shows leaves. Calendar's stores are subclasses of
 * Scheduler's, so the same code serves both.
 */
import type { Model } from '@bryntum/core-community';
import type {
  AssignmentModel,
  AssignmentStore,
  EventModel,
  EventStore,
  ProjectModelCommunity,
} from '@bryntum/scheduler-community';
import type { BookingRows } from '@open-scheduler/core';
import { type StoredEvent, storeEvent } from '../store';
import { putTimes } from '../times';

/** What the rows go into: a view's event and assignment stores and its project. */
export interface RowStores {
  eventStore: EventStore;
  assignmentStore: AssignmentStore;
  project: ProjectModelCommunity;
  /** What the view adds to an event it stores (the calendar: `allDay`). */
  decorate?: (event: StoredEvent) => StoredEvent;
}

/** A booking that no longer shows leaves the event and assignment stores. */
export function removeRows(stores: Pick<RowStores, 'eventStore' | 'assignmentStore'>, id: string): void {
  const { eventStore, assignmentStore } = stores;
  const assignments = assignmentStore.query(
    (record: Model) => String((record as AssignmentModel).eventId) === id,
  ) as AssignmentModel[];
  if (assignments.length > 0) assignmentStore.remove(assignments);
  const event = eventStore.getById(id);
  if (event) eventStore.remove(event);
}

/**
 * A bar's rows from the server replace whatever Bryntum shows for it. `provisional` is the bar a new booking was drawn
 * as; it gives way. A bar that changes kind (a booking that turns private) starts afresh, so no field of the old kind
 * stays.
 */
export async function putRows(
  stores: RowStores,
  rows: BookingRows,
  words: (code: string) => string,
  provisional?: EventModel,
): Promise<void> {
  const { eventStore, assignmentStore } = stores;
  const id = rows.event.id;
  if (provisional && provisional.id !== id) eventStore.remove(provisional);
  const stored = storeEvent(rows.event, rows.assignments, words);
  const { startDate, endDate, ...event } = stores.decorate ? stores.decorate(stored) : stored;
  let existing = eventStore.getById(id) as EventModel | undefined;
  if (existing && existing.get('kind') !== event.kind) {
    removeRows(stores, id);
    existing = undefined;
  }
  if (existing) existing.set(event);
  else eventStore.add({ ...event, startDate, endDate });
  const wanted = new Map(rows.assignments.map((row) => [String(row.id), String(row.resourceId)]));
  // A row stays when the server has it, by id, on the same resource. A drag moves its row to the new resource in place,
  // keeping the old id, so that row goes too and the server's takes its place.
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
  if (existing) await putTimes(stores.project, existing, startDate, endDate);
}
