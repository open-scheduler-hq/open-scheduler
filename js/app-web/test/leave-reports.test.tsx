/** Leave's Reports (M10 spec §5.3, §3.10): each person's leave year in numbers that add up, and the CSV file of it. */
import type { Schemas } from '@open-scheduler/core';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type ReportRow, reportCsv, reportRow } from '../src/products/leave/reports';
import { balanceOut } from './admin';
import { choose, chosen, mouse } from './controls';
import { json } from './fake-api';
import { expectLeaveWords, HR, type LeaveWorld, leaveWorld, NODES, RESOURCES, VACATION_DAYS } from './leave';
import { renderApp } from './render';

const downloads: { blob: Blob; name: string }[] = [];
vi.mock('@open-scheduler/elements/plugins', async (original) => ({
  ...(await original<object>()),
  saveDownload: (blob: Blob, name: string) => downloads.push({ blob, name }),
}));
vi.mock('@open-scheduler/react', () => {
  const view = (name: string) => () => <div data-testid={name} />;
  return { Timeline: view('timeline'), BookingList: view('list'), BookingForm: view('form'), Balances: view('b') };
});
vi.mock('@open-scheduler/react/calendar', () => ({ Calendar: () => <div data-testid="calendar" /> }));

type BalanceOut = Schemas['BalanceOut'];
const BALANCES = 'GET /api/v1/quotas/{quota_id}/balances';
const ALICE = balanceOut('p-alice', {
  allowance: 30,
  granted: 7,
  carried_over: 5,
  deducted: 1,
  used: 8,
  used_past: 3,
  used_future: 4,
  requested: 1,
  remaining: 28,
});
const BEN = balanceOut('p-ben', { allowance: 13, allowance_full: 30, remaining: 13 });
const CLEO = balanceOut('p-cleo', { allowance: 30, remaining: 30 });
const DAN = balanceOut('p-dan', { allowance: 30, remaining: 30 });

/** Every balance on a page of its own, so a page that reads only the first shows one person. */
function world(items: BalanceOut[] = [ALICE, BEN, CLEO, DAN], options: LeaveWorld = {}) {
  return leaveWorld({
    held: HR,
    ...options,
    more: {
      [BALANCES]: (request) => {
        const at = Number(request.query.get('cursor') ?? 0);
        return json({ items: items.slice(at, at + 1), next_cursor: at + 1 < items.length ? String(at + 1) : null });
      },
      'GET /api/v1/plugins/products/people': () =>
        json({
          items: [{ id: 'p-alice', name: 'Alice', fields: { email: 'alice@x.example' } }],
          next_cursor: null,
        }),
      ...options.more,
    },
  });
}

const cells = (name: string) =>
  within(screen.getByRole('link', { name }).closest('tr') as HTMLElement)
    .getAllByRole('cell')
    .map((cell) => cell.textContent);
const headers = () => screen.getAllByRole('columnheader').map((header) => header.textContent);
const dates = (api: ReturnType<typeof leaveWorld>) =>
  api.requests.filter((request) => request.path.endsWith('/balances')).map((request) => request.query.get('date'));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2027-07-05T09:00:00Z') });
  downloads.length = 0;
  window.localStorage.clear();
});
afterEach(() => vi.useRealTimers());

const row = (overrides: Partial<ReportRow> = {}): ReportRow => ({
  personId: 'p-alice',
  person: 'Alice',
  email: 'alice@x.example',
  team: 'Engineering',
  quotaId: 'q-vacation',
  quota: 'Vacation days',
  allowance: 30,
  full: null,
  carriedOver: 0,
  adjusted: 0,
  taken: 0,
  planned: 0,
  requested: 0,
  remaining: 30,
  unusable: 0,
  ...overrides,
});

describe('reportRow', () => {
  const person = { id: 'p-alice', name: 'Alice', team: null, teamNode: null, userId: null, activeUntil: null };

  it('splits what was added into carried over and adjusted', () => {
    expect(reportRow(person, VACATION_DAYS, ALICE, '')).toMatchObject({
      allowance: 30,
      carriedOver: 5,
      adjusted: 1,
      taken: 3,
      planned: 4,
      requested: 1,
      remaining: 28,
      unusable: 0,
    });
  });

  it('says what has expired, so each row adds up', () => {
    // 5 carried over, 2 of them used before the rest expired: 3 are gone.
    const expired = balanceOut('p-alice', {
      allowance: 30,
      granted: 5,
      carried_over: 5,
      used: 2,
      used_past: 2,
      used_future: 0,
      remaining: 30,
    });
    const found = reportRow(person, VACATION_DAYS, expired, '');
    expect(found.unusable).toBe(3);
    expect(
      (found.allowance ?? 0) + found.carriedOver + found.adjusted - found.taken - found.planned - found.requested,
    ).toBe(found.remaining + found.unusable);
  });

  it('keeps halves exact', () => {
    const halves = balanceOut('p-alice', { allowance: 0.3, used: 0.1, used_past: 0.1, remaining: 0.2 });
    expect(reportRow(person, VACATION_DAYS, halves, '').unusable).toBe(0);
  });
});

describe('Reports', () => {
  it('shows everyone’s year, every page of it, and pro-rated allowances of the full one', async () => {
    renderApp('/o/a/leave/reports', world());
    await screen.findByRole('link', { name: 'Dan' });
    expect(headers()).toEqual([
      'Person',
      'Team',
      'Allowance',
      'Carried over',
      'Adjusted',
      'Taken',
      'Planned',
      'Requested',
      'Remaining',
    ]);
    expect(cells('Alice')).toEqual(['Alice', 'Engineering', '30', '5', '1', '3', '4', '1', '28']);
    expect(cells('Ben')[2]).toBe('13 of 30');
    expect(screen.getByRole('link', { name: 'Alice' }).getAttribute('href')).toBe('/o/a/people/p-alice');
    expectLeaveWords(screen.getByRole('main'));
  });

  it('adds the column of what can’t be used now only when there is some', async () => {
    renderApp('/o/a/leave/reports', world([{ ...ALICE, remaining: 25 }, BEN]));
    await screen.findByRole('link', { name: 'Ben' });
    expect(headers().slice(-2)).toEqual(['Not usable now', 'Remaining']);
    expect(cells('Alice').slice(-2)).toEqual(['3', '25']);
  });

  it('reads this year as of today, last year at its end and next year at its start', async () => {
    const march = { ...VACATION_DAYS, year_start_month: 3 };
    const api = world([ALICE], { quotas: [march] });
    renderApp('/o/a/leave/reports', api);
    await screen.findByRole('link', { name: 'Alice' });
    expect(dates(api)).toEqual([null]);
    const year = screen.getByLabelText('Leave year') as HTMLSelectElement;
    expect([...year.options].map((option) => option.textContent)).toEqual([
      'Mar 2026 – Feb 2027',
      'Mar 2027 – Feb 2028',
      'Mar 2028 – Feb 2029',
    ]);
    fireEvent.change(year, { target: { value: 'last' } });
    await waitFor(() => expect(dates(api).at(-1)).toBe('2027-02-28'));
    fireEvent.change(year, { target: { value: 'next' } });
    await waitFor(() => expect(dates(api).at(-1)).toBe('2028-03-01'));
  });

  it('shows the year and the team picked with a mouse', async () => {
    mouse();
    const api = world();
    renderApp('/o/a/leave/reports', api);
    await screen.findByRole('link', { name: 'Dan' });
    expect(chosen(screen.getByLabelText('Leave year'))).toBe('2027');
    await choose(screen.getByLabelText('Leave year'), '2026');
    await waitFor(() => expect(dates(api).at(-1)).toBe('2026-12-31'));
    await screen.findByRole('link', { name: 'Dan' });
    await choose(screen.getByLabelText('Team'), 'Engineering');
    expect(screen.queryByRole('link', { name: 'Dan' })).toBeNull();
    expect(screen.getByRole('link', { name: 'Ben' })).toBeTruthy();
  });

  it('keeps the year and the team in its address: Back from a person leads to the same report', async () => {
    const { location, go } = renderApp('/o/a/leave/reports', world());
    await screen.findByRole('link', { name: 'Dan' });
    fireEvent.change(screen.getByLabelText('Leave year'), { target: { value: 'last' } });
    await screen.findByRole('link', { name: 'Dan' });
    fireEvent.change(screen.getByLabelText('Team'), { target: { value: 'none' } });
    await waitFor(() => expect(location()).toBe('/o/a/leave/reports?year=last&team=none'));
    fireEvent.click(await screen.findByRole('link', { name: 'Dan' }));
    await waitFor(() => expect(location()).toBe('/o/a/people/p-dan'));
    await go(-1);
    await screen.findByRole('link', { name: 'Dan' });
    expect((screen.getByLabelText('Leave year') as HTMLSelectElement).value).toBe('last');
    expect((screen.getByLabelText('Team') as HTMLSelectElement).value).toBe('none');
    expect(screen.queryByRole('link', { name: 'Ben' })).toBeNull();
  });

  it('starts as ever with an address that says nothing', async () => {
    const api = world();
    const { location } = renderApp('/o/a/leave/reports?year=toString&team=gone', api);
    expect(await screen.findByRole('link', { name: 'Dan' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Ben' })).toBeTruthy();
    expect((screen.getByLabelText('Leave year') as HTMLSelectElement).value).toBe('this');
    expect((screen.getByLabelText('Team') as HTMLSelectElement).value).toBe('');
    // What the page starts with isn't written.
    fireEvent.change(screen.getByLabelText('Leave year'), { target: { value: 'next' } });
    await waitFor(() => expect(location()).toBe('/o/a/leave/reports?year=next&team=gone'));
    fireEvent.change(screen.getByLabelText('Leave year'), { target: { value: 'this' } });
    await screen.findByRole('link', { name: 'Dan' });
    fireEvent.change(screen.getByLabelText('Team'), { target: { value: 'none' } });
    fireEvent.change(screen.getByLabelText('Team'), { target: { value: '' } });
    await waitFor(() => expect(location()).toBe('/o/a/leave/reports'));
  });

  it('keeps who left in the year they worked in', async () => {
    const olga = { ...RESOURCES[0], id: 'p-olga', name: 'Olga', user_id: null, active_until: '2026-05-31' };
    const more: LeaveWorld['more'] = {
      'GET /api/v1/resources': (request) =>
        json({ items: request.query.has('user_id') ? [] : [...RESOURCES, olga], next_cursor: null }),
      'GET /api/v1/workspaces/{workspace_id}/nodes': () =>
        json([...NODES, { ...NODES[2], id: 'n-olga', resource_id: 'p-olga' }]),
    };
    renderApp('/o/a/leave/reports', world([ALICE, balanceOut('p-olga', { allowance: 13 })], { more }));
    await screen.findByRole('link', { name: 'Alice' });
    expect(screen.queryByRole('link', { name: 'Olga' })).toBeNull();
    fireEvent.change(screen.getByLabelText('Leave year'), { target: { value: 'last' } });
    expect(await screen.findByRole('link', { name: 'Olga' })).toBeTruthy();
  });

  it('exports the rows it shows: a team’s, with their email', async () => {
    renderApp('/o/a/leave/reports', world());
    await screen.findByRole('link', { name: 'Dan' });
    fireEvent.change(screen.getByLabelText('Team'), { target: { value: 'n-eng' } });
    expect(screen.queryByRole('link', { name: 'Cleo' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Export CSV' }));
    await waitFor(() => expect(downloads).toHaveLength(1));
    expect(downloads[0]?.name).toBe('leave-2027-01-01.csv');
    const lines = new TextDecoder('utf-8', { ignoreBOM: true })
      .decode(await downloads[0]?.blob.arrayBuffer())
      .split('\r\n');
    expect(lines[0]).toBe(
      '﻿Person,Email,Team,Allowance,Full allowance,Carried over,Adjusted,Taken,Planned,Requested,Remaining',
    );
    expect(lines.slice(1)).toEqual([
      'Alice,alice@x.example,Engineering,30,,5,1,3,4,1,28',
      'Ben,,Engineering,13,30,0,0,0,0,0,13',
      '',
    ]);
  });

  it('names the allowance when there are several', async () => {
    const training = { ...VACATION_DAYS, id: 'q-training', name: 'Training days', booking_type_ids: ['t-unpaid'] };
    renderApp('/o/a/leave/reports', world([ALICE], { quotas: [VACATION_DAYS, training] }));
    expect(await screen.findAllByRole('link', { name: 'Alice' })).toHaveLength(2);
    expect(headers()[2]).toBe('Type of allowance');
    expect(screen.getByText('Training days')).toBeTruthy();
  });

  it('keeps two allowances of one name apart, in the file too', async () => {
    const twin = { ...VACATION_DAYS, id: 'q-twin', external_id: null, booking_type_ids: ['t-unpaid'] };
    renderApp('/o/a/leave/reports', world([ALICE], { quotas: [VACATION_DAYS, twin] }));
    expect(await screen.findAllByRole('link', { name: 'Alice' })).toHaveLength(2);
    fireEvent.click(screen.getByRole('button', { name: 'Export CSV' }));
    const [head, first, second] = (await downloads[0]?.blob.text())?.split('\r\n') ?? [];
    expect(head).toContain('Team,Type of allowance,Allowance');
    expect(first).toBe(second);
    expect(first).toContain('Engineering,Vacation days,30');
  });

  it('leaves out an allowance in a year that was over before it was made, unless something counts there', async () => {
    const training = {
      ...VACATION_DAYS,
      id: 'q-training',
      name: 'Training days',
      external_id: null,
      booking_type_ids: ['t-unpaid'],
      created_at: '2027-03-01T00:00:00Z',
    };
    const vacation = { ...VACATION_DAYS, created_at: '2027-02-01T00:00:00Z' };
    const used = { ...balanceOut('p-ben', { allowance: 5, remaining: 3 }), used: 2, used_past: 2 };
    const balances = (request: { params: Record<string, string>; query: URLSearchParams }) =>
      json({
        items: request.params.quota_id === 'q-training' ? [CLEO, used] : [CLEO, BEN],
        next_cursor: null,
      });
    const api = world([], { quotas: [vacation, training], more: { [BALANCES]: balances } });
    renderApp('/o/a/leave/reports?year=last', api);
    expect(await screen.findAllByRole('link', { name: 'Ben' })).toHaveLength(2);
    expect(screen.getAllByRole('link', { name: 'Cleo' })).toHaveLength(1);
    fireEvent.change(screen.getByLabelText('Leave year'), { target: { value: 'this' } });
    await waitFor(() => expect(screen.getAllByRole('link', { name: 'Cleo' })).toHaveLength(2));
  });

  it('takes the day an allowance was made on as the company’s, not Greenwich’s', async () => {
    const training = {
      ...VACATION_DAYS,
      id: 'q-training',
      name: 'Training days',
      external_id: null,
      booking_type_ids: ['t-unpaid'],
      created_at: '2026-12-31T23:30:00Z', // New Year’s Day in Berlin
    };
    const api = world([], {
      quotas: [VACATION_DAYS, training],
      more: { [BALANCES]: () => json({ items: [CLEO], next_cursor: null }) },
    });
    renderApp('/o/a/leave/reports?year=last', api);
    expect(await screen.findAllByRole('link', { name: 'Cleo' })).toHaveLength(1);
  });

  it('leads to adding people where nobody is in the plan, but only those who may add them', async () => {
    const first = renderApp('/o/a/leave/reports', world([], { people: [], can: ['products.people_write'] }));
    const add = await screen.findByRole('link', { name: 'Add a person' });
    expect(add.getAttribute('href')).toBe('/o/a/people/new');
    first.unmount();
    renderApp('/o/a/leave/reports', world([], { people: [] }));
    expect(await screen.findByText('Nobody to show.')).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'Add a person' })).toBeNull();
  });

  it('says so without any allowance', async () => {
    renderApp('/o/a/leave/reports', world([], { quotas: [], language: 'de' }));
    expect(await screen.findByText(/Es gibt keine Ansprüche/)).toBeTruthy();
    expectLeaveWords(screen.getByRole('main'));
  });
});

describe('reportCsv', () => {
  const t = (code: string) => code.replace('app.leave.reports.', '');

  it('is a German spreadsheet’s in German: semicolons, decimal commas, a name with one quoted', () => {
    const lines = reportCsv([row({ person: 'Müller; Jo', remaining: 12.5 })], 'de', t).split('\r\n');
    expect(lines[0]?.split(';')).toHaveLength(11);
    expect(lines[1]).toBe('"Müller; Jo";alice@x.example;Engineering;30;;0;0;0;0;0;12,5');
  });

  it('never gives a spreadsheet a formula, and leaves negative numbers numbers', () => {
    const lines = reportCsv([row({ person: '=HYPERLINK("x")', team: '-1+1', remaining: -2 })], 'en', t).split('\r\n');
    expect(lines[1]).toBe('"\'=HYPERLINK(""x"")",alice@x.example,\'-1+1,30,,0,0,0,0,0,-2');
  });

  it('has the two columns that only some reports need', () => {
    const rows = [row({ unusable: 3 }), row({ quotaId: 'q-training', quota: 'Training days' })];
    expect(reportCsv(rows, 'en', t).split('\r\n')[0]).toBe(
      'person,email,team,quota,allowance,full,carriedOver,adjusted,taken,planned,requested,unusable,remaining',
    );
  });
});
