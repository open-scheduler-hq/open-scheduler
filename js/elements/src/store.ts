/** Bars as `<os-timeline>`'s stores hold them, alike after a load and after a live change (M3 spec §6.6). */
import type { AssignmentRow, EventRow } from '@open-scheduler/core';
import { privateName } from './bar';

/** A bar in the stores: an event row, and for a booking its amount. */
export type StoredEvent = EventRow & { amount?: number | null };

/**
 * Busy and private blocks are named in the element's language; a booking on one resource carries that resource's
 * amount, which the editor shows; another workspace's booking stays as it is. `assignments`: the bar's own.
 */
export function storeEvent(
  event: EventRow,
  assignments: readonly AssignmentRow[],
  words: (code: string) => string,
): StoredEvent {
  if (event.busy) return { ...event, name: words('ui.busy') };
  if (event.kind === 'private') return { ...event, name: privateName(event.label, words) };
  if (event.kind === 'other') return event;
  const [only, ...more] = assignments;
  return { ...event, amount: only && more.length === 0 ? only.amount : null };
}
