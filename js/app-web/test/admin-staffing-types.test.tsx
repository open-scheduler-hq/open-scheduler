/**
 * Staffing's fields in the type editor (M8 spec §7): "May be tentative", "Category" with the
 * workspace's categories offered, and "Archived"; each sent only when set or changed. The list shows the category and
 * an "Archived" badge, archived types last.
 */
import type { Schemas } from '@open-scheduler/core';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { adminApi, bookingTypeOut, sent, workspaceOut } from './admin';
import { json, refused } from './fake-api';
import { closedSaying, openRow } from './over-list';
import { renderApp } from './render';

const LAB = workspaceOut('w-lab', 'Lab');
const BASE = '/o/a/admin/advanced/workspaces/w-lab/booking-types';

const OLD = bookingTypeOut({ id: 'bt-old', name: 'Apollo', archived: true, category: 'Acme' });
const NEW = bookingTypeOut({ id: 'bt-new-p', name: 'Zephyr', tentative: true, category: 'Beta Corp' });
const PLAIN = bookingTypeOut({ id: 'bt-plain', name: 'Leave' });

function api() {
  let stored: Schemas['BookingTypeOut'][] = [OLD, NEW, PLAIN];
  return adminApi({
    'GET /api/v1/workspaces': () => json({ items: [LAB], next_cursor: null, actions: { 'w-lab': ['admin'] } }),
    'GET /api/v1/workspaces/{workspace_id}': () => json(LAB),
    'GET /api/v1/plugins': () => json([]),
    'GET /api/v1/quotas': () => json({ items: [], next_cursor: null }),
    'GET /api/v1/booking-types': () => json({ items: stored, next_cursor: null }),
    'GET /api/v1/booking-types/{booking_type_id}': (request) => {
      const found = stored.find((item) => item.id === request.params.booking_type_id);
      return found ? json(found) : refused(404, 'not_found');
    },
    'POST /api/v1/booking-types': (request) => {
      const created = { ...bookingTypeOut({ id: 'bt-created', name: 'x' }), ...(request.body as object) };
      stored = [...stored, created];
      return json(created, 201);
    },
    'PATCH /api/v1/booking-types/{booking_type_id}': (request) => {
      const id = request.params.booking_type_id;
      stored = stored.map((item) => (item.id === id ? { ...item, ...(request.body as object) } : item));
      return json(stored.find((item) => item.id === id));
    },
  });
}

async function saveWith(fake: ReturnType<typeof api>, count: number) {
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(fake.requests.filter((request) => request.method === 'PATCH')).toHaveLength(count));
  return fake.requests.filter((request) => request.method === 'PATCH').at(-1)?.body;
}

describe('staffing in the booking types list', () => {
  it('shows each type’s category and archived types last, with a badge', async () => {
    renderApp(BASE, api());
    await screen.findByRole('link', { name: 'Zephyr' });
    const names = [...document.querySelectorAll('tbody tr')].map((row) => row.querySelector('a')?.textContent);
    expect(names).toEqual(['Zephyr', 'Leave', 'Apollo']);
    const row = screen.getByRole('link', { name: 'Apollo' }).closest('tr');
    expect(row?.textContent).toContain('Archived');
    expect(row?.textContent).toContain('Acme');
    expect(screen.getByRole('link', { name: 'Zephyr' }).closest('tr')?.textContent).not.toContain('Archived');
  });
});

describe('staffing in a booking type’s form', () => {
  it('sends a new type’s tentative, category and archived only when set', async () => {
    const fake = api();
    renderApp(`${BASE}/new`, fake);
    fireEvent.change(await screen.findByLabelText('Name'), { target: { value: 'Apollo 2' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create booking type' }));
    await closedSaying('Added Apollo 2.', 'Apollo 2');
    const [plain] = sent(fake.requests, 'POST', '/api/v1/booking-types').map((request) => request.body as object);
    expect(Object.keys(plain ?? {})).not.toContain('tentative');
    expect(Object.keys(plain ?? {})).not.toContain('category');
    expect(Object.keys(plain ?? {})).not.toContain('archived');
  });

  it('sends a new type’s settings when they’re set, and offers the workspace’s categories', async () => {
    const fake = api();
    renderApp(`${BASE}/new`, fake);
    fireEvent.change(await screen.findByLabelText('Name'), { target: { value: 'Comet' } });
    fireEvent.click(screen.getByLabelText('May be tentative'));
    const category = screen.getByLabelText('Category') as HTMLInputElement;
    const offered = document.getElementById(category.getAttribute('list') ?? '');
    expect([...(offered?.querySelectorAll('option') ?? [])].map((option) => option.value)).toEqual([
      'Acme',
      'Beta Corp',
    ]);
    fireEvent.change(category, { target: { value: '  Acme  ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create booking type' }));
    await closedSaying('Added Comet.', 'Comet');
    expect(sent(fake.requests, 'POST', '/api/v1/booking-types')[0]?.body).toMatchObject({
      tentative: true,
      category: 'Acme',
    });
  });

  it('sends each only when it changed, and an emptied category as null', async () => {
    const fake = api();
    renderApp(`${BASE}/bt-new-p`, fake);
    expect(((await screen.findByLabelText('May be tentative')) as HTMLInputElement).checked).toBe(true);
    expect((screen.getByLabelText('Category') as HTMLInputElement).value).toBe('Beta Corp');
    expect((screen.getByLabelText('Archived') as HTMLInputElement).checked).toBe(false);
    expect(screen.getByText('No new bookings; existing ones stay.')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Zephyr 2' } });
    expect(await saveWith(fake, 1)).toEqual({ name: 'Zephyr 2' });
    await closedSaying('Saved.', 'Zephyr 2');
    await openRow('Zephyr 2');
    fireEvent.click(screen.getByLabelText('Archived'));
    fireEvent.change(screen.getByLabelText('Category'), { target: { value: '' } });
    expect(await saveWith(fake, 2)).toEqual({ archived: true, category: null });
    await closedSaying('Saved.', 'Zephyr 2');
    await openRow('Zephyr 2');
    fireEvent.click(screen.getByLabelText('May be tentative'));
    expect(await saveWith(fake, 3)).toEqual({ tentative: false });
  });
});
