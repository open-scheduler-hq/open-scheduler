/** Changing leave that is there (M10 spec §5.3): from My leave and from the leave's own page, in Leave's own form. */
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { page as onePage } from './admin';
import { choose } from './controls';
import { type FakeRequest, json, refused } from './fake-api';
import { expectLeaveWords, HR, isDryRun, type LeaveWorld, leave, leaveWorld, RESOURCES, SICK, TYPES } from './leave';
import { renderApp } from './render';
import { ALL_WAYS, expectAsks, expectCloses, expectInFoot } from './ways-out';

const NOW = new Date('2027-01-11T09:00:00Z');
/** Monday to Wednesday midday, waiting for HR. */
const WAITS = leave('p-alice', '2027-01-17T23:00:00Z', '2027-01-20T11:00:00Z', {
  id: 'b-waits',
  status: 'requested',
  approval_stage: 'hr',
  description: 'Porto',
  version: 4,
});
const APPROVED = leave('p-alice', '2027-01-31T23:00:00Z', '2027-02-02T23:00:00Z', { id: 'b-approved', version: 2 });
const STARTED = leave('p-alice', '2027-01-09T23:00:00Z', '2027-01-12T23:00:00Z', { id: 'b-started' });

const FORM_EN = { first: 'First day', last: 'Last day', note: 'Note', save: 'Save changes' };

interface Options extends LeaveWorld {
  bookings?: (typeof WAITS)[];
  /** What the server lets the reader do with each. */
  allowed?: string[];
  /** The answer to a change that is sent; by default the leave as asked for. */
  answer?: (request: FakeRequest, before: typeof WAITS) => Response;
}

function world(options: Options = {}) {
  const { bookings = [WAITS], allowed = ['update', 'cancel'], answer, ...rest } = options;
  const of = (request: FakeRequest) => bookings.find((item) => item.id === request.params.booking_id) ?? WAITS;
  const written = (request: FakeRequest) => ({
    ...of(request),
    ...(request.body as object),
    warnings: [],
    usage: [
      { quota_id: 'q-vacation', subject: 'p-alice', period_start: null, period_end: null, amount: 2, remaining: 25 },
    ],
    working_time: [{ resource_id: 'p-alice', days: 2, hours: 16 }],
  });
  return leaveWorld({
    ...rest,
    more: {
      'GET /api/v1/bookings': () =>
        json({
          items: bookings,
          next_cursor: null,
          allowed: Object.fromEntries(bookings.map((item) => [item.id, allowed])),
          users: [],
        }),
      'GET /api/v1/bookings/{booking_id}': (request) => json(of(request)),
      'GET /api/v1/bookings/{booking_id}/history': () => json({ items: [], next_cursor: null, users: [] }),
      'PATCH /api/v1/bookings/{booking_id}': (request) =>
        !isDryRun(request) && answer ? answer(request, of(request)) : json(written(request)),
      ...rest.more,
    },
  });
}

type Api = ReturnType<typeof world>;
const changes = (api: Api) => api.requests.filter((request) => request.method === 'PATCH' && !isDryRun(request));
const checks = (api: Api) => api.requests.filter((request) => request.method === 'PATCH' && isDryRun(request));
const heldBy = (control: HTMLElement) => (control as HTMLInputElement).value;

/** The row's button, pressed, and the form it opens. */
async function open(name = 'Change') {
  const button = await screen.findByRole('button', { name });
  button.focus();
  fireEvent.click(button);
  return within(await screen.findByRole('dialog'));
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW });
  window.localStorage.clear();
});
afterEach(() => vi.useRealTimers());

describe('on My leave', () => {
  it('opens Leave’s form with the leave in it, and says what it comes to without counting it twice', async () => {
    const api = world();
    renderApp('/o/a/leave', api);
    const form = await open();
    expect(screen.getByRole('dialog', { name: 'Change leave' })).toBeTruthy();
    expect(heldBy(form.getByLabelText('Leave type'))).toBe('t-vacation');
    expect(heldBy(form.getByLabelText(FORM_EN.first))).toBe('2027-01-18');
    expect(heldBy(form.getByLabelText(FORM_EN.last))).toBe('2027-01-20');
    const until = within(form.getByRole('group', { name: 'On the last day' }));
    expect(until.getByRole('button', { name: 'To midday' }).getAttribute('aria-pressed')).toBe('true');
    expect(heldBy(form.getByLabelText(FORM_EN.note))).toBe('Porto');
    // Whose it is stays: there is no one to choose.
    expect(form.queryByLabelText('For')).toBeNull();
    expect(await form.findByText('2 working days')).toBeTruthy();
    expect(form.getByText('Vacation days: 2 days used, 25 days left after this')).toBeTruthy();
    // Asked of this leave, never as leave beside it.
    expect(checks(api)[0]?.path).toBe('/api/v1/bookings/b-waits');
    expect(checks(api)[0]?.body).toEqual({});
    expect(api.requests.filter((request) => request.method === 'POST')).toEqual([]);
    expectLeaveWords(screen.getByRole('dialog'));
  });

  it('sends only what differs, with its version, and says that it is changed', async () => {
    const api = world();
    renderApp('/o/a/leave', api);
    const form = await open();
    fireEvent.change(form.getByLabelText(FORM_EN.last), { target: { value: '2027-01-21' } });
    fireEvent.change(form.getByLabelText(FORM_EN.note), { target: { value: '' } });
    fireEvent.click(form.getByRole('button', { name: FORM_EN.save }));
    expect(await screen.findByText('Changed.')).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(changes(api)).toHaveLength(1);
    expect(changes(api)[0]?.path).toBe('/api/v1/bookings/b-waits');
    expect(changes(api)[0]?.headers.get('if-match')).toBe('"4"');
    expect(changes(api)[0]?.body).toEqual({ end: '2027-01-21T11:00:00.000Z', description: null });
    expect(api.requests.filter((request) => request.method === 'POST')).toEqual([]);
    await waitFor(() => expect(document.activeElement?.textContent).toBe('Change'));
  });

  it('says before and after that approved leave waits again', async () => {
    const back = { status: 'requested' as const, approval_stage: 'manager' };
    const api = world({
      bookings: [APPROVED],
      more: {
        'PATCH /api/v1/bookings/{booking_id}': (request) =>
          json({
            ...APPROVED,
            ...(request.body as object),
            ...(Object.keys(request.body as object).length > 0 ? back : {}),
            warnings: [],
            usage: [],
          }),
      },
    });
    renderApp('/o/a/leave', api);
    const form = await open();
    await waitFor(() => expect(checks(api)).toHaveLength(1));
    expect(form.queryByText('Saving sends this leave back for approval.')).toBeNull();
    fireEvent.change(form.getByLabelText(FORM_EN.last), { target: { value: '2027-02-03' } });
    expect(await form.findByText('Saving sends this leave back for approval.')).toBeTruthy();
    fireEvent.click(form.getByRole('button', { name: FORM_EN.save }));
    expect(await screen.findByText('Changed. It waits for approval again.')).toBeTruthy();
  });

  it('says so and reads the list again when somebody changed it meanwhile', async () => {
    const api = world({ answer: () => refused(412, 'booking.stale') });
    renderApp('/o/a/leave', api);
    const form = await open();
    const reads = () => api.requests.filter((r) => r.method === 'GET' && r.path === '/api/v1/bookings').length;
    const before = reads();
    fireEvent.change(form.getByLabelText(FORM_EN.note), { target: { value: 'Lisbon' } });
    fireEvent.click(form.getByRole('button', { name: FORM_EN.save }));
    expect(await screen.findByText('This leave changed meanwhile, so the list was read again.')).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
    await waitFor(() => expect(reads()).toBeGreaterThan(before));
  });

  it('keeps the form open with the rules’ refusal, in Leave’s words', async () => {
    const params = { name: 'Stocktaking', start: '2027-01-17T23:00:00Z', end: '2027-01-22T23:00:00Z' };
    const api = world({ answer: () => refused(409, 'booking.blocked', { params }) });
    renderApp('/o/a/leave', api);
    const form = await open();
    fireEvent.change(form.getByLabelText(FORM_EN.last), { target: { value: '2027-01-21' } });
    fireEvent.click(form.getByRole('button', { name: FORM_EN.save }));
    expect((await form.findByRole('alert')).textContent).toMatch(/“Stocktaking”: no leave \(Jan 18/);
    expect(heldBy(form.getByLabelText(FORM_EN.last))).toBe('2027-01-21');
  });

  it('changes leave that has started too, such as sick leave that lasts longer; cancelling it is HR’s', async () => {
    const api = world({ bookings: [STARTED] });
    renderApp('/o/a/leave', api);
    const form = await open();
    expect(screen.queryByRole('button', { name: 'Cancel leave', hidden: true })).toBeNull();
    fireEvent.change(form.getByLabelText(FORM_EN.last), { target: { value: '2027-01-13' } });
    fireEvent.click(form.getByRole('button', { name: FORM_EN.save }));
    expect(await screen.findByText('Changed.')).toBeTruthy();
    expect(changes(api)[0]?.body).toEqual({ end: '2027-01-13T23:00:00.000Z' });
  });

  it.each(ALL_WAYS)('closes by %s at once as long as nothing was changed, back at the row’s button', async (way) => {
    renderApp('/o/a/leave', world());
    const form = await open();
    expect(await form.findByText('2 working days')).toBeTruthy();
    await expectCloses(screen.getByRole('dialog'), way);
    expect(document.activeElement?.textContent).toBe('Change');
  });

  it('asks before it drops a change, also only of a half', async () => {
    renderApp('/o/a/leave', world());
    const form = await open();
    expectInFoot(screen.getByRole('dialog'), FORM_EN.save, 'Cancel');
    fireEvent.click(form.getByRole('button', { name: 'To the evening' }));
    await expectAsks(screen.getByRole('dialog'));
  });

  it('sends nothing when nothing was changed', async () => {
    const api = world();
    renderApp('/o/a/leave', api);
    const form = await open();
    fireEvent.click(form.getByRole('button', { name: FORM_EN.save }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(changes(api)).toEqual([]);
  });

  it('keeps a type nobody can ask for any more, and offers the others', async () => {
    const [vacation, ...others] = TYPES;
    const api = world({ types: [{ ...(vacation as (typeof TYPES)[number]), archived: true }, ...others] });
    renderApp('/o/a/leave', api);
    const form = await open();
    expect(heldBy(form.getByLabelText('Leave type'))).toBe('t-vacation');
    await choose(form.getByLabelText('Leave type'), 'Sick leave');
    fireEvent.click(form.getByRole('button', { name: FORM_EN.save }));
    await waitFor(() => expect(changes(api)).toHaveLength(1));
    expect(changes(api)[0]?.body).toEqual({ booking_type_id: 't-sick' });
  });

  it.each([
    ['the server doesn’t allow it', { allowed: ['cancel'] }],
    ['it repeats', { bookings: [{ ...WAITS, series_id: 's-1' }] }],
    [
      'it is several people’s',
      { bookings: [{ ...WAITS, resources: [...WAITS.resources, { resource_id: 'p-ben', amount: 1 }] }] },
    ],
    // From nine, as another form can enter it: this one would make it whole days.
    ['it isn’t in days and halves', { bookings: [{ ...WAITS, start: '2027-01-18T08:00:00Z' }] }],
  ] satisfies [string, Options][])('offers no change where %s', async (_, options) => {
    renderApp('/o/a/leave', world(options));
    await screen.findByRole('list', { name: 'Upcoming and waiting' });
    expect(screen.queryByRole('button', { name: 'Change' })).toBeNull();
  });

  it('speaks German', async () => {
    renderApp('/o/a/leave', world({ language: 'de' }));
    const form = await open('Ändern');
    expect(screen.getByRole('dialog', { name: 'Abwesenheit ändern' })).toBeTruthy();
    fireEvent.change(form.getByLabelText('Notiz'), { target: { value: 'Lissabon' } });
    fireEvent.click(form.getByRole('button', { name: 'Änderungen speichern' }));
    expect(await screen.findByText('Geändert.')).toBeTruthy();
    expectLeaveWords(screen.getByRole('main'));
  });
});

describe('on the leave’s own page', () => {
  const BEN = leave('p-ben', '2027-01-09T23:00:00Z', '2027-01-12T23:00:00Z', {
    id: 'b-ben',
    booking_type_id: SICK.id,
    version: 7,
  });

  it('lets HR change someone’s leave, also once it has started, and says whose it is', async () => {
    const api = world({ held: HR, bookings: [BEN] });
    renderApp('/o/a/bookings/b-ben', api);
    const form = await open();
    expect(await form.findByText('Ben')).toBeTruthy();
    expect(form.queryByLabelText('For')).toBeNull();
    fireEvent.change(form.getByLabelText(FORM_EN.last), { target: { value: '2027-01-13' } });
    fireEvent.click(form.getByRole('button', { name: FORM_EN.save }));
    expect(await screen.findByText('Changed.')).toBeTruthy();
    expect(changes(api)[0]?.path).toBe('/api/v1/bookings/b-ben');
    expect(changes(api)[0]?.headers.get('if-match')).toBe('"7"');
    expect(changes(api)[0]?.body).toEqual({ end: '2027-01-13T23:00:00.000Z' });
  });

  it('never tells HR of their own plans while the name of the person isn’t read', async () => {
    const params = { resource_id: 'p-ben', start: BEN.start, end: BEN.end, load: 14, capacity: 8 };
    const warnings = [{ code: 'booking.over_capacity', params, overridden: false }];
    const api = world({
      held: HR,
      bookings: [BEN],
      more: { 'PATCH /api/v1/bookings/{booking_id}': () => json({ ...BEN, warnings, usage: [] }) },
    });
    renderApp('/o/a/bookings/b-ben', api);
    await screen.findByRole('button', { name: 'Change' });
    let names = () => {};
    const waits = new Promise<void>((done) => {
      names = done;
    });
    api.route('GET /api/v1/resources', async (request) => {
      // Everyone's names; the reader's own entry is asked for by their account.
      if (request.query.has('user_id')) return onePage(RESOURCES.slice(0, 1));
      await waits;
      return onePage(RESOURCES);
    });
    const form = await open();
    await waitFor(() => expect(form.getByRole('status').getAttribute('aria-busy')).toBeNull());
    await new Promise((done) => setTimeout(done, 100));
    expect(form.queryByText(/planned on projects/)).toBeNull();
    names();
    expect(await form.findByText('Ben is planned on projects on these days: Jan 10 – 12, 2027.')).toBeTruthy();
  });

  it('says when somebody changed it meanwhile', async () => {
    renderApp('/o/a/bookings/b-waits', world({ answer: () => refused(412, 'booking.stale') }));
    const form = await open();
    fireEvent.change(form.getByLabelText(FORM_EN.note), { target: { value: 'Lisbon' } });
    fireEvent.click(form.getByRole('button', { name: FORM_EN.save }));
    expect(await screen.findByText('This leave changed meanwhile. It now shows the latest state.')).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it.each([
    ['not oneself', {}, false],
    ['HR', { held: HR }, true],
  ] satisfies [string, Options, boolean][])('lets %s cancel leave that has started', async (_, options, may) => {
    renderApp('/o/a/bookings/b-started', world({ bookings: [STARTED], ...options }));
    expect(await screen.findByRole('button', { name: 'Change' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Cancel leave' }) !== null).toBe(may);
  });

  // Only one's own approved leave: a request can be withdrawn, and HR has nobody to ask.
  const COMING = { ...APPROVED, id: 'b-coming', series_id: 's-1' };
  const ASKED: [string, Options, string | null][] = [
    ['cancelling, where it can still be changed', { bookings: [STARTED] }, 'Ask HR to cancel this'],
    ['both, where it has started and can’t', { bookings: [STARTED], allowed: [] }, 'Ask HR to change this'],
    ['both, where the server allows neither', { bookings: [COMING], allowed: ['update'] }, 'Ask HR to change this'],
    ['nothing they can do themself', { bookings: [APPROVED] }, null],
    ['no request', { allowed: [] }, null],
    ['nothing of leave that is cancelled', { bookings: [{ ...STARTED, status: 'cancelled' }], allowed: [] }, null],
    ['nothing as HR', { bookings: [STARTED], held: HR }, null],
    ['nothing of a colleague’s leave', { bookings: [BEN], allowed: [] }, null],
  ];
  it.each(ASKED)('says to ask HR for %s', async (_, options, said) => {
    const id = (options.bookings?.[0] ?? WAITS).id;
    for (const address of [`/o/a/bookings/${id}`, `/o/a/leave?booking=${id}`]) {
      const view = renderApp(address, world(options));
      expect(await screen.findByText('Leave type')).toBeTruthy();
      const details = within(screen.getByRole(address.includes('?') ? 'dialog' : 'main'));
      expect(details.queryByText(/^Ask HR/)?.textContent ?? null).toBe(said);
      view.unmount();
    }
  });

  it('says so in German, also of leave HR entered before they had an account', async () => {
    const entered = { ...STARTED, booked_for: null };
    renderApp('/o/a/bookings/b-started', world({ bookings: [entered], language: 'de' }));
    expect(await screen.findByText('Zum Stornieren bitte an die Personalabteilung wenden')).toBeTruthy();
  });

  it('keeps the page while it reads the leave again, and the focus on “Change”', async () => {
    renderApp('/o/a/bookings/b-waits', world());
    const form = await open();
    fireEvent.change(form.getByLabelText(FORM_EN.note), { target: { value: 'Lisbon' } });
    fireEvent.click(form.getByRole('button', { name: FORM_EN.save }));
    expect(await screen.findByText('Changed.')).toBeTruthy();
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(document.activeElement?.textContent).toBe('Change'));
    await new Promise((done) => setTimeout(done, 100));
    expect(document.activeElement?.textContent).toBe('Change');
  });

  it('offers no change where the server doesn’t allow it', async () => {
    renderApp('/o/a/bookings/b-waits', world({ allowed: ['cancel'] }));
    expect(await screen.findByRole('button', { name: 'Cancel leave' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Change' })).toBeNull();
  });

  it.each(['cancelled', 'declined'] as const)(
    'offers none for leave that is %s, which the server would refuse',
    async (status) => {
      renderApp('/o/a/bookings/b-started', world({ bookings: [{ ...STARTED, status }], held: HR }));
      expect(await screen.findByText(status === 'declined' ? 'Declined' : 'Cancelled')).toBeTruthy();
      await waitFor(() => expect(document.querySelector('main [aria-busy="true"]')).toBeNull());
      expect(screen.queryByRole('button', { name: 'Change' })).toBeNull();
    },
  );

  it('says so when what the form needs can’t be read', async () => {
    const api = world();
    renderApp('/o/a/bookings/b-waits', api);
    const button = await screen.findByRole('button', { name: 'Change' });
    api.route('GET /api/v1/quotas', () => refused(500, 'internal'));
    fireEvent.click(button);
    const dialog = await screen.findByRole('dialog', { name: 'Change leave' });
    expect(within(dialog).getByRole('button', { name: 'Try again' })).toBeTruthy();
    expectInFoot(dialog, 'Cancel');
    api.route('GET /api/v1/quotas', () => onePage([]));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Try again' }));
    expect(await screen.findByLabelText(FORM_EN.first)).toBeTruthy();
  });
});
