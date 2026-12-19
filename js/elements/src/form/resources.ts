/**
 * The form's resource picker (M5 spec §4.3 item 2): the workspace's tree as one list, groups as headings, searched by
 * name. Pure, so it's tested without a browser.
 */
import type { BookingType, Resource, Timeline, TreeNode } from '@open-scheduler/core';
import { resourcePicture } from '../views/resource-tooltip';

export interface PickerItem {
  /** The resource's id, or the group node's. */
  readonly id: string;
  readonly kind: 'group' | 'resource';
  readonly name: string;
  /** How deep in the tree: 0 at the top. */
  readonly depth: number;
  /** The ids of the items above it, nearest last. */
  readonly path: readonly string[];
  /** A resource's first picture, a file id (M8 part E): its thumbnail shows before the name. */
  readonly image?: string;
}

function byPosition(a: TreeNode, b: TreeNode): number {
  return a.position - b.position || a.id.localeCompare(b.id);
}

/**
 * The tree in order, as the timeline shows it: a node whose resource isn't in the read is left out with what's under it.
 * With `types` (a booking type's `resource_type_ids`, M10 spec §3.6), a resource of another type is left out unless the
 * booking holds it (`held`); one with something under it stays as a heading, by its node's id, so it can't be picked;
 * a heading left with nothing to pick under it goes. Without `types`, or with none, everything is listed.
 */
export function pickerItems(
  read: Pick<Timeline, 'nodes' | 'resources'> & Partial<Pick<Timeline, 'resource_types'>>,
  types: readonly string[] = [],
  held: readonly string[] = [],
): PickerItem[] {
  const pictures = read.resource_types ?? [];
  const resources = new Map(read.resources.map((resource) => [resource.id, resource]));
  const wanted = new Set(types);
  const kept = new Set(held);
  const children = new Map<string | null, TreeNode[]>();
  for (const node of read.nodes) {
    const siblings = children.get(node.parent_id) ?? [];
    siblings.push(node);
    children.set(node.parent_id, siblings);
  }
  const items: PickerItem[] = [];
  const walk = (parent: string | null, path: readonly string[]) => {
    for (const node of [...(children.get(parent) ?? [])].sort(byPosition)) {
      let item: PickerItem;
      if (node.resource_id === null) {
        item = { id: node.id, kind: 'group', name: node.label ?? '', depth: path.length, path };
      } else {
        const resource = resources.get(node.resource_id);
        if (!resource) continue;
        if (wanted.size > 0 && !wanted.has(resource.resource_type_id) && !kept.has(resource.id)) {
          item = { id: node.id, kind: 'group', name: resource.name, depth: path.length, path };
        } else {
          const image = resourcePicture(resource, pictures);
          item = {
            id: resource.id,
            kind: 'resource',
            name: resource.name,
            depth: path.length,
            path,
            ...(image ? { image } : {}),
          };
        }
      }
      items.push(item);
      walk(node.id, [...path, item.id]);
    }
  };
  walk(null, []);
  if (wanted.size === 0) return items;
  const under = new Set(items.filter((item) => item.kind === 'resource').flatMap((item) => item.path));
  return items.filter((item) => item.kind === 'resource' || under.has(item.id));
}

/** Lower case without accents, so "ben" finds "Bén". */
function folded(text: string): string {
  return text
    .normalize('NFD')
    .replace(/\p{Mn}/gu, '')
    .toLowerCase();
}

/**
 * The items whose name holds `text` (any case, any accents), with the headings above them and everything under a
 * matching item; all of them for no text.
 */
export function matching(items: readonly PickerItem[], text: string): PickerItem[] {
  const wanted = folded(text.trim());
  if (wanted === '') return [...items];
  const hits = new Set(items.filter((item) => folded(item.name).includes(wanted)).map((item) => item.id));
  const kept = new Set<string>();
  for (const item of items) {
    if (hits.has(item.id) || item.path.some((id) => hits.has(id))) {
      kept.add(item.id);
      for (const id of item.path) kept.add(id);
    }
  }
  return items.filter((item) => kept.has(item.id));
}

/**
 * Whether a picked resource shows a row for its amount: not when there's nothing to choose, that is a capacity of 1
 * and a type whose default amount is empty or 1.
 */
export function amountShown(
  resource: Pick<Resource, 'capacity'>,
  type: Pick<BookingType, 'default_amount'> | undefined,
) {
  const amount = type?.default_amount ?? null;
  return !(resource.capacity === 1 && (amount === null || amount === 1));
}

/**
 * Why a resource is marked in the picker (M8 spec §2.5): a rejecting `allowed_users` rule can't book it (unless the
 * user may override the rules), a warning one will warn; never disabled, so an override stays possible.
 */
export function refusalText(
  reject: boolean | undefined,
): 'ui.form.refused_reject' | 'ui.form.refused_warn' | undefined {
  if (reject === undefined) return undefined;
  return reject ? 'ui.form.refused_reject' : 'ui.form.refused_warn';
}
