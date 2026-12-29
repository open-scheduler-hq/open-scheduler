/**
 * How bookings are named on Equipment's pages with a plan (M10 spec §6.3), on their bars and in their tooltips: on
 * Rooms, and on All bookings.
 */
import {
  type BarNameContribution,
  type BookingContext,
  type HandoverState,
  handoverState,
  type ResourceNoteContribution,
  type TooltipLinesContribution,
} from '@open-scheduler/core';

export interface PlanNames {
  readonly bar: BarNameContribution;
  readonly tooltip: TooltipLinesContribution;
  /** What stands under an item's name in its row. */
  readonly note: ResourceNoteContribution;
  /** What the timeline says where it has no row; without it, that there is no item yet. */
  readonly empty?: string;
}

/** Under an item's name, what `notes` has for its id: that it takes no new bookings (not-offered.ts). */
const noteOf = (notes: ReadonlyMap<string, string>): ResourceNoteContribution => ({
  id: 'app.equipment.plan.note',
  plugin: 'app',
  render: ({ resource }) => notes.get(resource.id) ?? null,
});

/** Whom a booking is for, or who made it, when the read named them: it does only for people the reader may see. */
const whose = ({ booking, personName }: BookingContext): string => personName(booking.booked_for ?? booking.created_by);

/** A tooltip has the category, the times and the note already: the person is what a bar without room can't say. */
const PERSON: TooltipLinesContribution = {
  id: 'app.equipment.plan.person',
  plugin: 'app',
  render: (context) => {
    const person = whose(context);
    return person ? [['', person]] : [];
  },
};

/** A room's booking says what it is for: its note, else whom it is for; else its category names it. */
export const roomNames = (notes: ReadonlyMap<string, string>): PlanNames => ({
  note: noteOf(notes),
  bar: {
    id: 'app.equipment.rooms.name',
    plugin: 'app',
    render: (context) => context.booking.description?.trim() || whose(context) || null,
  },
  tooltip: PERSON,
});

/** What a loan that was handed out and isn't back is called. */
const OUT: Readonly<Partial<Record<HandoverState, string>>> = {
  checked_out: 'app.equipment.bookings.out',
  overdue: 'app.equipment.desk.overdue',
};

/**
 * On All bookings the row says the item, so a bar says how many of its pieces, whom it is for, then its note; else its
 * category names it. An outage has nobody it is for: it says that the item is out of service, and why. A loan that is
 * overdue says so before all else. One that is out has a dark edge, as in every timeline, and its tooltip has the word.
 *
 * `capacities`: how many pieces each item has; `outage`: the booking type that takes an item out of service; `notes`:
 * what stands under an item's name, by its id.
 */
export function itemNames(
  t: (code: string, params?: Record<string, unknown>) => string,
  capacities: ReadonlyMap<string, number>,
  outage: string | null,
  notes: ReadonlyMap<string, string>,
): PlanNames {
  /** "2 of 5"; nothing for an item that is there once, or for a booking of several, whose bars are all the same. */
  const pieces = ({ booking }: BookingContext): string => {
    const [taken, another] = booking.resources;
    const capacity = taken && !another ? (capacities.get(taken.resource_id) ?? 1) : 1;
    if (!taken || capacity === 1) return '';
    return t('app.equipment.desk.outOf', { count: Number(taken.amount ?? capacity), capacity });
  };
  const isOutage = ({ booking }: BookingContext) => booking.booking_type_id === outage;
  const state = ({ booking }: BookingContext) => handoverState(booking, new Date());
  return {
    note: noteOf(notes),
    bar: {
      id: 'app.equipment.all.name',
      plugin: 'app',
      render: (context) => {
        const whom = isOutage(context) ? t('app.equipment.desk.outOfService') : whose(context);
        const late = state(context) === 'overdue' && t('app.equipment.desk.overdue');
        const said = [late, pieces(context), whom, context.booking.description?.trim()].filter(Boolean);
        return said.join(' · ') || null;
      },
    },
    tooltip: {
      ...PERSON,
      render: (context) => {
        const word = OUT[state(context)];
        const said = [word && t(word), !isOutage(context) && whose(context), pieces(context)];
        return said.flatMap((line) => (line ? [['', line] as const] : []));
      },
    },
  };
}
