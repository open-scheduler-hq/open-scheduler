/**
 * What the views ask before a booking is moved (`confirm-moves`) or deleted: the booking by its name, whose it is, on
 * what and when, and who will be told of it. Before a move the page is asked, which may refuse it (`os-move-booking`).
 *
 * The server tells the booking's people (M7 spec §2.3): who made it, whom it is for and the users its resources are,
 * but not whoever did it. So it is said only of others, only while the server's `notices` plugin is on, and only of
 * people the read named: one the host doesn't know gets no notice either. A visitor (`isGuest`) gets no notice: the
 * plugin that booked for them writes to the address they gave, if any (M10 spec §6.5).
 */
import { type Booking, isGuest, type MoveChange, type TimelineController } from '@open-scheduler/core';
import { openDialog } from '../dialog';
import { emit } from '../events';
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

/** What `change` makes of booking `id`: its times as they are saved, and the rows it goes between, if it does. */
function moveOf({ controller }: QuestionsHost, id: string, change: MoveChange) {
  const booking = controller?.known(id);
  const times = controller?.movedTimes(id, change);
  if (!controller || !booking || !times) return undefined;
  const { fromResourceId: from, toResourceId: to } = change;
  const rows = from !== undefined && to !== undefined && from !== to ? { from, to } : undefined;
  const stays = Date.parse(booking.start) === times.start.getTime() && Date.parse(booking.end) === times.end.getTime();
  return { controller, booking, times, rows, changes: rows !== undefined || !stays };
}

/**
 * Whether `change` may move booking `id`: the page is asked first (`os-move-booking`), then, with `confirm-moves`
 * (`confirm`), the user. A drop that changes nothing is no move: the page hears nothing of it.
 */
export async function mayMove(
  host: QuestionsHost,
  id: string,
  change: MoveChange,
  confirm: boolean,
  changed?: AbortSignal,
): Promise<boolean> {
  const move = moveOf(host, id, change);
  if (move?.changes) {
    const { booking, times, rows } = move;
    const detail = { booking, ...times, ...(rows && { fromResourceId: rows.from, toResourceId: rows.to }) };
    if (emit(host.root.host, 'os-move-booking', detail, { cancelable: true }).defaultPrevented) return false;
  }
  return confirm ? askMove(host, id, change, changed) : true;
}

/**
 * Asks before `change` moves booking `id`: "Move" is a yes, as is Enter. A drop that changes nothing asks nothing.
 * `changed` takes the question away: what it says of the booking is no longer so.
 */
export async function askMove(
  host: QuestionsHost,
  id: string,
  change: MoveChange,
  changed?: AbortSignal,
): Promise<boolean> {
  const { plugins } = host;
  const move = moveOf(host, id, change);
  if (!move) return true; // the session says what is wrong
  if (!move.changes) return false;
  const { controller, booking, rows } = move;
  const [start, end] = [move.times.start.toISOString(), move.times.end.toISOString()];
  const onOther = (r: Booking['resources'][number]) =>
    r.resource_id === rows?.from ? { ...r, resource_id: rows.to } : r;
  const after = rows ? { ...booking, resources: booking.resources.map(onOther) } : booking;
  const words = plugins.wordsFor(booking.booking_type_id);
  const line = (code: string, shown: Booking, times: { start: string; end: string }) => {
    const place = rows ? resourceNames(controller, shown) : [];
    return words.t(code, { ...times, place, hasPlace: place.length > 0 ? 'yes' : 'no' });
  };
  const answer = await openDialog(
    host.root,
    {
      title: plugins.t('ui.move_title'),
      body: [
        ...aboutLines(host, booking, rows ? [] : resourceNames(controller, booking)),
        line('ui.move_before', booking, booking),
        line('ui.move_after', after, { start, end }),
        ...toldLines(host, after),
      ],
      actions: [
        { id: 'cancel', text: plugins.t('ui.cancel') },
        { id: 'move', text: plugins.t('ui.move_booking'), primary: true, focused: true },
      ],
    },
    changed,
  );
  return answer === 'move';
}

/** Asks before booking `id` is deleted. The focus is on Back: Enter alone deletes nothing. `changed`: as `askMove`. */
export async function askDelete(host: QuestionsHost, id: string, changed?: AbortSignal): Promise<boolean> {
  const { controller, plugins } = host;
  const booking = controller?.known(id);
  if (!controller || !booking) return true; // the session says what is wrong
  const { start, end } = booking;
  const answer = await openDialog(
    host.root,
    {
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
    },
    changed,
  );
  return answer === 'delete';
}
