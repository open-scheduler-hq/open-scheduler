/**
 * Told on the window when the person changed or decided a booking in its details, which stand over the page that lists
 * it: that page shows it as it is now.
 */
import type { Booking } from '@open-scheduler/core';
import { useEffect, useRef } from 'react';

const BOOKING_CHANGED = 'os-app:booking-changed';

/** `booking`: as it is now; null where that isn't known, or where there are more (a series). */
export function bookingChanged(booking: Booking | null): void {
  window.dispatchEvent(new CustomEvent(BOOKING_CHANGED, { detail: booking }));
}

/** Calls `changed` whenever the person changed a booking in its details. */
export function useBookingChanged(changed: (booking: Booking | null) => void): void {
  const latest = useRef(changed);
  latest.current = changed;
  useEffect(() => {
    const listener = (event: Event) => latest.current((event as CustomEvent<Booking | null>).detail);
    window.addEventListener(BOOKING_CHANGED, listener);
    return () => window.removeEventListener(BOOKING_CHANGED, listener);
  }, []);
}
