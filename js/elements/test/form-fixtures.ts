/**
 * A workspace read for the form's tests: a lab type on a 30-minute grid, a leave type in days that needs approval and
 * has a private field, two devices and two people in a tree, in Berlin.
 */
import {
  type Booking,
  type BookingType,
  createApiClient,
  type Series,
  type SeriesWrite,
  type Timeline,
  TimelineController,
} from '@open-scheduler/core';

export const WS = 'ws-1';
export const LAB = 'type-lab';
export const LEAVE = 'type-leave';
export const SCOPE = 'r-scope';
export const LASER = 'r-laser';
export const ANA = 'r-ana';
export const BEN = 'r-ben';
export const B1 = 'b-1';
const T = '2026-12-01T00:00:00Z';
export const API_BASE = 'https://scheduler.example/api';

function type(id: string, name: string, extra: Partial<BookingType>): BookingType {
  return {
    id,
    workspace_id: WS,
    name,
    color: '#336699',
    field_defs: [],
    blocks: 'shared',
    default_amount: null,
    on_conflict: 'reject',
    granularity: 'any',
    minute_step: 1,
    rules: [],
    approval: 'none',
    privacy: 'public',
    private_label: '',
    description: null,
    metadata: {},
    external_id: null,
    created_at: T,
    updated_at: T,
    ...extra,
  };
}

function resource(id: string, name: string, capacity: number, userId: string | null = null) {
  return {
    id,
    resource_type_id: userId ? 'person' : 'device',
    name,
    capacity,
    fields: {},
    calendar_id: null,
    user_id: userId,
    description: null,
    metadata: {},
    external_id: null,
    created_at: T,
    updated_at: T,
  };
}

function node(id: string, parent: string | null, position: number, resourceId: string | null, label: string | null) {
  return { id, workspace_id: WS, parent_id: parent, resource_id: resourceId, label, position };
}

export function storedBooking(extra: Partial<Booking> = {}): Booking {
  return {
    id: B1,
    workspace_id: WS,
    booking_type_id: LAB,
    start: '2027-01-18T08:00:00Z', // 09:00 in Berlin
    end: '2027-01-18T09:47:00Z', // off the grid
    resources: [{ resource_id: SCOPE, amount: null }],
    fields: {},
    description: 'Calibration',
    metadata: {},
    external_id: null,
    status: 'confirmed',
    created_by: 'alice',
    booked_for: 'alice',
    version: 3,
    created_at: T,
    updated_at: T,
    series_id: null,
    recurrence_id: null,
    ...extra,
  };
}

export const S1 = 's-1';

/** Weekly on Mondays, 4 times, from Monday 2027-01-25 09:00 Berlin, on the microscope. */
export function storedSeries(extra: Partial<Series> = {}): Series {
  const {
    id: _id,
    status: _status,
    series_id: _s,
    recurrence_id: _r,
    ...template
  } = storedBooking({
    start: '2027-01-25T08:00:00Z',
    end: '2027-01-25T10:00:00Z',
  });
  return {
    ...template,
    id: S1,
    rule: 'FREQ=WEEKLY;COUNT=4;BYDAY=MO',
    time_zone: 'Europe/Berlin',
    excluded: [],
    ...extra,
  };
}

/** A series write's answer: the series and an occurrence for each start (UTC times, two hours long). */
export function seriesWrite(starts: readonly string[], extra: Partial<SeriesWrite> = {}): SeriesWrite {
  const series = storedSeries();
  const bookings = starts.map((start, index) => ({
    ...storedBooking({
      id: `${series.id}-b${index}`,
      start,
      end: new Date(new Date(start).getTime() + 2 * 3_600_000).toISOString(),
      series_id: series.id,
      recurrence_id: start,
    }),
    warnings: [],
  }));
  return { ...series, bookings, skipped: [], ...extra };
}

export function formRead(extra: Partial<Timeline> = {}): Timeline {
  return {
    workspace: {
      id: WS,
      name: 'Lab',
      time_zone: 'Europe/Berlin',
      description: null,
      metadata: {},
      external_id: null,
      created_at: T,
      updated_at: T,
    },
    user: { id: 'alice', display_name: 'Alice' },
    nodes: [
      node('g-devices', null, 0, null, 'Devices'),
      node('n-scope', 'g-devices', 0, SCOPE, null),
      node('n-laser', 'g-devices', 1, LASER, null),
      node('g-people', null, 1, null, 'People'),
      node('n-ana', 'g-people', 0, ANA, null),
      node('n-ben', 'g-people', 1, BEN, null),
    ],
    resources: [
      resource(SCOPE, 'Microscope', 1),
      resource(LASER, 'Laser', 100),
      resource(ANA, 'Ana', 100, 'ana'),
      resource(BEN, 'Ben', 100, 'ben'),
    ],
    resource_types: [],
    booking_types: [
      type(LAB, 'Instrument time', { granularity: 'minute', minute_step: 30 }),
      type(LEAVE, 'Leave', {
        granularity: 'day',
        approval: 'required',
        default_amount: 100,
        field_defs: [
          { key: 'reason', label: 'Reason', type: 'text', private: true, required: true },
          { key: 'note', label: 'Note', type: 'text' },
        ],
      }),
    ],
    bookings: [storedBooking()],
    private_bookings: [],
    others: [],
    other_booking_types: [],
    other_workspaces: [],
    busy: [],
    non_working: [],
    blocked_periods: [],
    actions: ['book'],
    allowed: { [B1]: ['update', 'delete', 'cancel'] },
    series_allowed: {},
    users: [],
    last_seq: 0,
    ...extra,
  };
}

export function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  const type = status >= 400 ? 'application/problem+json' : 'application/json';
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': type, ...headers } });
}

/** A controller over a fake server; `requests` holds a copy of every request. */
export function fakeController(
  serve: (request: Request) => Response | Promise<Response>,
  timeZone: string | null = null,
) {
  const requests: Request[] = [];
  const fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = input instanceof Request ? input : new Request(input, init);
    requests.push(request.clone());
    return serve(request);
  };
  const client = createApiClient({ baseUrl: API_BASE, fetch: fetch as typeof globalThis.fetch });
  return { controller: new TimelineController({ client, workspaceId: WS, timeZone }), requests };
}
