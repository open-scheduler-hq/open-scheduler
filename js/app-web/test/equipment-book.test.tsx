/**
 * Booking an item (M10 spec §6.3): the item, its times in Equipment's zone, how many, a note and, for desk staff, for
 * whom; the server's dry run says what it would refuse, warn of, and whether it needs approval.
 */
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { usePlugins } from '../src/plugins/load';
import { BookDialog } from '../src/products/equipment/book';
import { useEquipment } from '../src/products/equipment/data';
import { EquipmentWords } from '../src/products/equipment/words';
import { pluginOut } from './admin';
import {
  BORROWER,
  DESK,
  ENGINE_WORDS,
  EQUIPMENT_WORKSPACE,
  equipmentBooking,
  equipmentWorld,
  isDryRun,
  PEOPLE_FOUND,
} from './equipment';
import { csvMessages, type FakeRequest, type Handler, json, productsMessages, refused } from './fake-api';
import { renderTree } from './render';

const ZONE = process.env.TZ;
const NOW = new Date('2027-03-15T09:07:00Z');
const START = '2027-03-22T09:00:00.000Z';
const END = '2027-03-22T10:00:00.000Z';

const MICROSCOPE = { id: 'r-microscope', name: 'Microscope', category: 'rt-instrument', capacity: 1 };
const LAPTOP = { id: 'r-laptop', name: 'Laptop', category: 'rt-loan', capacity: 5 };

const booked = vi.fn();
const refusedNow = vi.fn();
const closed = vi.fn();

function Harness(props: { item: typeof MICROSCOPE; amount: number; left?: number }) {
  const state = useEquipment(EQUIPMENT_WORKSPACE);
  const plugins = usePlugins('a');
  const [open, setOpen] = useState(true);
  if (!state.data || !plugins.ready || !open) return null;
  return (
    <EquipmentWords>
      <BookDialog
        data={state.data}
        item={props.item}
        start={START}
        end={END}
        amount={props.amount}
        {...(props.left === undefined ? {} : { left: props.left })}
        onBooked={(booking) => {
          booked(booking);
          setOpen(false);
        }}
        onRefused={refusedNow}
        onClose={() => {
          closed();
          setOpen(false);
        }}
      />
    </EquipmentWords>
  );
}

/** The plugin's texts, with the one written over two lines there, which the fake's reader leaves out. */
const PLUGINS = () =>
  json([
    pluginOut('csv', { builtin: true, messages: csvMessages() }),
    pluginOut('open-scheduler-products', {
      builtin: true,
      routes: true,
      messages: {
        ...productsMessages(),
        'products.not_qualified':
          'This needs a qualification that the person doesn’t have. Ask the people who look after the equipment.',
      },
    }),
  ]);

const notQualified = (code = 'products.not_qualified') =>
  refused(422, 'validation_failed', {
    errors: [{ code, path: ['body', 'resources', 0], params: { resource_id: 'r-microscope' } }],
  });

async function open(
  options: {
    held?: string[];
    language?: 'en' | 'de';
    item?: typeof MICROSCOPE;
    amount?: number;
    left?: number;
    answer?: Handler;
    more?: Record<string, Handler>;
  } = {},
) {
  const api = equipmentWorld({
    held: options.held ?? BORROWER,
    ...(options.language ? { language: options.language } : {}),
    more: {
      'GET /api/v1/plugins': PLUGINS,
      'POST /api/v1/bookings': options.answer ?? (() => json(equipmentBooking(), 201)),
      'GET /api/app/v1/organization/people': () => json({ items: PEOPLE_FOUND, next_cursor: null }),
      ...options.more,
    },
  });
  const view = renderTree(
    '/o/a/equipment',
    api,
    <Harness
      item={options.item ?? MICROSCOPE}
      amount={options.amount ?? 1}
      {...(options.left === undefined ? {} : { left: options.left })}
    />,
  );
  const dialog = await screen.findByRole('dialog');
  const posts = () =>
    api.requests.filter((request) => request.method === 'POST' && request.path === '/api/v1/bookings');
  const sent = () => posts().filter((request) => !isDryRun(request));
  return { ...view, api, dialog, form: within(dialog), posts, sent };
}

async function pickPerson(name: string) {
  fireEvent.change(screen.getByRole('combobox', { name: 'Find a person' }), { target: { value: name.slice(0, 2) } });
  fireEvent.click(await screen.findByRole('option', { name }));
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW });
  booked.mockClear();
  refusedNow.mockClear();
  closed.mockClear();
});
afterEach(() => {
  process.env.TZ = ZONE;
  vi.useRealTimers();
});

describe('the dialog', () => {
  it('shows the item and its times in Equipment’s zone, and checks the booking as it is', async () => {
    process.env.TZ = 'America/Los_Angeles';
    const { form, posts, dialog } = await open();
    expect(form.getByRole('heading', { name: 'Book Microscope' })).toBeTruthy();
    expect(dialog.textContent).toMatch(/Mar 22, 2027.*10:00.*11:00/);
    expect(dialog.textContent).toContain('Instruments');
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(isDryRun(posts()[0] as FakeRequest)).toBe(true);
    expect(posts()[0]?.body).toEqual({
      booking_type_id: 'bt-instrument',
      start: START,
      end: END,
      resources: [{ resource_id: 'r-microscope' }],
    });
    expect(form.queryByLabelText('How many')).toBeNull();
    expect(screen.queryByRole('combobox', { name: 'Find a person' })).toBeNull();
    expect(dialog.textContent).not.toMatch(ENGINE_WORDS);
  });

  it('asks how many of an item with several, and books them with the note', async () => {
    const { form, sent } = await open({ item: LAPTOP, amount: 2 });
    expect((form.getByLabelText('How many') as HTMLInputElement).value).toBe('2');
    fireEvent.change(form.getByLabelText('How many'), { target: { value: '3' } });
    fireEvent.change(form.getByLabelText('Note'), { target: { value: 'For the workshop' } });
    fireEvent.click(form.getByRole('button', { name: 'Book' }));
    await waitFor(() => expect(booked).toHaveBeenCalledTimes(1));
    expect(sent()[0]?.body).toEqual({
      booking_type_id: 'bt-loan',
      start: START,
      end: END,
      resources: [{ resource_id: 'r-laptop', amount: 3 }],
      description: 'For the workshop',
    });
  });

  it('asks at most for what is free then, when the list said so', async () => {
    const free = await open({ item: LAPTOP, amount: 4, left: 2 });
    const amount = free.form.getByLabelText('How many') as HTMLInputElement;
    expect(amount.value).toBe('2');
    expect(amount.max).toBe('2');
    expect(free.dialog.textContent).toContain('2 of 5 free');
    free.unmount();
    const all = await open({ item: LAPTOP, amount: 4 });
    const asked = all.form.getByLabelText('How many') as HTMLInputElement;
    expect([asked.value, asked.max]).toEqual(['4', '5']);
    expect(all.dialog.textContent).toContain('There are 5 in all.');
  });

  it('says that it needs approval, and the button asks for it', async () => {
    const { form } = await open({ answer: () => json(equipmentBooking({ status: 'requested' }), 201) });
    expect(await form.findByText('This needs approval: you’ll hear when it’s decided.')).toBeTruthy();
    expect(form.getByRole('button', { name: 'Request' })).toBeTruthy();
  });

  it('says a refusal and a warning as sentences, and the server still decides', async () => {
    let reply: () => Response = () => refused(409, 'booking.too_soon', { params: { min: 'P1D' } });
    const { form } = await open({ item: LAPTOP, answer: () => reply() });
    expect(await form.findByText('This booking starts too soon: book at least 1 day ahead.')).toBeTruthy();
    expect((form.getByRole('button', { name: 'Book' }) as HTMLButtonElement).disabled).toBe(false);
    reply = () =>
      json(
        { ...equipmentBooking(), warnings: [{ code: 'booking.concurrent_limit', params: { max: 2, at: START } }] },
        201,
      );
    fireEvent.change(form.getByLabelText('How many'), { target: { value: '2' } });
    expect(await form.findByText(/2/, { selector: '.equipment-check-warning' })).toBeTruthy();
  });

  it('says that an earlier loan isn’t back yet', async () => {
    const out = equipmentBooking({ id: 'b-out', start: '2027-03-12T09:00:00Z', end: '2027-03-13T09:00:00Z' });
    const { form, api } = await open({
      more: {
        'GET /api/v1/bookings': (request) =>
          json({
            items: request.query.get('overdue') === 'true' ? [out] : [],
            next_cursor: null,
            allowed: {},
            users: [],
          }),
      },
    });
    expect(await form.findByText("It isn't back yet from an earlier loan.")).toBeTruthy();
    const read = api.requests.find((request) => request.path === '/api/v1/bookings');
    expect(read?.query.get('resource_id')).toBe('r-microscope');
  });

  it('closes on “Cancel”', async () => {
    const { form } = await open();
    fireEvent.click(form.getByRole('button', { name: 'Cancel' }));
    expect(closed).toHaveBeenCalledTimes(1);
  });

  it('keeps itself with the sentence when someone else was quicker, and says the list is stale', async () => {
    const { form } = await open({
      answer: (request) =>
        isDryRun(request)
          ? json(equipmentBooking(), 201)
          : refused(409, 'booking.conflict', { params: { resource_name: 'Microscope', start: START, end: END } }),
    });
    await act(async () => fireEvent.click(form.getByRole('button', { name: 'Book' })));
    expect(await form.findByText(/Microscope is already booked/)).toBeTruthy();
    expect(refusedNow).toHaveBeenCalledTimes(1);
    expect(booked).not.toHaveBeenCalled();
  });

  it('draws in German', async () => {
    const { dialog } = await open({ language: 'de', item: LAPTOP });
    expect(within(dialog).getByRole('heading', { name: 'Laptop buchen' })).toBeTruthy();
    expect(within(dialog).getByLabelText('Wie viele')).toBeTruthy();
    expect(dialog.textContent).not.toMatch(ENGINE_WORDS);
  });
});

describe('for whom', () => {
  it('lets desk staff book for someone, and books for that person', async () => {
    const { form, posts, sent } = await open({ held: DESK });
    expect(form.getByText('For you')).toBeTruthy();
    await pickPerson('Bob');
    expect(form.getByText('For Bob')).toBeTruthy();
    await waitFor(() => expect(posts().at(-1)?.body).toMatchObject({ booked_for: 'u-bob' }));
    fireEvent.click(form.getByRole('button', { name: 'Book' }));
    await waitFor(() => expect(booked).toHaveBeenCalledTimes(1));
    expect(sent()[0]?.body).toMatchObject({ booked_for: 'u-bob' });
  });

  it('needs a person when the desk isn’t qualified itself, and books for a qualified one', async () => {
    const { form, posts, sent } = await open({
      held: DESK,
      answer: (request) =>
        (request.body as { booked_for?: string }).booked_for === 'u-bob'
          ? json(equipmentBooking({ booked_for: 'u-bob' }), 201)
          : notQualified(),
    });
    expect(await form.findByText(/You aren’t qualified for it yourself/)).toBeTruthy();
    expect(form.getByText(/needs a qualification that the person doesn’t have/)).toBeTruthy();
    fireEvent.click(form.getByRole('button', { name: 'Book' }));
    expect(await form.findByText('Choose for whom you book it.')).toBeTruthy();
    expect(sent()).toHaveLength(0);
    await pickPerson('Bob');
    await waitFor(() => expect(posts().at(-1)?.body).toMatchObject({ booked_for: 'u-bob' }));
    await waitFor(() => expect(form.queryByText(/needs a qualification/)).toBeNull());
    fireEvent.click(form.getByRole('button', { name: 'Book' }));
    await waitFor(() => expect(booked).toHaveBeenCalledTimes(1));
    expect(sent()[0]?.body).toMatchObject({ booked_for: 'u-bob' });
  });

  it('refuses a person without the qualification, while the qualified desk books for itself', async () => {
    const { form } = await open({
      held: DESK,
      answer: (request) =>
        (request.body as { booked_for?: string }).booked_for === 'u-bob'
          ? notQualified()
          : json(equipmentBooking(), 201),
    });
    await pickPerson('Bob');
    expect(await form.findByText(/needs a qualification that the person doesn’t have/)).toBeTruthy();
    fireEvent.click(form.getByRole('button', { name: 'Book for yourself' }));
    await waitFor(() => expect(form.queryByText(/needs a qualification/)).toBeNull());
    expect(form.getByText('For you')).toBeTruthy();
  });

  it('says a qualification that ends before the booking does', async () => {
    const { form } = await open({ answer: () => notQualified('products.qualification_expired') });
    expect(await form.findByText(/doesn’t last until the end of the booking/)).toBeTruthy();
    expect(screen.queryByRole('combobox', { name: 'Find a person' })).toBeNull();
  });
});
