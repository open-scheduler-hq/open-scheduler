/**
 * People's directory answer (M10 spec §4.1): whether People is set up in the organization (`ready`) and which of its
 * writes the person may make (`can`), read once per organization by the shell. It is a hint for what pages and buttons
 * show; each request still decides. Null while reading, without the products plugin (404) and when the read fails.
 */
import type { ProductsClient } from '../api/clients';
import { useShell } from '../products/shell-data';

export interface Directory {
  readonly ready: boolean;
  readonly can: ReadonlySet<string>;
}

export const PEOPLE_WRITE = 'products.people_write';
export const PEOPLE_PLAN = 'products.people_plan';
export const PEOPLE_INVITE = 'products.people_invite';
export const LOCATION_WRITE = 'products.location_write';

export async function readDirectory(products: ProductsClient, signal: AbortSignal): Promise<Directory | null> {
  try {
    const { data } = await products.GET('/v1/plugins/products/directory', { signal });
    return data ? { ready: data.ready, can: new Set(data.can) } : null;
  } catch {
    return null;
  }
}

/** The organization's directory answer, from the shell; null outside an organization's pages. */
export function useDirectory(): Directory | null {
  return useShell()?.directory ?? null;
}

/** Whether the person may add, import, change and remove people (`products.people_manage`). */
export const canWritePeople = (directory: Directory | null) => directory?.can.has(PEOPLE_WRITE) === true;
/** Whether the person may change Team, Job role and Skills (`products.people_manage_planning`, or a manager). */
export const canPlan = (directory: Directory | null) => directory?.can.has(PEOPLE_PLAN) === true;
/** Whether the person may invite people from People (`products.people_invite`). */
export const canInvite = (directory: Directory | null) => directory?.can.has(PEOPLE_INVITE) === true;
/** Whether the person may add, change and remove locations (`products.location_manage`). */
export const canWriteLocations = (directory: Directory | null) => directory?.can.has(LOCATION_WRITE) === true;
