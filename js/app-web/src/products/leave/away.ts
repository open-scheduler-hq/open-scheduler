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

/** By name. `teamOf`: only the people in that person's team (for someone in none, the others in none), without them. */
export function awayIn(read: TimelineOut, span: Span, options: { teamOf?: string } = {}): Away[] {
  const from = Date.parse(span.start);
  const to = Date.parse(span.end);
  const zone = read.workspace.time_zone;
  const nodes = new Map(read.nodes.flatMap((node) => (node.resource_id ? [[node.resource_id, node] as const] : [])));
  const names = new Map(read.resources.map((resource) => [resource.id, resource.name]));
  const labels = new Map(read.nodes.map((node) => [node.id, node.label ?? null]));
  const leave = new Map(read.booking_types.filter((type) => type.kind === 'leave').map((type) => [type.id, type.name]));
  const home = options.teamOf === undefined ? undefined : nodes.get(options.teamOf);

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
      if (options.teamOf !== undefined) {
        if (personId === options.teamOf || !home || node.parent_id !== home.parent_id) continue;
      }
      const until = daysOf(item.start, item.end, zone).last;
      const key = `${personId}\n${label}\n${requested}`;
      const before = found.get(key);
      if (before && before.until >= until) continue;
      const team = node.parent_id ? (labels.get(node.parent_id) ?? null) : null;
      found.set(key, { personId, name, team, label, until, requested });
    }
  };
  for (const booking of read.bookings) {
    const type = leave.get(booking.booking_type_id);
    if (type !== undefined) add(booking, type, booking.status === 'requested');
  }
  for (const block of read.private_bookings) add(block, block.label ?? '', false);
  return [...found.values()].sort((a, b) => a.name.localeCompare(b.name) || a.label.localeCompare(b.label));
}
