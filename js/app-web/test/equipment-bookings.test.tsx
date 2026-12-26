/**
 * Equipment's My bookings (M10 spec §6.3): the person's own loans and bookings of its categories, the loans out first
 * with when they are due back, then what comes with its status and Cancel, then their qualifications; and on the
 * approvals, a request whose item is out of service in its time (D2 decision 5).
 */
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { pluginOut } from './admin';
import { booking, page } from './bookings';
import { BOOKING_TYPES, DESK, ENGINE_WORDS, EQUIPMENT_WORKSPACE, equipmentWorld, ITEMS } from './equipment';
import { type FakeRequest, json, productsMessages, refused } from './fake-api';
import { renderApp } from './render';

vi.mock('@open-scheduler/react', () => {
  const view = (name: string) => () => <div data-testid={name} />;
  return { Timeline: view('timeline'), BookingList: view('list'), BookingForm: view('form'), Balances: view('b') };
});
vi.mock('@open-scheduler/react/calendar', () => ({ Calendar: () => <div data-testid="calendar" /> }));

const NOW = new Date('2027-01-11T12:00:00Z'); // a Monday, 13:00 in Berlin
const ZONE = process.env.TZ;

beforeEach(() => {
  window.localStorage.clear();
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  process.env.TZ = 'Asia/Tokyo'; // the browser's zone never shows through
});

afterEach(() => {
  vi.useRealTimers();
  process.env.TZ = ZONE;
  vi.restoreAllMocks();
});

function equipmentBooking(id: string, overrides: Record<string, unknown> = {}) {
  return booking({
    id,
    workspace_id: EQUIPMENT_WORKSPACE,
    booking_type_id: 'bt-loan',
    resources: [{ resource_id: 'r-laptop', amount: 1 }],
    fields: {},
    created_by: 'u-alice',
    booked_for: 'u-alice',
    status: 'confirmed',
    start: '2027-01-20T08:00:00Z',
    end: '2027-01-20T16:00:00Z',
    handover: 'staff',
    checked_out_at: null,
    returned_at: null,
    overdue: false,
    ...overrides,
  });
}

interface Answers {
  window?: ReturnType<typeof equipmentBooking>[];
  overdue?: ReturnType<typeof equipmentBooking>[];
  allowed?: Record<string, string[]>;
  qualifications?: () => Response;
  more?: Parameters<typeof equipmentWorld>[0];
}

function world(answers: Answers = {}) {
  return equipmentWorld({
    ...answers.more,
    more: {
      'GET /api/v1/bookings': (request) => {
        const items = request.query.get('overdue') === 'true' ? (answers.overdue ?? []) : (answers.window ?? []);
        const allowed = Object.fromEntries(
          items.map((item) => [item.id, answers.allowed?.[item.id as string] ?? ['view']]),
        );
        return json(page(items, null, { allowed, users: [] }));
      },
      'GET /api/v1/plugins/products/equipment/qualifications/mine':
        answers.qualifications ?? (() => json({ items: [] })),
      ...answers.more?.more,
    },
  });
}

const rowsOf = (section: HTMLElement) =>
  within(section)
    .getAllByRole('listitem')
    .map((row) => row.textContent ?? '');

async function sectionNamed(name: string): Promise<HTMLElement> {
  const heading = await screen.findByRole('heading', { level: 2, name });
  const section = heading.closest('section');
  if (!section) throw new Error(`no section ${name}`);
  return section;
}

describe('My bookings', () => {
  it('reads the person’s own in Equipment, from today, and the loans out past their end', async () => {
    const fake = world({ window: [equipmentBooking('b-1')] });
    renderApp('/o/a/equipment/bookings', fake);
    await sectionNamed('Coming up');
    const reads = fake.requests.filter((request) => request.path === '/api/v1/bookings');
    const windowed = reads.find((request) => request.query.get('overdue') !== 'true');
    const overdue = reads.find((request) => request.query.get('overdue') === 'true');
    expect(windowed?.query.get('mine')).toBe('true');
    expect(windowed?.query.get('workspace_id')).toBe(EQUIPMENT_WORKSPACE);
    expect(windowed?.query.get('from')).toBe('2027-01-10T23:00:00.000Z'); // midnight in Berlin
    expect(overdue?.query.get('mine')).toBe('true');
    expect(overdue?.query.get('workspace_id')).toBe(EQUIPMENT_WORKSPACE);
    expect(overdue?.query.has('from')).toBe(false);
  });

  it('lists only bookings of a category that are for the person', async () => {
    renderApp(
      '/o/a/equipment/bookings',
      world({
        window: [
          equipmentBooking('b-mine', { start: '2027-01-21T08:00:00Z', end: '2027-01-21T16:00:00Z' }),
          equipmentBooking('b-for-bob', { booked_for: 'u-bob', resources: [{ resource_id: 'r-ada', amount: 1 }] }),
          equipmentBooking('b-by-desk', {
            created_by: 'u-desk',
            booking_type_id: 'bt-instrument',
            resources: [{ resource_id: 'r-microscope', amount: 1 }],
          }),
          equipmentBooking('b-maintenance', { booking_type_id: 'bt-maintenance', booked_for: null }),
          equipmentBooking('b-elsewhere', { booking_type_id: 't-other' }),
          equipmentBooking('b-made', { booked_for: null, booking_type_id: 'bt-room' }),
        ],
      }),
    );
    const coming = await sectionNamed('Coming up');
    await waitFor(() => expect(rowsOf(coming)).toHaveLength(3));
    const [first, second, third] = rowsOf(coming);
    expect(first).toContain('Microscope'); // Jan 20, for Alice by the desk
    expect(second).toContain('Laptop'); // Jan 20, made by Alice for nobody
    expect(third).toContain('Laptop'); // Jan 21
    expect(third).toContain('Jan 21, 2027, 9:00');
    expect(screen.queryByText(/Room Ada/)).toBeNull();
  });

  it('shows the loans out first, with when they are due back, in Equipment’s zone', async () => {
    renderApp(
      '/o/a/equipment/bookings',
      world({
        window: [
          equipmentBooking('b-out', {
            start: '2027-01-11T08:00:00Z',
            end: '2027-01-12T16:00:00Z',
            checked_out_at: '2027-01-11T08:05:00Z',
          }),
          equipmentBooking('b-back', {
            start: '2027-01-11T07:00:00Z',
            end: '2027-01-11T09:00:00Z',
            checked_out_at: '2027-01-11T07:00:00Z',
            returned_at: '2027-01-11T08:30:00Z',
          }),
        ],
        overdue: [
          equipmentBooking('b-late', {
            booking_type_id: 'bt-instrument',
            resources: [{ resource_id: 'r-microscope', amount: 1 }],
            start: '2027-01-04T08:00:00Z',
            end: '2027-01-08T16:00:00Z',
            checked_out_at: '2027-01-04T08:00:00Z',
            overdue: true,
          }),
        ],
      }),
    );
    const out = await sectionNamed('On loan');
    await waitFor(() => expect(rowsOf(out)).toHaveLength(2));
    const [late, due] = rowsOf(out);
    expect(late).toContain('Microscope');
    expect(late).toContain('Overdue since Jan 8, 2027, 5:00 PM');
    expect(due).toContain('Laptop');
    expect(due).toContain('Due back Jan 12, 2027, 5:00 PM');
    // Where it belongs, as the catalogue has it: that is where it goes back.
    expect(due).toContain('Kept at Main');
    expect(late).toContain('Kept at Main › Lab');
    // The overdue one stands out: filled in the colour of an error, the other is a quiet line.
    const chip = (words: RegExp) => within(out).getByText(words).closest('.MuiChip-root')?.className ?? '';
    expect(chip(/^Overdue since/)).toMatch(/MuiChip-filled.*MuiChip-colorError|MuiChip-colorError.*MuiChip-filled/);
    expect(chip(/^Due back/)).not.toContain('colorError');
    expect(within(out).queryByRole('button', { name: 'Cancel booking' })).toBeNull();
    const headings = screen.getAllByRole('heading', { level: 2 }).map((heading) => heading.textContent);
    expect(headings.indexOf('On loan')).toBeLessThan(headings.indexOf('Coming up'));
    // A loan given back isn't out, nor still to come.
    expect(screen.getByText('You have no bookings coming up.')).toBeTruthy();
  });

  it('cancels what comes where the server allows it, and says a refusal', async () => {
    const cancelled: FakeRequest[] = [];
    let refuse = true;
    renderApp(
      '/o/a/equipment/bookings',
      world({
        window: [equipmentBooking('b-1', { status: 'requested', booking_type_id: 'bt-instrument' })],
        allowed: { 'b-1': ['view', 'cancel'] },
        more: {
          more: {
            'POST /api/v1/bookings/{booking_id}/cancel': (request) => {
              cancelled.push(request);
              if (refuse) {
                refuse = false;
                return refused(409, 'booking.state_conflict');
              }
              return json(equipmentBooking('b-1', { status: 'cancelled', version: 4 }));
            },
          },
        },
      }),
    );
    const coming = await sectionNamed('Coming up');
    await waitFor(() => expect(within(coming).getByText('Requested')).toBeTruthy());
    const cancel = async () => {
      fireEvent.click(within(coming).getByRole('button', { name: 'Cancel booking' }));
      fireEvent.click(await within(coming).findByRole('button', { name: 'Yes, cancel it' }));
    };
    await cancel();
    expect(await within(coming).findByRole('alert')).toBeTruthy();
    await cancel();
    expect(await within(coming).findByText('Cancelled')).toBeTruthy();
    expect(cancelled.map((request) => request.params.booking_id)).toEqual(['b-1', 'b-1']);
  });

  it('changes what comes in Equipment’s form where the server allows it, and shows it anew', async () => {
    const stored = equipmentBooking('b-1', { version: 3 });
    let now = stored;
    const patched: FakeRequest[] = [];
    renderApp(
      '/o/a/equipment/bookings',
      world({
        allowed: { 'b-1': ['view', 'update', 'cancel'] },
        more: {
          more: {
            'GET /api/v1/bookings': (request) =>
              json(
                page(request.query.get('overdue') === 'true' ? [] : [now], null, {
                  allowed: { 'b-1': ['view', 'update', 'cancel'] },
                  users: [],
                }),
              ),
            'GET /api/v1/resources/{resource_id}': () => json(ITEMS[1]),
            'PATCH /api/v1/bookings/{booking_id}': (request) => {
              const answer = { ...now, ...(request.body as object), status: 'requested', version: 4 };
              if (request.query.get('dry_run') !== 'true') {
                patched.push(request);
                now = answer as typeof now;
              }
              return json(answer);
            },
          },
        },
      }),
    );
    const coming = await sectionNamed('Coming up');
    const change = await within(coming).findByRole('button', { name: 'Change' });
    const cancel = within(coming).getByRole('button', { name: 'Cancel booking' });
    expect(change.compareDocumentPosition(cancel) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    fireEvent.click(change);
    const form = within(await screen.findByRole('dialog', { name: 'Change booking' }));
    fireEvent.change(form.getByLabelText('End day'), { target: { value: '2027-01-21' } });
    fireEvent.click(form.getByRole('button', { name: 'Save changes' }));
    expect(await screen.findByText(/^Changed\. It waits for approval again\./)).toBeTruthy();
    expect(patched.map((request) => request.body)).toEqual([{ end: '2027-01-21T16:00:00.000Z' }]);
    await waitFor(() => expect(within(coming).getByText('Requested')).toBeTruthy());
    expect(rowsOf(coming)[0]).toMatch(/Jan 21, 2027, 5:00\sPM/); // a narrow space in some versions of Node
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('changes when a loan that is out is due back, and nothing else of it', async () => {
    const loan = equipmentBooking('b-out', {
      start: '2027-01-11T08:00:00Z',
      end: '2027-01-12T16:00:00Z',
      checked_out_at: '2027-01-11T08:05:00Z',
      version: 3,
    });
    let now = loan;
    const patched: FakeRequest[] = [];
    const allowed = { 'b-out': ['view', 'update'] };
    renderApp(
      '/o/a/equipment/bookings',
      world({
        more: {
          more: {
            'GET /api/v1/bookings': (request) =>
              json(page(request.query.get('overdue') === 'true' ? [] : [now], null, { allowed, users: [] })),
            'GET /api/v1/resources/{resource_id}': () => json(ITEMS[1]),
            'PATCH /api/v1/bookings/{booking_id}': (request) => {
              const answer = { ...now, ...(request.body as object), version: 4 };
              if (request.query.get('dry_run') !== 'true') {
                patched.push(request);
                now = answer as typeof now;
              }
              return json(answer);
            },
          },
        },
      }),
    );
    const out = await sectionNamed('On loan');
    fireEvent.click(await within(out).findByRole('button', { name: 'Change' }));
    const form = within(await screen.findByRole('dialog', { name: 'Change booking' }));
    expect(form.queryByLabelText('Start day')).toBeNull();
    fireEvent.change(form.getByLabelText('End day'), { target: { value: '2027-01-14' } });
    fireEvent.click(form.getByRole('button', { name: 'Save changes' }));
    expect(await screen.findByText(/^Changed\./)).toBeTruthy();
    expect(patched.map((request) => request.body)).toEqual([{ end: '2027-01-14T16:00:00.000Z' }]);
    await waitFor(() => expect(rowsOf(out)[0]).toContain('Due back Jan 14, 2027, 5:00 PM'));
    expect(within(out).queryByRole('button', { name: 'Cancel booking' })).toBeNull();
  });

  it('offers no change of what the form can’t show, or the server doesn’t allow', async () => {
    renderApp(
      '/o/a/equipment/bookings',
      world({
        window: [
          equipmentBooking('b-1'),
          equipmentBooking('b-2', { series_id: 's-1' }),
          equipmentBooking('b-3', {
            resources: [
              { resource_id: 'r-laptop', amount: 1 },
              { resource_id: 'r-microscope', amount: 1 },
            ],
          }),
        ],
        allowed: { 'b-1': ['view', 'cancel'], 'b-2': ['view', 'update'], 'b-3': ['view', 'update'] },
      }),
    );
    const coming = await sectionNamed('Coming up');
    await waitFor(() => expect(rowsOf(coming)).toHaveLength(3));
    expect(screen.queryByRole('button', { name: 'Change' })).toBeNull();
  });

  it('says when a booking changed meanwhile, and reads the list again', async () => {
    const fake = world({
      window: [equipmentBooking('b-1')],
      allowed: { 'b-1': ['view', 'update'] },
      more: {
        more: {
          'GET /api/v1/resources/{resource_id}': () => json(ITEMS[1]),
          'PATCH /api/v1/bookings/{booking_id}': () => refused(412, 'booking.stale'),
        },
      },
    });
    renderApp('/o/a/equipment/bookings', fake);
    fireEvent.click(await screen.findByRole('button', { name: 'Change' }));
    const form = within(await screen.findByRole('dialog', { name: 'Change booking' }));
    fireEvent.change(form.getByLabelText('Note'), { target: { value: 'For the workshop' } });
    const reads = () => fake.requests.filter((request) => request.path === '/api/v1/bookings').length;
    const before = reads();
    fireEvent.click(form.getByRole('button', { name: 'Save changes' }));
    expect(await screen.findByText(/changed meanwhile/)).toBeTruthy();
    await waitFor(() => expect(reads()).toBeGreaterThan(before));
  });

  it('lists the person’s qualifications with their last day, when they have any', async () => {
    const app = renderApp(
      '/o/a/equipment/bookings',
      world({
        qualifications: () =>
          json({
            items: [
              {
                id: 'q-1',
                user_id: 'u-alice',
                target_kind: 'item',
                target_id: 'r-microscope',
                valid_until: '2027-06-30',
              },
              { id: 'q-2', user_id: 'u-alice', target_kind: 'category', target_id: 'rt-loan', valid_until: null },
            ],
          }),
      }),
    );
    const held = await sectionNamed('Your qualifications');
    await waitFor(() => expect(rowsOf(held)).toHaveLength(2));
    const [microscope, loans] = rowsOf(held);
    expect(microscope).toContain('Microscope');
    expect(microscope).toContain('Until Jun 30, 2027');
    expect(loans).toContain('Loan items');
    expect(loans).toContain('No end date');
    app.unmount();
    renderApp('/o/a/equipment/bookings', world());
    await sectionNamed('Coming up');
    expect(screen.queryByRole('heading', { name: 'Your qualifications' })).toBeNull();
  });

  it('says when there is nothing, and never in the engine’s words', async () => {
    renderApp('/o/a/equipment/bookings', world());
    expect(await screen.findByText('You have no bookings coming up.')).toBeTruthy();
    // The next step: to Find & book.
    const main = within(screen.getByRole('main'));
    expect(main.getByRole('link', { name: 'Find & book' }).getAttribute('href')).toBe('/o/a/equipment');
    expect(screen.queryByRole('heading', { name: 'On loan' })).toBeNull();
    expect(ENGINE_WORDS.test(document.body.textContent ?? '')).toBe(false);
  });

  it('draws in German', async () => {
    renderApp(
      '/o/a/equipment/bookings',
      world({
        window: [equipmentBooking('b-out', { end: '2027-01-12T16:00:00Z', checked_out_at: '2027-01-11T08:05:00Z' })],
        more: { language: 'de' },
      }),
    );
    const out = await sectionNamed('Ausgeliehen');
    await waitFor(() => expect(rowsOf(out)[0]).toContain('Rückgabe bis'));
    expect(ENGINE_WORDS.test(document.body.textContent ?? '')).toBe(false);
  });
});

describe('My bookings’ Subscribe', () => {
  const PATH = `/v1/plugins/ics/f/${'B'.repeat(43)}.ics`;
  const FEEDS = 'POST /api/v1/plugins/ics/feeds';
  const plugins = () =>
    json([
      pluginOut('ics', { builtin: true }),
      pluginOut('open-scheduler-products', { builtin: true, routes: true, messages: productsMessages() }),
    ]);

  /** The page with the feeds' plugin on: `answer` makes the feed, `sent` is what it was asked for. */
  function subscribing(answer: () => Response, options: { language?: 'de'; held?: string[] } = {}) {
    const sent: unknown[] = [];
    const make = (request: FakeRequest) => {
      sent.push(request.body);
      return answer();
    };
    const more = { 'GET /api/v1/plugins': plugins, [FEEDS]: make };
    renderApp('/o/a/equipment/bookings', world({ more: { ...options, more } }));
    return sent;
  }
  /** The dialog, and its checkboxes' names in order. */
  async function asked(button = 'Subscribe') {
    fireEvent.click(await screen.findByRole('button', { name: button }));
    const dialog = within(await screen.findByRole('dialog'));
    return { dialog, boxes: dialog.getAllByRole('checkbox').map((box) => box.closest('label')?.textContent) };
  }
  // The server's own idea of its address: behind a proxy, not the one the person reaches it at.
  const made = () => json({ id: 'f-1', name: 'My bookings', url: `http://inner:8000${PATH}`, path: PATH }, 201);

  it('makes a feed of the person’s own bookings in Equipment, and shows its address once', async () => {
    const sent = subscribing(made);
    fireEvent.click(await screen.findByRole('button', { name: 'Subscribe' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Subscribe in a calendar app' }));
    expect(dialog.getByText(/^Calendar apps can show your own bookings, whoever entered them, through/)).toBeTruthy();
    const name = dialog.getByRole('textbox', { name: 'Name' }) as HTMLInputElement;
    expect(name.value).toBe('My bookings');
    fireEvent.change(name, { target: { value: ' Lab loans ' } });
    // Its owner sees nothing there they don't know already.
    expect((dialog.getByRole('checkbox', { name: 'Show details' }) as HTMLInputElement).checked).toBe(true);
    fireEvent.click(dialog.getByRole('button', { name: 'Create' }));

    const shown = within(await screen.findByRole('dialog', { name: 'Your calendar address' }));
    const address = `${window.location.origin}/api${PATH}`;
    expect((shown.getByRole('textbox', { name: 'Calendar address' }) as HTMLInputElement).value).toBe(address);
    expect(shown.getByText(/shown only once/)).toBeTruthy();
    // Where the address goes, in each app's own words.
    expect(
      shown.getByText(
        'In Google Calendar: Other calendars → + → From URL. In Outlook: Add calendar → Subscribe from web. In Apple Calendar: File → New Calendar Subscription.',
      ),
    ).toBeTruthy();
    expect(shown.getByRole('link', { name: 'Open in a calendar app' }).getAttribute('href')).toBe(
      address.replace(/^http/, 'webcal'),
    );
    expect(sent).toEqual([
      {
        name: 'Lab loans',
        workspace_ids: [EQUIPMENT_WORKSPACE],
        mine: true,
        for_me: true,
        details: true,
        locale: 'en',
      },
    ]);
    fireEvent.click(shown.getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('asks who can’t book for others nothing about others', async () => {
    subscribing(made);
    expect((await asked()).boxes).toEqual(['Show details']);
  });

  it('leaves out what the desk entered for others, unless they are asked for', async () => {
    const entered = 'Also bookings I entered for others';
    const sent = subscribing(made, { held: DESK });
    const first = await asked();
    expect(first.boxes).toEqual([entered, 'Show details']);
    expect((first.dialog.getByRole('checkbox', { name: entered }) as HTMLInputElement).checked).toBe(false);
    fireEvent.click(first.dialog.getByRole('button', { name: 'Create' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    const second = await asked();
    fireEvent.click(second.dialog.getByRole('checkbox', { name: entered }));
    fireEvent.click(second.dialog.getByRole('button', { name: 'Create' }));
    await waitFor(() =>
      expect(sent).toMatchObject([
        { mine: true, for_me: true, details: true },
        { mine: true, for_me: false, details: false },
      ]),
    );
  });

  it('keeps what was chosen for the details, whatever else the feed holds', async () => {
    const sent = subscribing(made, { held: DESK });
    const { dialog } = await asked();
    const box = (name: string) => dialog.getByRole('checkbox', { name }) as HTMLInputElement;
    const entered = 'Also bookings I entered for others';
    fireEvent.click(box(entered));
    // With other people's bookings in it, showing them is a choice to make.
    expect(box('Show details').checked).toBe(false);
    fireEvent.click(box('Show details'));
    fireEvent.click(box(entered));
    fireEvent.click(box(entered));
    expect(box('Show details').checked).toBe(true);
    fireEvent.click(dialog.getByRole('button', { name: 'Create' }));
    await waitFor(() => expect(sent).toMatchObject([{ for_me: false, details: true }]));
  });

  it('says a refusal in the dialog, with what was typed still there', async () => {
    subscribing(() => refused(403, 'forbidden'));
    fireEvent.click(await screen.findByRole('button', { name: 'Subscribe' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Subscribe in a calendar app' }));
    fireEvent.change(dialog.getByRole('textbox', { name: 'Name' }), { target: { value: 'Lab loans' } });
    fireEvent.click(dialog.getByRole('button', { name: 'Create' }));
    expect(await dialog.findByRole('alert')).toBeTruthy();
    expect((dialog.getByRole('textbox', { name: 'Name' }) as HTMLInputElement).value).toBe('Lab loans');
  });

  it('is in German for whoever reads German, and so is the feed', async () => {
    const sent = subscribing(made, { language: 'de', held: DESK });
    const { dialog, boxes } = await asked('Abonnieren');
    expect(
      dialog.getByText(/^Kalender-Apps können Ihre eigenen Buchungen, egal wer sie eingetragen hat,/),
    ).toBeTruthy();
    expect(boxes).toEqual(['Auch Buchungen, die ich für andere eingetragen habe', 'Details zeigen']);
    fireEvent.click(dialog.getByRole('button', { name: 'Anlegen' }));
    expect(
      await screen.findByText(
        'In Google Kalender: „Weitere Kalender“ → + → „Per URL“. In Outlook: „Kalender hinzufügen“ → „Aus dem Internet abonnieren“. In Apple Kalender: „Ablage“ → „Neues Kalenderabonnement“.',
      ),
    ).toBeTruthy();
    await waitFor(() => expect(sent).toMatchObject([{ mine: true, for_me: true, details: true, locale: 'de' }]));
  });

  it('isn’t there without the feeds’ plugin', async () => {
    renderApp('/o/a/equipment/bookings', world());
    await sectionNamed('Coming up');
    expect(screen.queryByRole('button', { name: 'Subscribe' })).toBeNull();
  });
});

describe('the approvals', () => {
  const requests = [
    equipmentBooking('b-broken', { status: 'requested', booking_type_id: 'bt-instrument', booked_for: 'u-bob' }),
    equipmentBooking('b-fine', { status: 'requested', booking_type_id: 'bt-instrument', booked_for: 'u-bob' }),
    booking({ id: 'b-leave', workspace_id: 'w-1', start: '2027-02-01T08:00:00Z', end: '2027-02-01T16:00:00Z' }),
  ];

  function approvals(answer: () => Response, seen: FakeRequest[], more: Record<string, unknown> = {}) {
    return world({
      more: {
        held: ['workspace.view', 'booking.approve'],
        more: {
          'GET /api/v1/series': () => json(page([])),
          'GET /api/v1/booking-types': () => json(page(BOOKING_TYPES)),
          'GET /api/v1/bookings': () =>
            json(page(requests, null, { users: [{ id: 'u-bob', display_name: 'Bob' }], allowed: {} })),
          'GET /api/v1/plugins/products/equipment/out-of-service': (request) => {
            seen.push(request);
            return answer();
          },
          ...more,
        },
      },
    });
  }

  const decisions = () => screen.getAllByRole('listitem').filter((item) => item.classList.contains('decision'));

  it('say when an item of a request is out of service in its time, asking about Equipment’s only', async () => {
    const seen: FakeRequest[] = [];
    renderApp(
      '/o/a/approvals',
      approvals(() => json({ booking_ids: ['b-broken'] }), seen),
    );
    await waitFor(() => expect(decisions()).toHaveLength(3));
    await waitFor(() => expect(decisions()[0]?.textContent).toContain('The item is out of service during this time.'));
    expect(decisions()[1]?.textContent).not.toContain('out of service');
    expect(seen).toHaveLength(1);
    expect(seen[0]?.query.getAll('booking_id')).toEqual(['b-broken', 'b-fine']);
  });

  it('still list the requests when the question fails', async () => {
    const seen: FakeRequest[] = [];
    renderApp(
      '/o/a/approvals',
      approvals(() => refused(500, 'internal'), seen),
    );
    await waitFor(() => expect(decisions()).toHaveLength(3));
    await waitFor(() => expect(seen).toHaveLength(1));
    expect(screen.queryByText(/out of service/)).toBeNull();
  });

  it('ask nothing without Equipment', async () => {
    const seen: FakeRequest[] = [];
    renderApp(
      '/o/a/approvals',
      approvals(() => json({ booking_ids: ['b-broken'] }), seen, { 'GET /api/app/v1/products': () => json([]) }),
    );
    await waitFor(() => expect(decisions()).toHaveLength(3));
    expect(seen).toHaveLength(0);
  });
});
