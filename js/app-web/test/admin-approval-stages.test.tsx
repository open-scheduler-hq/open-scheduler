/**
 * The approval stages in the booking type editor: stages added,
 * reordered and removed, at most five; approved by a permission of the role model or a field of the resource types that
 * names someone; a stored field the editor doesn't know kept "As saved" with a value that stays put while the fields
 * load; `approval_stages` sent only when they changed; a warning about a field stage on a private type.
 */
import type { Schemas } from '@open-scheduler/core';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { adminApi, bookingTypeOut, page, resourceTypeOut, sent, workspaceOut } from './admin';
import { type Handler, json, refused } from './fake-api';
import { closedSaying, openRow } from './over-list';
import { renderApp } from './render';

const LAB = workspaceOut('w-lab', 'Lab');
const BASE = '/o/a/admin/advanced/workspaces/w-lab/booking-types';
const LEAD = { key: 'lead', label: 'Team lead', approvers: { field: 'manager' } };
const HR = { key: 'hr', label: 'HR', approvers: { permission: 'booking.approve' } };

const LEAVE = bookingTypeOut({
  id: 'bt-leave',
  name: 'Leave',
  approval: 'required',
  approval_stages: [LEAD, HR],
});
const PRIVATE = bookingTypeOut({ id: 'bt-sick', name: 'Sick', approval: 'required', privacy: 'private' });
const GONE_FIELD = bookingTypeOut({
  id: 'bt-gone',
  name: 'Trip',
  approval: 'required',
  approval_stages: [{ key: 'deputy', label: 'Deputy', approvers: { field: 'deputy' } }],
});
const PERSON = resourceTypeOut({
  id: 'rt-person',
  name: 'Person',
  field_defs: [
    { key: 'manager', label: 'Manager', type: 'principals', required: false, private: false },
    { key: 'notes', label: 'Notes', type: 'text', required: false, private: false },
  ],
} as Partial<Schemas['ResourceTypeOut']> & { id: string; name: string });
const PERMISSIONS = [
  { name: 'booking.approve', presets: ['approver', 'admin', 'owner'], plugin: null },
  { name: 'booking.view_private', presets: ['admin', 'owner'], plugin: null },
];

function api(routes: Record<string, Handler> = {}) {
  let stored: Schemas['BookingTypeOut'][] = [LEAVE, PRIVATE, GONE_FIELD];
  return adminApi({
    'GET /api/v1/workspaces': () => json({ items: [LAB], next_cursor: null, actions: { 'w-lab': ['admin'] } }),
    'GET /api/v1/workspaces/{workspace_id}': () => json(LAB),
    'GET /api/v1/plugins': () => json([]),
    'GET /api/v1/resource-types': () => page([PERSON]),
    'GET /api/v1/roles/permissions': () => json(PERMISSIONS),
    'GET /api/v1/booking-types': () => json({ items: stored, next_cursor: null }),
    'GET /api/v1/booking-types/{booking_type_id}': (request) => {
      const found = stored.find((item) => item.id === request.params.booking_type_id);
      return found ? json(found) : refused(404, 'not_found');
    },
    'POST /api/v1/booking-types': (request) => {
      const created = { ...bookingTypeOut({ id: 'bt-new', name: 'x' }), ...(request.body as object) };
      stored = [...stored, created as Schemas['BookingTypeOut']];
      return json(created, 201);
    },
    'PATCH /api/v1/booking-types/{booking_type_id}': (request) => {
      const id = request.params.booking_type_id;
      stored = stored.map((item) => (item.id === id ? { ...item, ...(request.body as object) } : item));
      return json(stored.find((item) => item.id === id));
    },
    ...routes,
  });
}

async function saveWith(fake: ReturnType<typeof api>, count: number) {
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(fake.requests.filter((request) => request.method === 'PATCH')).toHaveLength(count));
  return fake.requests.filter((request) => request.method === 'PATCH').at(-1)?.body;
}

const stage = (n: number) => within(screen.getByRole('group', { name: `Stage ${n}` }));
const selected = (element: HTMLElement) => (element as HTMLSelectElement).value;

describe('the approval stages', () => {
  it('shows the stored stages, each approved by a field or a permission', async () => {
    renderApp(`${BASE}/bt-leave`, api());
    await screen.findByRole('group', { name: 'Stage 2' });
    expect((stage(1).getByLabelText('Stage name') as HTMLInputElement).value).toBe('Team lead');
    expect(selected(stage(1).getByLabelText('Approved by'))).toBe('field');
    await waitFor(() => expect(stage(1).getByRole('option', { name: 'Manager' })).toBeTruthy());
    expect(selected(stage(1).getByLabelText('Field'))).toBe('manager');
    // Only fields that name someone
    expect(stage(1).queryByRole('option', { name: 'Notes' })).toBeNull();
    expect(selected(stage(2).getByLabelText('Approved by'))).toBe('permission');
    await waitFor(() => expect(stage(2).getByRole('option', { name: 'Approve bookings' })).toBeTruthy());
    expect(selected(stage(2).getByLabelText('Permission'))).toBe('booking.approve');
  });

  it('sends the stages only when they changed', async () => {
    const fake = api();
    renderApp(`${BASE}/bt-leave`, fake);
    await screen.findByRole('group', { name: 'Stage 2' });
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Holiday' } });
    expect(await saveWith(fake, 1)).toEqual({ name: 'Holiday' });
    await closedSaying('Saved.', 'Holiday');
    await openRow('Holiday');
    fireEvent.change(stage(2).getByLabelText('Stage name'), { target: { value: 'People team' } });
    expect(await saveWith(fake, 2)).toEqual({
      approval_stages: [LEAD, { ...HR, label: 'People team' }],
    });
  });

  it('adds a stage with a key made from its name, reorders and removes them', async () => {
    const fake = api();
    renderApp(`${BASE}/bt-leave`, fake);
    await screen.findByRole('group', { name: 'Stage 2' });
    fireEvent.click(screen.getByRole('button', { name: 'Add a stage' }));
    fireEvent.change(stage(3).getByLabelText('Stage name'), { target: { value: 'Head of Lab' } });
    fireEvent.change(stage(3).getByLabelText('Approved by'), { target: { value: 'field' } });
    await waitFor(() => expect(stage(3).getByRole('option', { name: 'Manager' })).toBeTruthy());
    fireEvent.change(stage(3).getByLabelText('Field'), { target: { value: 'manager' } });
    fireEvent.click(stage(3).getByRole('button', { name: 'Move up' }));
    expect((stage(2).getByLabelText('Stage name') as HTMLInputElement).value).toBe('Head of Lab');
    fireEvent.click(stage(1).getByRole('button', { name: 'Remove stage' }));
    expect(await saveWith(fake, 1)).toEqual({
      approval_stages: [{ key: 'head_of_lab', label: 'Head of Lab', approvers: { field: 'manager' } }, HR],
    });
  });

  it('starts a new stage approved by those who may approve bookings, with a key unlike the others', async () => {
    const fake = api();
    renderApp(`${BASE}/bt-leave`, fake);
    await screen.findByRole('group', { name: 'Stage 2' });
    fireEvent.click(screen.getByRole('button', { name: 'Add a stage' }));
    fireEvent.change(stage(3).getByLabelText('Stage name'), { target: { value: 'HR' } });
    expect(await saveWith(fake, 1)).toEqual({
      approval_stages: [LEAD, HR, { key: 'hr_2', label: 'HR', approvers: { permission: 'booking.approve' } }],
    });
  });

  it('allows at most five', async () => {
    renderApp(`${BASE}/bt-leave`, api());
    await screen.findByRole('group', { name: 'Stage 2' });
    const add = screen.getByRole('button', { name: 'Add a stage' }) as HTMLButtonElement;
    for (let count = 2; count < 5; count += 1) fireEvent.click(add);
    expect(screen.getByRole('group', { name: 'Stage 5' })).toBeTruthy();
    expect(add.disabled).toBe(true);
  });

  it('keeps a stored field it doesn’t know “As saved”, its value the same before and after the fields load', async () => {
    let answer: (() => void) | null = null;
    const fake = api({
      'GET /api/v1/resource-types': () =>
        new Promise<Response>((resolve) => {
          answer = () => resolve(json({ items: [PERSON], next_cursor: null }));
        }),
    });
    renderApp(`${BASE}/bt-gone`, fake);
    const field = await waitFor(() => stage(1).getByLabelText('Field'));
    expect(selected(field)).toBe('deputy');
    expect(stage(1).getByRole('option', { name: /As saved/ })).toBeTruthy();
    await waitFor(() => expect(answer).not.toBeNull());
    (answer as unknown as () => void)();
    await waitFor(() => expect(stage(1).getByRole('option', { name: 'Manager' })).toBeTruthy());
    expect(selected(stage(1).getByLabelText('Field'))).toBe('deputy');
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Travel' } });
    expect(await saveWith(fake, 1)).toEqual({ name: 'Travel' });
  });

  it('knows a field that names a person, as Leave’s "Manager" does, by its label', async () => {
    const person = resourceTypeOut({
      id: 'rt-person',
      name: 'Person',
      field_defs: [
        { key: 'team', label: 'Team', type: 'select', required: false, private: false, options: [] },
        { key: 'manager', label: 'Manager', type: 'resource', required: false, private: true },
        { key: 'deputies', label: 'Deputies', type: 'principals', required: false, private: false },
      ],
    } as Partial<Schemas['ResourceTypeOut']> & { id: string; name: string });
    const fake = api({ 'GET /api/v1/resource-types': () => page([person]) });
    renderApp(`${BASE}/bt-leave`, fake);
    await waitFor(() => expect(stage(1).getByRole('option', { name: 'Deputies' })).toBeTruthy());
    const field = stage(1).getByLabelText<HTMLSelectElement>('Field');
    expect([...field.options].map((option) => option.textContent)).toEqual(['Manager', 'Deputies']);
    expect(selected(field)).toBe('manager');
    // Another stage may name it too.
    fireEvent.change(stage(2).getByLabelText('Approved by'), { target: { value: 'field' } });
    fireEvent.change(stage(2).getByLabelText('Field'), { target: { value: 'manager' } });
    expect(await saveWith(fake, 1)).toEqual({
      approval_stages: [LEAD, { key: 'hr', label: 'HR', approvers: { field: 'manager' } }],
    });
  });

  it('calls a field two resource types have as the first of them does', async () => {
    const owned = (id: string, type: string, label: string) =>
      resourceTypeOut({
        id,
        name: id,
        field_defs: [{ key: 'owner', label, type, required: false, private: false }],
      } as Partial<Schemas['ResourceTypeOut']> & { id: string; name: string });
    const types = [owned('rt-note', 'text', 'Note'), owned('rt-person', 'principals', 'Owners')];
    const fake = api({ 'GET /api/v1/resource-types': () => page([...types, owned('rt-device', 'resource', 'Owner')]) });
    renderApp(`${BASE}/bt-leave`, fake);
    await waitFor(() => expect(stage(1).getByRole('option', { name: 'Owners' })).toBeTruthy());
    expect(stage(1).queryByRole('option', { name: 'Owner' })).toBeNull();
  });

  it('sends the stages of a new type only when it has some', async () => {
    const fake = api();
    renderApp(`${BASE}/new`, fake);
    fireEvent.change(await screen.findByLabelText('Name'), { target: { value: 'Trip' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add a stage' }));
    fireEvent.change(stage(1).getByLabelText('Stage name'), { target: { value: 'Team lead' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create booking type' }));
    await waitFor(() => expect(sent(fake.requests, 'POST', '/api/v1/booking-types')).toHaveLength(1));
    expect(sent(fake.requests, 'POST', '/api/v1/booking-types')[0]?.body).toMatchObject({
      approval_stages: [{ key: 'team_lead', label: 'Team lead', approvers: { permission: 'booking.approve' } }],
    });
  });

  it('warns that a field stage on a private type waits for someone who may see private bookings', async () => {
    renderApp(`${BASE}/bt-sick`, api());
    fireEvent.click(await screen.findByRole('button', { name: 'Add a stage' }));
    const warning = /can’t see this type’s bookings/;
    expect(screen.queryByText(warning)).toBeNull();
    fireEvent.change(stage(1).getByLabelText('Approved by'), { target: { value: 'field' } });
    expect(screen.getByText(warning)).toBeTruthy();
    fireEvent.click(screen.getByLabelText('Everyone who can view the workspace sees its details'));
    expect(screen.queryByText(warning)).toBeNull();
  });
});
