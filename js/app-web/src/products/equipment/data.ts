/**
 * What Equipment & rooms' pages read together (M10 spec §6.2, §6.3): its zone, its categories with their booking rules'
 * grid, its sites, its Maintenance and what the person may do there; and the day a link (`?date=`) opens.
 */
import type { ApiClient, FieldDef } from '@open-scheduler/core';
import type { ProductsClient } from '../../api/clients';
import { unwrap } from '../../api/problems';
import type { EquipmentOut } from '../../api/types';
import { type ApiState, useApi } from '../../api/use-api';
import { readAll } from '../../reads/pages';
import { useClients } from '../../session/session';

export type Preset = EquipmentOut['categories'][number]['preset'];
export type Handover = 'none' | 'staff' | 'self';

export interface EquipmentCategory {
  /** Its resource type's id: the category's items are of it. */
  id: string;
  name: string;
  /** The booking type its items are booked with. */
  bookingType: string;
  preset: Preset;
  /** Bookings start and end on a multiple of it, in minutes, in Equipment's zone. */
  minuteStep: number;
  /** Who hands its bookings over: `staff` at the desk, `self` the borrower, `none` nobody (a room). */
  handover: Handover;
  /** Whether each of its items needs a qualification to be booked. */
  qualificationRequired: boolean;
  /** Whether a booking of it waits for an approval. */
  approval: boolean;
  /** Its booking type takes no new bookings: archived (or a prototype, which takes none at all). */
  archived: boolean;
  /**
   * How far ahead a booking of it may start at most (ISO 8601; null: no limit), one for all its items (`items` empty)
   * and those of single items, which count for them instead.
   */
  ahead: readonly { max: string | null; items: readonly string[] }[];
  /** What its items' forms ask for beside the name: its resource type's fields. */
  fieldDefs: readonly FieldDef[];
  /** The calendar of its opening hours (its resource type's), or null: open at any time. */
  calendarId: string | null;
}

export interface EquipmentSite {
  /** Its group in Equipment's tree. */
  id: string;
  label: string;
}

export interface EquipmentData {
  /** Equipment's time zone: every time a page shows or asks for is a time there. */
  zone: string;
  /** Those that can be booked, in the server's order (by name). */
  categories: EquipmentCategory[];
  /** Every category, the archived ones too, in the server's order: the admin's pages show them all. */
  allCategories: EquipmentCategory[];
  /** The tree's top groups, in the tree's order. */
  sites: EquipmentSite[];
  /** Where each item stands, by its id: the names of the groups above it, the top one first; none at the top level. */
  places: Readonly<Record<string, readonly string[]>>;
  /** The booking type that takes an item out of service; null when it is gone. */
  maintenanceType: string | null;
  /** The items marked "qualification required" themselves, beside their categories' mark. */
  requiredItems: string[];
  /**
   * A hint for what a page offers; the server decides. `desk`: hands items over; `forOthers`: and books for others at
   * the desk, which a role may leave out; `outage`: takes them out of service; `admin`: the catalogue.
   */
  can: { desk: boolean; forOthers: boolean; outage: boolean; admin: boolean };
}

const HANDOVER = 'products.equipment_handover';
const OUTAGE = 'products.equipment_outage';
const CATALOGUE = 'products.equipment_catalogue';
/** The core's own. */
const BOOK_OTHERS = 'workspace.book_others';

export async function readEquipment(
  library: ApiClient,
  products: ProductsClient,
  workspace: string,
  signal: AbortSignal,
): Promise<EquipmentData> {
  const [equipment, space, bookingTypes, resourceTypes, nodes] = await Promise.all([
    unwrap(products.GET('/v1/plugins/products/equipment', { signal })),
    unwrap(library.GET('/v1/workspaces/{workspace_id}', { params: { path: { workspace_id: workspace } }, signal })),
    readAll((cursor) =>
      unwrap(library.GET('/v1/booking-types', { params: { query: { workspace_id: workspace, cursor } }, signal })),
    ),
    readAll((cursor) =>
      unwrap(library.GET('/v1/resource-types', { params: { query: { cursor, limit: 200 } }, signal })),
    ),
    unwrap(
      library.GET('/v1/workspaces/{workspace_id}/nodes', { params: { path: { workspace_id: workspace } }, signal }),
    ),
  ]);
  const allCategories = equipment.categories.flatMap((category): EquipmentCategory[] => {
    const type = resourceTypes.find((item) => item.id === category.resource_type_id);
    const booked = bookingTypes.find((item) => item.id === category.booking_type_id);
    if (!type || !booked) return [];
    return [
      {
        id: type.id,
        name: type.name,
        bookingType: booked.id,
        preset: category.preset,
        minuteStep: booked.minute_step ?? 1,
        handover: booked.handover ?? 'none',
        qualificationRequired: category.qualification_required,
        approval: booked.approval === 'required',
        archived: booked.archived || booked.prototype === true,
        ahead: booked.rules.flatMap((rule) =>
          rule.kind === 'notice'
            ? [{ max: rule.on_violation === 'warn' ? null : (rule.max ?? null), items: rule.resource_ids ?? [] }]
            : [],
        ),
        fieldDefs: type.field_defs,
        calendarId: type.calendar_id ?? null,
      },
    ];
  });
  // An archived booking type takes no new bookings, a prototype none at all: nothing could book the category.
  const categories = allCategories.filter((category) => !category.archived);
  const sites = nodes
    .filter((node) => node.parent_id === null && node.resource_id === null)
    .sort((a, b) => a.position - b.position)
    .map((node) => ({ id: node.id, label: node.label ?? '' }));
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const placeOf = (parent: string | null): string[] => {
    const node = parent === null ? undefined : byId.get(parent);
    return node ? [...placeOf(node.parent_id), ...(node.label ? [node.label] : [])] : [];
  };
  const places = Object.fromEntries(
    nodes.flatMap((node) => (node.resource_id ? [[node.resource_id, placeOf(node.parent_id)]] : [])),
  );
  return {
    zone: space.time_zone,
    categories,
    allCategories,
    sites,
    places,
    maintenanceType: equipment.maintenance_type_id,
    requiredItems: equipment.required_items,
    can: {
      desk: equipment.can.includes(HANDOVER),
      forOthers: equipment.can.includes(HANDOVER) && equipment.can.includes(BOOK_OTHERS),
      outage: equipment.can.includes(OUTAGE),
      admin: equipment.can.includes(CATALOGUE),
    },
  };
}

export function useEquipment(workspace: string): ApiState<EquipmentData> {
  const { library, products } = useClients();
  return useApi((signal) => readEquipment(library, products, workspace, signal), [library, products, workspace]);
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** The day a link's `?date=YYYY-MM-DD` names, a real one; else null. */
export function linkedDay(search: string): string | null {
  const day = new URLSearchParams(search).get('date');
  if (!day || !DAY.test(day)) return null;
  const parsed = new Date(`${day}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === day ? day : null;
}
