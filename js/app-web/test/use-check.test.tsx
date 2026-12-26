/** What the rules say of what a form holds: a new booking's dry run, or the dry run of a booking's change. */
import type { BookingPatch } from '@open-scheduler/core';
import { screen, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { type BookingIn, useCheck } from '../src/products/parts/use-check';
import { equipmentBooking, equipmentWorld } from './equipment';
import { json } from './fake-api';
import { renderTree } from './render';

const NEW = {
  booking_type_id: 'bt-room',
  start: '2027-03-22T09:00:00Z',
  end: '2027-03-22T10:00:00Z',
  resources: [{ resource_id: 'r-ada' }],
} as BookingIn;

function Checked(props: { body: BookingIn | BookingPatch | null; of?: string }) {
  const check = useCheck(props.body, props.of);
  return <p>{check.checking ? 'checking' : (check.answer?.status ?? 'nothing')}</p>;
}

function world() {
  return equipmentWorld({
    more: {
      'POST /api/v1/bookings': () => json(equipmentBooking({ status: 'confirmed' })),
      'PATCH /api/v1/bookings/{booking_id}': () => json(equipmentBooking({ status: 'requested' })),
    },
  });
}

const checks = (api: ReturnType<typeof world>) =>
  api.requests
    .filter((request) => request.query.get('dry_run') === 'true')
    .map(({ method, path, body }) => ({ method, path, body }));

describe('the check of a form', () => {
  it('asks for a new booking’s dry run', async () => {
    const api = world();
    renderTree('/', api, <Checked body={NEW} />);
    expect(await screen.findByText('confirmed')).toBeTruthy();
    expect(checks(api)).toEqual([{ method: 'POST', path: '/api/v1/bookings', body: NEW }]);
  });

  it('asks for the change of the booking it is of, which doesn’t stand in its own way', async () => {
    const api = world();
    const body = { end: '2027-03-22T11:00:00Z' };
    renderTree('/', api, <Checked body={body} of="b-1" />);
    expect(await screen.findByText('requested')).toBeTruthy();
    expect(checks(api)).toEqual([{ method: 'PATCH', path: '/api/v1/bookings/b-1', body }]);
  });

  it('asks nothing for a form that isn’t complete', async () => {
    const api = world();
    renderTree('/', api, <Checked body={null} of="b-1" />);
    await waitFor(() => expect(screen.getByText('nothing')).toBeTruthy());
    expect(checks(api)).toEqual([]);
  });
});
