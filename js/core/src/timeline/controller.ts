/**
 * Loads a workspace's timeline and sends the edits a view makes, so the view can keep a change only once the server
 * has accepted it (the snap-back, spec §6.2). Every write of a known booking sends `If-Match` with its version.
 *
 * The view sees times as the display zone's wall clock (M2 spec §10.2): `load` and `move` take such Dates, and the
 * data they give back holds them. `toDisplay` and `fromDisplay` convert for everything else, such as the editor.
 */
import type { ApiClient } from '../api/client';
import { localProblem, networkProblem, ProblemError, problemFromResponse } from '../api/problem';
import type {
  Booking,
  BookingAction,
  BookingInput,
  BookingPatch,
  BookingType,
  BookingWrite,
  Problem,
  Timeline,
  Warning,
} from '../api/types';
import { alignEdit, gridOf } from '../time/grid';
import { displayZone, fromWallClock, isZone, wallClock } from '../time/zone';
import {
  type BookingRows,
  bookingRows,
  isShown,
  type MappingOptions,
  type SchedulerData,
  toSchedulerData,
} from './mapping';

export interface Failure {
  ok: false;
  problem: Problem;
  /** The view is out of date (412, or the booking is gone): load it again. */
  reload: boolean;
}

export type EditResult = { ok: true; booking: BookingWrite; warnings: Warning[] } | Failure;
export type RemoveResult = { ok: true; id: string } | Failure;
export type StatusAction = 'approve' | 'decline' | 'cancel';
/** `shown`: the booking still shows on the timeline (requested or confirmed); if not, the view removes it. */
export type StatusResult = { ok: true; booking: Booking; shown: boolean } | Failure;

/**
 * A drag or a resize: new times (display wall clock), and/or one resource of the booking swapped for the row it was
 * dropped on.
 */
export interface MoveChange {
  start?: Date;
  end?: Date;
  fromResourceId?: string;
  toResourceId?: string;
}

export interface LoadOptions {
  /** The language of holiday names, such as `de` (spec §10.1). Left out: the server's default, English. */
  locale?: string;
}

export interface TimelineControllerOptions {
  client: ApiClient;
  workspaceId: string;
  mapping?: Omit<MappingOptions, 'zone'>;
  /** The `time-zone` attribute: an IANA zone, or `local` for the browser's. Otherwise the workspace's zone is shown. */
  timeZone?: string | null;
}

const HOUR_MS = 3_600_000;
/** The furthest apart two zones' clocks are: UTC−12 and UTC+14. */
const WIDEST_GAP_MS = 26 * HOUR_MS;
/** The longest window the server gives a timeline for (`time.window_too_large`). */
const MAX_WINDOW_MS = 400 * 24 * HOUR_MS;
/**
 * What the user may do with a booking made since the last load, until the next load asks the server: what the
 * ready-made permission model gives whoever made it (M3 spec §3.3). Approving it needs more, so it waits for that load.
 */
const MADE_SINCE: readonly BookingAction[] = ['update', 'delete', 'cancel'];

interface Answer<T> {
  data?: T;
  error?: unknown;
  response: Response;
}

function failure(problem: Problem): Failure {
  return { ok: false, problem, reload: problem.status === 412 || problem.status === 404 };
}

function hasDuplicate(ids: readonly string[]): boolean {
  return new Set(ids).size !== ids.length;
}

function ifMatch(booking: Booking | undefined): { 'If-Match'?: string } {
  return booking ? { 'If-Match': `"${booking.version}"` } : {};
}

export class TimelineController {
  readonly client: ApiClient;
  readonly workspaceId: string;
  readonly #mapping: Omit<MappingOptions, 'zone'>;
  readonly #timeZone: string | null;
  #workspaceZone: string | undefined;
  #bookings = new Map<string, Booking>();
  #types = new Map<string, BookingType>();
  #allowed = new Map<string, readonly BookingAction[]>();

  constructor(options: TimelineControllerOptions) {
    this.client = options.client;
    this.workspaceId = options.workspaceId;
    this.#mapping = options.mapping ?? {};
    this.#timeZone = options.timeZone ?? null;
  }

  /**
   * The zone the view shows: the `timeZone` option's, else the workspace's. Undefined only before the first load,
   * when the option names none.
   */
  get zone(): string | undefined {
    if (this.#workspaceZone !== undefined) return displayZone(this.#timeZone, this.#workspaceZone);
    const wanted = this.#timeZone?.trim() ?? '';
    return wanted.toLowerCase() === 'local' || isZone(wanted) ? displayZone(wanted, 'UTC') : undefined;
  }

  /** The workspace's zone, from the last load: the zone of its booking types' grids. */
  get workspaceZone(): string | undefined {
    return this.#workspaceZone;
  }

  /** A UTC time as a Date showing the display zone's wall clock. */
  toDisplay(utc: Date): Date {
    const zone = this.zone;
    return zone === undefined ? new Date(utc.getTime()) : wallClock(utc, zone);
  }

  /** A Date showing the display zone's wall clock as the UTC time it means (spec §2.3). */
  fromDisplay(shown: Date): Date {
    const zone = this.zone;
    return zone === undefined ? new Date(shown.getTime()) : fromWallClock(shown, zone);
  }

  /**
   * Loads `[from, to)`, in the display zone's wall clock. Throws a `ProblemError` if the server or the network fails.
   * Until the first load tells the workspace's zone (when it's the one shown), the window is read in the browser's
   * zone and widened by the most that two zones' clocks differ, so it covers the days asked for in any zone.
   */
  async load(from: Date, to: Date, options: LoadOptions = {}): Promise<SchedulerData> {
    let answer: Answer<Timeline>;
    const [start, end] = this.#window(from, to);
    const query = { from: start.toISOString(), to: end.toISOString() };
    try {
      answer = await this.client.GET('/v1/workspaces/{workspace_id}/timeline', {
        params: {
          path: { workspace_id: this.workspaceId },
          query: options.locale ? { ...query, locale: options.locale } : query,
        },
      });
    } catch (error) {
      throw new ProblemError(networkProblem(error));
    }
    if (!answer.data) throw new ProblemError(problemFromResponse(answer.response, answer.error));
    const timeline = answer.data;
    this.#bookings = new Map(timeline.bookings.map((booking) => [booking.id, booking]));
    this.#types = new Map(timeline.booking_types.map((type) => [type.id, type]));
    this.#allowed = new Map(timeline.bookings.map((booking) => [booking.id, timeline.allowed[booking.id] ?? []]));
    this.#workspaceZone = timeline.workspace.time_zone;
    return toSchedulerData(timeline, { ...this.#mapping, zone: this.zone ?? timeline.workspace.time_zone });
  }

  /** The UTC window for `[from, to)`, at most as long as the server allows. */
  #window(from: Date, to: Date): [Date, Date] {
    const zone = this.zone;
    const [start, end] =
      zone === undefined
        ? [from.getTime() - WIDEST_GAP_MS, to.getTime() + WIDEST_GAP_MS]
        : [fromWallClock(from, zone).getTime(), fromWallClock(to, zone).getTime()];
    return [new Date(start), new Date(Math.min(end, start + MAX_WINDOW_MS))];
  }

  /** The workspace's booking types from the last load, in the server's order. */
  get bookingTypes(): readonly BookingType[] {
    return [...this.#types.values()];
  }

  /** The last version of a booking this controller has seen. */
  known(id: string): Booking | undefined {
    return this.#bookings.get(id);
  }

  /**
   * The event and assignments of one booking, for updating the stores after an edit, with what the last load said the
   * user may do with it (for one made since: what its maker may do).
   */
  rowsFor(booking: Booking): BookingRows {
    const allowed = this.#allowed.get(booking.id) ?? MADE_SINCE;
    return bookingRows(booking, this.#types.get(booking.booking_type_id), allowed, this.zone);
  }

  async create(input: BookingInput): Promise<EditResult> {
    if (hasDuplicate(input.resources.map((allocation) => allocation.resource_id))) {
      return failure(localProblem('booking.duplicate_resource'));
    }
    return this.#write(() => this.client.POST('/v1/bookings', { body: input }));
  }

  async update(id: string, patch: BookingPatch): Promise<EditResult> {
    if (patch.resources && hasDuplicate(patch.resources.map((allocation) => allocation.resource_id))) {
      return failure(localProblem('booking.duplicate_resource'));
    }
    const known = this.#bookings.get(id);
    return this.#write(() =>
      this.client.PATCH('/v1/bookings/{booking_id}', {
        params: { path: { booking_id: id }, header: ifMatch(known) },
        body: patch,
      }),
    );
  }

  /**
   * A drag or a resize. The times that moved go to the nearest time of the type's grid in the workspace's zone (spec
   * §10.4); a time shown where it was keeps its exact value, even the second of a repeated hour. A drag of one row
   * of a booking swaps only that resource; the others keep their amounts.
   */
  async move(id: string, change: MoveChange): Promise<EditResult> {
    const patch: BookingPatch = {};
    const { start, end } = this.#movedTimes(this.#bookings.get(id), change);
    if (start) patch.start = start.toISOString();
    if (end) patch.end = end.toISOString();
    const { fromResourceId: from, toResourceId: to } = change;
    if (from && to && from !== to) {
      const known = this.#bookings.get(id);
      if (!known) return failure(localProblem('not_found', 404));
      if (known.resources.some((allocation) => allocation.resource_id === to)) {
        return failure(localProblem('booking.duplicate_resource'));
      }
      patch.resources = known.resources.map((allocation) => ({
        resource_id: allocation.resource_id === from ? to : allocation.resource_id,
        amount: allocation.amount ?? null,
      }));
    }
    return this.update(id, patch);
  }

  #movedTimes(known: Booking | undefined, change: MoveChange): { start?: Date; end?: Date } {
    if (!known) {
      const start = change.start && this.fromDisplay(change.start);
      const end = change.end && this.fromDisplay(change.end);
      return { ...(start && { start }), ...(end && { end }) };
    }
    const shown = (iso: string) => this.toDisplay(new Date(iso));
    const times = this.timesToSend(
      known.booking_type_id,
      change.start ?? shown(known.start),
      change.end ?? shown(known.end),
      known,
    );
    return { ...(change.start && { start: times.start }), ...(change.end && { end: times.end }) };
  }

  /**
   * The UTC times to send for an edit that shows a booking of type `typeId` from `start` to `end` (display wall
   * clock), from a drag or from the editor. A time shown where `known` has it keeps its exact value; every other time
   * goes to the nearest time of the type's grid in the workspace's zone (spec §10.4): both, for a new booking or one
   * that changes type.
   */
  timesToSend(typeId: string, start: Date, end: Date, known?: Booking): { start: Date; end: Date } {
    const from = this.#utc(start, known?.start);
    const to = this.#utc(end, known?.end);
    const type = this.#types.get(typeId);
    const zone = this.#workspaceZone;
    if (!type || zone === undefined) return { start: from, end: to };
    const retyped = known === undefined || known.booking_type_id !== typeId;
    const moved = {
      start: retyped || from.getTime() !== Date.parse(known.start),
      end: retyped || to.getTime() !== Date.parse(known.end),
    };
    return alignEdit(from, to, moved, gridOf(type), zone);
  }

  /** A shown time as UTC: `knownIso` itself when it's shown there, so an endpoint nobody moved never changes. */
  #utc(shown: Date, knownIso: string | undefined): Date {
    if (knownIso !== undefined) {
      const known = new Date(knownIso);
      if (this.toDisplay(known).getTime() === shown.getTime()) return known;
    }
    return this.fromDisplay(shown);
  }

  async remove(id: string): Promise<RemoveResult> {
    let answer: Answer<unknown>;
    try {
      answer = await this.client.DELETE('/v1/bookings/{booking_id}', {
        params: { path: { booking_id: id }, header: ifMatch(this.#bookings.get(id)) },
      });
    } catch (error) {
      return failure(networkProblem(error));
    }
    if (!answer.response.ok) return failure(problemFromResponse(answer.response, answer.error));
    this.#bookings.delete(id);
    return { ok: true, id };
  }

  /** `requested` → `confirmed` (M2 spec §5.2); the comment goes into the booking's history. */
  approve(id: string, comment?: string): Promise<StatusResult> {
    return this.#act('approve', id, comment);
  }

  /** `requested` → `declined`: the booking stops counting and leaves the timeline. */
  decline(id: string, comment?: string): Promise<StatusResult> {
    return this.#act('decline', id, comment);
  }

  /** `requested` or `confirmed` → `cancelled`: the booking stops counting and leaves the timeline. */
  cancel(id: string, comment?: string): Promise<StatusResult> {
    return this.#act('cancel', id, comment);
  }

  /**
   * Sends `If-Match` with the version it knows, and a body only with a comment (trimmed; one of only spaces is none).
   * Remembers a booking that's still shown and forgets one that isn't.
   */
  async #act(action: StatusAction, id: string, comment?: string): Promise<StatusResult> {
    const text = comment?.trim() ?? '';
    const init = {
      params: { path: { booking_id: id }, header: ifMatch(this.#bookings.get(id)) },
      ...(text === '' ? {} : { body: { comment: text } }),
    };
    const send = {
      approve: () => this.client.POST('/v1/bookings/{booking_id}/approve', init),
      decline: () => this.client.POST('/v1/bookings/{booking_id}/decline', init),
      cancel: () => this.client.POST('/v1/bookings/{booking_id}/cancel', init),
    }[action];
    let answer: Answer<Booking>;
    try {
      answer = await send();
    } catch (error) {
      return failure(networkProblem(error));
    }
    if (!answer.data) return failure(problemFromResponse(answer.response, answer.error));
    const booking = answer.data;
    const shown = isShown(booking.status);
    if (shown) this.#bookings.set(booking.id, booking);
    else this.#bookings.delete(booking.id);
    return { ok: true, booking, shown };
  }

  async #write(send: () => Promise<Answer<BookingWrite>>): Promise<EditResult> {
    let answer: Answer<BookingWrite>;
    try {
      answer = await send();
    } catch (error) {
      return failure(networkProblem(error));
    }
    if (!answer.data) return failure(problemFromResponse(answer.response, answer.error));
    const { warnings = [], ...booking } = answer.data;
    this.#bookings.set(booking.id, booking);
    return { ok: true, booking: answer.data, warnings };
  }
}
