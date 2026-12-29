/**
 * What My leave's cards show, read as `<os-balances>` reads it: each allowance of the workspace the person may see, for
 * them, for each of their groups it covers or, where it's shared, for all; the next leave year's too once something is
 * booked in it; and the days worth taking beside a public holiday.
 */
import type { ApiClient, Schemas } from '@open-scheduler/core';
import { nextDay, previousDay } from '../../admin/zoned';
import { problemOf, unwrap } from '../../api/problems';
import type { QuotaOut } from '../../api/types';
import type { LeaveData } from './data';

export type Balance = Schemas['BalanceOut'];
export type Bridge = Schemas['BridgeOut'];

export interface CardData {
  quota: QuotaOut;
  balance: Balance;
}

/** What a card is called: a group's allowance names the group too. */
export function cardName({ quota, balance }: CardData): string {
  return quota.per === 'group' ? `${quota.name} · ${balance.subject_name ?? balance.subject}` : quota.name;
}

/** An allowance's cards: this leave year's and, once something is booked in it, the next one's. */
export type Allowance = readonly CardData[];

/** The allowances shown before "Show all". */
export const SHOWN = 4;

/** Null for one the person may not see, or that is gone. */
async function balanceOf(
  library: ApiClient,
  quota: QuotaOut,
  subject: string | null,
  date: string | null,
  signal: AbortSignal,
): Promise<Balance | null> {
  const query = { ...(subject === null ? {} : { subject: [subject] }), ...(date === null ? {} : { date }) };
  try {
    const page = await unwrap(
      library.GET('/v1/quotas/{quota_id}/balances', { params: { path: { quota_id: quota.id }, query }, signal }),
    );
    return page.items[0] ?? null;
  } catch (error) {
    if (signal.aborted) throw error;
    const { problem, handled } = problemOf(error);
    if (!handled && (problem.status === 403 || problem.status === 404)) return null;
    throw error;
  }
}

/** `over`: nobody can ask for its leave any more, so it is shown only while something is booked in it. */
async function readAllowance(
  library: ApiClient,
  quota: QuotaOut,
  subject: string | null,
  over: boolean,
  signal: AbortSignal,
): Promise<Allowance> {
  const balance = await balanceOf(library, quota, subject, null, signal);
  if (!balance) return [];
  const now = over && balance.used === 0 ? [] : [{ quota, balance }];
  if (quota.per !== 'resource' || quota.period !== 'year' || balance.period_end === null) return now;
  const next = await balanceOf(library, quota, subject, nextDay(balance.period_end), signal);
  const booked = next && next.period_start !== balance.period_start && next.used > 0;
  return booked ? [...now, { quota, balance: next }] : now;
}

/**
 * The allowances the person may see, their own first, at most `limit`, and whether there are more. Some answers may be
 * refusals, so it reads on, in growing steps, until it has one past the limit.
 */
export async function readAllowances(
  library: ApiClient,
  data: LeaveData,
  person: string,
  limit: number,
  signal: AbortSignal,
): Promise<{ shown: Allowance[]; more: boolean }> {
  const whose = (quota: QuotaOut): readonly (string | null)[] => {
    if (quota.per === 'group') return (quota.group_ids ?? []).filter((group) => data.groups.includes(group));
    return [{ resource: person, user: data.me, workspace: null }[quota.per]];
  };
  const asked = [
    ...data.counted.filter((quota) => quota.per !== 'workspace'),
    ...data.counted.filter((quota) => quota.per === 'workspace'),
  ].flatMap((quota) => whose(quota).map((subject) => ({ quota, subject })));
  const archived = new Set(data.types.filter((type) => type.archived).map((type) => type.id));
  const over = (quota: QuotaOut) => quota.booking_type_ids.every((id) => archived.has(id));
  const found: Allowance[] = [];
  let next = 0;
  for (let step = limit + 1; next < asked.length && found.length <= limit; step *= 2) {
    const read = await Promise.all(
      asked
        .slice(next, next + step)
        .map(({ quota, subject }) => readAllowance(library, quota, subject, over(quota), signal)),
    );
    found.push(...read.filter((allowance) => allowance.length > 0));
    next += step;
  }
  return { shown: found.slice(0, limit), more: found.length > limit };
}

/** The days worth taking in the year from `today`; none when they can't be read: they are extra. */
export async function readBridges(
  library: ApiClient,
  workspace: string,
  person: string,
  today: string,
  locale: string,
  signal: AbortSignal,
): Promise<Bridge[]> {
  const [year = 0, month = 1, day = 1] = today.split('-').map(Number);
  const to = previousDay(new Date(Date.UTC(year + 1, month - 1, day)).toISOString().slice(0, 10));
  try {
    const found = await unwrap(
      library.GET('/v1/workspaces/{workspace_id}/bridge-days', {
        params: { path: { workspace_id: workspace }, query: { resource: person, from: today, to, locale } },
        signal,
      }),
    );
    return found.items;
  } catch (error) {
    if (signal.aborted) throw error;
    return [];
  }
}
