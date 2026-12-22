import type { BlockedPeriod, Booking, Problem, ResourceType, Series, Timeline } from '../src/api/types';

export const WS = '0193a0a0-0000-7000-8000-000000000001';
export const TYPE = '0193a0a0-0000-7000-8000-0000000000b1';
export const GROUP = '0193a0a0-0000-7000-8000-0000000000a1';
export const R1 = '0193a0a0-0000-7000-8000-0000000000c1';
export const R2 = '0193a0a0-0000-7000-8000-0000000000c2';
export const R3 = '0193a0a0-0000-7000-8000-0000000000c3';
export const R4 = '0193a0a0-0000-7000-8000-0000000000c4';
export const B1 = '0193a0a0-0000-7000-8000-0000000000d1';
export const DEVICE = '0193a0a0-0000-7000-8000-0000000000e1';
const STAMP = '2026-12-01T00:00:00Z';

export function booking(overrides: Partial<Booking> = {}): Booking {
  return {
    id: B1,
    workspace_id: WS,
    booking_type_id: TYPE,
    start: '2026-12-14T09:00:00Z',
    end: '2026-12-14T11:00:00Z',
    resources: [
      { resource_id: R1, amount: null },
      { resource_id: R2, amount: 50 },
    ],
    fields: {},
    description: 'Calibration',
    metadata: {},
    external_id: null,
    status: 'confirmed',
    created_by: 'alice',
    booked_for: 'alice',
    version: 3,
    created_at: STAMP,
    updated_at: STAMP,
    series_id: null,
    recurrence_id: null,
    ...overrides,
  };
}

export const S1 = '0193a0a0-0000-7000-8000-0000000000f1';

/** Weekly on Tuesdays, 4 times, from Tuesday 2027-05-04 09:00 Berlin. */
export function series(overrides: Partial<Series> = {}): Series {
  const {
    id: _id,
    status: _status,
    series_id: _s,
    recurrence_id: _r,
    ...template
  } = booking({
    start: '2027-05-04T07:00:00Z',
    end: '2027-05-04T09:00:00Z',
  });
  return {
    ...template,
    id: S1,
    rule: 'FREQ=WEEKLY;COUNT=4;BYDAY=TU',
    time_zone: 'Europe/Berlin',
    excluded: [],
    ...overrides,
  };
}

function resource(id: string, name: string) {
  return {
    id,
    resource_type_id: DEVICE,
    name,
    capacity: 100,
    fields: {},
    calendar_id: null,
    user_id: null,
    description: null,
    metadata: {},
    external_id: null,
    created_at: STAMP,
    updated_at: STAMP,
  };
}

export function resourceType(id: string, calendarId: string | null = null): ResourceType {
  return {
    id,
    name: 'Device',
    capacity_unit: '%',
    capacity_unit_texts: {},
    default_capacity: 100,
    field_defs: [],
    calendar_id: calendarId,
    people: false,
    description: null,
    metadata: {},
    external_id: null,
    created_at: STAMP,
    updated_at: STAMP,
  };
}

export function blockedPeriod(overrides: Partial<BlockedPeriod> = {}): BlockedPeriod {
  return {
    id: '0193a0a0-0000-7000-8000-0000000000f1',
    workspace_id: WS,
    name: 'Closing',
    start: '2026-12-20T23:00:00Z',
    end: '2026-12-22T23:00:00Z',
    booking_type_ids: [],
    node_ids: [],
    on_violation: 'reject',
    description: null,
    metadata: {},
    external_id: null,
    created_at: STAMP,
    updated_at: STAMP,
    ...overrides,
  };
}

function node(id: string, parent: string | null, position: number, resourceId: string | null, label: string | null) {
  return { id, workspace_id: WS, parent_id: parent, resource_id: resourceId, label, position };
}

/** Imaging (group) → [Microscope 2, Microscope 1]; Ana (resource) → [Ben]. */
export function timeline(): Timeline {
  return {
    workspace: {
      id: WS,
      name: 'Lab',
      time_zone: 'UTC',
      description: null,
      metadata: {},
      external_id: null,
      created_at: STAMP,
      updated_at: STAMP,
    },
    user: { id: 'alice', display_name: 'Alice' },
    nodes: [
      node('n-r1', GROUP, 1, R1, null),
      node(GROUP, null, 0, null, 'Imaging'),
      node('n-r3', null, 1, R3, null),
      node('n-r2', GROUP, 0, R2, null),
      node('n-r4', 'n-r3', 0, R4, null),
    ],
    resources: [resource(R1, 'Microscope 1'), resource(R2, 'Microscope 2'), resource(R3, 'Ana'), resource(R4, 'Ben')],
    resource_types: [],
    booking_types: [
      {
        id: TYPE,
        workspace_id: WS,
        name: 'Instrument time',
        color: '#ff0000',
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
        created_at: STAMP,
        updated_at: STAMP,
      },
    ],
    bookings: [booking()],
    private_bookings: [],
    others: [],
    other_booking_types: [],
    other_workspaces: [],
    busy: [{ resource_id: R3, start: '2026-12-14T08:00:00Z', end: '2026-12-14T12:00:00Z', load: 50 }],
    non_working: [],
    blocked_periods: [],
    actions: ['book', 'admin'],
    allowed: { [B1]: ['update', 'delete', 'cancel'] },
    series_allowed: {},
    users: [],
    last_seq: 0,
  };
}

export function problem(status: number, code: string, extra: Partial<Problem> = {}): Problem {
  return { status, title: 'Error', code, detail: `${code} (detail)`, params: {}, ...extra };
}

export function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  const type = status >= 400 ? 'application/problem+json' : 'application/json';
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': type, ...headers } });
}

/** A fetch double: records every request and answers with `handler`. */
export function fakeFetch(handler: (request: Request) => Response | Promise<Response>) {
  const requests: Request[] = [];
  const fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const request = input instanceof Request ? input : new Request(input, init);
    requests.push(request.clone());
    return handler(request);
  };
  return { fetch: fetch as typeof globalThis.fetch, requests };
}
