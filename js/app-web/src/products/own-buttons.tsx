/**
 * A product's own button where its bookings and resources share the details with every other's (pages/booking.tsx,
 * pages/resource.tsx), with the product's own form behind it.
 *
 * - `productChangeButton`: its "Change", in a booking's details.
 * - `productBookButton`: its "Book", in a resource's.
 *
 * Apart from the products' words (words.tsx), which every page has: these bring the products' forms with them.
 */
import type { Booking, BookingAction, Resource } from '@open-scheduler/core';
import type { ComponentType, ReactNode } from 'react';
import { stillThere } from '../admin/zoned';
import { changeable, EquipmentChangeButton } from './equipment/change';
import { LeaveBookButton } from './leave/book';
import { LeaveChangeButton } from './leave/change';
import { fitsForm } from './leave/request';
import { PlanningBookButton, plannable } from './planning/book';

/** What a product's change button is given on a booking's page. */
export interface ChangeButtonProps {
  organization: string;
  booking: Booking;
  /** A resource's name. */
  nameOf(resource: string): string | null;
  /** The booking as it's saved, and what the page says of it. */
  onChanged(booking: Booking, said: string): void;
  /** Somebody else changed the booking meanwhile. */
  onStale(): void;
}

/** A product's button that changes a booking in the product's own form. */
interface ProductChange {
  /** Whether the form can show all of `booking`; `zone`: the product's. */
  fits(booking: Booking, zone: string): boolean;
  Button: ComponentType<ChangeButtonProps>;
}

/** Each product's, by product id. */
function changeOf(product: string): ProductChange | null {
  switch (product) {
    case 'products.leave':
      return { fits: fitsForm, Button: LeaveChangeButton };
    case 'products.equipment':
      return { fits: changeable, Button: EquipmentChangeButton };
    default:
      return null;
  }
}

/** The change button of `product`; null where the server doesn't allow it, or no form of the product's fits. */
export function productChangeButton(
  product: string | null,
  allowed: readonly BookingAction[] | null,
  zone: string,
  props: ChangeButtonProps,
): ReactNode {
  const change = product === null ? null : changeOf(product);
  if (!change || !allowed?.includes('update') || !change.fits(props.booking, zone)) return null;
  return <change.Button {...props} />;
}

/** What a product's book button is given in a resource's details. */
export interface BookButtonProps {
  organization: string;
  workspace: string;
  resource: Resource;
  /** The external id of its resource type: a product knows its own by it. */
  type: string | null;
  /** The workspace's zone. */
  zone: string;
  /** Whether the reader may book there for others. */
  bookOthers: boolean;
  /** It is booked, and what the details say of it; null: they say nothing any more, as another is asked for. */
  onBooked(said: string | null): void;
}

/** A product's button that books in the product's own form, where the workspace's own would say nothing of its rules. */
interface ProductBook {
  /** Whether the reader books it for others only: Planning's planners do. Else also for themself. */
  othersOnly: boolean;
  /** Whether it still takes bookings; by default until its last day, that day included. */
  takes?(props: BookButtonProps): boolean;
  Button: ComponentType<BookButtonProps>;
}

/** Each product's, by product id, as `changeOf`. */
function bookOf(product: string): ProductBook | null {
  switch (product) {
    case 'products.leave':
      return { othersOnly: false, Button: LeaveBookButton };
    case 'products.planning':
      return { othersOnly: true, takes: plannable, Button: PlanningBookButton };
    default:
      return null;
  }
}

/**
 * The book button of `product` for the reader `me`: null where it isn't for them or the person has left (a hint, the
 * server decides), undefined for a product that has none of its own.
 */
export function productBookButton(product: string | null, me: string, props: BookButtonProps): ReactNode | undefined {
  const book = product === null ? null : bookOf(product);
  if (!book) return undefined;
  const { resource, zone, bookOthers } = props;
  const theirs = bookOthers || (!book.othersOnly && resource.user_id === me);
  const takes = book.takes?.(props) ?? stillThere(resource.active_until, zone);
  return theirs && takes ? <book.Button {...props} /> : null;
}
