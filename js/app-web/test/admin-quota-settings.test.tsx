/**
 * A quota's settings over time: carry-over, pro-rating by the resource types' date fields,
 * counting by share (on create, for hours), whose balances show; allowances that aren't pro-rated; carried-over grants
 * marked and kept as made; the full allowance beside a pro-rated one, one person's preview; and "Carry over now".
 */
import type { Schemas } from '@open-scheduler/core';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import {
  adminApi,
  balanceOut,
  bookingTypeOut,
  quotaOut,
  resourceOut,
  resourceTypeOut,
  sent,
  workspaceOut,
} from './admin';
import { choose, mouse, setDay } from './controls';
import { type Handler, json, refused } from './fake-api';
import { closedSaying, opened } from './over-list';
import { renderApp } from './render';

const LAB = workspaceOut('w-lab', 'Lab');
const BASE = '/o/a/admin/advanced/workspaces/w-lab/quotas';
const PERSON = resourceTypeOut({
  id: 'rt-person',
  name: 'Person',
  field_defs: [
    { key: 'start_date', label: 'Start date', type: 'date' },
    { key: 'end_date', label: 'Last day', type: 'date' },
    { key: 'role', label: 'Role', type: 'text' },
  ] as Schemas['ResourceTypeOut']['field_defs'],
});

const LEAVE = quotaOut({
  id: 'q-leave',
  name: 'Annual leave',
  booking_type_ids: ['bt-vac'],
  per: 'resource',
  allowance: 30,
  carry_over: { max: 5, expires_after: 'P3M' },
  pro_rate: {
    start_field: 'start_date',
    end_field: null,
    by: 'full_months',
    part_time_days: null,
    round: 'half_or_more_up',
  },
});
const ODD = quotaOut({
  id: 'q-odd',
  name: 'Odd leave',
  booking_type_ids: ['bt-vac'],
  per: 'resource',
  carry_over: { max: null, expires_after: 'P1Y2M' },
  pro_rate: { start_field: 'gone_field', end_field: null, by: 'days', part_time_days: 5, round: 'none' },
  weight: 'share',
  unit: 'hours',
});
const PLAIN = quotaOut({ id: 'q-plain', name: 'Plain', booking_type_ids: ['bt-vac'], per: 'resource' });

function grantOut(overrides: Partial<Schemas['QuotaGrantOut']> & { id: string; subject: string }) {
  return {
    quota_id: 'q-leave',
    amount: 1,
    valid_from: '2026-01-01',
    valid_until: null,
    note: null,
    metadata: {},
    external_id: null,
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
    ...overrides,
  };
}

function api(routes: Record<string, Handler> = {}) {
  let quotas = [LEAVE, ODD, PLAIN];
  return adminApi({
    'GET /api/v1/me': () => json({ user: { id: 'u-alice', groups: [] }, tenant_admin: true }),
    'GET /api/v1/workspaces': () => json({ items: [LAB], next_cursor: null, actions: { 'w-lab': ['admin'] } }),
    'GET /api/v1/workspaces/{workspace_id}': () => json(LAB),
    'GET /api/v1/booking-types': () =>
      json({ items: [bookingTypeOut({ id: 'bt-vac', name: 'Vacation' })], next_cursor: null }),
    'GET /api/v1/resource-types': () => json({ items: [PERSON], next_cursor: null }),
    'GET /api/v1/quotas': () => json({ items: quotas, next_cursor: null }),
    'GET /api/v1/quotas/{quota_id}': (request) => json(quotas.find((quota) => quota.id === request.params.quota_id)),
    'POST /api/v1/quotas': (request) => {
      const made = { ...quotaOut({ id: 'q-new', name: 'x', booking_type_ids: [] }), ...(request.body as object) };
      quotas = [...quotas, made];
      return json(made, 201);
    },
    'PATCH /api/v1/quotas/{quota_id}': (request) => {
      const id = request.params.quota_id;
      quotas = quotas.map((quota) => (quota.id === id ? { ...quota, ...(request.body as object) } : quota));
      return json(quotas.find((quota) => quota.id === id));
    },
    'GET /api/v1/quotas/{quota_id}/balances': () =>
      json({ items: [balanceOut('r-bob', { allowance: 13, allowance_full: 30 })], next_cursor: null }),
    'GET /api/v1/quotas/{quota_id}/grants': () =>
      json({
        items: [
          grantOut({
            id: 'g-carried',
            subject: 'r-bob',
            amount: 4,
            note: 'Carried over from 2025',
            carried_from: '2025-01-01',
          }),
          grantOut({ id: 'g-extra', subject: 'r-bob', amount: 2, note: 'Overtime' }),
        ],
        next_cursor: null,
      }),
    'GET /api/v1/quotas/{quota_id}/allowances': () => json({ items: [], next_cursor: null }),
    'POST /api/v1/quotas/{quota_id}/allowances': (request) =>
      json(
        {
          id: 'a-new',
          quota_id: 'q-leave',
          subject: 'r-bob',
          created_at: '2026-01-01T00:00:00Z',
          updated_at: '2026-01-01T00:00:00Z',
          ...(request.body as object),
        },
        201,
      ),
    'POST /api/v1/quotas/{quota_id}/carry-over': () => json({ created: 2, updated: 1, unchanged: 3 }),
    'GET /api/v1/workspaces/{workspace_id}/nodes': () =>
      json([{ id: 'n-1', workspace_id: 'w-lab', parent_id: null, position: 0, label: null, resource_id: 'r-bob' }]),
    'GET /api/v1/resources': () =>
      json({ items: [resourceOut({ id: 'r-bob', name: 'Bob', resource_type_id: 'rt-person' })], next_cursor: null }),
    ...routes,
  });
}

function patches(fake: ReturnType<typeof api>) {
  return fake.requests.filter((request) => request.method === 'PATCH').map((request) => request.body);
}

describe('a new quota’s settings over time', () => {
  it('sends carry-over, pro-rating by a date field the resource types have, and whose balances show', async () => {
    const fake = api();
    const app = renderApp(`${BASE}/new`, fake);
    fireEvent.change(await screen.findByLabelText('Name'), { target: { value: 'Leave' } });
    fireEvent.click(screen.getByLabelText('Vacation'));
    fireEvent.change(screen.getByLabelText('Whose'), { target: { value: 'resource' } });
    fireEvent.click(screen.getByLabelText('Carry over what’s left'));
    fireEvent.change(screen.getByLabelText('At most'), { target: { value: '5' } });
    fireEvent.change(screen.getByLabelText('Expires after'), { target: { value: '3' } });
    fireEvent.change(screen.getByLabelText('Expiry unit'), { target: { value: 'M' } });
    fireEvent.click(screen.getByLabelText('Pro-rate for people who join or leave'));
    const start = await screen.findByLabelText('First day employed');
    await within(start).findByRole('option', { name: 'Start date (Person)' }); // the resource types are read
    expect([...(start as HTMLSelectElement).options].map((option) => option.textContent)).toEqual([
      'None',
      'Start date (Person)',
      'Last day (Person)',
    ]);
    fireEvent.change(start, { target: { value: 'start_date' } });
    fireEvent.change(screen.getByLabelText('Balances visible to'), { target: { value: 'own' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create quota' }));
    await closedSaying('Added Leave.', 'Leave');
    expect(app.location()).toBe(BASE);
    const [body] = sent(fake.requests, 'POST', '/api/v1/quotas').map((request) => request.body);
    expect(body).toMatchObject({
      per: 'resource',
      carry_over: { max: 5, expires_after: 'P3M' },
      pro_rate: {
        start_field: 'start_date',
        end_field: null,
        by: 'full_months',
        part_time_days: null,
        round: 'half_or_more_up',
      },
      balances: 'own',
    });
    expect(body).not.toHaveProperty('weight');
  });

  it('takes them from their lists with a mouse, and keeps what was typed when a choice comes back', async () => {
    mouse();
    const fake = api();
    renderApp(`${BASE}/new`, fake);
    fireEvent.change(await screen.findByLabelText('Name'), { target: { value: 'Leave' } });
    fireEvent.click(screen.getByLabelText('Vacation'));
    await choose(screen.getByLabelText('Whose'), 'Each resource');
    fireEvent.click(screen.getByLabelText('Carry over what’s left'));
    fireEvent.change(screen.getByLabelText('At most'), { target: { value: '5' } });
    fireEvent.change(screen.getByLabelText('Expires after'), { target: { value: '6' } });
    await choose(screen.getByLabelText('Expiry unit'), 'Weeks');
    fireEvent.click(screen.getByLabelText('Carry over what’s left'));
    expect(screen.getByLabelText('Expires after').closest('[hidden]')).not.toBeNull();
    fireEvent.click(screen.getByLabelText('Carry over what’s left'));
    expect(screen.getByLabelText('Expires after').closest('[hidden]')).toBeNull();
    fireEvent.click(screen.getByLabelText('Pro-rate for people who join or leave'));
    await choose(screen.getByLabelText('First day employed'), 'Start date (Person)');
    await choose(screen.getByLabelText('Last day employed'), 'Last day (Person)');
    fireEvent.click(screen.getByRole('button', { name: 'Create quota' }));
    await waitFor(() => expect(sent(fake.requests, 'POST', '/api/v1/quotas')).toHaveLength(1));
    expect(sent(fake.requests, 'POST', '/api/v1/quotas')[0]?.body).toMatchObject({
      carry_over: { max: 5, expires_after: 'P6W' },
      pro_rate: { start_field: 'start_date', end_field: 'end_date' },
    });
  });

  it('offers counting by share only for hours, and sends it', async () => {
    const fake = api();
    renderApp(`${BASE}/new`, fake);
    fireEvent.change(await screen.findByLabelText('Name'), { target: { value: 'Rooms' } });
    fireEvent.click(screen.getByLabelText('Vacation'));
    expect(screen.queryByLabelText('Count bookings by')).toBeNull();
    fireEvent.change(screen.getByLabelText('Unit'), { target: { value: 'hours' } });
    fireEvent.change(await screen.findByLabelText('Count bookings by'), { target: { value: 'share' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create quota' }));
    await waitFor(() => expect(sent(fake.requests, 'POST', '/api/v1/quotas')).toHaveLength(1));
    expect(sent(fake.requests, 'POST', '/api/v1/quotas')[0]?.body).toMatchObject({ unit: 'hours', weight: 'share' });
  });

  it('refuses pro-rating without a date field before sending it', async () => {
    const fake = api();
    renderApp(`${BASE}/new`, fake);
    fireEvent.change(await screen.findByLabelText('Name'), { target: { value: 'Leave' } });
    fireEvent.click(screen.getByLabelText('Vacation'));
    fireEvent.change(screen.getByLabelText('Whose'), { target: { value: 'resource' } });
    fireEvent.click(screen.getByLabelText('Pro-rate for people who join or leave'));
    fireEvent.click(screen.getByRole('button', { name: 'Create quota' }));
    expect(await screen.findByText('Choose the first or the last day employed.')).toBeTruthy();
    expect(sent(fake.requests, 'POST', '/api/v1/quotas')).toHaveLength(0);
  });
});

/** The form of the quota's page: "Edit" at its title opens it. */
async function editing(name: string): Promise<HTMLElement> {
  fireEvent.click((await screen.findAllByRole('button', { name: 'Edit' }))[0] as HTMLElement);
  const dialog = await opened(`Edit ${name}`);
  await within(dialog).findByLabelText('Name');
  return dialog;
}

/** What stands beside `name` among the quota's settings. */
function setTo(name: string): (string | null)[] {
  const term = [...document.querySelectorAll('main dl > dt')].find((each) => each.textContent === name);
  const values: (string | null)[] = [];
  for (let next = term?.nextElementSibling; next?.tagName === 'DD'; next = next.nextElementSibling) {
    values.push(next.textContent);
  }
  return values;
}

describe('a quota’s page', () => {
  it('says what it carries over and what it pro-rates by', async () => {
    renderApp(`${BASE}/q-leave`, api());
    await screen.findByRole('button', { name: 'Carry over' });
    expect(setTo('Carry-over')).toEqual(['At most: 5', 'Expires after: 3 months']);
    expect(setTo('Pro-rating')).toEqual([
      'First day employed: Start date (Person)',
      'Count: Whole months',
      'Rounding: Half a day or more up to a whole day',
    ]);
  });

  it('says so of settings the lists don’t offer, as saved', async () => {
    renderApp(`${BASE}/q-odd`, api());
    await screen.findByRole('button', { name: 'Carry over' });
    expect(setTo('Carry-over')).toEqual(['Expires after: P1Y2M']);
    expect(setTo('Pro-rating')).toEqual([
      'First day employed: gone_field (as saved)',
      'Count: Days',
      'Days in a full-time week: 5',
      'Rounding: Don’t round',
    ]);
    expect(setTo('Count bookings by')).toEqual(['Their time times the share']);
  });

  it('keeps settings the lists don’t offer as saved, and a rename sends the name alone', async () => {
    const fake = api();
    renderApp(`${BASE}/q-odd`, fake);
    const form = within(await editing('Odd leave'));
    const unit = form.getByLabelText('Expiry unit') as HTMLSelectElement;
    expect(unit.selectedOptions[0]?.textContent).toBe('As saved (P1Y2M)');
    const start = form.getByLabelText('First day employed') as HTMLSelectElement;
    expect(start.selectedOptions[0]?.textContent).toBe('gone_field (as saved)');
    expect((form.getByLabelText('Count bookings by') as HTMLSelectElement).disabled).toBe(true);
    fireEvent.change(form.getByLabelText('Name'), { target: { value: 'Odd leave 2' } });
    fireEvent.click(form.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(patches(fake)).toEqual([{ name: 'Odd leave 2' }]));
  });

  it('turns carry-over off with null', async () => {
    const fake = api();
    renderApp(`${BASE}/q-leave`, fake);
    const form = within(await editing('Annual leave'));
    fireEvent.click(form.getByLabelText('Carry over what’s left'));
    fireEvent.click(form.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(patches(fake)).toEqual([{ carry_over: null }]));
    await waitFor(() => expect(setTo('Carry-over')).toEqual(['No']));
    expect(screen.queryByRole('heading', { name: 'Carry over now' })).toBeNull();
  });

  it('marks a carried-over grant and keeps it as made', async () => {
    renderApp(`${BASE}/q-leave`, api());
    const carried = (await screen.findByText('Carried over from 2025')).closest('tr') as HTMLElement;
    expect(within(carried).getByText('Carried over')).toBeTruthy();
    expect((within(carried).getByRole('button', { name: 'Edit' }) as HTMLButtonElement).disabled).toBe(true);
    expect((within(carried).getByRole('button', { name: 'Delete' }) as HTMLButtonElement).disabled).toBe(true);
    const extra = screen.getByText('Overtime').closest('tr') as HTMLElement;
    expect((within(extra).getByRole('button', { name: 'Edit' }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('unlocks a carried grant once the quota no longer carries over', async () => {
    renderApp(`${BASE}/q-plain`, api());
    const carried = (await screen.findByText('Carried over from 2025')).closest('tr') as HTMLElement;
    expect(within(carried).getByText('Carried over')).toBeTruthy();
    expect((within(carried).getByRole('button', { name: 'Edit' }) as HTMLButtonElement).disabled).toBe(false);
    expect((within(carried).getByRole('button', { name: 'Delete' }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('adds an allowance that isn’t pro-rated', async () => {
    const fake = api();
    renderApp(`${BASE}/q-leave`, fake);
    fireEvent.click(await screen.findByRole('button', { name: 'Add an allowance' }));
    const section = await opened('Add an allowance');
    fireEvent.change(within(section).getByLabelText('Resource'), { target: { value: 'r-bob' } });
    fireEvent.change(within(section).getByLabelText('Amount'), { target: { value: '20' } });
    fireEvent.change(within(section).getByLabelText('From'), { target: { value: '2026-01-01' } });
    fireEvent.click(within(section).getByLabelText('Don’t pro-rate'));
    fireEvent.click(within(section).getByRole('button', { name: 'Add' }));
    await waitFor(() => expect(sent(fake.requests, 'POST', '/api/v1/quotas/q-leave/allowances')).toHaveLength(1));
    expect(sent(fake.requests, 'POST', '/api/v1/quotas/q-leave/allowances')[0]?.body).toEqual({
      subject: 'r-bob',
      amount: 20,
      valid_from: '2026-01-01',
      pro_rate: false,
    });
  });

  it('shows the full allowance beside a pro-rated one, and previews one person', async () => {
    const fake = api();
    renderApp(`${BASE}/q-leave`, fake);
    expect(await screen.findByText('13 of 30')).toBeTruthy();
    const section = screen.getByRole('heading', { name: 'Balances' }).closest('section') as HTMLElement;
    fireEvent.change(within(section).getByLabelText('Only'), { target: { value: 'r-bob' } });
    await waitFor(() =>
      expect(
        fake.requests.some(
          (request) =>
            request.path === '/api/v1/quotas/q-leave/balances' && request.query.getAll('subject')[0] === 'r-bob',
        ),
      ).toBe(true),
    );
  });

  it('carries a period over now, with the people added later, and says what it did', async () => {
    const fake = api();
    renderApp(`${BASE}/q-leave`, fake);
    const section = (await screen.findByRole('heading', { name: 'Carry over now' })).closest('section') as HTMLElement;
    fireEvent.change(within(section).getByLabelText('A day of the period'), { target: { value: '2025-06-01' } });
    fireEvent.click(within(section).getByLabelText('Include people added later'));
    fireEvent.click(within(section).getByRole('button', { name: 'Carry over' }));
    expect(await within(section).findByText('Carried over: 2 made, 1 corrected, 3 unchanged.')).toBeTruthy();
    expect(sent(fake.requests, 'POST', '/api/v1/quotas/q-leave/carry-over')[0]?.body).toEqual({
      period: '2025-06-01',
      force: true,
    });
  });

  it('says that it carried over when the numbers aren’t for the reader', async () => {
    const fake = api({
      'POST /api/v1/quotas/{quota_id}/carry-over': () => json({ created: null, updated: null, unchanged: null }),
    });
    renderApp(`${BASE}/q-leave`, fake);
    const section = (await screen.findByRole('heading', { name: 'Carry over now' })).closest('section') as HTMLElement;
    fireEvent.click(within(section).getByRole('button', { name: 'Carry over' }));
    const said = 'Carried over. The numbers aren’t shown: they would tell about private bookings.';
    expect(await within(section).findByText(said)).toBeTruthy();
  });

  it('takes the day of the period key by key with a mouse', async () => {
    mouse();
    const fake = api();
    renderApp(`${BASE}/q-leave`, fake);
    const section = (await screen.findByRole('heading', { name: 'Carry over now' })).closest('section') as HTMLElement;
    await setDay(within(section).getByRole('group', { name: 'A day of the period' }), '2025-06-01');
    fireEvent.click(within(section).getByRole('button', { name: 'Carry over' }));
    await waitFor(() => expect(sent(fake.requests, 'POST', '/api/v1/quotas/q-leave/carry-over')).toHaveLength(1));
    expect(sent(fake.requests, 'POST', '/api/v1/quotas/q-leave/carry-over')[0]?.body).toEqual({
      period: '2025-06-01',
      force: false,
    });
  });

  it('says why a carry-over is refused', async () => {
    const fake = api({ 'POST /api/v1/quotas/{quota_id}/carry-over': () => refused(409, 'quota.no_carry_over') });
    renderApp(`${BASE}/q-leave`, fake);
    const section = (await screen.findByRole('heading', { name: 'Carry over now' })).closest('section') as HTMLElement;
    fireEvent.click(within(section).getByRole('button', { name: 'Carry over' }));
    expect(await within(section).findByText('This quota doesn’t carry anything over.')).toBeTruthy();
  });

  it('has no "Carry over now" without carry-over', async () => {
    renderApp(`${BASE}/q-plain`, api());
    await screen.findByRole('heading', { name: 'Balances' });
    expect(screen.queryByRole('heading', { name: 'Carry over now' })).toBeNull();
  });
});
