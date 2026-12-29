import { describe, expect, it } from 'vitest';
import { ATTRIBUTES, dayAsked, parseDate, parseLocale, readOptions } from '../src/options';

const TODAY = new Date(2026, 11, 2, 15, 30);

function reader(attributes: Record<string, string>) {
  return (name: string) => attributes[name] ?? null;
}

describe('readOptions', () => {
  it('needs api-base and workspace, and defaults everything else', () => {
    expect(readOptions(reader({ 'api-base': '/scheduler', workspace: 'w1' }), TODAY)).toEqual({
      options: {
        apiBase: '/scheduler',
        workspaceId: 'w1',
        locale: 'en',
        theme: 'light',
        view: 'month',
        date: new Date(2026, 11, 2),
        dateGiven: false,
        credentials: 'same-origin',
        timeZone: null,
        live: true,
        controls: true,
        utilization: null,
        utilizationToggle: true,
        viewGiven: false,
        resources: [],
        resourcesIfBooked: [],
        openResources: false,
        confirmMoves: false,
        deletable: true,
      },
    });
  });

  it('opens on today in the zone the page names, whatever the browser’s day is', () => {
    const noon = new Date('2026-12-02T11:30:00Z'); // the 3rd already on Kiritimati, 14 hours ahead
    const night = new Date('2026-12-02T04:30:00Z'); // still the 1st in New York
    const day = (zone: string, now: Date) => {
      const read = readOptions(reader({ 'api-base': '/s', workspace: 'w1', 'time-zone': zone }), now);
      return 'options' in read ? read.options.date : null;
    };
    expect(day('Pacific/Kiritimati', noon)).toEqual(new Date(2026, 11, 3));
    expect(day('America/New_York', night)).toEqual(new Date(2026, 11, 1));
    // The workspace's zone, once a read has told it, where the page names none that is known.
    const told = (attributes: Record<string, string>) => {
      const read = readOptions(
        reader({ 'api-base': '/s', workspace: 'w1', ...attributes }),
        noon,
        'Pacific/Kiritimati',
      );
      return 'options' in read ? read.options.date : null;
    };
    expect(told({})).toEqual(new Date(2026, 11, 3));
    expect(told({ 'time-zone': 'Europe/Atlantis' })).toEqual(new Date(2026, 11, 3));
    expect(told({ 'time-zone': 'America/New_York' })).toEqual(new Date(2026, 11, 2));
    expect(told({ date: '2026-12-01' })).toEqual(new Date(2026, 11, 1));
    // The browser's own, for `local` and for a zone nobody knows.
    expect(day('local', TODAY)).toEqual(new Date(2026, 11, 2));
    expect(day('Europe/Atlantis', TODAY)).toEqual(new Date(2026, 11, 2));
  });

  it('reads an empty resources attribute, or one of commas only, as naming none: all rows show', () => {
    expect(ATTRIBUTES).toContain('resources');
    for (const resources of ['', ' , ,']) {
      const read = readOptions(reader({ 'api-base': '/s', workspace: 'w1', resources }), TODAY);
      expect('options' in read && read.options.resources, resources).toEqual([]);
    }
  });

  it.each([
    [undefined, false],
    ['', true],
    ['true', true],
    ['false', false],
    ['Off', false],
  ])('reads open-resources %s as %s', (value, on) => {
    expect(ATTRIBUTES).toContain('open-resources');
    const base = { 'api-base': '/s', workspace: 'w1' };
    const read = readOptions(reader(value === undefined ? base : { ...base, 'open-resources': value }), TODAY);
    expect('options' in read && read.options.openResources).toBe(on);
  });

  it.each([
    [undefined, false],
    ['', true],
    ['on', true],
    ['true', true],
    ['false', false],
    ['Off', false],
  ])('reads confirm-moves %s as %s', (value, on) => {
    expect(ATTRIBUTES).toContain('confirm-moves');
    const base = { 'api-base': '/s', workspace: 'w1' };
    const read = readOptions(reader(value === undefined ? base : { ...base, 'confirm-moves': value }), TODAY);
    expect('options' in read && read.options.confirmMoves).toBe(on);
  });

  it.each([
    [undefined, true],
    ['', true],
    ['on', true],
    ['false', false],
    ['Off', false],
  ])('reads deletable %s as %s', (value, on) => {
    expect(ATTRIBUTES).toContain('deletable');
    const base = { 'api-base': '/s', workspace: 'w1' };
    const read = readOptions(reader(value === undefined ? base : { ...base, deletable: value }), TODAY);
    expect('options' in read && read.options.deletable).toBe(on);
  });

  it('names the required attributes that are missing or blank', () => {
    expect(readOptions(reader({}), TODAY)).toEqual({ missing: ['api-base', 'workspace'] });
    expect(readOptions(reader({ 'api-base': ' ', workspace: 'w1' }), TODAY)).toEqual({ missing: ['api-base'] });
  });

  it('reads every attribute', () => {
    const attributes = {
      'api-base': ' https://api.example.com/scheduler ',
      workspace: ' w1 ',
      locale: 'de',
      theme: ' DARK ',
      view: 'week',
      date: '2027-02-28',
      credentials: 'include',
      'time-zone': ' Asia/Kolkata ',
      live: 'false',
      controls: 'off',
      utilization: '',
      resources: ' r1, r2 ,,r1 ',
      'resources-if-booked': ' r2 ,, r2',
      'open-resources': 'on',
      'confirm-moves': '',
      deletable: 'off',
    };
    expect(readOptions(reader(attributes), TODAY)).toEqual({
      options: {
        apiBase: 'https://api.example.com/scheduler',
        workspaceId: 'w1',
        locale: 'de',
        theme: 'dark',
        view: 'week',
        date: new Date(2027, 1, 28),
        dateGiven: true,
        credentials: 'include',
        timeZone: 'Asia/Kolkata',
        live: false,
        controls: false,
        utilization: 'percent',
        utilizationToggle: true,
        viewGiven: true,
        resources: ['r1', 'r2'],
        resourcesIfBooked: ['r2'],
        openResources: true,
        confirmMoves: true,
        deletable: false,
      },
    });
  });

  it('reads utilization as off, percent or left; absent leaves it to the workspace', () => {
    const base = { 'api-base': '/scheduler', workspace: 'w1' };
    const utilization = (value?: string) => {
      const read = readOptions(reader(value === undefined ? base : { ...base, utilization: value }), TODAY);
      return 'options' in read ? read.options.utilization : undefined;
    };
    expect(
      [undefined, '', 'on', 'true', 'off', 'FALSE', ' Left ', 'percent', 'nonsense'].map((value) => utilization(value)),
    ).toEqual([null, 'percent', 'percent', 'percent', 'off', 'off', 'left', 'percent', 'percent']);
  });

  it('reads utilization `none` as no strip and no toggle, whatever the workspace says; else the toggle shows', () => {
    const base = { 'api-base': '/scheduler', workspace: 'w1' };
    const read = (value?: string) => {
      const found = readOptions(reader(value === undefined ? base : { ...base, utilization: value }), TODAY);
      return 'options' in found ? [found.options.utilization, found.options.utilizationToggle] : undefined;
    };
    expect([' None ', 'none'].map(read)).toEqual([
      ['off', false],
      ['off', false],
    ]);
    expect([undefined, '', 'off', 'left', 'percent'].map(read)).toEqual([
      [null, true],
      ['percent', true],
      ['off', true],
      ['left', true],
      ['percent', true],
    ]);
  });

  it('follows the workspace’s changes unless `live` is false or off', () => {
    const base = { 'api-base': '/scheduler', workspace: 'w1' };
    for (const value of ['', 'true', 'live', 'on']) {
      expect(readOptions(reader({ ...base, live: value }), TODAY), value).toMatchObject({ options: { live: true } });
    }
    for (const value of ['false', ' OFF ', 'False']) {
      expect(readOptions(reader({ ...base, live: value }), TODAY), value).toMatchObject({ options: { live: false } });
    }
  });

  it('shows the workspace’s zone without a time-zone attribute, and keeps `local` for the browser’s', () => {
    const base = { 'api-base': '/s', workspace: 'w1' };
    expect(readOptions(reader({ ...base, 'time-zone': ' ' }), TODAY)).toMatchObject({ options: { timeZone: null } });
    expect(readOptions(reader({ ...base, 'time-zone': 'local' }), TODAY)).toMatchObject({
      options: { timeZone: 'local' },
    });
  });

  it('falls back to the defaults for values it does not know', () => {
    const attributes = {
      'api-base': '/s',
      workspace: 'w1',
      view: 'decade',
      credentials: 'omit',
      locale: 'xx_YY!',
      theme: 'neon',
    };
    expect(readOptions(reader(attributes), TODAY)).toMatchObject({
      options: { view: 'month', credentials: 'same-origin', locale: 'en', theme: 'light' },
    });
    expect(readOptions(reader({ ...attributes, view: 'WEEK' }), TODAY)).toMatchObject({ options: { view: 'week' } });
    for (const view of ['day', 'week', 'month', 'year'] as const) {
      expect(readOptions(reader({ ...attributes, view: view.toUpperCase() }), TODAY)).toMatchObject({
        options: { view },
      });
    }
    expect(readOptions(reader(attributes), TODAY)).toMatchObject({ options: { controls: true } });
    for (const off of ['off', 'false', 'OFF']) {
      expect(readOptions(reader({ ...attributes, controls: off }), TODAY)).toMatchObject({
        options: { controls: false },
      });
    }
  });
});

describe('parseLocale', () => {
  it.each([
    ['de', 'de'],
    ['DE', 'de'],
    ['de-at', 'de-AT'],
    ['EN_gb', 'en-GB'],
    ['fr', 'fr'],
    ['en-XA', 'en-XA'],
    ['xx_YY!', 'en'],
    ['', 'en'],
    [null, 'en'],
  ])('%s → %s', (value, locale) => {
    expect(parseLocale(value)).toBe(locale);
  });
});

describe('parseDate', () => {
  it('reads YYYY-MM-DD as local midnight', () => {
    expect(parseDate('2026-12-14', TODAY)).toEqual(new Date(2026, 11, 14));
  });

  it.each(['2026-02-30', '2026-13-01', '2026-1-5', '14.12.2026', '', null])('uses today for %j', (value) => {
    expect(parseDate(value, TODAY)).toEqual(new Date(2026, 11, 2));
  });
});

describe('dayAsked', () => {
  const [monday, tuesday] = [new Date(2026, 11, 7), new Date(2026, 11, 8)];

  it('is another day the page names, or its taking the day away', () => {
    expect(dayAsked({ date: monday, dateGiven: true }, { date: tuesday, dateGiven: true })).toBe(true);
    expect(dayAsked({ date: monday, dateGiven: true }, { date: monday, dateGiven: true })).toBe(false);
    expect(dayAsked({ date: monday, dateGiven: false }, { date: tuesday, dateGiven: true })).toBe(true);
    expect(dayAsked({ date: monday, dateGiven: true }, { date: tuesday, dateGiven: false })).toBe(true);
  });

  it('is the day the page names where it named none before, today too: the view may have moved on by itself', () => {
    expect(dayAsked({ date: monday, dateGiven: false }, { date: monday, dateGiven: true })).toBe(true);
    expect(dayAsked({ date: monday, dateGiven: true }, { date: monday, dateGiven: false })).toBe(true);
  });

  it('is no new day that only the clock brought', () => {
    expect(dayAsked({ date: monday, dateGiven: false }, { date: tuesday, dateGiven: false })).toBe(false);
  });
});
