/**
 * What the calendar and the timeline on Equipment's pages with a plan (M10 spec §6.3) have in common, on Rooms and on
 * All bookings: the workspace in Equipment's zone, without their own controls, and what they refuse as a sentence for
 * the page to say. A row is mostly bars, other people's too, so one is easily dragged that nobody meant to: they ask
 * before a booking moves, and none goes where its item takes no bookings (not-offered.ts). Their menu has no "Delete":
 * the booking's details cancel it, with a word on why.
 */
import type { Booking, Registry } from '@open-scheduler/core';
import { useCallback } from 'react';
import { useI18n } from '../../i18n/provider';
import { API_BASE } from '../../pages/new-booking';
import { useRefusals } from '../../pages/refusals';
import { useClients } from '../../session/session';
import type { PlanView } from './plan-times';

/** The timeline's week: 12 px for an hour, to see one and to hit it; the days that don't fit are scrolled to. */
export const WEEK_DAYS = { '--os-day-width': '288px' };

type Moving = CustomEvent<{ booking: Booking; end: Date; toResourceId?: string }>;

/** The element, whichever shows. */
export type PlanElement = HTMLElement & { reload?(): Promise<void>; openBooking?(id: string): void };

/** The element's properties, and what was refused. */
export function usePlanView(plan: {
  workspace: string;
  zone: string;
  registry: Registry;
  view: PlanView;
  date: string;
  /** Why the item `id` takes no booking until `end`, one that is there and ends at `before` now; null when it does. */
  refusalOf(id: string, end: string, before?: string): string | null;
}) {
  const { tag } = useI18n();
  const { connection } = useClients();
  const refusals = useRefusals();
  const { say } = refusals;
  const getHeaders = useCallback(() => connection.headers(), [connection]);
  const moving = (event: Moving) => {
    const { booking, toResourceId: to } = event.detail;
    const end = event.detail.end.toISOString();
    const [why = null] =
      to === undefined
        ? booking.resources.flatMap((held) => plan.refusalOf(held.resource_id, end, booking.end) ?? [])
        : [plan.refusalOf(to, end)];
    say(why);
    if (why) event.preventDefault();
  };
  const common = {
    workspace: plan.workspace,
    apiBase: API_BASE,
    locale: tag,
    theme: 'auto',
    timeZone: plan.zone,
    controls: 'off',
    confirmMoves: true,
    deletable: false,
    registry: plan.registry,
    getHeaders,
    view: plan.view,
    date: plan.date,
    onMoveBooking: moving,
    onBookingSaved: () => say(null),
    onBookingDeleted: () => say(null),
    ...refusals.heard,
  } as const;
  return { common, refusals };
}
