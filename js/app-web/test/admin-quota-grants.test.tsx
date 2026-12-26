/**
 * A quota's grants, allowances and recompute: grants grouped by whose they are, a deduction tagged, added for a
 * person, a resource of the tree or the whole workspace and edited in a dialog over the page, deleted after a question;
 * allowances the same, with the app's sentence for a second one from the same date; the server's refusals where they
 * belong; usage computed again for everyone or one subject; and the balances read again after a change.
 */
import type { Schemas } from '@open-scheduler/core';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { adminApi, balanceOut, bookingTypeOut, memberOut, quotaOut, resourceOut, sent, workspaceOut } from './admin';
import { choose, mouse, setDay } from './controls';
import { type Handler, json, problem } from './fake-api';
import { closedSaying, opened } from './over-list';
import { renderApp } from './render';

const LAB = workspaceOut('w-lab', 'Lab');
const BASE = '/o/a/admin/advanced/workspaces/w-lab/quotas';

const DAYS = quotaOut({ id: 'q-days', name: 'Vacation days', booking_type_ids: ['bt-vac'], allowance: 25 });
const HOURS = quotaOut({ id: 'q-hours', name: 'Lab hours', booking_type_ids: ['bt-vac'], per: 'resource' });
const WHOLE = quotaOut({ id: 'q-whole', name: 'Team budget', booking_type_ids: ['bt-vac'], per: 'workspace' });
const SICK = quotaOut({ id: 'q-sick', name: 'Sick days', booking_type_ids: ['bt-sick'] });

function grantOut(overrides: Partial<Schemas['QuotaGrantOut']> & { id: string; subject: string }) {
  return {
    quota_id: 'q-days',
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

function allowanceOut(overrides: Partial<Schemas['QuotaAllowanceOut']> & { id: string; subject: string }) {
  return {
    quota_id: 'q-days',
    amount: 15,
    valid_from: '2026-01-01',
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
    ...overrides,
  };
}

const GRANTS = [
  grantOut({ id: 'g-bob', subject: 'u-bob', amount: 2, note: 'Overtime' }),
  grantOut({ id: 'g-ann', subject: 'u-ann', amount: -1.5, valid_from: '2026-03-01', valid_until: '2026-12-31' }),
];

function api(admin = true, routes: Record<string, Handler> = {}) {
  return adminApi({
    'GET /api/v1/me': () => json({ user: { id: 'u-alice', groups: [] }, tenant_admin: true }),
    'GET /api/v1/workspaces': () =>
      json({ items: [LAB], next_cursor: null, actions: { 'w-lab': admin ? ['admin'] : ['view'] } }),
    'GET /api/v1/workspaces/{workspace_id}': () => json(LAB),
    'GET /api/v1/booking-types': () =>
      json({
        items: [
          bookingTypeOut({ id: 'bt-vac', name: 'Vacation' }),
          bookingTypeOut({ id: 'bt-sick', name: 'Sick leave', privacy: 'private' }),
        ],
        next_cursor: null,
      }),
    'GET /api/v1/quotas/{quota_id}': (request) =>
      json([DAYS, HOURS, WHOLE, SICK].find((quota) => quota.id === request.params.quota_id)),
    'GET /api/v1/quotas/{quota_id}/balances': () => json({ items: [balanceOut('u-ann')], next_cursor: null }),
    'GET /api/v1/quotas/{quota_id}/grants': () => json({ items: GRANTS, next_cursor: null }),
    'POST /api/v1/quotas/{quota_id}/grants': (request) =>
      json(grantOut({ id: 'g-new', subject: '', ...(request.body as object) }), 201),
    'PATCH /api/v1/quota-grants/{grant_id}': (request) =>
      json({ ...GRANTS.find((grant) => grant.id === request.params.grant_id), ...(request.body as object) }),
    'DELETE /api/v1/quota-grants/{grant_id}': () => new Response(null, { status: 204 }),
    'GET /api/v1/quotas/{quota_id}/allowances': () =>
      json({ items: [allowanceOut({ id: 'a-ann', subject: 'u-ann' })], next_cursor: null }),
    'POST /api/v1/quotas/{quota_id}/allowances': (request) =>
      json(allowanceOut({ id: 'a-new', subject: '', ...(request.body as object) }), 201),
    'PATCH /api/v1/quota-allowances/{allowance_id}': (request) =>
      json({ ...allowanceOut({ id: 'a-ann', subject: 'u-ann' }), ...(request.body as object) }),
    'DELETE /api/v1/quota-allowances/{allowance_id}': () => new Response(null, { status: 204 }),
    'POST /api/v1/quotas/{quota_id}/recompute': () => json({ bookings: 3 }),
    'GET /api/app/v1/organization/members': () =>
      json({
        items: [memberOut({ id: 'u-ann', display_name: 'Ann' }), memberOut({ id: 'u-bob', display_name: 'Bob' })],
        next_cursor: null,
      }),
    'GET /api/app/v1/organization/people': () =>
      json({ items: [{ id: 'u-ann', display_name: 'Ann', kind: 'user' }], next_cursor: null }),
    'GET /api/v1/workspaces/{workspace_id}/nodes': () =>
      json([{ id: 'n-1', workspace_id: 'w-lab', parent_id: null, position: 0, label: null, resource_id: 'r-scope' }]),
    'GET /api/v1/resources': () =>
      json({
        items: [
          resourceOut({ id: 'r-scope', name: 'Microscope', resource_type_id: 'rt' }),
          resourceOut({ id: 'r-van', name: 'Van', resource_type_id: 'rt' }),
        ],
        next_cursor: null,
      }),
    ...routes,
  });
}

function table(name: string) {
  return screen.findByRole('table', { name });
}

function rowsOf(element: HTMLElement): string[][] {
  return [...element.querySelectorAll('tbody tr')].map((row) =>
    [...row.querySelectorAll('th, td')].map((cell) => (cell.textContent ?? '').trim()),
  );
}

function form(name: string) {
  return screen.findByRole('form', { name });
}

/** The dialog that "Add a grant" or "Add an allowance" opens. */
async function adding(name: string): Promise<HTMLElement> {
  const button = await screen.findByRole('button', { name });
  button.focus();
  fireEvent.click(button);
  return opened(name);
}

async function pickPerson(within_: HTMLElement, text: string, name: string) {
  fireEvent.change(within(within_).getByRole('combobox', { name: 'Person' }), { target: { value: text } });
  fireEvent.click(await screen.findByRole('option', { name }));
}

function balanceReads(fake: ReturnType<typeof api>, quota = 'q-days') {
  return sent(fake.requests, 'GET', `/api/v1/quotas/${quota}/balances`).length;
}

describe('a quota’s grants', () => {
  it('groups them by whose they are, in name order, a deduction tagged and an open end said', async () => {
    renderApp(`${BASE}/q-days`, api());
    const grants = await table('Grants');
    await waitFor(() => expect(rowsOf(grants)).toHaveLength(2));
    expect(rowsOf(grants).map((row) => row.slice(0, 5))).toEqual([
      ['Ann', '-1.5 Deduction', 'Mar 1, 2026', 'Dec 31, 2026', ''],
      ['Bob', '2', 'Jan 1, 2026', 'No end', 'Overtime'],
    ]);
  });

  it('adds one for a person picked by name, then reads the balances again', async () => {
    const fake = api();
    renderApp(`${BASE}/q-days`, fake);
    const add = await adding('Add a grant');
    await waitFor(() => expect(balanceReads(fake)).toBe(1));
    await pickPerson(add, 'an', 'Ann');
    fireEvent.change(within(add).getByLabelText('Amount'), { target: { value: '3.25' } });
    fireEvent.change(within(add).getByLabelText('Valid from'), { target: { value: '2026-02-01' } });
    fireEvent.change(within(add).getByLabelText('Note'), { target: { value: 'Bonus' } });
    fireEvent.click(within(add).getByRole('button', { name: 'Add' }));
    await waitFor(() =>
      expect(sent(fake.requests, 'POST', '/api/v1/quotas/q-days/grants').map((request) => request.body)).toEqual([
        { subject: 'u-ann', amount: 3.25, valid_from: '2026-02-01', valid_until: null, note: 'Bonus' },
      ]),
    );
    // Said, and the focus on the new row's Edit.
    await closedSaying('Grant added.', 'Edit');
    expect(rowsOf(screen.getByRole('table', { name: 'Grants' }))).toHaveLength(3);
    expect(document.activeElement?.closest('tr')?.textContent).toContain('Bonus');
    await waitFor(() => expect(balanceReads(fake)).toBe(2));
  });

  it('adds one for a resource of the tree', async () => {
    const fake = api();
    renderApp(`${BASE}/q-hours`, fake);
    const add = await adding('Add a grant');
    const resource = (await within(add).findByLabelText('Resource')) as HTMLSelectElement;
    expect([...resource.options].map((option) => option.text)).toEqual(['', 'Microscope']);
    fireEvent.change(resource, { target: { value: 'r-scope' } });
    fireEvent.change(within(add).getByLabelText('Amount'), { target: { value: '10' } });
    fireEvent.change(within(add).getByLabelText('Valid from'), { target: { value: '2026-02-01' } });
    fireEvent.click(within(add).getByRole('button', { name: 'Add' }));
    await waitFor(() =>
      expect(sent(fake.requests, 'POST', '/api/v1/quotas/q-hours/grants').map((request) => request.body)).toEqual([
        { subject: 'r-scope', amount: 10, valid_from: '2026-02-01', valid_until: null, note: null },
      ]),
    );
  });

  it('takes the resource from its list and the days key by key with a mouse', async () => {
    mouse();
    const fake = api();
    renderApp(`${BASE}/q-hours`, fake);
    const add = await adding('Add a grant');
    await choose(await within(add).findByLabelText('Resource'), 'Microscope');
    fireEvent.change(within(add).getByLabelText('Amount'), { target: { value: '10' } });
    await setDay(within(add).getByRole('group', { name: 'Valid from' }), '2026-02-01');
    await setDay(within(add).getByRole('group', { name: 'Until' }), '2026-11-30');
    fireEvent.click(within(add).getByRole('button', { name: 'Add' }));
    await waitFor(() =>
      expect(sent(fake.requests, 'POST', '/api/v1/quotas/q-hours/grants').map((request) => request.body)).toEqual([
        { subject: 'r-scope', amount: 10, valid_from: '2026-02-01', valid_until: '2026-11-30', note: null },
      ]),
    );
  });

  it('shows the balances of one resource picked from the list with a mouse, on a day typed key by key', async () => {
    mouse();
    const fake = api();
    renderApp(`${BASE}/q-hours`, fake);
    await choose(await screen.findByLabelText('Only'), 'Microscope');
    await setDay(screen.getByRole('group', { name: 'On' }), '2027-02-01');
    await waitFor(() => {
      const last = sent(fake.requests, 'GET', '/api/v1/quotas/q-hours/balances').at(-1)?.query;
      expect([last?.get('date'), last?.getAll('subject')]).toEqual(['2027-02-01', ['r-scope']]);
    });
    // Every list is the app's own, none the browser's.
    expect(document.querySelector('main select')).toBeNull();
  });

  it('adds one for the whole workspace without asking whose', async () => {
    const fake = api();
    renderApp(`${BASE}/q-whole`, fake);
    const add = await adding('Add a grant');
    expect(within(add).queryByLabelText('Resource')).toBeNull();
    expect(within(add).queryByRole('combobox', { name: 'Person' })).toBeNull();
    fireEvent.change(within(add).getByLabelText('Amount'), { target: { value: '-2' } });
    fireEvent.change(within(add).getByLabelText('Valid from'), { target: { value: '2026-02-01' } });
    fireEvent.click(within(add).getByRole('button', { name: 'Add' }));
    await waitFor(() =>
      expect(sent(fake.requests, 'POST', '/api/v1/quotas/q-whole/grants').map((request) => request.body)).toEqual([
        { amount: -2, valid_from: '2026-02-01', valid_until: null, note: null },
      ]),
    );
  });

  it('refuses a grant for nobody before sending it', async () => {
    const fake = api();
    renderApp(`${BASE}/q-days`, fake);
    const add = await adding('Add a grant');
    fireEvent.change(within(add).getByLabelText('Amount'), { target: { value: '1' } });
    fireEvent.change(within(add).getByLabelText('Valid from'), { target: { value: '2026-02-01' } });
    fireEvent.click(within(add).getByRole('button', { name: 'Add' }));
    expect(await within(add).findByText('Pick whose it is.')).toBeTruthy();
    expect(sent(fake.requests, 'POST', '/api/v1/quotas/q-days/grants')).toHaveLength(0);
  });

  it('edits one, sending what changed', async () => {
    const fake = api();
    renderApp(`${BASE}/q-days`, fake);
    const grants = await table('Grants');
    await waitFor(() => expect(rowsOf(grants)).toHaveLength(2));
    const bob = [...grants.querySelectorAll('tbody tr')][1] as HTMLElement;
    fireEvent.click(within(bob).getByRole('button', { name: 'Edit' }));
    const edit = await opened('Edit the grant of Bob');
    expect((within(edit).getByLabelText('Amount') as HTMLInputElement).value).toBe('2');
    fireEvent.change(within(edit).getByLabelText('Amount'), { target: { value: '4' } });
    fireEvent.change(within(edit).getByLabelText('Until'), { target: { value: '2026-06-30' } });
    fireEvent.click(within(edit).getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(sent(fake.requests, 'PATCH', '/api/v1/quota-grants/g-bob').map((request) => request.body)).toEqual([
        { amount: 4, valid_until: '2026-06-30' },
      ]),
    );
    await closedSaying('Grant saved.', 'Edit');
    expect(rowsOf(grants)[1]?.slice(0, 4)).toEqual(['Bob', '4', 'Jan 1, 2026', 'Jun 30, 2026']);
    // The focus is on the row's Edit again.
    const edited = [...grants.querySelectorAll('tbody tr')][1] as HTMLElement;
    await waitFor(() => expect(document.activeElement).toBe(within(edited).getByRole('button', { name: 'Edit' })));
  });

  it('puts the focus back on the row’s Edit when an edit is cancelled', async () => {
    renderApp(`${BASE}/q-days`, api());
    const grants = await table('Grants');
    await waitFor(() => expect(rowsOf(grants)).toHaveLength(2));
    const first = [...grants.querySelectorAll('tbody tr')][0] as HTMLElement;
    within(first).getByRole('button', { name: 'Edit' }).focus();
    fireEvent.click(within(first).getByRole('button', { name: 'Edit' }));
    const edit = await opened('Edit the grant of Ann');
    fireEvent.click(within(edit).getByRole('button', { name: 'Cancel' }));
    const ann = [...grants.querySelectorAll('tbody tr')][0] as HTMLElement;
    await waitFor(() => expect(document.activeElement).toBe(within(ann).getByRole('button', { name: 'Edit' })));
  });

  it('asks before deleting one', async () => {
    const fake = api();
    renderApp(`${BASE}/q-days`, fake);
    const grants = await table('Grants');
    await waitFor(() => expect(rowsOf(grants)).toHaveLength(2));
    const ann = [...grants.querySelectorAll('tbody tr')][0] as HTMLElement;
    fireEvent.click(within(ann).getByRole('button', { name: 'Delete' }));
    fireEvent.click(within(ann).getByRole('button', { name: 'Delete this grant' }));
    await waitFor(() => expect(rowsOf(grants)).toHaveLength(1));
    expect(sent(fake.requests, 'DELETE', '/api/v1/quota-grants/g-ann')).toHaveLength(1);
    // Said, and the focus on the next row.
    expect(screen.getByText('Grant deleted.')).toBeTruthy();
    const bob = grants.querySelector('tbody tr') as HTMLElement;
    await waitFor(() => expect(document.activeElement).toBe(within(bob).getByRole('button', { name: 'Edit' })));
  });

  it('shows an end before the start at “Until”', async () => {
    const fake = api(true, {
      'POST /api/v1/quotas/{quota_id}/grants': () =>
        json(
          problem(422, 'validation_failed', {
            errors: [{ code: 'value.invalid', path: ['valid_until'], params: { reason: 'before_start' } }],
          }),
          422,
        ),
    });
    renderApp(`${BASE}/q-whole`, fake);
    const add = await adding('Add a grant');
    fireEvent.change(within(add).getByLabelText('Amount'), { target: { value: '1' } });
    fireEvent.change(within(add).getByLabelText('Valid from'), { target: { value: '2026-02-01' } });
    fireEvent.change(within(add).getByLabelText('Until'), { target: { value: '2026-01-01' } });
    fireEvent.click(within(add).getByRole('button', { name: 'Add' }));
    expect(await within(add).findByText('The end must not be before the start.')).toBeTruthy();
    expect(within(add).getByLabelText('Until').getAttribute('aria-invalid')).toBe('true');
  });

  it.each([
    ['q-sick', 'You can’t see this person’s numbers of this quota.'],
    ['q-days', 'You don’t have permission to do that.'],
  ])('says why a write was forbidden (%s)', async (quota, text) => {
    const fake = api(true, {
      'POST /api/v1/quotas/{quota_id}/grants': () => json(problem(403, 'forbidden'), 403),
    });
    renderApp(`${BASE}/${quota}`, fake);
    const add = await adding('Add a grant');
    await pickPerson(add, 'an', 'Ann');
    fireEvent.change(within(add).getByLabelText('Amount'), { target: { value: '1' } });
    fireEvent.change(within(add).getByLabelText('Valid from'), { target: { value: '2026-02-01' } });
    fireEvent.click(within(add).getByRole('button', { name: 'Add' }));
    expect(await within(add).findByText(text)).toBeTruthy();
    if (quota === 'q-days') {
      expect(within(add).queryByText('You can’t see this person’s numbers of this quota.')).toBeNull();
    }
  });

  it('turns everything off for someone who may only look', async () => {
    renderApp(`${BASE}/q-days`, api(false));
    const grants = await table('Grants');
    await waitFor(() => expect(rowsOf(grants)).toHaveLength(2));
    for (const button of within(grants).getAllByRole('button')) {
      expect((button as HTMLButtonElement).disabled).toBe(true);
    }
    expect(screen.queryByRole('button', { name: 'Add a grant' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Add an allowance' })).toBeNull();
  });
});

describe('a quota’s allowances', () => {
  it('lists them and adds one from a date, then reads the balances again', async () => {
    const fake = api();
    renderApp(`${BASE}/q-days`, fake);
    const allowances = await table('Allowances');
    await waitFor(() =>
      expect(rowsOf(allowances).map((row) => row.slice(0, 3))).toEqual([['Ann', '15', 'Jan 1, 2026']]),
    );
    const add = await adding('Add an allowance');
    expect(within(add).getByText('From the period that contains this date on, until a later allowance.')).toBeTruthy();
    await waitFor(() => expect(balanceReads(fake)).toBe(1));
    await pickPerson(add, 'an', 'Ann');
    fireEvent.change(within(add).getByLabelText('Amount'), { target: { value: '20' } });
    fireEvent.change(within(add).getByLabelText('From'), { target: { value: '2027-01-01' } });
    fireEvent.click(within(add).getByRole('button', { name: 'Add' }));
    await waitFor(() =>
      expect(sent(fake.requests, 'POST', '/api/v1/quotas/q-days/allowances').map((request) => request.body)).toEqual([
        { subject: 'u-ann', amount: 20, valid_from: '2027-01-01' },
      ]),
    );
    await waitFor(() => expect(rowsOf(allowances)).toHaveLength(2));
    await waitFor(() => expect(balanceReads(fake)).toBe(2));
  });

  it('says a subject already has an allowance from that date, at “From”', async () => {
    const fake = api(true, {
      'POST /api/v1/quotas/{quota_id}/allowances': () =>
        json(
          problem(422, 'validation_failed', {
            errors: [{ code: 'value.invalid', path: ['valid_from'], params: { reason: 'duplicate' } }],
          }),
          422,
        ),
    });
    renderApp(`${BASE}/q-days`, fake);
    const add = await adding('Add an allowance');
    await pickPerson(add, 'an', 'Ann');
    fireEvent.change(within(add).getByLabelText('Amount'), { target: { value: '20' } });
    fireEvent.change(within(add).getByLabelText('From'), { target: { value: '2026-01-01' } });
    fireEvent.click(within(add).getByRole('button', { name: 'Add' }));
    expect(await within(add).findByText('This subject already has an allowance from this date.')).toBeTruthy();
    expect(within(add).getByLabelText('From').getAttribute('aria-invalid')).toBe('true');
  });

  it('refuses a negative allowance before sending it', async () => {
    const fake = api();
    renderApp(`${BASE}/q-days`, fake);
    const add = await adding('Add an allowance');
    await pickPerson(add, 'an', 'Ann');
    fireEvent.change(within(add).getByLabelText('Amount'), { target: { value: '-1' } });
    fireEvent.change(within(add).getByLabelText('From'), { target: { value: '2026-01-01' } });
    fireEvent.click(within(add).getByRole('button', { name: 'Add' }));
    expect(await within(add).findByText('Give a number of 0 or more.')).toBeTruthy();
    expect(sent(fake.requests, 'POST', '/api/v1/quotas/q-days/allowances')).toHaveLength(0);
  });

  it('edits one and deletes one after asking', async () => {
    const fake = api();
    renderApp(`${BASE}/q-days`, fake);
    const allowances = await table('Allowances');
    await waitFor(() => expect(rowsOf(allowances)).toHaveLength(1));
    const row = allowances.querySelector('tbody tr') as HTMLElement;
    fireEvent.click(within(row).getByRole('button', { name: 'Edit' }));
    const edit = await opened('Edit the allowance of Ann');
    fireEvent.change(within(edit).getByLabelText('Amount'), { target: { value: '12' } });
    fireEvent.click(within(edit).getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(sent(fake.requests, 'PATCH', '/api/v1/quota-allowances/a-ann').map((request) => request.body)).toEqual([
        { amount: 12 },
      ]),
    );
    await closedSaying('Allowance saved.', 'Edit');
    expect(rowsOf(allowances)[0]?.slice(0, 2)).toEqual(['Ann', '12']);
    const again = allowances.querySelector('tbody tr') as HTMLElement;
    fireEvent.click(within(again).getByRole('button', { name: 'Delete' }));
    fireEvent.click(within(again).getByRole('button', { name: 'Delete this allowance' }));
    await waitFor(() => expect(sent(fake.requests, 'DELETE', '/api/v1/quota-allowances/a-ann')).toHaveLength(1));
    await waitFor(() =>
      expect(screen.getByText('No allowances of their own: the quota’s allowance applies.')).toBeTruthy(),
    );
    expect(screen.getAllByRole('button', { name: 'Add an allowance' })).toHaveLength(1);
    // The last one gone: the focus on the saying.
    await waitFor(() => expect(document.activeElement?.textContent).toBe('Allowance deleted.'));
  });
});

describe('computing a quota’s usage again', () => {
  it('does it for everyone, and says how many bookings', async () => {
    const fake = api();
    renderApp(`${BASE}/q-days`, fake);
    const recompute = await form('Compute usage again');
    expect(
      within(recompute).getByText(
        'After someone’s working hours change: their bookings’ usage is computed again with today’s calendars.',
      ),
    ).toBeTruthy();
    fireEvent.click(within(recompute).getByRole('button', { name: 'Compute again' }));
    expect(await screen.findByText('Usage of 3 bookings computed again.')).toBeTruthy();
    expect(sent(fake.requests, 'POST', '/api/v1/quotas/q-days/recompute').map((request) => request.body)).toEqual([{}]);
  });

  it('does it for one resource, both from lists, from a day typed key by key with a mouse', async () => {
    mouse();
    const fake = api();
    renderApp(`${BASE}/q-hours`, fake);
    const recompute = await form('Compute usage again');
    await choose(within(recompute).getByLabelText('Whose'), 'One resource');
    await choose(within(recompute).getByLabelText('Resource'), 'Microscope');
    await setDay(within(recompute).getByRole('group', { name: 'From' }), '2026-01-01');
    fireEvent.click(within(recompute).getByRole('button', { name: 'Compute again' }));
    await waitFor(() =>
      expect(sent(fake.requests, 'POST', '/api/v1/quotas/q-hours/recompute').map((request) => request.body)).toEqual([
        { subject: 'r-scope', from: '2026-01-01' },
      ]),
    );
  });

  it('does it for one person from a date', async () => {
    const fake = api(true, { 'POST /api/v1/quotas/{quota_id}/recompute': () => json({ bookings: 1 }) });
    renderApp(`${BASE}/q-days`, fake);
    const recompute = await form('Compute usage again');
    fireEvent.change(within(recompute).getByLabelText('Whose'), { target: { value: 'one' } });
    await pickPerson(recompute, 'an', 'Ann');
    fireEvent.change(within(recompute).getByLabelText('From'), { target: { value: '2026-01-01' } });
    fireEvent.click(within(recompute).getByRole('button', { name: 'Compute again' }));
    expect(await screen.findByText('Usage of 1 booking computed again.')).toBeTruthy();
    expect(sent(fake.requests, 'POST', '/api/v1/quotas/q-days/recompute').map((request) => request.body)).toEqual([
      { subject: 'u-ann', from: '2026-01-01' },
    ]);
  });
});
