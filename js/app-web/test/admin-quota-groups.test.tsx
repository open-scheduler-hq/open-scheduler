/**
 * A quota per group in a workspace's administration: its groups found by name and sent when it is made or they change,
 * at least one of them; its page with the groups' names, one balance for each, grants and allowances for a group picked
 * from a list, those of a group taken out marked; a quota whose groups are all gone said to limit nobody; and usage
 * computed again with today's members.
 */
import type { Schemas } from '@open-scheduler/core';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { adminApi, balanceOut, bookingTypeOut, quotaOut, sent, workspaceOut } from './admin';
import { choose, chosen } from './controls';
import { type Handler, json, refused } from './fake-api';
import { chips, dropLast, groupsAnswer, pickGroup } from './groups';
import { closedSaying, opened } from './over-list';
import { renderApp } from './render';

const LAB = workspaceOut('w-lab', 'Lab');
const BASE = '/o/a/admin/advanced/workspaces/w-lab/quotas';

const HOURS = quotaOut({
  id: 'q-lab',
  name: 'Lab hours',
  booking_type_ids: ['bt-lab'],
  unit: 'hours',
  per: 'group',
  period: 'week',
  allowance: 40,
  group_ids: ['g-phys', 'g-chem'],
});
const NOBODY = quotaOut({ ...HOURS, id: 'q-none', name: 'Left over', group_ids: [] });
/** Two of its groups the host can't name: the balances bring their ids. */
const UNNAMED = quotaOut({ ...HOURS, id: 'q-unnamed', name: 'Unnamed', group_ids: ['g-x1', 'g-x2', 'g-chem'] });
const PRIVATE = quotaOut({ ...HOURS, id: 'q-private', name: 'Sick hours', booking_type_ids: ['bt-sick'] });

function grant(id: string, subject: string): Schemas['QuotaGrantOut'] {
  return {
    id,
    quota_id: 'q-lab',
    subject,
    amount: 5,
    valid_from: '2026-01-01',
    valid_until: null,
    note: null,
    metadata: {},
    external_id: null,
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
  };
}

function api(options: { admin?: boolean } = {}, routes: Record<string, Handler> = {}) {
  let quotas: Schemas['QuotaOut'][] = [HOURS, NOBODY, UNNAMED, PRIVATE];
  return adminApi({
    'GET /api/v1/me': () => json({ user: { id: 'u-alice', groups: [] }, tenant_admin: true }),
    'GET /api/v1/workspaces': () =>
      json({
        items: [LAB],
        next_cursor: null,
        actions: { 'w-lab': options.admin === false ? ['view'] : ['admin'] },
      }),
    'GET /api/v1/workspaces/{workspace_id}': () => json(LAB),
    'GET /api/v1/booking-types': () =>
      json({
        items: [
          bookingTypeOut({ id: 'bt-lab', name: 'Lab booking' }),
          bookingTypeOut({ id: 'bt-sick', name: 'Sick leave', privacy: 'private' }),
        ],
        next_cursor: null,
      }),
    'GET /api/v1/principals': groupsAnswer,
    'GET /api/v1/quotas': () => json({ items: quotas, next_cursor: null }),
    'GET /api/v1/quotas/{quota_id}': (request) => json(quotas.find((item) => item.id === request.params.quota_id)),
    'POST /api/v1/quotas': (request) => {
      const made = quotaOut({ ...(request.body as Schemas['QuotaOut']), id: 'q-new' });
      quotas = [...quotas, made];
      return json(made, 201);
    },
    'PATCH /api/v1/quotas/{quota_id}': (request) => {
      const id = request.params.quota_id;
      quotas = quotas.map((item) => (item.id === id ? { ...item, ...(request.body as object) } : item));
      return json(quotas.find((item) => item.id === id));
    },
    'GET /api/v1/quotas/{quota_id}/balances': (request) => {
      const groups = quotas.find((item) => item.id === request.params.quota_id)?.group_ids ?? [];
      const wanted = request.query.getAll('subject');
      if (wanted.some((id) => !groups.includes(id))) {
        return refused(422, 'validation_failed', {
          errors: [{ code: 'value.invalid', path: ['subject', 0], params: { reason: 'group_not_covered' } }],
        });
      }
      const names: Record<string, string> = { 'g-chem': 'Chemistry', 'g-phys': 'Physics' };
      return json({
        items: groups
          .filter((id) => wanted.length === 0 || wanted.includes(id))
          .map((id) => balanceOut(id, { subject_name: names[id] ?? id, allowance: 40, used: 8, remaining: 32 })),
        next_cursor: null,
      });
    },
    'GET /api/v1/quotas/{quota_id}/grants': () =>
      json({ items: [grant('gr-1', 'g-chem'), grant('gr-2', 'g-old'), grant('gr-3', 'g-lost')], next_cursor: null }),
    'POST /api/v1/quotas/{quota_id}/grants': (request) =>
      json({ ...grant('gr-new', ''), ...(request.body as object) }, 201),
    'GET /api/v1/quotas/{quota_id}/allowances': () => json({ items: [], next_cursor: null }),
    'POST /api/v1/quotas/{quota_id}/recompute': () => json({ bookings: 3 }),
    ...routes,
  });
}

const facts = () => [...document.querySelectorAll('main dl > dt, main dl > dd')].map((item) => item.textContent);

async function firstCells(name: string): Promise<(string | null)[]> {
  const table = await screen.findByRole('table', { name });
  return [...table.querySelectorAll('tbody th')].map((cell) => cell.textContent);
}

async function editing(name: string): Promise<HTMLElement> {
  // The page's own; each grant beneath has one too.
  const edit = (await screen.findAllByRole('button', { name: 'Edit' }))[0] as HTMLElement;
  edit.focus(); // as a browser does on a click
  fireEvent.click(edit);
  const dialog = await opened(`Edit ${name}`);
  await within(dialog).findByLabelText('Name');
  return dialog;
}

describe('the form of a quota per group', () => {
  it('asks for groups only then, finds them by name and sends their ids', async () => {
    const fake = api();
    renderApp(`${BASE}/new`, fake);
    const dialog = await opened('New quota');
    fireEvent.change(await within(dialog).findByLabelText('Name'), { target: { value: 'Shared' } });
    fireEvent.click(within(dialog).getByLabelText('Lab booking'));
    expect(within(dialog).getByLabelText('Groups').closest('[hidden]')).not.toBeNull();
    await choose(within(dialog).getByLabelText('Whose'), 'Each group');
    expect(within(dialog).getByLabelText('Groups').closest('[hidden]')).toBeNull();
    await pickGroup(dialog, 'phy', 'Physics');
    await pickGroup(dialog, 'chem', 'Chemistry');
    expect(chips(dialog)).toEqual(['Physics', 'Chemistry']);
    // Only groups are looked for.
    const searched = sent(fake.requests, 'GET', '/api/v1/principals').filter((request) => request.query.has('query'));
    expect(searched.map((request) => request.query.getAll('kind'))).toEqual([['group'], ['group']]);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Create quota' }));
    await closedSaying('Added Shared.', 'Shared');
    expect(sent(fake.requests, 'POST', '/api/v1/quotas')[0]?.body).toMatchObject({
      per: 'group',
      group_ids: ['g-phys', 'g-chem'],
    });
  });

  it('refuses one without a group before sending it, at the field', async () => {
    const fake = api();
    renderApp(`${BASE}/new`, fake);
    const dialog = await opened('New quota');
    fireEvent.change(await within(dialog).findByLabelText('Name'), { target: { value: 'Shared' } });
    fireEvent.click(within(dialog).getByLabelText('Lab booking'));
    await choose(within(dialog).getByLabelText('Whose'), 'Each group');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Create quota' }));
    expect(await within(dialog).findByText('Choose at least one group.')).toBeTruthy();
    expect(within(dialog).getByLabelText('Groups').getAttribute('aria-invalid')).toBe('true');
    expect(sent(fake.requests, 'POST', '/api/v1/quotas')).toHaveLength(0);
  });

  it('leaves out groups picked before another "Whose" was chosen', async () => {
    const fake = api();
    renderApp(`${BASE}/new`, fake);
    const dialog = await opened('New quota');
    fireEvent.change(await within(dialog).findByLabelText('Name'), { target: { value: 'Each' } });
    fireEvent.click(within(dialog).getByLabelText('Lab booking'));
    await choose(within(dialog).getByLabelText('Whose'), 'Each group');
    await pickGroup(dialog, 'phy', 'Physics');
    await choose(within(dialog).getByLabelText('Whose'), 'Each person booked for');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Create quota' }));
    await waitFor(() => expect(sent(fake.requests, 'POST', '/api/v1/quotas')).toHaveLength(1));
    expect(Object.keys(sent(fake.requests, 'POST', '/api/v1/quotas')[0]?.body as object)).not.toContain('group_ids');
  });

  it('sends the groups when they change, not with a rename, and never none', async () => {
    const fake = api();
    renderApp(`${BASE}/q-lab`, fake);
    let dialog = await editing('Lab hours');
    await waitFor(() => expect(chips(dialog)).toEqual(['Physics', 'Chemistry']));
    fireEvent.change(within(dialog).getByLabelText('Name'), { target: { value: 'Lab time' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    await closedSaying('Saved.', 'Edit');
    dialog = await editing('Lab time');
    await waitFor(() => expect(chips(dialog)).toEqual(['Physics', 'Chemistry']));
    dropLast(dialog);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    await closedSaying('Saved.', 'Edit');
    expect(sent(fake.requests, 'PATCH', '/api/v1/quotas/q-lab').map((request) => request.body)).toEqual([
      { name: 'Lab time' },
      { group_ids: ['g-phys'] },
    ]);
    // The page says so at once, and reads the balances again.
    await waitFor(() => expect(facts()).toContain('Physics'));
    await waitFor(async () => expect(await firstCells('Balances')).toEqual(['Physics']));
    dialog = await editing('Lab time');
    await waitFor(() => expect(chips(dialog)).toEqual(['Physics']));
    dropLast(dialog);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(await within(dialog).findByText('Choose at least one group.')).toBeTruthy();
    expect(sent(fake.requests, 'PATCH', '/api/v1/quotas/q-lab')).toHaveLength(2);
  });

  it('says that there is no group yet and where to make one, as soon as a quota per group is chosen', async () => {
    const empty = { 'GET /api/app/v1/organization/groups': () => json({ items: [] }) };
    const fake = api({}, { ...empty, 'GET /api/v1/principals': () => json([]) });
    renderApp(`${BASE}/new`, fake);
    const dialog = await opened('New quota');
    const whose = await within(dialog).findByLabelText('Whose');
    expect(sent(fake.requests, 'GET', '/api/app/v1/organization/groups')).toHaveLength(0);
    await choose(whose, 'Each group');
    const link = await within(dialog).findByRole('link', { name: 'Make one under Groups' });
    expect(link.getAttribute('href')).toBe('/o/a/admin/groups');
    expect(link.parentElement?.textContent).toMatch(/^There are no groups yet\./);
    // Whoever searches all the same reads no other story.
    fireEvent.change(within(dialog).getByRole('combobox', { name: 'Groups' }), { target: { value: 'phy' } });
    await waitFor(() => expect(within(dialog).getAllByText(/There are no groups yet\./)).toHaveLength(2), {
      timeout: 5000,
    });
    expect(within(dialog).queryByText('No group found.')).toBeNull();
  });

  it('says what a search finds where there are groups, and who makes them to one who can’t', async () => {
    const list = 'GET /api/app/v1/organization/groups';
    for (const admin of [true, false]) {
      const me = { 'GET /api/v1/me': () => json({ user: { id: 'u-alice', groups: [] }, tenant_admin: admin }) };
      const fake = api({}, { ...me, 'GET /api/v1/principals': () => json([]) });
      const view = renderApp(`${BASE}/new`, fake);
      const dialog = await opened('New quota');
      await choose(await within(dialog).findByLabelText('Whose'), 'Each group');
      fireEvent.change(within(dialog).getByRole('combobox', { name: 'Groups' }), { target: { value: 'phy' } });
      const said = admin ? 'No group found.' : 'No group found. An administrator of the organization makes new ones.';
      expect(await within(dialog).findByText(said, {}, { timeout: 5000 })).toBeTruthy();
      expect(within(dialog).queryByRole('link', { name: 'Make one under Groups' })).toBeNull();
      expect(sent(fake.requests, 'GET', list.slice(4)).length > 0, `admin ${admin}`).toBe(admin);
      view.unmount();
    }
  });

  it('says that the search for groups failed, not one for people', async () => {
    renderApp(`${BASE}/new`, api({}, { 'GET /api/v1/principals': () => refused(500, 'internal') }));
    const dialog = await opened('New quota');
    await choose(await within(dialog).findByLabelText('Whose'), 'Each group');
    fireEvent.change(within(dialog).getByRole('combobox', { name: 'Groups' }), { target: { value: 'phy' } });
    const said = await within(dialog).findByText(/The search didn’t work/, {}, { timeout: 5000 });
    expect(said.textContent).toMatch(/you may not be allowed to search here/);
  });
});

describe('the page of a quota per group', () => {
  it('names its groups, shows each one’s balance, and marks a grant of a group taken out or gone', async () => {
    renderApp(`${BASE}/q-lab`, api());
    await waitFor(() => expect(facts()).toContain('Chemistry, Physics'));
    expect(facts()).toContain('Each group');
    expect(await firstCells('Balances')).toEqual(['Physics', 'Chemistry']);
    expect(await firstCells('Grants')).toEqual([
      'Alumni (not in this quota)',
      'Chemistry',
      'Unknown group g-lost (not in this quota)',
    ]);
  });

  it('tells two groups the host can’t name apart by their ids', async () => {
    renderApp(`${BASE}/q-unnamed`, api());
    await waitFor(() => expect(facts()).toContain('Chemistry, Unknown group g-x1, Unknown group g-x2'));
    const only = (await screen.findByLabelText('Only')) as HTMLSelectElement;
    const offered = ['Everyone', 'Chemistry', 'Unknown group g-x1', 'Unknown group g-x2'];
    expect([...only.options].map((option) => option.textContent)).toEqual(offered);
    expect(await firstCells('Balances')).toEqual(['Unknown group g-x1', 'Unknown group g-x2', 'Chemistry']);
  });

  it('shows one group alone', async () => {
    const fake = api();
    renderApp(`${BASE}/q-lab`, fake);
    await choose(await screen.findByLabelText('Only'), 'Physics');
    await waitFor(async () => expect(await firstCells('Balances')).toEqual(['Physics']));
    const read = sent(fake.requests, 'GET', '/api/v1/quotas/q-lab/balances').at(-1);
    expect(read?.query.getAll('subject')).toEqual(['g-phys']);
  });

  it('asks for no balance of the one group shown once an edit has taken it out', async () => {
    const fake = api();
    renderApp(`${BASE}/q-lab`, fake);
    await choose(await screen.findByLabelText('Only'), 'Chemistry');
    await waitFor(async () => expect(await firstCells('Balances')).toEqual(['Chemistry']));
    const before = sent(fake.requests, 'GET', '/api/v1/quotas/q-lab/balances').length;
    const dialog = await editing('Lab hours');
    await waitFor(() => expect(chips(dialog)).toEqual(['Physics', 'Chemistry']));
    dropLast(dialog);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    await closedSaying('Saved.', 'Edit');
    await waitFor(async () => expect(await firstCells('Balances')).toEqual(['Physics']));
    const after = sent(fake.requests, 'GET', '/api/v1/quotas/q-lab/balances').slice(before);
    expect(after.map((request) => request.query.getAll('subject'))).not.toContainEqual(['g-chem']);
    expect(chosen(screen.getByLabelText('Only'))).toBe('Everyone');
  });

  it('adds a grant for a group picked from its list', async () => {
    const fake = api();
    renderApp(`${BASE}/q-lab`, fake);
    fireEvent.click(await screen.findByRole('button', { name: 'Add a grant' }));
    const dialog = within(await opened('Add a grant'));
    const group = dialog.getByLabelText('Group') as HTMLSelectElement;
    expect([...group.options].map((option) => option.textContent)).toEqual(['', 'Chemistry', 'Physics']);
    await choose(group, 'Physics');
    fireEvent.change(dialog.getByLabelText('Amount'), { target: { value: '5' } });
    fireEvent.change(dialog.getByLabelText('Valid from'), { target: { value: '2026-12-01' } });
    fireEvent.click(dialog.getByRole('button', { name: 'Add' }));
    await waitFor(() => expect(sent(fake.requests, 'POST', '/api/v1/quotas/q-lab/grants')).toHaveLength(1));
    expect(sent(fake.requests, 'POST', '/api/v1/quotas/q-lab/grants')[0]?.body).toMatchObject({ subject: 'g-phys' });
  });

  it('says that computing again uses today’s members, for one group too', async () => {
    const fake = api();
    renderApp(`${BASE}/q-lab`, fake);
    const form = within(await screen.findByRole('form', { name: 'Compute usage again' }));
    expect(form.getByText(/in the groups its person is in today/)).toBeTruthy();
    await choose(form.getByLabelText('Whose'), 'One group');
    await choose(form.getByLabelText('Group'), 'Chemistry');
    fireEvent.click(form.getByRole('button', { name: 'Compute again' }));
    expect(await screen.findByText('Usage of 3 bookings computed again.')).toBeTruthy();
    expect(sent(fake.requests, 'POST', '/api/v1/quotas/q-lab/recompute')[0]?.body).toEqual({ subject: 'g-chem' });
  });

  it('speaks of no saving when a recompute can’t look the groups up', async () => {
    const down = { 'POST /api/v1/quotas/{quota_id}/recompute': () => refused(503, 'quota.groups_unavailable') };
    renderApp(`${BASE}/q-lab`, api({}, down));
    const form = within(await screen.findByRole('form', { name: 'Compute usage again' }));
    fireEvent.click(form.getByRole('button', { name: 'Compute again' }));
    const said = await form.findByText(/the groups can’t be looked up right now/);
    expect(said.textContent).toMatch(/^That didn’t work: /);
  });

  it('says that one without groups limits nobody, there and in the list', async () => {
    const page = renderApp(`${BASE}/q-none`, api());
    expect(await screen.findByText(/no groups any more, so it limits nobody/)).toBeTruthy();
    page.unmount();
    renderApp(BASE, api());
    const row = (await screen.findByRole('link', { name: 'Left over' })).closest('tr');
    expect(row?.textContent).toContain('No groups: limits nobody');
    expect(screen.getByRole('link', { name: 'Lab hours' }).closest('tr')?.textContent).toContain('Each group');
  });

  it('says whose balances show in the words of a group, and who sees them of a private type', async () => {
    renderApp(`${BASE}/q-private`, api());
    expect(await screen.findByText(/only someone who may see private details sees a group’s numbers/)).toBeTruthy();
    const dialog = await editing('Sick hours');
    const visible = within(dialog).getByLabelText('Balances visible to');
    await choose(visible, 'Each group’s members, and admins');
    expect(chosen(visible)).toBe('Each group’s members, and admins');
  });

  it('takes the names from the balances where the reader may not look groups up', async () => {
    renderApp(`${BASE}/q-lab`, api({ admin: false }, { 'GET /api/v1/principals': () => refused(403, 'forbidden') }));
    expect(await firstCells('Balances')).toEqual(['Physics', 'Chemistry']);
    expect(facts()).not.toContain('Groups');
    expect(screen.queryByLabelText('Only')).toBeNull();
  });

  it('still names the groups for an admin who may not see a private type’s grants', async () => {
    const hidden = () => refused(403, 'forbidden');
    const more = {
      'GET /api/v1/quotas/{quota_id}/grants': hidden,
      'GET /api/v1/quotas/{quota_id}/allowances': hidden,
      'GET /api/v1/quotas/{quota_id}/balances': hidden,
    };
    renderApp(`${BASE}/q-private`, api({}, more));
    await waitFor(() => expect(facts()).toContain('Chemistry, Physics'));
  });

  it('offers the groups by the balances’ names where the host can’t look groups up', async () => {
    const fake = api({}, { 'GET /api/v1/principals': () => refused(501, 'principals.unsupported') });
    renderApp(`${BASE}/q-lab`, fake);
    await waitFor(() => expect(facts()).toContain('Chemistry, Physics'));
    expect(await firstCells('Grants')).toContain('Unknown group g-old (not in this quota)');
    fireEvent.click(await screen.findByRole('button', { name: 'Add a grant' }));
    const dialog = within(await opened('Add a grant'));
    const group = dialog.getByLabelText('Group') as HTMLSelectElement;
    expect([...group.options].map((option) => option.textContent)).toEqual(['', 'Chemistry', 'Physics']);
  });

  it('offers them by their ids where nothing names them', async () => {
    const more: Record<string, Handler> = {
      'GET /api/v1/principals': () => refused(501, 'principals.unsupported'),
      'GET /api/v1/quotas/{quota_id}/balances': () => refused(403, 'forbidden'),
    };
    renderApp(`${BASE}/q-lab`, api({}, more));
    const form = within(await screen.findByRole('form', { name: 'Compute usage again' }));
    await choose(form.getByLabelText('Whose'), 'One group');
    const group = form.getByLabelText('Group') as HTMLSelectElement;
    const offered = ['', 'Unknown group g-chem', 'Unknown group g-phys'];
    expect([...group.options].map((option) => option.textContent)).toEqual(offered);
  });
});
