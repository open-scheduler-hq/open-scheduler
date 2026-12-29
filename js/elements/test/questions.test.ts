// @vitest-environment happy-dom
/**
 * What a view asks before a booking is moved or deleted (M10 spec §6.3): whose, of what, when, and who hears of it; and
 * before that the page, which may refuse a move (`os-move-booking`).
 */
import {
  type Booking,
  createApiClient,
  createRegistry,
  type Timeline,
  TimelineController,
  type User,
} from '@open-scheduler/core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { askDelete, askMove, mayMove, type QuestionsHost } from '../src/views/questions';
import { type PluginsHost, ViewPlugins } from '../src/views/view-plugins';

const CREW = ['p0', 'p1', 'p2', 'p3'];
const RESOURCES = [
  { id: 'ada', name: 'Ada', user_id: null },
  { id: 'turing', name: 'Turing', user_id: null },
  { id: 'eve', name: 'Eve Holt', user_id: 'u-eve' },
  ...CREW.map((id) => ({ id, name: id, user_id: `u-${id}` })),
];
const PEOPLE: User[] = [
  { id: 'u-desk', display_name: 'Dana Desk' },
  { id: 'u-alice', display_name: 'Alice Liddell' },
  { id: 'u-bob', display_name: 'Bob Stone' },
];

function booking(more: Partial<Booking> = {}): Booking {
  return {
    id: 'b1',
    workspace_id: 'w1',
    booking_type_id: 'meeting',
    start: '2026-12-14T09:00:00Z',
    end: '2026-12-14T11:00:00Z',
    resources: [{ resource_id: 'ada', amount: 1 }],
    fields: {},
    description: null,
    metadata: {},
    status: 'confirmed',
    created_by: 'u-desk',
    booked_for: 'u-alice',
    version: 1,
    series_id: null,
    ...more,
  } as Booking;
}

describe('the question before a booking is moved or deleted', () => {
  let root: ShadowRoot;

  beforeEach(() => {
    const element = document.createElement('div');
    document.body.append(element);
    root = element.attachShadow({ mode: 'open' });
  });

  afterEach(() => {
    document.body.replaceChildren();
  });

  /** A view of the workspace in Berlin, looked at by the desk; `notices`: whether the server tells people. */
  async function view(
    shown: Booking,
    options: { locale?: string; users?: User[]; notices?: boolean; day?: boolean } = {},
  ) {
    const { locale = 'en', users = PEOPLE, notices = true, day = false } = options;
    const read = {
      workspace: { id: 'w1', name: 'Rooms', time_zone: 'Europe/Berlin' },
      user: PEOPLE[0],
      nodes: RESOURCES.map(({ id }, position) => ({ id: `n-${id}`, parent_id: null, position, resource_id: id })),
      resources: RESOURCES.map((resource) => ({ ...resource, resource_type_id: 'room', capacity: 1, fields: {} })),
      resource_types: [],
      booking_types: [
        { id: 'meeting', name: 'Meeting', granularity: day ? 'day' : 'minute', minute_step: 15, field_defs: [] },
      ],
      bookings: [shown],
      allowed: { b1: ['update', 'delete'] },
      private_bookings: [],
      others: [],
      other_booking_types: [],
      other_workspaces: [],
      busy: [],
      non_working: [],
      blocked_periods: [],
      actions: ['book'],
      series_allowed: {},
      users,
      last_seq: 1,
    } as unknown as Timeline;
    const answer = (request: RequestInfo | URL) => {
      const { url } = request as Request;
      const names = [{ name: 'csv' }, ...(notices ? [{ name: 'notices' }] : [])];
      return Response.json(url.includes('/plugins') ? names : read);
    };
    const client = createApiClient({
      baseUrl: 'https://scheduler.example/',
      fetch: async (request) => answer(request),
    });
    const controller = new TimelineController({ client, workspaceId: 'w1' });
    await controller.load(new Date(2026, 11, 14), new Date(2026, 11, 21));
    const host: PluginsHost = {
      controller,
      options: { apiBase: 'https://scheduler.example/', locale },
      visible: null,
      toast: () => undefined,
      dialog: async () => null,
      reload: async () => undefined,
      actionFailed: () => undefined,
      textsChanged: () => undefined,
    };
    const plugins = new ViewPlugins(host);
    plugins.setRegistry(createRegistry(), false);
    plugins.syncTranslator(locale);
    await plugins.load(locale);
    return { root, controller, plugins } satisfies QuestionsHost;
  }

  const dialog = () => root.querySelector('dialog') as HTMLDialogElement;
  /** The question as it reads: its title, its lines, its buttons. */
  const said = () => ({
    title: dialog().querySelector('h2')?.textContent,
    lines: [...dialog().querySelectorAll('.os-dialog-body p')].map((line) => line.textContent?.replace(/\s/g, ' ')),
    buttons: [...dialog().querySelectorAll('button')].map((button) => button.textContent),
  });
  const press = (text: string) =>
    [...dialog().querySelectorAll('button')].find((button) => button.textContent === text)?.click();

  it('goes unanswered once the booking changed, a question before a delete too', async () => {
    const host = await view(booking());
    const change = { start: new Date(2026, 11, 14, 11), end: new Date(2026, 11, 14, 13) };
    for (const ask of [
      (changed: AbortSignal) => askMove(host, 'b1', change, changed),
      (changed: AbortSignal) => mayMove(host, 'b1', change, true, changed),
      (changed: AbortSignal) => askDelete(host, 'b1', changed),
    ]) {
      const changed = new AbortController();
      const asked = ask(changed.signal);
      await Promise.resolve();
      expect(dialog()).toBeTruthy();
      changed.abort();
      expect(await asked).toBe(false);
      expect(dialog()).toBeNull();
      // Changed while the bar was still dragged: nothing opens.
      const late = ask(changed.signal);
      await Promise.resolve();
      expect(dialog()).toBeNull();
      expect(await late).toBe(false);
    }
  });

  it('says whose booking moves, of what, from when to when, and who will be told', async () => {
    const asked = askMove(await view(booking()), 'b1', {
      start: new Date(2026, 11, 14, 11),
      end: new Date(2026, 11, 14, 13),
    });
    expect(said()).toEqual({
      title: 'Move this booking?',
      lines: [
        'Meeting',
        'Alice Liddell · Ada',
        'Before: Dec 14, 2026, 10:00 AM – 12:00 PM',
        'After: Dec 14, 2026, 11:00 AM – 1:00 PM',
        'Alice Liddell will be told.',
      ],
      buttons: ['Cancel', 'Move'],
    });
    expect([...dialog().querySelectorAll('button')].map((button) => button.autofocus)).toEqual([false, true]);
    press('Move');
    expect(await asked).toBe(true);
    expect(root.querySelector('dialog')).toBeNull();
  });

  it('says both rows of a booking dragged to another, and its times as they are saved', async () => {
    const asked = askMove(await view(booking()), 'b1', {
      start: new Date(2026, 11, 14, 10, 4),
      end: new Date(2026, 11, 14, 12, 4),
      fromResourceId: 'ada',
      toResourceId: 'turing',
    });
    expect(said().lines).toEqual([
      'Meeting',
      'Alice Liddell',
      'Before: Ada, Dec 14, 2026, 10:00 AM – 12:00 PM',
      'After: Turing, Dec 14, 2026, 10:00 AM – 12:00 PM',
      'Alice Liddell will be told.',
    ]);
    press('Cancel');
    expect(await asked).toBe(false);
  });

  it('says it in German, and the days of a booking of days', async () => {
    const days = booking({ start: '2026-12-13T23:00:00Z', end: '2026-12-15T23:00:00Z', created_by: 'u-bob' });
    void askMove(await view(days, { locale: 'de', day: true }), 'b1', { end: new Date(2026, 11, 17) });
    expect(said()).toEqual({
      title: 'Diese Buchung verschieben?',
      lines: [
        'Meeting',
        'Alice Liddell · Ada',
        'Bisher: 14.–15.12.2026',
        'Neu: 14.–16.12.2026',
        'Alice Liddell und Bob Stone bekommen Bescheid.',
      ],
      buttons: ['Abbrechen', 'Verschieben'],
    });
  });

  it('tells nobody of one’s own, nor promises what the server doesn’t do, nor names someone by an id', async () => {
    const move = { end: new Date(2026, 11, 14, 13) };
    const told = async (...given: Parameters<typeof view>) => {
      void askMove(await view(...given), 'b1', move);
      const last = said().lines.at(-1);
      dialog().close();
      return last;
    };
    const after = 'After: Dec 14, 2026, 10:00 AM – 1:00 PM';
    expect(await told(booking({ booked_for: null }))).toBe(after);
    expect(await told(booking({ booked_for: 'u-desk' }))).toBe(after);
    expect(await told(booking(), { notices: false })).toBe(after);
    expect(await told(booking({ booked_for: 'u-gone' }))).toBe(after);
    // Whom the row is, is told too: also where the booking goes to another's row.
    const eve = booking({ booked_for: null, resources: [{ resource_id: 'eve', amount: 1 }] });
    expect(await told(eve)).toBe('Eve Holt will be told.');
    expect(await told(eve, { users: [] })).toBe(after);
  });

  it.each([
    ['en', 'The visitor is told by email if they confirmed their address.', 'Eve Holt will be told.'],
    ['de', 'Der Gast bekommt eine E-Mail, wenn die Adresse bestätigt ist.', 'Eve Holt bekommt Bescheid.'],
  ])('says in %s that a visitor hears of it too, who has no account to be told in', async (locale, line, eve) => {
    const visitor = 'open-scheduler:guest:018f3e5a-0000-7000-8000-000000000001';
    const more = { booked_for: visitor, resources: [{ resource_id: 'eve', amount: 1 }] };
    void askMove(await view(booking(more), { locale }), 'b1', { end: new Date(2026, 11, 14, 13) });
    expect(said().lines.slice(-2)).toEqual([eve, line]);
    dialog().close();
    // Whatever the server tells its own people, and of a deletion too.
    const alone = booking({ booked_for: visitor, created_by: visitor });
    void askDelete(await view(alone, { locale, notices: false }), 'b1');
    expect(said().lines.at(-1)).toBe(line);
  });

  it('counts many people', async () => {
    const crew = CREW.map((id) => ({ resource_id: id, amount: 1 }));
    const host = await view(booking({ resources: crew }));
    void askMove(host, 'b1', { end: new Date(2026, 11, 14, 13) });
    expect(said().lines).toEqual([
      'Meeting',
      'Alice Liddell · p0, p1, p2, p3',
      'Before: Dec 14, 2026, 10:00 AM – 12:00 PM',
      'After: Dec 14, 2026, 10:00 AM – 1:00 PM',
      '5 people will be told.',
    ]);
  });

  it('asks nothing of a booking that stays as it is: nothing is sent', async () => {
    const host = await view(booking());
    const same = { start: new Date(2026, 11, 14, 10, 4), end: new Date(2026, 11, 14, 12, 4) };
    expect(await askMove(host, 'b1', same)).toBe(false);
    expect(root.querySelector('dialog')).toBeNull();
  });

  it('says the name a plugin gives the booking, and the person only where that doesn’t', async () => {
    const host = await view(booking({ description: 'Demo' }));
    host.plugins.registry.add('barName', {
      id: 'who',
      plugin: 't',
      render: (ctx) => `${ctx.personName(ctx.booking.booked_for)} · ${ctx.booking.description}`,
    });
    void askMove(host, 'b1', { end: new Date(2026, 11, 14, 13) });
    expect(said().lines.slice(0, 2)).toEqual(['Alice Liddell · Demo', 'Ada']);
  });

  it('tells the page of a move before it asks the user: where it goes, and its times as they are saved', async () => {
    const host = await view(booking());
    const told: CustomEvent[] = [];
    document.body.addEventListener('os-move-booking', (event) => told.push(event), { once: true });
    const change = {
      start: new Date(2026, 11, 14, 11, 4),
      end: new Date(2026, 11, 14, 13, 4),
      fromResourceId: 'ada',
      toResourceId: 'turing',
    };
    const asked = mayMove(host, 'b1', change, true);
    expect(told.map(({ detail, cancelable, composed }) => ({ detail, cancelable, composed }))).toEqual([
      {
        detail: {
          booking: booking(),
          start: new Date('2026-12-14T10:00:00Z'),
          end: new Date('2026-12-14T12:00:00Z'),
          fromResourceId: 'ada',
          toResourceId: 'turing',
        },
        cancelable: true,
        composed: true,
      },
    ]);
    press('Move');
    expect(await asked).toBe(true);
  });

  it.each([true, false])(
    'asks nothing and moves nothing where the page refuses (confirm-moves: %s)',
    async (confirm) => {
      const host = await view(booking());
      const refuse = (event: Event) => event.preventDefault();
      root.host.addEventListener('os-move-booking', refuse);
      expect(await mayMove(host, 'b1', { end: new Date(2026, 11, 14, 13) }, confirm)).toBe(false);
      expect(root.querySelector('dialog')).toBeNull();
    },
  );

  it('without confirm-moves a move the page lets pass goes on by itself; no row is named that stays', async () => {
    const host = await view(booking());
    const told: CustomEvent[] = [];
    root.host.addEventListener('os-move-booking', (event) => told.push(event as CustomEvent));
    expect(await mayMove(host, 'b1', { end: new Date(2026, 11, 14, 13) }, false)).toBe(true);
    expect(root.querySelector('dialog')).toBeNull();
    const [start, end] = [new Date('2026-12-14T09:00:00Z'), new Date('2026-12-14T12:00:00Z')];
    expect(told.map((event) => event.detail)).toEqual([{ booking: booking(), start, end }]);
  });

  it('tells the page nothing of a drop that changes nothing, nor of a booking the view no longer holds', async () => {
    const host = await view(booking());
    const told: Event[] = [];
    root.host.addEventListener('os-move-booking', (event) => told.push(event));
    const same = { start: new Date(2026, 11, 14, 10, 4), end: new Date(2026, 11, 14, 12, 4) };
    expect([await mayMove(host, 'b1', same, true), await mayMove(host, 'b1', same, false)]).toEqual([false, true]);
    expect(await mayMove(host, 'b-gone', same, true)).toBe(true);
    expect(told).toEqual([]);
  });

  it('names a booking before it deletes it, and starts on Back', async () => {
    const asked = askDelete(await view(booking()), 'b1');
    expect(said()).toEqual({
      title: 'Delete this booking?',
      lines: ['Meeting', 'Alice Liddell · Ada', 'Dec 14, 2026, 10:00 AM – 12:00 PM', 'Alice Liddell will be told.'],
      buttons: ['Back', 'Delete'],
    });
    expect([...dialog().querySelectorAll('button')].some((button) => button.autofocus)).toBe(false);
    press('Back');
    expect(await asked).toBe(false);
    const again = askDelete(await view(booking()), 'b1');
    press('Delete');
    expect(await again).toBe(true);
  });

  it('leaves a booking the view no longer holds to the session, which says so', async () => {
    const host = await view(booking());
    expect(await askDelete(host, 'b-gone')).toBe(true);
    expect(root.querySelector('dialog')).toBeNull();
  });
});
