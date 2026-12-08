/**
 * The names of a workspace's resources (part H2 plan, decision 4): every page of the organization's resources, and
 * when that read is cut short, the wanted ones it missed one by one, so no tree entry reads as unnamed. A resource
 * that can't be read (gone) is left out; the page says so in its place.
 */
import type { ApiClient } from '@open-scheduler/core';
import { problemOf, unwrap } from '../api/problems';
import { RESOURCES_PAGE } from '../reads/names';
import { everyPage } from './names';

/** `ids`, each read alone; those that can't be read (a 404) are left out. */
export async function readEachResource(
  library: ApiClient,
  signal: AbortSignal,
  ids: readonly string[],
): Promise<Map<string, string>> {
  const found = await Promise.all(
    ids.map(async (resource_id) => {
      try {
        const resource = await unwrap(
          library.GET('/v1/resources/{resource_id}', { params: { path: { resource_id } }, signal }),
        );
        return [resource.id, resource.name] as const;
      } catch (error) {
        if (problemOf(error).problem.status === 404) return null;
        throw error;
      }
    }),
  );
  return new Map(found.filter((item) => item !== null));
}

export async function readResourceNames(
  library: ApiClient,
  signal: AbortSignal,
  wanted: readonly string[],
): Promise<Map<string, string>> {
  const { items, cut } = await everyPage((cursor) =>
    unwrap(
      library.GET('/v1/resources', {
        params: { query: { limit: RESOURCES_PAGE, ...(cursor ? { cursor } : {}) } },
        signal,
      }),
    ),
  );
  const names = new Map(items.map((resource) => [resource.id, resource.name]));
  const missed = cut ? [...new Set(wanted)].filter((id) => !names.has(id)) : [];
  for (const [id, name] of await readEachResource(library, signal, missed)) names.set(id, name);
  return names;
}
