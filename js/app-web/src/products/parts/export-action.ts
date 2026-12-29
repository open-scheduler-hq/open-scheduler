/**
 * The `csv` plugin's "Export CSV" where a page of the app has it as a button of its own (Rooms, All bookings): the
 * action as its plugin, or a host's under the same id, has it in a toolbar, and the file it asks for.
 */
import type { ApiClient } from '@open-scheduler/core';

/** The action's id in the registry. */
export const EXPORT = 'csv.export';

/** Where it gets the file. */
const FILE = '/v1/plugins/csv/bookings';

type Send = (path: string, init?: object) => Promise<unknown>;

/**
 * `client` whose file of bookings has the rows of `resources` only; all else goes as it is. They are sent in the
 * request's body: an address has no room for the ids of some hundred items.
 */
export function exportOnly(client: ApiClient, resources: readonly string[]): ApiClient {
  const get = client.GET as unknown as Send;
  const post = client.POST as unknown as Send;
  const GET: Send = (path, init) =>
    path === FILE ? post(path, { ...init, body: { resource_ids: resources } }) : get(path, init);
  return { ...client, GET: GET as unknown as ApiClient['GET'] };
}
