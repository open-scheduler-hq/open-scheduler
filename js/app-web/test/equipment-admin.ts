/**
 * Equipment & rooms' test data for the admin's pages and Rooms (M10 spec §6.3): its tree with an account, a retired
 * item and one outside the tree; the library's resources as it lists them; what `useEquipment` reads in the world of
 * `test/equipment.ts`; and a page's words, for `forbiddenIn`.
 */
import type { Schemas } from '@open-scheduler/core';
import type { EquipmentData } from '../src/products/equipment/data';
import { resourceOut } from './admin';
import { ADMIN, EQUIPMENT_WORKSPACE, type EquipmentWorld, equipmentWorld, ITEMS, NODES } from './equipment';
import { type FakeRequest, type Handler, json } from './fake-api';

/** An account placed in Equipment's tree: a resource that isn't one of a category's items. */
export const ACCOUNT = resourceOut({ id: 'r-anna', name: 'Anna', resource_type_id: 'type-person' });

/** A microscope no longer bookable after June 2026, in the lab. */
export const RETIRED = resourceOut({
  id: 'r-old',
  name: 'Old microscope',
  resource_type_id: 'rt-instrument',
  active_until: '2026-06-30',
});

/** A loan item of Equipment's that is in no place of its tree. */
export const OUTSIDE = resourceOut({ id: 'r-outside', name: 'Spare cable', resource_type_id: 'rt-loan' });

/** `ITEMS`, the retired one, the one outside the tree and the account, as the library has them. */
export const ADMIN_RESOURCES = [...ITEMS, RETIRED, OUTSIDE, ACCOUNT];

/**
 * `NODES` with the account under North and the retired microscope in the lab. In tree order: Main (Lab (Microscope,
 * Old microscope), Laptop), North (Anna), Room Ada.
 */
export const ADMIN_NODES: Schemas['NodeOut'][] = [
  ...NODES,
  {
    id: 'n-anna',
    workspace_id: EQUIPMENT_WORKSPACE,
    parent_id: 'n-north',
    resource_id: 'r-anna',
    label: null,
    position: 0,
  },
  {
    id: 'n-old',
    workspace_id: EQUIPMENT_WORKSPACE,
    parent_id: 'n-lab',
    resource_id: 'r-old',
    label: null,
    position: 1,
  },
];

const CATEGORIES: EquipmentData['categories'] = [
  {
    id: 'rt-instrument',
    name: 'Instruments',
    bookingType: 'bt-instrument',
    preset: 'instrument',
    minuteStep: 30,
    handover: 'staff',
    qualificationRequired: true,
    approval: true,
    archived: false,
    ahead: [],
    fieldDefs: [],
    calendarId: null,
  },
  {
    id: 'rt-loan',
    name: 'Loan items',
    bookingType: 'bt-loan',
    preset: 'loan',
    minuteStep: 30,
    handover: 'staff',
    qualificationRequired: false,
    approval: false,
    archived: false,
    ahead: [],
    fieldDefs: [],
    calendarId: null,
  },
  {
    id: 'rt-room',
    name: 'Meeting rooms',
    bookingType: 'bt-room',
    preset: 'room',
    minuteStep: 15,
    handover: 'none',
    qualificationRequired: false,
    approval: false,
    archived: false,
    ahead: [],
    fieldDefs: [],
    calendarId: null,
  },
];

/** What `useEquipment` reads for an admin in `equipmentWorld`, for a component tested on its own. */
export const EQUIPMENT_DATA: EquipmentData = {
  zone: 'Europe/Berlin',
  categories: CATEGORIES,
  allCategories: CATEGORIES,
  sites: [
    { id: 'n-main', label: 'Main' },
    { id: 'n-north', label: 'North' },
  ],
  maintenanceType: 'bt-maintenance',
  places: { 'r-microscope': ['Main', 'Lab'], 'r-laptop': ['Main'], 'r-ada': [] },
  requiredItems: ['r-laptop'],
  can: { desk: true, forOthers: true, outage: true, admin: true },
};

/**
 * The library's `GET /v1/resources` over `all`: by `resource_type_id`, `id` and `q` when asked, a page of `limit`
 * (or `pageSize`, when smaller) from the offset its cursor names.
 */
export function resourcesAnswer(all: readonly Schemas['ResourceOut'][], options: { pageSize?: number } = {}): Handler {
  return (request: FakeRequest) => {
    const { query } = request;
    const type = query.get('resource_type_id');
    const ids = query.getAll('id');
    const text = query.get('q')?.toLowerCase();
    const found = all.filter(
      (resource) =>
        (type === null || resource.resource_type_id === type) &&
        (ids.length === 0 || ids.includes(resource.id)) &&
        (!text || resource.name.toLowerCase().includes(text)),
    );
    const size = Math.min(Number(query.get('limit') ?? '100'), options.pageSize ?? Number.POSITIVE_INFINITY);
    const at = Number(query.get('cursor') ?? '0');
    const next = at + size < found.length ? String(at + size) : null;
    return json({ items: found.slice(at, at + size), next_cursor: next });
  };
}

/** `equipmentWorld` for an admin (unless `held` says otherwise) whose tree is `ADMIN_NODES` over `ADMIN_RESOURCES`. */
export function adminWorld(options: EquipmentWorld = {}) {
  return equipmentWorld({
    held: ADMIN,
    ...options,
    more: {
      'GET /api/v1/workspaces/{workspace_id}/nodes': () => json(ADMIN_NODES),
      'GET /api/v1/resources': resourcesAnswer(ADMIN_RESOURCES),
      'GET /api/v1/workspaces/{workspace_id}/utilization': () =>
        json({ step: 'month', time_zone: 'Europe/Berlin', buckets: [], resources: [] }),
      ...(options.more ?? {}),
    },
  });
}

const SAID = ['aria-label', 'title', 'placeholder', 'alt'];

/** What `root` (the body) says: its text, and its elements' labels, titles, placeholders and pictures' texts. */
export function pageText(root: HTMLElement = document.body): string {
  const said = [root, ...root.querySelectorAll(SAID.map((name) => `[${name}]`).join(','))].flatMap((element) =>
    SAID.map((name) => element.getAttribute(name) ?? '').filter((value) => value !== ''),
  );
  return [root.textContent ?? '', ...said].join('\n');
}
