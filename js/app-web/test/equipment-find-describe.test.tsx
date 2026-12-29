/**
 * "Describe it" on Find & book (M10 spec §6.3, §10): a sentence becomes a draft whose time is written into the page's
 * own fields first; the item's own category books it, whatever type the draft carries; Equipment's booking dialog opens
 * filled in only when its own check allows it, else a sentence says why. Nothing is saved before the person confirms.
 */
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { pluginOut, resourceOut } from './admin';
import {
  BORROWER,
  DESK,
  ENGINE_WORDS,
  type EquipmentWorld,
  equipmentBooking,
  equipmentWorld,
  foundItem,
  foundPage,
  HANDS_OVER,
  ITEMS,
  isDryRun,
} from './equipment';
import { csvMessages, type FakeRequest, type Handler, json, productsMessages, refused } from './fake-api';
import { renderApp } from './render';

vi.mock('@open-scheduler/react', () => {
  const view = (name: string) => () => <div data-testid={name} />;
  return { Timeline: view('timeline'), BookingList: view('list'), BookingForm: view('form'), Balances: view('b') };
});
vi.mock('@open-scheduler/react/calendar', () => ({ Calendar: () => <div data-testid="calendar" /> }));

const ZONE = process.env.TZ;
/** A Monday, 10:07 in Berlin. */
const NOW = new Date('2027-03-15T09:07:00Z');
const LABEL = 'Describe what you need';
const PROPOSE = 'POST /api/v1/plugins/ai/bookings/propose';
const ITEM = 'GET /api/v1/plugins/products/equipment/items/{resource_id}';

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

interface DraftIn {
  type?: string;
  resources?: { resource_id: string; amount?: number }[];
  start?: string;
  end?: string;
  description?: string | null;
  rule?: string | null;
}

/** The AI's answer: a draft for Monday next week, 10:00–12:00 in Berlin. */
function proposal(draft: DraftIn = {}) {
  const resources = draft.resources ?? [{ resource_id: 'r-laptop', amount: 2 }];
  return {
    draft: {
      booking_type_id: draft.type ?? 'bt-loan',
      resources,
      start: draft.start ?? '2027-03-22T10:00:00+01:00',
      end: draft.end ?? '2027-03-22T12:00:00+01:00',
      description: draft.description === undefined ? 'For the field trip' : draft.description,
      fields: {},
      tentative: false,
      rule: draft.rule ?? null,
    },
    labels: {
      booking_type: 'Loan items',
      granularity: 'minute',
      resources: Object.fromEntries(
        resources.map(({ resource_id }) => [resource_id, ITEMS.find((item) => item.id === resource_id)?.name ?? '']),
      ),
    },
    check: null,
    question: null,
    choices: [],
    usage: { input_tokens: 0, output_tokens: 0 },
  };
}

function world(
  options: EquipmentWorld & { draft?: DraftIn; books?: boolean; answer?: Handler; resources?: typeof ITEMS } = {},
) {
  const resources = options.resources ?? ITEMS;
  return equipmentWorld({
    ...options,
    more: {
      'GET /api/v1/plugins': PLUGINS,
      'GET /api/v1/plugins/ai/status': () => json({ booking: options.books ?? true, setup: false }),
      [PROPOSE]: () => json(proposal(options.draft)),
      'GET /api/v1/resources/{resource_id}': (request) => {
        const found = resources.find((item) => item.id === request.params.resource_id);
        return found ? json(found) : refused(404, 'not_found');
      },
      'GET /api/v1/plugins/products/equipment/find': () =>
        foundPage([foundItem({ resource_id: 'r-microscope' }), foundItem({ resource_id: 'r-laptop' })]),
      'POST /api/v1/bookings': options.answer ?? (() => json(equipmentBooking(), 201)),
      'GET /api/app/v1/organization/people': () => json({ items: [], next_cursor: null }),
      ...options.more,
    },
  });
}

async function describeIt(
  api: ReturnType<typeof world>,
  text = 'two laptops next monday 10 to 12',
  label = LABEL,
  path = '/o/a/equipment',
) {
  const view = renderApp(path, api);
  fireEvent.change(await screen.findByLabelText(label), { target: { value: text } });
  fireEvent.click(screen.getByRole('button', { name: /^(Go|Los)$/ }));
  const posts = () =>
    api.requests.filter((request: FakeRequest) => request.method === 'POST' && request.path === '/api/v1/bookings');
  const proposed = () => api.requests.filter((request) => request.path === '/api/v1/plugins/ai/bookings/propose');
  await waitFor(() => expect(proposed()).toHaveLength(1));
  return {
    ...view,
    posts,
    checks: () => posts().filter(isDryRun),
    sent: () => posts().filter((request) => !isDryRun(request)),
  };
}

const field = (label: string) => screen.getByLabelText(label) as HTMLInputElement;

/**
 * Waits until the page's own fields show `[start day, start time, end day, end time]` and the address holds `query`:
 * the router moves in a transition, which may come just after the dialog or the sentence.
 */
const shows = (view: { location(): string }, times: string[], query: RegExp = /./) =>
  waitFor(() => {
    expect(['Start day', 'Start time', 'End day', 'End time'].map((label) => field(label).value)).toEqual(times);
    expect(view.location()).toMatch(query);
  });

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW });
  window.localStorage.clear();
});
afterEach(() => {
  process.env.TZ = ZONE;
  vi.useRealTimers();
});

it('is offered only when the organization’s AI books', async () => {
  const view = renderApp('/o/a/equipment', world({ books: false }));
  await screen.findByRole('switch');
  await screen.findAllByRole('listitem');
  expect(screen.queryByLabelText(LABEL)).toBeNull();
  view.unmount();
  renderApp('/o/a/equipment', world());
  const input = (await screen.findByLabelText(LABEL)) as HTMLInputElement;
  expect(input.placeholder).toBe('For example: the microscope next Monday from 10 to 12');
});

describe('a draft for an item that can be booked then', () => {
  it('writes the time into the page and opens the dialog filled in, in Equipment’s zone; nothing is saved', async () => {
    process.env.TZ = 'America/Los_Angeles';
    const app = await describeIt(world());
    const dialog = within(await screen.findByRole('dialog', { name: 'Book Laptop' }));
    // The time is the page's own, in Equipment's zone, so a wrong one is seen and fixed there.
    await shows(app, ['2027-03-22', '10:00', '2027-03-22', '12:00'], /category=rt-loan.*amount=2/);
    expect(screen.getByRole('dialog').textContent).toMatch(/Mar 22, 2027.*10:00.*12:00/);
    expect(dialog.getByText('Loan items')).toBeTruthy();
    expect((dialog.getByLabelText('How many') as HTMLInputElement).value).toBe('2');
    expect((dialog.getByLabelText('Note') as HTMLTextAreaElement).value).toBe('For the field trip');
    expect(app.sent()).toEqual([]);
    expect(app.checks()[0]?.body).toEqual({
      booking_type_id: 'bt-loan',
      start: '2027-03-22T09:00:00.000Z',
      end: '2027-03-22T11:00:00.000Z',
      resources: [{ resource_id: 'r-laptop', amount: 2 }],
      description: 'For the field trip',
    });
    fireEvent.click(dialog.getByRole('button', { name: 'Book' }));
    await screen.findByText(/Booked: Laptop/);
    expect(app.sent()).toHaveLength(1);
    expect(app.sent()[0]?.body).toEqual(app.checks()[0]?.body);
  });

  it('books a Maintenance draft as an ordinary booking of the item, in its own category', async () => {
    const app = await describeIt(
      world({ draft: { type: 'bt-maintenance', resources: [{ resource_id: 'r-microscope' }] } }),
    );
    const dialog = within(await screen.findByRole('dialog', { name: 'Book Microscope' }));
    expect(dialog.getByText('Instruments')).toBeTruthy();
    await shows(app, ['2027-03-22', '10:00', '2027-03-22', '12:00'], /category=rt-instrument/);
    await waitFor(() => expect(app.checks().length).toBeGreaterThan(1));
    expect(app.posts().map((request) => (request.body as { booking_type_id: string }).booking_type_id)).toEqual(
      app.posts().map(() => 'bt-instrument'),
    );
  });

  it('takes the first dates of a repeat, and says so in the dialog', async () => {
    const app = await describeIt(world({ draft: { rule: 'FREQ=WEEKLY;BYDAY=MO;COUNT=3' } }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Book Laptop' }));
    expect(dialog.getByText('It repeats: only the first time was taken. Book the others one at a time.')).toBeTruthy();
    expect(app.checks()[0]?.body).not.toHaveProperty('rule');
    expect(app.checks()[0]?.body).toMatchObject({ start: '2027-03-22T09:00:00.000Z', end: '2027-03-22T11:00:00.000Z' });
  });

  it('takes the first of several items, and says so in the dialog', async () => {
    await describeIt(world({ draft: { resources: [{ resource_id: 'r-laptop' }, { resource_id: 'r-microscope' }] } }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Book Laptop' }));
    expect(dialog.getByText('Only Laptop was taken: book the others one at a time.')).toBeTruthy();
    expect((dialog.getByLabelText('How many') as HTMLInputElement).value).toBe('1');
  });

  it('starts from one when the description names no number, whatever an earlier search left in the address', async () => {
    const app = await describeIt(
      world({ draft: { resources: [{ resource_id: 'r-laptop' }] } }),
      'a laptop next monday 10 to 12',
      LABEL,
      '/o/a/equipment?category=rt-loan&amount=3',
    );
    const dialog = within(await screen.findByRole('dialog', { name: 'Book Laptop' }));
    expect((dialog.getByLabelText('How many') as HTMLInputElement).value).toBe('1');
    expect(app.checks()[0]?.body).toMatchObject({ resources: [{ resource_id: 'r-laptop', amount: 1 }] });
    // The address says what the dialog does: the earlier search's number goes with the description.
    await shows(app, ['2027-03-22', '10:00', '2027-03-22', '12:00'], /category=rt-loan/);
    expect(app.location()).not.toMatch(/amount=/);
  });

  it('opens it for desk staff refused only for their own missing qualification: they book for someone', async () => {
    const notQualified = () =>
      refused(422, 'validation_failed', {
        errors: [{ code: 'products.not_qualified', path: ['body', 'resources', 0], params: {} }],
      });
    await describeIt(
      world({ held: DESK, draft: { resources: [{ resource_id: 'r-microscope' }] }, answer: notQualified }),
    );
    const dialog = within(await screen.findByRole('dialog', { name: 'Book Microscope' }));
    expect(
      await dialog.findByText('You aren’t qualified for it yourself: find the person who will use it.'),
    ).toBeTruthy();
  });

  it('opens nothing for someone who hands items over but may not book for others: nobody could use it', async () => {
    const answer = () =>
      refused(422, 'validation_failed', {
        errors: [{ code: 'products.not_qualified', path: ['body', 'resources', 0], params: {} }],
      });
    await describeIt(world({ held: HANDS_OVER, draft: { resources: [{ resource_id: 'r-microscope' }] }, answer }));
    expect(await screen.findByText('Microscope can’t be booked then:')).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});

describe('a draft that can’t be booked as it is', () => {
  /** The sentences under the field: the status region that holds `headline`. */
  const said = (headline: string) => screen.getByText(headline).closest('[role="status"]') as HTMLElement;

  it('ignores another category’s type, and says why the item’s own refuses: nothing opens', async () => {
    const notQualified = () =>
      refused(422, 'validation_failed', {
        errors: [{ code: 'products.not_qualified', path: ['body', 'resources', 0], params: {} }],
      });
    const app = await describeIt(
      world({
        held: BORROWER,
        draft: { type: 'bt-loan', resources: [{ resource_id: 'r-microscope' }] },
        answer: notQualified,
      }),
    );
    expect(await screen.findByText('Microscope can’t be booked then:')).toBeTruthy();
    expect(said('Microscope can’t be booked then:').textContent).toContain(
      'This needs a qualification that the person doesn’t have. Ask the people who look after the equipment.',
    );
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(app.checks().map((request) => (request.body as { booking_type_id: string }).booking_type_id)).toEqual([
      'bt-instrument',
    ]);
    expect(app.sent()).toEqual([]);
    await shows(app, ['2027-03-22', '10:00', '2027-03-22', '12:00'], /category=rt-instrument/);
  });

  it('says an item is out of service then, not that it is already booked', async () => {
    const app = await describeIt(
      world({
        draft: { resources: [{ resource_id: 'r-microscope' }] },
        answer: () =>
          refused(409, 'booking.conflict', {
            params: { resource_name: 'Microscope', start: '2027-03-22T09:00:00Z', end: '2027-03-22T11:00:00Z' },
          }),
        more: {
          [ITEM]: () =>
            json({
              category_id: 'rt-instrument',
              qualification_required: false,
              qualified: true,
              out_of_service: [
                {
                  booking_id: 'o-1',
                  start: '2027-03-15T08:00:00Z',
                  end: '2037-03-15T08:00:00Z',
                  until_reopened: true,
                  amount: 1,
                  note: null,
                },
              ],
            }),
        },
      }),
    );
    expect(await screen.findByText('Microscope is out of service then.')).toBeTruthy();
    expect(said('Microscope can’t be booked then:').textContent).not.toMatch(/already booked/);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(app.sent()).toEqual([]);
  });

  it('says what an item that is booked then is in the way of', async () => {
    await describeIt(
      world({
        draft: { resources: [{ resource_id: 'r-microscope' }] },
        answer: () =>
          refused(409, 'booking.conflict', {
            params: { resource_name: 'Microscope', start: '2027-03-22T09:00:00Z', end: '2027-03-22T11:00:00Z' },
          }),
        more: {
          [ITEM]: () =>
            json({ category_id: 'rt-instrument', qualification_required: false, qualified: true, out_of_service: [] }),
        },
      }),
    );
    expect(await screen.findByText(/Microscope is already booked/)).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('says a rule’s reason in the plugins’ texts, which the page waits for', async () => {
    const late = new Promise<void>((done) => setTimeout(done, 100));
    await describeIt(
      world({
        answer: () => refused(422, 'products.not_qualified', { detail: 'the server’s English sentence' }),
        more: { 'GET /api/v1/plugins': () => late.then(PLUGINS) },
      }),
    );
    expect(await screen.findByText(/This needs a qualification/)).toBeTruthy();
    expect(screen.queryByText('the server’s English sentence')).toBeNull();
  });

  it('says a time that is over, beside the field too, and checks nothing', async () => {
    const app = await describeIt(
      world({ draft: { start: '2027-03-15T08:00:00+01:00', end: '2027-03-15T09:00:00+01:00' } }),
    );
    expect(await screen.findByText('Laptop can’t be booked then:')).toBeTruthy();
    expect(within(said('Laptop can’t be booked then:')).getByText('This time is over. Pick a later one.')).toBeTruthy();
    await shows(app, ['2027-03-15', '08:00', '2027-03-15', '09:00']);
    expect(field('Start time').getAttribute('aria-invalid')).toBe('true');
    expect(app.posts()).toEqual([]);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('says an item that is no longer offered then', async () => {
    const retired = ITEMS.map((item) => (item.id === 'r-laptop' ? { ...item, active_until: '2027-03-20' } : item));
    const app = await describeIt(world({ resources: retired }));
    expect(await screen.findByText('Laptop can’t be booked then:')).toBeTruthy();
    expect(said('Laptop can’t be booked then:').textContent).toMatch(/No longer offered since Mar 21, 2027/);
    expect(app.posts()).toEqual([]);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('asks which item when the draft names none, with its time filled in', async () => {
    const app = await describeIt(world({ draft: { resources: [] } }));
    expect(
      await screen.findByText('Which item? Your time is filled in: name the item, or book one from the list.'),
    ).toBeTruthy();
    await shows(app, ['2027-03-22', '10:00', '2027-03-22', '12:00']);
    expect(app.posts()).toEqual([]);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('says “This item” when the item can’t be read and the draft has no name for it', async () => {
    const app = await describeIt(world({ draft: { resources: [{ resource_id: 'r-gone' }] } }));
    expect(await screen.findByText('This item can’t be booked then:')).toBeTruthy();
    expect(screen.queryByText(/^\s*can’t be booked then:/)).toBeNull();
    expect(app.posts()).toEqual([]);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('says an item of a category that can’t be booked here', async () => {
    const other = resourceOut({ id: 'r-person', name: 'Bob', resource_type_id: 'type-person' });
    const app = await describeIt(
      world({ draft: { resources: [{ resource_id: 'r-person' }] }, resources: [...ITEMS, other] }),
    );
    expect(await screen.findByText('Bob can’t be booked then:')).toBeTruthy();
    expect(said('Bob can’t be booked then:').textContent).toContain('This item’s category can’t be booked here.');
    expect(app.posts()).toEqual([]);
  });

  /** The AI plugin's answer when the model named an item that isn't among those the person can book. */
  const unknownItem = (text: string) => () =>
    refused(422, 'ai.booking_unclear', { params: { reason: 'unknown_id', text } });

  it('says Equipment’s own sentence for an item the person can’t book, not the plugin’s about types', async () => {
    const generic = 'The AI’s answer named something you can’t book here; say which type and what to book, as listed.';
    const app = await describeIt(world({ more: { [PROPOSE]: unknownItem(generic) } }), 'the laser cutter at 10');
    expect((await screen.findByRole('alert')).textContent).toBe(
      'Nothing you can book matches that: it may need a qualification you don’t have, or it isn’t in the catalogue.',
    );
    expect(screen.queryByText(generic)).toBeNull();
    expect(screen.getByRole('main').textContent).not.toMatch(ENGINE_WORDS);
    expect(app.posts()).toEqual([]);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('says it in German', async () => {
    await describeIt(
      world({ language: 'de', more: { [PROPOSE]: unknownItem('Die KI-Antwort nannte etwas, …') } }),
      'den Laserschneider um 10',
      'Beschreiben Sie, was Sie brauchen',
    );
    expect((await screen.findByRole('alert')).textContent).toBe(
      'Nichts, was Sie buchen können, passt dazu: Vielleicht braucht es eine Einweisung, die Sie nicht haben, ' +
        'oder es steht nicht im Katalog.',
    );
  });

  it('keeps the plugin’s sentence for another reason, such as a time it couldn’t tell', async () => {
    const text = 'The AI couldn’t tell when; give the dates, for example 23 December to 2 January.';
    const time = () => refused(422, 'ai.booking_unclear', { params: { reason: 'time', text } });
    await describeIt(world({ more: { [PROPOSE]: time } }), 'the microscope sometime');
    expect((await screen.findByRole('alert')).textContent).toBe(text);
  });

  it('speaks German', async () => {
    const api = world({ language: 'de', draft: { resources: [] } });
    await describeIt(api, 'morgen von 10 bis 12', 'Beschreiben Sie, was Sie brauchen');
    expect(
      await screen.findByText(
        'Welcher Gegenstand? Ihre Zeit ist eingetragen: Nennen Sie den Gegenstand oder buchen Sie einen aus der Liste.',
      ),
    ).toBeTruthy();
    expect(screen.getByRole('main').textContent).not.toMatch(ENGINE_WORDS);
  });

  it('says “Dieser Gegenstand” in German when the item can’t be read and the draft has no name for it', async () => {
    await describeIt(
      world({ language: 'de', draft: { resources: [{ resource_id: 'r-gone' }] } }),
      'das Ding morgen von 10 bis 12',
      'Beschreiben Sie, was Sie brauchen',
    );
    expect(await screen.findByText('Dieser Gegenstand kann dann nicht gebucht werden:')).toBeTruthy();
    expect(screen.getByRole('main').textContent).not.toMatch(ENGINE_WORDS);
  });

  it('speaks German when it can’t be booked', async () => {
    await describeIt(
      world({ language: 'de', draft: { start: '2027-03-15T08:00:00+01:00', end: '2027-03-15T09:00:00+01:00' } }),
      'Laptop heute um 8',
      'Beschreiben Sie, was Sie brauchen',
    );
    expect(await screen.findByText('Laptop kann dann nicht gebucht werden:')).toBeTruthy();
    expect(
      within(said('Laptop kann dann nicht gebucht werden:')).getByText(
        'Diese Zeit ist vorbei. Wählen Sie eine spätere.',
      ),
    ).toBeTruthy();
    expect(screen.getByRole('main').textContent).not.toMatch(ENGINE_WORDS);
  });
});
