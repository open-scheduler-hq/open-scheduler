/**
 * Handover (M8 spec §5.1; part D plan decisions 0, 27): what state a booking's loan is in, and the overdue tails a
 * timeline draws from a loan's end to now.
 *
 * `overdue` in a booking's data is the server's at its read; event data carries none (decision 0), so a view derives
 * the state from the times and its own clock instead.
 */
import type { Booking } from '../api/types';
import type { HandoverAction } from './controller';

/** `none`: not handed over (or a type without handover); `checked_out`; `returned`; `overdue`: out past its end. */
export type HandoverState = 'none' | 'checked_out' | 'returned' | 'overdue';

/** The fields `handoverState` reads. */
export type HandoverTimes = Pick<Booking, 'end'> & Partial<Pick<Booking, 'checked_out_at' | 'returned_at'>>;

export function handoverState(booking: HandoverTimes, now: Date): HandoverState {
  if (!booking.checked_out_at) return 'none';
  if (booking.returned_at) return 'returned';
  return Date.parse(booking.end) <= now.getTime() ? 'overdue' : 'checked_out';
}

/** How long before its start a booking may be checked out: the route answers `handover.too_early` earlier. */
export const CHECK_OUT_AHEAD_MS = 24 * 3_600_000;

/**
 * Whether to offer `action` that the read allows (final review I5): the read lists `check_out` whatever the clock, so
 * a page left open doesn't lose it; a view offers it from a day before the start by its own clock. Return always.
 */
export function handoverOffered(action: HandoverAction, start: Date | string, now: Date): boolean {
  if (action !== 'check_out') return true;
  const at = typeof start === 'string' ? Date.parse(start) : start.getTime();
  return at - now.getTime() <= CHECK_OUT_AHEAD_MS;
}

/** A loan's overdue stretch on one row: from its end to now, at the instants given (UTC). */
export interface OverdueTail {
  readonly bookingId: string;
  readonly resourceId: string;
  readonly start: Date;
  readonly end: Date;
}

/** The tails of the overdue loans among `bookings`, one per resource row they hold; none for the others. */
export function overdueTails(
  bookings: Iterable<HandoverTimes & Pick<Booking, 'id' | 'resources'>>,
  now: Date,
): OverdueTail[] {
  const tails: OverdueTail[] = [];
  for (const booking of bookings) {
    if (handoverState(booking, now) !== 'overdue') continue;
    const start = new Date(booking.end);
    for (const allocation of booking.resources) {
      tails.push({ bookingId: booking.id, resourceId: allocation.resource_id, start, end: now });
    }
  }
  return tails;
}
