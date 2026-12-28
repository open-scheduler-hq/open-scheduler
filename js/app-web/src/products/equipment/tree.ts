/**
 * Equipment's tree as the admin's pages read and change it (M10 spec §6.2, §6.3): its sites, groups and items in the
 * tree's order; every item of its categories, the retired ones (a list gives them as any other) and those of archived
 * categories too, so a category's count is right; and its groups' changes, each one write.
 */
import type { ApiClient } from '@open-scheduler/core';
import { formProblem } from '../../admin/refusal';
import { type Move, moveTarget } from '../../admin/tree-shape';
import type { ProductsClient } from '../../api/clients';
import { unwrap } from '../../api/problems';
import type { NodeOut, ResourceOut } from '../../api/types';
import { type ApiState, useApi } from '../../api/use-api';
import { readAll } from '../../reads/pages';
import { useClients } from '../../session/session';
import type { EquipmentData } from './data';

export interface EquipmentNode {
  id: string;
  /** Its parent's node; null at the top level, a site's or an item's there. */
  parentId: string | null;
  /** A group's (a site's) name; null for an item's node. */
  label: string | null;
  /** The item (or an account) the node places; null for a group. */
  resourceId: string | null;
  /** Its place among its siblings. */
  position: number;
  /** 0 at the top level. */
  depth: number;
}

export interface EquipmentItem {
  /** Its resource's id. */
  id: string;
  name: string;
  /** Its category's id (its resource type's). */
  categoryId: string;
  /** How many units it has. */
  capacity: number;
  fields: Record<string, unknown>;
  /** The last day it can be booked (retired after it), in Equipment's zone; null: always. */
  activeUntil: string | null;
  /** Its own mark "needs a qualification", beside its category's. */
  required: boolean;
  /** The names of the groups (or items) above it, the top one first; empty at the top level and outside the tree. */
  path: string[];
  externalId: string | null;
  description: string | null;
  /** Its own opening hours' calendar; null: it follows its category's or Equipment's. */
  calendarId: string | null;
  /** Its node in Equipment's tree; null when it is in no place of it. */
  node: string | null;
  /** When it was made (an instant): Reports count its open hours from that day on. */
  createdAt: string;
}

export interface EquipmentTree {
  /** Parents before their children, siblings by position (then id). */
  nodes: EquipmentNode[];
  /** By id: the items in the tree in its order, then the others in the order read (category by category). */
  items: Map<string, EquipmentItem>;
}

/** The library's largest page of resources. */
const PAGE = 1000;

function itemOf(resource: ResourceOut, required: boolean, path: string[], node: string | null): EquipmentItem {
  return {
    id: resource.id,
    name: resource.name,
    categoryId: resource.resource_type_id,
    capacity: Number(resource.capacity),
    fields: resource.fields,
    activeUntil: resource.active_until ?? null,
    required,
    path,
    externalId: resource.external_id,
    description: resource.description,
    calendarId: resource.calendar_id,
    node,
    createdAt: resource.created_at,
  };
}

/**
 * The tree of `nodes` and the items of `resources` that are of one of `data.allCategories`. A node with another
 * resource (an account) stays a node without an item; a node whose parent isn't in `nodes` is left out.
 */
export function buildTree(
  nodes: readonly NodeOut[],
  resources: readonly ResourceOut[],
  data: EquipmentData,
): EquipmentTree {
  const categories = new Set(data.allCategories.map((category) => category.id));
  const required = new Set(data.requiredItems);
  const known = new Map(
    resources
      .filter((resource) => categories.has(resource.resource_type_id))
      .map((resource) => [resource.id, resource]),
  );
  const children = new Map<string | null, NodeOut[]>();
  for (const node of nodes) {
    const siblings = children.get(node.parent_id);
    if (siblings) siblings.push(node);
    else children.set(node.parent_id, [node]);
  }
  for (const siblings of children.values()) {
    siblings.sort((a, b) => a.position - b.position || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  }
  const tree: EquipmentTree = { nodes: [], items: new Map() };
  const seen = new Set<string>();
  const visit = (parent: string | null, depth: number, path: string[]) => {
    for (const node of children.get(parent) ?? []) {
      if (seen.has(node.id)) continue;
      seen.add(node.id);
      tree.nodes.push({
        id: node.id,
        parentId: node.parent_id,
        label: node.label,
        resourceId: node.resource_id,
        position: node.position,
        depth,
      });
      const resource = node.resource_id === null ? undefined : known.get(node.resource_id);
      if (resource && !tree.items.has(resource.id)) {
        tree.items.set(resource.id, itemOf(resource, required.has(resource.id), path, node.id));
      }
      visit(node.id, depth + 1, [...path, node.label ?? resource?.name ?? '']);
    }
  };
  visit(null, 0, []);
  for (const resource of known.values()) {
    if (tree.items.has(resource.id)) continue;
    tree.items.set(resource.id, itemOf(resource, required.has(resource.id), [], null));
  }
  return tree;
}

export async function readEquipmentTree(
  library: ApiClient,
  workspace: string,
  data: EquipmentData,
  signal: AbortSignal,
): Promise<EquipmentTree> {
  const [nodes, ...lists] = await Promise.all([
    unwrap(
      library.GET('/v1/workspaces/{workspace_id}/nodes', { params: { path: { workspace_id: workspace } }, signal }),
    ),
    ...data.allCategories.map((category) =>
      readAll((cursor) =>
        unwrap(
          library.GET('/v1/resources', {
            params: { query: { resource_type_id: category.id, limit: PAGE, cursor } },
            signal,
          }),
        ),
      ),
    ),
  ]);
  return buildTree(nodes, lists.flat(), data);
}

/** Equipment's tree and its items, read again when `data` is (after its reload); without `data` yet, it is loading. */
export function useEquipmentTree(workspace: string, data: EquipmentData | undefined): ApiState<EquipmentTree> {
  const { library } = useClients();
  return useApi(
    (signal) => (data ? readEquipmentTree(library, workspace, data, signal) : new Promise<EquipmentTree>(() => {})),
    [library, workspace, data],
  );
}

/** Between a Place's names in a CSV file, as the core's import splits them (M10 spec §3.13). */
export const PLACE_SEPARATOR = ' / ';

/**
 * A group's name a Place would split: one holding " / ", or ending in " /" (which runs into the separator after it).
 * A bare "/", as in "I/O", is kept.
 */
export function splitsPlace(label: string): boolean {
  return label.includes(PLACE_SEPARATOR) || label.endsWith(PLACE_SEPARATOR.trimEnd());
}

/** Refused before anything is sent, at the form's `label`, when a Place would split the name. */
function checkLabel(label: string): void {
  if (splitsPlace(label)) throw formProblem([{ path: ['label'], code: 'app.equipment.tree.separator' }]);
}

/** A group named `label` last inside `parentId` (null: a site, at the top). */
export async function addGroup(
  library: ApiClient,
  workspace: string,
  parentId: string | null,
  label: string,
): Promise<NodeOut> {
  checkLabel(label);
  return unwrap(
    library.POST('/v1/workspaces/{workspace_id}/nodes', {
      params: { path: { workspace_id: workspace } },
      body: { label, parent_id: parentId },
    }),
  );
}

export async function renameGroup(library: ApiClient, nodeId: string, label: string): Promise<NodeOut> {
  checkLabel(label);
  return unwrap(library.PATCH('/v1/nodes/{node_id}', { params: { path: { node_id: nodeId } }, body: { label } }));
}

/**
 * Move a group or an item up, down, into the entry above (last) or out of its parent (after it), as Advanced's tree
 * does (`moveTarget`): one `PATCH`. Null, and nothing sent, when it can't move that way.
 */
export async function moveNode(
  library: ApiClient,
  nodes: readonly EquipmentNode[],
  nodeId: string,
  move: Move,
): Promise<NodeOut | null> {
  // `moveTarget` reads the ids, parents and positions only.
  const shaped = nodes.map((node) => ({
    id: node.id,
    workspace_id: '',
    parent_id: node.parentId,
    resource_id: node.resourceId,
    label: node.label,
    position: node.position,
  }));
  const place = moveTarget(shaped, nodeId, move);
  if (!place) return null;
  return unwrap(library.PATCH('/v1/nodes/{node_id}', { params: { path: { node_id: nodeId } }, body: place }));
}

/** Remove an empty group; one with entries is refused (409 `products.group_not_empty`, `entries`: how many). */
export async function removeGroup(products: ProductsClient, nodeId: string): Promise<void> {
  await unwrap(
    products.DELETE('/v1/plugins/products/equipment/groups/{node_id}', { params: { path: { node_id: nodeId } } }),
  );
}
