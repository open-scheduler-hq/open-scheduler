/**
 * The organization's scheduling data a part H1 screen names (part H1 plan, Task 1): resource types, calendars and
 * workspaces, each read in full (`everyPage`: 200 a page, at most 50 pages; `cut` past that), the workspaces with
 * what the person may do in each (`include=actions`, every page's).
 */
import type { ApiClient } from '@open-scheduler/core';
import { unwrap } from '../api/problems';
import type { CalendarOut, ResourceTypeOut, WorkspaceOut } from '../api/types';
import { everyPage, PAGE } from './names';

export interface Catalog {
  resourceTypes: readonly ResourceTypeOut[];
  calendars: readonly CalendarOut[];
  workspaces: readonly WorkspaceOut[];
  /** What the person may do in each workspace, by its id (`admin` among them where they administer it). */
  actions: Readonly<Record<string, readonly string[]>>;
  cut: boolean;
}

export async function readCatalog(
  library: ApiClient,
  signal: AbortSignal,
  want: { resourceTypes?: boolean; calendars?: boolean; workspaces?: boolean },
): Promise<Catalog> {
  const none = Promise.resolve({ items: [], cut: false });
  const page = (cursor: string | null) => ({ limit: PAGE, ...(cursor ? { cursor } : {}) });
  const actions: Record<string, readonly string[]> = {};
  const [resourceTypes, calendars, workspaces] = await Promise.all([
    want.resourceTypes
      ? everyPage<ResourceTypeOut>((cursor) =>
          unwrap(library.GET('/v1/resource-types', { params: { query: page(cursor) }, signal })),
        )
      : none,
    want.calendars
      ? everyPage<CalendarOut>((cursor) =>
          unwrap(library.GET('/v1/calendars', { params: { query: page(cursor) }, signal })),
        )
      : none,
    want.workspaces
      ? everyPage<WorkspaceOut>(async (cursor) => {
          const answer = await unwrap(
            library.GET('/v1/workspaces', { params: { query: { ...page(cursor), include: 'actions' } }, signal }),
          );
          Object.assign(actions, answer.actions ?? {});
          return answer;
        })
      : none,
  ]);
  return {
    resourceTypes: resourceTypes.items,
    calendars: calendars.items,
    workspaces: workspaces.items,
    actions,
    cut: resourceTypes.cut || calendars.cut || workspaces.cut,
  };
}
