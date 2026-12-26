/**
 * What Resource planning's pages read together (M10 spec §7.1): the plan's workspace, its zone and week start, what
 * the person may do there, its project prototype and "Open roles" group, the hours of a working day and the default
 * allocation, its clients, its projects with their client, days, status and budget, and its open roles; and, for the
 * pages that list them, the plan's people and open roles with their teams, job roles, skills and locations (§4.1).
 */
import type { ApiClient } from '@open-scheduler/core';
import type { ProductsClient } from '../../api/clients';
import { unwrap } from '../../api/problems';
import type { components } from '../../api/products-schema';
import type { ResourceOut, ResourceTypeOut } from '../../api/types';
import { type ApiState, useApi } from '../../api/use-api';
import { readAll } from '../../reads/pages';
import { useClients } from '../../session/session';

export type PlanningOut = components['schemas']['PlanningOut'];
export type ProjectStatus = components['schemas']['ProjectOut']['status'];

export interface PlanningClient {
  id: string;
  name: string;
  /** `#rrggbb`: a new project of it starts in it. */
  color: string;
}

export interface PlanningProject {
  /** Its booking type's id: its allocations are of it. */
  id: string;
  name: string;
  color: string;
  /** It takes no new allocations. */
  archived: boolean;
  clientId: string | null;
  /** Its first and last days (`YYYY-MM-DD`, in the plan's zone); null when open. */
  start: string | null;
  end: string | null;
  status: ProjectStatus;
  /** Its budget: the quota counting its hours, and the hours it allows (null: left to the quota's grants). */
  budget: { quotaId: string; hours: number | null } | null;
  /** The hours a day its allocations start at, its own (the plan's default is new projects'); null: a whole day. */
  defaultAmount: number | null;
}

export interface PlanningRole {
  id: string;
  name: string;
  /** Hours a day: the Role type's default, the plan's working day. An open role has no hours of its own to change. */
  readonly capacity: number;
  /** Its last day (`YYYY-MM-DD`): closed, with only past allocations; null while open. */
  activeUntil: string | null;
  /** Its node in the plan's tree; null when it was taken out. */
  nodeId: string | null;
}

export interface PlanningData {
  /** The plan's workspace id. */
  workspace: string;
  /** The plan's time zone: every day a page shows or asks for is a day there. */
  zone: string;
  /** The weeks' first day: 1 Monday … 7 Sunday. */
  weekStart: number;
  /**
   * A hint for what a page offers; the server decides. `plan`: projects, clients, allocating and the settings; `roles`:
   * open roles; `reports`: the reports.
   */
  can: { plan: boolean; roles: boolean; reports: boolean };
  /** The booking type every project is copied from; it takes no allocations. */
  prototypeId: string;
  /** The tree's "Open roles" group; null when it is gone. */
  openRolesNode: string | null;
  /** The Person type: the plan's people are its resources; null while People isn't set up. */
  personType: string | null;
  /** The Role type: the open roles are its resources; null when it is gone. */
  roleType: string | null;
  /** The signed-in person in the plan; null for an account that is nobody in People. */
  ownPerson: string | null;
  /** The hours of a working day: a new open role's capacity. */
  hoursPerDay: number;
  /** The hours a day a new project's allocations start at (its own `defaultAmount` then); null: a whole day. */
  defaultAllocation: number | null;
  /** By id, in the server's order. */
  clients: ReadonlyMap<string, PlanningClient>;
  /** By id, archived ones too, in the server's order. */
  projects: ReadonlyMap<string, PlanningProject>;
  /** The open roles, closed ones too, in the server's order. */
  roles: readonly PlanningRole[];
  /** The projects of client `id` (null: those of none), in the server's order. */
  projectsOfClient(id: string | null): PlanningProject[];
}

/** The pages' view of the server's answer. */
export function planningOf(out: PlanningOut): PlanningData {
  const projects = new Map(
    out.projects.map((project): [string, PlanningProject] => [
      project.booking_type_id,
      {
        id: project.booking_type_id,
        name: project.name,
        color: project.color,
        archived: project.archived,
        clientId: project.client_id,
        start: project.start,
        end: project.end,
        status: project.status,
        budget: project.budget ? { quotaId: project.budget.quota_id, hours: project.budget.hours } : null,
        defaultAmount: project.default_amount ?? null,
      },
    ]),
  );
  return {
    workspace: out.workspace.id,
    zone: out.workspace.time_zone,
    weekStart: out.workspace.week_start,
    can: { plan: out.can.plan, roles: out.can.roles, reports: out.can.reports },
    prototypeId: out.prototype_id,
    openRolesNode: out.open_roles_node_id,
    personType: out.person_type_id,
    roleType: out.role_type_id,
    ownPerson: out.own_person_id,
    hoursPerDay: out.hours_per_day,
    defaultAllocation: out.default_allocation,
    clients: new Map(
      out.clients.map((client) => [client.id, { id: client.id, name: client.name, color: client.color }]),
    ),
    projects,
    roles: out.roles.map((role) => ({
      id: role.id,
      name: role.name,
      capacity: role.capacity,
      activeUntil: role.active_until,
      nodeId: role.node_id,
    })),
    projectsOfClient: (id) => [...projects.values()].filter((project) => project.clientId === id),
  };
}

export async function readPlanning(products: ProductsClient, signal: AbortSignal): Promise<PlanningData> {
  return planningOf(await unwrap(products.GET('/v1/plugins/products/planning', { signal })));
}

/** The plan of `organization`'s Planning, whose workspace is `workspace`; read again when either changes. */
export function usePlanning(organization: string, workspace: string): ApiState<PlanningData> {
  const { products } = useClients();
  return useApi((signal) => readPlanning(products, signal), [products, organization, workspace]);
}

// --- The plan's people and open roles ------------------------------------------------------------------------------

/** A row of the plan: a person, or an open role. */
export interface PlanRow {
  id: string;
  name: string;
  kind: 'person' | 'role';
  /** Hours a day. */
  capacity: number;
  /** Their team, job role and skills as the Person type's options name them; none for an open role. */
  team: string | null;
  jobRole: string | null;
  skills: string[];
  /** Their location's id; null for an open role. */
  location: string | null;
  /** Their account; null without one. */
  userId: string | null;
  /** Their last day (`YYYY-MM-DD`: Left in People, or a closed open role's); null while they stay. */
  activeUntil: string | null;
}

const text = (value: unknown): string | null => (typeof value === 'string' && value !== '' ? value : null);

/** `value`'s label among the options of the Person type's field `key`; the value itself for one it doesn't list. */
function labelOf(type: ResourceTypeOut | undefined, key: string, value: string): string {
  const options = type?.field_defs.find((def) => def.key === key)?.options ?? [];
  return options.find((option) => option.value === value)?.label ?? value;
}

/** The plan's rows: its people by name, then its open roles in the server's order. */
export function planRows(data: PlanningData, people: readonly ResourceOut[], type?: ResourceTypeOut): PlanRow[] {
  const persons = people
    .filter((person) => person.resource_type_id === data.personType)
    .map((person): PlanRow => {
      const team = text(person.fields.team);
      const jobRole = text(person.fields.job_role);
      const skills = Array.isArray(person.fields.skills)
        ? person.fields.skills.flatMap((skill) => text(skill) ?? [])
        : [];
      return {
        id: person.id,
        name: person.name,
        kind: 'person',
        capacity: person.capacity,
        team: team && labelOf(type, 'team', team),
        jobRole: jobRole && labelOf(type, 'job_role', jobRole),
        skills: skills.map((skill) => labelOf(type, 'skills', skill)),
        location: text(person.fields.location),
        userId: person.user_id ?? null,
        activeUntil: person.active_until ?? null,
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
  const roles = data.roles.map(
    (role): PlanRow => ({
      id: role.id,
      name: role.name,
      kind: 'role',
      capacity: role.capacity,
      team: null,
      jobRole: null,
      skills: [],
      location: null,
      userId: null,
      activeUntil: role.activeUntil,
    }),
  );
  return [...persons, ...roles];
}

/** The plan's people (everyone in People, former staff too) with the Person type's names for their fields. */
export async function readPlanPeople(library: ApiClient, data: PlanningData, signal: AbortSignal): Promise<PlanRow[]> {
  const kind = data.personType;
  if (kind === null) return planRows(data, []);
  const [people, type] = await Promise.all([
    readAll((cursor) =>
      unwrap(
        library.GET('/v1/resources', { params: { query: { resource_type_id: kind, cursor, limit: 500 } }, signal }),
      ),
    ),
    unwrap(
      library.GET('/v1/resource-types/{resource_type_id}', { params: { path: { resource_type_id: kind } }, signal }),
    ),
  ]);
  return planRows(data, people, type);
}

/** The plan's people and open roles (`planRows`); read again with the plan's data. */
export function usePlanPeople(data: PlanningData): ApiState<PlanRow[]> {
  const { library } = useClients();
  return useApi((signal) => readPlanPeople(library, data, signal), [library, data]);
}

/** The colors a new client is offered, one no client has before one that some has. */
const PALETTE = ['#0ea5e9', '#f97316', '#22c55e', '#a855f7', '#ef4444', '#eab308', '#14b8a6', '#ec4899'] as const;

/** The first of the palette no client has yet; the first one when every one is taken. */
export function nextColor(clients: Iterable<PlanningClient>): string {
  const taken = new Set([...clients].map((client) => client.color.toLowerCase()));
  return PALETTE.find((color) => !taken.has(color)) ?? PALETTE[0];
}
