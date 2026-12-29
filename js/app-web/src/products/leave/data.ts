/** What Leave's pages read together (M10 spec §5): its types and allowances, the person's own entry, what they may do. */
import { type ApiClient, openTypes } from '@open-scheduler/core';
import { unwrap } from '../../api/problems';
import type { BookingTypeOut, NodeOut, QuotaOut, ResourceOut } from '../../api/types';
import { type ApiState, useApi } from '../../api/use-api';
import { readAll } from '../../reads/pages';
import { useClients } from '../../session/session';

export interface LeavePerson {
  id: string;
  name: string;
  /** Their team's name: the tree's group they're in, which the "most of a team away" rule counts; null in none. */
  team: string | null;
  teamNode: string | null;
  /** Their account; null without one. */
  userId: string | null;
  /** The day they left; null for who works here. */
  activeUntil: string | null;
}

export interface LeaveData {
  /** The company's time zone: every day a page shows or asks for is a day there. */
  zone: string;
  /** The leave types, archived ones too. */
  types: BookingTypeOut[];
  /** The allowances: per person, over leave types only. */
  quotas: QuotaOut[];
  /** Everything counted here, whatever it is about and whoever added it: per person, account or group, or for all. */
  counted: QuotaOut[];
  /** The signed-in account, and the groups it is in. */
  me: string;
  groups: readonly string[];
  /** The signed-in person's own entry in People, or null. */
  own: LeavePerson | null;
  /** Whether anyone is in People. */
  anyone: boolean;
  can: {
    bookOthers: boolean;
    settings: boolean;
    /** Whether a colleague's private leave (sick leave) is shown to them: without it, a read leaves it out. */
    seePrivate: boolean;
  };
}

/** The product's sick leave, whatever HR calls it, while it can be asked for; null when there is none. */
export const sickType = (types: readonly BookingTypeOut[]): BookingTypeOut | null =>
  openTypes(types).find((type) => type.external_id === 'products.leave.sick') ?? null;

export const VACATION_DAYS = 'products.leave.vacation_days';

/** The allowance Leave comes with; null when Advanced deleted it. */
export const vacationQuota = (data: LeaveData): QuotaOut | null =>
  data.quotas.find((quota) => quota.external_id === VACATION_DAYS) ?? null;

/** What every section of Leave's Settings is given. */
export interface SectionProps {
  workspace: string;
  data: LeaveData;
  /** Read Leave's types and allowances again. */
  reload(): void;
}

function personIn(nodes: readonly NodeOut[], resource: ResourceOut): LeavePerson | null {
  const node = nodes.find((item) => item.resource_id === resource.id);
  if (!node) return null;
  const parent = nodes.find((item) => item.id === node.parent_id);
  return {
    id: resource.id,
    name: resource.name,
    team: parent?.label ?? null,
    teamNode: parent?.id ?? null,
    userId: resource.user_id ?? null,
    activeUntil: resource.active_until ?? null,
  };
}

const readNodes = (library: ApiClient, workspace: string, signal: AbortSignal) =>
  unwrap(library.GET('/v1/workspaces/{workspace_id}/nodes', { params: { path: { workspace_id: workspace } }, signal }));

export async function readLeave(library: ApiClient, workspace: string, signal: AbortSignal): Promise<LeaveData> {
  const me = await unwrap(library.GET('/v1/me', { params: { query: { workspace_id: workspace } }, signal }));
  const [space, types, quotas, nodes, mine] = await Promise.all([
    unwrap(library.GET('/v1/workspaces/{workspace_id}', { params: { path: { workspace_id: workspace } }, signal })),
    readAll((cursor) =>
      unwrap(library.GET('/v1/booking-types', { params: { query: { workspace_id: workspace, cursor } }, signal })),
    ),
    readAll((cursor) =>
      unwrap(library.GET('/v1/quotas', { params: { query: { workspace_id: workspace, cursor } }, signal })),
    ),
    readNodes(library, workspace, signal),
    unwrap(library.GET('/v1/resources', { params: { query: { user_id: me.user.id, limit: 100 } }, signal })),
  ]);
  const leave = types.filter((type) => type.kind === 'leave' && !type.prototype);
  const ids = new Set(leave.map((type) => type.id));
  const held = new Set(me.permissions ?? []);
  const counted = quotas.filter((quota) => !quota.prototype);
  return {
    zone: space.time_zone,
    types: leave,
    quotas: counted.filter((quota) => quota.per === 'resource' && quota.booking_type_ids.every((id) => ids.has(id))),
    counted,
    me: me.user.id,
    groups: me.user.groups,
    own: mine.items.map((resource) => personIn(nodes, resource)).find((person) => person !== null) ?? null,
    anyone: nodes.some((node) => node.resource_id !== null),
    can: {
      bookOthers: held.has('booking.book_any'),
      settings: held.has('workspace.admin'),
      seePrivate: held.has('booking.view_private'),
    },
  };
}

export function useLeave(workspace: string): ApiState<LeaveData> {
  const { library } = useClients();
  return useApi((signal) => readLeave(library, workspace, signal), [library, workspace]);
}

/** Everyone in Leave by name, former staff included (`activeUntil`): only for the pages that list people. */
export async function readPeople(library: ApiClient, workspace: string, signal: AbortSignal): Promise<LeavePerson[]> {
  const [nodes, resources] = await Promise.all([
    readNodes(library, workspace, signal),
    readAll((cursor) => unwrap(library.GET('/v1/resources', { params: { query: { cursor, limit: 200 } }, signal }))),
  ]);
  return resources
    .map((resource) => personIn(nodes, resource))
    .filter((person) => person !== null)
    .sort((a, b) => a.name.localeCompare(b.name));
}
