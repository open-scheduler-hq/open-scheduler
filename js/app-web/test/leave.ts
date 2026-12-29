/** Leave's test data (M10 spec §5): its types, allowance and people, and an organization's answers for its pages. */
import type { Schemas } from '@open-scheduler/core';
import { expect } from 'vitest';
import type { ProductStateOut } from '../src/api/types';
import {
  balanceOut,
  bookingTypeOut,
  page as onePage,
  pluginOut,
  quotaOut,
  resourceOut,
  resourceTypeOut,
  STAMPS,
} from './admin';
import { csvMessages, type FakeRequest, type Handler, json, productsMessages } from './fake-api';
import { LOCATIONS } from './people';
import { apiFor, sessionOut } from './render';

export const LEAVE_WORKSPACE = 'w-leave';
export const LEAVE_ZONE = 'Europe/Berlin';

type BookingTypeOut = Schemas['BookingTypeOut'];
type BookingOut = Schemas['BookingOut'];
type TimelineOut = Schemas['TimelineOut'];

const manager = { key: 'manager', label: 'Manager', approvers: { field: 'manager' } };
const hr = { key: 'hr', label: 'HR', approvers: { permission: 'booking.approve' } };
const ALL = ['t-vacation', 't-sick', 't-unpaid'];

function leaveType(id: string, name: string, overrides: Partial<BookingTypeOut> = {}): BookingTypeOut {
  return bookingTypeOut({
    id,
    name,
    workspace_id: LEAVE_WORKSPACE,
    kind: 'leave',
    blocks: 'everywhere',
    on_conflict: 'warn',
    granularity: 'half_day',
    approval_stages: [],
    archived: false,
    prototype: false,
    ...overrides,
  });
}

export const VACATION = leaveType('t-vacation', 'Vacation', {
  color: '#16a34a',
  approval: 'required',
  approval_stages: [manager, hr],
  rules: [
    { kind: 'working_time', scope: 'some' },
    { kind: 'overlap', booking_type_ids: ALL },
    { kind: 'concurrent', max: 2, scope: 'group', booking_type_ids: ALL, on_violation: 'warn' },
  ] as BookingTypeOut['rules'],
});
export const SICK = leaveType('t-sick', 'Sick leave', {
  external_id: 'products.leave.sick',
  color: '#dc2626',
  privacy: 'private',
  private_label: 'Away',
  rules: [{ kind: 'overlap', booking_type_ids: ['t-sick'] }] as BookingTypeOut['rules'],
});
export const UNPAID = leaveType('t-unpaid', 'Unpaid leave', {
  color: '#a16207',
  approval: 'required',
  approval_stages: [manager, hr],
  rules: [{ kind: 'overlap', booking_type_ids: ALL }] as BookingTypeOut['rules'],
});
export const TYPES = [VACATION, SICK, UNPAID];

export const VACATION_DAYS = quotaOut({
  id: 'q-vacation',
  name: 'Vacation days',
  workspace_id: LEAVE_WORKSPACE,
  booking_type_ids: ['t-vacation'],
  per: 'resource',
  allowance: 30,
  prototype: false,
  balances: 'own',
  external_id: 'products.leave.vacation_days',
  carry_over: { max: 5, expires_after: 'P3M' },
  pro_rate: {
    start_field: 'joined',
    end_field: 'left',
    by: 'full_months',
    part_time_days: 5,
    round: 'half_or_more_up',
  },
});

/** Alice (the signed-in user) and Ben in Engineering, Cleo in Sales without an account, Dan in no team. */
export const PEOPLE = [
  { id: 'p-alice', name: 'Alice', user: 'u-alice', team: 'n-eng' },
  { id: 'p-ben', name: 'Ben', user: 'u-ben', team: 'n-eng' },
  { id: 'p-cleo', name: 'Cleo', user: null, team: 'n-sales' },
  { id: 'p-dan', name: 'Dan', user: 'u-dan', team: null },
];

export const RESOURCES = PEOPLE.map((person) =>
  resourceOut({ id: person.id, name: person.name, resource_type_id: 'type-person', user_id: person.user }),
);

export const NODES: Schemas['NodeOut'][] = [
  { id: 'n-eng', workspace_id: LEAVE_WORKSPACE, parent_id: null, resource_id: null, label: 'Engineering', position: 0 },
  { id: 'n-sales', workspace_id: LEAVE_WORKSPACE, parent_id: null, resource_id: null, label: 'Sales', position: 1 },
  ...PEOPLE.map((person, position) => ({
    id: `n-${person.id}`,
    workspace_id: LEAVE_WORKSPACE,
    parent_id: person.team,
    resource_id: person.id,
    label: null,
    position,
  })),
];

export const LEAVE: ProductStateOut = {
  id: 'products.leave',
  plugin: 'open-scheduler-products',
  name: 'products.leave.name',
  description: 'products.leave.description',
  pages: (['home', 'calendar', 'approvals', 'reports', 'settings'] as const).map((id) => ({
    id,
    label: `products.leave.page.${id}`,
    icon: 'grid',
    delivery: { kind: 'builtin', page: `leave.${id}` },
    permissions: id === 'reports' || id === 'settings' ? ['workspace.admin'] : [],
  })),
  home: 'home',
  added: true,
  enabled: true,
  workspace_id: LEAVE_WORKSPACE,
};

export const EMPLOYEE = ['workspace.view', 'booking.book_own'];
export const HR = [
  ...EMPLOYEE,
  'workspace.admin',
  'booking.book_any',
  'booking.approve',
  'booking.self_approve',
  'booking.override_rules',
  'booking.view_private',
];

export const LEAVE_SPACE = {
  id: LEAVE_WORKSPACE,
  name: 'Leave',
  time_zone: LEAVE_ZONE,
  description: null,
  views: { default: 'timeline', range: 'month', host: { today: true } },
  metadata: {},
  external_id: null,
  product: 'products.leave',
  ...STAMPS,
};

/**
 * The workspace's stream of changes, as a fake: `handler` answers its route, and `change()` tells every page that
 * follows it that something about a booking changed elsewhere.
 */
export function liveStream() {
  const open = new Set<ReadableStreamDefaultController<Uint8Array>>();
  let seq = 0;
  return {
    handler: () => {
      const body = new ReadableStream<Uint8Array>({
        start: (controller) => {
          open.add(controller);
        },
      });
      return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } });
    },
    /** How many follow it. */
    followers: () => open.size,
    change() {
      seq += 1;
      const text = `event: message\nid: ${seq}\ndata: {"ops":[]}\n\n`;
      for (const controller of open) controller.enqueue(new TextEncoder().encode(text));
    },
  };
}

let made = 0;

export function leave(person: string, start: string, end: string, overrides: Partial<BookingOut> = {}): BookingOut {
  made += 1;
  const user = PEOPLE.find((item) => item.id === person)?.user ?? null;
  return {
    id: `b-${made}`,
    workspace_id: LEAVE_WORKSPACE,
    booking_type_id: 't-vacation',
    start,
    end,
    resources: [{ resource_id: person, amount: 1 }],
    fields: {},
    description: null,
    metadata: {},
    external_id: null,
    created_by: user,
    booked_for: user,
    status: 'confirmed',
    version: 1,
    series_id: null,
    recurrence_id: null,
    approval_stage: null,
    ...STAMPS,
    ...overrides,
  } as BookingOut;
}

export function timelineOut(overrides: Partial<TimelineOut> = {}): TimelineOut {
  return {
    workspace: LEAVE_SPACE,
    user: { id: 'u-alice', display_name: 'Alice' },
    nodes: NODES,
    resources: RESOURCES,
    resource_types: [],
    booking_types: TYPES,
    bookings: [],
    private_bookings: [],
    others: [],
    other_booking_types: [],
    other_workspaces: [],
    busy: [],
    non_working: [],
    blocked_periods: [],
    actions: ['book'],
    allowed: {},
    series_allowed: {},
    users: [],
    groups: [],
    last_seq: 0,
    ...overrides,
  } as unknown as TimelineOut;
}

export interface LeaveWorld {
  held?: string[];
  /** The groups the signed-in user is in; none by default. */
  groups?: string[];
  language?: 'en' | 'de';
  types?: BookingTypeOut[];
  quotas?: Schemas['QuotaOut'][];
  /** The signed-in user's people; Alice by default. */
  own?: typeof RESOURCES;
  /** Everyone in People; Alice, Ben and Cleo by default. */
  people?: typeof RESOURCES;
  timeline?: Partial<TimelineOut>;
  bookings?: BookingOut[];
  /** What People lets them do. */
  can?: string[];
  aiBooks?: boolean;
  /** Days worth taking beside a public holiday; none by default. */
  bridges?: Schemas['BridgeOut'][];
  more?: Record<string, Handler>;
}

/** Organization `a` with Leave added, for Alice holding `held` in it (an employee by default). */
export function leaveWorld(options: LeaveWorld = {}) {
  const held = options.held ?? EMPLOYEE;
  const session = sessionOut();
  if (options.language) session.user.locale = options.language;
  const bookings = options.bookings ?? [];
  const admin = held.includes('workspace.admin');
  return apiFor(session, undefined, {
    'GET /api/app/v1/products': () => json([LEAVE]),
    'GET /api/v1/workspaces': () =>
      json({
        items: [LEAVE_SPACE],
        next_cursor: null,
        actions: { [LEAVE_WORKSPACE]: ['book', ...(admin ? ['approve', 'admin'] : [])] },
      }),
    'GET /api/v1/workspaces/{workspace_id}': () => json(LEAVE_SPACE),
    'GET /api/v1/workspaces/{workspace_id}/nodes': () => json(NODES),
    'GET /api/v1/workspaces/{workspace_id}/timeline': () => json(timelineOut(options.timeline)),
    'GET /api/v1/me': (request) =>
      json({
        user: { id: 'u-alice', display_name: 'Alice', groups: options.groups ?? [] },
        tenant_admin: false,
        permissions: request.query.get('workspace_id') === null ? null : held,
      }),
    'GET /api/v1/booking-types': () => onePage(options.types ?? TYPES),
    'GET /api/v1/quotas': () => onePage(options.quotas ?? [VACATION_DAYS]),
    'GET /api/v1/quotas/{quota_id}/balances': () => onePage([balanceOut('p-alice', { allowance: 30, remaining: 30 })]),
    'GET /api/v1/workspaces/{workspace_id}/bridge-days': () => json({ items: options.bridges ?? [] }),
    'GET /api/v1/workspaces/{workspace_id}/stream': liveStream().handler,
    'GET /api/v1/resources': (request) =>
      onePage(request.query.has('user_id') ? (options.own ?? RESOURCES.slice(0, 1)) : (options.people ?? RESOURCES)),
    'GET /api/v1/resource-types': () => onePage([resourceTypeOut({ id: 'type-person', name: 'Person' })]),
    'GET /api/v1/bookings': () => json({ items: bookings, next_cursor: null, allowed: {}, users: [] }),
    'GET /api/v1/series': () => onePage([]),
    'GET /api/v1/blocked-periods': () => onePage([]),
    'GET /api/v1/notices/count': () => json({ unread: 0 }),
    'GET /api/v1/plugins': () =>
      json([
        pluginOut('csv', { builtin: true, messages: csvMessages() }),
        pluginOut('open-scheduler-products', { builtin: true, routes: true, messages: productsMessages() }),
      ]),
    'GET /api/v1/plugins/ai/status': () => json({ booking: options.aiBooks === true, setup: false }),
    'GET /api/v1/plugins/ai/proposals': () => onePage([]),
    'GET /api/v1/plugins/products/directory': () => json({ ready: true, can: options.can ?? [] }),
    'GET /api/v1/plugins/products/locations': () => json({ items: LOCATIONS }),
    'GET /api/app/v1/sample-organization': () =>
      json({ id: null, member: false, admins: [], may_create: false, offered: false, incomplete: false }),
    ...(options.more ?? {}),
  });
}

export const isDryRun = (request: FakeRequest) => request.query.get('dry_run') === 'true';

/** The engine's words, which a product's pages never show (M10 spec §9). */
export const ENGINE_WORDS = /workspace|resource|booking|quota|arbeitsbereich|ressource|buchung|kontingent/i;

/** No text, label, placeholder or title under `container` has an engine word. */
export function expectLeaveWords(container: Element): void {
  const attributes = ['aria-label', 'placeholder', 'title', 'alt'];
  const said = [
    ...[...container.querySelectorAll('*')].flatMap((element) => [
      ...[...element.childNodes]
        .filter((node) => node.nodeType === Node.TEXT_NODE)
        .map((node) => node.textContent ?? ''),
      ...attributes.map((name) => element.getAttribute(name) ?? ''),
    ]),
  ];
  expect(said.filter((text) => ENGINE_WORDS.test(text))).toEqual([]);
}
