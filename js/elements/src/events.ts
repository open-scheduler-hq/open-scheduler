/** The DOM events `<os-timeline>` dispatches (M1 spec §6.3). They bubble and leave the shadow root. */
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

/** The DOM events `<os-booking-form>` dispatches (M5 spec §2.1, §4). They bubble and leave the shadow root. */
export interface OsBookingFormEventMap {
  /**
   * The server accepted the form's booking, edit, or status change (approve, decline, cancel; `warnings` is then
   * empty); `created` tells a new booking from the rest.
   */
  'os-booking-saved': OsTimelineEventMap['os-booking-saved'];
  /** The user deleted the booking from the form. */
  'os-booking-deleted': OsTimelineEventMap['os-booking-deleted'];
  /** The user asked to close the form (Close, or Escape); the host takes it away. */
  'os-close': Record<string, never>;
  /** Loading failed, e.g. the workspace couldn't be read. */
  'os-error': OsTimelineEventMap['os-error'];
}

export type OsBookingFormEventName = keyof OsBookingFormEventMap;

type EventMap = OsTimelineEventMap & OsBookingFormEventMap;

export function emit<K extends keyof EventMap>(
  target: EventTarget,
  type: K,
  detail: EventMap[K],
): CustomEvent<EventMap[K]> {
  const event = new CustomEvent(type, { detail, bubbles: true, composed: true });
  target.dispatchEvent(event);
  return event;
}
