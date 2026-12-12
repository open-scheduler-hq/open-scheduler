/**
 * The names an admin page shows (part G plan, decision 4), read once: every member (pages of 200, at most 50; past
 * that `cut`), the groups, the roles and the workspaces the admin can see; and naming an assignment's principal and
 * scope with them, including those that are gone or hidden.
 */
import type { Schemas, Workspace } from '@open-scheduler/core';
import type { Clients } from '../api/clients';
import { unwrap } from '../api/problems';
import type { GroupOut, MemberOut } from '../api/types';

export type RoleOut = Schemas['RoleOut'];
export type PrincipalOut = Schemas['PrincipalOut'];
export type RoleAssignmentOut = Schemas['RoleAssignmentOut'];

export const PAGE = 200;
export const MAX_PAGES = 50;

export interface MemberName {
  display_name: string;
  email: string;
  disabled: boolean;
}

export interface AdminNames {
  member(id: string): MemberName | undefined;
  group(id: string): GroupOut | undefined;
  groups: readonly GroupOut[];
  workspace(id: string): { id: string; name: string } | undefined;
  workspaces: readonly { id: string; name: string }[];
  role(id: string): RoleOut | undefined;
  roles: readonly RoleOut[];
  /** A list stopped at its page limit. */
  cut: boolean;
  /** The groups weren't read (an admin of a workspace only): a group is "A group", not a former one. */
  groupsHidden?: boolean;
}

export interface Wanted {
  members?: boolean;
  /** The members' names from the people list (active members, display names only), for those who can't read members. */
  people?: boolean;
  groups?: boolean;
  workspaces?: boolean;
  roles?: boolean;
}

/** Every page of a paged read, up to `MAX_PAGES`; `cut` when there was more. */
export async function everyPage<T>(
  read: (cursor: string | null) => Promise<{ items: T[]; next_cursor?: string | null }>,
): Promise<{ items: T[]; cut: boolean }> {
  const items: T[] = [];
  let cursor: string | null = null;
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const answer = await read(cursor);
    items.push(...answer.items);
    cursor = answer.next_cursor ?? null;
    if (cursor === null) return { items, cut: false };
  }
  return { items, cut: true };
}

export async function readAdminNames(clients: Clients, signal: AbortSignal, want: Wanted): Promise<AdminNames> {
  const { app, library } = clients;
  const none = Promise.resolve({ items: [], cut: false });
  const [members, groups, workspaces, roles] = await Promise.all([
    want.members
      ? everyPage<MemberOut>(async (cursor) =>
          unwrap(
            app.GET('/v1/organization/members', {
              params: { query: { limit: PAGE, ...(cursor ? { cursor } : {}) } },
              signal,
            }),
          ),
        )
      : want.people
        ? everyPage(async (cursor) =>
            unwrap(
              app.GET('/v1/organization/people', {
                params: { query: { limit: PAGE, ...(cursor ? { cursor } : {}) } },
                signal,
              }),
            ),
          ).then(({ items, cut }) => ({
            items: items.map((person) => ({
              id: person.id,
              display_name: person.display_name,
              email: '',
              disabled: false,
            })),
            cut,
          }))
        : none,
    want.groups
      ? unwrap(app.GET('/v1/organization/groups', { signal })).then((page) => ({ items: page.items, cut: false }))
      : none,
    want.workspaces
      ? everyPage<Workspace>(async (cursor) =>
          unwrap(
            library.GET('/v1/workspaces', {
              params: { query: { limit: PAGE, ...(cursor ? { cursor } : {}) } },
              signal,
            }),
          ),
        )
      : none,
    want.roles
      ? everyPage<RoleOut>(async (cursor) =>
          unwrap(
            library.GET('/v1/roles', { params: { query: { limit: PAGE, ...(cursor ? { cursor } : {}) } }, signal }),
          ),
        )
      : none,
  ]);
  return namesOf({
    members: members.items as MemberOut[],
    groups: groups.items as GroupOut[],
    workspaces: (workspaces.items as Workspace[]).map((workspace) => ({ id: workspace.id, name: workspace.name })),
    roles: roles.items as RoleOut[],
    cut: members.cut || workspaces.cut || roles.cut,
    groupsHidden: !want.groups,
  });
}

/** Names over lists already read. */
export function namesOf(lists: {
  members?: readonly MemberOut[];
  groups?: readonly GroupOut[];
  workspaces?: readonly { id: string; name: string }[];
  roles?: readonly RoleOut[];
  cut?: boolean;
  groupsHidden?: boolean;
}): AdminNames {
  const members = new Map(
    (lists.members ?? []).map((member) => [
      member.id,
      { display_name: member.display_name, email: member.email, disabled: member.disabled },
    ]),
  );
  const groups = lists.groups ?? [];
  const workspaces = lists.workspaces ?? [];
  const roles = lists.roles ?? [];
  return {
    member: (id) => members.get(id),
    group: (id) => groups.find((group) => group.id === id),
    groups,
    workspace: (id) => workspaces.find((workspace) => workspace.id === id),
    workspaces,
    role: (id) => roles.find((role) => role.id === id),
    roles,
    cut: lists.cut ?? false,
    groupsHidden: lists.groupsHidden ?? false,
  };
}

type Translate = (key: string, values?: Record<string, unknown>) => string;

/** The names the library gives the preset roles it makes: a copy of `PRESET_NAMES` in its `permissions.py` (a test
 *  compares them), since the API doesn't give them. */
export const PRESET_DEFAULTS: Readonly<Record<string, string>> = {
  viewer: 'Viewer',
  member: 'Member',
  planner: 'Planner',
  approver: 'Approver',
  admin: 'Admin',
  owner: 'Owner',
};

/**
 * A role's name in the language shown: a preset role that keeps the English name the library gave it reads as its
 * preset's name (`app.roles.preset.*`); a renamed one, or a role of the organization's own, as it's named (docs
 * review, finding I-11). When another of `roles`, those it's shown among, reads the same, the translated one says it's
 * the preset.
 */
export function roleName(t: Translate, role: NamedRole, roles: readonly NamedRole[]): string {
  const name = readAs(t, role);
  if (name === role.name) return name;
  const taken = roles.some((other) => other.id !== role.id && readAs(t, other) === name);
  return taken ? t('app.roles.presetNamed', { name }) : name;
}

type NamedRole = Pick<RoleOut, 'id' | 'name' | 'preset'>;

function readAs(t: Translate, role: NamedRole): string {
  return role.preset && PRESET_DEFAULTS[role.preset] === role.name ? t(`app.roles.preset.${role.preset}`) : role.name;
}

/** A member's name, else their email. */
export function memberName(member: Pick<MemberName, 'display_name' | 'email'>): string {
  return member.display_name || member.email;
}

/** Who an assignment is for: everyone, a group or a member, or one that's gone. */
export function principalName(t: Translate, names: AdminNames, principal: PrincipalOut): string {
  if (principal.kind === 'everyone') return t('app.names.everyone');
  if (principal.kind === 'group') {
    const group = principal.id ? names.group(principal.id) : undefined;
    if (group) return group.name;
    return t(names.groupsHidden ? 'app.names.aGroup' : 'app.names.formerGroup');
  }
  const member = principal.id ? names.member(principal.id) : undefined;
  return member ? memberName(member) : t('app.names.formerMember');
}

/** Where an assignment applies: the whole organization, a workspace, or one the admin can't see. */
export function scopeName(t: Translate, names: AdminNames, workspaceId: string | null | undefined): string {
  if (!workspaceId) return t('app.names.wholeOrganization');
  return names.workspace(workspaceId)?.name ?? t('app.names.hiddenWorkspace');
}
