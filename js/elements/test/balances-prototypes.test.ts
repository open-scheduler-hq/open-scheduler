// A prototype quota counts nothing, so the balances show no row for it and never ask for its numbers (M10 spec §3.6).
import { createApiClient } from '@open-scheduler/core';
import { describe, expect, it } from 'vitest';
import { loadBalances } from '../src/balances/model';

const BASE = 'https://api.example';
const WS = 'ws-1';
const ALICE = 'res-alice';

const quota = (id: string, prototype: boolean) => ({
  id,
  workspace_id: WS,
  name: id,
  booking_type_ids: ['bt'],
  unit: 'days',
  per: 'resource',
  period: 'year',
  allowance: 30,
  prototype,
});

const balance = {
  subject: ALICE,
  period_start: '2028-01-01',
  period_end: '2028-12-31',
  allowance: 30,
  allowance_full: 30,
  granted: 0,
  deducted: 0,
  used: 2,
  requested: 0,
  remaining: 28,
  expiring: [],
};

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

describe('loadBalances and prototype quotas', () => {
  it('gives a prototype quota no row and asks for none of its balances', async () => {
    const asked: string[] = [];
    const fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL((input instanceof Request ? input : new Request(input, init)).url);
      asked.push(url.pathname);
      if (url.pathname === '/v1/quotas') return json({ items: [quota('q-pattern', true), quota('q-real', false)] });
      if (url.pathname === '/v1/quotas/q-real/balances') return json({ items: [balance] });
      return json({ status: 404, title: 'Not Found', code: 'not_found' }, 404);
    };
    const client = createApiClient({ baseUrl: BASE, fetch: fetch as typeof globalThis.fetch });
    const found = await loadBalances(client, { workspace: WS, resource: ALICE, bridgeDays: false });
    expect(found.rows.map((row) => row.quota.id)).toEqual(['q-real']);
    expect(asked).not.toContain('/v1/quotas/q-pattern/balances');
  });
});
