'use client';
/**
 * @open-scheduler/react: React components for the elements of `@open-scheduler/elements` (M5 spec §17). `<Calendar>`
 * is in `@open-scheduler/react/calendar`, since it needs Bryntum Calendar, an optional peer dependency.
 */
import { component } from './component.js';
import type { BalancesProps, BookingFormProps, BookingListProps, TimelineProps } from './types.js';

const elements = () => import('@open-scheduler/elements');
const VIEW_PROPERTIES = ['registry', 'getHeaders', 'filter'] as const;

/** `<os-timeline>`: the bookings on a timeline. */
export const Timeline = component<TimelineProps>('os-timeline', elements, [...VIEW_PROPERTIES, 'groupBy']);

/** `<os-list>`: the bookings in a list, or an approvals inbox (`status="requested"`). */
export const BookingList = component<BookingListProps>('os-list', elements, VIEW_PROPERTIES);

/** `<os-booking-form>`: a booking's form, on a page or in a dialog of the host's. */
export const BookingForm = component<BookingFormProps>('os-booking-form', elements, [
  'registry',
  'getHeaders',
  'draft',
  'context',
  'readOnly',
]);

/** `<os-balances>`: a person's quota balances (allowance, used, left, what expires) and bridge days. */
export const Balances = component<BalancesProps>('os-balances', elements, ['registry', 'getHeaders']);

export { component } from './component.js';
export type {
  BalancesProps,
  BookingFormProps,
  BookingListProps,
  CommonProps,
  EventProps,
  Flag,
  MoveAttributes,
  Theme,
  TimelineProps,
  ViewAttributes,
  ViewProperties,
} from './types.js';
