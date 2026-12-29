/**
 * Loads a workspace's timeline and sends the edits a view makes, so the view can keep a change only once the server
 * has accepted it (the snap-back, spec §6.2). Every write of a known booking sends `If-Match` with its version.
 *
 * The view sees times as the display zone's wall clock (M2 spec §10.2): `load` and `move` take such Dates, and the
 * data they give back holds them. `toDisplay` and `fromDisplay` convert for everything else, such as the editor.
 *
 * It keeps the view in step with the workspace's stream (M3 spec §6.6): `apply` turns a message's ops into what to put
 * in the stores and take out of them, as a load of the same window would show it.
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
  LiveOp,
  OtherBookingType,
  OtherWorkspace,
  PrivateBooking,
  Problem,
  Resource,
  Series,
  SeriesAction,
  SeriesInput,
  SeriesPatch,
  SeriesWrite,
  Timeline,
  User,
  Warning,
  Workspace,
} from '../api/types';
import { daysOfType } from '../form/times';
import type { DaysOf } from '../i18n';
import { alignEdit, gridOf } from '../time/grid';
import { displayZone, fromWallClock, isZone, movedByClock, wallClock } from '../time/zone';
import { type GroupBy, groupRows } from './grouping';
import {
  type BookingRows,
  bookingRows,
  isShown,
  type MappingOptions,
  otherRows,
  privateRows,
  type ResourceRow,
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
/** A series write: the series (the new one after a schedule change), its occurrences and those it skipped. */
export type SeriesResult = { ok: true; series: SeriesWrite } | Failure;
export type SeriesReadResult = { ok: true; series: Series } | Failure;
export type StatusAction = 'approve' | 'decline' | 'cancel';

/** A handover (M8 spec §5.1): checking a booking out, and returning it. */
export type HandoverAction = 'check_out' | 'return';

/** What a check-out may say: a comment, and when it happened (now by default; never ahead). */
export interface HandoverBody {
  readonly comment?: string;
  readonly at?: Date;
}

/** What a return may say besides: `release`, to end the booking at the return when that's before its end. */
export interface ReturnBody extends HandoverBody {
  readonly release?: boolean;
}

/**
 * How to send a create or an update. `dryRun`: run every check and save nothing (M2 spec §8.5); the answer adds
 * `usage`, and the controller remembers nothing of it. `signal`: cancels the request, e.g. when a newer check starts.
 */
export interface WriteOptions {
  dryRun?: boolean;
  signal?: AbortSignal;
  /**
   * An update's If-Match: the version the edit was made on, e.g. the one a form showed. Without it, the last version
   * the controller has seen, which the live stream may have moved past what the user saw.
   */
  version?: number;
}
/**
 * A status change's or a delete's If-Match: the version the user saw, e.g. in a form. Without it, the last version the
 * controller has seen.
 */
export interface VersionOption {
  version?: number;
}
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

/** What a change from the stream does to the stores (M3 spec §6.6): one entry per bar at most, for its last change. */
export interface LiveChange {
  /** Rows to put in the stores: each replaces the event with its id, and all that event's assignments. */
  put: BookingRows[];
  /** Events to take out of the stores, with their assignments. */
  remove: string[];
  /** The server's reasons to load the timeline again, such as `busy`; none: no need. */
  reload: string[];
}

export interface LoadOptions {
  /** The language of holiday names, such as `de` (spec §10.1). Left out: the server's default, English. */
  locale?: string;
  /** The rows' grouping (M5 spec §9): `tree` (the default), `none` or a resource field's key. */
  groupBy?: GroupBy;
  /** The name of the group of resources without a value, e.g. a translated "No Department". */
  noValue?: (label: string) => string;
}

function grouping(options: LoadOptions): Pick<MappingOptions, 'groupBy' | 'noValue'> {
  return {
    ...(options.groupBy === undefined ? {} : { groupBy: options.groupBy }),
    ...(options.noValue === undefined ? {} : { noValue: options.noValue }),
  };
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
 * What the user may do with a booking they made, until a load asks the server: what the ready-made permission model
 * gives its maker (M3 spec §3.3), who is involved, so may see its private fields (`view_private`, listed only where its
 * type has some, as the server does) unless `sees` says the host hides them (`seesPrivate`). Approving it needs more,
 * so it waits for that load.
 */
/** What the user may do with a series they made, until a load asks the server (as `makerAllowed` for a booking). */
export function seriesMakerAllowed(): SeriesAction[] {
  return ['update', 'delete', 'cancel'];
}

export function makerAllowed(type: Pick<BookingType, 'field_defs'> | undefined, sees = true): BookingAction[] {
  const made: BookingAction[] = ['update', 'delete', 'cancel'];
  const hasPrivate = (type?.field_defs ?? []).some((def) => def.private === true);
  return hasPrivate && sees ? [...made, 'view_private'] : made;
}

/**
 * Whether the maker of a booking sees its private fields, from the write's answer: every answer leaves out the private
 * values its user may not see (M3 spec §4.6), so a value `sent` that `answered` lacks means the host hides them.
 */
export function seesPrivate(
  type: Pick<BookingType, 'field_defs'> | undefined,
  sent: Readonly<Record<string, unknown>> | undefined,
  answered: Readonly<Record<string, unknown>> | undefined,
): boolean {
  return (type?.field_defs ?? [])
    .filter((def) => def.private === true)
    .every((def) => sent?.[def.key] === undefined || sent[def.key] === null || Object.hasOwn(answered ?? {}, def.key));
}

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

function ifMatch(version: number | undefined): { 'If-Match'?: string } {
  return version === undefined ? {} : { 'If-Match': `"${version}"` };
}

/** Another workspace's booking on the timeline, with its type and workspace. */
interface OtherShown {
  booking: Booking;
  type: OtherBookingType | undefined;
  workspace: OtherWorkspace | undefined;
}

/** A change being put together: the last op about a bar decides what happens to it. */
class Changes {
  readonly #put = new Map<string, BookingRows>();
  readonly #remove = new Set<string>();
  readonly reload: string[] = [];

  put(rows: BookingRows): void {
    this.#remove.delete(rows.event.id);
    this.#put.set(rows.event.id, rows);
  }

  remove(id: string): void {
    this.#put.delete(id);
    this.#remove.add(id);
  }

  get change(): LiveChange {
    return { put: [...this.#put.values()], remove: [...this.#remove], reload: [...this.reload] };
  }
}

function uniqueById<T extends { id: string }>(items: readonly T[]): T[] {
  return [...new Map(items.map((item) => [item.id, item])).values()];
}

export class TimelineController {
  readonly client: ApiClient;
  readonly workspaceId: string;
  readonly #mapping: Omit<MappingOptions, 'zone'>;
  readonly #timeZone: string | null;
  #workspaceZone: string | undefined;
  #workspace: Workspace | undefined;
  /** The last load's read, as the server gave it. */
  #read: Timeline | undefined;
  #bookings = new Map<string, Booking>();
  #types = new Map<string, BookingType>();
  #allowed = new Map<string, readonly BookingAction[]>();
  /** What the user may do with each series: the last load's `series_allowed`, and what writes since gave. */
  #seriesAllowed = new Map<string, readonly SeriesAction[]>();
  #privates = new Map<string, PrivateBooking>();
  #others = new Map<string, OtherShown>();
  /** The names of people the reads gave (M5 spec §12.5), by id: the last load's, and the lists' since. */
  #users = new Map<string, User>();
  /** The resources of the workspace's tree, from the last load. */
  #tree = new Map<string, Resource>();
  /** The UTC window of the last load, in milliseconds; after `takeList`, all of time. */
  #loaded: readonly [number, number] | undefined;
  /** The loaded timeline's `last_seq`, then the seq of each change applied. */
  #lastSeq: number | undefined;
  /**
   * Bookings the view let go of, with the last version that can't bring them back: the one that made them go, or, for
   * a booking that only left the window, the one before it, since that same version shows where no window bounds the
   * view (`takeList`).
   */
  readonly #gone = new Map<string, number>();
  /** The bookings the view holds (`hold`): how many holds each has, and the changes waiting for the last release. */
  readonly #held = new Map<string, { holds: number; ops: LiveOp[] }>();
  /** The changes that come while loads run, one list per load. */
  readonly #during = new Set<Array<[number, readonly LiveOp[]]>>();
  #loads = 0;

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

  /** The workspace as the last load gave it; undefined before the first. */
  get workspace(): Workspace | undefined {
    return this.#workspace;
  }

  /**
   * The last load's read with the changes since (live ones and this controller's writes): the types, the tree, the
   * user and what they may do, for a form opened from the view (M5 spec §6). Undefined before the first load.
   */
  get timeline(): Timeline | undefined {
    return this.#read && this.#merged(this.#read);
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
   *
   * The changes `apply` takes while it runs and that the timeline doesn't hold yet (after its `last_seq`) are in the
   * data it gives back. When loads overlap, the last one started is the one the controller keeps.
   */
  async load(from: Date, to: Date, options: LoadOptions = {}): Promise<SchedulerData> {
    let answer: Answer<Timeline>;
    const [start, end] = this.#span(from, to);
    const query = { from: start.toISOString(), to: end.toISOString() };
    const token = ++this.#loads;
    const during: Array<[number, readonly LiveOp[]]> = [];
    this.#during.add(during);
    try {
      answer = await this.client.GET('/v1/workspaces/{workspace_id}/timeline', {
        params: {
          path: { workspace_id: this.workspaceId },
          query: options.locale ? { ...query, locale: options.locale } : query,
        },
      });
    } catch (error) {
      throw new ProblemError(networkProblem(error));
    } finally {
      this.#during.delete(during);
    }
    if (!answer.data) throw new ProblemError(problemFromResponse(answer.response, answer.error));
    const timeline = answer.data;
    if (token !== this.#loads) {
      return toSchedulerData(timeline, {
        ...this.#mapping,
        ...grouping(options),
        zone: this.zone ?? timeline.workspace.time_zone,
      });
    }
    this.#take(timeline, start, end);
    for (const [seq, ops] of during) {
      if (seq <= (this.#lastSeq ?? seq)) continue;
      this.#lastSeq = seq;
      const changes = new Changes();
      for (const op of ops) this.#applyOp(op, changes, true);
    }
    return toSchedulerData(this.#merged(timeline), { ...this.#mapping, ...grouping(options), zone: this.#shownZone() });
  }

  /** The load on its way no longer matters, since the view is back at what it has: the controller keeps that too. */
  dropLoad(): void {
    this.#loads++;
  }

  /** The rows of the last read for another grouping, without asking the server again; undefined before a read. */
  rows(groupBy: GroupBy, noValue: (label: string) => string): ResourceRow[] | undefined {
    const read = this.timeline;
    return read && groupRows(read, groupBy, noValue);
  }

  /** What a load holds, as the state live changes apply to. */
  #take(timeline: Timeline, start: Date, end: Date): void {
    this.#bookings = new Map(timeline.bookings.map((booking) => [booking.id, booking]));
    this.#types = new Map(timeline.booking_types.map((type) => [type.id, type]));
    this.#allowed = new Map(timeline.bookings.map((booking) => [booking.id, timeline.allowed[booking.id] ?? []]));
    this.#seriesAllowed = new Map(Object.entries(timeline.series_allowed ?? {}));
    this.#workspace = timeline.workspace;
    this.#workspaceZone = timeline.workspace.time_zone;
    this.#read = timeline;
    this.#privates = new Map(timeline.private_bookings.map((block) => [block.id, block]));
    const types = new Map(timeline.other_booking_types.map((type) => [type.id, type]));
    const workspaces = new Map(timeline.other_workspaces.map((workspace) => [workspace.id, workspace]));
    this.#others = new Map(
      timeline.others.map((booking) => [
        booking.id,
        { booking, type: types.get(booking.booking_type_id), workspace: workspaces.get(booking.workspace_id) },
      ]),
    );
    this.#tree = new Map(timeline.resources.map((resource) => [resource.id, resource]));
    this.#users = new Map((timeline.users ?? []).map((user) => [user.id, user]));
    this.#loaded = [start.getTime(), end.getTime()];
    this.#lastSeq = timeline.last_seq;
    for (const id of this.#bookings.keys()) this.#gone.delete(id);
  }

  /**
   * Takes a list of bookings as the view's (M5 spec §12.1, the approvals inbox): they replace the last load's, with
   * what the user may do with each and the names of their people, and no window bounds them: live changes at any date
   * apply. The load before it still gives the types, the tree, the user and the stream's start. A later version this
   * controller saw while the list was read stays, and a booking that went meanwhile stays gone.
   */
  takeList(list: {
    bookings: readonly Booking[];
    allowed: Record<string, BookingAction[]>;
    users: readonly User[];
  }): void {
    const bookings = new Map<string, Booking>();
    const allowed = new Map<string, readonly BookingAction[]>();
    for (const listed of list.bookings) {
      const known = this.#bookings.get(listed.id);
      if (!known && (this.#gone.get(listed.id) ?? 0) >= listed.version) continue;
      const newer = known !== undefined && known.version > listed.version;
      bookings.set(listed.id, newer ? known : listed);
      allowed.set(listed.id, newer ? this.#allowedFor(known) : (list.allowed[listed.id] ?? []));
      this.#gone.delete(listed.id);
    }
    this.#bookings = bookings;
    this.#allowed = allowed;
    this.#privates = new Map();
    this.#others = new Map();
    for (const user of list.users) this.#users.set(user.id, user);
    this.#loaded = [Number.NEGATIVE_INFINITY, Number.POSITIVE_INFINITY];
  }

  /** The names of people the reads gave (M5 spec §12.5). */
  get users(): readonly User[] {
    return [...this.#users.values()];
  }

  /** A person's name, as the reads gave it; else their id (a library id shows as it is); null is nobody (""). */
  nameOf(id: string | null): string {
    if (id === null) return '';
    const name = this.#users.get(id)?.display_name ?? '';
    return name === '' ? id : name;
  }

  /** The loaded timeline with the changes applied since. */
  #merged(timeline: Timeline): Timeline {
    const others = [...this.#others.values()];
    return {
      ...timeline,
      users: this.users as User[],
      bookings: [...this.#bookings.values()],
      // A booking made since the load has no entry yet: its maker's, as `rowsFor` gives it.
      allowed: Object.fromEntries(
        [...this.#bookings.values()].map((booking) => [booking.id, [...this.#allowedFor(booking)]]),
      ),
      private_bookings: [...this.#privates.values()],
      others: others.map(({ booking }) => booking),
      other_booking_types: uniqueById([
        ...timeline.other_booking_types,
        ...others.flatMap(({ type }) => (type ? [type] : [])),
      ]),
      other_workspaces: uniqueById([
        ...timeline.other_workspaces,
        ...others.flatMap(({ workspace }) => (workspace ? [workspace] : [])),
      ]),
    };
  }

  /** The zone rows show times in: the display zone, else the workspace's. */
  #shownZone(): string {
    return this.zone ?? this.#workspaceZone ?? 'UTC';
  }

  /** The seq the stream goes on after: the loaded timeline's `last_seq`, or the last change applied since. */
  get lastSeq(): number | undefined {
    return this.#lastSeq;
  }

  /**
   * Applies one message of the workspace's stream (M3 spec §6.6), the ops of the event `seq`, and returns what to do
   * to the stores. It skips what the loaded timeline holds already (`seq` up to its `last_seq`, or applied before),
   * keeps a later version of a booking it holds, leaves out what's outside the loaded window, and keeps the changes to
   * a held booking for `release`.
   */
  apply(seq: number, ops: readonly LiveOp[]): LiveChange {
    for (const during of this.#during) during.push([seq, ops]);
    const changes = new Changes();
    if (this.#lastSeq === undefined || seq <= this.#lastSeq) return changes.change;
    this.#lastSeq = seq;
    for (const op of ops) this.#applyOp(op, changes);
    return changes.change;
  }

  /**
   * Keeps a booking as the view shows it, e.g. while the user drags it and while the drop is saved: its changes wait
   * until each `hold` has its `release`.
   */
  hold(id: string): void {
    const held = this.#held.get(id);
    if (held) held.holds += 1;
    else this.#held.set(id, { holds: 1, ops: [] });
  }

  /** Releases one hold of a booking; the last returns what changed meanwhile. */
  release(id: string): LiveChange {
    const changes = new Changes();
    const held = this.#held.get(id);
    if (!held) return changes.change;
    held.holds -= 1;
    if (held.holds > 0) return changes.change;
    this.#held.delete(id);
    for (const op of held.ops) this.#applyOp(op, changes);
    return changes.change;
  }

  /**
   * Why the server would refuse an edit of a held booking now: somebody else changed it since, or it left the view
   * (cancelled, declined or deleted: the stream doesn't say which), and that waits for its release. Undefined while the
   * view shows its latest version.
   */
  outdated(id: string): Failure | undefined {
    const known = this.#bookings.get(id);
    const ops = this.#held.get(id)?.ops ?? [];
    if (!known || ops.length === 0) return undefined;
    // Released, the booking shows as it is now, so nothing has to be loaded.
    if (ops.at(-1)?.op === 'booking_removed') {
      return { ok: false, problem: localProblem('booking.gone', 404), reload: false };
    }
    const newer = ops.some((op) => op.op === 'booking' && op.booking.version > known.version);
    return newer ? { ok: false, problem: localProblem('booking.stale', 412), reload: false } : undefined;
  }

  /** `again`: ops a load takes up after it applied them already, whose held bookings keep them already. */
  #applyOp(op: LiveOp, changes: Changes, again = false): void {
    switch (op.op) {
      case 'booking':
      case 'booking_removed': {
        const id = op.op === 'booking' ? op.booking.id : op.id;
        // Its people may be new to the view. A name the read gave stays: the stream may have looked its own up before.
        for (const user of (op.op === 'booking' && op.users) || []) {
          if (!this.#users.has(user.id)) this.#users.set(user.id, user);
        }
        const held = this.#held.get(id);
        if (held) {
          if (!again) held.ops.push(op);
        } else if (op.op === 'booking') {
          this.#putBooking(op.booking, op.allowed, changes);
        } else {
          this.#forget(id, undefined, changes);
        }
        return;
      }
      case 'private':
        if (!this.#within(op.block.start, op.block.end)) {
          this.#dropPrivate(op.block.id, changes);
          return;
        }
        this.#privates.set(op.block.id, op.block);
        changes.put(privateRows(op.block, this.#mapping.privateName ?? '', this.#shownZone()));
        return;
      case 'private_removed':
        this.#dropPrivate(op.id, changes);
        return;
      case 'other': {
        const { booking, booking_type: type, workspace } = op;
        const known = this.#others.get(booking.id);
        if (known && known.booking.version > booking.version) return;
        if (!isShown(booking.status) || !this.#within(booking.start, booking.end)) {
          this.#dropOther(booking.id, changes);
          return;
        }
        this.#others.set(booking.id, { booking, type, workspace });
        changes.put(otherRows(booking, type, workspace, this.#tree, this.#shownZone()));
        return;
      }
      case 'other_removed':
        this.#dropOther(op.id, changes);
        return;
      case 'reload':
        changes.reload.push(op.reason);
        return;
    }
  }

  #putBooking(booking: Booking, allowed: readonly BookingAction[], changes: Changes): void {
    const known = this.#bookings.get(booking.id);
    if (known ? known.version > booking.version : (this.#gone.get(booking.id) ?? 0) >= booking.version) return;
    if (!isShown(booking.status)) {
      this.#forget(booking.id, booking.version, changes);
      return;
    }
    if (!this.#within(booking.start, booking.end) && !this.#lateBefore(booking)) {
      this.#forget(booking.id, booking.version - 1, changes);
      return;
    }
    this.#gone.delete(booking.id);
    this.#bookings.set(booking.id, booking);
    this.#allowed.set(booking.id, [...allowed]);
    changes.put(this.rowsFor(booking));
  }

  /** The view lets go of a booking; `version`: the one that made it go, when known. */
  #forget(id: string, version: number | undefined, changes: Changes): void {
    const known = this.#bookings.get(id);
    const last = Math.max(version ?? 0, known?.version ?? 0, this.#gone.get(id) ?? 0);
    if (last > 0) this.#gone.set(id, last);
    if (!known) return;
    this.#bookings.delete(id);
    this.#allowed.delete(id);
    changes.remove(id);
  }

  #dropPrivate(id: string, changes: Changes): void {
    if (this.#privates.delete(id)) changes.remove(id);
  }

  #dropOther(id: string, changes: Changes): void {
    if (this.#others.delete(id)) changes.remove(id);
  }

  /**
   * Whether `booking` is a loan still out that ended before the loaded window, which started in the past: the load
   * holds such a loan for its overdue tail, so a change to it keeps it too.
   */
  #lateBefore(booking: Booking): boolean {
    const loaded = this.#loaded;
    if (loaded === undefined || !booking.checked_out_at || booking.returned_at) return false;
    return Date.parse(booking.end) <= loaded[0] && loaded[0] < Date.now();
  }

  /** Whether `[start, end)` meets the loaded window. */
  #within(start: string, end: string): boolean {
    const loaded = this.#loaded;
    return loaded !== undefined && Date.parse(start) < loaded[1] && Date.parse(end) > loaded[0];
  }

  /** The UTC window for `[from, to)`, at most as long as the server allows. */
  #span(from: Date, to: Date): [Date, Date] {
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

  /** Whose days a booking of the type has: the workspace's; null for a type of times, or one it doesn't know. */
  daysOf(typeId: string): DaysOf | null {
    return daysOfType(this.#types.get(typeId)?.granularity, this.#workspaceZone);
  }

  /** Every booking of the workspace the controller knows now (the last load and the changes since). */
  knownBookings(): Booking[] {
    return [...this.#bookings.values()];
  }

  /** A resource of the workspace's tree, as the last load gave it. */
  resource(id: string): Resource | undefined {
    return this.#tree.get(id);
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
    return bookingRows(booking, this.#types.get(booking.booking_type_id), this.#allowedFor(booking), this.zone);
  }

  /** What the last load or live op said the user may do with `booking`; for one made since, what its maker may. */
  #allowedFor(booking: Booking): readonly BookingAction[] {
    return this.#allowed.get(booking.id) ?? makerAllowed(this.#types.get(booking.booking_type_id));
  }

  async create(input: BookingInput, options: WriteOptions = {}): Promise<EditResult> {
    if (hasDuplicate(input.resources.map((allocation) => allocation.resource_id))) {
      return failure(localProblem('booking.duplicate_resource'));
    }
    const { dryRun = false, signal } = options;
    const result = await this.#write(dryRun, () =>
      this.client.POST('/v1/bookings', {
        params: { query: dryRun ? { dry_run: true } : {} },
        body: input,
        ...(signal ? { signal } : {}),
      }),
    );
    if (result.ok && !dryRun) {
      const type = this.#types.get(result.booking.booking_type_id);
      this.#allowed.set(result.booking.id, makerAllowed(type, seesPrivate(type, input.fields, result.booking.fields)));
    }
    return result;
  }

  async update(id: string, patch: BookingPatch, options: WriteOptions = {}): Promise<EditResult> {
    if (patch.resources && hasDuplicate(patch.resources.map((allocation) => allocation.resource_id))) {
      return failure(localProblem('booking.duplicate_resource'));
    }
    const { dryRun = false, signal, version = this.#bookings.get(id)?.version } = options;
    return this.#write(dryRun, () =>
      this.client.PATCH('/v1/bookings/{booking_id}', {
        params: { path: { booking_id: id }, query: dryRun ? { dry_run: true } : {}, header: ifMatch(version) },
        body: patch,
        ...(signal ? { signal } : {}),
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

  /**
   * Where booking `id` ends when the whole of it is dragged to `start` (both display wall clock): moved as far as its
   * start by the workspace's clock, so 11:00 there stays 11:00 over a clock change too, whatever zone is shown. Bryntum
   * itself moves a bar by the milliseconds of the browser's own zone. Where that isn't after the start, the booking
   * keeps its length. Undefined for a booking that isn't loaded.
   */
  draggedEnd(id: string, start: Date): Date | undefined {
    const known = this.#bookings.get(id);
    const zone = this.#workspaceZone;
    if (!known || zone === undefined) return undefined;
    const from = Date.parse(known.start);
    const end = Date.parse(known.end);
    const to = this.#utc(start, known.start).getTime();
    const moved = movedByClock(end, from, to, zone);
    return this.toDisplay(new Date(moved > to ? moved : to + end - from));
  }

  /** The booking's times (UTC) once `move` has sent `change`; undefined for a booking that isn't loaded. */
  movedTimes(id: string, change: MoveChange): { start: Date; end: Date } | undefined {
    const known = this.#bookings.get(id);
    if (!known) return undefined;
    return { start: new Date(known.start), end: new Date(known.end), ...this.#movedTimes(known, change) };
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

  /** Deletes a booking; `version`: the one the user saw, e.g. in a form (else the last one this controller saw). */
  async remove(id: string, options: VersionOption = {}): Promise<RemoveResult> {
    let answer: Answer<unknown>;
    try {
      answer = await this.client.DELETE('/v1/bookings/{booking_id}', {
        params: { path: { booking_id: id }, header: ifMatch(options.version ?? this.#bookings.get(id)?.version) },
      });
    } catch (error) {
      return failure(networkProblem(error));
    }
    if (!answer.response.ok) return failure(problemFromResponse(answer.response, answer.error));
    this.#forget(id, undefined, new Changes());
    return { ok: true, id };
  }

  /** `requested` → `confirmed` (M2 spec §5.2); the comment goes into the booking's history. */
  approve(id: string, comment?: string, options: VersionOption = {}): Promise<StatusResult> {
    return this.#act('approve', id, comment, options.version);
  }

  /** `requested` → `declined`: the booking stops counting and leaves the timeline. */
  decline(id: string, comment?: string, options: VersionOption = {}): Promise<StatusResult> {
    return this.#act('decline', id, comment, options.version);
  }

  /** `requested` or `confirmed` → `cancelled`: the booking stops counting and leaves the timeline. */
  cancel(id: string, comment?: string, options: VersionOption = {}): Promise<StatusResult> {
    return this.#act('cancel', id, comment, options.version);
  }

  /**
   * Checks a booking out (M8 spec §5.1): `comment` into its history, `at` when it happened (now by default). The
   * answer replaces the booking the controller knows; it stays on the timeline.
   */
  checkOut(id: string, body: HandoverBody = {}, options: VersionOption = {}): Promise<StatusResult> {
    return this.#act('check_out', id, body.comment, options.version, body);
  }

  /** Returns a checked-out booking; `release` before its end ends it there, rounded up to its type's grid. */
  returnBooking(id: string, body: ReturnBody = {}, options: VersionOption = {}): Promise<StatusResult> {
    return this.#act('return', id, body.comment, options.version, body);
  }

  /**
   * Sends `If-Match` with `version`, else the version it knows, and a body only with a comment (trimmed; one of only
   * spaces is none) or, for a handover, its time and `release`. Remembers a booking that's still shown and forgets
   * one that isn't.
   */
  async #act(
    action: StatusAction | HandoverAction,
    id: string,
    comment?: string,
    version?: number,
    handover: ReturnBody = {},
  ): Promise<StatusResult> {
    const text = comment?.trim() ?? '';
    const extra = {
      ...(handover.at ? { at: handover.at.toISOString() } : {}),
      ...(handover.release ? { release: true } : {}),
    };
    const fields = { ...(text === '' ? {} : { comment: text }), ...extra };
    const init = {
      params: { path: { booking_id: id }, header: ifMatch(version ?? this.#bookings.get(id)?.version) },
      ...(Object.keys(fields).length === 0 ? {} : { body: fields }),
    };
    const send = {
      approve: () => this.client.POST('/v1/bookings/{booking_id}/approve', init),
      decline: () => this.client.POST('/v1/bookings/{booking_id}/decline', init),
      cancel: () => this.client.POST('/v1/bookings/{booking_id}/cancel', init),
      check_out: () => this.client.POST('/v1/bookings/{booking_id}/check-out', init),
      return: () => this.client.POST('/v1/bookings/{booking_id}/return', init),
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
    if (action === 'check_out' || action === 'return') {
      // Who checked it out may take it back, as the same permission allows both; a return ends the handover. Without
      // the live stream no reread brings this.
      const kept = this.#allowedFor(booking).filter((right) => right !== 'check_out' && right !== 'return');
      this.#allowed.set(booking.id, action === 'check_out' ? [...kept, 'return'] : kept);
    }
    if (shown) {
      this.#gone.delete(booking.id);
      this.#bookings.set(booking.id, booking);
    } else {
      this.#forget(booking.id, booking.version, new Changes());
    }
    return { ok: true, booking, shown };
  }

  /**
   * Creates a series (M2 spec §7.3), or checks one (`dryRun`). The controller keeps none of its occurrences: a view
   * reloads after a series write, which also brings what the write removed.
   */
  async createSeries(input: SeriesInput, options: WriteOptions = {}): Promise<SeriesResult> {
    const { dryRun = false, signal } = options;
    const result = await this.#seriesWrite(() =>
      this.client.POST('/v1/series', {
        params: { query: dryRun ? { dry_run: true } : {} },
        body: input,
        ...(signal ? { signal } : {}),
      }),
    );
    if (result.ok && !dryRun) this.#seriesAllowed.set(result.series.id, seriesMakerAllowed());
    return result;
  }

  /**
   * Changes a series (M2 spec §7.4) against `options.version`, the version the user saw; or checks the change. A
   * schedule change answers a new series, which keeps the old one's rights until the next load.
   */
  async updateSeries(id: string, patch: SeriesPatch, options: WriteOptions = {}): Promise<SeriesResult> {
    const { dryRun = false, signal, version } = options;
    const result = await this.#seriesWrite(() =>
      this.client.PATCH('/v1/series/{series_id}', {
        params: { path: { series_id: id }, query: dryRun ? { dry_run: true } : {}, header: ifMatch(version) },
        body: patch,
        ...(signal ? { signal } : {}),
      }),
    );
    if (result.ok && !dryRun && result.series.id !== id) {
      this.#seriesAllowed.set(result.series.id, this.seriesAllowed(id));
    }
    return result;
  }

  async getSeries(id: string): Promise<SeriesReadResult> {
    let answer: Answer<Series>;
    try {
      // With what the user may do with it: the view's read lists only the series it shows (M5 spec §7.1).
      answer = await this.client.GET('/v1/series/{series_id}', {
        params: { path: { series_id: id }, query: { include: 'allowed' } },
      });
    } catch (error) {
      return failure(networkProblem(error));
    }
    if (!answer.data) return failure(problemFromResponse(answer.response, answer.error));
    return { ok: true, series: answer.data };
  }

  /** Deletes a series' occurrences that haven't started, and the series (M2 spec §7.4). */
  async removeSeries(id: string, options: VersionOption = {}): Promise<RemoveResult> {
    let answer: Answer<unknown>;
    try {
      answer = await this.client.DELETE('/v1/series/{series_id}', {
        params: { path: { series_id: id }, header: ifMatch(options.version) },
      });
    } catch (error) {
      return failure(networkProblem(error));
    }
    if (!answer.response.ok) return failure(problemFromResponse(answer.response, answer.error));
    this.#seriesAllowed.delete(id);
    return { ok: true, id };
  }

  /** Approves every requested occurrence that hasn't started. */
  approveSeries(id: string, comment?: string, options: VersionOption = {}): Promise<SeriesResult> {
    return this.#actOnSeries('approve', id, comment, options.version);
  }

  /** Declines every requested occurrence that hasn't started. */
  declineSeries(id: string, comment?: string, options: VersionOption = {}): Promise<SeriesResult> {
    return this.#actOnSeries('decline', id, comment, options.version);
  }

  /** Cancels every requested or confirmed occurrence that hasn't started. */
  cancelSeries(id: string, comment?: string, options: VersionOption = {}): Promise<SeriesResult> {
    return this.#actOnSeries('cancel', id, comment, options.version);
  }

  /** What the user may do with a series: the last load's answer, else what a write since gave; else nothing. */
  seriesAllowed(id: string): readonly SeriesAction[] {
    return this.#seriesAllowed.get(id) ?? [];
  }

  async #actOnSeries(action: StatusAction, id: string, comment?: string, version?: number): Promise<SeriesResult> {
    const text = comment?.trim() ?? '';
    const init = {
      params: { path: { series_id: id }, header: ifMatch(version) },
      ...(text === '' ? {} : { body: { comment: text } }),
    };
    return this.#seriesWrite(
      {
        approve: () => this.client.POST('/v1/series/{series_id}/approve', init),
        decline: () => this.client.POST('/v1/series/{series_id}/decline', init),
        cancel: () => this.client.POST('/v1/series/{series_id}/cancel', init),
      }[action],
    );
  }

  async #seriesWrite(send: () => Promise<Answer<SeriesWrite>>): Promise<SeriesResult> {
    let answer: Answer<SeriesWrite>;
    try {
      answer = await send();
    } catch (error) {
      return failure(networkProblem(error));
    }
    if (!answer.data) return failure(problemFromResponse(answer.response, answer.error));
    return { ok: true, series: answer.data };
  }

  /** Sends a write; remembers what it saved (not what a dry run checked). */
  async #write(dryRun: boolean, send: () => Promise<Answer<BookingWrite>>): Promise<EditResult> {
    let answer: Answer<BookingWrite>;
    try {
      answer = await send();
    } catch (error) {
      return failure(networkProblem(error));
    }
    if (!answer.data) return failure(problemFromResponse(answer.response, answer.error));
    const { warnings = [], ...booking } = answer.data;
    if (dryRun) return { ok: true, booking: answer.data, warnings };
    this.#gone.delete(booking.id);
    this.#bookings.set(booking.id, booking);
    return { ok: true, booking: answer.data, warnings };
  }
}
