/**
 * A booking type's "Budget" (M8 spec §7.3): an hour budget kept as a quota of the workspace on
 * this type alone, counted by share of working hours with no period; the oldest such quota is the budget.
 */
import type { Schemas } from '@open-scheduler/core';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { adminApi, balanceOut, bookingTypeOut, quotaOut, sent, workspaceOut } from './admin';
import { type Handler, json, refused } from './fake-api';
import { renderApp } from './render';

const LAB = workspaceOut('w-lab', 'Lab');
const PAGE = '/o/a/admin/advanced/workspaces/w-lab/booking-types/bt-apollo';
const APOLLO = bookingTypeOut({ id: 'bt-apollo', name: 'Apollo' });

function budget(id: string, allowance: number, created: string, extra: Partial<Schemas['QuotaOut']> = {}) {
  return quotaOut({
    id,
    name: `Budget ${id}`,
    booking_type_ids: ['bt-apollo'],
    unit: 'working_hours',
    per: 'workspace',
    period: 'none',
    weight: 'share',
    allowance,
    on_exceed: 'warn',
    created_at: created,
    ...extra,
  });
}

function api(quotas: Schemas['QuotaOut'][], balance = balanceOut('w-lab'), routes: Record<string, Handler> = {}) {
  let stored = quotas;
  return adminApi({
    'GET /api/v1/workspaces': () => json({ items: [LAB], next_cursor: null, actions: { 'w-lab': ['admin'] } }),
    'GET /api/v1/workspaces/{workspace_id}': () => json(LAB),
    'GET /api/v1/plugins': () => json([]),
    'GET /api/v1/booking-types': () => json({ items: [APOLLO], next_cursor: null }),
    'GET /api/v1/booking-types/{booking_type_id}': () => json(APOLLO),
    'GET /api/v1/quotas': () => json({ items: stored, next_cursor: null }),
    'GET /api/v1/quotas/{quota_id}/balances': () => json({ items: [balance], next_cursor: null }),
    'POST /api/v1/quotas': (request) => {
      const created = { ...budget('q-made', 0, '2026-12-10T00:00:00Z'), ...(request.body as object) };
      stored = [...stored, created];
      return json(created, 201);
    },
    'PATCH /api/v1/quotas/{quota_id}': (request) => {
      const id = request.params.quota_id;
      stored = stored.map((item) => (item.id === id ? { ...item, ...(request.body as object) } : item));
      return json(stored.find((item) => item.id === id));
    },
    'DELETE /api/v1/quotas/{quota_id}': (request) => {
      stored = stored.filter((item) => item.id !== request.params.quota_id);
      return new Response(null, { status: 204 });
    },
    ...routes,
  });
}

async function section() {
  return within(await screen.findByRole('region', { name: 'Budget' }));
}

/** The hours field once the quotas are read: it takes nothing before. */
async function hoursOnceRead(area: Awaited<ReturnType<typeof section>>) {
  const hours = (await area.findByLabelText('Hours')) as HTMLInputElement;
  await waitFor(() => expect(hours.disabled).toBe(false));
  return hours;
}

describe('a booking type’s budget', () => {
  it('starts empty, with Save off until hours are typed, and creates the quota', async () => {
    const fake = api([budget('q-user', 50, '2026-01-01T00:00:00Z', { per: 'user' })]); // not a budget: per user
    renderApp(PAGE, fake);
    const area = await section();
    const hours = await hoursOnceRead(area);
    expect(hours.value).toBe('');
    const save = area.getByRole('button', { name: 'Save budget' }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    expect(area.queryByRole('button', { name: 'Remove budget' })).toBeNull();
    fireEvent.change(hours, { target: { value: '100' } });
    expect(save.disabled).toBe(false);
    fireEvent.click(save);
    await waitFor(() => expect(sent(fake.requests, 'POST', '/api/v1/quotas')).toHaveLength(1));
    expect(sent(fake.requests, 'POST', '/api/v1/quotas')[0]?.body).toEqual({
      workspace_id: 'w-lab',
      name: 'Budget: Apollo',
      booking_type_ids: ['bt-apollo'],
      unit: 'working_hours',
      per: 'workspace',
      period: 'none',
      weight: 'share',
      allowance: 100,
      on_exceed: 'warn',
    });
    expect(await area.findByRole('button', { name: 'Remove budget' })).toBeTruthy();
  });

  it('shows the oldest matching quota’s use, says when there are several, and patches its allowance', async () => {
    // `used` holds the 10 h still waiting: `requested` is a part of it, not more.
    const used = balanceOut('w-lab', { allowance: 100, used: 40, requested: 10, remaining: 60 });
    const fake = api([budget('q-new', 80, '2026-06-01T00:00:00Z'), budget('q-old', 100, '2026-01-01T00:00:00Z')], used);
    renderApp(PAGE, fake);
    const area = await section();
    expect(await area.findByText('Booked 40 h of 100 h, 60 h left.')).toBeTruthy();
    expect(((await area.findByLabelText('Hours')) as HTMLInputElement).value).toBe('100');
    const several = area.getByText(/More than one quota/);
    expect(several.querySelector('a')?.getAttribute('href')).toBe('/o/a/admin/advanced/workspaces/w-lab/quotas');
    expect(area.getByRole('link', { name: 'Open the quota' }).getAttribute('href')).toBe(
      '/o/a/admin/advanced/workspaces/w-lab/quotas/q-old',
    );
    fireEvent.change(area.getByLabelText('Hours'), { target: { value: '120' } });
    fireEvent.click(area.getByRole('button', { name: 'Save budget' }));
    await waitFor(() => expect(sent(fake.requests, 'PATCH', '/api/v1/quotas/q-old')).toHaveLength(1));
    expect(sent(fake.requests, 'PATCH', '/api/v1/quotas/q-old')[0]?.body).toEqual({ allowance: 120 });
  });

  it('removes the budget after asking', async () => {
    const fake = api([budget('q-old', 100, '2026-01-01T00:00:00Z')]);
    renderApp(PAGE, fake);
    const area = await section();
    fireEvent.click(await area.findByRole('button', { name: 'Remove budget' }));
    fireEvent.click(area.getByRole('button', { name: 'Remove this budget' }));
    await waitFor(() => expect(sent(fake.requests, 'DELETE', '/api/v1/quotas/q-old')).toHaveLength(1));
    await waitFor(() => expect((area.getByLabelText('Hours') as HTMLInputElement).value).toBe('')); // read again
  });

  it('says a refusal', async () => {
    const fake = api([], balanceOut('w-lab'), { 'POST /api/v1/quotas': () => refused(403, 'forbidden') });
    renderApp(PAGE, fake);
    const area = await section();
    fireEvent.change(await hoursOnceRead(area), { target: { value: '5' } });
    fireEvent.click(area.getByRole('button', { name: 'Save budget' }));
    expect(await area.findByRole('alert')).toBeTruthy();
  });

  it('keeps Save off while the quotas are unread, so it never makes a second budget', async () => {
    const fake = api([budget('q-old', 100, '2026-01-01T00:00:00Z')], balanceOut('w-lab'), {
      'GET /api/v1/quotas': () => json({ detail: 'down' }, 503),
    });
    renderApp(PAGE, fake);
    const area = await section();
    const hours = (await area.findByLabelText('Hours')) as HTMLInputElement;
    await waitFor(() => expect(area.getByText(/down|error/i)).toBeTruthy());
    fireEvent.change(hours, { target: { value: '100' } });
    expect((area.getByRole('button', { name: 'Save budget' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.submit(hours.closest('form') as HTMLFormElement);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(sent(fake.requests, 'POST', '/api/v1/quotas')).toHaveLength(0);
  });

  it('says how far over the budget is, not a negative number left', async () => {
    const over = balanceOut('w-lab', { allowance: 100, used: 116, requested: 6, remaining: -16 });
    renderApp(PAGE, api([budget('q-old', 100, '2026-01-01T00:00:00Z')], over));
    const area = await section();
    expect(await area.findByText('Booked 116 h of 100 h, 16 h over.')).toBeTruthy();
  });
});

describe('deleting a booking type', () => {
  it('removes its budget with it', async () => {
    const other = budget('q-other', 10, '2026-01-01T00:00:00Z', { booking_type_ids: ['bt-other'] });
    const fake = api([budget('q-old', 100, '2026-01-01T00:00:00Z'), other], balanceOut('w-lab'), {
      'DELETE /api/v1/booking-types/{booking_type_id}': () => new Response(null, { status: 204 }),
    });
    renderApp('/o/a/admin/advanced/workspaces/w-lab/booking-types', fake);
    const row = (await screen.findByRole('link', { name: 'Apollo' })).closest('tr') as HTMLElement;
    fireEvent.click(within(row).getByRole('button', { name: 'Delete' }));
    fireEvent.click(within(row).getByRole('button', { name: 'Delete this booking type' }));
    await waitFor(() => expect(sent(fake.requests, 'DELETE', '/api/v1/quotas/q-old')).toHaveLength(1));
    expect(sent(fake.requests, 'DELETE', '/api/v1/quotas/q-other')).toHaveLength(0);
    expect((await screen.findByRole('status')).textContent).toBe('Deleted.');
  });

  it('says so when its budget stays', async () => {
    const fake = api([budget('q-old', 100, '2026-01-01T00:00:00Z')], balanceOut('w-lab'), {
      'DELETE /api/v1/booking-types/{booking_type_id}': () => new Response(null, { status: 204 }),
      'DELETE /api/v1/quotas/{quota_id}': () => json({ detail: 'down' }, 503),
    });
    renderApp('/o/a/admin/advanced/workspaces/w-lab/booking-types', fake);
    const row = (await screen.findByRole('link', { name: 'Apollo' })).closest('tr') as HTMLElement;
    fireEvent.click(within(row).getByRole('button', { name: 'Delete' }));
    fireEvent.click(within(row).getByRole('button', { name: 'Delete this booking type' }));
    await waitFor(() => expect(screen.getByRole('status').textContent).toMatch(/budget/));
  });
});
