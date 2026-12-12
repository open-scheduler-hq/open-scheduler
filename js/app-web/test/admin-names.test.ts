/** The names an admin page reads once (part G plan, Task 3, decision 4). */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { PRESET_DEFAULTS, principalName, readAdminNames, roleName, scopeName } from '../src/admin/names';
import { createClients } from '../src/api/clients';
import { Connection } from '../src/api/connection';
import { GROUPS, memberOut, ROLES, WORKSPACES } from './admin';
import { fakeApi, json } from './fake-api';

function clientsFor(api: ReturnType<typeof fakeApi>) {
  const events = {
    signedOut: vi.fn(),
    notMember: vi.fn(),
    noOrganization: vi.fn(),
    setupSecondFactor: vi.fn(),
    sessionStale: vi.fn(async () => false),
  };
  const connection = new Connection(events, () => ({ pathname: '/o/a/admin/members', search: '' }));
  return createClients(connection, api.fetch);
}

const t = (key: string, values: Record<string, unknown> = {}) => `${key}${values.name ? `:${values.name}` : ''}`;

describe('readAdminNames', () => {
  it('reads every page of the members, and the groups, roles and workspaces', async () => {
    const api = fakeApi({
      'GET /api/app/v1/organization/members': (request) =>
        request.query.get('cursor') === null
          ? json({ items: [memberOut({ id: 'u-bob', display_name: 'Bob' })], next_cursor: 'c2' })
          : json({ items: [memberOut({ id: 'u-carol', display_name: 'Carol', disabled: true })], next_cursor: null }),
      'GET /api/app/v1/organization/groups': () => json({ items: GROUPS }),
      'GET /api/v1/roles': () => json({ items: ROLES, next_cursor: null }),
      'GET /api/v1/workspaces': () => json({ items: WORKSPACES, next_cursor: null, actions: {} }),
    });
    const names = await readAdminNames(clientsFor(api), new AbortController().signal, {
      members: true,
      groups: true,
      roles: true,
      workspaces: true,
    });
    expect(names.member('u-carol')).toEqual({ display_name: 'Carol', email: 'carol@x.example', disabled: true });
    expect(names.member('u-bob')?.disabled).toBe(false);
    expect(names.group('g-crew')?.name).toBe('Crew');
    expect(names.role('r-lab')?.name).toBe('Lab lead');
    expect(names.workspace('w-lab')?.name).toBe('Lab');
    expect(names.cut).toBe(false);
    const members = api.requests.filter((request) => request.path === '/api/app/v1/organization/members');
    expect(members.map((request) => request.query.get('limit'))).toEqual(['200', '200']);
  });

  it('reads only what it is asked for', async () => {
    const api = fakeApi({ 'GET /api/app/v1/organization/groups': () => json({ items: GROUPS }) });
    const names = await readAdminNames(clientsFor(api), new AbortController().signal, { groups: true });
    expect(names.groups).toHaveLength(3);
    expect(names.roles).toEqual([]);
    expect(api.requests.map((request) => request.path)).toEqual(['/api/app/v1/organization/groups']);
  });

  it('stops at its page limit and says the list is cut', async () => {
    let page = 0;
    const api = fakeApi({
      'GET /api/app/v1/organization/members': () => {
        page += 1;
        return json({ items: [memberOut({ id: `u-${page}`, display_name: `P${page}` })], next_cursor: `c${page}` });
      },
    });
    const names = await readAdminNames(clientsFor(api), new AbortController().signal, { members: true });
    expect(page).toBe(50);
    expect(names.cut).toBe(true);
  });
});

describe('roleName', () => {
  const GERMAN: Record<string, string> = {
    'app.roles.preset.member': 'Mitglied',
    'app.roles.preset.planner': 'Planer',
  };
  const german = (key: string, values: Record<string, unknown> = {}) =>
    key === 'app.roles.presetNamed' ? `${values.name} (Vorlage)` : (GERMAN[key] ?? key);
  const member = { id: 'r-1', name: 'Member', preset: 'member' as const };

  it("knows the names the library gives its preset roles: a copy of its PRESET_NAMES, which the API doesn't give", () => {
    const source = readFileSync(
      join(import.meta.dirname, '../../../python/open-scheduler/src/open_scheduler/permissions.py'),
      'utf8',
    );
    const table = /^PRESET_NAMES\b[^{]*\{([^}]*)\}/m.exec(source)?.[1] ?? '';
    const names = Object.fromEntries([...table.matchAll(/"(\w+)": "([^"]+)"/g)].map((match) => [match[1], match[2]]));
    expect(Object.keys(names)).not.toHaveLength(0);
    expect(PRESET_DEFAULTS).toEqual(names);
  });

  it("translates a preset role's default name only: not a renamed one, nor the organization's own role", () => {
    expect(roleName(german, member, [member])).toBe('Mitglied');
    expect(roleName(german, { id: 'r-1', name: 'Crew', preset: 'member' }, [])).toBe('Crew');
    expect(roleName(german, { id: 'r-2', name: 'Member', preset: null }, [])).toBe('Member');
  });

  it('marks the preset role when another role reads the same', () => {
    const own = { id: 'r-2', name: 'Mitglied', preset: null };
    expect(roleName(german, member, [member, own])).toBe('Mitglied (Vorlage)');
    expect(roleName(german, own, [member, own])).toBe('Mitglied');
    // A renamed preset role can read like another's translation too.
    const planner = { id: 'r-3', name: 'Mitglied', preset: 'planner' as const };
    expect(roleName(german, member, [planner, member])).toBe('Mitglied (Vorlage)');
    expect(roleName(german, planner, [planner, member])).toBe('Mitglied');
  });
});

describe('principalName and scopeName', () => {
  const names = {
    member: (id: string) =>
      id === 'u-bob' ? { display_name: 'Bob', email: 'bob@x.example', disabled: false } : undefined,
    group: (id: string) => GROUPS.find((group) => group.id === id),
    groups: GROUPS,
    workspace: (id: string) => WORKSPACES.find((workspace) => workspace.id === id),
    workspaces: WORKSPACES,
    role: () => undefined,
    roles: [],
    cut: false,
  };

  it('names everyone, groups and members, and those that are gone', () => {
    expect(principalName(t, names, { kind: 'everyone', id: null })).toBe('app.names.everyone');
    expect(principalName(t, names, { kind: 'group', id: 'g-crew' })).toBe('Crew');
    expect(principalName(t, names, { kind: 'group', id: 'g-gone' })).toBe('app.names.formerGroup');
    expect(principalName(t, names, { kind: 'user', id: 'u-bob' })).toBe('Bob');
    expect(principalName(t, names, { kind: 'user', id: 'u-gone' })).toBe('app.names.formerMember');
  });

  it('names the whole organization, a workspace, and one the admin cannot see', () => {
    expect(scopeName(t, names, null)).toBe('app.names.wholeOrganization');
    expect(scopeName(t, names, 'w-team')).toBe('Team');
    expect(scopeName(t, names, 'w-secret')).toBe('app.names.hiddenWorkspace');
  });
});
