/** Leave's Team calendar (M10 spec §5.3): who is off today, and the timeline, which asks with Leave's own form. */
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { leaveRegistry } from '../src/products/leave/words';
import { type FakeRequest, json, refused } from './fake-api';
import { expectLeaveWords, HR, isDryRun, type LeaveWorld, leave, leaveWorld, liveStream, NODES } from './leave';
import { locationOut } from './people';
import { expectSaysRefusals } from './refusals';
import { renderApp } from './render';
import { expectAsks, expectInFoot } from './ways-out';

const seen: { props: Record<string, unknown> } = { props: {} };
vi.mock('@open-scheduler/react', () => {
  const view = (name: string) => () => <div data-testid={name} />;
  return {
    Timeline: (props: Record<string, unknown>) => {
      seen.props = props;
      return <div data-testid="timeline" />;
    },
    BookingList: view('list'),
    BookingForm: view('form'),
    Balances: view('balances'),
  };
});
vi.mock('@open-scheduler/react/calendar', () => ({ Calendar: () => <div data-testid="calendar" /> }));

const MONDAY = { start: '2027-01-10T23:00:00Z', end: '2027-01-11T23:00:00Z' };
const FAR = '2027-01-31T23:00:00Z';
const ZONE = process.env.TZ;

function world(options: LeaveWorld = {}) {
  return leaveWorld({
    ...options,
    timeline: {
      bookings: [
        leave('p-ben', MONDAY.start, '2027-01-13T23:00:00Z'),
        leave('p-dan', MONDAY.start, MONDAY.end, { status: 'requested' }),
      ],
      private_bookings: [
        { id: 'x', resources: [{ resource_id: 'p-cleo', amount: 1 }], ...MONDAY, end: FAR, label: 'Away' },
      ] as never,
      ...options.timeline,
    },
  });
}

/** The page, on Monday 11 January 2027 at 00:30 in Berlin, seen from Los Angeles (where it's still Sunday). */
beforeEach(() => {
  process.env.TZ = 'America/Los_Angeles';
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2027-01-10T23:30:00Z') });
  seen.props = {};
  window.localStorage.clear();
});
afterEach(() => {
  process.env.TZ = ZONE;
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const ofToday = (request: FakeRequest) =>
  request.path.endsWith('/timeline') && request.query.get('from') === '2027-01-10T23:00:00.000Z';

const today = async () => {
  const list = await screen.findByRole('list', { name: 'Off today' });
  return within(list)
    .getAllByRole('listitem')
    .map((item) => item.textContent);
};

/** What the timeline does when someone draws on it. */
function draw(person: string, start: string, end: string) {
  const event = new CustomEvent('os-new-booking', {
    cancelable: true,
    detail: { resources: [person], start: new Date(start), end: new Date(end) },
  });
  act(() => (seen.props.onNewBooking as (event: Event) => void)(event));
  return event;
}

describe('Off today', () => {
  it('is the company’s today: who is away, a private absence only as its label, no mere requests', async () => {
    const api = world();
    renderApp('/o/a/leave/calendar', api);
    expect(await today()).toEqual(['Ben, Vacation, until Jan 13', 'Cleo, Away, until Jan 31']);
    const query = api.requests.find((request) => request.path.endsWith('/timeline'))?.query;
    expect(query?.get('from')).toBe('2027-01-10T23:00:00.000Z');
    expect(query?.get('to')).toBe('2027-01-11T23:00:00.000Z');
    expectLeaveWords(screen.getByRole('main'));
  });

  it('says when everyone is in', async () => {
    renderApp('/o/a/leave/calendar', world({ language: 'de', timeline: { bookings: [], private_bookings: [] } }));
    expect(await screen.findByText('Heute sind alle da.')).toBeTruthy();
    expectLeaveWords(screen.getByRole('main'));
  });

  it('is read again after a save on the timeline', async () => {
    const api = world();
    renderApp('/o/a/leave/calendar', api);
    await today();
    const reads = () => api.requests.filter(ofToday).length;
    const before = reads();
    act(() => (seen.props.onBookingSaved as (event: unknown) => void)(new CustomEvent('os-booking-saved')));
    await waitFor(() => expect(reads()).toBe(before + 1));
  });
});

describe('Off next week', () => {
  const next = async () => {
    const list = await screen.findByRole('list', { name: 'Off next week' });
    return within(list)
      .getAllByRole('listitem')
      .map((item) => item.textContent?.replace(/\s/g, ' ')); // Intl puts thin spaces around a range's dash
  };
  const bookings = [
    leave('p-ben', '2027-01-17T23:00:00Z', '2027-01-19T23:00:00Z'),
    leave('p-dan', '2027-01-16T23:00:00Z', '2027-01-17T23:00:00Z'), // Sunday 17 January
  ];
  const reads = (api: ReturnType<typeof world>) =>
    api.requests.filter((request) => request.path.endsWith('/timeline')).map((request) => request.query);

  it('names who is away in the company’s next week, with the days', async () => {
    const api = world({ timeline: { bookings } });
    renderApp('/o/a/leave/calendar', api);
    expect(await next()).toEqual(['Ben, Jan 18 – 19', 'Cleo, Jan 18 – 24']);
    expect(reads(api).map((query) => [query?.get('from'), query?.get('to')])).toContainEqual([
      '2027-01-17T23:00:00.000Z',
      '2027-01-24T23:00:00.000Z',
    ]);
    expectLeaveWords(screen.getByRole('main'));
  });

  it('starts the week as the company’s country does, whatever the reader’s language', async () => {
    const locations = [locationOut('l-1', 'Boston', { country: 'US', region: null })];
    const more = { 'GET /api/v1/plugins/products/locations': () => json({ items: locations }) };
    renderApp('/o/a/leave/calendar', world({ timeline: { bookings }, more }));
    // Sunday 17 to Saturday 23 January.
    expect(await next()).toEqual(['Ben, Jan 18 – 19', 'Cleo, Jan 17 – 23', 'Dan, Jan 17']);
  });

  it('says nothing when nobody is', async () => {
    const api = world({ timeline: { bookings: [], private_bookings: [] } });
    renderApp('/o/a/leave/calendar', api);
    await screen.findByText('Everyone is in today.');
    await waitFor(() => expect(reads(api)).toHaveLength(2));
    await act(async () => {});
    expect(screen.queryByText('Off next week')).toBeNull();
  });

  it('stands beside the title, and is a button to everyone where the line has no room for them', async () => {
    // The browser lays nothing out here: the strips need 900 px, of `room`.
    let room = 1000;
    const watching = new Set<() => void>();
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(private readonly look: () => void) {}
        observe = () => watching.add(this.look);
        unobserve = () => {};
        disconnect = () => watching.delete(this.look);
      },
    );
    const resized = (width: number) =>
      act(() => {
        room = width;
        for (const look of watching) look();
      });
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(function (this: HTMLElement) {
      return this.querySelector('li') ? 900 : 100;
    });
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(() => room);
    renderApp('/o/a/leave/calendar', world({ timeline: { bookings } }));
    const list = await screen.findByRole('list', { name: 'Off next week' });
    const title = screen.getByRole('heading', { level: 1 });
    expect(title.parentElement?.parentElement?.contains(list)).toBe(true);
    expect(screen.queryByRole('button', { name: /^Off / })).toBeNull();
    resized(600);
    expect(screen.queryByRole('list', { name: 'Off next week' })).toBeNull();
    const button = within(screen.getByRole('heading', { name: 'Off next week 2' })).getByRole('button');
    expect(button.textContent).toBe('Off next week 2 Ben, Cleo');
    // Of forty people a screen reader says how many; the dialog has them.
    expect(within(button).getByText('Ben, Cleo').getAttribute('aria-hidden')).toBe('true');
    button.focus();
    fireEvent.click(button);
    const dialog = await screen.findByRole('dialog', { name: 'Off next week' });
    const rows = within(dialog).getAllByRole('listitem');
    expect(rows.map((row) => row.textContent?.replace(/\s/g, ' '))).toEqual(['Ben, Jan 18 – 19', 'Cleo, Jan 18 – 24']);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(document.activeElement).toBe(button);
    // With room again, everyone stands there again.
    resized(1000);
    expect(screen.getByRole('list', { name: 'Off next week' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^Off / })).toBeNull();
  });

  it('is short from the first drawing on, before the window or anyone changes', async () => {
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(function (this: HTMLElement) {
      return this.querySelector('li') ? 900 : 100;
    });
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(600);
    renderApp('/o/a/leave/calendar', world({ timeline: { bookings } }));
    expect(await screen.findByRole('button', { name: 'Off next week 2' })).toBeTruthy();
  });

  it('says beside a short one that the other can’t be read, once', async () => {
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(900);
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(600);
    let broken = false;
    const read = () => (broken ? refused(500, 'internal') : json({ items: [] }));
    const more = { 'GET /api/v1/plugins/products/locations': read };
    renderApp('/o/a/leave/calendar', world({ timeline: { bookings }, more }));
    await screen.findByRole('heading', { name: /^Off next week 2/ });
    broken = true; // when it is read again
    act(() => (seen.props.onBookingSaved as (event: unknown) => void)(new CustomEvent('os-booking-saved')));
    const strip = (await screen.findByRole('heading', { name: 'Off next week' })).closest('section') as HTMLElement;
    expect(await within(strip).findByRole('button', { name: 'Try again' })).toBeTruthy();
    expect(screen.getByRole('button', { name: /^Off today / })).toBeTruthy();
  });

  it('says so when it can’t be read, which isn’t nobody', async () => {
    const more = { 'GET /api/v1/plugins/products/locations': () => refused(500, 'internal') };
    renderApp('/o/a/leave/calendar', world({ more }));
    const strip = (await screen.findByRole('heading', { name: 'Off next week' })).closest('section') as HTMLElement;
    expect(await within(strip).findByRole('button', { name: 'Try again' })).toBeTruthy();
    expect(await today()).toHaveLength(2);
  });

  it('is said in German, and read again after a save on the timeline', async () => {
    const api = world({ language: 'de', timeline: { bookings } });
    renderApp('/o/a/leave/calendar', api);
    const list = await screen.findByRole('list', { name: 'Nächste Woche abwesend' });
    expect(within(list).getAllByRole('listitem')[0]?.textContent).toBe('Ben, 18.–19. Jan.');
    const before = reads(api).length;
    act(() => (seen.props.onBookingSaved as (event: unknown) => void)(new CustomEvent('os-booking-saved')));
    await waitFor(() => expect(reads(api)).toHaveLength(before + 2));
  });
});

describe('changes made elsewhere', () => {
  it('reach Off today from the timeline, once for a burst, without a stream of the page’s own', async () => {
    const api = world();
    renderApp('/o/a/leave/calendar', api);
    await today();
    const reads = () => api.requests.filter(ofToday).length;
    const before = reads();
    act(() => {
      for (let count = 0; count < 3; count += 1) {
        (seen.props.onLiveChange as (event: unknown) => void)(new CustomEvent('os-live-change', { detail: {} }));
      }
    });
    await waitFor(() => expect(reads()).toBe(before + 1));
    expect(api.requests.filter((request) => request.path.endsWith('/stream'))).toEqual([]);
  });
});

describe('the timeline', () => {
  it('shows the month, in the company’s zone and Leave’s words, at the address’s day', async () => {
    const view = renderApp('/o/a/leave/calendar?date=2027-03-08', world());
    await screen.findByTestId('timeline');
    expect(seen.props).toMatchObject({
      workspace: 'w-leave',
      view: 'month',
      date: '2027-03-08',
      timeZone: 'Europe/Berlin',
    });
    const words = (seen.props.registry as ReturnType<typeof leaveRegistry>).list('messages');
    expect(words.some((item) => item.id === 'app.leave.words.en')).toBe(true);
    act(() =>
      (seen.props.onViewChange as (event: unknown) => void)(
        new CustomEvent('os-view-change', { detail: { view: 'year', date: '2027-05-01' } }),
      ),
    );
    await waitFor(() => expect(view.location()).toBe('/o/a/leave/calendar?date=2027-05-01&scale=year'));
  });

  it('offers no Utilization in its toolbar: that is Planning’s (its strip stays off too)', async () => {
    renderApp('/o/a/leave/calendar', world());
    await screen.findByTestId('timeline');
    expect(seen.props.utilization).toBe('none');
  });

  it('asks with Leave’s form for the person and days drawn; leave without an account isn’t HR’s own', async () => {
    const api = world({
      held: HR,
      more: {
        'POST /api/v1/bookings': () =>
          json({ ...leave('p-cleo', MONDAY.start, MONDAY.end), warnings: [], usage: [] }, 201),
      },
    });
    renderApp('/o/a/leave/calendar', api);
    await screen.findByTestId('timeline');
    const event = draw('p-cleo', '2027-01-18T23:00:00Z', '2027-01-20T23:00:00Z');
    expect(event.defaultPrevented).toBe(true);
    const dialog = within(await screen.findByRole('dialog'));
    await dialog.findByRole('option', { name: 'Cleo' });
    expect((dialog.getByLabelText('For') as HTMLSelectElement).value).toBe('p-cleo');
    expect((dialog.getByLabelText('First day') as HTMLInputElement).value).toBe('2027-01-19');
    expect((dialog.getByLabelText('Last day') as HTMLInputElement).value).toBe('2027-01-20');
    fireEvent.click(dialog.getByRole('button', { name: 'Request leave' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    const sent = api.requests.filter((r) => r.method === 'POST' && r.path === '/api/v1/bookings' && !isDryRun(r));
    expect(sent).toHaveLength(1);
    expect(sent[0]?.body).toMatchObject({ resources: [{ resource_id: 'p-cleo' }], booked_for: null });
    expect(screen.getByText(/^(Recorded|Requested) for Cleo\.$/)).toBeTruthy();
  });

  it('says what it refuses once, over it, until a change is saved', async () => {
    renderApp('/o/a/leave/calendar', world());
    const shown = await screen.findByTestId('timeline');
    const detail = { problem: { status: 409, code: 'booking.conflict' }, message: 'Alice is off then already.' };
    const event = new CustomEvent('os-booking-rejected', { cancelable: true, detail });
    act(() => void (seen.props.onBookingRejected as (event: Event) => unknown)(event));
    expect(event.defaultPrevented).toBe(true); // the timeline doesn't say it too
    const said = await screen.findByRole('alert');
    expect(said.textContent).toBe('Alice is off then already.');
    expect(said.compareDocumentPosition(shown) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    act(() => (seen.props.onBookingSaved as () => void)());
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('says each refusal anew, and a failed read until the next that works', async () => {
    renderApp('/o/a/leave/calendar', world());
    await screen.findByTestId('timeline');
    await expectSaysRefusals(() => seen.props);
  });

  it('takes a double click as that one day', async () => {
    renderApp('/o/a/leave/calendar', world());
    await screen.findByTestId('timeline');
    draw('p-alice', '2027-01-18T23:00:00Z', '2027-01-18T23:00:00Z');
    const dialog = within(await screen.findByRole('dialog'));
    expect((dialog.getByLabelText('First day') as HTMLInputElement).value).toBe('2027-01-19');
    expect((dialog.getByLabelText('Last day') as HTMLInputElement).value).toBe('2027-01-19');
  });

  it.each([
    ['drawing', '2027-01-20T23:00:00Z'],
    ['a double click', '2027-01-18T23:00:00Z'],
  ])('opens nothing for %s on a colleague’s row, and says whose row is one’s own', async (_, end) => {
    renderApp('/o/a/leave/calendar', world());
    await screen.findByTestId('timeline');
    expect(draw('p-ben', '2027-01-18T23:00:00Z', end).defaultPrevented).toBe(true);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByText('Only HR records leave for others. Your own row is “Alice”.')).toBeTruthy();
    // On one's own row the form opens, and the note goes.
    draw('p-alice', '2027-01-18T23:00:00Z', end);
    const dialog = within(await screen.findByRole('dialog'));
    expect(dialog.queryByLabelText('For')).toBeNull();
    expect((dialog.getByLabelText('First day') as HTMLInputElement).value).toBe('2027-01-19');
    expect(screen.queryByText(/Only HR records leave/)).toBeNull();
  });

  it('opens no form for someone who isn’t in People and can’t record for others, and says why', async () => {
    renderApp('/o/a/leave/calendar', world({ own: [] }));
    await screen.findByTestId('timeline');
    expect(draw('p-ben', MONDAY.start, MONDAY.end).defaultPrevented).toBe(true);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(await screen.findByText(/You’re not in People yet/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Request leave' })).toBeNull();
  });
});

describe('opening leave on the timeline', () => {
  const OWN = leave('p-alice', '2027-01-18T23:00:00Z', '2027-01-20T23:00:00Z', { id: 'b-own', version: 3 });
  const BEN = leave('p-ben', '2027-01-18T23:00:00Z', '2027-01-20T23:00:00Z', { id: 'b-ben', version: 5 });

  /** What the timeline tells when someone opens or clicks `booking`, and what the page asked its own form for. */
  function tell(
    name: 'onOpenBooking' | 'onBookingClick',
    booking: typeof OWN,
    allowed: string[],
    element = document.createElement('div'),
  ) {
    const openBooking = vi.fn();
    Object.assign(element, { openBooking });
    element.addEventListener('told', (event) => (seen.props[name] as (event: Event) => void)(event));
    const event = new CustomEvent('told', { cancelable: true, detail: { booking, allowed } });
    act(() => void element.dispatchEvent(event));
    return { taken: event.defaultPrevented, openBooking };
  }
  let view: ReturnType<typeof renderApp>;
  const page = async (options: LeaveWorld = {}) => {
    const api = world({
      ...options,
      more: {
        'PATCH /api/v1/bookings/{booking_id}': (request) =>
          json({ ...OWN, ...(request.body as object), warnings: [], usage: [] }),
        ...options.more,
      },
    });
    view = renderApp('/o/a/leave/calendar', api);
    await screen.findByTestId('timeline');
    return api;
  };

  it('changes one’s own leave in Leave’s form, opened as before or with one click', async () => {
    const api = await page();
    expect(tell('onOpenBooking', OWN, ['update', 'cancel']).taken).toBe(true);
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(tell('onBookingClick', OWN, ['update', 'cancel']).openBooking).not.toHaveBeenCalled();
    const dialog = within(await screen.findByRole('dialog', { name: 'Change leave' }));
    expect((dialog.getByLabelText('First day') as HTMLInputElement).value).toBe('2027-01-19');
    // Withdrawing, and what else there is to do with it, is in its details.
    expect(dialog.getByRole('link', { name: 'All about this leave' }).getAttribute('href')).toMatch(
      /[?&]booking=b-own$/,
    );
    const reads = () => api.requests.filter((request) => request.path.endsWith('/timeline')).length;
    const before = reads();
    fireEvent.change(dialog.getByLabelText('Last day'), { target: { value: '2027-01-21' } });
    fireEvent.click(dialog.getByRole('button', { name: 'Save changes' }));
    expect(await screen.findByText('Changed.')).toBeTruthy();
    await waitFor(() => expect(reads()).toBeGreaterThan(before));
    const sent = api.requests.filter((request) => request.method === 'PATCH' && !isDryRun(request));
    expect(sent.map((request) => [request.path, request.headers.get('if-match'), request.body])).toEqual([
      ['/api/v1/bookings/b-own', '"3"', { end: '2027-01-21T23:00:00.000Z' }],
    ]);
  });

  it('asks before the way to its details drops what was entered, and keeps that way at the foot', async () => {
    await page();
    tell('onBookingClick', OWN, ['update']);
    const dialog = await screen.findByRole('dialog', { name: 'Change leave' });
    expectInFoot(dialog, 'Save changes', 'Cancel', 'All about this leave');
    const form = within(dialog);
    fireEvent.change(form.getByLabelText('Note'), { target: { value: 'Lisbon' } });
    fireEvent.click(form.getByRole('link', { name: 'All about this leave' }));
    expect(form.getByText('Discard your changes?')).toBeTruthy();
    fireEvent.click(form.getByRole('button', { name: 'Keep editing' }));
    expect((form.getByLabelText('Note') as HTMLTextAreaElement).value).toBe('Lisbon');
    await expectAsks(dialog);
    fireEvent.click(form.getByRole('link', { name: 'All about this leave' }));
    fireEvent.click(form.getByRole('button', { name: 'Discard' }));
    // Its details take the form's place, over the same timeline.
    await waitFor(() => expect(view.location()).toBe('/o/a/leave/calendar?booking=b-own'));
    expect(dialog.isConnected).toBe(false);
    expect(screen.getByTestId('timeline')).toBeTruthy();
  });

  it('gives the focus back to the leave on the timeline', async () => {
    await page();
    const element = document.body.appendChild(document.createElement('div'));
    const bar = document.createElement('button');
    element.attachShadow({ mode: 'open' }).append(bar);
    bar.focus();
    tell('onOpenBooking', OWN, ['update'], element);
    const dialog = within(await screen.findByRole('dialog'));
    await waitFor(() => expect(element.shadowRoot?.activeElement).not.toBe(bar));
    fireEvent.click(dialog.getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(element.shadowRoot?.activeElement).toBe(bar));
    element.remove();
  });

  it('takes no part of the form for the second click of a double click, which opened it with its first', async () => {
    await page();
    tell('onBookingClick', OWN, ['update']);
    const dialog = within(await screen.findByRole('dialog'));
    const midday = dialog.getByRole('button', { name: 'To midday' });
    const pressed = () => midday.getAttribute('aria-pressed');
    const press = (detail: number) => {
      const kept = fireEvent.mouseDown(midday, { detail });
      fireEvent.click(midday, { detail });
      return kept;
    };
    // Neither the press, which would give it the focus, nor the click.
    expect(press(2)).toBe(false);
    expect(pressed()).toBe('false');
    // From then on the form takes every click, a double click on a word of the note too.
    expect(press(1)).toBe(true);
    expect(pressed()).toBe('true');
    expect(fireEvent.mouseDown(dialog.getByLabelText('Note'), { detail: 2 })).toBe(true);
  });

  it('lets HR change anyone’s with one click, and says whose it is', async () => {
    await page({ held: HR });
    tell('onBookingClick', BEN, ['update', 'cancel', 'approve']);
    const dialog = within(await screen.findByRole('dialog', { name: 'Change leave' }));
    expect(await dialog.findByText('Ben')).toBeTruthy();
    expect(dialog.queryByLabelText('For')).toBeNull();
  });

  it('leaves a colleague’s leave to the timeline, which opens it as before and not with one click', async () => {
    await page();
    expect(tell('onOpenBooking', BEN, []).taken).toBe(false);
    expect(tell('onBookingClick', BEN, []).openBooking).not.toHaveBeenCalled();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it.each([
    ['repeats', { ...OWN, series_id: 's-1' }, ['update']],
    ['is several people’s', { ...OWN, resources: [...OWN.resources, { resource_id: 'p-ben', amount: 1 }] }, ['update']],
    ['one may not change', OWN, []],
  ])('opens the timeline’s own form for leave that %s', async (_, booking, allowed) => {
    await page();
    expect(tell('onOpenBooking', booking as typeof OWN, allowed).taken).toBe(false);
    expect(tell('onBookingClick', booking as typeof OWN, allowed).openBooking).toHaveBeenCalledWith('b-own');
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('says so when somebody changed it meanwhile', async () => {
    await page({
      more: {
        'PATCH /api/v1/bookings/{booking_id}': (request) =>
          isDryRun(request) ? json({ ...OWN, warnings: [], usage: [] }) : refused(412, 'booking.stale'),
      },
    });
    tell('onOpenBooking', OWN, ['update']);
    const dialog = within(await screen.findByRole('dialog'));
    fireEvent.change(dialog.getByLabelText('Note'), { target: { value: 'Lisbon' } });
    fireEvent.click(dialog.getByRole('button', { name: 'Save changes' }));
    expect(await screen.findByText('This leave changed meanwhile. It now shows the latest state.')).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});

describe('with nobody in People yet', () => {
  /** Only a team's group is in the tree, unless `nodes` says otherwise; nobody is in People. */
  const nobody = (options: LeaveWorld = {}, nodes = () => NODES.filter((node) => node.resource_id === null)) =>
    world({
      own: [],
      people: [],
      ...options,
      more: { 'GET /api/v1/workspaces/{workspace_id}/nodes': () => json(nodes()), ...options.more },
    });
  const main = () => within(screen.getByRole('main'));

  it('says what will be here and how to add people, in place of the timeline and of what is said about it', async () => {
    renderApp('/o/a/leave/calendar', nobody({ held: HR, can: ['products.people_write'] }));
    expect(await screen.findByText('No one is in People yet.')).toBeTruthy();
    expect(main().getByText('Add the people who work here to see who is away and when.')).toBeTruthy();
    const add = await screen.findByRole('link', { name: 'Add a person' });
    expect(add.getAttribute('href')).toBe('/o/a/people/new');
    expect(main().getByRole('link', { name: 'Import CSV' }).getAttribute('href')).toBe('/o/a/people/import');
    expect(screen.queryByTestId('timeline')).toBeNull();
    expect(main().queryByText('Off today')).toBeNull();
    expect(main().queryByRole('button', { name: 'Record leave' })).toBeNull();
    expect(main().queryByText(/You’re not in People yet/)).toBeNull();
    expect(main().queryByRole('link', { name: 'Open People' })).toBeNull();
    expectLeaveWords(screen.getByRole('main'));
  });

  it.each([
    [
      'en',
      'No one is in People yet.',
      'Once HR has added the people who work here, this calendar shows who is away and when.',
    ],
    [
      'de',
      'Unter „Personen“ ist noch niemand eingetragen.',
      'Sobald die Personalabteilung die Personen hinzugefügt hat, die hier arbeiten, zeigt dieser Kalender, wer wann abwesend ist.',
    ],
  ] as const)('says in %s who adds them to someone who may not', async (language, title, text) => {
    renderApp('/o/a/leave/calendar', nobody({ language }));
    expect(await screen.findByText(title)).toBeTruthy();
    expect(main().getByText(text)).toBeTruthy();
    expect(main().queryAllByRole('link')).toEqual([]);
    expect(main().queryAllByRole('button')).toEqual([]);
    expectLeaveWords(screen.getByRole('main'));
  });

  it('shows the timeline as soon as someone is added elsewhere', async () => {
    const stream = liveStream();
    let nodes = [] as typeof NODES;
    const api = nobody({ more: { 'GET /api/v1/workspaces/{workspace_id}/stream': stream.handler } }, () => nodes);
    renderApp('/o/a/leave/calendar', api);
    await screen.findByText('No one is in People yet.');
    await waitFor(() => expect(stream.followers()).toBe(1));
    nodes = NODES;
    act(() => stream.change());
    expect(await screen.findByTestId('timeline')).toBeTruthy();
    expect(main().queryByText('No one is in People yet.')).toBeNull();
  });
});
