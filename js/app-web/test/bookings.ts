/** Bookings, series and the names around them, as the library answers them. */
export const WORKSPACE = {
  id: 'w-1',
  name: 'Team',
  time_zone: 'Europe/Berlin',
  description: null,
  metadata: {},
  external_id: null,
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
};

export const VACATION = {
  id: 't-1',
  workspace_id: 'w-1',
  name: 'Vacation',
  color: '#2e7d32',
  field_defs: [{ key: 'reason', label: 'Reason', type: 'text' }],
  approval: 'required',
};

export const ROOM = { id: 'r-1', name: 'Alice', resource_type_id: 'rt-1', capacity: 1 };

export function booking(overrides: Record<string, unknown> = {}) {
  return {
    id: 'b-1',
    workspace_id: 'w-1',
    booking_type_id: 't-1',
    start: '2026-12-21T08:00:00Z',
    end: '2026-12-21T16:00:00Z',
    resources: [{ resource_id: 'r-1', amount: 1 }],
    fields: { reason: 'Family' },
    description: null,
    metadata: {},
    external_id: null,
    created_by: 'u-bob',
    booked_for: 'u-bob',
    status: 'requested',
    version: 3,
    created_at: '2026-12-01T00:00:00Z',
    updated_at: '2026-12-01T00:00:00Z',
    series_id: null,
    recurrence_id: null,
    ...overrides,
  };
}

export function series(overrides: Record<string, unknown> = {}) {
  return {
    id: 's-1',
    workspace_id: 'w-1',
    booking_type_id: 't-1',
    rule: 'FREQ=WEEKLY;COUNT=4;BYDAY=MO',
    time_zone: 'Europe/Berlin',
    start: '2026-12-14T08:00:00Z',
    end: '2026-12-14T09:00:00Z',
    resources: [{ resource_id: 'r-1', amount: 1 }],
    fields: {},
    description: null,
    metadata: {},
    external_id: null,
    created_by: 'u-carol',
    booked_for: 'u-carol',
    excluded: [],
    version: 2,
    created_at: '2026-12-01T00:00:00Z',
    updated_at: '2026-12-01T00:00:00Z',
    allowed: null,
    ...overrides,
  };
}

export const page = <T>(items: T[], next_cursor: string | null = null, extra: Record<string, unknown> = {}) => ({
  items,
  next_cursor,
  ...extra,
});
