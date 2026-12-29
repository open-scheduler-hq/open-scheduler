/** A booking moved on one of Equipment's pages with a plan, in their tests. */
import type { Schemas } from '@open-scheduler/core';
import { act } from '@testing-library/react';
import { equipmentBooking } from './equipment';

/**
 * What the timeline or the calendar tells the page, with `props`, before a booking moves to `[start, end)`; `rows` when
 * it was dropped on another row than its own; `as`: what the booking is, an hour with the microscope unless told.
 * Returns whether the page lets it.
 */
export function letsMove(
  props: Record<string, unknown>,
  [start, end]: readonly [string, string],
  rows?: readonly [from: string, to: string] | null,
  as: Partial<Schemas['BookingOut']> = {},
): boolean {
  const [from, to] = rows ?? [];
  const booking = equipmentBooking({ ...(from && { resources: [{ resource_id: from, amount: 1 }] }), ...as });
  const detail = {
    booking,
    start: new Date(start),
    end: new Date(end),
    ...(rows && { fromResourceId: from, toResourceId: to }),
  };
  const event = new CustomEvent('os-move-booking', { cancelable: true, detail });
  act(() => (props.onMoveBooking as (event: Event) => void)(event));
  return !event.defaultPrevented;
}
