/**
 * Who is away in a span (M10 spec §5.3), from the timeline's read, which holds what the reader may know: a colleague's
 * private leave only as its label. A private block doesn't say whether it's approved yet, so a private type that needs
 * approval counts as away while it waits; the presets' private type (Sick leave) needs none.
 */
import type { ApiClient, Schemas } from '@open-scheduler/core';
import { unwrap } from '../../api/problems';
import { daysOf } from './dates';

export type TimelineOut = Schemas['TimelineOut'];

export interface Away {
  personId: string;
  name: string;
  team: string | null;
  /** The leave type's name, or a private absence's label. */
  label: string;
  /** Their last day away, in the company's zone. */
  until: string;
  /** Not approved yet. */
  requested: boolean;
}

export interface Span {
  start: string;
  end: string;
}

export function readTimeline(
  library: ApiClient,
  workspace: string,
  span: Span,
  signal: AbortSignal,
): Promise<TimelineOut> {
  return unwrap(
    library.GET('/v1/workspaces/{workspace_id}/timeline', {
      params: { path: { workspace_id: workspace }, query: { from: span.start, to: span.end } },
      signal,
    }),
  );
}

/**
 * The people of `person`'s team, as the "most of a team away" rule counts them (M8 spec §2.4, scope `group`): everyone
 * under their group at any depth, its sub-teams too; for someone in none, the others in none. Empty for someone the
 * tree doesn't hold.
 */
function teamOf(nodes: TimelineOut['nodes'], person: string): ReadonlySet<string> {
  const group = nodes.find((node) => node.resource_id === person)?.parent_id;
  if (group === undefined) return new Set();
  if (group === null)
    return new Set(nodes.flatMap((node) => (node.parent_id || !node.resource_id ? [] : [node.resource_id])));
  const children = new Map<string, TimelineOut['nodes']>();
  for (const node of nodes) {
    if (node.parent_id) children.set(node.parent_id, [...(children.get(node.parent_id) ?? []), node]);
  }
  const found = new Set<string>();
  const stack = [group];
  for (let next = stack.pop(); next !== undefined; next = stack.pop()) {
    for (const child of children.get(next) ?? []) {
      if (child.resource_id) found.add(child.resource_id);
      stack.push(child.id);
    }
  }
  return found;
}

/** By name. `teamOf`: only the people in that person's team (`teamOf` above), without them. */
export function awayIn(read: TimelineOut, span: Span, options: { teamOf?: string } = {}): Away[] {
  const from = Date.parse(span.start);
  const to = Date.parse(span.end);
  const zone = read.workspace.time_zone;
  const nodes = new Map(read.nodes.flatMap((node) => (node.resource_id ? [[node.resource_id, node] as const] : [])));
  const names = new Map(read.resources.map((resource) => [resource.id, resource.name]));
  const labels = new Map(read.nodes.map((node) => [node.id, node.label ?? null]));
  const leave = new Map(read.booking_types.filter((type) => type.kind === 'leave').map((type) => [type.id, type.name]));
  const team = options.teamOf === undefined ? undefined : teamOf(read.nodes, options.teamOf);

  const found = new Map<string, Away>();
  const add = (
    item: { start: string; end: string; resources: readonly { resource_id: string }[] },
    label: string,
    requested: boolean,
  ) => {
    if (Date.parse(item.start) >= to || Date.parse(item.end) <= from) return;
    for (const { resource_id: personId } of item.resources) {
      const node = nodes.get(personId);
      const name = names.get(personId);
      if (!node || name === undefined) continue;
      if (team && (personId === options.teamOf || !team.has(personId))) continue;
      const until = daysOf(item.start, item.end, zone).last;
      const key = `${personId}\n${label}\n${requested}`;
      const before = found.get(key);
      if (before && before.until >= until) continue;
      const group = node.parent_id ? (labels.get(node.parent_id) ?? null) : null;
      found.set(key, { personId, name, team: group, label, until, requested });
    }
  };
  for (const booking of read.bookings) {
    const type = leave.get(booking.booking_type_id);
    if (type !== undefined) add(booking, type, booking.status === 'requested');
  }
  for (const block of read.private_bookings) add(block, block.label ?? '', false);
  return [...found.values()].sort((a, b) => a.name.localeCompare(b.name) || a.label.localeCompare(b.label));
}
