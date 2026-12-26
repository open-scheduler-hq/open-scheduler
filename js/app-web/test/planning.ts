/**
 * Resource planning's test data (M10 spec §7): its people by team with their job roles, skills and locations, an open
 * role, two clients, three projects with budgets and their allocations, and an organization's answers for its pages.
 */
import type { Schemas } from '@open-scheduler/core';
import { expect } from 'vitest';
import type { components } from '../src/api/products-schema';
import type { ProductStateOut } from '../src/api/types';
import { forbiddenIn } from '../src/products/equipment/admin-words';
import { balanceOut, bookingTypeOut, page as onePage, pluginOut, quotaOut, resourceOut, STAMPS } from './admin';
import { csvMessages, type Handler, json, productsMessages, refused } from './fake-api';
import { BERLIN, LOCATIONS, MUNICH, personType } from './people';
import { apiFor, sessionOut } from './render';

export const PLANNING_WORKSPACE = 'w-planning';
export const PLANNING_ZONE = 'Europe/Berlin';

type BookingTypeOut = Schemas['BookingTypeOut'];
type BookingOut = Schemas['BookingOut'];
type QuotaOut = Schemas['QuotaOut'];
type ResourceOut = Schemas['ResourceOut'];
type TimelineOut = Schemas['TimelineOut'];
type PlanningSchemas = components['schemas'];

// --- Who may do what (§7.3) ------------------------------------------------------------------------------------------

/** The kind-scoped permission a planner holds: projects and their budgets (§3.6). */
export const PLAN = 'booking_type.manage:project';

/** A team member: the whole plan is open to them, and nothing more. */
export const MEMBER = ['workspace.view'];
/** A planner: allocates anyone, makes and edits projects. */
export const PLANNER = ['workspace.view', 'booking.book_own', 'booking.book_any', PLAN];
/** The plan's utilization by day as asked for, `person` away on the days `away` and working on the others. */
export const awayOn =
  (person: string, away: readonly string[]): Handler =>
  (request) => {
    const buckets: { start: string; end: string }[] = [];
    const end = Date.parse(request.query.get('to') ?? '');
    for (let at = Date.parse(request.query.get('from') ?? ''); at < end; at += 86_400_000) {
      buckets.push({ start: new Date(at).toISOString(), end: new Date(at + 86_400_000).toISOString() });
    }
    const values = buckets.map(({ start }) => {
      const day = new Date(Date.parse(start) + 3_600_000).toISOString().slice(0, 10);
      const off = [0, 6].includes(new Date(`${day}T00:00:00Z`).getUTCDay());
      const state = off ? 'off' : away.includes(day) ? 'away' : 'working';
      const present = state === 'working' ? 8 : 0;
      return { state, present, available: present, booked: 0, ratio: null, peak: null, tentative: 0 };
    });
    const unit = { capacity: 8, capacity_unit: 'h/day', capacity_unit_texts: {} };
    const resources = [{ resource_id: person, ...unit, values }];
    return json({ step: 'day', time_zone: PLANNING_ZONE, buckets, resources });
  };

/** The plan's admin: everything, without the kind-scoped permission itself. */
export const ADMIN = [
  'workspace.view',
  'workspace.admin',
  'booking.book_own',
  'booking.book_any',
  'booking.approve',
  'booking.self_approve',
  'booking.override_rules',
];

// --- The product and its plan ----------------------------------------------------------------------------------------

/** The pages Planning declares, with the permissions that open each (Reports and Settings: planners and admins). */
export const PLANNING_PAGE_IDS = ['home', 'mine', 'projects', 'reports', 'settings'] as const;
const ICONS = { home: 'calendar', mine: 'user', projects: 'folder', reports: 'chart', settings: 'gear' } as const;

export const PLANNING: ProductStateOut = {
  id: 'products.planning',
  plugin: 'open-scheduler-products',
  name: 'products.planning.name',
  description: 'products.planning.description',
  pages: PLANNING_PAGE_IDS.map((id) => ({
    id,
    label: `products.planning.page.${id}`,
    icon: ICONS[id],
    delivery: { kind: 'builtin', page: `planning.${id}` },
    permissions: id === 'reports' || id === 'settings' ? [PLAN, 'workspace.admin'] : [],
  })),
  home: 'home',
  added: true,
  enabled: true,
  workspace_id: PLANNING_WORKSPACE,
};

export const PLANNING_SPACE = {
  id: PLANNING_WORKSPACE,
  name: 'Planning',
  time_zone: PLANNING_ZONE,
  description: null,
  views: { default: 'timeline', range: 'month', host: { today: true } },
  metadata: {},
  external_id: null,
  product: 'products.planning',
  ...STAMPS,
};

// --- People and open roles (§4.1, §7.1) ------------------------------------------------------------------------------

const options = (...labels: string[]) =>
  labels.map((label) => ({ value: label.toLowerCase().replaceAll(' ', '_'), label }));

const PERSON_OPTIONS: Readonly<Record<string, ReturnType<typeof options>>> = {
  team: options('Engineering', 'Sales', 'Design'),
  job_role: options('Engineer', 'Designer', 'Sales lead'),
  skills: options('Python', 'React', 'German'),
};

/** The Person type in hours a day, with Planning's teams, job roles and skills. */
export const PERSON_TYPE = (() => {
  const type = personType({ capacity_unit: 'h/day', default_capacity: 8 });
  return {
    ...type,
    field_defs: type.field_defs.map((def) => {
      const listed = PERSON_OPTIONS[def.key];
      return listed ? { ...def, options: listed } : def;
    }),
  };
})();

/** The Role type of open roles, in hours a day. */
export const ROLE_TYPE: Schemas['ResourceTypeOut'] = {
  ...personType(),
  id: 'type-role',
  name: 'Role',
  external_id: 'products.planning.role',
  capacity_unit: 'h/day',
  default_capacity: 8,
  field_defs: [],
};

interface PlanPerson {
  id: string;
  name: string;
  user: string | null;
  team: string;
  jobRole: string;
  skills: string[];
  location: string;
  /** Hours a day. */
  capacity: number;
}

/**
 * Alice (the signed-in user) and Ben (half days) in Engineering, Cleo in Sales without an account, Dan in Design; Ben
 * and Dan in Munich, the others in Berlin.
 */
export const PEOPLE: readonly PlanPerson[] = [
  {
    id: 'p-alice',
    name: 'Alice',
    user: 'u-alice',
    team: 'engineering',
    jobRole: 'engineer',
    skills: ['python', 'react'],
    location: BERLIN,
    capacity: 8,
  },
  {
    id: 'p-ben',
    name: 'Ben',
    user: 'u-ben',
    team: 'engineering',
    jobRole: 'engineer',
    skills: ['python'],
    location: MUNICH,
    capacity: 4,
  },
  {
    id: 'p-cleo',
    name: 'Cleo',
    user: null,
    team: 'sales',
    jobRole: 'sales_lead',
    skills: ['german'],
    location: BERLIN,
    capacity: 8,
  },
  {
    id: 'p-dan',
    name: 'Dan',
    user: 'u-dan',
    team: 'design',
    jobRole: 'designer',
    skills: ['react'],
    location: MUNICH,
    capacity: 8,
  },
];

export const PERSON_RESOURCES: ResourceOut[] = PEOPLE.map((person) =>
  resourceOut({
    id: person.id,
    name: person.name,
    resource_type_id: PERSON_TYPE.id,
    user_id: person.user,
    capacity: person.capacity,
    calendar_id: `cal-${person.id}`,
    fields: { team: person.team, job_role: person.jobRole, skills: person.skills, location: person.location },
  }),
);

/** The open role, not yet anyone. */
export const OPEN_ROLE = resourceOut({
  id: 'r-designer',
  name: 'Senior designer',
  resource_type_id: ROLE_TYPE.id,
  capacity: 8,
});

export const RESOURCES: ResourceOut[] = [...PERSON_RESOURCES, OPEN_ROLE];

const TEAM_NODES: Readonly<Record<string, string>> = { engineering: 'n-eng', sales: 'n-sales', design: 'n-design' };
export const OPEN_ROLES_NODE = 'n-open';

const group = (id: string, label: string, position: number): Schemas['NodeOut'] => ({
  id,
  workspace_id: PLANNING_WORKSPACE,
  parent_id: null,
  resource_id: null,
  label,
  position,
});

/** The teams, then "Open roles", each with its people or roles. */
export const NODES: Schemas['NodeOut'][] = [
  group('n-eng', 'Engineering', 0),
  group('n-sales', 'Sales', 1),
  group('n-design', 'Design', 2),
  group(OPEN_ROLES_NODE, 'Open roles', 3),
  ...PEOPLE.map((person, position) => ({
    id: `n-${person.id}`,
    workspace_id: PLANNING_WORKSPACE,
    parent_id: TEAM_NODES[person.team] ?? null,
    resource_id: person.id,
    label: null,
    position,
  })),
  {
    id: `n-${OPEN_ROLE.id}`,
    workspace_id: PLANNING_WORKSPACE,
    parent_id: OPEN_ROLES_NODE,
    resource_id: OPEN_ROLE.id,
    label: null,
    position: 0,
  },
];

// --- Clients, projects and budgets (§7.1) ----------------------------------------------------------------------------

export const ACME = { id: 'c-acme', name: 'Acme', color: '#0ea5e9' };
export const GLOBEX = { id: 'c-globex', name: 'Globex', color: '#f97316' };
export const CLIENTS = [ACME, GLOBEX];

function projectType(id: string, name: string, overrides: Partial<BookingTypeOut> = {}): BookingTypeOut {
  return bookingTypeOut({
    id,
    name,
    workspace_id: PLANNING_WORKSPACE,
    kind: 'project',
    blocks: 'shared',
    on_conflict: 'warn',
    granularity: 'day',
    default_amount: 4,
    tentative: true,
    resource_type_ids: [PERSON_TYPE.id, ROLE_TYPE.id],
    approval_stages: [],
    archived: false,
    prototype: false,
    ...overrides,
  });
}

/** The pattern every project is copied from: it takes no allocations. */
export const PROTOTYPE = projectType('bt-project', 'Project', {
  prototype: true,
  external_id: 'products.planning.project',
});
export const APOLLO = projectType('bt-apollo', 'Apollo', { color: ACME.color, category: ACME.name });
export const BOREALIS = projectType('bt-borealis', 'Borealis', { color: GLOBEX.color, category: GLOBEX.name });
export const COSMOS = projectType('bt-cosmos', 'Cosmos', { color: '#8b5cf6' });
export const PROJECT_TYPES = [APOLLO, BOREALIS, COSMOS];
export const BOOKING_TYPES = [PROTOTYPE, ...PROJECT_TYPES];

function budget(id: string, name: string, project: string, allowance: number | null, more: Partial<QuotaOut> = {}) {
  return quotaOut({
    id,
    name,
    workspace_id: PLANNING_WORKSPACE,
    booking_type_ids: [project],
    unit: 'working_hours',
    per: 'workspace',
    period: 'none',
    weight: 'share',
    on_exceed: 'warn',
    allowance,
    prototype: false,
    ...more,
  } as Partial<QuotaOut> & { id: string; name: string; booking_type_ids: string[] });
}

export const BUDGET_PROTOTYPE = budget('q-budget', 'Budget', PROTOTYPE.id, null, {
  prototype: true,
  external_id: 'products.planning.budget',
});
/** Apollo's 200 hours (§1.4 item 5), Borealis' 120, Cosmos' 80. */
export const APOLLO_BUDGET = budget('q-apollo', 'Apollo', APOLLO.id, 200);
export const BOREALIS_BUDGET = budget('q-borealis', 'Borealis', BOREALIS.id, 120);
export const COSMOS_BUDGET = budget('q-cosmos', 'Cosmos', COSMOS.id, 80);
export const QUOTAS = [BUDGET_PROTOTYPE, APOLLO_BUDGET, BOREALIS_BUDGET, COSMOS_BUDGET];

export type PlanningOut = PlanningSchemas['PlanningOut'];
export type ProjectOut = PlanningSchemas['ProjectOut'];

/** A project as `GET /planning` gives it, with its type's name, color and archived mark. */
export function projectOut(
  type: BookingTypeOut,
  client: string | null,
  quota: QuotaOut | null,
  more: Partial<ProjectOut> = {},
): ProjectOut {
  return {
    booking_type_id: type.id,
    name: type.name,
    color: type.color,
    archived: type.archived === true,
    client_id: client,
    start: null,
    end: null,
    status: 'active',
    budget: quota ? { quota_id: quota.id, hours: quota.allowance ?? null } : null,
    default_amount: type.default_amount ?? null,
    ...more,
  };
}

/** What the plugin says a planner may do: everything a planner does. */
export const PLANNER_CAN: PlanningOut['can'] = { plan: true, roles: true, reports: true };
/** What it says a team member may do: nothing of the planner's. */
export const MEMBER_CAN: PlanningOut['can'] = { plan: false, roles: false, reports: false };

/**
 * What `GET /planning` answers a planner, Alice: Apollo for Acme this half year, Borealis for Globex still tentative,
 * Cosmos of no client; the open role; 8 hours a working day, new allocations 4 hours a day.
 */
export const PLAN_STATE: PlanningOut = {
  workspace: { id: PLANNING_WORKSPACE, name: 'Planning', time_zone: PLANNING_ZONE, week_start: 1 },
  can: PLANNER_CAN,
  prototype_id: PROTOTYPE.id,
  open_roles_node_id: OPEN_ROLES_NODE,
  person_type_id: PERSON_TYPE.id,
  role_type_id: ROLE_TYPE.id,
  own_person_id: 'p-alice',
  hours_per_day: 8,
  default_allocation: 4,
  clients: CLIENTS,
  projects: [
    projectOut(APOLLO, ACME.id, APOLLO_BUDGET, { start: '2027-01-04', end: '2027-06-30' }),
    projectOut(BOREALIS, GLOBEX.id, BOREALIS_BUDGET, { start: '2027-03-01', status: 'tentative' }),
    projectOut(COSMOS, null, COSMOS_BUDGET),
  ],
  roles: [
    {
      id: OPEN_ROLE.id,
      name: OPEN_ROLE.name,
      capacity: OPEN_ROLE.capacity,
      active_until: null,
      node_id: `n-${OPEN_ROLE.id}`,
    },
  ],
};

// --- Allocations (§7.1) ----------------------------------------------------------------------------------------------

/** Midnight starting `day` in the plan's zone (winter: an hour before UTC's). */
export const midnight = (day: string) => new Date(Date.parse(`${day}T00:00:00+01:00`)).toISOString();

let made = 0;

/** `resource` on `project` from `from` to `to` (exclusive), days in the plan's zone, `amount` hours a day. */
export function allocation(
  resource: string,
  project: string,
  from: string,
  to: string,
  amount: number,
  overrides: Partial<BookingOut> = {},
): BookingOut {
  made += 1;
  return {
    id: `a-${made}`,
    workspace_id: PLANNING_WORKSPACE,
    booking_type_id: project,
    start: midnight(from),
    end: midnight(to),
    resources: [{ resource_id: resource, amount }],
    fields: {},
    description: null,
    metadata: {},
    external_id: null,
    created_by: 'u-carol',
    booked_for: null,
    status: 'confirmed',
    tentative: false,
    version: 1,
    series_id: null,
    recurrence_id: null,
    approval_stage: null,
    ...STAMPS,
    ...overrides,
  } as BookingOut;
}

/**
 * The week of 8 March 2027: Alice 6 h on Apollo all week and 4 h on Cosmos on Wednesday and Thursday (over 100% then);
 * Ben 2 h on Borealis, tentative, for two weeks; Dan 4 h on Apollo; the open role full days on Apollo the two weeks
 * after.
 */
export const ALLOCATIONS: BookingOut[] = [
  allocation('p-alice', APOLLO.id, '2027-03-08', '2027-03-13', 6, { id: 'a-alice-apollo' }),
  allocation('p-alice', COSMOS.id, '2027-03-10', '2027-03-12', 4, { id: 'a-alice-cosmos' }),
  allocation('p-ben', BOREALIS.id, '2027-03-08', '2027-03-20', 2, { id: 'a-ben-borealis', tentative: true }),
  allocation('p-dan', APOLLO.id, '2027-03-08', '2027-03-13', 4, { id: 'a-dan-apollo' }),
  allocation(OPEN_ROLE.id, APOLLO.id, '2027-03-15', '2027-03-27', 8, { id: 'a-role-apollo' }),
];

export function timelineOut(overrides: Partial<TimelineOut> = {}): TimelineOut {
  return {
    workspace: PLANNING_SPACE,
    user: { id: 'u-alice', display_name: 'Alice' },
    nodes: NODES,
    resources: RESOURCES,
    resource_types: [PERSON_TYPE, ROLE_TYPE],
    booking_types: BOOKING_TYPES,
    bookings: ALLOCATIONS,
    private_bookings: [],
    others: [],
    other_booking_types: [],
    other_workspaces: [],
    busy: [],
    non_working: [],
    blocked_periods: [],
    actions: ['book'],
    allowed: {},
    series_allowed: {},
    users: [],
    groups: [],
    last_seq: 0,
    ...overrides,
  } as unknown as TimelineOut;
}

// --- The organization ------------------------------------------------------------------------------------------------

export interface PlanningWorld {
  held?: string[];
  language?: 'en' | 'de';
  /** What the plugin says the caller may do; from `held` by default (a planner's or an admin's: everything). */
  can?: Partial<PlanningOut['can']>;
  /** `GET /planning`'s answer, over the planner's (`can` and `own_person_id` follow `can` and `own`). */
  plan?: Partial<PlanningOut>;
  /** The signed-in user's people; Alice by default. */
  own?: ResourceOut[];
  bookings?: BookingOut[];
  timeline?: Partial<TimelineOut>;
  more?: Record<string, Handler>;
}

/** Organization `a` with Planning added, for Alice holding `held` in its plan (a team member by default). */
export function planningWorld(options: PlanningWorld = {}) {
  const held = options.held ?? MEMBER;
  const session = sessionOut();
  if (options.language) session.user.locale = options.language;
  const bookings = options.bookings ?? ALLOCATIONS;
  const admin = held.includes('workspace.admin');
  const books = held.includes('booking.book_own') || held.includes('booking.book_any');
  const planner = held.includes(PLAN) || admin;
  const can = { ...(planner ? PLANNER_CAN : MEMBER_CAN), ...options.can };
  const own = (options.own ?? PERSON_RESOURCES.slice(0, 1))[0]?.id ?? null;
  return apiFor(session, undefined, {
    'GET /api/app/v1/products': () => json([PLANNING]),
    'GET /api/v1/workspaces': () =>
      json({
        items: [PLANNING_SPACE],
        next_cursor: null,
        actions: { [PLANNING_WORKSPACE]: [...(books ? ['book'] : []), ...(admin ? ['approve', 'admin'] : [])] },
      }),
    'GET /api/v1/workspaces/{workspace_id}': () => json(PLANNING_SPACE),
    'GET /api/v1/workspaces/{workspace_id}/nodes': () => json(NODES),
    'GET /api/v1/workspaces/{workspace_id}/timeline': () =>
      json(timelineOut({ bookings, actions: books ? ['book'] : [], ...options.timeline })),
    'GET /api/v1/workspaces/{workspace_id}/utilization': () =>
      json({ step: 'week', time_zone: PLANNING_ZONE, buckets: [], resources: [] }),
    'GET /api/v1/me': (request) =>
      json({
        user: { id: 'u-alice', display_name: 'Alice', groups: [] },
        tenant_admin: false,
        permissions: request.query.get('workspace_id') === null ? null : held,
      }),
    'GET /api/v1/booking-types': () => onePage(BOOKING_TYPES),
    'GET /api/v1/quotas': () => onePage(QUOTAS),
    'GET /api/v1/quotas/{quota_id}/balances': (request) => {
      const quota = QUOTAS.find((item) => item.id === request.params.quota_id);
      return onePage([balanceOut(PLANNING_WORKSPACE, { allowance: quota?.allowance ?? null, period_start: null })]);
    },
    'GET /api/v1/resources': (request) => {
      if (request.query.has('user_id')) return onePage(options.own ?? PERSON_RESOURCES.slice(0, 1));
      const type = request.query.get('resource_type_id');
      return onePage(type ? RESOURCES.filter((resource) => resource.resource_type_id === type) : RESOURCES);
    },
    'GET /api/v1/resource-types': () => onePage([PERSON_TYPE, ROLE_TYPE]),
    'GET /api/v1/resource-types/{resource_type_id}': (request) => {
      const found = [PERSON_TYPE, ROLE_TYPE].find((type) => type.id === request.params.resource_type_id);
      return found ? json(found) : refused(404, 'not_found');
    },
    'GET /api/v1/bookings': () => json({ items: bookings, next_cursor: null, allowed: {}, users: [] }),
    'GET /api/v1/series': () => onePage([]),
    'GET /api/v1/notices/count': () => json({ unread: 0 }),
    'GET /api/v1/plugins': () =>
      json([
        pluginOut('csv', { builtin: true, messages: csvMessages() }),
        pluginOut('open-scheduler-products', { builtin: true, routes: true, messages: productsMessages() }),
      ]),
    'GET /api/v1/plugins/ai/status': () => json({ booking: false, setup: false }),
    'GET /api/v1/plugins/ai/proposals': () => onePage([]),
    'GET /api/v1/plugins/products/directory': () =>
      json({ ready: true, can: held.includes(PLAN) ? ['products.people_manage_planning'] : [] }),
    'GET /api/v1/plugins/products/locations': () => json({ items: LOCATIONS }),
    'GET /api/v1/plugins/products/planning': () => json({ ...PLAN_STATE, can, own_person_id: own, ...options.plan }),
    'GET /api/app/v1/sample-organization': () =>
      json({ id: null, member: false, admins: [], may_create: false, offered: false, incomplete: false }),
    ...(options.more ?? {}),
  });
}

// --- Planning's words (§9) -------------------------------------------------------------------------------------------

const SAID = ['aria-label', 'title', 'placeholder', 'alt'];

/** What `root` says: its text, and its elements' labels, titles, placeholders and pictures' texts. */
export function planningText(root: Element = document.body): string {
  const said = [root, ...root.querySelectorAll(SAID.map((name) => `[${name}]`).join(','))].flatMap((element) =>
    SAID.map((name) => element.getAttribute(name) ?? '').filter((value) => value !== ''),
  );
  return [root.textContent ?? '', ...said].join('\n');
}

/** The product's own name, which says "resource" and is no engine word. */
const PRODUCT_NAME = /Resource planning|Ressourcenplanung/g;

/**
 * Planning's own unsaid words besides the engine's (`forbiddenIn`, whose rules hold: at a word's start, any case, a
 * German text without English ones either): a booking's and a type's (§9: Planning says allocation and project).
 */
const BOOKING_WORDS: Readonly<Record<'en' | 'de', RegExp>> = {
  en: /(?<![\p{L}\p{N}])(?:over)?(?:book|type)\p{L}*/giu,
  de: /(?<![\p{L}\p{N}])(?:(?:über|aus)?(?:ge)?buch\p{L}*|typ\p{L}*|art(?![\p{L}\p{N}])|(?:over)?book\p{L}*)/giu,
};

/** The words `text` says that Planning never does, in `language`: the engine's, then a booking's. */
export function planningForbiddenIn(text: string, language: 'en' | 'de'): string[] {
  return [...forbiddenIn(text, language), ...[...text.matchAll(BOOKING_WORDS[language])].map((match) => match[0])];
}

/**
 * `root` says none of the engine's words (workspace, resource, booking type) in `language`, nor English ones; the
 * product's own name aside.
 */
export function expectPlanningWords(root: Element, language: 'en' | 'de'): void {
  // The page's own part: the app's frame around it (its account menu's "My bookings") is every product's.
  const page = root.querySelector('main') ?? root;
  expect(planningForbiddenIn(planningText(page).replace(PRODUCT_NAME, ''), language)).toEqual([]);
}
