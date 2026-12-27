/**
 * The list around a booking (its workspace, its time): the people's names, and what the person may do with the
 * booking; null when that's unknown (the read refused, or the booking past the page).
 */
import type { ApiClient, Booking, BookingAction, User } from '@open-scheduler/core';
import { unwrap } from '../api/problems';

const NEIGHBOURS = 1000;

export async function readAround(
  library: ApiClient,
  booking: Booking,
  signal?: AbortSignal,
): Promise<{ users: User[]; allowed: readonly BookingAction[] | null }> {
  try {
    const query = {
      workspace_id: booking.workspace_id,
      from: booking.start,
      to: booking.end,
      include: 'allowed,users',
      limit: NEIGHBOURS,
    };
    const page = await unwrap(library.GET('/v1/bookings', { params: { query }, ...(signal ? { signal } : {}) }));
    return { users: page.users ?? [], allowed: page.allowed?.[booking.id] ?? null };
  } catch {
    return { users: [], allowed: null };
  }
}
