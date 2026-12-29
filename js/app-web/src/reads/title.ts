/**
 * What a booking's or a series' page is called: what is booked (the item, the room, the person), and its kind under it
 * ("Camera X1", "Loan items"). In the tab the two stand beside each other. Where no name of what is booked is known,
 * or it is the reader themself, the kind is the title.
 */
import type { Booking, Series } from '@open-scheduler/core';
import type { Names } from './names';

/** Up to three names; of more, the first two and how many follow. */
const SHOWN = 3;

export interface BookingTitle {
  title: string;
  subtitle?: string;
  documentTitle?: string;
}

/** `fallback`: the title where nothing is known of it ("Booking"). */
export function bookingTitle(
  item: Pick<Booking | Series, 'booking_type_id' | 'resources'> | null | undefined,
  names: Names | undefined,
  t: (code: string, params?: Record<string, unknown>) => string,
  fallback: string,
): BookingTitle {
  if (!item || !names) return { title: fallback };
  const kind = names.bookingType(item.booking_type_id)?.name;
  const booked = item.resources
    .map((allocation) => names.resource(allocation.resource_id))
    .filter((name) => name !== null);
  if (booked.length === 0) return { title: kind ?? fallback };
  const title =
    booked.length <= SHOWN
      ? booked.join(', ')
      : t('app.booking.titleMore', { names: booked.slice(0, SHOWN - 1).join(', '), count: booked.length - SHOWN + 1 });
  return kind ? { title, subtitle: kind, documentTitle: `${title} · ${kind}` } : { title };
}

/** To `user` themself their own name would say nothing, so their leave is called by its kind: in lists and details. */
export function myBookingTitle(
  item: Pick<Booking | Series, 'booking_type_id' | 'resources'> | null | undefined,
  names: Names | undefined,
  user: string,
  t: (code: string, params?: Record<string, unknown>) => string,
  fallback = t('app.names.unknown'),
): BookingTitle {
  if (!item || !names) return { title: fallback };
  const resources = item.resources.filter(({ resource_id }) => names.accountOf(resource_id) !== user);
  return bookingTitle({ ...item, resources }, names, t, fallback);
}
