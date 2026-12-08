/** What the admin screens' tests share (part G): an organization admin's API, the answers' shapes, the confirmation. */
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

/** Cancels the confirmation dialog. */
export async function cancelConfirmation() {
  const dialog = await screen.findByRole('dialog', { name: 'Confirm it’s you' });
  fireEvent.click(await within(dialog).findByRole('button', { name: 'Cancel' }));
}

/** The requests sent as `method` to `path` (a path, not a template). */
export function sent(requests: readonly FakeRequest[], method: string, path: string): FakeRequest[] {
  return requests.filter((request) => request.method === method && request.path === path);
}
