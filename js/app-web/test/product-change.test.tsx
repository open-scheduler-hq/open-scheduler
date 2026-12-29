/**
 * The place for a product's own "Change" on a booking's page: beside "Cancel booking", with the booking and what the
 * person may do with it; what it says is shown, and a booking somebody else changed is read again.
 */
import type { Booking } from '@open-scheduler/core';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { EQUIPMENT_WORKSPACE, equipmentBooking, equipmentWorld } from './equipment';
import { json } from './fake-api';
import { renderApp } from './render';

const asked = vi.hoisted(() => ({ with: [] as unknown[][] }));

vi.mock('../src/products/own-buttons', async (original) => ({
  ...(await original<typeof import('../src/products/own-buttons')>()),
  productChangeButton: (...given: unknown[]) => {
    asked.with.push(given);
    const props = given[3] as import('../src/products/own-buttons').ChangeButtonProps;
    return (
      <>
        <button
          type="button"
          onClick={() => props.onChanged({ ...props.booking, version: 2, description: 'Moved' }, 'It is moved.')}
        >
          Move it
        </button>
        <button type="button" onClick={props.onStale}>
          Too late
        </button>
      </>
    );
  },
}));

afterEach(() => {
  asked.with.length = 0;
});

function open() {
  const stored: Booking = equipmentBooking({ id: 'b-1', description: 'Team sync' });
  const api = equipmentWorld({
    more: {
      'GET /api/v1/bookings/{booking_id}': () => json(stored),
      'GET /api/v1/bookings': () =>
        json({ items: [stored], next_cursor: null, allowed: { 'b-1': ['update', 'cancel'] }, users: [] }),
      'GET /api/v1/bookings/{booking_id}/history': () => json({ items: [], next_cursor: null, users: [] }),
    },
  });
  renderApp('/o/a/bookings/b-1', api);
  const reads = () => api.requests.filter((request) => request.path === '/api/v1/bookings/b-1').length;
  return { reads };
}

describe('a product’s change button on a booking’s page', () => {
  it('is asked for with the product, what the person may do, its zone and the booking, and stands before Cancel', async () => {
    open();
    const move = await screen.findByRole('button', { name: 'Move it' });
    const [product, allowed, zone, props] = asked.with.at(-1) ?? [];
    expect([product, allowed, zone]).toEqual(['products.equipment', ['update', 'cancel'], 'Europe/Berlin']);
    expect(props).toMatchObject({ organization: 'a', booking: { id: 'b-1', workspace_id: EQUIPMENT_WORKSPACE } });
    expect((props as { nameOf(id: string): string | null }).nameOf('r-microscope')).toBe('Microscope');
    const cancel = screen.getByRole('button', { name: 'Cancel booking' });
    expect(move.compareDocumentPosition(cancel) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('shows the changed booking and what the button says of it, and reads the page again', async () => {
    const { reads } = open();
    fireEvent.click(await screen.findByRole('button', { name: 'Move it' }));
    expect(await screen.findByText('It is moved.')).toBeTruthy();
    expect(screen.getByText('Moved')).toBeTruthy(); // at once: the page stays while the booking is read again
    await waitFor(() => expect(reads()).toBe(2));
  });

  it('says that somebody else changed it meanwhile, and reads it again', async () => {
    const { reads } = open();
    fireEvent.click(await screen.findByRole('button', { name: 'Too late' }));
    expect(await screen.findByText(/changed meanwhile/)).toBeTruthy();
    await waitFor(() => expect(reads()).toBe(2));
  });
});
