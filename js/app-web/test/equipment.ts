/**
 * Equipment & rooms' test data (M10 spec §6): its categories, sites and items, and an organization's answers for its
 * pages.
 */
import type { Schemas } from '@open-scheduler/core';
import type { ProductStateOut } from '../src/api/types';
import { instantOf, localOf } from '../src/products/times';
import { bookingTypeOut, page as onePage, pluginOut, resourceOut, resourceTypeOut, STAMPS } from './admin';
import { csvMessages, type Handler, json, productsMessages } from './fake-api';
import { apiFor, sessionOut } from './render';

export const EQUIPMENT_WORKSPACE = 'w-equipment';
export const EQUIPMENT_ZONE = 'Europe/Berlin';

type BookingTypeOut = Schemas['BookingTypeOut'];

/** The plugin's actions, as `can` names them. */
export const CATALOGUE = 'products.equipment_catalogue';
export const OUTAGE = 'products.equipment_outage';
export const QUALIFICATIONS = 'products.equipment_qualifications';
export const HANDOVER = 'products.equipment_handover';
/** The core's own action, which `can` has too. */
export const BOOK_OTHERS = 'workspace.book_others';

export const BORROWER = ['workspace.view', 'booking.book_own'];
/** A role of the organization's own: hands items over, without booking for others. */
export const HANDS_OVER = [...BORROWER, 'booking.handover'];
export const DESK = [...BORROWER, 'booking.book_any', 'booking.handover', 'products.equipment_out_of_service'];
export const ADMIN = [
  ...DESK,
  'workspace.admin',
  'booking.approve',
  'booking.self_approve',
  'booking.override_rules',
  'booking.view_private',
];

function categoryType(id: string, name: string, overrides: Partial<BookingTypeOut> = {}): BookingTypeOut {
  return bookingTypeOut({
    id,
    name,
    workspace_id: EQUIPMENT_WORKSPACE,
    blocks: 'shared',
    granularity: 'minute',
    approval_stages: [],
    archived: false,
    prototype: false,
    ...overrides,
  });
}

export const INSTRUMENTS = categoryType('bt-instrument', 'Instruments', {
  minute_step: 30,
  approval: 'required',
  handover: 'staff',
});
export const LOANS = categoryType('bt-loan', 'Loan items', { minute_step: 30, default_amount: 1, handover: 'staff' });
export const ROOMS = categoryType('bt-room', 'Meeting rooms', { minute_step: 15 });
export const MAINTENANCE = categoryType('bt-maintenance', 'Maintenance', { kind: 'maintenance', minute_step: 1 });
export const BOOKING_TYPES = [INSTRUMENTS, LOANS, ROOMS, MAINTENANCE];

export const RESOURCE_TYPES = [
  resourceTypeOut({ id: 'rt-instrument', name: 'Instruments' }),
  resourceTypeOut({ id: 'rt-loan', name: 'Loan items' }),
  resourceTypeOut({ id: 'rt-room', name: 'Meeting rooms' }),
  resourceTypeOut({ id: 'type-person', name: 'Person' }),
];

export const CATEGORIES: Schemas['ResourceTypeOut'][] = RESOURCE_TYPES.slice(0, 3);

export const EQUIPMENT_STATE = {
  workspace_id: EQUIPMENT_WORKSPACE,
  maintenance_type_id: MAINTENANCE.id,
  categories: [
    {
      resource_type_id: 'rt-instrument',
      booking_type_id: 'bt-instrument',
      preset: 'instrument' as const,
      qualification_required: true,
      own_hours: false,
    },
    {
      resource_type_id: 'rt-loan',
      booking_type_id: 'bt-loan',
      preset: 'loan' as const,
      qualification_required: false,
      own_hours: false,
    },
    {
      resource_type_id: 'rt-room',
      booking_type_id: 'bt-room',
      preset: 'room' as const,
      qualification_required: false,
      own_hours: true,
    },
  ],
  required_items: ['r-laptop'],
  can: [] as string[],
};

export const ITEMS = [
  resourceOut({ id: 'r-microscope', name: 'Microscope', resource_type_id: 'rt-instrument' }),
  resourceOut({ id: 'r-laptop', name: 'Laptop', resource_type_id: 'rt-loan', capacity: 5 }),
  resourceOut({ id: 'r-ada', name: 'Room Ada', resource_type_id: 'rt-room' }),
];

/** Two sites, the second listed first by position, with a lab under the first. */
export const NODES: Schemas['NodeOut'][] = [
  { id: 'n-north', workspace_id: EQUIPMENT_WORKSPACE, parent_id: null, resource_id: null, label: 'North', position: 1 },
  { id: 'n-main', workspace_id: EQUIPMENT_WORKSPACE, parent_id: null, resource_id: null, label: 'Main', position: 0 },
  { id: 'n-lab', workspace_id: EQUIPMENT_WORKSPACE, parent_id: 'n-main', resource_id: null, label: 'Lab', position: 0 },
  {
    id: 'n-microscope',
    workspace_id: EQUIPMENT_WORKSPACE,
    parent_id: 'n-lab',
    resource_id: 'r-microscope',
    label: null,
    position: 0,
  },
  {
    id: 'n-laptop',
    workspace_id: EQUIPMENT_WORKSPACE,
    parent_id: 'n-main',
    resource_id: 'r-laptop',
    label: null,
    position: 1,
  },
  { id: 'n-ada', workspace_id: EQUIPMENT_WORKSPACE, parent_id: null, resource_id: 'r-ada', label: null, position: 2 },
];

export const EQUIPMENT: ProductStateOut = {
  id: 'products.equipment',
  plugin: 'open-scheduler-products',
  name: 'products.equipment.name',
  description: 'products.equipment.description',
  pages: (
    [
      ['home', []],
      ['calendar', []],
      ['bookings', []],
      ['desk', ['booking.handover']],
      ['all', ['booking.handover']],
      ['catalogue', ['workspace.admin']],
      ['qualifications', ['workspace.admin']],
      ['reports', ['workspace.admin']],
      ['settings', ['workspace.admin']],
    ] as const
  ).map(([id, permissions]) => ({
    id,
    label: `products.equipment.page.${id}`,
    icon: 'grid',
    delivery: { kind: 'builtin', page: `equipment.${id}` },
    permissions: [...permissions],
  })),
  home: 'home',
  added: true,
  enabled: true,
  workspace_id: EQUIPMENT_WORKSPACE,
};

export const EQUIPMENT_SPACE = {
  id: EQUIPMENT_WORKSPACE,
  name: 'Equipment & rooms',
  time_zone: EQUIPMENT_ZONE,
  description: null,
  views: { default: 'timeline', range: 'week', host: { today: true } },
  metadata: {},
  external_id: null,
  product: 'products.equipment',
  ...STAMPS,
};

export interface EquipmentWorld {
  held?: string[];
  language?: 'en' | 'de';
  /** What the plugin says the caller may do; from `held` by default (`canOf`). */
  can?: string[];
  more?: Record<string, Handler>;
}

function canOf(held: readonly string[]): string[] {
  return [
    ...(held.includes('workspace.admin') ? [CATALOGUE, QUALIFICATIONS] : []),
    ...(held.includes('products.equipment_out_of_service') ? [OUTAGE] : []),
    ...(held.includes('booking.handover') ? [HANDOVER] : []),
    ...(held.includes('booking.book_any') ? [BOOK_OTHERS] : []),
  ];
}

/** Organization `a` with Equipment & rooms added, for Alice holding `held` in it (a borrower by default). */
export function equipmentWorld(options: EquipmentWorld = {}) {
  const held = options.held ?? BORROWER;
  const session = sessionOut();
  if (options.language) session.user.locale = options.language;
  const admin = held.includes('workspace.admin');
  return apiFor(session, undefined, {
    'GET /api/app/v1/products': () => json([EQUIPMENT]),
    'GET /api/v1/workspaces': () =>
      json({
        items: [EQUIPMENT_SPACE],
        next_cursor: null,
        actions: { [EQUIPMENT_WORKSPACE]: ['book', ...(admin ? ['approve', 'admin'] : [])] },
      }),
    'GET /api/v1/workspaces/{workspace_id}': () => json(EQUIPMENT_SPACE),
    'GET /api/v1/workspaces/{workspace_id}/nodes': () => json(NODES),
    'GET /api/v1/me': (request) =>
      json({
        user: { id: 'u-alice', display_name: 'Alice', groups: [] },
        tenant_admin: false,
        permissions: request.query.get('workspace_id') === null ? null : held,
      }),
    'GET /api/v1/booking-types': () => onePage(BOOKING_TYPES),
    'GET /api/v1/resource-types': () => onePage(RESOURCE_TYPES),
    'GET /api/v1/resources': () => onePage(ITEMS),
    'GET /api/v1/bookings': () => json({ items: [], next_cursor: null, allowed: {}, users: [] }),
    'GET /api/v1/notices/count': () => json({ unread: 0 }),
    'GET /api/v1/plugins': () =>
      json([
        pluginOut('csv', { builtin: true, messages: csvMessages() }),
        pluginOut('open-scheduler-products', { builtin: true, routes: true, messages: productsMessages() }),
      ]),
    'GET /api/v1/plugins/ai/status': () => json({ booking: false, setup: false }),
    'GET /api/v1/plugins/ai/proposals': () => onePage([]),
    'GET /api/v1/plugins/products/directory': () => json({ ready: true, can: [] }),
    'GET /api/v1/plugins/products/equipment': () => json({ ...EQUIPMENT_STATE, can: options.can ?? canOf(held) }),
    'GET /api/v1/plugins/products/equipment/links': () => json({ offered: true, email_ready: true, items: [] }),
    'GET /api/v1/plugins/products/equipment/visitors': () => json({ items: [] }),
    'GET /api/app/v1/sample-organization': () =>
      json({ id: null, member: false, admins: [], may_create: false, offered: false, incomplete: false }),
    ...(options.more ?? {}),
  });
}

/**
 * The engine's words, which Equipment's pages never show (M10 spec §9). Unlike Leave's, "booking" is Equipment's own
 * word; German "Buchungsart" is what the engine calls a booking type.
 */
export const ENGINE_WORDS = /workspace|resource|booking type|arbeitsbereich|ressource|buchungstyp|buchungsart/i;

// --- Find & book (Task 3) -------------------------------------------------------------------------------------------

export type FoundItemOut = import('../src/api/products-schema').components['schemas']['FoundItem'];

/** An item as Find & book's list gives it: free then, by default. */
export function foundItem(overrides: Partial<FoundItemOut> & { resource_id: string }): FoundItemOut {
  const item = ITEMS.find((found) => found.id === overrides.resource_id);
  return {
    category_id: item?.resource_type_id ?? 'rt-instrument',
    name: item?.name ?? overrides.resource_id,
    image: null,
    path: [],
    left: item?.capacity ?? 1,
    capacity: item?.capacity ?? 1,
    issues: [],
    qualification_required: false,
    ...overrides,
  };
}

/** The list's answer: `items`, and a cursor when there is more. */
export const foundPage = (items: FoundItemOut[], next_cursor: string | null = null) => json({ items, next_cursor });

/** A booking of an Equipment item, as the library answers a booking's write. */
export function equipmentBooking(overrides: Partial<Schemas['BookingOut']> = {}): Schemas['BookingOut'] {
  return {
    id: 'b-new',
    workspace_id: EQUIPMENT_WORKSPACE,
    booking_type_id: INSTRUMENTS.id,
    start: '2027-03-22T09:00:00Z',
    end: '2027-03-22T10:00:00Z',
    resources: [{ resource_id: 'r-microscope', amount: 1 }],
    fields: {},
    description: null,
    metadata: {},
    external_id: null,
    created_by: 'u-alice',
    booked_for: 'u-alice',
    status: 'confirmed',
    version: 1,
    series_id: null,
    recurrence_id: null,
    approval_stage: null,
    ...STAMPS,
    ...overrides,
  } as Schemas['BookingOut'];
}

/** What the library answers for a series of an item: its bookings at `starts`, an hour each, and what it left out. */
export function seriesWrite(
  starts: readonly string[],
  options: { status?: 'confirmed' | 'requested'; skipped?: readonly Schemas['RejectedOccurrence'][] } = {},
): Schemas['SeriesWrite'] {
  const { status = 'confirmed', skipped = [] } = options;
  const bookings = starts.map((start, index) => ({
    ...equipmentBooking({ id: `b-${index + 1}`, start, end: hourAfter(start), series_id: 's-1', status }),
    warnings: [],
  }));
  const first = starts[0] ?? '';
  return {
    ...equipmentBooking({ start: first, end: hourAfter(first) }),
    id: 's-1',
    rule: 'FREQ=WEEKLY;UNTIL=20270517;BYDAY=MO',
    time_zone: EQUIPMENT_ZONE,
    excluded: skipped.map((one) => one.start),
    allowed: null,
    tentative: false,
    bookings,
    skipped: [...skipped],
  } as unknown as Schemas['SeriesWrite'];
}

const hourAfter = (start: string) => (start ? new Date(Date.parse(start) + 3_600_000).toISOString() : '');

/** A date a series can't have, with why: a refusal's code, as an item of a 422 or as a 409 of its own. */
export function rejected(
  start: string,
  code: string,
  params: Record<string, unknown> = {},
  status: 409 | 422 = 422,
): Schemas['RejectedOccurrence'] {
  const issue = { code, path: ['start'], params, overridable: false };
  return {
    recurrence_id: start,
    start,
    end: hourAfter(start),
    problem: {
      status,
      code: status === 409 ? code : 'validation_failed',
      detail: '',
      params: status === 409 ? params : {},
      errors: status === 409 ? null : [issue],
      conflicts: null,
    },
  } as Schemas['RejectedOccurrence'];
}

export const isDryRun = (request: { query: URLSearchParams }) => request.query.get('dry_run') === 'true';

/** The organization's people, as the "For" picker finds them. */
export const PEOPLE_FOUND = [
  { id: 'u-bob', display_name: 'Bob' },
  { id: 'u-carol', display_name: 'Carol' },
];

/** Five tripods, lent one by one (Today at the desk). */
export const TRIPODS = resourceOut({ id: 'r-tripods', name: 'Tripod', resource_type_id: 'rt-loan', capacity: 5 });

/** The bookings of `all` a library list answers for the query: by status, `overdue` and window, as the server reads. */
export function bookingsAnswer(
  all: readonly Schemas['BookingOut'][],
  options: { allowed?(booking: Schemas['BookingOut']): string[]; users?: { id: string; display_name: string }[] } = {},
): Handler {
  return (request) => {
    const { query } = request;
    const statuses = query.getAll('status');
    const now = Date.now();
    const from = query.get('from');
    const to = query.get('to');
    const items = all.filter(
      (booking) =>
        (statuses.length === 0 || statuses.includes(booking.status)) &&
        (query.get('overdue') !== 'true' ||
          (booking.checked_out_at && !booking.returned_at && Date.parse(booking.end) <= now)) &&
        (!from || !to || (Date.parse(booking.start) < Date.parse(to) && Date.parse(booking.end) > Date.parse(from))),
    );
    return json({
      items,
      next_cursor: null,
      allowed: Object.fromEntries(items.map((booking) => [booking.id, options.allowed?.(booking) ?? []])),
      users: options.users ?? PEOPLE_FOUND,
    });
  };
}

const dayAfter = (day: string) => new Date(Date.parse(`${day}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
const iso = (at: number) => new Date(at).toISOString();

/** A calendar open Monday to Friday from `open` to `close` in Berlin, as the library answers for a window. */
export function weekdays(open: string, close: string): Handler {
  return (request) => {
    const from = Date.parse(request.query.get('from') ?? '');
    const to = Date.parse(request.query.get('to') ?? '');
    const working: { start: string; end: string }[] = [];
    const last = localOf(iso(to), EQUIPMENT_ZONE).day;
    for (let day = localOf(iso(from), EQUIPMENT_ZONE).day; day <= last; day = dayAfter(day)) {
      const weekday = new Date(`${day}T12:00:00Z`).getUTCDay();
      const start = Math.max(from, Date.parse(instantOf(day, open, EQUIPMENT_ZONE)));
      const end = Math.min(to, Date.parse(instantOf(day, close, EQUIPMENT_ZONE)));
      if (weekday !== 0 && weekday !== 6 && start < end) working.push({ start: iso(start), end: iso(end) });
    }
    return json({ calendar_id: request.params.calendar_id, time_zone: EQUIPMENT_ZONE, working, non_working: [] });
  };
}

/** An item out of service, as `GET /equipment/outages` lists it. */
export function outageOut(
  item: string,
  overrides: Partial<Schemas['BookingOut']> = {},
  more: { until_reopened?: boolean; overlapping?: Schemas['BookingOut'][]; overlapping_count?: number } = {},
) {
  const booking = equipmentBooking({
    id: `o-${item}`,
    booking_type_id: MAINTENANCE.id,
    start: '2027-03-15T08:00:00Z',
    end: '2037-03-15T08:00:00Z',
    resources: [{ resource_id: item, amount: 1 }],
    created_by: 'u-carol',
    booked_for: null,
    ...overrides,
  });
  const overlapping = more.overlapping ?? [];
  return {
    booking,
    until_reopened: more.until_reopened ?? true,
    overlapping,
    overlapping_count: more.overlapping_count ?? overlapping.length,
  };
}
