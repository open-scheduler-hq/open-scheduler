/**
 * What the views ask before a booking is moved (`confirm-moves`) or deleted: the booking by its name, whose it is, on
 * what and when, and who will be told of it.
 *
 * The server tells the booking's people (M7 spec §2.3): who made it, whom it is for and the users its resources are,
 * but not whoever did it. So it is said only of others, only while the server's `notices` plugin is on, and only of
 * people the read named: one the host doesn't know gets no notice either. A visitor (`isGuest`) gets no notice: the
 * plugin that booked for them writes to the address they gave, if any (M10 spec §6.5).
 */
import { type Booking, isGuest, type MoveChange, type TimelineController } from '@open-scheduler/core';
import { openDialog } from '../dialog';
import type { ViewPlugins } from './view-plugins';

/** What a question needs of its view. */
export interface QuestionsHost {
  readonly root: ShadowRoot;
  readonly controller: TimelineController | undefined;
  readonly plugins: ViewPlugins;
}

/** More people than this are counted, not named. */
const MOST_NAMED = 3;

/** The names of `booking`'s resources, those the read has. */
function resourceNames(controller: TimelineController, booking: Booking): string[] {
  return booking.resources.flatMap(({ resource_id: id }) => controller.resource(id)?.name ?? []);
}

/** The booking's name as its bar has it; under it whose it is, where the name doesn't say so, and on what. */
function aboutLines({ plugins }: QuestionsHost, booking: Booking, on: readonly string[]): string[] {
  const context = plugins.bookingContext(booking.id, []);
  const name = plugins.barName(() => context) || (context?.type?.name ?? '');
  const person = context?.personName(booking.booked_for ?? booking.created_by) ?? '';
  const whose = name.includes(person) || on.includes(person) ? '' : person;
  return [name, [whose, on.join(', ')].filter(Boolean).join(' · ')].filter(Boolean);
}

/** "Alice Liddell will be told."; none when nobody but the user hears of it. A visitor has no account to be told in. */
function toldLines(host: QuestionsHost, booking: Booking): string[] {
  return isGuest(booking.booked_for)
    ? [...toldByNotice(host, booking), host.plugins.t('ui.told_visitor')]
    : toldByNotice(host, booking);
}

function toldByNotice({ controller, plugins }: QuestionsHost, booking: Booking): string[] {
  const read = controller?.timeline;
  if (!read || !plugins.serves('notices')) return [];
  const names = new Map(read.users.map((user) => [user.id, user.display_name]));
  if (names.size === 0) return []; // the host looks nobody up, so nobody can be told
  const ids = new Set([booking.booked_for, booking.created_by]);
  for (const { resource_id: id } of booking.resources) {
    const resource = controller.resource(id);
    if (!resource?.user_id) continue;
    ids.add(resource.user_id);
    if (!names.has(resource.user_id)) names.set(resource.user_id, resource.name);
  }
  ids.delete(read.user.id);
  const people = [...ids].flatMap((id) => (id && names.get(id)) || []);
  const count = people.length;
  if (count === 0) return [];
  return [count > MOST_NAMED ? plugins.t('ui.told_many', { count }) : plugins.t('ui.told', { count, people })];
}

/** Asks before `change` moves booking `id`: "Move" is a yes, as is Enter. A drop that changes nothing asks nothing. */
export async function askMove(host: QuestionsHost, id: string, change: MoveChange): Promise<boolean> {
  const { controller, plugins } = host;
  const booking = controller?.known(id);
  const times = controller?.movedTimes(id, change);
  if (!controller || !booking || !times) return true; // the session says what is wrong
  const { fromResourceId: from, toResourceId: to } = change;
  const swapped = from !== undefined && to !== undefined && from !== to;
  const [start, end] = [times.start.toISOString(), times.end.toISOString()];
  const stays = Date.parse(booking.start) === Date.parse(start) && Date.parse(booking.end) === Date.parse(end);
  if (stays && !swapped) return false;
  const after = swapped
    ? { ...booking, resources: booking.resources.map((r) => (r.resource_id === from ? { ...r, resource_id: to } : r)) }
    : booking;
  const words = plugins.wordsFor(booking.booking_type_id);
  const line = (code: string, shown: Booking, times: { start: string; end: string }) => {
    const place = swapped ? resourceNames(controller, shown) : [];
    return words.t(code, { ...times, place, hasPlace: place.length > 0 ? 'yes' : 'no' });
  };
  const answer = await openDialog(host.root, {
    title: plugins.t('ui.move_title'),
    body: [
      ...aboutLines(host, booking, swapped ? [] : resourceNames(controller, booking)),
      line('ui.move_before', booking, booking),
      line('ui.move_after', after, { start, end }),
      ...toldLines(host, after),
    ],
    actions: [
      { id: 'cancel', text: plugins.t('ui.cancel') },
      { id: 'move', text: plugins.t('ui.move_booking'), primary: true, focused: true },
    ],
  });
  return answer === 'move';
}

/** Asks before booking `id` is deleted. The focus is on Back: Enter alone deletes nothing. */
export async function askDelete(host: QuestionsHost, id: string): Promise<boolean> {
  const { controller, plugins } = host;
  const booking = controller?.known(id);
  if (!controller || !booking) return true; // the session says what is wrong
  const { start, end } = booking;
  const answer = await openDialog(host.root, {
    title: plugins.t('ui.form.delete_title'),
    body: [
      ...aboutLines(host, booking, resourceNames(controller, booking)),
      plugins.wordsFor(booking.booking_type_id).t('ui.delete_when', { start, end }),
      ...toldLines(host, booking),
    ],
    actions: [
      { id: 'back', text: plugins.t('ui.back') },
      { id: 'delete', text: plugins.t('ui.delete'), primary: true },
    ],
  });
  return answer === 'delete';
}
