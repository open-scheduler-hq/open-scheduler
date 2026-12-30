/**
 * Booking an item (M10 spec §6.3): the item, its times in Equipment's zone, how many, a note and, for desk staff, for
 * whom; the server's dry run says what it would refuse, warn of, and whether it needs approval.
 */
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { usePlugins } from '../src/plugins/load';
import { BookDialog } from '../src/products/equipment/book';
import { useEquipment } from '../src/products/equipment/data';
import { EquipmentWords } from '../src/products/equipment/words';
import { pluginOut } from './admin';
import { choose, dayOf, mouse } from './controls';
import {
  ADMIN,
  BORROWER,
  DESK,
  ENGINE_WORDS,
  EQUIPMENT_WORKSPACE,
  equipmentBooking,
  equipmentWorld,
  HANDS_OVER,
  isDryRun,
  PEOPLE_FOUND,
} from './equipment';
import { csvMessages, type FakeRequest, type Handler, json, productsMessages, refused } from './fake-api';
import { renderTree } from './render';
import { ALL_WAYS, expectAsks, expectCloses, expectInFoot } from './ways-out';

const ZONE = process.env.TZ;
const NOW = new Date('2027-03-15T09:07:00Z');
const START = '2027-03-22T09:00:00.000Z';
const END = '2027-03-22T10:00:00.000Z';

const MICROSCOPE: { id: string; name: string; category: string; capacity: number; activeUntil?: string } = {
  id: 'r-microscope',
  name: 'Microscope',
  category: 'rt-instrument',
  capacity: 1,
};
const LAPTOP = { id: 'r-laptop', name: 'Laptop', category: 'rt-loan', capacity: 5 };

const booked = vi.fn();
const refusedNow = vi.fn();
const closed = vi.fn();

function Harness(props: { item: typeof MICROSCOPE; amount: number; left?: number; editTimes?: boolean }) {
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
        {...(props.editTimes ? { editTimes: true } : {})}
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

type Opened = Awaited<ReturnType<typeof open>>['form'];

async function open(
  options: {
    held?: string[];
    language?: 'en' | 'de';
    item?: typeof MICROSCOPE;
    amount?: number;
    left?: number;
    editTimes?: boolean;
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
      {...(options.editTimes ? { editTimes: true } : {})}
    />,
  );
  const dialog = await screen.findByRole('dialog');
  const posts = () =>
    api.requests.filter((request) => request.method === 'POST' && request.path === '/api/v1/bookings');
  const sent = () => posts().filter((request) => !isDryRun(request));
  return { ...view, api, dialog, form: within(dialog), posts, sent };
}

/** The field that says for whom it is; empty: for oneself. */
const forWhom = () => screen.getByRole('combobox', { name: 'For' }) as HTMLInputElement;

async function pickPerson(name: string) {
  const search = forWhom();
  // Typed into with the focus, as anyone does: the list stays closed for a search that lost it.
  search.focus();
  fireEvent.change(search, { target: { value: name.slice(0, 2) } });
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
    expect(screen.queryByRole('combobox', { name: 'For' })).toBeNull();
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
    const warning = await within(form.getByRole('status')).findByText(/\b2\b/);
    expect(warning.closest('.MuiAlert-root')?.className).toContain('colorWarning');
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
    expect([forWhom().value, forWhom().placeholder]).toEqual(['', 'For you']);
    await pickPerson('Bob');
    expect(forWhom().value).toBe('Bob');
    await waitFor(() => expect(posts().at(-1)?.body).toMatchObject({ booked_for: 'u-bob' }));
    fireEvent.click(form.getByRole('button', { name: 'Book' }));
    await waitFor(() => expect(booked).toHaveBeenCalledTimes(1));
    expect(sent()[0]?.body).toMatchObject({ booked_for: 'u-bob' });
  });

  it.each([
    ['the desk', true, DESK],
    ['an admin', true, ADMIN],
    ['a desk that takes nothing out of service', true, [...HANDS_OVER, 'booking.book_any']],
    ['someone who hands items over but may not book for others', false, HANDS_OVER],
    ['someone who only takes items out of service', false, [...BORROWER, 'products.equipment_out_of_service']],
    ['someone who books for others elsewhere', false, [...BORROWER, 'booking.book_any']],
    ['a borrower', false, BORROWER],
  ])('asks %s for whom it is: %s', async (_, asks, held) => {
    await open({ held });
    expect(screen.queryByRole('combobox', { name: 'For' }) !== null).toBe(asks);
  });

  it('asks nobody for a qualified person whom they couldn’t book for', async () => {
    const { form, sent } = await open({ held: HANDS_OVER, answer: () => notQualified() });
    expect(await form.findByText(/needs a qualification that the person doesn’t have/)).toBeTruthy();
    expect(form.queryByText(/find the person who will use it/)).toBeNull();
    fireEvent.click(form.getByRole('button', { name: 'Book' }));
    await waitFor(() => expect(sent()).toHaveLength(1)); // theirs to try, as a borrower's: the server refuses it
    expect(form.queryByText('Choose for whom you book it.')).toBeNull();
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
    const back = form.getByRole('button', { name: 'Book for yourself' });
    expect(back.tabIndex).toBe(0); // reached by keyboard too
    fireEvent.click(back);
    await waitFor(() => expect(form.queryByText(/needs a qualification/)).toBeNull());
    expect([forWhom().value, forWhom().placeholder]).toEqual(['', 'For you']);
  });

  it('never shows the last person’s refusal under the new one', async () => {
    const { form } = await open({
      held: DESK,
      answer: (request) =>
        (request.body as { booked_for?: string }).booked_for === 'u-bob'
          ? notQualified()
          : new Promise<Response>(() => undefined),
    });
    await pickPerson('Bob');
    expect(await form.findByText(/needs a qualification that the person doesn’t have/)).toBeTruthy();
    fireEvent.click(form.getByRole('button', { name: 'Book for yourself' }));
    expect([forWhom().value, forWhom().placeholder]).toEqual(['', 'For you']);
    expect(form.queryByText(/needs a qualification/)).toBeNull();
  });

  it('is for oneself again when a name was only typed, and Enter in it sends nothing', async () => {
    const { posts, sent } = await open({ held: DESK });
    await waitFor(() => expect(posts()).toHaveLength(1));
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    await user.click(forWhom());
    await user.keyboard('zz{Enter}');
    expect(sent()).toHaveLength(0);
    await user.tab();
    expect(forWhom().value).toBe('');
  });

  it('says when nobody has that name, and when more people match', async () => {
    const people = { items: [] as typeof PEOPLE_FOUND, next_cursor: null as string | null };
    const { api } = await open({ held: DESK, more: { 'GET /api/app/v1/organization/people': () => json(people) } });
    forWhom().focus();
    fireEvent.change(forWhom(), { target: { value: 'zz' } });
    expect(await screen.findByText('No one found.')).toBeTruthy();
    Object.assign(people, { items: PEOPLE_FOUND, next_cursor: '2' });
    fireEvent.change(forWhom(), { target: { value: 'o' } });
    expect(await screen.findByText('More people match. Type more of the name.')).toBeTruthy();
    const list = within(screen.getByRole('listbox'));
    expect(list.getAllByRole('option').map((option) => option.textContent)).toEqual(['Bob', 'Carol']);
    const asked = api.requests.filter((request) => request.path === '/api/app/v1/organization/people');
    expect(asked.map((request) => request.query.get('q'))).toEqual(['zz', 'o']);
  });

  it('says a qualification that ends before the booking does', async () => {
    const { form } = await open({ answer: () => notQualified('products.qualification_expired') });
    expect(await form.findByText(/doesn’t last until the end of the booking/)).toBeTruthy();
    expect(screen.queryByRole('combobox', { name: 'For' })).toBeNull();
  });
});

describe('out of service then', () => {
  const ITEM = 'GET /api/v1/plugins/products/equipment/items/{resource_id}';
  /** The item's page read: what of it is out of service now or later. */
  const itemAnswer =
    (out: { start: string; end: string; amount?: number }[]): Handler =>
    () =>
      json({
        category_id: 'rt-instrument',
        qualification_required: false,
        qualified: true,
        out_of_service: out.map((one, index) => ({
          booking_id: `o-${index}`,
          until_reopened: false,
          amount: 1,
          note: null,
          ...one,
        })),
      });
  const conflict = () =>
    refused(409, 'booking.conflict', { params: { resource_name: 'Microscope', start: START, end: END } });
  const itemReads = (api: { requests: FakeRequest[] }) =>
    api.requests.filter((request) => request.path === '/api/v1/plugins/products/equipment/items/r-microscope');

  it('says the item is out of service then, not that it is already booked', async () => {
    const { form, api } = await open({
      answer: conflict,
      more: { [ITEM]: itemAnswer([{ start: '2027-03-22T08:00:00Z', end: '2027-03-22T12:00:00Z' }]) },
    });
    expect(await form.findByText('Microscope is out of service then.')).toBeTruthy();
    expect(form.queryByText(/already booked/)).toBeNull();
    expect(itemReads(api)).toHaveLength(1);
  });

  it('keeps “already booked” when no outage covers the time', async () => {
    const { form } = await open({
      answer: conflict,
      more: { [ITEM]: itemAnswer([{ start: '2027-03-23T08:00:00Z', end: '2027-03-23T12:00:00Z' }]) },
    });
    expect(await form.findByText(/Microscope is already booked/)).toBeTruthy();
    expect(form.queryByText(/out of service/)).toBeNull();
  });

  it('keeps “already booked” when the units still in service would do', async () => {
    const { form } = await open({
      item: LAPTOP,
      amount: 2,
      answer: () => refused(409, 'booking.over_capacity', { params: { start: START, end: END, load: 6, capacity: 5 } }),
      more: { [ITEM]: itemAnswer([{ start: '2027-03-22T08:00:00Z', end: '2027-03-22T12:00:00Z', amount: 1 }]) },
    });
    expect(await form.findByText(/Over capacity/)).toBeTruthy();
    expect(form.queryByText(/out of service/)).toBeNull();
  });

  it('counts the most units out at any one moment, not outages one after another', async () => {
    const { form } = await open({
      item: { ...LAPTOP, capacity: 2 },
      amount: 1,
      answer: () => refused(409, 'booking.over_capacity', { params: { start: START, end: END, load: 3, capacity: 2 } }),
      more: {
        [ITEM]: itemAnswer([
          { start: '2027-03-22T09:00:00Z', end: '2027-03-22T09:30:00Z', amount: 1 },
          { start: '2027-03-22T09:30:00Z', end: '2027-03-22T10:00:00Z', amount: 1 },
        ]),
      },
    });
    expect(await form.findByText(/Over capacity/)).toBeTruthy();
    expect(form.queryByText(/out of service/)).toBeNull();
  });

  it('says out of service then when outages overlap so that what is asked for can’t fit', async () => {
    const { form } = await open({
      item: { ...LAPTOP, capacity: 2 },
      amount: 1,
      answer: () => refused(409, 'booking.over_capacity', { params: { start: START, end: END, load: 3, capacity: 2 } }),
      more: {
        [ITEM]: itemAnswer([
          { start: '2027-03-22T09:00:00Z', end: '2027-03-22T09:40:00Z', amount: 1 },
          { start: '2027-03-22T09:20:00Z', end: '2027-03-22T10:00:00Z', amount: 1 },
        ]),
      },
    });
    expect(await form.findByText('Laptop is out of service then.')).toBeTruthy();
    expect(form.queryByText(/Over capacity/)).toBeNull();
  });

  it('says out of service when the item went out of service after the check, as Book is pressed', async () => {
    const { form, api } = await open({
      answer: (request) => (isDryRun(request) ? json(equipmentBooking(), 201) : conflict()),
      more: { [ITEM]: itemAnswer([{ start: '2027-03-22T08:00:00Z', end: '2027-03-22T12:00:00Z' }]) },
    });
    await waitFor(() => expect(form.queryByText('Checking…')).toBeNull());
    expect(itemReads(api)).toHaveLength(0);
    await act(async () => fireEvent.click(form.getByRole('button', { name: 'Book' })));
    expect(await form.findByText('Microscope is out of service then.')).toBeTruthy();
    expect(form.queryByText(/already booked/)).toBeNull();
    expect(refusedNow).toHaveBeenCalled();
    expect(booked).not.toHaveBeenCalled();
  });

  it('keeps “already booked” as Book is pressed when nothing is out of service then', async () => {
    const { form } = await open({
      answer: (request) => (isDryRun(request) ? json(equipmentBooking(), 201) : conflict()),
      more: { [ITEM]: itemAnswer([]) },
    });
    await waitFor(() => expect(form.queryByText('Checking…')).toBeNull());
    await act(async () => fireEvent.click(form.getByRole('button', { name: 'Book' })));
    expect(await form.findByText(/Microscope is already booked/)).toBeTruthy();
    expect(form.queryByText(/out of service/)).toBeNull();
  });

  it('reads nothing of the item while the time is free', async () => {
    const { api, posts } = await open();
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(itemReads(api)).toHaveLength(0);
  });
});

describe('what was entered', () => {
  const SEVERAL = { item: LAPTOP, amount: 2, held: DESK };

  it.each(ALL_WAYS)('is nothing yet for the time and the amount it was opened with: %s closes it', async (way) => {
    const { form, dialog } = await open({ ...SEVERAL, editTimes: true });
    expect(await form.findByText('It’s free then.')).toBeTruthy();
    await expectCloses(dialog, way);
    expect(closed).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['a note', () => fireEvent.change(screen.getByLabelText('Note'), { target: { value: 'For the workshop' } })],
    ['one more of it', () => fireEvent.click(screen.getByRole('button', { name: 'One more', hidden: true }))],
    ['a person', () => pickPerson('Carol')],
    ['a time', () => fireEvent.change(screen.getByLabelText('To'), { target: { value: '12:00' } })],
    ['that it repeats', () => choose(screen.getByLabelText('Repeat'), 'Every week')],
  ] as [string, () => unknown][])('isn’t dropped without a question: %s', async (_, enter) => {
    const { dialog } = await open({ ...SEVERAL, editTimes: true });
    await enter();
    await expectAsks(dialog);
    expect(closed).not.toHaveBeenCalled();
  });

  it('stays after a refusal, and is still asked about', async () => {
    const { form, dialog } = await open({
      answer: (request) =>
        isDryRun(request)
          ? json(equipmentBooking(), 201)
          : refused(409, 'booking.conflict', { params: { resource_name: 'Microscope', start: START, end: END } }),
      more: {
        'GET /api/v1/plugins/products/equipment/items/{resource_id}': () =>
          json({ category_id: 'rt-instrument', qualification_required: false, qualified: true, out_of_service: [] }),
      },
    });
    fireEvent.change(form.getByLabelText('Note'), { target: { value: 'For the workshop' } });
    fireEvent.click(form.getByRole('button', { name: 'Book' }));
    expect(await form.findByRole('alert')).toBeTruthy();
    expect((form.getByLabelText('Note') as HTMLTextAreaElement).value).toBe('For the workshop');
    await expectAsks(dialog);
  });

  it('scrolls under the title while the buttons stay', async () => {
    const { dialog } = await open();
    expectInFoot(dialog, 'Book', 'Cancel');
  });
});

describe('with the times to pick', () => {
  it('shows the day and times in Equipment’s zone at its step, checked again as they change', async () => {
    process.env.TZ = 'America/Los_Angeles';
    const { form, posts } = await open({ editTimes: true });
    const day = form.getByLabelText('Day') as HTMLInputElement;
    const from = form.getByLabelText('From') as HTMLInputElement;
    const to = form.getByLabelText('To') as HTMLInputElement;
    expect([day.value, from.value, to.value]).toEqual(['2027-03-22', '10:00', '11:00']);
    expect([from.step, to.step]).toEqual(['1800', '1800']);
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(posts()[0]?.body).toMatchObject({ start: START, end: END });
    fireEvent.change(to, { target: { value: '12:30' } });
    await waitFor(() => expect(posts()).toHaveLength(2));
    expect(posts()[1]?.body).toMatchObject({ start: START, end: '2027-03-22T11:30:00.000Z' });
    // The end follows the start, keeping the length.
    fireEvent.change(from, { target: { value: '11:00' } });
    expect(to.value).toBe('13:30');
    await waitFor(() => expect(posts()).toHaveLength(3));
    expect(posts()[2]?.body).toMatchObject({ start: '2027-03-22T10:00:00.000Z', end: '2027-03-22T12:30:00.000Z' });
    fireEvent.change(day, { target: { value: '2027-03-23' } });
    await waitFor(() => expect(posts()).toHaveLength(4));
    expect(posts()[3]?.body).toMatchObject({ start: '2027-03-23T10:00:00.000Z', end: '2027-03-23T12:30:00.000Z' });
  });

  it('says once that the day is past the item’s last, and leads there from “Book”, which sends nothing', async () => {
    const { form, sent } = await open({ editTimes: true, item: { ...MICROSCOPE, activeUntil: '2027-03-22' } });
    const day = form.getByLabelText('Day');
    const past = /takes no bookings after/;
    expect(form.queryByText(past)).toBeNull();
    fireEvent.change(day, { target: { value: '2027-03-23' } });
    expect(form.getAllByText(past)).toHaveLength(1);
    await act(async () => fireEvent.click(form.getByRole('button', { name: 'Book' })));
    expect(form.getAllByText(past)).toHaveLength(1);
    expect(document.activeElement?.textContent).toMatch(past);
    fireEvent.change(day, { target: { value: '2027-03-22' } });
    expect(form.queryByText(past)).toBeNull();
    expect(sent()).toHaveLength(0);
    expect(booked).not.toHaveBeenCalled();
  });

  it('takes 00:00 as the end of the day', async () => {
    const { form, posts } = await open({ editTimes: true });
    await waitFor(() => expect(posts()).toHaveLength(1));
    fireEvent.change(form.getByLabelText('To'), { target: { value: '00:00' } });
    await waitFor(() => expect(posts()).toHaveLength(2));
    expect(posts()[1]?.body).toMatchObject({ start: START, end: '2027-03-22T23:00:00.000Z' });
  });

  it('says an end before the start at its field, and checks and sends nothing', async () => {
    const { form, posts, sent } = await open({ editTimes: true });
    await waitFor(() => expect(posts()).toHaveLength(1));
    fireEvent.change(form.getByLabelText('To'), { target: { value: '09:30' } });
    expect(form.getByText('The end must be after the start.')).toBeTruthy();
    expect(form.getByLabelText('To').getAttribute('aria-invalid')).toBe('true');
    await act(async () => fireEvent.click(form.getByRole('button', { name: 'Book' })));
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(sent()).toHaveLength(0);
    expect(posts()).toHaveLength(1);
    expect(booked).not.toHaveBeenCalled();
  });

  it('says a time that is over', async () => {
    const { form } = await open({ editTimes: true });
    fireEvent.change(form.getByLabelText('Day'), { target: { value: '2027-03-14' } });
    expect(form.getByText('This time is over. Pick a later one.')).toBeTruthy();
  });

  it('draws in German', async () => {
    const { form } = await open({ editTimes: true, language: 'de' });
    expect(form.getByLabelText('Tag')).toBeTruthy();
    expect(form.getByLabelText('Von')).toBeTruthy();
    expect(form.getByLabelText('Bis')).toBeTruthy();
  });
});

describe('with a mouse', () => {
  it('takes a day and times typed key by key, one more of it and a person, and books that', async () => {
    mouse();
    const { form, posts, sent } = await open({ held: DESK, item: LAPTOP, amount: 2, editTimes: true });
    const group = (label: string) => form.getByLabelText(label, { selector: '[role="group"]' });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const type = async (field: HTMLElement, keys: string) => {
      await user.click(within(field).getAllByRole('spinbutton')[0] as HTMLElement);
      for (const key of keys) {
        await user.keyboard(key);
        await act(async () => undefined);
      }
    };
    await type(group('Day'), '03252027');
    await type(group('From'), '0130p');
    expect(dayOf(group('To'))).toBe('14:30'); // follows, keeping the length
    await type(group('To'), '0300p');
    fireEvent.click(form.getByRole('button', { name: 'One more' }));
    fireEvent.click(form.getByRole('button', { name: 'One more' }));
    fireEvent.click(form.getByRole('button', { name: 'One fewer' }));
    expect((form.getByLabelText('How many') as HTMLInputElement).value).toBe('3');
    await pickPerson('Carol');
    const wanted = {
      start: '2027-03-25T12:30:00.000Z',
      end: '2027-03-25T14:00:00.000Z',
      resources: [{ resource_id: 'r-laptop', amount: 3 }],
      booked_for: 'u-carol',
    };
    await waitFor(() => expect(posts().at(-1)?.body).toMatchObject(wanted));
    fireEvent.click(form.getByRole('button', { name: 'Book' }));
    await waitFor(() => expect(booked).toHaveBeenCalledTimes(1));
    expect(sent()[0]?.body).toMatchObject(wanted);
  });

  it('asks for no more than there is, and for one at least', async () => {
    const { form } = await open({ item: LAPTOP, amount: 1, left: 2 });
    const button = (name: string) => form.getByRole('button', { name }) as HTMLButtonElement;
    expect([button('One fewer').disabled, button('One more').disabled]).toEqual([true, false]);
    fireEvent.click(button('One more'));
    expect((form.getByLabelText('How many') as HTMLInputElement).value).toBe('2');
    expect([button('One fewer').disabled, button('One more').disabled]).toEqual([false, true]);
  });
});

describe('what the check says', () => {
  it('says it is checking until the first answer, and asks nothing again for a note', async () => {
    let answer: () => void = () => undefined;
    const { form, posts } = await open({
      answer: () =>
        new Promise<Response>((resolve) => {
          answer = () => resolve(json(equipmentBooking(), 201));
        }),
    });
    const status = form.getByRole('status');
    expect(status.textContent).toBe('Checking…');
    await waitFor(() => expect(posts()).toHaveLength(1));
    await act(async () => answer());
    await waitFor(() => expect(status.getAttribute('aria-busy')).toBeNull());
    expect(status.textContent).toBe('It’s free then.');
    // A note changes nothing about what is free.
    fireEvent.change(form.getByLabelText('Note'), { target: { value: 'For the workshop' } });
    expect(status.getAttribute('aria-busy')).toBeNull();
    expect(status.textContent).toBe('It’s free then.');
    await act(async () => new Promise((resolve) => setTimeout(resolve, 500)));
    expect(posts()).toHaveLength(1);
    expect(status.textContent).toBe('It’s free then.');
  });

  it.each([
    [
      'another amount',
      { item: LAPTOP, amount: 1 },
      (form: Opened) => fireEvent.click(form.getByRole('button', { name: 'One more' })),
    ],
    [
      'another time',
      { editTimes: true },
      (form: Opened) => fireEvent.change(form.getByLabelText('To'), { target: { value: '15:30' } }),
    ],
  ])('doesn’t say that %s is free before it has checked it', async (_, how, change) => {
    let answers = 0;
    const { form } = await open({
      ...how,
      answer: () => (++answers > 1 ? new Promise<Response>(() => undefined) : json(equipmentBooking(), 201)),
    });
    const status = form.getByRole('status');
    await waitFor(() => expect(status.textContent).toBe('It’s free then.'));
    change(form);
    // One line for one line: the buttons under it don't move.
    expect(status.textContent).toBe('Checking…');
    await waitFor(() => expect(answers).toBe(2));
    expect(status.textContent).toBe('Checking…');
    // A note typed meanwhile doesn't bring it back either.
    fireEvent.change(form.getByLabelText('Note'), { target: { value: 'For the workshop' } });
    expect(status.textContent).toBe('Checking…');
  });

  it('takes no room, nor the form’s gap before it, while there is nothing to check', async () => {
    const { form } = await open({ editTimes: true });
    const status = form.getByRole('status');
    await waitFor(() => expect(status.textContent).toBe('It’s free then.'));
    expect(getComputedStyle(status).position).not.toBe('absolute');
    fireEvent.change(form.getByLabelText('To'), { target: { value: '09:30' } });
    await waitFor(() => expect(status.childElementCount).toBe(0));
    // Out of the form's grid: an absolutely placed child gets no track, so no gap around it.
    expect(getComputedStyle(status).position).toBe('absolute');
  });
});
