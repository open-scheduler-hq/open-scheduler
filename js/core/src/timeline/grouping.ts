/**
 * The rows of a grouping (M5 spec §9): the workspace tree, one group per option of a resource field, or a flat list.
 * Resource rows keep their resource ids in every grouping, so bookings, ranges and live changes find them.
 */
import type { Timeline, TreeNode } from '../api/types';
import { type FilterField, filterFields } from './filter';
import type { ResourceRow } from './mapping';

/** `tree` (the default), `none`, or the key of a field of `filterFields`. */
export type GroupBy = string;

function byPosition(a: TreeNode, b: TreeNode): number {
  return a.position - b.position || a.id.localeCompare(b.id);
}

type Resource = Timeline['resources'][number];

function resourceRow(resource: Resource, nodeId: string): ResourceRow {
  return {
    id: resource.id,
    name: resource.name,
    nodeId,
    resourceId: resource.id,
    bookable: true,
    expanded: true,
    capacity: resource.capacity,
    fields: { ...resource.fields },
    userId: resource.user_id ?? null,
  };
}

function groupRow(id: string, name: string, children: ResourceRow[]): ResourceRow {
  return {
    id,
    name,
    nodeId: id,
    resourceId: null,
    bookable: false,
    expanded: true,
    fields: {},
    userId: null,
    children,
  };
}

/** The workspace's tree as rows. */
export function treeRows(timeline: Timeline): ResourceRow[] {
  const resources = new Map(timeline.resources.map((resource) => [resource.id, resource]));
  const children = new Map<string | null, TreeNode[]>();
  for (const node of timeline.nodes) {
    const siblings = children.get(node.parent_id) ?? [];
    siblings.push(node);
    children.set(node.parent_id, siblings);
  }

  function rows(parentId: string | null): ResourceRow[] {
    const result: ResourceRow[] = [];
    for (const node of (children.get(parentId) ?? []).sort(byPosition)) {
      const below = rows(node.id);
      if (node.resource_id === null) {
        result.push(groupRow(node.id, node.label ?? '', below));
        continue;
      }
      const resource = resources.get(node.resource_id);
      if (!resource) continue;
      result.push({ ...resourceRow(resource, node.id), ...(below.length > 0 ? { children: below } : {}) });
    }
    return result;
  }

  return rows(null);
}

/** The tree's resources, each once (its first node), by name. */
function treeResources(timeline: Timeline): ResourceRow[] {
  const seen = new Map<string, ResourceRow>();
  const walk = (rows: readonly ResourceRow[]) => {
    for (const row of rows) {
      if (row.resourceId !== null && !seen.has(row.id)) {
        const { children: _children, ...flat } = row;
        seen.set(row.id, flat);
      }
      walk(row.children ?? []);
    }
  };
  walk(treeRows(timeline));
  return [...seen.values()].sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
}

/** The fields a grouping may use: `filterFields` without lists (multiple selects, principals; M8 spec §2.2). */
export function groupingFields(timeline: Timeline): FilterField[] {
  return filterFields(timeline).filter((field) => field.multiple !== true);
}

/** The grouping to use: `tree` for one that names no field of `fields` (a private one included). */
export function knownGrouping(groupBy: string, fields: readonly FilterField[]): GroupBy {
  if (groupBy === 'tree' || groupBy === 'none') return groupBy;
  return fields.some((field) => field.key === groupBy) ? groupBy : 'tree';
}

/**
 * The rows for `groupBy`. A field gives a group per option in its order, then a group for each value that isn't an
 * option, then "No <label>" (`noValue`) for resources without one; empty groups don't show.
 */
export function groupRows(timeline: Timeline, groupBy: GroupBy, noValue: (label: string) => string): ResourceRow[] {
  const fields = groupingFields(timeline);
  const grouping = knownGrouping(groupBy, fields);
  if (grouping === 'tree') return treeRows(timeline);
  const resources = treeResources(timeline);
  if (grouping === 'none') return resources;
  const field = fields.find((candidate) => candidate.key === grouping);
  if (!field) return treeRows(timeline);
  const groups = new Map<string, { label: string; rows: ResourceRow[] }>(
    field.options.map((option) => [option.value, { label: option.label, rows: [] }]),
  );
  const none: ResourceRow[] = [];
  for (const row of resources) {
    const value = row.fields[field.key];
    if (value === undefined || value === null || value === '') {
      none.push(row);
      continue;
    }
    const key = String(value);
    const group = groups.get(key) ?? { label: key, rows: [] };
    groups.set(key, group);
    group.rows.push(row);
  }
  const rows = [...groups]
    .filter(([, group]) => group.rows.length > 0)
    .map(([value, group]) => groupRow(`group:${field.key}:${value}`, group.label, group.rows));
  if (none.length > 0) rows.push(groupRow(`group:${field.key}:`, noValue(field.label), none));
  return rows;
}
