/**
 * Approving, declining and cancelling a booking or a series: `If-Match` with the version the page shows, and the
 * comment when there is one (no body otherwise). A 412 (`booking.stale`, `series.stale`) means it changed meanwhile.
 */
import type { ApiClient, Booking, Series } from '@open-scheduler/core';
import { unwrap } from '../api/problems';

export type Decision = 'approve' | 'decline' | 'cancel';

function init(id: string, key: 'booking_id' | 'series_id', version: number, comment?: string) {
  const text = comment?.trim();
  return {
    params: { path: { [key]: id } as never, header: { 'If-Match': `"${version}"` } },
    ...(text ? { body: { comment: text } } : {}),
  };
}

export function decideBooking(library: ApiClient, id: string, decision: Decision, version: number, comment?: string) {
  const options = init(id, 'booking_id', version, comment);
  const call =
    decision === 'approve'
      ? library.POST('/v1/bookings/{booking_id}/approve', options)
      : decision === 'decline'
        ? library.POST('/v1/bookings/{booking_id}/decline', options)
        : library.POST('/v1/bookings/{booking_id}/cancel', options);
  return unwrap(call) as Promise<Booking>;
}

export function decideSeries(library: ApiClient, id: string, decision: Decision, version: number, comment?: string) {
  const options = init(id, 'series_id', version, comment);
  const call =
    decision === 'approve'
      ? library.POST('/v1/series/{series_id}/approve', options)
      : decision === 'decline'
        ? library.POST('/v1/series/{series_id}/decline', options)
        : library.POST('/v1/series/{series_id}/cancel', options);
  return unwrap(call) as Promise<Series>;
}

/** Whether a refusal says the booking or series changed meanwhile. */
export function stale(problem: { status: number; code?: string | null }): boolean {
  return problem.status === 412;
}
