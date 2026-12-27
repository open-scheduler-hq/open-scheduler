/**
 * The names a page of bookings shows: the workspaces, the booking types of the workspaces
 * present, the tenant's resources (1,000 a page) and the people a page's `include=users` named. Read once per page.
 */
import type { ApiClient, BookingType, User } from '@open-scheduler/core';
import { unwrap } from '../api/problems';
import type { DaysOf } from '../ui/when';
import { readAll } from './pages';

export interface Names {
  workspace(id: string): string | null;
  bookingType(id: string): BookingType | null;
  resource(id: string): string | null;
  /** The account of the person a resource is; null for any other resource. */
  accountOf(id: string): string | null;
  user(id: string | null | undefined): string | null;
  /**
   * Whose days a booking has when its type books whole or half days: its workspace's, whatever the reader's own zone
   * (January 25 to 27 in Berlin is that in New York too). Null for any other type: times in the reader's zone.
   */
  days(item: { workspace_id: string; booking_type_id: string }): DaysOf | null;
}

export const NAMES_PAGE = 200;
export const RESOURCES_PAGE = 1000;

/** Whose days a booking has: its workspace's for a type of whole or half days, else null (times, in the reader's zone). */
export function daysOfType(granularity: string | undefined, zone: string | undefined): DaysOf | null {
  const halves = granularity === 'half_day';
  return (granularity === 'day' || halves) && zone ? { zone, halves } : null;
}

export async function readNames(
  library: ApiClient,
  wanted: { workspaces: Iterable<string>; users?: readonly User[] },
  signal?: AbortSignal,
): Promise<Names> {
  const present = [...new Set(wanted.workspaces)];
  const [workspaces, resources, ...types] = await Promise.all([
    readAll((cursor) =>
      unwrap(
        library.GET('/v1/workspaces', {
          params: { query: { limit: NAMES_PAGE, ...(cursor ? { cursor } : {}) } },
          signal,
        }),
      ),
    ),
    present.length === 0
      ? Promise.resolve([])
      : readAll((cursor) =>
          unwrap(
            library.GET('/v1/resources', {
              params: { query: { limit: RESOURCES_PAGE, ...(cursor ? { cursor } : {}) } },
              signal,
            }),
          ),
        ),
    ...present.map((workspace_id) =>
      readAll((cursor) =>
        unwrap(
          library.GET('/v1/booking-types', {
            params: { query: { workspace_id, limit: NAMES_PAGE, ...(cursor ? { cursor } : {}) } },
            signal,
          }),
        ),
      ),
    ),
  ]);
  const workspaceNames = new Map(workspaces.map((workspace) => [workspace.id, workspace.name]));
  const zones = new Map(workspaces.map((workspace) => [workspace.id, workspace.time_zone]));
  const resourceNames = new Map(resources.map((resource) => [resource.id, resource.name]));
  const accounts = new Map(resources.map((resource) => [resource.id, resource.user_id ?? null]));
  const bookingTypes = new Map(types.flat().map((type) => [type.id, type]));
  const users = new Map((wanted.users ?? []).map((user) => [user.id, user.display_name]));
  return {
    workspace: (id) => workspaceNames.get(id) ?? null,
    bookingType: (id) => bookingTypes.get(id) ?? null,
    resource: (id) => resourceNames.get(id) ?? null,
    accountOf: (id) => accounts.get(id) ?? null,
    user: (id) => (id ? (users.get(id) ?? null) : null),
    days: (item) => daysOfType(bookingTypes.get(item.booking_type_id)?.granularity, zones.get(item.workspace_id)),
  };
}
