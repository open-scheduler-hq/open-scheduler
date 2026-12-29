import { createApiClient } from '@open-scheduler/core';
import { describe, expect, it, vi } from 'vitest';
import { loadBalances } from '../src/balances/model';

const BASE = 'https://api.example';
const WS = 'ws-1';
const ALICE = 'res-alice';

const quota = (id: string, per: 'resource' | 'user' | 'group' | 'workspace', name = id) => ({
  id,
  workspace_id: WS,
  name,
  booking_type_ids: ['bt'],
  unit: 'days',
  per,
  period: 'year',
  allowance: 30,
});

const balance = (subject: string, extra: Record<string, unknown> = {}) => ({
  subject,
  period_start: '2028-01-01',
  period_end: '2028-12-31',
  allowance: 13,
  allowance_full: 30,
  granted: 4,
  deducted: 0,
  used: 2,
  requested: 1,
  remaining: 14,
  expiring: [{ amount: 4, on: '2028-03-31' }],
  ...extra,
});

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

function server(routes: Record<string, (url: URL) => Response>) {
  const asked: URL[] = [];
  const fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = input instanceof Request ? input : new Request(input, init);
    const url = new URL(request.url);
    asked.push(url);
    const route = Object.keys(routes).find((path) => url.pathname === path);
    if (!route) return json({ status: 404, title: 'Not Found', code: 'not_found' }, 404);
    return (routes[route] as (url: URL) => Response)(url);
  };
  return { client: createApiClient({ baseUrl: BASE, fetch: fetch as typeof globalThis.fetch }), asked };
}

describe('loadBalances', () => {
  it('reads one row per quota it may see, each for the right subject, and leaves out a 403', async () => {
    const { client, asked } = server({
      '/v1/quotas': () =>
        json({
          items: [
            quota('q-res', 'resource'),
            quota('q-user', 'user'),
            quota('q-ws', 'workspace'),
            quota('q-no', 'resource'),
          ],
        }),
      '/v1/me': () => json({ user: { id: 'u-alice', display_name: 'Alice', groups: [] }, tenant_admin: false }),
      '/v1/quotas/q-res/balances': () => json({ items: [balance(ALICE)] }),
      '/v1/quotas/q-user/balances': () => json({ items: [balance('u-alice', { allowance: 30 })] }),
      '/v1/quotas/q-ws/balances': () => json({ items: [balance('', { allowance: 30 })] }),
      '/v1/quotas/q-no/balances': () => json({ status: 403, title: 'Forbidden', code: 'forbidden' }, 403),
    });
    const found = await loadBalances(client, { workspace: WS, resource: ALICE, date: '2028-02-01', bridgeDays: false });
    expect(found.rows.map((row) => row.quota.id)).toEqual(['q-res', 'q-user', 'q-ws']);
    const subject = (id: string) => asked.find((url) => url.pathname === `/v1/quotas/${id}/balances`)?.searchParams;
    expect(subject('q-res')?.getAll('subject')).toEqual([ALICE]);
    expect(subject('q-user')?.getAll('subject')).toEqual(['u-alice']);
    expect(subject('q-ws')?.getAll('subject')).toEqual([]);
    expect(subject('q-res')?.get('date')).toBe('2028-02-01');
    expect(found.rows[0]?.prorated).toBe(true); // 13 of 30
    expect(found.rows[1]?.prorated).toBe(false);
  });

  it('reads one row for each of the reader’s groups a quota per group covers (M8 spec §14.9)', async () => {
    const { client, asked } = server({
      '/v1/quotas': () =>
        json({
          items: [
            quota('q-ws', 'workspace'),
            { ...quota('q-labs', 'group'), group_ids: ['lab-a', 'lab-b', 'lab-c'] },
            { ...quota('q-gone', 'group'), group_ids: [] },
          ],
        }),
      '/v1/me': () =>
        json({
          user: { id: 'u-alice', display_name: 'Alice', groups: ['staff', 'lab-c', 'lab-a'] },
          tenant_admin: false,
        }),
      '/v1/quotas/q-ws/balances': () => json({ items: [balance('')] }),
      '/v1/quotas/q-labs/balances': (url) => {
        const subject = url.searchParams.get('subject') ?? '';
        return json({ items: [balance(subject, { subject_name: subject === 'lab-a' ? 'Lab A' : 'Lab C' })] });
      },
    });
    const { rows } = await loadBalances(client, { workspace: WS, bridgeDays: false }); // and without a resource
    expect(rows.map((row) => [row.quota.id, row.balance.subject_name])).toEqual([
      ['q-labs', 'Lab A'],
      ['q-labs', 'Lab C'],
      ['q-ws', undefined],
    ]);
    expect(asked.some((url) => url.searchParams.get('subject') === 'lab-b')).toBe(false);
  });

  it('asks for no `me` without a per-user quota, and has nothing without quotas', async () => {
    const { client, asked } = server({ '/v1/quotas': () => json({ items: [] }) });
    const found = await loadBalances(client, { workspace: WS, resource: ALICE, bridgeDays: true });
    expect(found).toEqual({ rows: [], bridges: [], more: false });
    expect(asked.map((url) => url.pathname)).toEqual(['/v1/quotas']);
  });

  it('still shows the balances when the bridge days fail, with none suggested', async () => {
    const { client } = server({
      '/v1/quotas': () => json({ items: [quota('q-res', 'resource')] }),
      '/v1/quotas/q-res/balances': () => json({ items: [balance(ALICE)] }),
      '/v1/workspaces/ws-1/bridge-days': () => json({ status: 500, title: 'Internal', code: 'internal' }, 500),
    });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const found = await loadBalances(client, {
        workspace: WS,
        resource: ALICE,
        date: '2028-02-01',
        timeZone: 'Europe/Berlin',
        bridgeDays: true,
      });
      expect(found.rows.map((row) => row.quota.id)).toEqual(['q-res']);
      expect(found.bridges).toEqual([]);
      expect(warn).toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });

  it('leaves a per-resource quota out without a resource', async () => {
    const { client } = server({ '/v1/quotas': () => json({ items: [quota('q-res', 'resource')] }) });
    expect((await loadBalances(client, { workspace: WS, bridgeDays: false })).rows).toEqual([]);
  });

  it('suggests bridge days for a year from the date, without the ones already booked', async () => {
    const { client, asked } = server({
      '/v1/quotas': () => json({ items: [quota('q-res', 'resource')] }),
      '/v1/quotas/q-res/balances': () => json({ items: [balance(ALICE)] }),
      '/v1/workspaces/ws-1/bridge-days': () =>
        json({
          items: [
            {
              take: ['2028-05-26'],
              off: { from: '2028-05-25', to: '2028-05-28', days: 4 },
              holidays: ['Ascension Day'],
            },
            {
              take: ['2028-10-02'],
              off: { from: '2028-09-30', to: '2028-10-03', days: 4 },
              holidays: ['German Unity Day'],
            },
          ],
        }),
      '/v1/bookings': () =>
        json({
          items: [
            {
              id: 'b1',
              status: 'confirmed',
              start: '2028-10-01T22:00:00Z',
              end: '2028-10-02T22:00:00Z',
              resources: [{ resource_id: ALICE, amount: 1 }],
            },
            {
              id: 'b2',
              status: 'confirmed',
              start: '2028-05-25T22:00:00Z',
              end: '2028-05-26T22:00:00Z',
              resources: [{ resource_id: 'someone-else', amount: 1 }],
            },
          ],
          next_cursor: null,
        }),
    });
    const found = await loadBalances(client, {
      workspace: WS,
      resource: ALICE,
      date: '2028-02-01',
      bridgeDays: true,
      locale: 'de',
      timeZone: 'Europe/Berlin',
    });
    expect(found.bridges.map((bridge) => bridge.take)).toEqual([['2028-05-26']]);
    const bridges = asked.find((url) => url.pathname.endsWith('/bridge-days'))?.searchParams;
    expect([bridges?.get('resource'), bridges?.get('from'), bridges?.get('to'), bridges?.get('locale')]).toEqual([
      ALICE,
      '2028-02-01',
      '2029-01-31',
      'de',
    ]);
  });

  it('reads booked days in the workspace zone when it is given none', async () => {
    const { client, asked } = server({
      '/v1/quotas': () => json({ items: [quota('q-res', 'resource')] }),
      '/v1/quotas/q-res/balances': () => json({ items: [balance(ALICE)] }),
      '/v1/workspaces/ws-1': () => json({ id: WS, name: 'Vacation', time_zone: 'Europe/Berlin' }),
      '/v1/workspaces/ws-1/bridge-days': () =>
        json({
          items: [
            {
              take: ['2028-05-26'],
              off: { from: '2028-05-25', to: '2028-05-28', days: 4 },
              holidays: ['Ascension Day'],
            },
          ],
        }),
      // From Saturday in Berlin, 23:00 on Friday in UTC: the Friday stays free.
      '/v1/bookings': () =>
        json({
          items: [
            {
              id: 'b1',
              status: 'confirmed',
              start: '2028-05-26T22:00:00Z',
              end: '2028-05-28T22:00:00Z',
              resources: [{ resource_id: ALICE, amount: 1 }],
            },
          ],
          next_cursor: null,
        }),
    });
    const found = await loadBalances(client, { workspace: WS, resource: ALICE, date: '2028-02-01', bridgeDays: true });
    expect(found.bridges.map((bridge) => bridge.take)).toEqual([['2028-05-26']]);
    expect(asked.some((url) => url.pathname === '/v1/workspaces/ws-1')).toBe(true);
  });

  it('reads bookings only around each bridge, so a busy workspace still has the person’s', async () => {
    // 3,000 bookings of others over the year, a day each from January on, and Alice's on the bridge's Friday last.
    const others = Array.from({ length: 3000 }, (_, index) => {
      const day = new Date(Date.UTC(2028, 0, 1) + (index % 360) * 86_400_000).toISOString().slice(0, 10);
      return {
        id: `o${index}`,
        status: 'confirmed',
        start: `${day}T08:00:00Z`,
        end: `${day}T16:00:00Z`,
        resources: [{ resource_id: 'someone-else', amount: 1 }],
      };
    });
    const all = [
      ...others,
      {
        id: 'mine',
        status: 'confirmed',
        start: '2028-10-01T22:00:00Z',
        end: '2028-10-02T22:00:00Z',
        resources: [{ resource_id: ALICE, amount: 1 }],
      },
    ];
    const { client, asked } = server({
      '/v1/quotas': () => json({ items: [quota('q-res', 'resource')] }),
      '/v1/quotas/q-res/balances': () => json({ items: [balance(ALICE)] }),
      '/v1/workspaces/ws-1/bridge-days': () =>
        json({
          items: [
            {
              take: ['2028-10-02'],
              off: { from: '2028-09-30', to: '2028-10-03', days: 4 },
              holidays: ['German Unity Day'],
            },
          ],
        }),
      '/v1/bookings': (url) => {
        const from = url.searchParams.get('from') ?? '';
        const to = url.searchParams.get('to') ?? '';
        const overlapping = all.filter((booking) => booking.start < to && booking.end > from);
        const at = Number(url.searchParams.get('cursor') ?? 0);
        const next = at + 100 < overlapping.length ? String(at + 100) : null;
        return json({ items: overlapping.slice(at, at + 100), next_cursor: next });
      },
    });
    const found = await loadBalances(client, {
      workspace: WS,
      resource: ALICE,
      date: '2028-02-01',
      bridgeDays: true,
      timeZone: 'Pacific/Auckland',
    });
    expect(found.bridges).toEqual([]);
    const reads = asked.filter((url) => url.pathname === '/v1/bookings');
    expect(reads.length).toBeLessThanOrEqual(2);
  });
});
