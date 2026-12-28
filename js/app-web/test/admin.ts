/** What the admin screens' tests share (part G): an organization admin's API, the answers' shapes, the confirmation. */
import type { Schemas } from '@open-scheduler/core';
import { fireEvent, screen, within } from '@testing-library/react';
import type {
  GroupOut,
  InvitationAdminOut,
  MemberOut,
  OrganizationAdminOut,
  SessionOut,
  StatusOut,
} from '../src/api/types';
import { me } from './account';
import { type FakeRequest, type Handler, json, refused } from './fake-api';
import { apiFor, sessionOut, statusOut } from './render';

export function organizationOut(overrides: Partial<OrganizationAdminOut> = {}): OrganizationAdminOut {
  return {
    id: 'a',
    name: 'Acme',
    require_2fa: 'off',
    default_groups: [],
    invitation_days: 7,
    token_max_days: null,
    language: null,
    country: null,
    region: null,
    time_zone: null,
    ...overrides,
  };
}

export function groupOut(overrides: Partial<GroupOut> & { id: string; name: string }): GroupOut {
  return { description: '', source: 'manual', synced: false, member_ids: [], ...overrides };
}

export function memberOut(overrides: Partial<MemberOut> & { id: string; display_name: string }): MemberOut {
  return {
    email: `${overrides.display_name.toLowerCase()}@x.example`,
    groups: [],
    totp: false,
    disabled: false,
    last_sign_in_at: null,
    last_sign_in_how: null,
    joined_at: '2026-01-01T00:00:00Z',
    ...overrides,
  };
}

export function invitationOut(
  overrides: Partial<InvitationAdminOut> & { id: string; email: string },
): InvitationAdminOut {
  return {
    groups: [],
    roles: [],
    invited_by: 'Alice',
    created_at: '2026-12-01T09:00:00Z',
    ends_at: '2026-12-08T09:00:00Z',
    ended: false,
    from_people: false,
    ...overrides,
  };
}

/** Alice's groups: Crew (manual), Corp (synced from Test ID), Old (of a provider that's gone). */
export const GROUPS: GroupOut[] = [
  groupOut({ id: 'g-crew', name: 'Crew', member_ids: ['u-bob'] }),
  groupOut({ id: 'g-corp', name: 'Corp', source: 'oidc:test-id', synced: true, member_ids: ['u-bob'] }),
  groupOut({ id: 'g-old', name: 'Old', source: 'oidc:gone' }),
];

/** An organization admin's API in Acme (`a`): `tenant_admin`, the header's reads, and `routes`. */
export function adminApi(
  routes: Record<string, Handler> = {},
  options: { session?: SessionOut; status?: StatusOut } = {},
) {
  const session = options.session ?? sessionOut();
  return apiFor(session, options.status ?? statusOut({ providers: [{ slug: 'test-id', name: 'Test ID' }] }), {
    'GET /api/v1/me': () =>
      json({ user: { id: session.user.id, display_name: session.user.display_name, groups: [] }, tenant_admin: true }),
    'GET /api/v1/workspaces': () => json({ items: [], next_cursor: null, actions: {} }),
    'GET /api/v1/notices/count': () => json({ unread: 0 }),
    'GET /api/app/v1/me': () => json(me({ id: session.user.id, email: session.user.email, totp: session.totp })),
    'GET /api/app/v1/me/identities': () => json({ items: [] }),
    'POST /api/app/v1/auth/confirm': () => json({ until: '2026-12-08T12:05:00Z' }),
    'GET /api/app/v1/organization/groups': () => json({ items: GROUPS }),
    'GET /api/v1/role-assignments': () => json({ items: [], next_cursor: null }),
    ...routes,
  });
}

/** Answers `reauth.required` once, then `answer`. */
export function onceRefused(answer: (request: FakeRequest) => Response, seen: FakeRequest[] = []) {
  let refusedYet = false;
  return (request: FakeRequest) => {
    seen.push(request);
    if (!refusedYet) {
      refusedYet = true;
      return refused(403, 'reauth.required');
    }
    return answer(request);
  };
}

/** Confirms it's the person in the dialog a `reauth.required` opened. */
export async function confirmPassword() {
  const dialog = await screen.findByRole('dialog', { name: 'Confirm it’s you' });
  fireEvent.change(await within(dialog).findByLabelText('Password'), { target: { value: 'correct horse' } });
  fireEvent.click(within(dialog).getByRole('button', { name: 'Confirm' }));
}

/**
 * Cancels the confirmation dialog, once it has read what to ask (the password field): the Cancel shown while it reads
 * is replaced, and a click on the one it replaced does nothing.
 */
export async function cancelConfirmation() {
  const dialog = await screen.findByRole('dialog', { name: 'Confirm it’s you' });
  await within(dialog).findByLabelText('Password');
  fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
}

/** The requests sent as `method` to `path` (a path, not a template). */
export function sent(requests: readonly FakeRequest[], method: string, path: string): FakeRequest[] {
  return requests.filter((request) => request.method === method && request.path === path);
}

export function roleOut(overrides: Partial<Schemas['RoleOut']> & { id: string; name: string }): Schemas['RoleOut'] {
  return {
    permissions: ['workspace.view'],
    preset: null,
    description: null,
    metadata: {},
    external_id: null,
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
    ...overrides,
  };
}

export function workspaceOut(id: string, name: string) {
  return {
    id,
    name,
    time_zone: 'Europe/Berlin',
    description: null,
    metadata: {},
    external_id: null,
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
  };
}

/** Acme's roles: the presets admin and member, and a role of its own. */
export const ROLES = [
  roleOut({ id: 'r-admin', name: 'Admin', preset: 'admin', permissions: ['tenant.admin', 'workspace.admin'] }),
  roleOut({ id: 'r-member', name: 'Member', preset: 'member', permissions: ['workspace.view', 'booking.book_own'] }),
  roleOut({ id: 'r-lab', name: 'Lab lead', permissions: ['workspace.view', 'booking.approve'] }),
];

/** A role given, as the library gives it: to the member `u-…` or the group `g-…`, or to everyone (`null`). */
export function assignmentOut(
  id: string,
  role: Schemas['RoleOut'],
  to: string | null,
  workspace: string | null = null,
): Schemas['RoleAssignmentOut'] {
  const kind = to === null ? 'everyone' : to.startsWith('g-') ? 'group' : 'user';
  const stamps = { created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z' };
  return { id, role_id: role.id, role, principal: { kind, id: to }, workspace_id: workspace, ...stamps };
}

/** Acme's workspaces the admin can see. */
export const WORKSPACES = [workspaceOut('w-team', 'Team'), workspaceOut('w-lab', 'Lab')];

/** The names' reads of an admin page: roles, workspaces (one page each) and `members`. */
export function namesRoutes(members: MemberOut[] = []): Record<string, Handler> {
  return {
    'GET /api/v1/roles': () => json({ items: ROLES, next_cursor: null }),
    'GET /api/v1/workspaces': () => json({ items: WORKSPACES, next_cursor: null, actions: {} }),
    'GET /api/app/v1/organization/members': () => json({ items: members, next_cursor: null }),
  };
}

/** A server plugin as `GET /v1/plugins` gives it, adding nothing unless `overrides` say. */
export function pluginOut(name: string, overrides: Partial<Schemas['PluginOut']> = {}): Schemas['PluginOut'] {
  return {
    name,
    version: '1.0.0',
    builtin: false,
    routes: false,
    permissions: [],
    field_types: [],
    rule_kinds: [],
    field_types_without_settings: [],
    rule_kinds_without_settings: [],
    templates: [],
    messages: {},
    notice_kinds: [],
    channels: [],
    ui: null,
    ...overrides,
  };
}

export const STAMPS = { created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z' };

/** A resource type as the library gives it (part H1). */
export function resourceTypeOut(
  overrides: Partial<Schemas['ResourceTypeOut']> & { id: string; name: string },
): Schemas['ResourceTypeOut'] {
  return {
    capacity_unit: 'units',
    capacity_unit_texts: {},
    default_capacity: 1,
    field_defs: [],
    calendar_id: null,
    people: false,
    description: null,
    metadata: {},
    external_id: null,
    ...STAMPS,
    ...overrides,
  };
}

/** A calendar as the library gives it (part H1): one base week, Monday to Friday 9 to 17, unless `overrides` say. */
export function calendarOut(
  overrides: Partial<Schemas['CalendarOut']> & { id: string; name: string },
): Schemas['CalendarOut'] {
  const hours = [{ start: '09:00', end: '17:00' }];
  return {
    parent_id: null,
    time_zone: 'Europe/Berlin',
    weeks: [{ from: null, days: { mon: hours, tue: hours, wed: hours, thu: hours, fri: hours, sat: [], sun: [] } }],
    holidays: [],
    exceptions: [],
    description: null,
    metadata: {},
    external_id: null,
    ...STAMPS,
    ...overrides,
  } as Schemas['CalendarOut'];
}

/** A resource as the library gives it (part H1). */
export function resourceOut(
  overrides: Partial<Schemas['ResourceOut']> & { id: string; name: string; resource_type_id: string },
): Schemas['ResourceOut'] {
  return {
    capacity: 1,
    fields: {},
    calendar_id: null,
    user_id: null,
    description: null,
    metadata: {},
    external_id: null,
    ...STAMPS,
    ...overrides,
  };
}

/** One page of `items`, as the library's lists answer. */
export function page<T>(items: readonly T[]) {
  return json({ items, next_cursor: null });
}

/** A booking type of workspace `w-lab`, with the schema's defaults (part H2). */
export function bookingTypeOut(
  overrides: Partial<Schemas['BookingTypeOut']> & { id: string; name: string },
): Schemas['BookingTypeOut'] {
  return {
    workspace_id: 'w-lab',
    color: '#3b82f6',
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
    ...STAMPS,
    ...overrides,
  };
}

/** A quota of workspace `w-lab` (part H2). */
export function quotaOut(
  overrides: Partial<Schemas['QuotaOut']> & { id: string; name: string; booking_type_ids: string[] },
): Schemas['QuotaOut'] {
  return {
    workspace_id: 'w-lab',
    unit: 'days',
    per: 'user',
    period: 'year',
    year_start_month: 1,
    allowance: null,
    on_exceed: 'reject',
    description: null,
    metadata: {},
    external_id: null,
    ...STAMPS,
    ...overrides,
  };
}

/** A balance with nothing in it, for `subject`. */
export function balanceOut(subject: string, overrides: Partial<Schemas['BalanceOut']> = {}): Schemas['BalanceOut'] {
  return {
    subject,
    period_start: '2026-01-01',
    period_end: '2026-12-31',
    allowance: null,
    granted: 0,
    deducted: 0,
    used: 0,
    requested: 0,
    remaining: 0,
    expiring: [],
    ...overrides,
  };
}

/**
 * Everywhere but on the page that a secret shown once could have been left: the browser's storage, its history, the
 * address, and the router's (`location`). A test looks for the secret in it.
 */
export function keptBeyondThePage(location: string): string {
  return JSON.stringify([
    { ...sessionStorage },
    { ...localStorage },
    window.history.state,
    window.location.href,
    location,
  ]);
}
