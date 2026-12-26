/**
 * Who administers the organization: those a role with `tenant.admin` is given to for the whole organization, themself,
 * through a group they're in or as everyone.
 */
import type { MemberOut } from '../api/types';
import type { RoleAssignmentOut, RoleOut } from './names';

/** "Administer the organization": its permission. */
export const ADMINISTER = 'tenant.admin';

export interface Administration {
  /** What gives it to them alone, which can be taken away from them. */
  own: readonly RoleAssignmentOut[];
  /** The groups that give it to them, by id. */
  groups: readonly string[];
  /** Whether everyone has it. */
  everyone: boolean;
}

/** How `member` administers the organization, by the roles `given`; null when they don't. */
export function administrationOf(
  member: Pick<MemberOut, 'id' | 'groups'>,
  given: readonly RoleAssignmentOut[],
): Administration | null {
  const admins = given.filter((item) => !item.workspace_id && item.role.permissions.includes(ADMINISTER));
  const own = admins.filter(({ principal }) => principal.kind === 'user' && principal.id === member.id);
  const groups = member.groups.filter((id) =>
    admins.some(({ principal }) => principal.kind === 'group' && principal.id === id),
  );
  const everyone = admins.some(({ principal }) => principal.kind === 'everyone');
  return own.length > 0 || groups.length > 0 || everyone ? { own, groups, everyone } : null;
}

/** The role that makes someone an administrator: of several with the permission a preset, the owner's before others. */
export function administratorRole(roles: readonly RoleOut[]): RoleOut | undefined {
  const found = roles.filter((role) => role.permissions.includes(ADMINISTER));
  return found.find((role) => role.preset === 'owner') ?? found.find((role) => role.preset) ?? found[0];
}
