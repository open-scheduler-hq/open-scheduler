/**
 * A workspace's booking types: the list with its swatches and refusals, and in a dialog over it a new type with the
 * schema's defaults and editing one (only what changed, starting from what is stored; a color compared without its
 * case), the meaning of what it blocks, the refusals, someone who may only look, and a type that's gone.
 */

import type { Schemas } from '@open-scheduler/core';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { adminApi, bookingTypeOut, pluginOut, sent, workspaceOut } from './admin';
import { choose, chosen, mouse } from './controls';
import { type Handler, json, problem, refused } from './fake-api';
import { closedSaying, opened, openRow } from './over-list';
import { renderApp } from './render';

const LAB = workspaceOut('w-lab', 'Lab');
const BASE = '/o/a/admin/advanced/workspaces/w-lab/booking-types';

const VACATION = bookingTypeOut({
  id: 'bt-vac',
  name: 'Vacation',
  color: '#3B82F6',
  blocks: 'everywhere',
  approval: 'required',
  privacy: 'private',
  private_label: 'Away',
  granularity: 'half_day',
  field_defs: [{ key: 'reason', label: 'Reason', type: 'text', required: false, private: true }],
  rules: [{ kind: 'duration', min: 'P1D', max: null, on_violation: 'reject' }],
});
const ON_CALL = bookingTypeOut({ id: 'bt-call', name: 'On call', color: '#ef4444', blocks: 'workspace' });

function api(options: { admin?: boolean } = {}, routes: Record<string, Handler> = {}) {
  let stored: Schemas['BookingTypeOut'][] = [VACATION, ON_CALL];
  return adminApi({
    'GET /api/v1/workspaces': () =>
      json({ items: [LAB], next_cursor: null, actions: { 'w-lab': options.admin === false ? ['view'] : ['admin'] } }),
    'GET /api/v1/workspaces/{workspace_id}': () => json(LAB),
    'GET /api/v1/plugins': () => json([]),
    'GET /api/v1/booking-types': (request) =>
      request.query.get('cursor') === 'c2'
        ? json({ items: stored.slice(1), next_cursor: null })
        : json({ items: stored.slice(0, 1), next_cursor: 'c2' }),
    'GET /api/v1/booking-types/{booking_type_id}': (request) => {
      const found = stored.find((item) => item.id === request.params.booking_type_id);
      return found ? json(found) : refused(404, 'not_found');
    },
    'POST /api/v1/booking-types': (request) => {
      const created = bookingTypeOut({ ...(request.body as object), id: 'bt-new', name: 'x' });
      stored = [...stored, { ...created, ...(request.body as object) }];
      return json(stored.at(-1), 201);
    },
    'PATCH /api/v1/booking-types/{booking_type_id}': (request) => {
      const id = request.params.booking_type_id;
      stored = stored.map((item) => (item.id === id ? { ...item, ...(request.body as object) } : item));
      return json(stored.find((item) => item.id === id));
    },
    'DELETE /api/v1/booking-types/{booking_type_id}': () => new Response(null, { status: 204 }),
    'GET /api/v1/quotas': () => json({ items: [], next_cursor: null }), // no budget to delete with a type
    ...routes,
  });
}

function rowOf(name: string): HTMLElement {
  const row = screen.getByRole('link', { name }).closest('tr');
  if (!row) throw new Error(`no row for ${name}`);
  return row;
}

async function saveWith(fake: ReturnType<typeof api>, count: number) {
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(fake.requests.filter((request) => request.method === 'PATCH')).toHaveLength(count));
  return fake.requests.filter((request) => request.method === 'PATCH').at(-1)?.body;
}

describe('the booking types list', () => {
  it('shows every page’s types with their color, approval, what they block and privacy', async () => {
    renderApp(BASE, api());
    await screen.findByRole('link', { name: 'On call' });
    expect(screen.getByRole('heading', { level: 1, name: 'Booking types' })).toBeTruthy();
    const cells = (name: string) => [...rowOf(name).querySelectorAll('td')].slice(1, 4).map((cell) => cell.textContent);
    expect(cells('Vacation')).toEqual(['Yes', 'Away everywhere', 'Yes']);
    expect(cells('On call')).toEqual(['No', 'Only here', 'No']);
    expect(screen.getByRole('link', { name: 'Vacation' }).getAttribute('href')).toBe(`${BASE}/bt-vac`);
    const colour = rowOf('Vacation').querySelector<HTMLElement>('[aria-hidden="true"][style]');
    expect(colour?.style.backgroundColor).toMatch(/^(#3b82f6|rgb\(59, 130, 246\))$/i);
    expect(screen.getByRole('link', { name: 'New booking type' }).getAttribute('href')).toBe(`${BASE}/new`);
  });

  it.each([
    [409, 'booking_type.in_use', 'Bookings still use this booking type, so it can’t be deleted.'],
    [
      403,
      'forbidden',
      'Making a type public, removing a private field, or deleting a private type that quotas count needs permission to see private details in this workspace.',
    ],
  ])('keeps a type the server refuses to delete (%s %s), saying why in its row', async (status, code, text) => {
    const fake = api({}, { 'DELETE /api/v1/booking-types/{booking_type_id}': () => refused(status, code) });
    renderApp(BASE, fake);
    await screen.findByRole('link', { name: 'Vacation' });
    fireEvent.click(within(rowOf('Vacation')).getByRole('button', { name: 'Delete' }));
    fireEvent.click(within(rowOf('Vacation')).getByRole('button', { name: 'Delete this booking type' }));
    expect(await within(rowOf('Vacation')).findByText(text, { exact: false })).toBeTruthy();
  });

  it('removes a deleted type from the list', async () => {
    const fake = api();
    renderApp(BASE, fake);
    await screen.findByRole('link', { name: 'On call' });
    fireEvent.click(within(rowOf('On call')).getByRole('button', { name: 'Delete' }));
    fireEvent.click(within(rowOf('On call')).getByRole('button', { name: 'Delete this booking type' }));
    await waitFor(() => expect(screen.queryByRole('link', { name: 'On call' })).toBeNull());
    expect(sent(fake.requests, 'DELETE', '/api/v1/booking-types/bt-call')).toHaveLength(1);
    expect(screen.getByText('Deleted.')).toBeTruthy();
  });
});

describe('a new booking type', () => {
  it('starts with the schema’s defaults and sends them with what was filled', async () => {
    const fake = api();
    const app = renderApp(`${BASE}/new`, fake);
    fireEvent.change(await screen.findByLabelText('Name'), { target: { value: 'Lab booking' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create booking type' }));
    await closedSaying('Added Lab booking.', 'Lab booking');
    expect(app.location()).toBe(BASE);
    expect(sent(fake.requests, 'POST', '/api/v1/booking-types').map((request) => request.body)).toEqual([
      {
        workspace_id: 'w-lab',
        name: 'Lab booking',
        color: '#3b82f6',
        description: null,
        approval: 'none',
        default_amount: null,
        blocks: 'shared',
        on_conflict: 'reject',
        granularity: 'any',
        privacy: 'public',
        field_defs: [],
      },
    ]);
  });

  it('sends a share of capacity, the minute step and the private label only where they apply', async () => {
    const fake = api();
    renderApp(`${BASE}/new`, fake);
    fireEvent.change(await screen.findByLabelText('Name'), { target: { value: 'Staffing' } });
    fireEvent.change(screen.getByLabelText('Capacity use'), { target: { value: '0.5' } });
    fireEvent.click(screen.getByLabelText(/^Only here/));
    fireEvent.click(screen.getByLabelText('Needs approval'));
    fireEvent.change(screen.getByLabelText('Granularity'), { target: { value: 'minute' } });
    fireEvent.change(screen.getByLabelText('Steps of … minutes'), { target: { value: '15' } });
    fireEvent.click(screen.getByLabelText(/^Private: others/));
    fireEvent.change(screen.getByLabelText('What others see'), { target: { value: 'Busy' } });
    fireEvent.click(screen.getByLabelText('Allow with a warning'));
    fireEvent.click(screen.getByRole('button', { name: 'Create booking type' }));
    await waitFor(() => expect(sent(fake.requests, 'POST', '/api/v1/booking-types')).toHaveLength(1));
    expect(sent(fake.requests, 'POST', '/api/v1/booking-types')[0]?.body).toMatchObject({
      default_amount: 0.5,
      blocks: 'workspace',
      approval: 'required',
      granularity: 'minute',
      minute_step: 15,
      privacy: 'private',
      private_label: 'Busy',
      on_conflict: 'warn',
    });
  });

  it('picks from its lists with a mouse, its rule’s unit and its stage’s approvers among them', async () => {
    mouse();
    const fake = api();
    renderApp(`${BASE}/new`, fake);
    fireEvent.change(await screen.findByLabelText('Name'), { target: { value: 'Lab booking' } });
    await choose(screen.getByLabelText('Granularity'), 'Whole minutes');
    fireEvent.change(screen.getByLabelText('Steps of … minutes'), { target: { value: '15' } });
    // Another choice and back: what was typed is still there.
    await choose(screen.getByLabelText('Granularity'), 'Whole days');
    await choose(screen.getByLabelText('Granularity'), 'Whole minutes');
    fireEvent.click(screen.getByLabelText('Allow with a warning'));
    await choose(screen.getByLabelText('Handover'), 'By staff');
    await choose(screen.getByLabelText('New rule'), 'Notice');
    fireEvent.click(screen.getByRole('button', { name: 'Add a rule' }));
    const rule = within(screen.getByRole('group', { name: 'Rule 1: Notice' }));
    const least = within(rule.getByRole('group', { name: 'Book at least … ahead' }));
    fireEvent.change(least.getByLabelText('Number'), { target: { value: '2' } });
    await choose(least.getByLabelText('Unit'), 'weeks');
    fireEvent.click(screen.getByRole('button', { name: 'Add a stage' }));
    const stage = within(screen.getByRole('group', { name: 'Stage 1' }));
    fireEvent.change(stage.getByLabelText('Stage name'), { target: { value: 'Lab head' } });
    await choose(stage.getByLabelText('Approved by'), 'The people named in a field');
    await choose(stage.getByLabelText('Approved by'), 'Everyone with a permission');
    expect(chosen(stage.getByLabelText('Permission'))).toBe('Approve bookings');
    // Every list is the app's own, none the browser's.
    expect(document.querySelector('[role="dialog"] select')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Create booking type' }));
    await waitFor(() => expect(sent(fake.requests, 'POST', '/api/v1/booking-types')).toHaveLength(1));
    expect(sent(fake.requests, 'POST', '/api/v1/booking-types')[0]?.body).toMatchObject({
      name: 'Lab booking',
      granularity: 'minute',
      minute_step: 15,
      on_conflict: 'warn',
      handover: 'staff',
      rules: [{ kind: 'notice', min: 'P2W', max: null, on_violation: 'reject' }],
      approval_stages: [{ key: 'lab_head', label: 'Lab head', approvers: { permission: 'booking.approve' } }],
    });
  });

  it('says what each choice of what it blocks means', async () => {
    renderApp(`${BASE}/new`, api());
    await screen.findByLabelText('Name');
    expect(screen.getByLabelText(/^Away everywhere/).closest('label')?.textContent).toContain('in every workspace');
    expect(screen.getByLabelText(/^Shared capacity/).closest('label')?.textContent).toContain('all workspaces share');
    expect(screen.getByLabelText(/^Only here/).closest('label')?.textContent).toContain('this workspace alone');
    expect((screen.getByLabelText(/^Shared capacity/) as HTMLInputElement).checked).toBe(true);
  });
});

describe('a booking type’s dialog', () => {
  it('draws the choice made last as the only one', async () => {
    renderApp(`${BASE}/bt-vac`, api());
    const who = within(await screen.findByRole('group', { name: 'Privacy' }));
    const drawn = () => who.getAllByRole('radio').filter((radio) => radio.closest('.Mui-checked'));
    const [first, second] = who.getAllByRole('radio') as [HTMLInputElement, HTMLInputElement];
    const other = first.checked ? second : first;
    fireEvent.click(other);
    expect(drawn()).toEqual([other]);
  });

  it('sends only what changed, from what is stored then, and a color in another case is no change', async () => {
    const fake = api();
    const app = renderApp(BASE, fake);
    const list = await screen.findByRole('table', { name: 'Booking types' });
    await openRow('Vacation');
    expect(app.location()).toBe(`${BASE}/bt-vac`);
    expect(list.isConnected).toBe(true); // under the dialog
    expect((screen.getByLabelText('Color') as HTMLInputElement).value).toBe('#3b82f6');
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Holiday' } });
    expect(await saveWith(fake, 1)).toEqual({ name: 'Holiday' });
    await closedSaying('Saved.', 'Holiday');
    expect(app.location()).toBe(BASE);
    await openRow('Holiday');
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Vacation' } });
    expect(await saveWith(fake, 2)).toEqual({ name: 'Vacation' });
  });

  it('sends its handover only when it changed, and a new type’s only when not None', async () => {
    const fake = api();
    renderApp(`${BASE}/bt-vac`, fake);
    const handover = (await screen.findByLabelText('Handover')) as HTMLSelectElement;
    expect(handover.value).toBe('none');
    expect([...handover.options].map((option) => option.text)).toEqual([
      'None',
      'By staff',
      'By the person themselves',
    ]);
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Holiday' } });
    expect(await saveWith(fake, 1)).toEqual({ name: 'Holiday' });
    await closedSaying('Saved.', 'Holiday');
    await openRow('Holiday');
    fireEvent.change(screen.getByLabelText('Handover'), { target: { value: 'staff' } });
    expect(await saveWith(fake, 2)).toEqual({ handover: 'staff' });
  });

  it('sends the rules only when one of them changed', async () => {
    const fake = api();
    renderApp(`${BASE}/bt-vac`, fake);
    const rule = within(await screen.findByRole('group', { name: 'Rule 1: Length' }));
    const atLeast = within(rule.getByRole('group', { name: 'At least' }));
    expect((atLeast.getByLabelText('Number') as HTMLInputElement).value).toBe('1');
    fireEvent.change(atLeast.getByLabelText('Number'), { target: { value: '2' } });
    expect(await saveWith(fake, 1)).toEqual({
      rules: [{ kind: 'duration', min: 'P2D', max: null, on_violation: 'reject' }],
    });
  });

  it('asks for a plugin rule’s settings only where its kind takes any', async () => {
    const demo = pluginOut('demo', {
      rule_kinds: ['demo.max_per_day', 'demo.trained'],
      rule_kinds_without_settings: ['demo.trained'],
      field_types: ['demo.max_per_day'], // a type may have a rule's name
      field_types_without_settings: ['demo.max_per_day'],
    });
    renderApp(`${BASE}/bt-vac`, api({}, { 'GET /api/v1/plugins': () => json([demo]) }));
    const kinds = await screen.findByLabelText('New rule');
    await waitFor(() => expect(kinds.querySelector('option[value="plugin"]')).not.toBeNull());
    fireEvent.change(kinds, { target: { value: 'plugin' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add a rule' }));
    const rule = within(await screen.findByRole('group', { name: 'Rule 2: Plugin rule' }));
    expect(rule.getByRole('textbox', { name: 'Settings (JSON)' })).toBeTruthy();
    fireEvent.change(rule.getByLabelText('Rule'), { target: { value: 'demo.trained' } });
    expect(rule.queryByRole('textbox', { name: 'Settings (JSON)' })).toBeNull();
  });

  it('shows its stored choices', async () => {
    renderApp(`${BASE}/bt-vac`, api());
    await screen.findByLabelText('Name');
    expect((screen.getByLabelText(/^Away everywhere/) as HTMLInputElement).checked).toBe(true);
    expect((screen.getByLabelText('Needs approval') as HTMLInputElement).checked).toBe(true);
    expect((screen.getByLabelText('Granularity') as HTMLSelectElement).value).toBe('half_day');
    expect((screen.getByLabelText(/^Private: others/) as HTMLInputElement).checked).toBe(true);
    expect((screen.getByLabelText('What others see') as HTMLInputElement).value).toBe('Away');
    expect(screen.getByRole('group', { name: 'Custom fields' })).toBeTruthy();
  });

  it('says nothing changed when nothing did', async () => {
    const fake = api();
    renderApp(BASE, fake);
    await openRow('Vacation');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await closedSaying('Nothing changed.', 'Vacation');
    expect(fake.requests.filter((request) => request.method === 'PATCH')).toHaveLength(0);
  });

  it('puts a step that doesn’t divide a day at its field', async () => {
    const fake = api(
      {},
      {
        'PATCH /api/v1/booking-types/{booking_type_id}': () =>
          json(
            problem(422, 'validation_failed', {
              errors: [{ code: 'value.invalid', path: ['minute_step'], params: { reason: 'not_a_divisor' } }],
            }),
            422,
          ),
      },
    );
    renderApp(`${BASE}/bt-call`, fake);
    await screen.findByLabelText('Name');
    fireEvent.change(screen.getByLabelText('Granularity'), { target: { value: 'minute' } });
    fireEvent.change(screen.getByLabelText('Steps of … minutes'), { target: { value: '7' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    const field = screen.getByLabelText('Steps of … minutes');
    await waitFor(() => expect(field.getAttribute('aria-invalid')).toBe('true'));
    expect(screen.getByText('The step must divide a day of 1,440 minutes evenly.')).toBeTruthy();
  });

  it('says what permission a refused change to privacy needs', async () => {
    const fake = api({}, { 'PATCH /api/v1/booking-types/{booking_type_id}': () => refused(403, 'forbidden') });
    renderApp(`${BASE}/bt-vac`, fake);
    await screen.findByLabelText('Name');
    fireEvent.click(screen.getByLabelText(/^Everyone who can view/));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(
      await screen.findByText(
        'Making a type public, removing a private field, or deleting a private type that quotas count needs permission to see private details in this workspace.',
      ),
    ).toBeTruthy();
    expect(sent(fake.requests, 'PATCH', '/api/v1/booking-types/bt-vac')[0]?.body).toEqual({ privacy: 'public' });
  });

  it('turns everything off for someone who may only look', async () => {
    renderApp(`${BASE}/bt-vac`, api({ admin: false }));
    await screen.findByLabelText('Name');
    const dialog = within(await opened('Vacation')); // not "Edit Vacation"
    expect(dialog.getByText('Only this workspace’s administrators can change it.')).toBeTruthy();
    expect((screen.getByLabelText('Name') as HTMLInputElement).disabled).toBe(true);
    expect((screen.getByLabelText(/^Away everywhere/) as HTMLInputElement).disabled).toBe(true);
    expect((screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole('button', { name: 'Add a field' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('says a type is gone, over the list', async () => {
    const app = renderApp(`${BASE}/bt-none`, api());
    const dialog = await opened('Booking types');
    expect(await within(dialog).findByText('This booking type is gone.')).toBeTruthy();
    fireEvent.click(within(dialog).getAllByRole('button', { name: 'Close' })[0] as HTMLElement);
    expect(await screen.findByRole('link', { name: 'Vacation' })).toBeTruthy();
    expect(app.location()).toBe(BASE);
  });

  it('says so over the list when a type was deleted while it was open', async () => {
    let gone = false;
    const fake = api(
      {},
      {
        'GET /api/v1/booking-types': () => json({ items: gone ? [ON_CALL] : [VACATION, ON_CALL], next_cursor: null }),
        'PATCH /api/v1/booking-types/{booking_type_id}': () => {
          gone = true;
          return refused(404, 'not_found');
        },
      },
    );
    renderApp(BASE, fake);
    await openRow('Vacation');
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Holiday' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await closedSaying('This booking type is gone.');
    expect(screen.queryByRole('link', { name: 'Vacation' })).toBeNull();
  });
});
