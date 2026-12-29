/** A person's allowances on their page (M10 spec §5.2, §5.3): HR sets and adjusts them, the person reads their own. */
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { choose, mouse } from './controls';
import { json, refused } from './fake-api';
import { EMPLOYEE, expectLeaveWords, HR, type LeaveWorld, leaveWorld, VACATION_DAYS } from './leave';
import { personOut, personType } from './people';
import { renderApp } from './render';

const ALLOWANCES = '/api/v1/plugins/products/leave/people/{person_id}/allowances';
const GRANTS = 'GET /api/v1/quotas/{quota_id}/grants';

function allowance(overrides: object = {}) {
  return {
    quota_id: 'q-vacation',
    quota_name: 'Vacation days',
    current: 30,
    source: 'location',
    next: null,
    next_from: null,
    next_source: null,
    default: 30,
    difference: 0,
    ...overrides,
  };
}

function grant(overrides: object = {}) {
  return {
    id: 'g-1',
    quota_id: 'q-vacation',
    subject: 'p-alice',
    amount: 2,
    valid_from: '2027-01-01',
    valid_until: '2027-12-31',
    note: 'Moving house',
    metadata: {},
    external_id: null,
    carried_from: null,
    created_at: '2027-01-01T00:00:00Z',
    updated_at: '2027-01-01T00:00:00Z',
    ...overrides,
  };
}

/** Organization `a` with Alice's page, her allowance and her grants (which change with what is sent). */
function world(options: LeaveWorld & { person?: object; allowance?: object; grants?: object[] } = {}) {
  const grants = [...(options.grants ?? [])];
  return leaveWorld({
    held: HR,
    ...options,
    more: {
      'GET /api/v1/plugins/products/people/{person_id}': (request) =>
        json(personOut(String(request.params.person_id), 'Alice', { user_id: 'u-alice', ...options.person })),
      'GET /api/v1/resource-types': () => json({ items: [personType()], next_cursor: null }),
      [`GET ${ALLOWANCES}`]: () => json({ items: [allowance(options.allowance)] }),
      [GRANTS]: () => json({ items: grants, next_cursor: null }),
      'POST /api/v1/quotas/{quota_id}/grants': (request) => {
        const made = grant({ id: `g-${grants.length + 2}`, ...(request.body as object) });
        grants.push(made);
        return json(made, 201);
      },
      'DELETE /api/v1/quota-grants/{grant_id}': (request) => {
        grants.splice(
          grants.findIndex((item) => (item as { id: string }).id === request.params.grant_id),
          1,
        );
        return new Response(null, { status: 204 });
      },
      ...options.more,
    },
  });
}

const sent = (api: ReturnType<typeof leaveWorld>) =>
  api.requests
    .filter((request) => request.method !== 'GET')
    .map((request) => [request.method, request.path.replace('/api/v1', ''), request.body]);
const section = async () =>
  within(
    (await screen.findByRole('heading', { level: 2, name: 'Leave allowances' })).closest('section') as HTMLElement,
  );
const NEXT_YEAR = 'The next one (Jan 1, 2028 – Dec 31, 2028)';
const read = (api: ReturnType<typeof leaveWorld>) => api.requests.some((item) => /allowances|grants/.test(item.path));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2027-07-05T09:00:00Z') });
  window.localStorage.clear();
});
afterEach(() => vi.useRealTimers());

describe('who sees them', () => {
  it('shows the person their own, to read', async () => {
    const api = world({ held: EMPLOYEE, allowance: { next: 32, next_from: '2028-01-01' } });
    renderApp('/o/a/people/p-alice', api);
    const part = await section();
    expect(await part.findByText('30 this leave year, from Berlin')).toBeTruthy();
    expect(part.getByText('32 from Jan 1, 2028')).toBeTruthy();
    expect(part.queryByRole('button')).toBeNull();
    expect(api.requests.some((request) => request.path.endsWith('/grants'))).toBe(false);
  });

  it('shows and asks nothing of a colleague’s', async () => {
    const api = world({ held: EMPLOYEE, person: { user_id: 'u-ben' } });
    renderApp('/o/a/people/p-ben', api);
    await screen.findByRole('heading', { level: 1, name: 'Alice' });
    await waitFor(() => expect(api.requests.some((request) => request.path.endsWith('/locations'))).toBe(true));
    expect(screen.queryByText('Leave allowances')).toBeNull();
    expect(read(api)).toBe(false);
  });

  it.each([
    ['without Leave', { more: { 'GET /api/app/v1/products': () => json([]) } }],
    ['for former staff', { person: { user_id: null, former: true } }],
  ])('shows nothing %s', async (_, options) => {
    const api = world(options);
    renderApp('/o/a/people/p-alice', api);
    await screen.findByRole('heading', { level: 1, name: 'Alice' });
    await waitFor(() => expect(api.requests.some((request) => request.path.endsWith('/locations'))).toBe(true));
    expect(screen.queryByText('Leave allowances')).toBeNull();
    expect(read(api)).toBe(false);
  });
});

describe('HR', () => {
  it.each([
    ['0', '2027-01-01'],
    ['1', '2028-01-01'],
  ])('sets the person’s own (year %s)', async (year, valid_from) => {
    const api = world({ more: { [`PUT ${ALLOWANCES}/{quota_id}`]: () => json({ items: [allowance()] }) } });
    renderApp('/o/a/people/p-alice', api);
    const part = await section();
    fireEvent.click(await part.findByRole('button', { name: 'Set their own' }));
    const form = within(await screen.findByRole('dialog', { name: 'Alice’s own allowance' }));
    fireEvent.change(form.getByLabelText('Allowance'), { target: { value: '26' } });
    fireEvent.change(form.getByLabelText('From'), { target: { value: year } });
    fireEvent.click(form.getByRole('button', { name: 'Save' }));
    await part.findByText('Saved.');
    expect(sent(api)).toEqual([
      ['PUT', '/plugins/products/leave/people/p-alice/allowances/q-vacation', { amount: 26, valid_from }],
    ]);
  });

  it('sends the leave year picked with a mouse, for their own and for an adjustment', async () => {
    mouse();
    const api = world({ more: { [`PUT ${ALLOWANCES}/{quota_id}`]: () => json({ items: [allowance()] }) } });
    renderApp('/o/a/people/p-alice', api);
    const part = await section();
    fireEvent.click(await part.findByRole('button', { name: 'Set their own' }));
    const own = within(await screen.findByRole('dialog', { name: 'Alice’s own allowance' }));
    fireEvent.change(own.getByLabelText('Allowance'), { target: { value: '26' } });
    await choose(own.getByLabelText('From'), NEXT_YEAR);
    fireEvent.click(own.getByRole('button', { name: 'Save' }));
    await part.findByText('Saved.');
    fireEvent.click(part.getByRole('button', { name: 'Add an adjustment' }));
    const more = within(await screen.findByRole('dialog', { name: 'Add an adjustment' }));
    fireEvent.change(more.getByLabelText('Days'), { target: { value: '2' } });
    fireEvent.change(more.getByLabelText('Reason'), { target: { value: 'Moving house' } });
    await choose(more.getByLabelText('Leave year'), NEXT_YEAR);
    fireEvent.click(more.getByRole('button', { name: 'Add' }));
    await part.findByText('Moving house');
    expect(sent(api).map(([method, , body]) => [method, body])).toEqual([
      ['PUT', { amount: 26, valid_from: '2028-01-01' }],
      [
        'POST',
        {
          subject: 'p-alice',
          amount: 2,
          note: 'Moving house',
          valid_from: '2028-01-01',
          valid_until: '2028-12-31',
        },
      ],
    ]);
  });

  it('says which allowance a button and its dialog are about when there are several', async () => {
    const training = { ...VACATION_DAYS, id: 'q-training', name: 'Training', booking_type_ids: ['t-unpaid'] };
    const items = [allowance(), allowance({ quota_id: 'q-training', quota_name: 'Training', current: 5, default: 5 })];
    const api = world({
      quotas: [VACATION_DAYS, training],
      more: {
        [`GET ${ALLOWANCES}`]: () => json({ items }),
        [`PUT ${ALLOWANCES}/{quota_id}`]: () => json({ items }),
      },
    });
    renderApp('/o/a/people/p-alice', api);
    const part = await section();
    expect(await part.findByRole('button', { name: 'Set their own: Vacation days' })).toBeTruthy();
    fireEvent.click(part.getByRole('button', { name: 'Add an adjustment: Training' }));
    const add = within(await screen.findByRole('dialog', { name: 'Add an adjustment: Training' }));
    fireEvent.click(add.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    fireEvent.click(part.getByRole('button', { name: 'Set their own: Training' }));
    const form = within(await screen.findByRole('dialog', { name: 'Alice’s own allowance: Training' }));
    fireEvent.change(form.getByLabelText('Allowance'), { target: { value: '8' } });
    fireEvent.click(form.getByRole('button', { name: 'Save' }));
    await part.findByText('Saved.');
    expect(sent(api).map(([, path]) => path)).toEqual(['/plugins/products/leave/people/p-alice/allowances/q-training']);
  });

  it('goes back to the location’s after a question', async () => {
    const api = world({
      allowance: { source: 'personal', current: 26, difference: null },
      more: { [`DELETE ${ALLOWANCES}/{quota_id}`]: () => new Response(null, { status: 204 }) },
    });
    renderApp('/o/a/people/p-alice', api);
    const part = await section();
    expect(await part.findByText('26 this leave year, their own')).toBeTruthy();
    fireEvent.click(part.getByRole('button', { name: 'Back to the location’s from next year' }));
    expect(sent(api)).toEqual([]);
    fireEvent.click(part.getByRole('button', { name: 'Yes, from next year' }));
    await waitFor(() =>
      expect(sent(api)).toEqual([
        ['DELETE', '/plugins/products/leave/people/p-alice/allowances/q-vacation', undefined],
      ]),
    );
  });

  it('asks for a reason before it adjusts anything', async () => {
    const api = world();
    renderApp('/o/a/people/p-alice', api);
    const part = await section();
    fireEvent.click(await part.findByRole('button', { name: 'Add an adjustment' }));
    const form = within(await screen.findByRole('dialog', { name: 'Add an adjustment' }));
    fireEvent.change(form.getByLabelText('Days'), { target: { value: '-1.5' } });
    fireEvent.click(form.getByRole('button', { name: 'Add' }));
    expect(await form.findByText('Say why.')).toBeTruthy();
    expect(sent(api)).toEqual([]);
    fireEvent.change(form.getByLabelText('Reason'), { target: { value: 'Left early twice' } });
    fireEvent.click(form.getByRole('button', { name: 'Add' }));
    const added = await part.findByText('Left early twice');
    // The focus is on the new row.
    await waitFor(() => expect(added.closest('li')?.contains(document.activeElement)).toBe(true));
    expect(sent(api)).toEqual([
      [
        'POST',
        '/quotas/q-vacation/grants',
        {
          subject: 'p-alice',
          amount: -1.5,
          note: 'Left early twice',
          valid_from: '2027-01-01',
          valid_until: '2027-12-31',
        },
      ],
    ]);
    const asked = api.requests.filter((request) => request.method === 'GET' && request.path.endsWith('/grants'));
    expect(asked.every((request) => request.query.get('subject') === 'p-alice')).toBe(true);
  });

  it('deletes an adjustment, but not what carried over', async () => {
    const carried = grant({ id: 'g-0', amount: 5, note: null, carried_from: '2026-01-01', valid_until: '2027-03-31' });
    const api = world({ grants: [carried, grant()] });
    renderApp('/o/a/people/p-alice', api);
    const part = await section();
    const row = (text: string) => within(part.getByText(text).closest('li') as HTMLElement);
    await part.findByText('Moving house');
    expect(row('Carried over').queryByRole('button')).toBeNull();
    fireEvent.click(row('Moving house').getByRole('button', { name: 'Delete' }));
    fireEvent.click(row('Moving house').getByRole('button', { name: 'Yes, delete it' }));
    await waitFor(() => expect(part.queryByText('Moving house')).toBeNull());
    expect(sent(api)).toEqual([['DELETE', '/quota-grants/g-1', undefined]]);
  });

  it('gives the difference now, once', async () => {
    const api = world({ allowance: { default: 32, difference: 2, next: 32, next_from: '2028-01-01' } });
    renderApp('/o/a/people/p-alice', api);
    const part = await section();
    expect(await part.findByText(/Berlin’s allowance is 32 now/)).toBeTruthy();
    fireEvent.click(part.getByRole('button', { name: 'Give the difference now' }));
    const form = within(await screen.findByRole('dialog', { name: 'Give the difference now' }));
    expect((form.getByLabelText('Days') as HTMLInputElement).value).toBe('2');
    expect(form.getByText(/full-time work over a whole year/)).toBeTruthy();
    fireEvent.click(form.getByRole('button', { name: 'Add' }));
    await part.findByText('Saved.');
    expect(sent(api)[0]?.[2]).toMatchObject({
      amount: 2,
      metadata: { 'products.leave.difference': '2027-01-01:32' },
    });
    await waitFor(() => expect(part.queryByRole('button', { name: 'Give the difference now' })).toBeNull());
    expectLeaveWords((await screen.findByText('Leave allowances')).closest('section') as HTMLElement);
  });

  it.each([
    [
      'only what the last one left',
      { default: 33, difference: 3 },
      [['32', 1]],
      '1',
      /Berlin’s allowance is 33 now, and 32/,
    ],
    [
      'less when it went back',
      { default: 30, difference: 0 },
      [['32', 1]],
      '-2',
      /Berlin’s allowance is 30 now, and 32/,
    ],
    [
      'what the newest left',
      { default: 32, difference: 2 },
      [
        ['33', 2],
        ['32', 1],
      ],
      '-1',
      /is 32 now, and 33/,
    ],
  ] as const)('offers a later change: %s', async (_, answer, marks, days, notice) => {
    const grants = marks.map(([given, day], index) =>
      grant({
        id: `g-${index}`,
        amount: 0.5, // HR gave less: a part-timer
        metadata: { 'products.leave.difference': `2027-01-01:${given}` },
        created_at: `2027-01-0${day}T08:00:00Z`,
      }),
    );
    renderApp('/o/a/people/p-alice', world({ allowance: answer, grants }));
    const part = await section();
    expect(await part.findByText(notice)).toBeTruthy();
    fireEvent.click(part.getByRole('button', { name: 'Give the difference now' }));
    const form = within(await screen.findByRole('dialog', { name: 'Give the difference now' }));
    expect((form.getByLabelText('Days') as HTMLInputElement).value).toBe(days);
  });

  it('counts the difference anew in another leave year', async () => {
    const before = grant({ metadata: { 'products.leave.difference': '2026-01-01:32' } });
    renderApp('/o/a/people/p-alice', world({ allowance: { default: 33, difference: 3 }, grants: [before] }));
    expect(await (await section()).findByText(/is 33 now, and 30/)).toBeTruthy();
  });

  it('takes back what was set for next year only', async () => {
    const api = world({
      allowance: { next: 40, next_from: '2028-01-01', next_source: 'personal', difference: null },
      more: { [`DELETE ${ALLOWANCES}/{quota_id}`]: () => new Response(null, { status: 204 }) },
    });
    renderApp('/o/a/people/p-alice', api);
    const part = await section();
    fireEvent.click(await part.findByRole('button', { name: 'Back to the location’s from next year' }));
    fireEvent.click(part.getByRole('button', { name: 'Yes, from next year' }));
    await waitFor(() => expect(sent(api)[0]?.[0]).toBe('DELETE'));
  });

  it('offers no way back that was taken already', async () => {
    const answer = { source: 'personal', current: 35, difference: null, next: 30, next_from: '2028-01-01' };
    renderApp('/o/a/people/p-alice', world({ allowance: { ...answer, next_source: 'location' } }));
    const part = await section();
    await part.findByText('30 from January 1, 2028'.replace('January', 'Jan'));
    expect(part.queryByRole('button', { name: 'Back to the location’s from next year' })).toBeNull();
  });

  it('says what was refused', async () => {
    const api = world({
      grants: [grant()],
      more: { 'DELETE /api/v1/quota-grants/{grant_id}': () => refused(503, 'busy') },
    });
    renderApp('/o/a/people/p-alice', api);
    const part = await section();
    await part.findByText('Moving house');
    fireEvent.click(part.getByRole('button', { name: 'Delete' }));
    fireEvent.click(part.getByRole('button', { name: 'Yes, delete it' }));
    expect(await part.findByRole('alert')).toBeTruthy();
    expect(part.getByText('Moving house')).toBeTruthy();
  });
});
