/**
 * Whose a quota's balances, grants and allowances are: `per: resource`, any of the
 * organization's resources (named from every page of them, the tree's read one by one past a cut read), marked when
 * it isn't in this workspace's tree, and offered for new grants from the tree; `per: user`, a person, named from the
 * members for the organization's admins (disabled ones too) or else from the people list (active members), and
 * chosen by name; `per: group`, one of the groups it covers, named through the library as in a field for people, by its
 * id where the host has no name for it, and marked once the quota doesn't cover it any more; `per: workspace`, the one subject `""`, the whole workspace. A
 * subject not found says so.
 */
import { ProblemError, principalSource } from '@open-scheduler/core';
import type { Clients } from '../api/clients';
import { ApiProblem, problemOf, unwrap } from '../api/problems';
import type { QuotaOut } from '../api/types';
import { everyPage, memberName, PAGE } from './names';
import { readResourceNames } from './resource-names';

type Translate = (key: string, values?: Record<string, unknown>) => string;

export interface Subjects {
  per: QuotaOut['per'];
  /** The choices for a new grant, by name: the tree's resources, the groups it covers; empty for the others. */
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
  if (quota.per === 'group') return groupsOf(clients, signal, quota, t);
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

/** What `read` gives; null where the server refuses it with this status. */
async function unless<T>(status: number, signal: AbortSignal, read: () => Promise<T>): Promise<T | null> {
  try {
    return await read();
  } catch (error) {
    if (signal.aborted) throw error;
    const refusal = error instanceof ProblemError ? new ApiProblem(error.problem) : problemOf(error);
    if (refusal.problem.status !== status) throw refusal;
    return null;
  }
}

/**
 * The groups a quota covers, and those taken out of it whose grants and allowances it keeps. Whoever may not look
 * groups up (no admin) gets no names here: their balances bring them. Where the host can't look groups up at all, the
 * balances' names stand for all to choose from, or else the ids.
 */
async function groupsOf(clients: Clients, signal: AbortSignal, quota: QuotaOut, t: Translate): Promise<Subjects> {
  const { library } = clients;
  const covered = quota.group_ids ?? [];
  const page = (cursor: string | null) => ({
    params: { path: { quota_id: quota.id }, query: { limit: PAGE, ...(cursor ? { cursor } : {}) } },
    signal,
  });
  /** Whose grants and allowances there are; a private type's only for whoever may see private details. */
  const kept = async () => {
    const [grants, allowances] = await Promise.all([
      everyPage((cursor) => unwrap(library.GET('/v1/quotas/{quota_id}/grants', page(cursor)))),
      everyPage((cursor) => unwrap(library.GET('/v1/quotas/{quota_id}/allowances', page(cursor)))),
    ]);
    return [...grants.items, ...allowances.items].map((entry) => entry.subject);
  };
  const found = async (): Promise<[string, string][]> => {
    const ids = [...new Set([...covered, ...((await unless(403, signal, kept)) ?? [])])];
    const groups = await principalSource(library).name(ids.map((id) => `group:${id}`));
    return groups.filter((group) => group.known).map((group) => [group.id, group.name]);
  };
  const brought = async (): Promise<[string, string][]> => {
    const balances = await everyPage((cursor) => unwrap(library.GET('/v1/quotas/{quota_id}/balances', page(cursor))));
    return balances.items.flatMap(({ subject, subject_name: name }) =>
      name && name !== subject ? [[subject, name] as [string, string]] : [],
    );
  };
  const looked = await unless(403, signal, async () => {
    const named = await unless(501, signal, found);
    return named ?? (await unless(403, signal, brought)) ?? [];
  });
  if (!looked) return { per: quota.per, options: [], name: (subject) => subject, found: () => false };
  const names = new Map(looked);
  const nameOf = (id: string) => names.get(id) ?? t('app.quotas.unknownGroup', { id });
  return {
    per: quota.per,
    options: covered.map((id) => ({ value: id, label: nameOf(id) })).sort((a, b) => a.label.localeCompare(b.label)),
    name: (subject) =>
      covered.includes(subject) ? nameOf(subject) : t('app.quotas.notCovered', { name: nameOf(subject) }),
    found: (subject) => names.has(subject),
  };
}
