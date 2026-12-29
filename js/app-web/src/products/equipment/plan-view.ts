/**
 * What the calendar and the timeline on Equipment's pages with a plan (M10 spec §6.3) have in common, on Rooms and on
 * All bookings: the workspace in Equipment's zone, without their own controls, and what they refuse as a sentence for
 * the page to say. A row is mostly bars, other people's too, so one is easily dragged that nobody meant to: they ask
 * before a booking moves, and none is dropped on the row of an item that takes no new bookings (not-offered.ts). Their
 * menu has no "Delete": the booking's details cancel it, with a word on why.
 */
import type { Problem, Registry } from '@open-scheduler/core';
import { useCallback, useState } from 'react';
import { useI18n } from '../../i18n/provider';
import { API_BASE } from '../../pages/new-booking';
import { useClients } from '../../session/session';
import type { PlanView } from './plan-times';

/** The timeline's week: 12 px for an hour, to see one and to hit it; the days that don't fit are scrolled to. */
export const WEEK_DAYS = { '--os-day-width': '288px' };

type Refused = CustomEvent<{ problem: Problem; message: string }>;
type Moving = CustomEvent<{ end: Date; toResourceId?: string }>;

/** The element, whichever shows. */
export type PlanElement = HTMLElement & { reload?(): Promise<void>; openBooking?(id: string): void };

/** The element's properties, and the last refusal; it goes with the next change that is saved, or by `setRefusal`. */
export function usePlanView(plan: {
  workspace: string;
  zone: string;
  registry: Registry;
  view: PlanView;
  date: string;
  /** Why the item `id` takes no booking until `end`; null when it does. */
  refusalOf(id: string, end: string): string | null;
}) {
  const { tag } = useI18n();
  const { connection } = useClients();
  const [refusal, setRefusal] = useState<string | null>(null);
  const getHeaders = useCallback(() => connection.headers(), [connection]);
  const refused = useCallback(
    async (event: Refused) => {
      event.preventDefault(); // the page says it: the element needn't too
      const { problem, message } = event.detail;
      if ((await connection.answered(problem.status, problem)) !== 'handled') setRefusal(message);
    },
    [connection],
  );
  const changed = () => setRefusal(null);
  const moving = (event: Moving) => {
    const { toResourceId: to, end } = event.detail;
    const why = to === undefined ? null : plan.refusalOf(to, end.toISOString());
    setRefusal(why);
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
    onBookingSaved: changed,
    onBookingDeleted: changed,
    onBookingRejected: refused,
    onError: refused,
  } as const;
  return { common, refusal, setRefusal };
}
