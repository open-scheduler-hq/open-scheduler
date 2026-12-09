/**
 * What the workspace's page needs for balances (M8 plan decision 30): whether the workspace has quotas and, if so, the
 * person's own resource in its tree (the first of theirs it holds). Nothing shows when any read fails: balances are an
 * extra, never a reason for the page to fail.
 */
import { unwrap } from '../api/problems';
import { useApi } from '../api/use-api';
import { useClients } from '../session/session';

export interface WorkspaceBalances {
  /** The workspace has a quota, so a booking's balances are worth showing. */
  quotas: boolean;
  /** The person's own resource in the workspace's tree, or null. */
  own: string | null;
}

const NONE: WorkspaceBalances = { quotas: false, own: null };

export function useWorkspaceBalances(workspaceId: string): WorkspaceBalances {
  const { library } = useClients();
  const state = useApi(
    async (signal): Promise<WorkspaceBalances> => {
      try {
        const quotas = await unwrap(
          library.GET('/v1/quotas', { params: { query: { workspace_id: workspaceId, limit: 1 } }, signal }),
        );
        if (quotas.items.length === 0) return NONE;
        const me = await unwrap(library.GET('/v1/me', { signal }));
        const [mine, nodes] = await Promise.all([
          unwrap(library.GET('/v1/resources', { params: { query: { user_id: me.user.id, limit: 100 } }, signal })),
          unwrap(
            library.GET('/v1/workspaces/{workspace_id}/nodes', {
              params: { path: { workspace_id: workspaceId } },
              signal,
            }),
          ),
        ]);
        const inTree = new Set(nodes.map((node) => node.resource_id).filter(Boolean));
        return { quotas: true, own: mine.items.find((resource) => inTree.has(resource.id))?.id ?? null };
      } catch (error) {
        if (signal.aborted) throw error;
        return NONE;
      }
    },
    [library, workspaceId],
  );
  return state.data ?? NONE;
}
