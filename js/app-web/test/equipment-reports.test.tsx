/**
 * Equipment & rooms' Reports (M10 spec §6.3): each item's and category's use over a period, from the core's
 * utilization by month, weighted by capacity; out of service and closed said in words; and the CSV file of it.
 */
import type { Schemas } from '@open-scheduler/core';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { dayIn, dayStart, nextDay } from '../src/admin/zoned';
import { forbiddenIn } from '../src/products/equipment/admin-words';
import { type ReportLine, reportCsv } from '../src/products/equipment/reports';
import { periodOf } from '../src/reads/period';
import { resourceOut } from './admin';
import { choose, mouse, setDay } from './controls';
import { EQUIPMENT_WORKSPACE } from './equipment';
import { ADMIN_NODES, ADMIN_RESOURCES, adminWorld, pageText, resourcesAnswer } from './equipment-admin';
import { type FakeRequest, type Handler, json } from './fake-api';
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

type Value = Schemas['UtilizationValueOut'];

/** A month the item was open `present` hours, `booked` of them a share of its capacity (`available`: what was left). */
const working = (present: number, booked: number, available = present): Value => ({
  state: 'working',
  present,
  available,
  booked,
  ratio: booked / available,
  peak: null,
  tentative: 0,
});
const AWAY: Value = { state: 'away', present: 0, available: 0, booked: 0, ratio: null, peak: 1, tentative: 0 };
const OFF: Value = { state: 'off', present: 0, available: 0, booked: 0, ratio: null, peak: null, tentative: 0 };

/** A one-unit loan item in the lab, and a second instrument there. */
const PROJECTOR = resourceOut({ id: 'r-projector', name: 'Projector', resource_type_id: 'rt-loan' });
const SPECTROMETER = resourceOut({ id: 'r-spectrometer', name: 'Spectrometer', resource_type_id: 'rt-instrument' });
const RESOURCES = [...ADMIN_RESOURCES, PROJECTOR, SPECTROMETER];
const NODES: Schemas['NodeOut'][] = [
  ...ADMIN_NODES,
  ...[PROJECTOR, SPECTROMETER].map((item, index) => ({
    id: `n-${item.id}`,
    workspace_id: EQUIPMENT_WORKSPACE,
    parent_id: 'n-lab',
    resource_id: item.id,
    label: null,
    position: 2 + index,
  })),
];
const CAPACITY = new Map(RESOURCES.map((resource) => [resource.id, Number(resource.capacity)]));

/** The core's utilization: each resource's months, in the tree's order, the account's too. */
function utilization(values: Record<string, Value[]>): Handler {
  return (request: FakeRequest) => {
    const months = Math.max(...Object.values(values).map((list) => list.length));
    const window = { start: request.query.get('from'), end: request.query.get('to') };
    return json({
      step: 'month',
      time_zone: 'Europe/Berlin',
      buckets: Array.from({ length: months }, () => window),
      resources: Object.entries(values).map(([id, list]) => ({
        resource_id: id,
        capacity: CAPACITY.get(id) ?? 1,
        capacity_unit: '',
        capacity_unit_texts: {},
        values: list,
      })),
    });
  };
}

/** November: two of the laptop's five units all month, the projector all month, the microscope a quarter of it. */
const NOVEMBER: Record<string, Value[]> = {
  'r-microscope': [working(160, 40)],
  'r-old': [working(160, 0)],
  'r-laptop': [working(160, 64)],
  'r-projector': [working(160, 160)],
  'r-spectrometer': [working(160, 0)],
  'r-anna': [working(160, 160)],
  'r-ada': [working(200, 50)],
};

function world(values: Record<string, Value[]> = NOVEMBER, language: 'en' | 'de' = 'en') {
  return adminWorld({
    language,
    more: {
      'GET /api/v1/workspaces/{workspace_id}/nodes': () => json(NODES),
      'GET /api/v1/resources': resourcesAnswer(RESOURCES),
      'GET /api/v1/workspaces/{workspace_id}/utilization': utilization(values),
    },
  });
}

/** The reads by month; those by day are `dayReads`. */
const reads = (api: ReturnType<typeof world>) =>
  api.requests
    .filter((request) => request.path.endsWith('/utilization') && request.query.get('step') === 'month')
    .map((request) => Object.fromEntries(request.query));

/** Each row's cells, by its first two: the category's row says "All items". */
const rows = () =>
  screen
    .getAllByRole('row')
    .slice(1)
    .map((row) =>
      within(row)
        .getAllByRole('cell')
        .map((cell) => cell.textContent),
    );
const rowOf = (category: string, item: string) => rows().find((cells) => cells[0] === category && cells[1] === item);
const shown = () => screen.findByRole('table');

beforeEach(() => {
  // Dec 15, 2026, in Berlin as in UTC.
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-15T09:00:00Z') });
  downloads.length = 0;
  window.localStorage.clear();
});
afterEach(() => vi.useRealTimers());

describe('periodOf', () => {
  it('gives last month whole, and this month, quarter and year until today', () => {
    expect(periodOf('lastMonth', '2026-12-15')).toEqual({ first: '2026-11-01', last: '2026-11-30' });
    expect(periodOf('lastMonth', '2027-01-01')).toEqual({ first: '2026-12-01', last: '2026-12-31' });
    expect(periodOf('thisMonth', '2026-12-15')).toEqual({ first: '2026-12-01', last: '2026-12-15' });
    expect(periodOf('thisQuarter', '2026-12-15')).toEqual({ first: '2026-10-01', last: '2026-12-15' });
    expect(periodOf('thisYear', '2026-12-15')).toEqual({ first: '2026-01-01', last: '2026-12-15' });
  });

  it('gives last quarter and last year whole', () => {
    expect(periodOf('lastQuarter', '2026-12-15')).toEqual({ first: '2026-07-01', last: '2026-09-30' });
    expect(periodOf('lastQuarter', '2027-02-10')).toEqual({ first: '2026-10-01', last: '2026-12-31' });
    expect(periodOf('lastYear', '2026-12-15')).toEqual({ first: '2025-01-01', last: '2025-12-31' });
    expect(periodOf('lastMonth', '2024-03-31')).toEqual({ first: '2024-02-01', last: '2024-02-29' });
  });
});

describe('Reports', () => {
  it('reads last month in Equipment’s zone, by month, once', async () => {
    const api = world();
    renderApp('/o/a/equipment/reports', api);
    await shown();
    expect(reads(api)).toEqual([{ from: '2026-10-31T23:00:00.000Z', to: '2026-11-30T23:00:00.000Z', step: 'month' }]);
    expect((screen.getByLabelText('Period') as HTMLSelectElement).value).toBe('lastMonth');
    expect(screen.getByText('Nov 1 – 30, 2026')).toBeTruthy();
  });

  it('reads each period until the start of tomorrow in Equipment’s zone, not the browser’s', async () => {
    // Half past midnight on New Year’s Day in Berlin, still Dec 31 in UTC.
    vi.setSystemTime(new Date('2026-12-31T23:30:00Z'));
    const api = world();
    renderApp('/o/a/equipment/reports', api);
    await shown();
    const period = screen.getByLabelText('Period');
    const expected = {
      lastMonth: ['2026-11-30T23:00:00.000Z', '2026-12-31T23:00:00.000Z'],
      thisMonth: ['2026-12-31T23:00:00.000Z', '2027-01-01T23:00:00.000Z'],
      thisQuarter: ['2026-12-31T23:00:00.000Z', '2027-01-01T23:00:00.000Z'],
      thisYear: ['2026-12-31T23:00:00.000Z', '2027-01-01T23:00:00.000Z'],
      lastQuarter: ['2026-09-30T22:00:00.000Z', '2026-12-31T23:00:00.000Z'],
      lastYear: ['2025-12-31T23:00:00.000Z', '2026-12-31T23:00:00.000Z'],
    };
    expect([...(period as HTMLSelectElement).options].map((option) => option.textContent)).toEqual([
      'Last month',
      'This month',
      'This quarter',
      'This year',
      'Last quarter',
      'Last year',
      'Other dates',
    ]);
    for (const [choice, [from, to]] of Object.entries(expected)) {
      fireEvent.change(period, { target: { value: choice } });
      await waitFor(() => expect(reads(api).at(-1)).toEqual({ from, to, step: 'month' }));
    }
  });

  it('reads other dates, the last one included, and says at the field what can’t be read', async () => {
    const api = world();
    renderApp('/o/a/equipment/reports', api);
    await shown();
    fireEvent.change(screen.getByLabelText('Period'), { target: { value: 'custom' } });
    // It starts at the period chosen before.
    const first = screen.getByLabelText('First day') as HTMLInputElement;
    const last = screen.getByLabelText('Last day') as HTMLInputElement;
    expect([first.value, last.value]).toEqual(['2026-11-01', '2026-11-30']);
    fireEvent.change(first, { target: { value: '2026-03-01' } });
    fireEvent.change(last, { target: { value: '2026-03-31' } });
    // Summer time starts on Mar 29.
    await waitFor(() =>
      expect(reads(api).at(-1)).toEqual({
        from: '2026-02-28T23:00:00.000Z',
        to: '2026-03-31T22:00:00.000Z',
        step: 'month',
      }),
    );
    // The results are named after the days they are of, not “Other dates”.
    expect(screen.getByRole('group', { name: /^Mar 1\s–\s31, 2026$/ })).toBeTruthy();
    let before = reads(api).length;

    fireEvent.change(last, { target: { value: '2026-02-27' } });
    expect(await screen.findByText('The last day can’t be before the first.')).toBeTruthy();
    expect(last.getAttribute('aria-invalid')).toBe('true');
    expect(screen.queryByRole('table')).toBeNull();
    expect((screen.getByRole('button', { name: 'Export CSV' }) as HTMLButtonElement).disabled).toBe(true);
    expect(reads(api)).toHaveLength(before);

    fireEvent.change(first, { target: { value: '2025-03-01' } });
    await waitFor(() => expect(reads(api)).toHaveLength(before + 1));
    before = reads(api).length;
    // 401 days.
    fireEvent.change(last, { target: { value: '2026-04-05' } });
    const tooLong = await screen.findByText('At most 400 days at a time.');
    expect(last.getAttribute('aria-describedby')).toBe(tooLong.id);
    expect(reads(api)).toHaveLength(before);
    // 400 days are read.
    fireEvent.change(last, { target: { value: '2026-04-04' } });
    await waitFor(() => expect(reads(api)).toHaveLength(before + 1));
    expect(reads(api).at(-1)).toMatchObject({ from: '2025-02-28T23:00:00.000Z', to: '2026-04-04T22:00:00.000Z' });
    expect(screen.queryByText('At most 400 days at a time.')).toBeNull();
  });

  it('reads other dates typed with a mouse', async () => {
    mouse();
    const api = world();
    renderApp('/o/a/equipment/reports', api);
    await shown();
    await choose(screen.getByLabelText('Period'), 'Other dates');
    await setDay(screen.getByLabelText('First day'), '2026-10-01');
    await setDay(screen.getByLabelText('Last day'), '2026-10-31');
    await waitFor(() =>
      expect(reads(api).at(-1)).toEqual({
        from: '2026-09-30T22:00:00.000Z',
        to: '2026-10-31T23:00:00.000Z',
        step: 'month',
      }),
    );
  });

  it('shows a five-unit item with two booked all month at 40 %, and its category weighted by capacity', async () => {
    renderApp('/o/a/equipment/reports', world());
    await shown();
    expect(screen.getAllByRole('columnheader').map((header) => header.textContent)).toEqual([
      'Category',
      'Item',
      'Open hours',
      'Booked hours (all units)',
      'Use',
    ]);
    // Categories by name, each one's row first, then its items by name; the account isn't an item.
    expect(rows().map((cells) => cells.slice(0, 2).join(' / '))).toEqual([
      'Instruments / All items',
      'Instruments / Microscope',
      'Instruments / Spectrometer',
      'Loan items / All items',
      'Loan items / Laptop',
      'Loan items / Projector',
      'Meeting rooms / All items',
      'Meeting rooms / Room Ada',
    ]);
    expect(rowOf('Loan items', 'Laptop')).toEqual(['Loan items', 'Laptop', '160', '320', '40%']);
    expect(rowOf('Loan items', 'Projector')).toEqual(['Loan items', 'Projector', '160', '160', '100%']);
    // (320 + 160) unit hours of (5 + 1) × 160: half, where the items' own shares average 70 %.
    expect(rowOf('Loan items', 'All items')).toEqual(['Loan items', 'All items', '320', '480', '50%']);
    expect(rowOf('Instruments', 'All items')).toEqual(['Instruments', 'All items', '320', '40', '12.5%']);
    const laptop = screen.getByRole('link', { name: 'Laptop' });
    expect(laptop.getAttribute('href')).toBe('/o/a/equipment/reports?resource=r-laptop');
  });

  it('says “Out of service” for an item out all month, and leaves that month out of its category', async () => {
    const values = {
      ...NOVEMBER,
      'r-microscope': [AWAY],
      'r-spectrometer': [working(160, 40)],
      // Out of service all month, alone in its category.
      'r-ada': [AWAY],
    };
    renderApp('/o/a/equipment/reports', world(values));
    await shown();
    expect(rowOf('Instruments', 'Microscope')).toEqual(['Instruments', 'Microscope', '0', '0', 'Out of service']);
    // Neither 12.5 % (the month as unused) nor 62.5 % (as used): only the spectrometer’s month counts.
    expect(rowOf('Instruments', 'All items')).toEqual(['Instruments', 'All items', '160', '40', '25%']);
    expect(rowOf('Meeting rooms', 'All items')?.[4]).toBe('Out of service');
  });

  it('leaves out months out of service over a longer period, and says “Closed” for an item never open', async () => {
    const values = {
      'r-microscope': [working(100, 50), AWAY, working(50, 0)],
      'r-laptop': [OFF, OFF, OFF],
      'r-projector': [OFF, AWAY, OFF],
      'r-ada': [OFF, OFF, working(10, 10)],
    };
    const api = world(values);
    renderApp('/o/a/equipment/reports', api);
    await shown();
    fireEvent.change(screen.getByLabelText('Period'), { target: { value: 'thisQuarter' } });
    await waitFor(() => expect(reads(api).at(-1)?.from).toBe('2026-09-30T22:00:00.000Z'));
    await waitFor(() => expect(rowOf('Instruments', 'Microscope')?.[4]).toBe('33.3%'));
    expect(rowOf('Loan items', 'Laptop')?.[4]).toBe('Closed');
    // Closed in some months and out of service in another: out of service.
    expect(rowOf('Loan items', 'Projector')?.[4]).toBe('Out of service');
    expect(rowOf('Loan items', 'All items')?.[4]).toBe('Out of service');
    expect(rowOf('Meeting rooms', 'Room Ada')?.[4]).toBe('100%');
  });

  it('leaves out an item retired before the period that has nothing booked in it', async () => {
    const api = world({ ...NOVEMBER, 'r-old': [working(160, 0)] });
    renderApp('/o/a/equipment/reports', api);
    await shown();
    // The old microscope is no longer offered after Jun 30.
    expect(rowOf('Instruments', 'Old microscope')).toBeUndefined();
    fireEvent.change(screen.getByLabelText('Period'), { target: { value: 'thisYear' } });
    await waitFor(() => expect(rowOf('Instruments', 'Old microscope')).toBeTruthy());
  });

  it('keeps an item retired before the period that still has something booked in it', async () => {
    renderApp('/o/a/equipment/reports', world({ ...NOVEMBER, 'r-old': [working(160, 16)] }));
    await shown();
    expect(rowOf('Instruments', 'Old microscope')).toEqual(['Instruments', 'Old microscope', '160', '16', '10%']);
  });

  it('shows one category when asked, without reading again', async () => {
    const api = world();
    renderApp('/o/a/equipment/reports', api);
    await shown();
    expect((screen.getByLabelText('Category') as HTMLSelectElement).value).toBe('');
    fireEvent.change(screen.getByLabelText('Category'), { target: { value: 'rt-loan' } });
    expect(rows().map((cells) => cells[1])).toEqual(['All items', 'Laptop', 'Projector']);
    expect(reads(api)).toHaveLength(1);
  });

  it('keeps what was chosen in its address, so a reload or a link shows the same report', async () => {
    const api = world();
    const { location } = renderApp('/o/a/equipment/reports', api);
    await shown();
    fireEvent.change(screen.getByLabelText('Period'), { target: { value: 'thisYear' } });
    fireEvent.change(screen.getByLabelText('Category'), { target: { value: 'rt-loan' } });
    await waitFor(() => expect(location()).toBe('/o/a/equipment/reports?period=thisYear&category=rt-loan'));
    fireEvent.change(screen.getByLabelText('Period'), { target: { value: 'custom' } });
    fireEvent.change(await screen.findByLabelText('First day'), { target: { value: '2026-02-01' } });
    await waitFor(() =>
      expect(Object.fromEntries(new URL(location(), 'http://x').searchParams)).toMatchObject({
        period: 'custom',
        first: '2026-02-01',
        category: 'rt-loan',
      }),
    );
    const address = location();
    const last = reads(api).at(-1);
    cleanup();

    const again = world();
    const { location: later } = renderApp(address, again);
    await shown();
    expect((screen.getByLabelText('Period') as HTMLSelectElement).value).toBe('custom');
    expect((screen.getByLabelText('First day') as HTMLInputElement).value).toBe('2026-02-01');
    expect((screen.getByLabelText('Category') as HTMLSelectElement).value).toBe('rt-loan');
    expect(reads(again)).toEqual([last]);
    // What the page starts with isn't in the address.
    fireEvent.change(screen.getByLabelText('Period'), { target: { value: 'lastMonth' } });
    fireEvent.change(screen.getByLabelText('Category'), { target: { value: '' } });
    await waitFor(() => expect(later()).toBe('/o/a/equipment/reports'));
  });

  it.each([
    '?period=someday&category=gone',
    '?period=custom&first=2026-99-99&last=2026-02-30',
    '?period=custom&first=2026-01-01&last=9999-12-31',
    '?period=custom&first=0001-01-01&last=0001-01-02',
  ])('makes nothing of an address that says nothing: %s', async (search) => {
    const api = world();
    renderApp(`/o/a/equipment/reports${search}`, api);
    const period = (await screen.findByLabelText('Period')) as HTMLSelectElement;
    if (search.includes('custom')) {
      expect(period.value).toBe('custom');
      expect(screen.getByText('Enter a day.')).toBeTruthy();
      expect((screen.getByLabelText('Last day') as HTMLInputElement).value).toBe('');
      expect(reads(api)).toHaveLength(0);
      return;
    }
    await shown();
    expect(period.value).toBe('lastMonth');
    expect((screen.getByLabelText('Category') as HTMLSelectElement).value).toBe('');
    expect(rows().length).toBeGreaterThan(3);
  });

  it('exports the rows it shows as a CSV file', async () => {
    renderApp('/o/a/equipment/reports', world());
    await shown();
    fireEvent.change(screen.getByLabelText('Category'), { target: { value: 'rt-loan' } });
    fireEvent.click(screen.getByRole('button', { name: 'Export CSV' }));
    await waitFor(() => expect(downloads).toHaveLength(1));
    expect(downloads[0]?.name).toBe('equipment-2026-11-01-2026-11-30.csv');
    const text = new TextDecoder('utf-8', { ignoreBOM: true }).decode(await downloads[0]?.blob.arrayBuffer());
    expect(text.split('\r\n')).toEqual([
      '\uFEFFCategory,Item,Open hours,Booked hours (all units),Use (%)',
      'Loan items,All items,320,480,50',
      'Loan items,Laptop,160,320,40',
      'Loan items,Projector,160,160,100',
      '',
    ]);
    expect(forbiddenIn(text, 'en')).toEqual([]);
  });

  it('speaks German without the engine’s words, in the page and in its file', async () => {
    renderApp('/o/a/equipment/reports', world(NOVEMBER, 'de'));
    await shown();
    // A category's name is the admin's own, in any language.
    expect(rowOf('Loan items', 'Alle Gegenstände')?.[4]).toBe('50\u00A0%');
    expect(forbiddenIn(pageText(document.body), 'de')).toEqual([]);
    fireEvent.click(screen.getByRole('button', { name: 'CSV exportieren' }));
    await waitFor(() => expect(downloads).toHaveLength(1));
    const text = new TextDecoder('utf-8', { ignoreBOM: true }).decode(await downloads[0]?.blob.arrayBuffer());
    const [header, first, second] = text.split('\r\n');
    expect(header).toBe('\uFEFFKategorie;Gegenstand;Geöffnete Stunden;Gebuchte Stunden (alle Stücke);Auslastung (%)');
    expect(first).toBe('Instruments;Alle Gegenstände;320;40;12,5');
    expect(second).toBe('Instruments;Microscope;160;40;25');
    expect(forbiddenIn(text, 'de')).toEqual([]);
  });

  it('says nothing of the engine in English, and names every cell’s column for the phone’s cards', async () => {
    renderApp('/o/a/equipment/reports', world());
    await shown();
    expect(forbiddenIn(pageText(document.body), 'en')).toEqual([]);
    const cells = screen.getAllByRole('cell');
    expect(cells.filter((cell) => !cell.getAttribute('data-label'))).toEqual([]);
  });
});

describe('an item’s days in use', () => {
  const ZONE = 'Europe/Berlin';
  type Daily = Record<string, (day: string) => Value>;

  /** `values` added up as the core adds a bucket's days. */
  function summed(values: readonly Value[]): Value {
    const sum = (key: 'present' | 'available' | 'booked') => values.reduce((total, one) => total + Number(one[key]), 0);
    const state = values.some((one) => one.state === 'working')
      ? 'working'
      : values.some((one) => one.state === 'away')
        ? 'away'
        : 'off';
    const available = sum('available');
    return { ...OFF, state, present: sum('present'), available, booked: sum('booked'), ratio: null };
  }

  /** The core's utilization from each resource's days, by month or by day as asked, in Equipment's zone. */
  function byDay(daily: Daily): Handler {
    return (request: FakeRequest) => {
      const from = request.query.get('from') ?? '';
      const to = request.query.get('to') ?? '';
      const step = request.query.get('step') ?? 'day';
      const days: { day: string; start: string; end: string }[] = [];
      for (let day = dayIn(from, ZONE); Date.parse(dayStart(day, ZONE)) < Date.parse(to); day = nextDay(day)) {
        days.push({ day, start: dayStart(day, ZONE), end: dayStart(nextDay(day), ZONE) });
      }
      const groups: (typeof days)[] = [];
      for (const day of days) {
        const last = groups.at(-1);
        if (step === 'month' && last && last[0]?.day.slice(0, 7) === day.day.slice(0, 7)) last.push(day);
        else groups.push([day]);
      }
      return json({
        step,
        time_zone: ZONE,
        buckets: groups.map((group) => ({ start: group[0]?.start, end: group.at(-1)?.end })),
        resources: Object.entries(daily).map(([id, of]) => ({
          resource_id: id,
          capacity: CAPACITY.get(id) ?? 1,
          capacity_unit: '',
          capacity_unit_texts: {},
          values: groups.map((group) => summed(group.map(({ day }) => of(day)))),
        })),
      });
    };
  }

  /** Eight hours open every day, `booked` of them on the days it names. */
  const open =
    (booked: Record<string, number> = {}) =>
    (day: string) =>
      working(8, booked[day] ?? 0, 8);

  function world(daily: Daily, resources: Schemas['ResourceOut'][]) {
    return adminWorld({
      more: {
        'GET /api/v1/workspaces/{workspace_id}/nodes': () => json(NODES),
        'GET /api/v1/resources': resourcesAnswer(resources),
        'GET /api/v1/workspaces/{workspace_id}/utilization': byDay(daily),
      },
    });
  }

  const dayReads = (api: ReturnType<typeof world>) =>
    api.requests
      .filter((request) => request.path.endsWith('/utilization') && request.query.get('step') === 'day')
      .map((request) => [request.query.get('from'), request.query.get('to')]);

  const EVERY: Daily = Object.fromEntries(RESOURCES.map((resource) => [resource.id, open()]));
  /** The projector made on Nov 21 and booked on the 23rd and 24th; the spectrometer's last day Nov 10, booked the 5th. */
  const MADE = { ...PROJECTOR, created_at: '2026-11-21T10:00:00Z' };
  const ENDED = { ...SPECTROMETER, active_until: '2026-11-10' };
  const BOOKED: Daily = {
    ...EVERY,
    'r-projector': open({ '2026-11-23': 8, '2026-11-24': 8 }),
    'r-spectrometer': open({ '2026-11-05': 8 }),
  };
  const others = RESOURCES.filter((resource) => resource.id !== PROJECTOR.id && resource.id !== SPECTROMETER.id);

  it('counts an item’s open hours from the day it was made and until its last day, reading that month by day', async () => {
    const api = world(BOOKED, [...others, MADE, ENDED]);
    renderApp('/o/a/equipment/reports', api);
    await shown();
    // Ten days of eight hours each, not the month's thirty.
    await waitFor(() =>
      expect(rowOf('Loan items', 'Projector')).toEqual(['Loan items', 'Projector', '80', '16', '20%']),
    );
    expect(rowOf('Instruments', 'Spectrometer')).toEqual(['Instruments', 'Spectrometer', '80', '8', '10%']);
    // The microscope, there all month: 240 hours, nothing booked.
    expect(rowOf('Instruments', 'All items')).toEqual(['Instruments', 'All items', '320', '8', '2.5%']);
    expect(dayReads(api)).toEqual([['2026-10-31T23:00:00.000Z', '2026-11-30T23:00:00.000Z']]);
  });

  it('counts a day after its last one where it was still booked (through the API)', async () => {
    const daily = { ...BOOKED, 'r-spectrometer': open({ '2026-11-05': 8, '2026-11-20': 4 }) };
    renderApp('/o/a/equipment/reports', world(daily, [...others, ENDED]));
    await shown();
    await waitFor(() =>
      expect(rowOf('Instruments', 'Spectrometer')).toEqual(['Instruments', 'Spectrometer', '88', '12', '13.6%']),
    );
  });

  it('leaves out an item made after the period, and reads no month by day for it', async () => {
    const later = { ...PROJECTOR, created_at: '2026-12-05T09:00:00Z' };
    const api = world(EVERY, [...others, SPECTROMETER, later]);
    renderApp('/o/a/equipment/reports', api);
    await shown();
    await waitFor(() => expect(rowOf('Loan items', 'Laptop')).toBeTruthy());
    expect(rowOf('Loan items', 'Projector')).toBeUndefined();
    expect(dayReads(api)).toEqual([]);
  });

  it('leads to this month from a period before the first item', async () => {
    const made = (item: Schemas['ResourceOut']) => ({ ...item, created_at: '2026-12-05T09:00:00Z' });
    const app = renderApp('/o/a/equipment/reports', world(EVERY, [...others, SPECTROMETER, PROJECTOR].map(made)));
    expect(await screen.findByText('There are no items to show for this period.')).toBeTruthy();
    // What a screen reader says as the focus comes there.
    const named: (string | null)[] = [];
    screen
      .getByRole('group', { name: 'Last month' })
      .addEventListener('focus', (event) => named.push((event.target as HTMLElement).getAttribute('aria-label')));
    fireEvent.click(screen.getByRole('button', { name: 'Show this month' }));
    expect(app.location()).toBe('/o/a/equipment/reports?period=thisMonth');
    expect(named).toEqual(['This month']);
    // The button is gone: what it brought has the focus.
    expect(document.activeElement).toBe(screen.getByRole('group', { name: 'This month' }));
    await shown();
    await waitFor(() => expect(rowOf('Loan items', 'Projector')).toBeTruthy());
    expect(screen.queryByRole('button', { name: 'Show this month' })).toBeNull();
  });

  const EMPTY = 'There are no items to show for this period.';
  const way = () => screen.queryByRole('button', { name: 'Show this month' });

  it.each([
    ['this month itself', '?period=thisMonth', { created_at: '2027-01-05T09:00:00Z' }],
    ['a period this month is in', '?period=thisYear', { created_at: '2027-01-05T09:00:00Z' }],
    ['a catalogue whose items all went before', '', { active_until: '2026-10-31' }],
  ])('leads nowhere from %s', async (_, query, changes) => {
    const items = [...others, SPECTROMETER, PROJECTOR].map((item) => ({ ...item, ...changes }));
    renderApp(`/o/a/equipment/reports${query}`, world(EVERY, items));
    expect(await screen.findByText(EMPTY)).toBeTruthy();
    expect(way()).toBeNull();
  });

  it('leads nowhere from an empty catalogue, nor from a category without an item', async () => {
    const app = renderApp('/o/a/equipment/reports', world(EVERY, []));
    expect(await screen.findByText(EMPTY)).toBeTruthy();
    expect(way()).toBeNull();
    app.unmount();
    const instruments = { ...SPECTROMETER, created_at: '2026-12-05T09:00:00Z' };
    renderApp('/o/a/equipment/reports?category=rt-loan', world(EVERY, [instruments]));
    expect(await screen.findByText(EMPTY)).toBeTruthy();
    expect(way()).toBeNull();
    fireEvent.change(screen.getByLabelText('Category'), { target: { value: 'rt-instrument' } });
    await waitFor(() => expect(way()).toBeTruthy());
  });

  it('reads by day only the months an item was made or retired in', async () => {
    const api = world(BOOKED, [...others, MADE, SPECTROMETER]);
    renderApp('/o/a/equipment/reports', api);
    await shown();
    fireEvent.change(screen.getByLabelText('Period'), { target: { value: 'thisQuarter' } });
    // Nov 21 – Dec 15: 25 days.
    await waitFor(() =>
      expect(rowOf('Loan items', 'Projector')).toEqual(['Loan items', 'Projector', '200', '16', '8%']),
    );
    expect(dayReads(api)).toEqual([
      ['2026-10-31T23:00:00.000Z', '2026-11-30T23:00:00.000Z'],
      ['2026-10-31T23:00:00.000Z', '2026-11-30T23:00:00.000Z'],
    ]);
  });
});

describe('reportCsv', () => {
  const t = (code: string) => code.replace('app.equipment.reports.', '');
  const line = (overrides: Partial<ReportLine> = {}): ReportLine => ({
    key: 'r-laptop',
    categoryId: 'rt-loan',
    category: 'Loan items',
    item: { id: 'r-laptop', name: 'Laptop' },
    openHours: 160,
    bookedUnitHours: 320,
    use: 0.4,
    idle: null,
    ...overrides,
  });

  it('writes a German spreadsheet’s file: semicolons and decimal commas', () => {
    const lines = reportCsv([line({ openHours: 7.5, bookedUnitHours: 1.25, use: 1 / 6 })], 'de', t).split('\r\n');
    expect(lines[0]).toBe('category;item;openHours;bookedHours;usePercent');
    expect(lines[1]).toBe('Loan items;Laptop;7,5;1,25;16,7');
  });

  it('says what has no share in words, and never gives a spreadsheet a formula', () => {
    const rows = [
      line({ item: null, idle: 'away', use: null, openHours: 0, bookedUnitHours: 0 }),
      line({ category: '=HYPERLINK("x")', item: { id: 'r-x', name: '+1' }, idle: 'off', use: null }),
    ];
    expect(reportCsv(rows, 'en', t).split('\r\n').slice(1)).toEqual([
      'Loan items,allItems,0,0,outOfService',
      '"\'=HYPERLINK(""x"")",\'+1,160,320,closed',
      '',
    ]);
  });
});
