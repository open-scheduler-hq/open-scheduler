/**
 * Whose a quota's balances, grants and allowances are (part H2 plan, decision 8): `per: resource`, any of the
 * organization's resources (named from every page of them, the tree's read one by one past a cut read), marked when
 * it isn't in this workspace's tree, and offered for new grants from the tree; `per: user`, a person, named from the
 * members for the organization's admins (disabled ones too) or else from the people list (active members), and
 * chosen by name; `per: workspace`, the one subject `""`, the whole workspace. A subject not found says so.
 */
import type { Clients } from '../api/clients';
import { unwrap } from '../api/problems';
import type { QuotaOut } from '../api/types';
import { everyPage, memberName, PAGE } from './names';
import { readResourceNames } from './resource-names';

type Translate = (key: string, values?: Record<string, unknown>) => string;

export interface Subjects {
  per: QuotaOut['per'];
  /** The choices for a new grant: the tree's resources by name (`per: resource`); empty otherwise. */
  options: readonly { value: string; label: string }[];
  /** A subject's name, with its mark, or what says it's gone. */
  name(subject: string): string;
  /** Whether the subject was found (else its row shows its id as a title). */
  found(subject: string): boolean;
}

export async function readSubjects(
  clients: Clients,
  signal: AbortSignal,
  quota: QuotaOut,
  workspaceId: string,
  tenantAdmin: boolean,
  t: Translate,
): Promise<Subjects> {
  const { app, library } = clients;
  if (quota.per === 'workspace') {
    return { per: quota.per, options: [], name: () => t('app.quotas.wholeWorkspace'), found: () => true };
  }
  if (quota.per === 'user') {
    const people = tenantAdmin
      ? (
          await everyPage((cursor) =>
            unwrap(
              app.GET('/v1/organization/members', {
                params: { query: { limit: PAGE, ...(cursor ? { cursor } : {}) } },
                signal,
              }),
            ),
          )
        ).items.map((member) => [member.id, memberName(member)] as const)
      : (
          await everyPage((cursor) =>
            unwrap(
              app.GET('/v1/organization/people', {
                params: { query: { limit: PAGE, ...(cursor ? { cursor } : {}) } },
                signal,
              }),
            ),
          )
        ).items.map((person) => [person.id, person.display_name] as const);
    const names = new Map(people);
    return {
      per: quota.per,
      options: [],
      name: (subject) => names.get(subject) ?? t('app.quotas.goneUser'),
      found: (subject) => names.has(subject),
    };
  }
  const nodes = await unwrap(
    library.GET('/v1/workspaces/{workspace_id}/nodes', { params: { path: { workspace_id: workspaceId } }, signal }),
  );
  const tree = new Set(nodes.flatMap((node) => (node.resource_id === null ? [] : [node.resource_id])));
  const names = await readResourceNames(library, signal, [...tree]);
  const options = [...tree]
    .filter((id) => names.has(id))
    .map((id) => ({ value: id, label: names.get(id) ?? id }))
    .sort((a, b) => a.label.localeCompare(b.label));
  return {
    per: quota.per,
    options,
    name: (subject) => {
      const name = names.get(subject);
      if (name === undefined) return t('app.quotas.goneResource');
      return tree.has(subject) ? name : t('app.quotas.notInTree', { name });
    },
    found: (subject) => names.has(subject),
  };
}
