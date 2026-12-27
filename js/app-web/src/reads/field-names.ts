/**
 * The names of what a resource's fields keep by its id, for `fieldValueText`: the resources a `resource` field refers
 * to, and the locations of `products.location`, which only the products plugin has. One that can't be read has none.
 */
import type { ApiClient, FieldDef, Resource } from '@open-scheduler/core';
import type { ProductsClient } from '../api/clients';
import { unwrap } from '../api/problems';

const LOCATION = 'products.location';

export async function readFieldNames(
  library: ApiClient,
  products: ProductsClient,
  defs: readonly FieldDef[],
  fields: Resource['fields'],
  signal: AbortSignal,
): Promise<ReadonlyMap<string, string>> {
  const names = new Map<string, string>();
  const kept = (type: string) =>
    new Set(
      defs
        .filter((def) => def.type === type)
        .flatMap((def) => fields?.[def.key] ?? [])
        .filter((id): id is string => typeof id === 'string'),
    );
  const resources = [...kept('resource')].map(async (id) => {
    const found = await unwrap(
      library.GET('/v1/resources/{resource_id}', { params: { path: { resource_id: id } }, signal }),
    );
    names.set(`resource:${id}`, found.name);
  });
  const locations = async () => {
    if (kept(LOCATION).size === 0) return;
    const { items } = await unwrap(products.GET('/v1/plugins/products/locations', { signal }));
    for (const item of items) names.set(`${LOCATION}:${item.id}`, item.name);
  };
  await Promise.allSettled([...resources, locations()]);
  return names;
}
