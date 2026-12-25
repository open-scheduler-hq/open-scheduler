/**
 * A workspace's tree as rows, and where a move or a drop puts an entry: the server's answer before it is asked. Apart
 * from the page (tree.tsx), as Equipment's catalogue and the blocked periods read a tree too.
 */
import type { NodeOut } from '../api/types';

export interface TreeRow {
  node: NodeOut;
  depth: number;
  /** The group's label, or the resource's name ('' when it can't be read). */
  name: string;
  group: boolean;
}

export type Move = 'up' | 'down' | 'in' | 'out';

/** Where a move puts an entry: its parent (null: the top) and its position among the parent's other entries. */
export interface Place {
  parent_id: string | null;
  position: number;
}

interface Shape {
  byId: Map<string, NodeOut>;
  /** Each parent's entries (null: the top), in the server's order: position, then id. */
  children: Map<string | null, NodeOut[]>;
  parentOf(node: NodeOut): string | null;
}

export function shapeOf(nodes: readonly NodeOut[]): Shape {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  // An entry whose parent isn't in the list (it can't happen on the server) shows at the top rather than nowhere.
  const parentOf = (node: NodeOut) => (node.parent_id !== null && byId.has(node.parent_id) ? node.parent_id : null);
  const children = new Map<string | null, NodeOut[]>();
  for (const node of nodes) {
    const parent = parentOf(node);
    const list = children.get(parent);
    if (list) list.push(node);
    else children.set(parent, [node]);
  }
  for (const list of children.values()) {
    list.sort((a, b) => a.position - b.position || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  }
  return { byId, children, parentOf };
}

export function treeRows(nodes: readonly NodeOut[], names: ReadonlyMap<string, string>): TreeRow[] {
  const { children } = shapeOf(nodes);
  const rows: TreeRow[] = [];
  const seen = new Set<string>();
  const walk = (parent: string | null, depth: number) => {
    for (const node of children.get(parent) ?? []) {
      if (seen.has(node.id)) continue;
      seen.add(node.id);
      const name = node.resource_id === null ? (node.label ?? '') : (names.get(node.resource_id) ?? '');
      rows.push({ node, depth, name, group: node.resource_id === null });
      walk(node.id, depth + 1);
    }
  };
  walk(null, 0);
  return rows;
}

export function moveTarget(nodes: readonly NodeOut[], id: string, move: Move): Place | null {
  const shape = shapeOf(nodes);
  const node = shape.byId.get(id);
  if (!node) return null;
  const parent = shape.parentOf(node);
  const siblings = shape.children.get(parent) ?? [];
  const index = siblings.findIndex((item) => item.id === id);
  if (move === 'up') return index > 0 ? { parent_id: parent, position: index - 1 } : null;
  if (move === 'down') return index < siblings.length - 1 ? { parent_id: parent, position: index + 1 } : null;
  if (move === 'in') {
    const above = siblings[index - 1];
    return above ? { parent_id: above.id, position: (shape.children.get(above.id) ?? []).length } : null;
  }
  if (parent === null) return null;
  const parentNode = shape.byId.get(parent);
  if (!parentNode) return null;
  const grandparent = shape.parentOf(parentNode);
  const uncles = shape.children.get(grandparent) ?? [];
  return { parent_id: grandparent, position: uncles.findIndex((item) => item.id === parent) + 1 };
}

/** Whether `target` is `ancestor` or lies under it. */
function within(shape: Shape, target: string, ancestor: string): boolean {
  let current: string | null = target;
  for (let steps = 0; current !== null && steps <= shape.byId.size; steps += 1) {
    if (current === ancestor) return true;
    const node = shape.byId.get(current);
    current = node ? shape.parentOf(node) : null;
  }
  return false;
}

export function dropTarget(
  nodes: readonly NodeOut[],
  id: string,
  target: string | null,
  into: boolean,
): Place | { cycle: true } | null {
  if (target === id && !into) return null;
  const shape = shapeOf(nodes);
  if (target !== null && within(shape, target, id)) return { cycle: true };
  const others = (parent: string | null) => (shape.children.get(parent) ?? []).filter((item) => item.id !== id);
  if (target === null) return { parent_id: null, position: others(null).length };
  if (into) return { parent_id: target, position: others(target).length };
  const targetNode = shape.byId.get(target);
  if (!targetNode) return null;
  const parent = shape.parentOf(targetNode);
  return { parent_id: parent, position: others(parent).findIndex((item) => item.id === target) };
}
