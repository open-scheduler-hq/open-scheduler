/**
 * "New …" stands in one place on every list of the administration, as on the other pages (M11 spec §1.1): beside the
 * title once the list is read and holds something; under "There are none yet" while it is empty; nowhere while the
 * list isn't read or can't be, where "Try again" is the one thing to do.
 */
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import {
  adminApi,
  bookingTypeOut,
  calendarOut,
  GROUPS,
  invitationOut,
  memberOut,
  namesRoutes,
  page,
  quotaOut,
  ROLES,
  resourceOut,
  resourceTypeOut,
  STAMPS,
  WORKSPACES,
  workspaceOut,
} from './admin';
import { type Handler, json } from './fake-api';
import { renderApp, sessionOut } from './render';

const LAB = workspaceOut('w-lab', 'Lab');
const TYPE = bookingTypeOut({ id: 'bt-lab', name: 'Lab work' });
const UNDER = '/o/a/admin/advanced';
const IN_LAB = `${UNDER}/workspaces/w-lab`;

const ASSIGNMENT = {
  id: 'a-1',
  role_id: 'r-lab',
  principal: { kind: 'everyone', id: null },
  workspace_id: 'w-lab',
  ...STAMPS,
};
const WEBHOOK = {
  id: 'h-1',
  url: 'https://hooks.x.example/a',
  events: ['*'],
  workspace_ids: [],
  include_private: false,
  active: true,
  description: null,
  metadata: {},
  external_id: null,
  ...STAMPS,
};
const BLOCKED = {
  id: 'p-1',
  workspace_id: 'w-lab',
  name: 'Closed',
  start: '2099-07-01T04:00:00Z',
  end: '2099-07-04T04:00:00Z',
  booking_type_ids: [],
  node_ids: [],
  on_violation: 'reject',
  description: null,
  metadata: {},
  external_id: null,
  ...STAMPS,
};
const PROVIDER = {
  id: 'p-corp',
  slug: 'corp',
  name: 'Corp SSO',
  issuer: 'https://corp.x.example',
  client_id: 'corp',
  has_client_secret: true,
  scopes: ['openid'],
  email_verified_claim: 'email_verified',
  allow_sign_up: false,
  link_by_email: false,
  checks_second_factor: false,
  enabled: true,
  organization_id: null,
  default_groups: [],
  groups_claim: null,
  sync_groups: false,
  email_domains: [],
  source: 'saved',
  shadowed: false,
  redirect_uri: 'https://scheduler.x.example/api/app/v1/oidc/corp/callback',
};

interface List {
  path: string;
  /** The button, and what is said when there is nothing. */
  button: string;
  none: string;
  /** The title it stands beside, when that isn't the page's. */
  part?: string;
  read: string;
  items: unknown[];
  /** Other reads the page needs. */
  more?: Record<string, Handler>;
}

const inLab: Record<string, Handler> = {
  'GET /api/v1/workspaces': () => json({ items: [LAB], next_cursor: null, actions: { 'w-lab': ['admin'] } }),
  'GET /api/v1/workspaces/{workspace_id}': () => json(LAB),
  'GET /api/v1/workspaces/{workspace_id}/nodes': () => json([]),
  'GET /api/v1/resources': () => page([]),
  'GET /api/v1/booking-types': () => page([TYPE]),
};

const LISTS: Record<string, List> = {
  workspaces: {
    path: `${UNDER}/workspaces`,
    button: 'New workspace',
    none: 'You see the workspaces your roles let you view.',
    read: 'GET /api/v1/workspaces',
    items: WORKSPACES,
  },
  'resource types': {
    path: `${UNDER}/resource-types`,
    button: 'New resource type',
    none: 'No resource types yet.',
    read: 'GET /api/v1/resource-types',
    items: [resourceTypeOut({ id: 'rt-1', name: 'Person' })],
    more: { 'GET /api/v1/calendars': () => page([]) },
  },
  resources: {
    path: `${UNDER}/resources`,
    button: 'New resource',
    none: 'No resources yet.',
    read: 'GET /api/v1/resources',
    items: [resourceOut({ id: 'r-1', name: 'Microscope', resource_type_id: 'rt-1' })],
    more: {
      'GET /api/v1/resource-types': () => page([]),
      'GET /api/v1/calendars': () => page([]),
      ...namesRoutes(),
    },
  },
  calendars: {
    path: `${UNDER}/calendars`,
    button: 'New calendar',
    none: 'No calendars yet.',
    read: 'GET /api/v1/calendars',
    items: [calendarOut({ id: 'c-1', name: 'Office' })],
  },
  groups: {
    path: '/o/a/admin/groups',
    button: 'New group',
    none: 'There are no groups.',
    read: 'GET /api/app/v1/organization/groups',
    items: GROUPS,
  },
  roles: {
    path: '/o/a/admin/roles',
    button: 'New role',
    none: 'There are no roles.',
    read: 'GET /api/v1/roles',
    items: ROLES,
    more: { 'GET /api/v1/roles/permissions': () => json([]) },
  },
  assignments: {
    path: '/o/a/admin/assignments',
    button: 'Add an assignment',
    none: 'No role is given to anyone.',
    read: 'GET /api/v1/role-assignments',
    items: [ASSIGNMENT],
    more: namesRoutes(),
  },
  webhooks: {
    path: '/o/a/admin/webhooks',
    button: 'New webhook',
    none: 'No webhooks yet.',
    read: 'GET /api/v1/webhooks',
    items: [WEBHOOK],
    more: namesRoutes(),
  },
  invitations: {
    path: '/o/a/admin/members',
    button: 'Invite someone',
    none: 'There are no invitations.',
    part: 'Invitations',
    read: 'GET /api/app/v1/organization/invitations',
    items: [invitationOut({ id: 'i-1', email: 'sam@x.example' })],
    more: namesRoutes([memberOut({ id: 'u-alice', display_name: 'Alice' })]),
  },
  'booking types': {
    path: `${IN_LAB}/booking-types`,
    button: 'New booking type',
    none: 'This workspace has no booking types yet.',
    read: 'GET /api/v1/booking-types',
    items: [TYPE],
    more: inLab,
  },
  quotas: {
    path: `${IN_LAB}/quotas`,
    button: 'New quota',
    none: 'No quotas yet.',
    read: 'GET /api/v1/quotas',
    items: [quotaOut({ id: 'q-1', name: 'Vacation', booking_type_ids: ['bt-lab'] })],
    more: inLab,
  },
  'blocked periods': {
    path: `${IN_LAB}/blocked-periods`,
    button: 'New blocked period',
    none: 'No current or coming blocked periods.',
    read: 'GET /api/v1/blocked-periods',
    items: [BLOCKED],
    more: inLab,
  },
  'a workspace’s assignments': {
    path: `${IN_LAB}/assignments`,
    button: 'Add an assignment',
    none: 'No roles are given in this workspace yet.',
    read: 'GET /api/v1/role-assignments',
    items: [ASSIGNMENT],
    more: { ...namesRoutes(), ...inLab },
  },
  'sign-in providers': {
    path: '/admin/sign-in',
    button: 'Add a provider',
    none: 'No sign-in provider is set up.',
    read: 'GET /api/app/v1/instance/oidc-providers',
    items: [PROVIDER],
    more: { 'GET /api/app/v1/instance/organizations': () => page([]) },
  },
  organizations: {
    path: '/admin/organizations',
    button: 'New organization',
    none: 'There are no organizations.',
    read: 'GET /api/app/v1/instance/organizations',
    items: [{ id: 'o-1', name: 'Acme', members: 1, auto_join_domains: [], created_at: '2026-01-01T00:00:00Z' }],
  },
};

function open(list: List, answer: Handler) {
  const session = sessionOut({ instance_admin: list.path.startsWith('/admin') });
  return renderApp(list.path, adminApi({ ...list.more, [list.read]: answer }, { session }));
}

const read = (items: unknown[]) => json({ items, next_cursor: null, actions: { 'w-lab': ['admin'] } });

/** What begins the page, or its part: the title and what stands beside it. */
async function headOf(list: List): Promise<HTMLElement> {
  const title = await screen.findByRole('heading', list.part ? { level: 2, name: list.part } : { level: 1 });
  const head = title.closest('main, section')?.querySelector(':scope > :first-child');
  if (!(head instanceof HTMLElement) || !head.contains(title)) throw new Error('the title begins nothing');
  return head;
}

const named = (list: List) => ({ name: list.button });
/** A link or a button: some open a page, some a form over the list. */
const buttons = (list: List, scope = screen as Pick<typeof screen, 'queryAllByRole'>) => [
  ...scope.queryAllByRole('button', named(list)),
  ...scope.queryAllByRole('link', named(list)),
];

describe.each(Object.entries(LISTS))('the list of %s', (_name, list) => {
  it('has its button beside the title once it’s read', async () => {
    open(list, () => read(list.items));
    await waitFor(() => expect(buttons(list)).toHaveLength(1));
    expect(buttons(list, within(await headOf(list)))).toHaveLength(1);
  });

  it('has it under what isn’t there yet while it is empty', async () => {
    open(list, () => read([]));
    const nothing = await screen.findByText(list.none);
    expect(buttons(list)).toHaveLength(1);
    expect(nothing.parentElement?.contains(buttons(list)[0] as HTMLElement)).toBe(true);
    expect(buttons(list, within(await headOf(list)))).toEqual([]);
  });

  it('has none while it can’t be read, and has it once it can', async () => {
    let broken = true;
    open(list, () => (broken ? json({ detail: 'Bad gateway' }, 502) : read(list.items)));
    const again = await screen.findByRole('button', { name: 'Try again' });
    expect(buttons(list)).toEqual([]);
    broken = false;
    fireEvent.click(again);
    await waitFor(() => expect(buttons(list)).toHaveLength(1));
  });
});

describe('a list with a search', () => {
  it('keeps its button beside the title while nothing is found, and while it’s read again', async () => {
    const list = LISTS.resources as List;
    let answer: (response: Response) => void = () => undefined;
    let asked = false;
    open(list, (request) =>
      request.query.get('q')
        ? new Promise<Response>((resolve) => {
            asked = true;
            answer = resolve;
          })
        : read(list.items),
    );
    await waitFor(() => expect(buttons(list)).toHaveLength(1));
    const button = buttons(list)[0];
    fireEvent.change(screen.getByLabelText('Search resources'), { target: { value: 'zzz' } });
    fireEvent.keyDown(screen.getByLabelText('Search resources'), { key: 'Enter' });
    await waitFor(() => expect(asked).toBe(true));
    expect(buttons(list)).toEqual([button]);
    answer(read([]));
    expect(await screen.findByText('No resources match.')).toBeTruthy();
    expect(buttons(list)).toEqual([button]);
  });
});

describe('one who may not add', () => {
  it('has no button, with entries or without', async () => {
    const list = LISTS['booking types'] as List;
    const seen: Record<string, Handler> = {
      'GET /api/v1/workspaces': () => json({ items: [LAB], next_cursor: null, actions: { 'w-lab': ['view'] } }),
    };
    open({ ...list, more: { ...list.more, ...seen } }, () => read([]));
    expect(await screen.findByText(list.none)).toBeTruthy();
    expect(buttons(list)).toEqual([]);
  });
});
