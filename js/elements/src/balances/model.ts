/**
 * What `<os-balances>` shows (M8 spec §4.7): one row per quota of the workspace whose balance
 * the reader may see, for the right subject, and the person's bridge days that aren't booked already. Pure: it reads
 * through the client and returns data; the element draws it.
 */
import type { ApiClient, Balance, BridgeDay as Bridge, Quota } from '@open-scheduler/core';

export type { Balance, Bridge };

export interface BalanceRow {
  readonly quota: Quota;
  readonly balance: Balance;
  /** The allowance is pro-rated: it differs from the full allowance, which the row then shows beside it. */
  readonly prorated: boolean;
}

export interface Balances {
  readonly rows: readonly BalanceRow[];
  readonly bridges: readonly Bridge[];
  /** The reader may see more rows than the query's `limit`. */
  readonly more: boolean;
}

export interface BalancesQuery {
  readonly workspace: string;
  /** The person: the subject of `per: "resource"` quotas and of the bridge days. */
  readonly resource?: string | undefined;
  /** The day whose period shows (`YYYY-MM-DD`); default: today in the workspace's zone, as the server takes it. */
  readonly date?: string | undefined;
  readonly bridgeDays: boolean;
  /** The most rows to read; default: all. */
  readonly limit?: number | undefined;
  readonly locale?: string | undefined;
  /** The zone bookings' days and today are read in, for the bridge days; default: the workspace's. */
  readonly timeZone?: string | undefined;
}

const PAGE = 100;
const MOST_BOOKINGS = 1000; // bookings read around one bridge, at most

/** `YYYY-MM-DD` of a date `days` days and `months` months after `day`. */
function shifted(day: string, months: number, days = 0): string {
  const [year, month, date] = day.split('-').map(Number) as [number, number, number];
  const moved = new Date(Date.UTC(year, month - 1 + months, date + days));
  return moved.toISOString().slice(0, 10);
}

function localDay(instant: string, timeZone: string | undefined): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date(instant));
}

/** Every day from the start's local day to the day before the end's (an end at midnight belongs to the day before). */
function daysOf(start: string, end: string, timeZone: string | undefined): string[] {
  const first = localDay(start, timeZone);
  const last = localDay(new Date(new Date(end).getTime() - 1).toISOString(), timeZone);
  const found: string[] = [];
  for (let day = first; day <= last && found.length < 400; day = shifted(day, 0, 1)) found.push(day);
  return found;
}

async function quotasOf(client: ApiClient, workspace: string): Promise<Quota[]> {
  const found: Quota[] = [];
  let cursor: string | null | undefined;
  do {
    const { data, error } = await client.GET('/v1/quotas', {
      params: { query: { workspace_id: workspace, limit: PAGE, ...(cursor ? { cursor } : {}) } },
    });
    if (error || !data) throw error ?? new Error('no quotas');
    found.push(...data.items.filter((quota) => quota.prototype !== true)); // counts nothing (M10 spec §3.6)
    cursor = data.next_cursor;
  } while (cursor);
  return found;
}

async function balanceOf(
  client: ApiClient,
  quota: Quota,
  subject: string | undefined,
  date: string | undefined,
): Promise<Balance | undefined> {
  const query = { ...(subject === undefined ? {} : { subject: [subject] }), ...(date ? { date } : {}) };
  const { data, error, response } = await client.GET('/v1/quotas/{quota_id}/balances', {
    params: { path: { quota_id: quota.id }, query },
  });
  if (response.status === 403 || response.status === 404) return undefined; // the reader may not see it, or it's gone
  if (error || !data) throw error ?? new Error('no balance');
  return data.items[0];
}

/**
 * Days the person has an active booking on in `from`..`to` (a bridge's few days), in the workspace. The bookings
 * route can't filter by resource, so the window is kept to the bridge: a day more on each side covers every zone.
 */
async function bookedDays(
  client: ApiClient,
  query: BalancesQuery & { resource: string },
  from: string,
  to: string,
): Promise<Set<string>> {
  const booked = new Set<string>();
  let cursor: string | null | undefined;
  let read = 0;
  do {
    const { data, error } = await client.GET('/v1/bookings', {
      params: {
        query: {
          workspace_id: query.workspace,
          from: `${shifted(from, 0, -1)}T00:00:00Z`,
          to: `${shifted(to, 0, 2)}T00:00:00Z`,
          status: ['requested', 'confirmed'],
          limit: PAGE,
          ...(cursor ? { cursor } : {}),
        },
      },
    });
    if (error || !data) throw error ?? new Error('no bookings');
    for (const booking of data.items) {
      if (!booking.resources.some((held) => held.resource_id === query.resource)) continue;
      for (const day of daysOf(booking.start, booking.end, query.timeZone)) booked.add(day);
    }
    read += data.items.length;
    cursor = data.next_cursor;
  } while (cursor && read < MOST_BOOKINGS);
  return booked;
}

async function bridgesOf(client: ApiClient, query: BalancesQuery & { resource: string }, from: string) {
  const to = shifted(from, 12, -1);
  const { data, error, response } = await client.GET('/v1/workspaces/{workspace_id}/bridge-days', {
    params: {
      path: { workspace_id: query.workspace },
      query: { resource: query.resource, from, to, ...(query.locale ? { locale: query.locale } : {}) },
    },
  });
  if (response.status === 403 || response.status === 404) return [];
  if (error || !data) {
    // Suggestions are extra: a failing read (a holiday library's error) leaves them out, not the balances.
    console.warn(`Couldn't read the bridge days: HTTP ${response.status}`, error);
    return [];
  }
  const free = await Promise.all(
    data.items.map(async (bridge) => {
      const first = bridge.take[0];
      const last = bridge.take[bridge.take.length - 1];
      if (!first || !last) return true;
      const booked = await bookedDays(client, query, first, last);
      return !bridge.take.some((day) => booked.has(day));
    }),
  );
  return data.items.filter((_, index) => free[index]);
}

function today(timeZone: string | undefined): string {
  return localDay(new Date().toISOString(), timeZone);
}

/** The workspace's zone, for reading days as its bookings lie; undefined (the browser's) if it can't be read. */
async function zoneOf(client: ApiClient, workspace: string): Promise<string | undefined> {
  const { data } = await client.GET('/v1/workspaces/{workspace_id}', { params: { path: { workspace_id: workspace } } });
  return data?.time_zone;
}

/** A balance to read: a quota, and its subject unless it's the workspace's. */
type Candidate = readonly [quota: Quota, subject: string | undefined];

/**
 * The balances the reader may see, at most `limit`, in the candidates' order, and whether there are more.
 * Some answers may be refusals, so it reads on, in growing steps, until it has one past the limit.
 */
async function readRows(
  client: ApiClient,
  candidates: readonly Candidate[],
  date: string | undefined,
  limit: number,
): Promise<{ rows: BalanceRow[]; more: boolean }> {
  const rows: BalanceRow[] = [];
  let next = 0;
  for (let step = limit + 1; next < candidates.length && rows.length <= limit; step *= 2) {
    const read = await Promise.all(
      candidates.slice(next, next + step).map(async ([quota, subject]): Promise<BalanceRow | undefined> => {
        const balance = await balanceOf(client, quota, subject, date);
        if (!balance) return undefined;
        const full = balance.allowance_full;
        const prorated =
          balance.allowance !== null && full !== null && full !== undefined && balance.allowance !== full;
        return { quota, balance, prorated };
      }),
    );
    rows.push(...read.filter((row): row is BalanceRow => row !== undefined));
    next += step;
  }
  return { rows: rows.slice(0, limit), more: rows.length > limit };
}

/**
 * The rows and bridge days for `query`. Network failures and unexpected answers reject, except the bridge days': a
 * failing bridge-days answer only leaves the suggestions out.
 */
export async function loadBalances(client: ApiClient, query: BalancesQuery): Promise<Balances> {
  const quotas = await quotasOf(client, query.workspace);
  if (!quotas.length) return { rows: [], bridges: [], more: false };
  let me: string | undefined;
  let groups: readonly string[] = [];
  if (quotas.some((quota) => quota.per === 'user' || quota.per === 'group')) {
    const { data } = await client.GET('/v1/me');
    me = data?.user.id;
    groups = data?.user.groups ?? [];
  }
  const { resource } = query;
  const own: Candidate[] = [];
  const shared: Candidate[] = []; // the workspace's, such as project budgets: after the subject's own
  for (const quota of quotas) {
    if (quota.per === 'resource') {
      if (resource) own.push([quota, resource]);
    } else if (quota.per === 'user') {
      if (me) own.push([quota, me]);
    } else if (quota.per === 'group') {
      // One row for each of the reader's groups that the quota covers: their bookings use every one of them.
      for (const group of quota.group_ids ?? []) if (groups.includes(group)) own.push([quota, group]);
    } else shared.push([quota, undefined]);
  }
  const limit = query.limit ?? Number.POSITIVE_INFINITY;
  const { rows, more } = await readRows(client, [...own, ...shared], query.date, limit);
  let bridges: Bridge[] = [];
  if (query.bridgeDays && resource && rows.length) {
    const timeZone = query.timeZone ?? (await zoneOf(client, query.workspace));
    bridges = await bridgesOf(client, { ...query, resource, timeZone }, query.date ?? today(timeZone));
  }
  return { rows, bridges, more };
}
