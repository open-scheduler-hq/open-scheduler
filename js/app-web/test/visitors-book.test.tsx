/** `/book#link=…`: somebody without an account books an item, or one of a category's, from a link (M10 spec §6.5). */
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { dayOf, setDay, setTime } from './controls';
import { type FakeRequest, type Handler, json, refused } from './fake-api';
import { apiFor, renderApp, sessionOut } from './render';
import { CAMERA, freeItem, freeItems, LINK, linkShown, ROUTES, sentTo, VISIT, visitShown } from './visitors';

const PAGE = `/book#link=${LINK}`;
const NOW = new Date('2027-03-15T08:10:00Z'); // 09:10 in Berlin
const LENS = '00000000-0000-7000-8000-0000000000c2';

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW });
});
afterEach(() => {
  vi.useRealTimers();
});

const stretch = (start: string, end: string) => ({ start: `2027-03-15T${start}:00Z`, end: `2027-03-15T${end}:00Z` });

/** The server for a link that shows `link`; the routes given answer in place of the usual ones. */
function visiting(link = linkShown(), routes: Record<string, Handler> = {}, session = false) {
  return apiFor(session ? sessionOut() : null, undefined, {
    [ROUTES.link]: () => json(link),
    [ROUTES.items]: () => json(freeItems()),
    [ROUTES.times]: () => json({ spans: [stretch('08:00', '16:00')] }),
    [ROUTES.ask]: () => json({ next: 'email', visit: null }, 202),
    ...routes,
  });
}

function fill(name = 'Vera', email = 'vera@x.example', note = '') {
  fireEvent.change(screen.getByLabelText('Your name'), { target: { value: name } });
  fireEvent.change(screen.getByLabelText('Your email address'), { target: { value: email } });
  if (note) fireEvent.change(screen.getByLabelText('Note (optional)'), { target: { value: note } });
}

const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
const bodyOf = (requests: readonly FakeRequest[], route: string) => sentTo(requests, route).at(-1)?.body;

describe('a link to one item', () => {
  it('shows the item and asks for it, and then says to look into the email', async () => {
    const api = visiting();
    renderApp(PAGE, api);
    expect(await screen.findByRole('heading', { level: 1, name: 'Book Camera' })).toBeTruthy();
    expect(screen.getByText('At Acme')).toBeTruthy();
    expect(screen.getByText('Berlin › Studio')).toBeTruthy();
    expect(screen.getByText('With a bag')).toBeTruthy();
    expect(screen.getByText('At most 4 hours. Book at most 30 days ahead.')).toBeTruthy();
    expect(screen.getByText(/^Acme keeps your name, email address and note until 30 days after/)).toBeTruthy();
    expect(dayOf(screen.getByLabelText('Start day'))).toBe('2027-03-15');
    expect(dayOf(screen.getByLabelText('Start time'))).toBe('09:30');
    expect(dayOf(screen.getByLabelText('End time'))).toBe('10:30');
    expect(await screen.findByText('It’s free then.')).toBeTruthy();

    fill('Vera', 'vera@x.example', 'For the fair');
    press('Request');
    expect(await screen.findByRole('heading', { level: 1, name: 'Check your email' })).toBeTruthy();
    expect(screen.getByText(/A link is on its way to vera@x.example/)).toBeTruthy();
    expect(screen.getByText('Nothing is booked until you confirm.')).toBeTruthy();
    expect(bodyOf(api.requests, ROUTES.ask)).toEqual({
      link: LINK,
      item_id: CAMERA,
      start: '2027-03-15T08:30:00.000Z',
      end: '2027-03-15T09:30:00.000Z',
      amount: null,
      name: 'Vera',
      email: 'vera@x.example',
      note: 'For the fair',
      locale: 'en',
    });
  });

  it('keeps what was entered for whoever mistyped their address', async () => {
    let spans = [stretch('11:00', '12:00'), stretch('14:00', '16:00')];
    const api = visiting(linkShown(), { [ROUTES.times]: () => json({ spans }) });
    renderApp(PAGE, api);
    fireEvent.click(await screen.findByRole('button', { name: /3:00.*5:00/ }));
    expect(await screen.findByText('It’s free then.')).toBeTruthy();
    fill('Vera', 'vera@y.example', 'For the fair');
    press('Request');
    // The time is the visitor's own by now: it stays theirs, whatever is free meanwhile.
    spans = [stretch('11:00', '12:00')];
    fireEvent.click(await screen.findByRole('button', { name: 'Change the request' }));
    const value = (label: string) => (screen.getByLabelText(label) as HTMLInputElement).value;
    expect([value('Your name'), value('Your email address'), value('Note (optional)')]).toEqual([
      'Vera',
      'vera@y.example',
      'For the fair',
    ]);
    fireEvent.change(screen.getByLabelText('Your email address'), { target: { value: 'vera@x.example' } });
    await screen.findByRole('group', { name: 'Free on the start day' });
    expect(dayOf(screen.getByLabelText('Start time'))).toBe('15:00');
    press('Request');
    expect(await screen.findByText(/A link is on its way to vera@x.example/)).toBeTruthy();
    const [first, second] = sentTo(api.requests, ROUTES.ask).map((request) => request.body);
    expect(second).toEqual({ ...(first as object), email: 'vera@x.example' });
  });

  it('sends the code in bodies alone, and nothing of the session', async () => {
    const api = visiting(linkShown(), {}, true);
    renderApp(PAGE, api);
    await screen.findByText('It’s free then.');
    for (const request of api.requests) expect(`${request.path}?${request.query}`).not.toContain(LINK);
    const [asked] = sentTo(api.requests, ROUTES.link);
    expect(asked?.body).toEqual({ link: LINK });
    expect([...(asked?.headers.keys() ?? [])].filter((name) => /csrf|organization|tenant/.test(name))).toEqual([]);
  });

  it('opens at the first free stretch of the day, and takes one that is pressed', async () => {
    const spans = [stretch('11:00', '12:00'), stretch('14:00', '16:00')];
    renderApp(PAGE, visiting(linkShown(), { [ROUTES.times]: () => json({ spans }) }));
    await waitFor(() => expect(dayOf(screen.getByLabelText('Start time'))).toBe('12:00'));
    expect(dayOf(screen.getByLabelText('End time'))).toBe('13:00');
    const free = screen.getByRole('group', { name: 'Free on the start day' });
    fireEvent.click(within(free).getByRole('button', { name: /3:00.*5:00/ }));
    expect(dayOf(screen.getByLabelText('Start time'))).toBe('15:00');
    expect(dayOf(screen.getByLabelText('End time'))).toBe('16:00');
  });

  it('opens on the next day with a free time, as after closing time or at the weekend', async () => {
    const later = { start: '2027-03-18T10:00:00Z', end: '2027-03-18T11:30:00Z' };
    const times = ({ body }: FakeRequest) =>
      json({ spans: (body as { day: string }).day === '2027-03-18' ? [later] : [] });
    const api = visiting(linkShown(), { [ROUTES.times]: times });
    renderApp(PAGE, api);
    await waitFor(() => expect(dayOf(screen.getByLabelText('Start time'))).toBe('11:00'));
    expect(dayOf(screen.getByLabelText('Start day'))).toBe('2027-03-18');
    expect(sentTo(api.requests, ROUTES.times)).toHaveLength(4);
    expect(await screen.findByText('It’s free then.')).toBeTruthy();
    // From then on the day is the visitor's: one without a free time stays picked.
    await setDay(screen.getByLabelText('Start day'), '2027-03-19');
    expect(await screen.findByText('Nothing is free on this day. Pick another one.')).toBeTruthy();
    expect(sentTo(api.requests, ROUTES.times)).toHaveLength(5);
  });

  it.each([
    ['a week', null, 8],
    ['the link’s last day', '2027-03-16', 2],
  ])('looks on for a free time no longer than %s, and says that today has none', async (_, last_day, asked) => {
    const api = visiting(linkShown({ last_day }), { [ROUTES.times]: () => json({ spans: [] }) });
    renderApp(PAGE, api);
    expect(await screen.findByText('Nothing is free on this day. Pick another one.')).toBeTruthy();
    expect(dayOf(screen.getByLabelText('Start day'))).toBe('2027-03-15');
    const days = new Set(sentTo(api.requests, ROUTES.times).map(({ body }) => (body as { day: string }).day));
    expect(days.size).toBe(asked);
  });

  it('leaves a time alone that somebody has picked', async () => {
    let answer: (response: Response) => void = () => undefined;
    const late = new Promise<Response>((done) => {
      answer = done;
    });
    renderApp(PAGE, visiting(linkShown(), { [ROUTES.times]: () => late }));
    await setTime(await screen.findByLabelText('Start time'), '20:00');
    answer(json({ spans: [stretch('11:00', '12:00')] }));
    await screen.findByRole('group', { name: 'Free on the start day' });
    expect(dayOf(screen.getByLabelText('Start time'))).toBe('20:00');
  });

  it('says why it can’t be booked then, with the limits', async () => {
    const issues = [
      { code: 'booking.too_long', params: { max: 'PT240M' } },
      { code: 'products.link_last_day', params: { last_day: '2027-03-31' } },
    ];
    renderApp(PAGE, visiting(linkShown(), { [ROUTES.items]: () => json(freeItems({ items: [], issues })) }));
    expect(await screen.findByText('This booking is too long: it may last at most 4 hours.')).toBeTruthy();
    expect(screen.getByText('Bookings through this link end on Mar 31, 2027.')).toBeTruthy();
  });

  it('doesn’t send times that are wrong, and says so at them', async () => {
    const api = visiting();
    renderApp(PAGE, api);
    await screen.findByText('It’s free then.');
    fill();
    await setTime(screen.getByLabelText('End time'), '08:00');
    expect(await screen.findByText('The end must be after the start.')).toBeTruthy();
    press('Request');
    await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText('End day')));
    expect(sentTo(api.requests, ROUTES.ask)).toEqual([]);
  });

  it('says that somebody was quicker, and reads again what is free', async () => {
    const api = visiting(linkShown(), { [ROUTES.ask]: () => refused(409, 'products.visit_taken') });
    renderApp(PAGE, api);
    await screen.findByText('It’s free then.');
    const before = sentTo(api.requests, ROUTES.times).length;
    fill();
    press('Request');
    expect((await screen.findByRole('alert')).textContent).toContain('It isn’t free at that time.');
    await waitFor(() => expect(sentTo(api.requests, ROUTES.times).length).toBe(before + 1));
    expect((screen.getByLabelText('Your name') as HTMLInputElement).value).toBe('Vera');
  });

  it('says what the rules refuse as it is sent, and an odd address at its field', async () => {
    const params = { issues: [{ code: 'booking.too_soon', params: { min: 'P1D' } }] };
    let answer = () => refused(409, 'products.visit_refused', { params });
    renderApp(PAGE, visiting(linkShown(), { [ROUTES.ask]: () => answer() }));
    await screen.findByText('It’s free then.');
    fill();
    press('Request');
    expect((await screen.findByRole('alert')).textContent).toContain('book at least 1 day ahead');
    answer = () =>
      refused(422, 'validation_failed', {
        errors: [{ code: 'value.invalid', path: ['body', 'email'], params: { reason: 'not_an_email' } }],
      });
    press('Request');
    expect(await screen.findByText('Enter an email address, such as name@example.com.')).toBeTruthy();
    expect(screen.getByLabelText('Your email address').getAttribute('aria-invalid')).toBe('true');
  });

  it.each([
    ['link', 'Too many requests at the moment. Try again in an hour.'],
    ['waiting', 'There are too many open requests already. Try again later.'],
  ])('says that there are too many requests: %s', async (of, text) => {
    renderApp(
      PAGE,
      visiting(linkShown(), { [ROUTES.ask]: () => refused(429, 'products.visit_too_many', { params: { of } }) }),
    );
    await screen.findByText('It’s free then.');
    fill();
    press('Request');
    expect((await screen.findByRole('alert')).textContent).toContain(text);
  });

  it('asks how many of an item with several, and how many are left', async () => {
    const link = linkShown({ capacity: 5, needs_approval: false });
    const api = visiting(link, {
      [ROUTES.items]: () => json(freeItems({ items: [freeItem({ left: 3, capacity: 5 })] })),
    });
    renderApp(PAGE, api);
    expect(await screen.findByText('3 of 5 free')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('How many'), { target: { value: '2' } });
    await waitFor(() => expect(bodyOf(api.requests, ROUTES.items)).toMatchObject({ amount: 2 }));
    fill();
    press('Book');
    await screen.findByRole('heading', { level: 1, name: 'Check your email' });
    expect(bodyOf(api.requests, ROUTES.ask)).toMatchObject({ amount: 2 });
  });

  it('books by the day where the item is: the first and the last one', async () => {
    const api = visiting(linkShown({ whole_days: true, longest: 'P14D' }));
    renderApp(PAGE, api);
    await setDay(await screen.findByLabelText('First day'), '2027-03-20');
    expect(dayOf(screen.getByLabelText('Last day'))).toBe('2027-03-20');
    await setDay(screen.getByLabelText('Last day'), '2027-03-29'); // over the change to summer time
    expect(screen.queryByLabelText('Start time')).toBeNull();
    fill();
    press('Request');
    await screen.findByRole('heading', { level: 1, name: 'Check your email' });
    expect(bodyOf(api.requests, ROUTES.ask)).toMatchObject({
      start: '2027-03-19T23:00:00.000Z',
      end: '2027-03-29T22:00:00.000Z',
    });
    expect(sentTo(api.requests, ROUTES.times)).toEqual([]);
  });

  it('goes on to the booking’s own page on a server without email', async () => {
    const api = visiting(linkShown({ by_email: false }), {
      [ROUTES.ask]: () => json({ next: 'visit', visit: `visit#visit=${VISIT}` }, 202),
      [ROUTES.visit]: () => json(visitShown({ email_confirmed: false })),
    });
    const app = renderApp(PAGE, api);
    await screen.findByText('It’s free then.');
    expect(screen.getByText('So that Acme can reach you.')).toBeTruthy();
    fill();
    press('Request');
    expect(await screen.findByRole('heading', { level: 1, name: 'Camera' })).toBeTruthy();
    expect(app.current()?.hash).toBe(`#visit=${VISIT}`);
    expect(bodyOf(api.requests, ROUTES.visit)).toEqual({ visit: VISIT });
  });

  it('has a quiet way in for whoever has an account, and the organization’s privacy notice', async () => {
    const link = linkShown({ privacy_url: 'https://acme.example/privacy' });
    renderApp(PAGE, visiting(link));
    const way = await screen.findByRole('link', { name: 'Have an account? Sign in' });
    expect(way.getAttribute('href')).toBe(`/r/${CAMERA}`); // which organization's, the public answer doesn't say
    const notice = screen.getByRole('link', { name: 'Privacy notice' });
    expect(notice.getAttribute('href')).toBe('https://acme.example/privacy');
    expect(notice.getAttribute('rel')).toContain('noreferrer');
  });
});

describe('a link that leads nowhere', () => {
  it.each([
    ['without a code', '/book'],
    ['with another kind of code', `/book#visit=${VISIT}`],
  ])('asks nothing %s', async (_, path) => {
    const api = visiting();
    renderApp(path, api);
    expect(await screen.findByRole('heading', { level: 1, name: 'This booking link isn’t in use' })).toBeTruthy();
    expect(sentTo(api.requests, ROUTES.link)).toEqual([]);
  });

  it('says that it isn’t in use', async () => {
    renderApp(PAGE, visiting(linkShown(), { [ROUTES.link]: () => refused(404, 'products.link_gone') }));
    expect(await screen.findByRole('heading', { level: 1, name: 'This booking link isn’t in use' })).toBeTruthy();
    expect(screen.queryByLabelText('Your name')).toBeNull();
  });

  it('offers another try when the server can’t be reached', async () => {
    let up = false;
    const api = visiting(linkShown(), {
      [ROUTES.link]: () => {
        if (!up) throw new TypeError('Failed to fetch');
        return json(linkShown());
      },
    });
    renderApp(PAGE, api);
    const again = await screen.findByRole('button', { name: 'Try again' });
    up = true;
    fireEvent.click(again);
    expect(await screen.findByRole('heading', { level: 1, name: 'Book Camera' })).toBeTruthy();
  });
});

describe('a link that ends while its page is open', () => {
  /** The link as it stands: `end` switches it off, or gives it a new address. */
  function ending(link = linkShown(), routes: Record<string, Handler> = {}) {
    let ended = false;
    const gone = () => refused(404, 'products.link_gone');
    const live =
      (answer: Handler): Handler =>
      (request) =>
        ended ? gone() : answer(request);
    const api = visiting(link, {
      [ROUTES.link]: live(() => json(link)),
      [ROUTES.times]: live(() => json({ spans: [stretch('08:30', '12:00')] })),
      [ROUTES.items]: live(() => json(freeItems())),
      [ROUTES.ask]: gone,
      ...routes,
    });
    return { api, end: () => (ended = true) };
  }
  /** The page says so, and a keyboard goes on from there. */
  async function nowhere() {
    const heading = await screen.findByRole('heading', { level: 1, name: 'This booking link isn’t in use' });
    await waitFor(() => expect(document.activeElement).toBe(heading));
  }

  it('says so when the visitor asks', async () => {
    const { api, end } = ending();
    renderApp(PAGE, api);
    await screen.findByText('It’s free then.');
    fill('Vera', 'vera@x.example', '');
    end();
    press('Request');
    await nowhere();
    expect(screen.queryByLabelText('Your name')).toBeNull();
  });

  it('says so when they look at another day', async () => {
    const { api, end } = ending();
    renderApp(PAGE, api);
    await screen.findByText('It’s free then.');
    end();
    await setDay(screen.getByLabelText('Start day'), '2027-03-16');
    await nowhere();
  });

  it('says so in place of a category’s dialog', async () => {
    const { api, end } = ending(linkShown({ kind: 'category', name: 'Cameras', item_id: null }));
    renderApp(PAGE, api);
    fireEvent.click(await screen.findByRole('button', { name: 'Book Camera' }));
    await screen.findByRole('dialog');
    fill('Vera', 'vera@x.example', '');
    end();
    press('Request');
    await nowhere();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('keeps the page when only the item isn’t the link’s any more', async () => {
    const { api } = ending();
    renderApp(PAGE, api);
    await screen.findByText('It’s free then.');
    fill('Vera', 'vera@x.example', '');
    press('Request');
    await waitFor(() => expect(sentTo(api.requests, ROUTES.link)).toHaveLength(2));
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect((screen.getByLabelText('Your name') as HTMLInputElement).value).toBe('Vera');
  });
});

describe('a link to a category', () => {
  const category = linkShown({
    kind: 'category',
    name: 'Cameras',
    item_id: null,
    capacity: null,
    description: null,
    place: [],
  });

  it('lists what is free then, a page at a time, and asks for one in a dialog', async () => {
    const lens = freeItem({ item_id: LENS, name: 'Lens', place: ['Berlin'], left: 2, capacity: 4 });
    const api = visiting(category, {
      [ROUTES.items]: ({ body }) =>
        json(
          (body as { cursor: string | null }).cursor
            ? freeItems({ items: [lens] })
            : freeItems({ next_cursor: 'more' }),
        ),
    });
    renderApp(PAGE, api);
    const list = await screen.findByRole('list', { name: 'Free then' });
    expect(within(list).getAllByRole('listitem')).toHaveLength(1);
    press('Show more');
    await waitFor(() => expect(within(list).getAllByRole('listitem')).toHaveLength(2));
    expect(within(list).getByText('2 of 4 free')).toBeTruthy();

    press('Book Lens');
    const dialog = await screen.findByRole('dialog', { name: 'Book Lens' });
    expect(within(dialog).getByText(/Mar 15, 2027, 9:30.*10:30/)).toBeTruthy();
    fireEvent.change(within(dialog).getByLabelText('How many'), { target: { value: '2' } });
    fill();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Request' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Check your email' })).toBeTruthy();
    expect(bodyOf(api.requests, ROUTES.ask)).toMatchObject({
      item_id: LENS,
      amount: 2,
      start: '2027-03-15T08:30:00.000Z',
    });
  });

  it('says when nothing is free then, and why the time itself can’t be booked', async () => {
    let answer = freeItems({ items: [] });
    renderApp(PAGE, visiting(category, { [ROUTES.items]: () => json(answer) }));
    expect(await screen.findByText('Nothing is free then. Try another time.')).toBeTruthy();
    answer = freeItems({ items: [], issues: [{ code: 'booking.too_far_ahead', params: { max: 'P30D' } }] });
    await setDay(screen.getByLabelText('Start day'), '2027-06-01');
    expect(await screen.findByText('This booking starts too far ahead: book at most 30 days ahead.')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Have an account? Sign in' }).getAttribute('href')).toBe('/');
  });
});
