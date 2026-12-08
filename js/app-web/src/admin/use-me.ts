/**
 * Whether the person may administer an organization (part G plan, decision 2): the library's `GET /v1/me` in it says
 * `tenant_admin`. `admin` is null while it's read and when it can't be (then `problem` says why).
 */
import type { Problem } from '@open-scheduler/core';
import { unwrap } from '../api/problems';
import { useApi } from '../api/use-api';
import { useClients } from '../session/session';
import { readCatalog } from './catalog';

export function useTenantAdmin(organization: string | null): {
  admin: boolean | null;
  problem: Problem | null;
  reread(): void;
} {
  const { library } = useClients();
  const state = useApi(
    async (signal) => (organization ? (await unwrap(library.GET('/v1/me', { signal }))).tenant_admin : false),
    [library, organization],
  );
  return {
    admin: state.loading && state.data === undefined ? null : (state.data ?? null),
    problem: state.problem,
    reread: state.reload,
  };
}

/**
 * Whom the person administers in an organization (part H2 plan, decision 3): the organization (`tenant`, from
 * `GET /v1/me`), or else the workspaces whose actions include `admin` (every page of
 * `GET /v1/workspaces?include=actions`, read only when `tenant` is false, so the organization's admins wait on nothing
 * new). `scope` is null while it's read and when it can't be (then `problem` says why).
 */
export interface AdminScope {
  tenant: boolean;
  /** The workspaces they administer, by id; not read (empty) for the organization's admins. */
  workspaces: readonly string[];
}

export function useAdminScope(organization: string | null): {
  scope: AdminScope | null;
  problem: Problem | null;
  reread(): void;
} {
  const { library } = useClients();
  const state = useApi(
    async (signal): Promise<AdminScope> => {
      if (!organization) return { tenant: false, workspaces: [] };
      if ((await unwrap(library.GET('/v1/me', { signal }))).tenant_admin) return { tenant: true, workspaces: [] };
      const { actions } = await readCatalog(library, signal, { workspaces: true });
      const workspaces = Object.entries(actions)
        .filter(([, allowed]) => allowed.includes('admin'))
        .map(([id]) => id);
      return { tenant: false, workspaces };
    },
    [library, organization],
  );
  return {
    scope: state.loading && state.data === undefined ? null : (state.data ?? null),
    problem: state.problem,
    reread: state.reload,
  };
}
