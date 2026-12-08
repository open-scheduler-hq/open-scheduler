/**
 * Whether the person may administer an organization (part G plan, decision 2): the library's `GET /v1/me` in it says
 * `tenant_admin`. `admin` is null while it's read and when it can't be (then `problem` says why).
 */
import type { Problem } from '@open-scheduler/core';
import { unwrap } from '../api/problems';
import { useApi } from '../api/use-api';
import { useClients } from '../session/session';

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
