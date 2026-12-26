/**
 * Who is away in a span (M10 spec §5.3), from the timeline's read, which holds what the reader may know: a colleague's
 * private leave only as its label. A private block doesn't say whether it's approved yet, so a private type that needs
 * approval counts as away while it waits; the presets' private type (Sick leave) needs none.
 */
import type { ApiClient, Schemas } from '@open-scheduler/core';
import { nextDay } from '../../admin/zoned';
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

interface Absence {
  personId: string;
  name: string;
  group: string | null;
  label: string;
  requested: boolean;
  start: string;
  end: string;
}

/** Each person's leave that `span` touches, of the people the tree holds. */
function absencesIn(read: TimelineOut, span: Span): Absence[] {
  const from = Date.parse(span.start);
  const to = Date.parse(span.end);
  const nodes = new Map(read.nodes.flatMap((node) => (node.resource_id ? [[node.resource_id, node] as const] : [])));
  const names = new Map(read.resources.map((resource) => [resource.id, resource.name]));
  const labels = new Map(read.nodes.map((node) => [node.id, node.label ?? null]));
  const leave = new Map(read.booking_types.filter((type) => type.kind === 'leave').map((type) => [type.id, type.name]));

  const found: Absence[] = [];
  const add = (
    { start, end, resources }: { start: string; end: string; resources: readonly { resource_id: string }[] },
    label: string,
    requested: boolean,
  ) => {
    if (Date.parse(start) >= to || Date.parse(end) <= from) return;
    for (const { resource_id: personId } of resources) {
      const node = nodes.get(personId);
      const name = names.get(personId);
      if (!node || name === undefined) continue;
      const group = node.parent_id ? (labels.get(node.parent_id) ?? null) : null;
      found.push({ personId, name, group, label, requested, start, end });
    }
  };
  for (const booking of read.bookings) {
    const type = leave.get(booking.booking_type_id);
    if (type !== undefined) add(booking, type, booking.status === 'requested');
  }
  for (const block of read.private_bookings) add(block, block.label ?? '', false);
  return found;
}

/** By name. `teamOf`: only the people in that person's team (`teamOf` above), without them. */
export function awayIn(read: TimelineOut, span: Span, options: { teamOf?: string } = {}): Away[] {
  const zone = read.workspace.time_zone;
  const team = options.teamOf === undefined ? undefined : teamOf(read.nodes, options.teamOf);
  const found = new Map<string, Away>();
  for (const { personId, name, group, label, requested, start, end } of absencesIn(read, span)) {
    if (team && (personId === options.teamOf || !team.has(personId))) continue;
    const until = daysOf(start, end, zone).last;
    const key = `${personId}\n${label}\n${requested}`;
    const before = found.get(key);
    if (before && before.until >= until) continue;
    found.set(key, { personId, name, team: group, label, until, requested });
  }
  return [...found.values()].sort((a, b) => a.name.localeCompare(b.name) || a.label.localeCompare(b.label));
}

/** A person and their days away in a span, those that follow each other as one stretch. */
export interface AwayDays {
  personId: string;
  name: string;
  days: { first: string; last: string }[];
}

const earlier = (a: string, b: string): string => (a < b ? a : b);
const later = (a: string, b: string): string => (a > b ? a : b);

/** By name, each person once, whatever leave they are on; approved leave only. */
export function awayDays(read: TimelineOut, span: Span): AwayDays[] {
  const zone = read.workspace.time_zone;
  const week = daysOf(span.start, span.end, zone);
  const found = new Map<string, AwayDays>();
  const absences = absencesIn(read, span)
    .filter((item) => !item.requested)
    .sort((a, b) => Date.parse(a.start) - Date.parse(b.start));
  for (const { personId, name, start, end } of absences) {
    const away = daysOf(start, end, zone);
    const first = later(away.first, week.first);
    const last = earlier(away.last, week.last);
    const person = found.get(personId) ?? { personId, name, days: [] };
    found.set(personId, person);
    const before = person.days.at(-1);
    if (!before || first > nextDay(before.last)) person.days.push({ first, last });
    else if (last > before.last) before.last = last;
  }
  return [...found.values()].sort((a, b) => a.name.localeCompare(b.name));
}
