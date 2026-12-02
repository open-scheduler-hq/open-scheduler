/**
 * Loads a workspace's timeline and sends the edits a view makes, so the view can keep a change only once the server
 * has accepted it (the snap-back, spec §6.2). Every write of a known booking sends `If-Match` with its version.
 */
import type { ApiClient } from '../api/client';
import { localProblem, networkProblem, ProblemError, problemFromResponse } from '../api/problem';
import type {
  Booking,
  BookingInput,
  BookingPatch,
  BookingType,
  BookingWrite,
  Problem,
  Timeline,
  Warning,
} from '../api/types';
import { type BookingRows, bookingRows, type MappingOptions, type SchedulerData, toSchedulerData } from './mapping';

export interface Failure {
  ok: false;
  problem: Problem;
  /** The view is out of date (412, or the booking is gone): load it again. */
  reload: boolean;
}

export type EditResult = { ok: true; booking: BookingWrite; warnings: Warning[] } | Failure;
export type RemoveResult = { ok: true; id: string } | Failure;

/** A drag: new times, and/or one resource of the booking swapped for the row it was dropped on. */
export interface MoveChange {
  start?: Date;
  end?: Date;
  fromResourceId?: string;
  toResourceId?: string;
}

export interface TimelineControllerOptions {
  client: ApiClient;
  workspaceId: string;
  mapping?: MappingOptions;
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

function ifMatch(booking: Booking | undefined): { 'If-Match'?: string } {
  return booking ? { 'If-Match': `"${booking.version}"` } : {};
}

export class TimelineController {
  readonly client: ApiClient;
  readonly workspaceId: string;
  readonly #mapping: MappingOptions;
  #bookings = new Map<string, Booking>();
  #types = new Map<string, BookingType>();

  constructor(options: TimelineControllerOptions) {
    this.client = options.client;
    this.workspaceId = options.workspaceId;
    this.#mapping = options.mapping ?? {};
  }

  /** Loads `[from, to)`. Throws a `ProblemError` if the server or the network fails. */
  async load(from: Date, to: Date): Promise<SchedulerData> {
    let answer: Answer<Timeline>;
    try {
      answer = await this.client.GET('/v1/workspaces/{workspace_id}/timeline', {
        params: {
          path: { workspace_id: this.workspaceId },
          query: { from: from.toISOString(), to: to.toISOString() },
        },
      });
    } catch (error) {
      throw new ProblemError(networkProblem(error));
    }
    if (!answer.data) throw new ProblemError(problemFromResponse(answer.response, answer.error));
    const timeline = answer.data;
    this.#bookings = new Map(timeline.bookings.map((booking) => [booking.id, booking]));
    this.#types = new Map(timeline.booking_types.map((type) => [type.id, type]));
    return toSchedulerData(timeline, this.#mapping);
  }

  /** The workspace's booking types from the last load, in the server's order. */
  get bookingTypes(): readonly BookingType[] {
    return [...this.#types.values()];
  }

  /** The last version of a booking this controller has seen. */
  known(id: string): Booking | undefined {
    return this.#bookings.get(id);
  }

  /** The event and assignments of one booking, for updating the stores after an edit. */
  rowsFor(booking: Booking): BookingRows {
    return bookingRows(booking, this.#types.get(booking.booking_type_id));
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

  /** A drag of one row of a booking: only that resource is swapped; the others keep their amounts. */
  async move(id: string, change: MoveChange): Promise<EditResult> {
    const patch: BookingPatch = {};
    if (change.start) patch.start = change.start.toISOString();
    if (change.end) patch.end = change.end.toISOString();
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
