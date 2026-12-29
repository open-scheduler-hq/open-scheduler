/**
 * A workspace's quotas: the list, a new quota in a dialog over it, a quota's page with what it is set to, editing it
 * in a dialog (unit and per fixed; a gone booking type kept out of a rename), the refusals, the private-type note, and
 * the balances: their default date in the workspace's zone, their numbers in the UI's language, and whose they are.
 */

import type { Schemas } from '@open-scheduler/core';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { adminApi, balanceOut, bookingTypeOut, memberOut, quotaOut, resourceOut, sent, workspaceOut } from './admin';
import { wayBack } from './back';
import { choose, mouse } from './controls';
import { type Handler, json, problem, refused } from './fake-api';
import { closedSaying, opened } from './over-list';
import { renderApp, sessionOut } from './render';

const LAB = { ...workspaceOut('w-lab', 'Lab'), time_zone: 'America/New_York' };
const BASE = '/o/a/admin/advanced/workspaces/w-lab/quotas';

const VACATION = bookingTypeOut({ id: 'bt-vac', name: 'Vacation' });
const SICK = bookingTypeOut({ id: 'bt-sick', name: 'Sick leave', privacy: 'private' });
const LAB_BOOKING = bookingTypeOut({ id: 'bt-lab', name: 'Lab booking' });

const DAYS = quotaOut({ id: 'q-days', name: 'Vacation days', booking_type_ids: ['bt-vac', 'bt-gone'], allowance: 25 });
const HOURS = quotaOut({
  id: 'q-hours',
  name: 'Lab hours',
  booking_type_ids: ['bt-lab'],
  unit: 'hours',
  per: 'resource',
  period: 'month',
});
const SICK_DAYS = quotaOut({ id: 'q-sick', name: 'Sick days', booking_type_ids: ['bt-sick'] });
const WHOLE = quotaOut({ id: 'q-whole', name: 'Team budget', booking_type_ids: ['bt-lab'], per: 'workspace' });

const MEMBERS = [
  memberOut({ id: 'u-ann', display_name: 'Ann' }),
  memberOut({ id: 'u-old', display_name: 'Olga', disabled: true }),
];

function api(
  options: { admin?: boolean; tenantAdmin?: boolean; session?: ReturnType<typeof sessionOut> } = {},
  routes: Record<string, Handler> = {},
) {
  let quotas: Schemas['QuotaOut'][] = [DAYS, HOURS, SICK_DAYS, WHOLE];
  return adminApi(
    {
      'GET /api/v1/me': () => json({ user: { id: 'u-alice', groups: [] }, tenant_admin: options.tenantAdmin ?? true }),
      'GET /api/v1/workspaces': () =>
        json({
          items: [LAB],
          next_cursor: null,
          actions: { 'w-lab': options.admin === false ? ['view'] : ['admin'] },
        }),
      'GET /api/v1/workspaces/{workspace_id}': () => json(LAB),
      'GET /api/v1/booking-types': () => json({ items: [VACATION, SICK, LAB_BOOKING], next_cursor: null }),
      'GET /api/v1/quotas': () => json({ items: quotas, next_cursor: null }),
      'GET /api/v1/quotas/{quota_id}': (request) => {
        const found = quotas.find((item) => item.id === request.params.quota_id);
        return found ? json(found) : refused(404, 'not_found');
      },
      'POST /api/v1/quotas': (request) => {
        const created = { ...quotaOut({ id: 'q-new', name: 'x', booking_type_ids: [] }), ...(request.body as object) };
        quotas = [...quotas, created];
        return json(created, 201);
      },
      'PATCH /api/v1/quotas/{quota_id}': (request) => {
        const id = request.params.quota_id;
        quotas = quotas.map((item) => (item.id === id ? { ...item, ...(request.body as object) } : item));
        return json(quotas.find((item) => item.id === id));
      },
      'DELETE /api/v1/quotas/{quota_id}': () => new Response(null, { status: 204 }),
      'GET /api/v1/quotas/{quota_id}/balances': () => json({ items: [], next_cursor: null }),
      'GET /api/v1/quotas/{quota_id}/grants': () => json({ items: [], next_cursor: null }),
      'GET /api/v1/quotas/{quota_id}/allowances': () => json({ items: [], next_cursor: null }),
      'GET /api/app/v1/organization/members': () => json({ items: MEMBERS, next_cursor: null }),
      'GET /api/app/v1/organization/people': () =>
        json({ items: [{ id: 'u-ann', display_name: 'Ann (people)', kind: 'user' }], next_cursor: null }),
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
    },
    options.session ? { session: options.session } : {},
  );
}

function rowOf(name: string): HTMLElement {
  const row = screen.getByRole('link', { name }).closest('tr');
  if (!row) throw new Error(`no row for ${name}`);
  return row;
}

/** The form of the quota's page: "Edit" opens it. */
async function editing(name: string): Promise<HTMLElement> {
  const edit = await screen.findByRole('button', { name: 'Edit' });
  edit.focus();
  fireEvent.click(edit);
  const dialog = await opened(`Edit ${name}`);
  await within(dialog).findByLabelText('Name');
  return dialog;
}

function patches(fake: ReturnType<typeof api>) {
  return fake.requests.filter((request) => request.method === 'PATCH').map((request) => request.body);
}

afterEach(() => {
  vi.useRealTimers();
});

describe('the quotas list', () => {
  it('shows each quota’s types, unit, whose it is, period and allowance', async () => {
    renderApp(BASE, api());
    await screen.findByRole('link', { name: 'Lab hours' });
    expect(screen.getByRole('heading', { level: 1, name: 'Quotas' })).toBeTruthy();
    const cells = (name: string) => [...rowOf(name).querySelectorAll('td')].slice(1, 6).map((cell) => cell.textContent);
    expect(cells('Vacation days')).toEqual(['Vacation', 'Days', 'Each person booked for', 'Year', '25']);
    expect(cells('Lab hours')).toEqual(['Lab booking', 'Hours', 'Each resource', 'Month', 'Only grants']);
    expect(screen.getByRole('link', { name: 'Vacation days' }).getAttribute('href')).toBe(`${BASE}/q-days`);
  });

  it('asks before deleting a quota, saying what goes with it', async () => {
    const fake = api();
    renderApp(BASE, fake);
    await screen.findByRole('link', { name: 'Lab hours' });
    fireEvent.click(within(rowOf('Lab hours')).getByRole('button', { name: 'Delete' }));
    expect(within(rowOf('Lab hours')).getByText('Its grants, allowances and usage go with it.')).toBeTruthy();
    fireEvent.click(within(rowOf('Lab hours')).getByRole('button', { name: 'Delete this quota' }));
    await waitFor(() => expect(screen.queryByRole('link', { name: 'Lab hours' })).toBeNull());
    expect(sent(fake.requests, 'DELETE', '/api/v1/quotas/q-hours')).toHaveLength(1);
  });
});

describe('a new quota', () => {
  it('is offered in an empty list, and to nobody who may only look', async () => {
    const none = { 'GET /api/v1/quotas': () => json({ items: [], next_cursor: null }) };
    const first = renderApp(BASE, api({}, none));
    expect(await screen.findByText('No quotas yet.')).toBeTruthy();
    expect(screen.getAllByRole('link', { name: 'New quota' })).toHaveLength(1);
    first.unmount();
    renderApp(BASE, api({ admin: false }, none));
    expect(await screen.findByText('No quotas yet.')).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'New quota' })).toBeNull();
  });

  it('sends what was chosen, the year’s first month with a yearly period', async () => {
    const fake = api();
    const app = renderApp(BASE, fake);
    const start = await screen.findByRole('link', { name: 'New quota' });
    fireEvent.click(start);
    await opened('New quota');
    expect(app.location()).toBe(`${BASE}/new`);
    // Over the list, which stays.
    expect(document.querySelector('main')?.textContent).toContain('Lab hours');
    fireEvent.change(await screen.findByLabelText('Name'), { target: { value: 'Leave' } });
    fireEvent.click(screen.getByLabelText('Vacation'));
    fireEvent.change(screen.getByLabelText('Year starts in'), { target: { value: '4' } });
    fireEvent.change(screen.getByLabelText('Allowance'), { target: { value: '30' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create quota' }));
    await closedSaying('Added Leave.', 'Leave');
    expect(app.location()).toBe(BASE);
    expect(screen.getByRole('link', { name: 'Leave' }).getAttribute('href')).toBe(`${BASE}/q-new`);
    expect(sent(fake.requests, 'POST', '/api/v1/quotas').map((request) => request.body)).toEqual([
      {
        workspace_id: 'w-lab',
        name: 'Leave',
        booking_type_ids: ['bt-vac'],
        unit: 'days',
        per: 'user',
        period: 'year',
        year_start_month: 4,
        allowance: 30,
        on_exceed: 'reject',
        description: null,
      },
    ]);
  });

  it('leaves out the year’s first month for a monthly period, and an empty allowance is only grants', async () => {
    const fake = api();
    renderApp(`${BASE}/new`, fake);
    fireEvent.change(await screen.findByLabelText('Name'), { target: { value: 'Hours' } });
    fireEvent.click(screen.getByLabelText('Lab booking'));
    fireEvent.change(screen.getByLabelText('Unit'), { target: { value: 'hours' } });
    fireEvent.change(screen.getByLabelText('Whose'), { target: { value: 'resource' } });
    fireEvent.change(screen.getByLabelText('Period'), { target: { value: 'month' } });
    expect(screen.getByLabelText('Year starts in').closest('[hidden]')).not.toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Create quota' }));
    await waitFor(() => expect(sent(fake.requests, 'POST', '/api/v1/quotas')).toHaveLength(1));
    const body = sent(fake.requests, 'POST', '/api/v1/quotas')[0]?.body as Record<string, unknown>;
    expect(body).toMatchObject({ unit: 'hours', per: 'resource', period: 'month', allowance: null });
    expect('year_start_month' in body).toBe(false);
  });

  it('takes the unit, whose it is, the period and the month from their lists with a mouse', async () => {
    mouse();
    const fake = api();
    renderApp(`${BASE}/new`, fake);
    fireEvent.change(await screen.findByLabelText('Name'), { target: { value: 'Hours' } });
    fireEvent.click(screen.getByLabelText('Lab booking'));
    await choose(screen.getByLabelText('Unit'), 'Hours');
    await choose(screen.getByLabelText('Whose'), 'Each resource');
    await choose(screen.getByLabelText('Period'), 'Quarter');
    await choose(screen.getByLabelText('Year starts in'), 'April');
    fireEvent.click(screen.getByRole('button', { name: 'Create quota' }));
    await waitFor(() => expect(sent(fake.requests, 'POST', '/api/v1/quotas')).toHaveLength(1));
    expect(sent(fake.requests, 'POST', '/api/v1/quotas')[0]?.body).toMatchObject({
      booking_type_ids: ['bt-lab'],
      unit: 'hours',
      per: 'resource',
      period: 'quarter',
      year_start_month: 4,
    });
  });

  it('refuses a quota that counts no booking type before sending it', async () => {
    const fake = api();
    renderApp(`${BASE}/new`, fake);
    fireEvent.change(await screen.findByLabelText('Name'), { target: { value: 'Nothing' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create quota' }));
    expect(await screen.findByText('Choose at least one booking type.')).toBeTruthy();
    expect(screen.getByRole('group', { name: 'Booking types' }).getAttribute('aria-invalid')).toBe('true');
    expect(sent(fake.requests, 'POST', '/api/v1/quotas')).toHaveLength(0);
  });
});

describe('a quota’s page', () => {
  /** What the page says the quota is set to: each name and what stands beside it. */
  const settings = () =>
    [...document.querySelectorAll('main dl > dt')].map((name) => {
      const values: string[] = [];
      for (let next = name.nextElementSibling; next?.tagName === 'DD'; next = next.nextElementSibling) {
        values.push(next.textContent ?? '');
      }
      return [name.textContent, ...values];
    });

  it('says what the quota is set to', async () => {
    renderApp(`${BASE}/q-days`, api());
    expect(await screen.findByRole('heading', { level: 1, name: 'Vacation days' })).toBeTruthy();
    await screen.findByRole('button', { name: 'Edit' });
    expect(settings()).toEqual([
      ['Booking types', 'Vacation'],
      ['Unit', 'Days'],
      ['Whose', 'Each person booked for'],
      ['Period', 'Year'],
      ['Year starts in', 'January'],
      ['Allowance', '25'],
      ['When exceeded', 'Refuse'],
      ['Carry-over', 'No'],
      ['Balances visible to', 'Everyone who may view the workspace'],
    ]);
  });

  it('fixes its unit and whose it is, and sends a rename alone, re-based', async () => {
    const fake = api();
    renderApp(`${BASE}/q-days`, fake);
    let form = within(await editing('Vacation days'));
    expect((form.getByLabelText('Unit') as HTMLSelectElement).disabled).toBe(true);
    expect((form.getByLabelText('Whose') as HTMLSelectElement).disabled).toBe(true);
    expect(form.getAllByText('Can’t change once the quota exists.')).toHaveLength(2);
    expect(
      form.getByText('It names 1 entry that no longer exists; saving a change to this list drops it.'),
    ).toBeTruthy();
    fireEvent.change(form.getByLabelText('Name'), { target: { value: 'Leave days' } });
    fireEvent.click(form.getByRole('button', { name: 'Save' }));
    await closedSaying('Saved.', 'Edit');
    expect(patches(fake)).toEqual([{ name: 'Leave days' }]);
    expect(screen.getByRole('heading', { level: 1, name: 'Leave days' })).toBeTruthy();
    form = within(await editing('Leave days'));
    expect((form.getByLabelText('Name') as HTMLInputElement).value).toBe('Leave days');
    fireEvent.change(form.getByLabelText('Name'), { target: { value: 'Vacation days' } });
    fireEvent.click(form.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(patches(fake)).toHaveLength(2));
    expect(patches(fake)[1]).toEqual({ name: 'Vacation days' });
  });

  it('drops a gone type when the list of types changes', async () => {
    const fake = api();
    renderApp(`${BASE}/q-days`, fake);
    const form = within(await editing('Vacation days'));
    expect((form.getByLabelText('Vacation') as HTMLInputElement).checked).toBe(true);
    fireEvent.click(form.getByLabelText('Lab booking'));
    fireEvent.change(form.getByLabelText('Allowance'), { target: { value: '' } });
    fireEvent.click(form.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(patches(fake)).toHaveLength(1));
    expect(patches(fake)[0]).toEqual({ booking_type_ids: ['bt-vac', 'bt-lab'], allowance: null });
    // The page says what it is set to now.
    await waitFor(() => expect(settings()[0]).toEqual(['Booking types', 'Vacation, Lab booking']));
    expect(settings()).toContainEqual(['Allowance', 'Only grants']);
  });

  it('sends nothing when nothing changed, and gives the focus back when it is cancelled', async () => {
    const fake = api();
    renderApp(`${BASE}/q-days`, fake);
    fireEvent.click(within(await editing('Vacation days')).getByRole('button', { name: 'Save' }));
    await closedSaying('Nothing changed.', 'Edit');
    fireEvent.click(within(await editing('Vacation days')).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Edit' }));
    expect(patches(fake)).toHaveLength(0);
  });

  it.each([
    [
      422,
      'validation_failed',
      { errors: [{ code: 'value.invalid', path: ['per'], params: { reason: 'fixed' } }] },
      'This can’t change once it exists.',
    ],
    [
      403,
      'forbidden',
      {},
      'Taking the last private booking type out of a quota, or turning its carry-over off after one has counted, needs permission to see private details in this workspace.',
    ],
  ])('says why the server refused a change (%s %s)', async (status, code, extra, text) => {
    const fake = api({}, { 'PATCH /api/v1/quotas/{quota_id}': () => json(problem(status, code, extra), status) });
    renderApp(`${BASE}/q-days`, fake);
    const form = within(await editing('Vacation days'));
    fireEvent.change(form.getByLabelText('Name'), { target: { value: 'Other' } });
    fireEvent.click(form.getByRole('button', { name: 'Save' }));
    expect(await form.findByText(text)).toBeTruthy();
  });

  it('says whose numbers show when it counts a private booking type', async () => {
    const note =
      'This quota counts a private booking type: you see the numbers of the people whose private details you may see.';
    const first = renderApp(`${BASE}/q-sick`, api());
    expect(await screen.findByText(note)).toBeTruthy();
    first.unmount();
    renderApp(`${BASE}/q-days`, api());
    await screen.findByRole('button', { name: 'Edit' });
    expect(screen.queryByText(note)).toBeNull();
  });

  it('says since when and until when it counts a type, and whose numbers of those days show', async () => {
    const days = (booking_type_id: string, counts_from: string | null, counts_until: string | null) => ({
      booking_type_id,
      counts_from,
      counts_until,
    });
    const quota = (counted_days: ReturnType<typeof days>[], more = {}) =>
      api({}, { 'GET /api/v1/quotas/{quota_id}': () => json({ ...DAYS, ...more, counted_days }) });
    const note =
      /^A private booking type counts, or counted, .* \(see Booking types\)\. .* you only see the numbers of people whose/;
    const since = quota([days('bt-lab', '2027-01-01', null)], { booking_type_ids: ['bt-vac', 'bt-lab'] });
    const first = renderApp(`${BASE}/q-days`, since);
    expect(await screen.findByText('Lab booking, from Jan 1, 2027')).toBeTruthy();
    expect(settings()).toContainEqual(['Booking types', 'Vacation', 'Lab booking, from Jan 1, 2027']);
    expect(screen.queryByText(note)).toBeNull();
    first.unmount();

    // It left the quota, which still says whose numbers of those days it hides.
    const left = quota([days('bt-sick', null, '2025-12-31'), days('bt-sick', '2026-06-01', '2026-12-31')]);
    const second = renderApp(`${BASE}/q-days`, left);
    expect(await screen.findByText(note)).toBeTruthy();
    expect(settings()).toContainEqual([
      'Booking types',
      'Vacation',
      'Sick leave, until Dec 31, 2025',
      'Sick leave, Jun 1, 2026 – Dec 31, 2026',
    ]);
    second.unmount();
    renderApp(`${BASE}/q-days`, quota([days('bt-sick', null, '2025-12-31')], { per: 'group', group_ids: ['g-1'] }));
    expect(
      await screen.findByText(/for part of the time .* only someone who may see private details sees/),
    ).toBeTruthy();
  });

  it('offers no editing to someone who may only look', async () => {
    renderApp(`${BASE}/q-hours`, api({ admin: false }));
    expect(await screen.findByText('Lab booking')).toBeTruthy();
    expect(settings()).toContainEqual(['Unit', 'Hours']);
    expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull();
  });

  it('says a quota is gone when it went while it was edited', async () => {
    const fake = api({}, { 'PATCH /api/v1/quotas/{quota_id}': () => refused(404, 'not_found') });
    renderApp(`${BASE}/q-days`, fake);
    const form = within(await editing('Vacation days'));
    fireEvent.change(form.getByLabelText('Name'), { target: { value: 'Other' } });
    fireEvent.click(form.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('This quota is gone.')).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('says a quota is gone, with the way back', async () => {
    renderApp(`${BASE}/q-none`, api());
    expect(await screen.findByText('This quota is gone.')).toBeTruthy();
    expect(wayBack('Back to Quotas')).toBe(BASE);
  });
});

describe('a quota’s balances', () => {
  it('reads them on today in the workspace’s zone, and again for another date', async () => {
    // 03:30 UTC on 1 November 2026: already the 1st in Berlin and UTC, still 31 October in New York.
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-11-01T03:30:00Z'));
    const fake = api();
    renderApp(`${BASE}/q-days`, fake);
    const date = (await screen.findByLabelText('On')) as HTMLInputElement;
    expect(date.value).toBe('2026-10-31');
    await waitFor(() =>
      expect(sent(fake.requests, 'GET', '/api/v1/quotas/q-days/balances').map((r) => r.query.get('date'))).toEqual([
        '2026-10-31',
      ]),
    );
    fireEvent.change(date, { target: { value: '2027-02-01' } });
    await waitFor(() =>
      expect(sent(fake.requests, 'GET', '/api/v1/quotas/q-days/balances').at(-1)?.query.get('date')).toBe('2027-02-01'),
    );
  });

  it('shows their numbers in the UI’s language with up to four decimals, what expires, and more pages', async () => {
    const german = sessionOut({ user: { ...sessionOut().user, locale: 'de-DE' } });
    const fake = api(
      { session: german },
      {
        'GET /api/v1/quotas/{quota_id}/balances': (request) =>
          request.query.get('cursor') === 'b2'
            ? json({ items: [balanceOut('u-old', { remaining: 2 })], next_cursor: null })
            : json({
                items: [
                  balanceOut('u-ann', {
                    allowance: 25,
                    granted: 2.5,
                    deducted: 1,
                    used: 3.0625,
                    requested: 3,
                    remaining: 1234.4375,
                    expiring: [{ amount: 2, on: '2027-03-31' }],
                  }),
                ],
                next_cursor: 'b2',
              }),
      },
    );
    renderApp(`${BASE}/q-days`, fake);
    const table = await screen.findByRole('table', { name: 'Stände' });
    const cells = await within(table).findAllByRole('cell');
    expect(cells.map((cell) => cell.textContent)).toEqual([
      '01.01.2026 – 31.12.2026',
      '25',
      '2,5',
      '1',
      '0,0625', // the requested ones are in the next column alone
      '3',
      '1.234,4375',
      '2 am 31.03.2027',
    ]);
    expect(within(table).getByRole('rowheader', { name: 'Ann' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Mehr anzeigen' }));
    expect(await within(table).findByRole('rowheader', { name: 'Olga' })).toBeTruthy();
  });
});

describe('whose balances they are', () => {
  const balances =
    (subjects: string[]): Handler =>
    () =>
      json({ items: subjects.map((subject) => balanceOut(subject)), next_cursor: null });

  it('names people from the members for the organization’s admins, a disabled one too', async () => {
    const fake = api({}, { 'GET /api/v1/quotas/{quota_id}/balances': balances(['u-ann', 'u-old', 'u-gone']) });
    renderApp(`${BASE}/q-days`, fake);
    const table = await screen.findByRole('table', { name: 'Balances' });
    await within(table).findByRole('rowheader', { name: 'Ann' });
    expect(within(table).getByRole('rowheader', { name: 'Olga' })).toBeTruthy();
    const gone = within(table).getByRole('rowheader', { name: 'Someone gone or disabled' });
    expect(gone.getAttribute('title')).toBe('u-gone');
    expect(sent(fake.requests, 'GET', '/api/app/v1/organization/people')).toHaveLength(0);
  });

  it('names people from the people list for a workspace’s admin', async () => {
    const fake = api({ tenantAdmin: false }, { 'GET /api/v1/quotas/{quota_id}/balances': balances(['u-ann']) });
    renderApp(`${BASE}/q-days`, fake);
    const table = await screen.findByRole('table', { name: 'Balances' });
    expect(await within(table).findByRole('rowheader', { name: 'Ann (people)' })).toBeTruthy();
    expect(sent(fake.requests, 'GET', '/api/app/v1/organization/members')).toHaveLength(0);
  });

  it('names resources, those outside the tree and those that are gone', async () => {
    const fake = api({}, { 'GET /api/v1/quotas/{quota_id}/balances': balances(['r-scope', 'r-van', 'r-gone']) });
    renderApp(`${BASE}/q-hours`, fake);
    const table = await screen.findByRole('table', { name: 'Balances' });
    await within(table).findByRole('rowheader', { name: 'Microscope' });
    expect(within(table).getByRole('rowheader', { name: 'Van (not in this tree)' })).toBeTruthy();
    expect(within(table).getByRole('rowheader', { name: 'A resource that’s gone' }).getAttribute('title')).toBe(
      'r-gone',
    );
  });

  it('names the one balance of the whole workspace', async () => {
    renderApp(`${BASE}/q-whole`, api({}, { 'GET /api/v1/quotas/{quota_id}/balances': balances(['']) }));
    const table = await screen.findByRole('table', { name: 'Balances' });
    expect(await within(table).findByRole('rowheader', { name: 'The whole workspace' })).toBeTruthy();
  });
});
