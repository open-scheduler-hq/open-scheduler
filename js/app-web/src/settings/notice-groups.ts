/**
 * The notification settings' groups: what the person has to decide, what happens to bookings and to repeating ones (an
 * approver hears of some too), in the order it happens, and the reminders; a plugin's own kinds come last. The server
 * lists the kinds by their ids, which nobody sees.
 */

const STEPS = ['booked_for_you', 'stage_approved', 'approved', 'declined', 'changed', 'cancelled', 'deleted'];

/** Each group's kinds, in their order; a kind of the products plugin that isn't there takes no place. */
const GROUPS = {
  approve: ['booking.requested', 'series.requested', 'products.leave_waiting'],
  bookings: STEPS.map((step) => `booking.${step}`),
  repeating: STEPS.map((step) => `series.${step}`),
  reminders: [
    'products.equipment_return_due',
    'booking.overdue',
    'products.qualification_expiring',
    'products.qualifications_expiring',
  ],
} as const satisfies Record<string, readonly string[]>;

type Named = keyof typeof GROUPS;

export interface NoticeGroup<Kind> {
  /** Its heading is the text `app.notifications.group.<id>`. */
  readonly id: Named | 'others';
  readonly kinds: readonly Kind[];
}

/** `kinds` in their groups, without the empty ones. */
export function noticeGroups<Kind extends { readonly kind: string }>(kinds: readonly Kind[]): NoticeGroup<Kind>[] {
  const left = new Map(kinds.map((kind) => [kind.kind, kind]));
  const groups: NoticeGroup<Kind>[] = (Object.keys(GROUPS) as Named[]).map((id) => ({
    id,
    kinds: GROUPS[id].flatMap((name) => {
      const found = left.get(name);
      left.delete(name);
      return found ? [found] : [];
    }),
  }));
  groups.push({ id: 'others', kinds: [...left.values()] });
  return groups.filter((group) => group.kinds.length > 0);
}
