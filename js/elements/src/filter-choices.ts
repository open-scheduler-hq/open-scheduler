/** What a view's filter panel offers, from its read (M5 spec §8.2). */
import { type Filter, filterFields, principalKey, type Timeline } from '@open-scheduler/core';
import type { FilterChoices } from './filter-panel';

/**
 * The fields of the tree's resource types and the workspace's booking types. Where the page limits the rows to
 * `resources`, only what those rows have: their types' fields, and of each the values they hold, so nothing the panel
 * offers stands for a row the page left out. A value the filter names already stays, or the next tick would drop it.
 */
export function filterChoices(
  read: Timeline | undefined,
  resources: readonly string[] = [],
  filter: Filter = {},
): FilterChoices {
  if (!read) return { fields: [], types: [] };
  const types = read.booking_types;
  if (resources.length === 0) return { fields: filterFields(read), types };
  const shown = new Set(resources);
  const nodes = read.nodes.filter((node) => node.resource_id !== null && shown.has(node.resource_id));
  const inTree = new Set(nodes.map((node) => node.resource_id));
  const rows = read.resources.filter((resource) => inTree.has(resource.id));
  const fields = filterFields({ ...read, nodes }).flatMap((field) => {
    const kept = filter.fields?.[field.key];
    const held = new Set<unknown>(kept);
    for (const row of rows) {
      const value = row.fields[field.key];
      for (const item of Array.isArray(value) ? value : [value]) held.add(principalKey(item) ?? item);
    }
    const options = field.options.filter((option) => held.has(option.value));
    return options.length > 0 || kept ? [{ ...field, options }] : []; // no row has any: nothing to pick by
  });
  return { fields, types };
}
