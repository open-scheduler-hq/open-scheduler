/** The DOM events `<os-timeline>` dispatches (spec §6.3). They bubble and leave the shadow root. */
import type { BookingWrite, Problem, Warning } from '@open-scheduler/core';

export interface OsTimelineEventMap {
  /**
   * The server accepted a booking, an edit, or a status change from the menu (approve, decline, cancel; `booking` then
   * has its new `status`, and `warnings` is empty). `created` tells a new booking from the rest.
   */
  'os-booking-saved': { booking: BookingWrite; warnings: Warning[]; created: boolean };
  'os-booking-deleted': { id: string };
  /** The server (or the element itself) refused an edit; the bar went back. */
  'os-booking-rejected': { problem: Problem; message: string };
  /** Something else failed, e.g. loading the timeline. */
  'os-error': { problem: Problem; message: string };
}

export type OsTimelineEventName = keyof OsTimelineEventMap;

export function emit<K extends OsTimelineEventName>(
  target: EventTarget,
  type: K,
  detail: OsTimelineEventMap[K],
): CustomEvent<OsTimelineEventMap[K]> {
  const event = new CustomEvent(type, { detail, bubbles: true, composed: true });
  target.dispatchEvent(event);
  return event;
}
