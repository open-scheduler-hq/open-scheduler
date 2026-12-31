/** My leave (M10 spec §5.3): the person's balances, their coming and waiting leave, and asking for more. */
import { createRegistry } from '@open-scheduler/core';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { balanceOut, page as onePage, quotaOut, resourceTypeOut } from './admin';
import { appMessages } from './app-texts';
import { choose } from './controls';
import { json, refused } from './fake-api';
import {
  expectLeaveWords,
  HR,
  isDryRun,
  LEAVE_WORKSPACE,
  type LeaveWorld,
  leave,
  leaveWorld,
  liveStream,
  RESOURCES,
  SICK,
  UNPAID,
  VACATION,
  VACATION_DAYS,
} from './leave';
import { personOut } from './people';
import { renderApp } from './render';

vi.mock('@open-scheduler/react', () => {
  const view = (name: string) => () => <div data-testid={name} />;
  return {
    Timeline: view('timeline'),
    BookingList: view('list'),
    BookingForm: view('form'),
    Balances: view('balances'),
  };
});
vi.mock('@open-scheduler/react/calendar', () => ({ Calendar: () => <div data-testid="calendar" /> }));

const NOW = new Date('2027-01-11T09:00:00Z');
const JAN = leave('p-alice', '2027-01-17T23:00:00Z', '2027-01-20T11:00:00Z', {
  id: 'b-jan',
  status: 'requested',
  approval_stage: 'hr',
  version: 4,
});
const FEB = leave('p-alice', '2027-01-31T23:00:00Z', '2027-02-02T23:00:00Z', { id: 'b-feb', version: 2 });
const NOW_AWAY = leave('p-alice', '2027-01-09T23:00:00Z', '2027-01-12T23:00:00Z', { id: 'b-now' });

function world(options: LeaveWorld = {}, bookings = [FEB, NOW_AWAY, JAN]) {
  return leaveWorld({
    ...options,
    more: {
      'GET /api/v1/bookings': () =>
        json({
          items: bookings,
          next_cursor: null,
          allowed: Object.fromEntries(bookings.map((item) => [item.id, ['cancel']])),
          users: [],
        }),
      ...options.more,
    },
  });
}

const rows = async () =>
  within(await screen.findByRole('list', { name: 'Upcoming and waiting' })).getAllByRole('listitem');

const cards = async () => within(await screen.findByRole('list', { name: 'Allowances' })).getAllByRole('listitem');

/** The first card of the allowance or the suggestion called `name`. */
async function card(name: string): Promise<HTMLElement> {
  const heading = (await screen.findAllByRole('heading', { level: 2, name }))[0];
  return heading?.closest('li') as HTMLElement;
}

/** What a card says, as one text. */
const said = (element: HTMLElement) => (element.textContent ?? '').replace(/\s+/g, ' ');

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW });
  window.localStorage.clear();
});
afterEach(() => vi.useRealTimers());

describe('My leave', () => {
  it('shows the person’s own balances and leave, by start, as company days', async () => {
    const api = world();
    renderApp('/o/a/leave', api);
    const [first, second, third] = await rows();
    expect(first?.textContent).toMatch(/Vacation.*Jan 10.*12, 2027.*Confirmed/);
    expect(second?.textContent).toMatch(/Jan 18.*20, 2027, to midday.*Requested.*Waiting for: HR \(2 of 2\)/);
    expect(third?.textContent).toMatch(/Feb 1.*2, 2027/);
    expect(
      within(second as HTMLElement)
        .getByRole('link', { name: 'Vacation' })
        .getAttribute('href'),
    ).toBe('/o/a/leave?booking=b-jan');
    expect(within(await card('Vacation days')).getByText('30')).toBeTruthy();
    const asked = api.requests.filter((request) => request.path.endsWith('/balances'));
    expect(asked[0]?.path).toBe('/api/v1/quotas/q-vacation/balances');
    expect(asked.every((request) => request.query.getAll('subject').join() === 'p-alice')).toBe(true);
    const query = api.requests.find((request) => request.path === '/api/v1/bookings')?.query;
    expect(query?.get('resource_id')).toBe('p-alice');
    expect(query?.get('workspace_id')).toBe(LEAVE_WORKSPACE);
    expect(query?.get('from')).toBe('2027-01-10T23:00:00.000Z');
    expect(query?.getAll('status')).toEqual(['requested', 'confirmed']);
    expect(query?.has('mine')).toBe(false);
    expectLeaveWords(screen.getByRole('main'));
  });

  it('lets them withdraw a request and cancel coming leave, but not leave that has started', async () => {
    renderApp('/o/a/leave', world());
    const [started, waiting, coming] = await rows();
    expect(within(started as HTMLElement).queryByRole('button')).toBeNull();
    expect(within(waiting as HTMLElement).getByRole('button', { name: 'Withdraw' })).toBeTruthy();
    expect(within(coming as HTMLElement).getByRole('button', { name: 'Cancel leave' })).toBeTruthy();
  });

  it.each([
    ['en', 'Upcoming and waiting', 'Ask HR to change this'],
    ['de', 'Geplant und beantragt', 'Zum Ändern bitte an die Personalabteilung wenden'],
  ] as const)('says in %s whom to ask about approved leave with no button', async (language, name, ask) => {
    const may: Record<string, string[]> = { 'b-mar': ['cancel'], 'b-apr': ['update'], 'b-may': ['update'] };
    const mar = { ...FEB, id: 'b-mar', start: '2027-02-28T23:00:00Z', end: '2027-03-02T23:00:00Z' };
    const apr = { ...FEB, id: 'b-apr', start: '2027-04-04T22:00:00Z', end: '2027-04-06T22:00:00Z' };
    // It repeats, so Leave's form can't show it.
    const repeats = { ...FEB, id: 'b-may', start: '2027-05-02T22:00:00Z', end: '2027-05-04T22:00:00Z', series_id: 's' };
    const items = [NOW_AWAY, JAN, FEB, mar, apr, repeats];
    const allowed = Object.fromEntries(items.map((item) => [item.id, may[item.id] ?? []]));
    const more = { 'GET /api/v1/bookings': () => json({ items, next_cursor: null, allowed, users: [] }) };
    renderApp('/o/a/leave', world({ language, more }));
    const list = await screen.findByRole('list', { name });
    // Not of leave that has started, nor of a request: only February's and May's are to come and without a button.
    const said = within(list)
      .getAllByRole('listitem')
      .map((row) => within(row).queryByText(ask) !== null);
    expect(said).toEqual([false, false, true, false, false, true]);
  });

  it('withdraws after a question, says so and moves the focus to the next row', async () => {
    const api = world({
      more: { 'POST /api/v1/bookings/{booking_id}/cancel': () => json({ ...JAN, status: 'cancelled', version: 5 }) },
    });
    renderApp('/o/a/leave', api);
    const waiting = (await rows())[1] as HTMLElement;
    fireEvent.click(within(waiting).getByRole('button', { name: 'Withdraw' }));
    fireEvent.click(within(waiting).getByRole('button', { name: 'Yes, withdraw it' }));
    await waitFor(async () => expect(await rows()).toHaveLength(2));
    const sent = api.requests.find((request) => request.path.endsWith('/cancel'));
    expect(sent?.path).toBe('/api/v1/bookings/b-jan/cancel');
    expect(sent?.headers.get('if-match')).toBe('"4"');
    expect(screen.getByText('Request withdrawn.')).toBeTruthy();
    await waitFor(() => expect(document.activeElement?.textContent).toBe('Cancel leave'));
  });

  it('reads the list again when the leave changed meanwhile', async () => {
    const api = world({
      more: { 'POST /api/v1/bookings/{booking_id}/cancel': () => refused(412, 'booking.stale') },
    });
    renderApp('/o/a/leave', api);
    const waiting = (await rows())[1] as HTMLElement;
    const reads = () => api.requests.filter((r) => r.method === 'GET' && r.path === '/api/v1/bookings').length;
    const before = reads();
    fireEvent.click(within(waiting).getByRole('button', { name: 'Withdraw' }));
    fireEvent.click(within(waiting).getByRole('button', { name: 'Yes, withdraw it' }));
    expect(await screen.findByText(/changed meanwhile/)).toBeTruthy();
    await waitFor(() => expect(reads()).toBeGreaterThan(before));
  });

  it('says so with nothing planned, in German too', async () => {
    renderApp('/o/a/leave', world({ language: 'de' }, []));
    expect(await screen.findByText('Nichts geplant.')).toBeTruthy();
    // The page's own button, and the one where the list would be.
    expect(screen.getAllByRole('button', { name: 'Urlaub beantragen' })).toHaveLength(2);
    expectLeaveWords(screen.getByRole('main'));
  });

  it('shows the read that failed, with a way to try again', async () => {
    renderApp('/o/a/leave', world({ more: { 'GET /api/v1/bookings': () => refused(500, 'internal') } }));
    expect(await screen.findByRole('button', { name: 'Try again' })).toBeTruthy();
  });
});

describe('the allowances', () => {
  const YEAR = { period_start: '2027-01-01', period_end: '2027-12-31' };

  it('say what is left, taken, planned and waiting, and everything that changed the allowance', async () => {
    const balance = balanceOut('p-alice', {
      ...YEAR,
      allowance: 15,
      allowance_full: 30,
      granted: 5,
      deducted: 1,
      used: 9.5,
      requested: 2,
      used_past: 3.5,
      used_future: 4,
      remaining: 9.5,
      expiring: [
        { amount: 2, on: '2027-03-31' },
        { amount: 1, on: '2027-06-30' },
      ],
    });
    renderApp('/o/a/leave', world({ more: { 'GET /api/v1/quotas/{quota_id}/balances': () => onePage([balance]) } }));
    const shown = await card('Vacation days');
    expect(said(shown)).toMatch(/^Vacation days ?2027 ?9\.5 ?of 19 days left/);
    for (const [label, value] of [
      ['Taken', '3.5'],
      ['Planned', '4'],
      ['Waiting', '2'],
    ] as const) {
      expect(within(shown).getByText(label).closest('div')?.nextElementSibling?.textContent, label).toBe(value);
    }
    expect(within(shown).getByText('Allowance: 15 days of 30 days')).toBeTruthy();
    expect(within(shown).getByText('Added: 5 days')).toBeTruthy();
    expect(within(shown).getByText('Deducted: 1 day')).toBeTruthy();
    expect(within(shown).getByText('2 days expire on Mar 31, 2027')).toBeTruthy();
    expect(within(shown).getByText('1 day expire on Jun 30, 2027')).toBeTruthy();
    expect(within(shown).getByRole('progressbar', { name: 'Vacation days' }).getAttribute('aria-valuetext')).toBe(
      'Used: 7.5 days, Requested: 2 days, 9.5 days left',
    );
  });

  it('are read out and shown in German in the words that the table of balances has', async () => {
    const balance = balanceOut('p-alice', { ...YEAR, allowance: 30, used: 5, requested: 2, remaining: 25 });
    const more = { 'GET /api/v1/quotas/{quota_id}/balances': () => onePage([balance]) };
    renderApp('/o/a/leave', world({ language: 'de', more }));
    const line = await screen.findByRole('progressbar');
    expect(screen.getAllByText('Beantragt').some((label) => label.closest('div')?.nextElementSibling)).toBe(true);
    const read = line.getAttribute('aria-valuetext');
    expect(read).toBe('Verbraucht: 3 Tage, Beantragt: 2 Tage, 25 Tage übrig');
    const { 'app.quotas.balance.used': used, 'app.quotas.balance.requested': requested } = appMessages.de;
    expect([used, requested]).toEqual(['Verbraucht', 'Beantragt']);
  });

  it('show the next leave year beside this one once something is booked in it', async () => {
    const next = { period_start: '2028-01-01', period_end: '2028-12-31' };
    let booked = 0;
    const api = world({
      more: {
        'GET /api/v1/quotas/{quota_id}/balances': (request) =>
          onePage([
            request.query.has('date')
              ? balanceOut('p-alice', { ...next, allowance: 30, used: booked, remaining: 30 - booked })
              : balanceOut('p-alice', { ...YEAR, allowance: 30, remaining: 30 }),
          ]),
      },
    });
    const first = renderApp('/o/a/leave', api);
    await waitFor(() => expect(api.requests.some((item) => item.query.get('date') === '2028-01-01')).toBe(true));
    expect(said(await card('Vacation days'))).toMatch(/2027 ?30 ?of 30 days left/);
    expect(screen.getAllByRole('heading', { level: 2, name: 'Vacation days' })).toHaveLength(1);
    first.unmount();
    booked = 4;
    renderApp('/o/a/leave', api);
    await waitFor(() => expect(screen.getAllByRole('heading', { level: 2, name: 'Vacation days' })).toHaveLength(2));
    expect(said((await cards())[1] as HTMLElement)).toMatch(/2028 ?26 ?of 30 days left/);
  });

  it('follow the changes made elsewhere: an approval changes the days left without a reload', async () => {
    const stream = liveStream();
    let left = 30;
    const items = [JAN];
    const api = world(
      {
        more: {
          'GET /api/v1/workspaces/{workspace_id}/stream': stream.handler,
          'GET /api/v1/quotas/{quota_id}/balances': () =>
            onePage([balanceOut('p-alice', { ...YEAR, allowance: 30, used: 30 - left, remaining: left })]),
        },
      },
      items,
    );
    renderApp('/o/a/leave', api);
    expect(said(await card('Vacation days'))).toMatch(/30 ?of 30 days left/);
    expect((await rows())[0]?.textContent).toMatch(/Requested/);
    await waitFor(() => expect(stream.followers()).toBe(1));
    left = 27;
    items[0] = { ...JAN, status: 'confirmed', approval_stage: null };
    // Three changes in a row are read once.
    const reads = () => api.requests.filter((request) => request.path.endsWith('/balances')).length;
    const before = reads();
    act(() => {
      for (let count = 0; count < 3; count += 1) stream.change();
    });
    await waitFor(async () => expect(said(await card('Vacation days'))).toMatch(/27 ?of 30 days left/));
    await waitFor(async () => expect((await rows())[0]?.textContent).toMatch(/Confirmed/));
    expect(reads() - before).toBeLessThanOrEqual(2); // this leave year's and the next one's
  });

  it('keep what they show, and the list too, when a change elsewhere can’t be read: it says so above it', async () => {
    const stream = liveStream();
    let fails = false;
    const api = world({
      more: {
        'GET /api/v1/workspaces/{workspace_id}/stream': stream.handler,
        'GET /api/v1/bookings': () =>
          fails
            ? refused(500, 'internal')
            : json({ items: [JAN], next_cursor: null, allowed: { 'b-jan': ['cancel'] }, users: [] }),
      },
    });
    renderApp('/o/a/leave', api);
    const withdraw = within((await rows())[0] as HTMLElement).getByRole('button', { name: 'Withdraw' });
    await waitFor(() => expect(stream.followers()).toBe(1));
    withdraw.focus();
    fails = true;
    act(() => stream.change());
    const again = await screen.findByRole('button', { name: 'Try again' });
    expect(await rows()).toHaveLength(1);
    expect(document.activeElement).toBe(withdraw);
    expect(said(await card('Next time off'))).toMatch(/Jan 18/);
    fails = false;
    fireEvent.click(again);
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull());
    expect(await rows()).toHaveLength(1);
  });

  it('let the stream go while the tab is hidden, and read once when it shows again', async () => {
    const stream = liveStream();
    const api = world({ more: { 'GET /api/v1/workspaces/{workspace_id}/stream': stream.handler } });
    const visible = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
    try {
      renderApp('/o/a/leave', api);
      await card('Vacation days');
      const opened = () => api.requests.filter((request) => request.path.endsWith('/stream')).length;
      const reads = () => api.requests.filter((request) => request.path.endsWith('/balances')).length;
      await waitFor(() => expect(opened()).toBe(1));
      visible.mockReturnValue('hidden');
      act(() => void document.dispatchEvent(new Event('visibilitychange')));
      const before = reads();
      visible.mockReturnValue('visible');
      act(() => void document.dispatchEvent(new Event('visibilitychange')));
      await waitFor(() => expect(opened()).toBe(2));
      await waitFor(() => expect(reads()).toBeGreaterThan(before));
    } finally {
      visible.mockRestore();
    }
  });

  it.each([
    ['en', 'How this comes about'],
    ['de', 'So kommt das zustande'],
  ] as const)('lead in %s to where their days are explained, but for the shared ones', async (language, text) => {
    const shared = quotaOut({ ...VACATION_DAYS, id: 'q-all', name: 'Training places', per: 'workspace' });
    const balances = () => onePage([balanceOut('p-alice', { allowance: 30, remaining: 30 })]);
    const more = { 'GET /api/v1/quotas/{quota_id}/balances': balances };
    renderApp('/o/a/leave', world({ language, quotas: [VACATION_DAYS, shared], more }));
    await screen.findByRole('heading', { level: 2, name: 'Training places' });
    // The person's own page, whose "Leave allowances" they may read.
    const link = within(await card('Vacation days')).getByRole('link', { name: text });
    expect(link.getAttribute('href')).toBe('/o/a/people/p-alice');
    expect(within(await card('Training places')).queryByRole('link')).toBeNull();
  });

  it('count every allowance here, the shared ones last, at most four until all are asked for', async () => {
    const quota = (id: string, overrides = {}) =>
      quotaOut({ ...VACATION_DAYS, id: `q-${id}`, name: `Allowance ${id}`, ...overrides });
    const quotas = [
      quota('shared', { per: 'workspace' }),
      quota('hidden'),
      quota('prototype', { prototype: true }),
      quota('account', { per: 'user' }),
      ...['1', '2', '3'].map((id) => quota(id)),
    ];
    const api = world({
      quotas,
      more: {
        'GET /api/v1/quotas/{quota_id}/balances': (request) =>
          request.params.quota_id === 'q-hidden'
            ? refused(403, 'forbidden')
            : onePage([balanceOut(request.query.get('subject') ?? '', { ...YEAR, allowance: 10, remaining: 10 })]),
      },
    });
    renderApp('/o/a/leave', api);
    const names = async () =>
      (await cards()).map((item) => within(item).getByRole('heading', { level: 2 }).textContent ?? '');
    const allowances = async () => (await names()).filter((name) => name.startsWith('Allowance'));
    await waitFor(async () =>
      expect(await allowances()).toEqual(['Allowance account', 'Allowance 1', 'Allowance 2', 'Allowance 3']),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Show all' }));
    await waitFor(async () => expect((await allowances()).at(-1)).toBe('Allowance shared'));
    expect(await allowances()).toHaveLength(5);
    const subject = (id: string) =>
      api.requests.find((request) => request.path === `/api/v1/quotas/${id}/balances`)?.query.getAll('subject');
    expect(subject('q-account')).toEqual(['u-alice']);
    expect(subject('q-1')).toEqual(['p-alice']);
    expect(subject('q-shared')).toEqual([]);
    expect(subject('q-prototype')).toBeUndefined();
    fireEvent.click(screen.getByRole('button', { name: 'Show fewer' }));
    await waitFor(async () => expect(await allowances()).toHaveLength(4));
  });

  it('leave out an allowance whose leave nobody can ask for any more, unless something is booked in it', async () => {
    const archived = [UNPAID, SICK].map((type) => ({ ...type, archived: true }));
    const quota = (id: string, type: string) =>
      quotaOut({ ...VACATION_DAYS, id: `q-${id}`, name: `Allowance ${id}`, booking_type_ids: [type] });
    const api = world({
      types: [VACATION, ...archived],
      quotas: [VACATION_DAYS, quota('unused', 't-unpaid'), quota('used', 't-sick')],
      more: {
        'GET /api/v1/quotas/{quota_id}/balances': (request) => {
          const used = request.params.quota_id === 'q-used' ? 1 : 0;
          return onePage([balanceOut('p-alice', { ...YEAR, allowance: 10, remaining: 10 - used, used })]);
        },
      },
    });
    renderApp('/o/a/leave', api);
    expect(await card('Vacation days')).toBeTruthy();
    expect(await card('Allowance used')).toBeTruthy();
    expect(screen.queryByText('Allowance unused')).toBeNull();
  });

  it('of a group are one card for each of the person’s own groups it covers, with the group’s name', async () => {
    const shared = quotaOut({
      ...VACATION_DAYS,
      id: 'q-group',
      name: 'Training days',
      per: 'group',
      group_ids: ['g-1', 'g-2', 'g-3'],
    });
    const names: Record<string, string> = { 'g-1': 'Chemistry', 'g-3': 'Physics' };
    const api = world({
      quotas: [shared],
      groups: ['g-3', 'g-1', 'g-elsewhere'],
      more: {
        'GET /api/v1/quotas/{quota_id}/balances': (request) => {
          const group = request.query.get('subject') ?? '';
          return onePage([balanceOut(group, { ...YEAR, subject_name: names[group], allowance: 10, remaining: 4 })]);
        },
      },
    });
    renderApp('/o/a/leave', api);
    await card('Training days · Chemistry');
    await card('Training days · Physics');
    const asked = api.requests.filter((request) => request.path === '/api/v1/quotas/q-group/balances');
    expect(asked.map((request) => request.query.get('subject')).sort()).toEqual(['g-1', 'g-3']);
  });

  it('say what a plugin puts in the place of the elements’ texts', async () => {
    const registry = createRegistry();
    registry.add('messages', {
      id: 'demo.en',
      plugin: 'demo',
      locale: 'en',
      entries: { 'ui.balances.granted': 'A present: {amount}' },
    });
    const balance = balanceOut('p-alice', { ...YEAR, allowance: 30, granted: 2, remaining: 32 });
    renderApp('/o/a/leave', world({ more: { 'GET /api/v1/quotas/{quota_id}/balances': () => onePage([balance]) } }), {
      plugins: { registry },
    });
    expect(await within(await card('Vacation days')).findByText('A present: 2 days')).toBeTruthy();
  });

  it('say that they couldn’t be read, with a way to try again; the leave under them is there', async () => {
    let fails = true;
    const api = world({
      more: {
        'GET /api/v1/quotas/{quota_id}/balances': () =>
          fails
            ? refused(500, 'internal')
            : onePage([balanceOut('p-alice', { ...YEAR, allowance: 30, remaining: 30 })]),
      },
    });
    renderApp('/o/a/leave', api);
    expect(await screen.findByText('The allowances couldn’t be loaded.')).toBeTruthy();
    expect(await rows()).toHaveLength(3);
    fails = false;
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(said(await card('Vacation days'))).toMatch(/30 ?of 30 days left/);
    expect(screen.queryByText('The allowances couldn’t be loaded.')).toBeNull();
  });
});

describe('the next time off', () => {
  const next = async () => said(await card('Next time off'));

  it('is the first leave that comes, in the company’s days', async () => {
    renderApp('/o/a/leave', world({}, [FEB, JAN]));
    expect(await next()).toMatch(/in 7 days ?Vacation · Jan 18.*20, 2027, to midday/);
  });

  it('isn’t “nothing planned” while the leave is still read, nor is the list empty', async () => {
    let answer = (_: Response) => {};
    const late = new Promise<Response>((resolve) => {
      answer = resolve;
    });
    const api = world({ more: { 'GET /api/v1/bookings': () => late } });
    renderApp('/o/a/leave', api);
    await screen.findByRole('heading', { level: 2, name: 'Upcoming and waiting' });
    await card('Vacation days');
    await waitFor(() => expect(api.requests.some((request) => request.query.has('resource_id'))).toBe(true));
    expect(screen.queryByText('Nothing planned yet')).toBeNull();
    expect(screen.getAllByRole('button', { name: 'Request leave' })).toHaveLength(1);
    answer(json({ items: [JAN], next_cursor: null, allowed: {}, users: [] }));
    expect(await rows()).toHaveLength(1);
    expect(await next()).toMatch(/in 7 days/);
  });

  it('isn’t followed by “everyone is in” before it’s known who is off', async () => {
    const api = world({ more: { 'GET /api/v1/workspaces/{workspace_id}/timeline': () => new Promise(() => {}) } });
    renderApp('/o/a/leave', api);
    await screen.findByRole('heading', { level: 2, name: 'Off today' });
    await waitFor(() => expect(api.requests.some((request) => request.path.endsWith('/timeline'))).toBe(true));
    await rows();
    expect(screen.queryByText('Everyone is in today.')).toBeNull();
  });

  it('is left out when the leave can’t be read again after a change: it may be what was just withdrawn', async () => {
    let read = 0;
    const answer = { items: [JAN, FEB], next_cursor: null, allowed: { 'b-jan': ['cancel'] }, users: [] };
    const api = world({
      more: {
        'GET /api/v1/bookings': () => {
          read += 1;
          return read === 1 ? json(answer) : refused(500, 'internal');
        },
        'POST /api/v1/bookings/{booking_id}/cancel': () => json({ ...JAN, status: 'cancelled', version: 5 }),
      },
    });
    renderApp('/o/a/leave', api);
    expect(await next()).toMatch(/Vacation · Jan 18/);
    const waiting = (await rows())[0] as HTMLElement;
    fireEvent.click(within(waiting).getByRole('button', { name: 'Withdraw' }));
    fireEvent.click(within(waiting).getByRole('button', { name: 'Yes, withdraw it' }));
    expect(await screen.findByText('Request withdrawn.')).toBeTruthy();
    await waitFor(() => expect(screen.queryByRole('heading', { level: 2, name: 'Next time off' })).toBeNull());
    expect(screen.queryByText(/Jan 18/)).toBeNull();
  });

  it('doesn’t say they are away on leave nobody has approved', async () => {
    renderApp('/o/a/leave', world({}, [{ ...NOW_AWAY, status: 'requested', approval_stage: 'hr' }]));
    const text = await next();
    expect(text).toMatch(/Requested ?Vacation · Jan 10.*12, 2027$/);
    expect(text).not.toContain('away');
  });

  it('says when it is now, and when there is none', async () => {
    const now = renderApp('/o/a/leave', world());
    expect(await next()).toMatch(/You’re away now ?Vacation · Jan 10.*12, 2027/);
    now.unmount();
    renderApp('/o/a/leave', world({}, []));
    expect(await next()).toMatch(/Nothing planned yet/);
  });
});

describe('days worth taking', () => {
  const MAY = {
    take: ['2027-05-07'],
    off: { from: '2027-05-06', to: '2027-05-09', days: 4 },
    holidays: ['Ascension Day'],
  };
  const JUNE = {
    take: ['2027-05-28'],
    off: { from: '2027-05-27', to: '2027-05-30', days: 4 },
    holidays: ['Corpus Christi'],
  };
  /** Alice has asked for the Tuesday of it already. */
  const FEBRUARY = {
    take: ['2027-02-02', '2027-02-03'],
    off: { from: '2027-01-30', to: '2027-02-03', days: 5 },
    holidays: ['Candlemas'],
  };

  it('name days in a row as one, and others each', async () => {
    const take = ['2027-05-03', '2027-05-04', '2027-05-07'];
    const off = { from: '2027-05-01', to: '2027-05-09', days: 9 };
    renderApp('/o/a/leave', world({ bridges: [{ take, off, holidays: ['Ascension Day'] }] }));
    expect(said(await card('Long weekend'))).toMatch(/for 3 days of leave: May 3.*4, 2027 and May 7, 2027/);
  });

  it('are suggested, each with the days to take; what is booked already isn’t', async () => {
    const api = world({ bridges: [FEBRUARY, MAY, JUNE] });
    renderApp('/o/a/leave', api);
    const shown = await card('Long weekend');
    expect(said(shown)).toMatch(/4 days off in a row ?for 1 day of leave: May 7, 2027/);
    expect(said(shown)).toMatch(/May 6.*9, 2027: Ascension Day/);
    const query = api.requests.find((request) => request.path.endsWith('/bridge-days'))?.query;
    expect(Object.fromEntries(query ?? [])).toMatchObject({
      resource: 'p-alice',
      from: '2027-01-11',
      to: '2028-01-10',
      locale: 'en',
    });
    fireEvent.click(within(shown).getByRole('button', { name: '1 more' }));
    const others = within(await screen.findByRole('menu')).getAllByRole('menuitem');
    expect(others.map((item) => said(item))).toEqual([
      expect.stringMatching(/4 days off in a row.*May 28, 2027.*May 27.*30, 2027: Corpus Christi/),
    ]);
    expect(document.body.textContent).not.toMatch(/Candlemas/);
    // One of the others opens the form too, with its days.
    fireEvent.click(others[0] as HTMLElement);
    const dialog = within(await screen.findByRole('dialog'));
    expect((dialog.getByLabelText('First day') as HTMLInputElement).value).toBe('2027-05-28');
  });

  it('aren’t suggested once more when the leave can’t be read again after a change: they may be booked', async () => {
    let read = 0;
    const api = world({
      bridges: [MAY],
      more: {
        'GET /api/v1/bookings': () => {
          read += 1;
          return read === 1
            ? json({ items: [JAN], next_cursor: null, allowed: { 'b-jan': ['cancel'] }, users: [] })
            : refused(500, 'internal');
        },
        'POST /api/v1/bookings/{booking_id}/cancel': () => json({ ...JAN, status: 'cancelled', version: 5 }),
      },
    });
    renderApp('/o/a/leave', api);
    await card('Long weekend');
    const waiting = (await rows())[0] as HTMLElement;
    fireEvent.click(within(waiting).getByRole('button', { name: 'Withdraw' }));
    fireEvent.click(within(waiting).getByRole('button', { name: 'Yes, withdraw it' }));
    await screen.findByText('Request withdrawn.');
    await waitFor(() => expect(screen.queryByRole('heading', { level: 2, name: 'Long weekend' })).toBeNull());
  });

  it('open the form filled in with them', async () => {
    renderApp('/o/a/leave', world({ bridges: [MAY] }));
    const shown = await card('Long weekend');
    expect(within(shown).queryByRole('button', { name: /more/ })).toBeNull();
    fireEvent.click(within(shown).getByRole('button', { name: 'Book these days' }));
    const dialog = within(await screen.findByRole('dialog'));
    expect((dialog.getByLabelText('First day') as HTMLInputElement).value).toBe('2027-05-07');
    expect((dialog.getByLabelText('Last day') as HTMLInputElement).value).toBe('2027-05-07');
  });

  it('are left out when they can’t be read: the rest is there', async () => {
    renderApp(
      '/o/a/leave',
      world({
        more: { 'GET /api/v1/workspaces/{workspace_id}/bridge-days': () => refused(500, 'internal') },
      }),
    );
    expect(said(await card('Vacation days'))).toMatch(/30 ?of 30 days left/);
    expect(await rows()).toHaveLength(3);
    expect(screen.queryByRole('heading', { name: 'Long weekend' })).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

describe('who is off today', () => {
  it('is listed beside the person’s own leave, with the way to the Team calendar', async () => {
    const day = { start: '2027-01-10T23:00:00Z', end: '2027-01-11T23:00:00Z' };
    const timeline = {
      bookings: [leave('p-ben', day.start, '2027-01-13T23:00:00Z')],
      private_bookings: [
        { id: 'x', resources: [{ resource_id: 'p-cleo', amount: 1 }], ...day, label: 'Away' },
      ] as never,
    };
    const app = renderApp('/o/a/leave', world({ timeline }));
    const list = await screen.findByRole('list', { name: 'Off today' });
    expect(
      within(list)
        .getAllByRole('listitem')
        .map((item) => item.textContent),
    ).toEqual(['Ben, Vacation, until Jan 13', 'Cleo, Away']);
    fireEvent.click(within(screen.getByRole('main')).getByRole('link', { name: 'Team calendar' }));
    await waitFor(() => expect(app.location()).toBe('/o/a/leave/calendar'));
  });

  it('is nobody when everyone is in', async () => {
    renderApp('/o/a/leave', world());
    expect(await screen.findByText('Everyone is in today.')).toBeTruthy();
  });
});

describe('asking for leave', () => {
  it('doesn’t wait for the people again when they were read a moment ago', async () => {
    renderApp('/o/a/leave', world({ held: HR, own: [] }));
    const record = await screen.findByRole('button', { name: 'Record leave' });
    fireEvent.click(record);
    const first = within(await screen.findByRole('dialog'));
    await first.findByLabelText('First day');
    fireEvent.click(first.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    fireEvent.click(record);
    const second = within(await screen.findByRole('dialog'));
    expect(second.queryByText('Loading…')).toBeNull();
    expect(second.getByLabelText('First day')).toBeTruthy();
  });

  async function send(api: ReturnType<typeof leaveWorld>, button: string, person?: string) {
    renderApp('/o/a/leave', api);
    fireEvent.click(await screen.findByRole('button', { name: button }));
    const dialog = within(await screen.findByRole('dialog'));
    if (person) {
      await dialog.findByRole('option', { name: person === 'p-cleo' ? 'Cleo' : 'Ben' });
      fireEvent.change(dialog.getByLabelText('For'), { target: { value: person } });
    }
    fireEvent.change(dialog.getByLabelText('First day'), { target: { value: '2027-03-01' } });
    fireEvent.click(dialog.getByRole('button', { name: /Request leave|Save/ }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  }

  it('opens the form, and reads the list again once it’s requested', async () => {
    const items = [FEB];
    const made = leave('p-alice', '2027-02-28T23:00:00Z', '2027-03-01T23:00:00Z', { id: 'b-new', status: 'requested' });
    const api = world(
      {
        more: {
          'POST /api/v1/bookings': (request) => {
            if (!isDryRun(request)) items.push(made);
            return json({ ...made, warnings: [], usage: [] }, 201);
          },
        },
      },
      items,
    );
    await send(api, 'Request leave');
    expect(await screen.findByText('Requested.')).toBeTruthy();
    await waitFor(async () => expect(await rows()).toHaveLength(2));
  });

  it('says for whom HR recorded leave', async () => {
    const made = leave('p-cleo', '2027-02-28T23:00:00Z', '2027-03-01T23:00:00Z', { id: 'b-cleo' });
    const api = world({
      held: HR,
      more: { 'POST /api/v1/bookings': () => json({ ...made, warnings: [], usage: [] }, 201) },
    });
    await send(api, 'Record leave', 'p-cleo');
    expect(await screen.findByText('Recorded for Cleo.')).toBeTruthy();
  });
});

describe('reporting sick', () => {
  // HR may call it anything: the product knows it by its id, not by its name.
  const ILL = { ...SICK, name: 'Unwell' };
  const made = leave('p-alice', '2027-01-10T23:00:00Z', '2027-01-11T23:00:00Z', {
    id: 'b-ill',
    booking_type_id: SICK.id,
  });
  const posts = (types = [VACATION, ILL], options: LeaveWorld = {}) =>
    world({
      ...options,
      types,
      more: { 'POST /api/v1/bookings': () => json({ ...made, warnings: [], usage: [] }, 201), ...options.more },
    });

  it('opens the form with sick leave for today, and sends that', async () => {
    const api = posts();
    renderApp('/o/a/leave', api);
    await rows(); // the company's day is known
    fireEvent.click(await screen.findByRole('button', { name: 'Report sick' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Report sick' }));
    expect((dialog.getByLabelText('Leave type') as HTMLInputElement).value).toBe(SICK.id);
    expect((dialog.getByLabelText('First day') as HTMLInputElement).value).toBe('2027-01-11');
    expect((dialog.getByLabelText('Last day') as HTMLInputElement).value).toBe('2027-01-11');
    fireEvent.click(dialog.getByRole('button', { name: 'Report sick' }));
    expect(await screen.findByText('Saved.')).toBeTruthy();
    const sent = api.requests.filter((r) => r.method === 'POST' && r.path === '/api/v1/bookings' && !isDryRun(r));
    expect(sent.map((request) => request.body)).toEqual([
      {
        booking_type_id: SICK.id,
        start: '2027-01-10T23:00:00.000Z',
        end: '2027-01-11T23:00:00.000Z',
        resources: [{ resource_id: 'p-alice' }],
      },
    ]);
  });

  /** Alice's own calendar, or her kind's, working from `start` on: no more is read of it than its first day. */
  const working = (starts: string[], own: string | null = 'cal-own'): LeaveWorld['more'] => ({
    'GET /api/v1/resources/{resource_id}': () => json({ ...RESOURCES[0], calendar_id: own }),
    'GET /api/v1/resource-types/{resource_type_id}': () =>
      json(resourceTypeOut({ id: 'type-person', name: 'Person', calendar_id: 'cal-kind' })),
    'GET /api/v1/calendars/{calendar_id}/working-time': (request) =>
      request.path.includes(own ?? 'cal-kind')
        ? json({
            calendar_id: own ?? 'cal-kind',
            time_zone: 'Europe/Berlin',
            working: starts.map((start) => ({
              start,
              end: new Date(Date.parse(start) + 8 * 3_600_000).toISOString(),
            })),
            non_working: [],
          })
        : refused(404, 'not_found'),
  });
  const reported = async (more: LeaveWorld['more']) => {
    const api = posts(undefined, { more });
    renderApp('/o/a/leave', api);
    await rows(); // the company's day is known
    fireEvent.click(await screen.findByRole('button', { name: 'Report sick' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Report sick' }));
    const day = (label: string) => (dialog.getByLabelText(label) as HTMLInputElement).value;
    return { api, first: day('First day'), last: day('Last day') };
  };

  // Today is Monday, January 11.
  it.each([
    ['today, when they work today', ['2027-01-11T08:00:00Z', '2027-01-12T08:00:00Z'], 'cal-own', '2027-01-11'],
    ['their next working day, when they don’t', ['2027-01-13T08:00:00Z'], 'cal-own', '2027-01-13'],
    ['the day it is there: 23:30 in UTC is after midnight', ['2027-01-13T23:30:00Z'], 'cal-own', '2027-01-14'],
    ['the next one of their kind’s calendar, without their own', ['2027-01-12T08:00:00Z'], null, '2027-01-12'],
    ['today, when no day of the next month is one', [], 'cal-own', '2027-01-11'],
  ])('starts on %s', async (_, starts, own, first) => {
    const { api, ...days } = await reported(working(starts, own));
    expect(days).toEqual({ first, last: first });
    const [read] = api.requests.filter((request) => request.path.endsWith('/working-time'));
    expect(read?.query.get('from')).toBe('2027-01-10T23:00:00.000Z');
  });

  it('starts today where their working days can’t be read', async () => {
    const days = await reported({
      ...working([]),
      'GET /api/v1/calendars/{calendar_id}/working-time': () => refused(500, 'internal'),
    });
    expect(days).toMatchObject({ first: '2027-01-11', last: '2027-01-11' });
  });

  /** Alice's working days, which nobody hears of until `answer`: a slow link. */
  const slowly = () => {
    let answer = () => {};
    const held = new Promise<void>((resolve) => {
      answer = resolve;
    });
    const days = working(['2027-01-13T08:00:00Z']);
    const read = days?.['GET /api/v1/calendars/{calendar_id}/working-time'];
    const more: LeaveWorld['more'] = {
      ...days,
      'GET /api/v1/calendars/{calendar_id}/working-time': async (request) => {
        await held;
        return read ? read(request) : refused(404, 'not_found');
      },
    };
    return { more, answer: () => answer() };
  };

  it('shows on its button that it reads the working days, and gives it the focus back at the end', async () => {
    const { more, answer } = slowly();
    renderApp('/o/a/leave', posts(undefined, { more }));
    await rows();
    const button = await screen.findByRole('button', { name: 'Report sick' });
    button.focus();
    fireEvent.click(button);
    await waitFor(() => expect(within(button).getByRole('progressbar')).toBeTruthy());
    expect(screen.queryByRole('dialog')).toBeNull();
    // As browsers take the focus from a button that is off; jsdom leaves it there, even at `blur()`.
    const other = document.body.appendChild(document.createElement('input'));
    other.focus();
    other.remove();
    expect(document.activeElement).toBe(document.body);
    answer();
    const dialog = within(await screen.findByRole('dialog', { name: 'Report sick' }));
    expect((dialog.getByLabelText('First day') as HTMLInputElement).value).toBe('2027-01-13');
    expect(within(button).queryByRole('progressbar')).toBeNull();
    fireEvent.click(dialog.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(document.activeElement).toBe(button));
  });

  it('opens with today where the working days take longer than three seconds', async () => {
    const { more, answer } = slowly();
    renderApp('/o/a/leave', posts(undefined, { more }));
    await rows();
    const button = await screen.findByRole('button', { name: 'Report sick' });
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'], now: NOW, shouldAdvanceTime: true });
    fireEvent.click(button);
    await act(() => vi.advanceTimersByTimeAsync(2_500));
    expect(screen.queryByRole('dialog')).toBeNull();
    await act(() => vi.advanceTimersByTimeAsync(600));
    const dialog = within(await screen.findByRole('dialog', { name: 'Report sick' }));
    const first = () => (dialog.getByLabelText('First day') as HTMLInputElement).value;
    expect(first()).toBe('2027-01-11');
    // The answer comes too late: the day in the form stays.
    answer();
    await act(() => vi.advanceTimersByTimeAsync(100));
    expect(first()).toBe('2027-01-11');
  });

  it.each([
    ['a form', () => screen.getByRole('button', { name: 'Request leave' })],
    ['a booking’s details', () => screen.getAllByRole('link', { name: 'Vacation' })[1]],
  ])('opens nothing over %s that the person went on to meanwhile', async (_, other) => {
    const { more, answer } = slowly();
    renderApp('/o/a/leave', posts(undefined, { more }));
    await rows();
    const button = await screen.findByRole('button', { name: 'Report sick' });
    fireEvent.click(button);
    await waitFor(() => expect(within(button).getByRole('progressbar')).toBeTruthy());
    fireEvent.click(other() as HTMLElement);
    const opened = await screen.findByRole('dialog');
    answer();
    await waitFor(() => expect(within(button).queryByRole('progressbar', { hidden: true })).toBeNull());
    expect([...document.querySelectorAll('[role="dialog"]')]).toEqual([opened]);
    expect(screen.queryByRole('dialog', { name: 'Report sick' })).toBeNull();
  });

  it('is the usual form again once another type is chosen', async () => {
    renderApp('/o/a/leave', posts());
    fireEvent.click(await screen.findByRole('button', { name: 'Report sick' }));
    const dialog = await screen.findByRole('dialog', { name: 'Report sick' });
    await choose(within(dialog).getByLabelText('Leave type'), 'Vacation');
    expect(await screen.findByRole('dialog', { name: 'Request leave' })).toBeTruthy();
    expect(within(dialog).queryByRole('button', { name: 'Report sick' })).toBeNull();
  });

  it.each([
    ['there is no such type', [VACATION], {}],
    ['it is archived', [VACATION, { ...ILL, archived: true }], {}],
    ['another type only has its name', [VACATION, { ...SICK, external_id: null, name: 'Sick leave' }], {}],
    ['they aren’t in People', [VACATION, ILL], { own: [] }],
  ] satisfies [string, (typeof SICK)[], LeaveWorld][])('isn’t offered where %s', async (_, types, options) => {
    renderApp('/o/a/leave', posts(types, options));
    await screen.findByRole('heading', { level: 2, name: 'Off today' });
    expect(screen.queryByRole('button', { name: 'Report sick' })).toBeNull();
  });

  it('is said in German', async () => {
    renderApp('/o/a/leave', posts(undefined, { language: 'de' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Krank melden' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Krank melden' }));
    expect(dialog.getByRole('button', { name: 'Krank melden' })).toBeTruthy();
  });
});

describe('someone who isn’t in People', () => {
  it('is told so, without a button that would be refused', async () => {
    renderApp('/o/a/leave', world({ own: [] }));
    expect(await screen.findByText(/You’re not in People yet/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /leave/ })).toBeNull();
    expect(screen.queryByRole('list', { name: 'Allowances' })).toBeNull();
    expect(screen.queryByRole('link', { name: 'Open People' })).toBeNull();
  });

  it('can record leave for others as HR, and gets the way to People', async () => {
    renderApp('/o/a/leave', world({ own: [], held: HR, can: ['products.people_write'] }));
    expect(await screen.findByRole('button', { name: 'Record leave' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Open People' }).getAttribute('href')).toBe('/o/a/people');
    expect(screen.queryByText(/HR can link your account/)).toBeNull();
  });

  it('adds themself in one step as who runs People, and comes back to their leave', async () => {
    const own: unknown[] = [];
    const me = personOut('p-alice', 'Alice');
    const api = world({
      held: HR,
      can: ['products.people_write'],
      more: {
        'GET /api/v1/resources': (request) =>
          json({ items: request.query.has('user_id') ? own : RESOURCES, next_cursor: null }),
        'POST /api/v1/plugins/products/people': () => json(me, 201),
        'POST /api/v1/plugins/products/people/{person_id}/link': () => {
          own.push(RESOURCES[0]);
          return json({ ...me, user_id: 'u-alice' });
        },
      },
    });
    const app = renderApp('/o/a/leave', api);
    fireEvent.click(await screen.findByRole('link', { name: 'Add yourself' }));
    expect(app.location()).toBe('/o/a/people/new?me=1');
    expect(((await screen.findByRole('textbox', { name: 'Name' })) as HTMLInputElement).value).toBe('Alice');
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    await waitFor(() => expect(app.location()).toBe('/o/a/leave'));
    expect(app.how()).toBe('POP'); // one step back: "Back" doesn't lead to the form again
    expect(await screen.findByRole('list', { name: 'Allowances' })).toBeTruthy();
    expect(screen.queryByText(/You’re not in People yet/)).toBeNull();
  });

  it('isn’t told that someone else does it before it’s known whether they may themself', async () => {
    let answer = () => {};
    const late = new Promise<void>((resolve) => {
      answer = resolve;
    });
    const directory = async () => {
      await late;
      return json({ ready: true, can: ['products.people_write'] });
    };
    const more = { 'GET /api/v1/plugins/products/directory': directory };
    renderApp('/o/a/leave', world({ own: [], held: HR, more }));
    expect(await screen.findByRole('button', { name: 'Record leave' })).toBeTruthy();
    expect(screen.queryByText(/not in People yet/)).toBeNull();
    answer();
    expect(await screen.findByRole('link', { name: 'Add yourself' })).toBeTruthy();
    expect(screen.queryByText(/HR can link your account/)).toBeNull();
  });

  it('gets the way to the first person from the form, as HR of a company with nobody in People', async () => {
    renderApp('/o/a/leave', world({ own: [], people: [], held: HR, can: ['products.people_write'] }));
    fireEvent.click(await screen.findByRole('button', { name: 'Record leave' }));
    const add = await within(screen.getByRole('dialog')).findByRole('link', { name: 'Add a person' });
    expect(add.getAttribute('href')).toBe('/o/a/people/new');
    expect(document.activeElement).toBe(add);
    // Heard with the link that has the focus: why there is no form. Once: the way out isn't described by it too.
    const why = document.getElementById(add.getAttribute('aria-describedby') ?? '');
    expect(why?.textContent).toMatch(/No one who works here is in People yet/);
    const cancel = within(screen.getByRole('dialog')).getByRole('button', { name: 'Cancel' });
    expect(cancel.getAttribute('aria-describedby')).toBeNull();
  });
});

it('says that HR decides private leave, at the manager’s step too', async () => {
  const asked = { ...JAN, booking_type_id: SICK.id, approval_stage: 'manager' };
  const stages = VACATION.approval_stages;
  const types = [VACATION, { ...SICK, approval: 'required' as const, approval_stages: stages }];
  renderApp('/o/a/leave', world({ types }, [asked]));
  expect((await rows())[0]?.textContent).toMatch(/Waiting for: HR(?! \()/);
});

describe('Describe it', () => {
  const draft = (rule: string | null) => ({
    draft: {
      booking_type_id: SICK.id,
      resources: [{ resource_id: 'p-alice' }],
      start: '2027-01-12T00:00:00+01:00',
      end: '2027-01-14T00:00:00+01:00',
      description: 'Flu',
      fields: {},
      tentative: false,
      rule,
    },
    labels: { booking_type: 'Sick leave', granularity: 'half_day', resources: { 'p-alice': 'Alice' }, fields: {} },
    question: null,
    choices: [],
    check: null,
  });

  it('is there only when the organization’s AI books', async () => {
    renderApp('/o/a/leave', world());
    await rows();
    expect(screen.queryByLabelText('Describe your leave')).toBeNull();
  });

  it('fills the form in from a sentence, and says when only the first dates were taken', async () => {
    const api = world({
      aiBooks: true,
      more: {
        'POST /api/v1/plugins/ai/bookings/propose': () => json(draft('FREQ=WEEKLY;COUNT=3')),
        'POST /api/v1/bookings': () => json({ ...FEB, warnings: [], usage: [] }, 201),
      },
    });
    renderApp('/o/a/leave', api);
    fireEvent.change(await screen.findByLabelText('Describe your leave'), { target: { value: 'flu until wednesday' } });
    fireEvent.click(screen.getByRole('button', { name: 'Go' }));
    const dialog = within(await screen.findByRole('dialog'));
    expect(dialog.getByText(/Alice: Sick leave, .*repeats.*Only the first dates were taken/)).toBeTruthy();
    expect((dialog.getByLabelText('Leave type') as HTMLSelectElement).value).toBe('t-sick');
    expect((dialog.getByLabelText('First day') as HTMLInputElement).value).toBe('2027-01-12');
    expect((dialog.getByLabelText('Last day') as HTMLInputElement).value).toBe('2027-01-13');
    expect((dialog.getByLabelText('Note') as HTMLTextAreaElement).value).toBe('Flu');
  });
});
