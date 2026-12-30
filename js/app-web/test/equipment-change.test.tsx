/**
 * Changing a booking of Equipment & rooms (M10 spec §6.3): the product's own form with the booking in it. It asks what
 * the change would do, sends only what differs with the booking's version, and says when it waits for approval again.
 */
import type { Booking } from '@open-scheduler/core';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { usePlugins } from '../src/plugins/load';
import { ChangeDialog } from '../src/products/equipment/change';
import { useEquipment } from '../src/products/equipment/data';
import { EquipmentWords } from '../src/products/equipment/words';
import { ENGINE_WORDS, EQUIPMENT_WORKSPACE, equipmentBooking, equipmentWorld, isDryRun } from './equipment';
import { type Handler, json, refused } from './fake-api';
import { renderTree } from './render';
import { ALL_WAYS, expectAsks, expectInFoot, leaveBy } from './ways-out';

const ZONE = process.env.TZ;
const NOW = new Date('2027-03-15T09:07:00Z');

const ROOM: { id: string; name: string; category: string; capacity: number; activeUntil?: string } = {
  id: 'r-ada',
  name: 'Room Ada',
  category: 'rt-room',
  capacity: 1,
};
const LAPTOP = { id: 'r-laptop', name: 'Laptop', category: 'rt-loan', capacity: 5 };

const MEETING = equipmentBooking({
  id: 'b-1',
  booking_type_id: 'bt-room',
  resources: [{ resource_id: 'r-ada', amount: 1 }],
  description: 'Team sync',
  version: 4,
});
/** Two of five laptops, from Monday 10:00 to Wednesday 16:00 in Berlin. */
const LOAN = equipmentBooking({
  id: 'b-2',
  booking_type_id: 'bt-loan',
  resources: [{ resource_id: 'r-laptop', amount: 2 }],
  start: '2027-03-22T09:00:00Z',
  end: '2027-03-24T15:00:00Z',
  version: 2,
});

const changed = vi.fn();
const stale = vi.fn();
const closed = vi.fn();

/** The way to the booking's details, as the page around the form gives it. */
const DETAILS = { to: '/o/a/equipment/calendar?booking=b-1', state: { over: true as const } };

function Harness(props: { booking: Booking; item: typeof ROOM; page?: typeof DETAILS }) {
  const state = useEquipment(EQUIPMENT_WORKSPACE);
  const plugins = usePlugins('a');
  if (!state.data || !plugins.ready) return null;
  return (
    <EquipmentWords>
      <ChangeDialog
        data={state.data}
        item={props.item}
        booking={props.booking}
        {...(props.page ? { page: props.page } : {})}
        onChanged={changed}
        onStale={stale}
        onClose={closed}
      />
    </EquipmentWords>
  );
}

async function open(
  booking: Booking = MEETING,
  options: {
    item?: typeof ROOM;
    language?: 'en' | 'de';
    answer?: Handler;
    page?: typeof DETAILS;
    more?: Record<string, Handler>;
  } = {},
) {
  const api = equipmentWorld({
    ...(options.language ? { language: options.language } : {}),
    more: {
      'PATCH /api/v1/bookings/{booking_id}':
        options.answer ??
        ((request) => json({ ...booking, ...(request.body as Partial<Booking>), version: booking.version + 1 })),
      ...options.more,
    },
  });
  renderTree(
    '/o/a/equipment',
    api,
    <Harness booking={booking} item={options.item ?? ROOM} {...(options.page ? { page: options.page } : {})} />,
  );
  const dialog = await screen.findByRole('dialog');
  const patches = () => api.requests.filter((request) => request.method === 'PATCH');
  return {
    api,
    dialog,
    form: within(dialog),
    checks: () => patches().filter(isDryRun),
    sent: () => patches().filter((request) => !isDryRun(request)),
  };
}

type Form = Awaited<ReturnType<typeof open>>['form'];
const value = (form: Form, label: string) => (form.getByLabelText(label) as HTMLInputElement).value;
const save = (form: Form, name = 'Save changes') =>
  act(async () => fireEvent.click(form.getByRole('button', { name })));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW });
  for (const spy of [changed, stale, closed]) spy.mockClear();
});
afterEach(() => {
  process.env.TZ = ZONE;
  vi.useRealTimers();
});

describe('changing a booking', () => {
  it('opens with the booking in it, in Equipment’s zone, and checks nothing before something differs', async () => {
    process.env.TZ = 'America/Los_Angeles';
    const { dialog, form, checks } = await open();
    expect(form.getByRole('heading', { name: 'Change booking' })).toBeTruthy();
    expect(form.getByText('Room Ada')).toBeTruthy();
    expect([value(form, 'Day'), value(form, 'From'), value(form, 'To')]).toEqual(['2027-03-22', '10:00', '11:00']);
    expect(value(form, 'Note')).toBe('Team sync');
    expect(form.queryByLabelText('How many')).toBeNull();
    expect(form.queryByLabelText('For')).toBeNull();
    // Where the answer will stand, so that the buttons under it stay where they are.
    expect(form.getByRole('status').textContent).toBe('Change the day or the time to see whether it’s free then.');
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(checks()).toHaveLength(0);
    expect(ENGINE_WORDS.test(dialog.textContent ?? '')).toBe(false);
  });

  it('asks what the change of this booking would do, and sends only what differs with its version', async () => {
    const { form, checks, sent, api } = await open();
    fireEvent.change(form.getByLabelText('Day'), { target: { value: '2027-03-23' } });
    fireEvent.change(form.getByLabelText('From'), { target: { value: '14:00' } });
    expect(value(form, 'To')).toBe('15:00'); // as long as it was
    expect(await form.findByText('It’s free then.')).toBeTruthy();
    const body = { start: '2027-03-23T13:00:00.000Z', end: '2027-03-23T14:00:00.000Z' };
    expect(checks().at(-1)).toMatchObject({ path: '/api/v1/bookings/b-1', body });
    await save(form);
    await waitFor(() => expect(changed).toHaveBeenCalledTimes(1));
    expect(sent()).toHaveLength(1);
    expect(sent()[0]).toMatchObject({ path: '/api/v1/bookings/b-1', body });
    expect(sent()[0]?.headers.get('If-Match')).toBe('"4"');
    expect(changed.mock.calls[0]?.[0]).toMatchObject({ id: 'b-1', version: 5 });
    expect(changed.mock.calls[0]?.[1]).toBe('Changed.');
    expect(api.requests.some((request) => request.method === 'POST')).toBe(false); // never a new one
  });

  it('changes the note alone, which there is nothing to check about', async () => {
    const { form, checks, sent } = await open();
    fireEvent.change(form.getByLabelText('Note'), { target: { value: 'Board meeting' } });
    await act(async () => new Promise((resolve) => setTimeout(resolve, 500)));
    expect(checks()).toHaveLength(0);
    await save(form);
    await waitFor(() => expect(sent()).toHaveLength(1));
    expect(sent()[0]?.body).toEqual({ description: 'Board meeting' });
  });

  it('closes without sending when nothing differs', async () => {
    const { form, sent } = await open();
    await save(form);
    await waitFor(() => expect(closed).toHaveBeenCalled());
    expect(sent()).toHaveLength(0);
    expect(changed).not.toHaveBeenCalled();
  });

  it('says that it waits for approval again, before and after', async () => {
    const { form } = await open(MEETING, {
      answer: () => json({ ...MEETING, status: 'requested', version: 5 }),
    });
    fireEvent.change(form.getByLabelText('To'), { target: { value: '12:00' } });
    expect(await form.findByText(/^It then waits for approval again/)).toBeTruthy();
    await save(form);
    await waitFor(() => expect(changed).toHaveBeenCalled());
    expect(changed.mock.calls[0]?.[1]).toBe('Changed. It waits for approval again.');
  });

  it('says only that it’s changed when it waited for approval before', async () => {
    const waiting = { ...MEETING, status: 'requested' as const };
    const { form } = await open(waiting, { answer: () => json({ ...waiting, version: 5 }) });
    fireEvent.change(form.getByLabelText('To'), { target: { value: '12:00' } });
    await save(form);
    await waitFor(() => expect(changed).toHaveBeenCalled());
    expect(changed.mock.calls[0]?.[1]).toBe('Changed.');
  });

  it('keeps itself with the sentence when the time is taken', async () => {
    const { form } = await open(MEETING, {
      answer: () =>
        refused(409, 'booking.conflict', {
          params: { resource_name: 'Room Ada', start: '2027-03-22T10:00:00Z', end: '2027-03-22T11:00:00Z' },
        }),
      more: {
        'GET /api/v1/plugins/products/equipment/items/{resource_id}': () =>
          json({ category_id: 'rt-room', qualification_required: false, qualified: true, out_of_service: [] }),
      },
    });
    fireEvent.change(form.getByLabelText('To'), { target: { value: '12:00' } });
    expect(await form.findByText(/Room Ada is already booked/)).toBeTruthy();
    await save(form);
    expect(changed).not.toHaveBeenCalled();
    expect(value(form, 'To')).toBe('12:00');
  });

  it('says when somebody else changed it meanwhile', async () => {
    const { form } = await open(MEETING, {
      answer: (request) => (isDryRun(request) ? json(MEETING) : refused(412, 'booking.stale')),
    });
    fireEvent.change(form.getByLabelText('Note'), { target: { value: 'Mine' } });
    await save(form);
    await waitFor(() => expect(stale).toHaveBeenCalled());
    expect(changed).not.toHaveBeenCalled();
  });

  it('keeps the start of one that has begun, but takes no other start that is over', async () => {
    vi.setSystemTime(new Date('2027-03-22T09:20:00Z'));
    const { form, sent } = await open();
    expect(form.queryByText('This time is over. Pick a later one.')).toBeNull();
    fireEvent.change(form.getByLabelText('To'), { target: { value: '11:30' } });
    await save(form);
    await waitFor(() => expect(sent()).toHaveLength(1));
    expect(sent()[0]?.body).toEqual({ end: '2027-03-22T10:30:00.000Z' });
    fireEvent.change(form.getByLabelText('From'), { target: { value: '09:00' } });
    expect(form.getByText('This time is over. Pick a later one.')).toBeTruthy();
  });

  it('says once that the day is past the item’s last, and leads there from the button, which sends nothing', async () => {
    const { form, sent } = await open(MEETING, { item: { ...ROOM, activeUntil: '2027-03-22' } });
    const day = form.getByLabelText('Day');
    const past = /takes no bookings after/;
    fireEvent.change(day, { target: { value: '2027-03-23' } });
    expect(form.getAllByText(past)).toHaveLength(1);
    await save(form);
    expect(form.getAllByText(past)).toHaveLength(1);
    expect(document.activeElement?.textContent).toMatch(past);
    fireEvent.change(day, { target: { value: '2027-03-22' } });
    expect(form.queryByText(past)).toBeNull();
    expect(sent()).toHaveLength(0);
    expect(closed).not.toHaveBeenCalled();
  });

  it('draws in German', async () => {
    const { dialog, form } = await open(MEETING, { language: 'de', page: DETAILS });
    expect(form.getByRole('heading', { name: 'Buchung ändern' })).toBeTruthy();
    expect(form.getByRole('button', { name: 'Änderungen speichern' })).toBeTruthy();
    expect(form.getByRole('link', { name: 'Alles zu dieser Buchung' }).getAttribute('href')).toBe(DETAILS.to);
    expect(ENGINE_WORDS.test(dialog.textContent ?? '')).toBe(false);
  });
});

describe('what was changed', () => {
  it.each(ALL_WAYS)('is nothing yet in the form as it opens: %s closes it', async (way) => {
    const { dialog, form } = await open(LOAN, { item: LAPTOP });
    expect(form.queryByRole('link')).toBeNull();
    leaveBy(way, dialog);
    expect(closed).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['how many', 'How many', '3'],
    ['a day', 'End day', '2027-03-25'],
    ['the note', 'Note', 'For the workshop'],
  ])('isn’t dropped without a question: %s', async (_, label, to) => {
    const { dialog, form } = await open(LOAN, { item: LAPTOP });
    fireEvent.change(form.getByLabelText(label), { target: { value: to } });
    await expectAsks(dialog);
    expect(value(form, label)).toBe(to);
    expect(closed).not.toHaveBeenCalled();
  });

  it('isn’t dropped by the way to its details either, which stands at the foot with the buttons', async () => {
    const { dialog, form } = await open(MEETING, { page: DETAILS });
    expectInFoot(dialog, 'Save changes', 'Cancel', 'All about this booking');
    fireEvent.change(form.getByLabelText('Note'), { target: { value: 'Board meeting' } });
    fireEvent.click(form.getByRole('link', { name: 'All about this booking' }));
    expect(form.getByText('Discard your changes?')).toBeTruthy();
    fireEvent.click(form.getByRole('button', { name: 'Keep editing' }));
    expect(value(form, 'Note')).toBe('Board meeting');
    expect(closed).not.toHaveBeenCalled();
    // Then the form goes: the details open over the same page.
    fireEvent.click(form.getByRole('link', { name: 'All about this booking' }));
    fireEvent.click(form.getByRole('button', { name: 'Discard' }));
    expect(closed).toHaveBeenCalledTimes(1);
  });
});

describe('changing a loan', () => {
  it('has a first and a last day, and how many', async () => {
    const { form, sent } = await open(LOAN, { item: LAPTOP });
    const times = ['Start day', 'Start time', 'End day', 'End time'].map((label) => value(form, label));
    expect(times).toEqual(['2027-03-22', '10:00', '2027-03-24', '16:00']);
    expect(value(form, 'How many')).toBe('2');
    const hint = 'Change the day, the time or how many to see whether it’s free then.';
    expect(form.getByRole('status').textContent).toBe(hint);
    fireEvent.change(form.getByLabelText('Start day'), { target: { value: '2027-03-23' } });
    expect(value(form, 'End day')).toBe('2027-03-25'); // as long as it was
    fireEvent.change(form.getByLabelText('How many'), { target: { value: '3' } });
    await save(form);
    await waitFor(() => expect(sent()).toHaveLength(1));
    expect(sent()[0]?.body).toEqual({
      start: '2027-03-23T09:00:00.000Z',
      end: '2027-03-25T15:00:00.000Z',
      resources: [{ resource_id: 'r-laptop', amount: 3 }],
    });
  });

  it('says a last day before the first at its field, and sends nothing', async () => {
    const { form, sent } = await open(LOAN, { item: LAPTOP });
    fireEvent.change(form.getByLabelText('End day'), { target: { value: '2027-03-21' } });
    expect(form.getByText('The end must be after the start.')).toBeTruthy();
    await save(form);
    expect(sent()).toHaveLength(0);
  });

  it('of one that is out changes only when it is due back', async () => {
    vi.setSystemTime(new Date('2027-03-23T09:00:00Z'));
    const out = { ...LOAN, checked_out_at: '2027-03-22T09:00:00Z', returned_at: null } as Booking;
    const { form, sent } = await open(out, { item: LAPTOP });
    expect(form.queryByLabelText('Start day')).toBeNull();
    expect(form.queryByLabelText('How many')).toBeNull();
    fireEvent.change(form.getByLabelText('End day'), { target: { value: '2027-03-26' } });
    await save(form);
    await waitFor(() => expect(sent()).toHaveLength(1));
    expect(sent()[0]?.body).toEqual({ end: '2027-03-26T15:00:00.000Z' });
  });

  it('isn’t warned of its own units when it is late', async () => {
    vi.setSystemTime(new Date('2027-03-25T09:00:00Z'));
    const late = { ...LOAN, checked_out_at: '2027-03-22T09:00:00Z', returned_at: null, overdue: true } as Booking;
    const { api, form } = await open(late, {
      item: { ...LAPTOP, capacity: 2 },
      more: { 'GET /api/v1/bookings': () => json({ items: [late], next_cursor: null, allowed: {}, users: [] }) },
    });
    await waitFor(() => expect(api.requests.some((request) => request.query.get('overdue') === 'true')).toBe(true));
    fireEvent.change(form.getByLabelText('End day'), { target: { value: '2027-03-26' } });
    expect(await form.findByText('It’s free then.')).toBeTruthy();
    expect(form.queryByText(/not back/)).toBeNull();
  });
});
