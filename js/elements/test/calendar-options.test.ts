import { describe, expect, it } from 'vitest';
import { CALENDAR_ATTRIBUTES, CALENDAR_VIEWS, readCalendarOptions } from '../src/calendar-options';

function reader(attributes: Record<string, string>) {
  return (name: string) => attributes[name] ?? null;
}

const REQUIRED = { 'api-base': '/scheduler', workspace: 'w1' };
const TODAY = new Date(2026, 11, 16, 15, 30);

describe('readCalendarOptions (M5 spec §11)', () => {
  it('needs api-base and workspace, and defaults everything else', () => {
    expect(readCalendarOptions(reader(REQUIRED), TODAY)).toEqual({
      options: {
        apiBase: '/scheduler',
        workspaceId: 'w1',
        locale: 'en',
        theme: 'light',
        view: null,
        date: new Date(2026, 11, 16),
        dateGiven: false,
        credentials: 'same-origin',
        timeZone: null,
        live: true,
        controls: true,
        resources: [],
        confirmMoves: false,
        deletable: true,
      },
    });
  });

  it('names the required attributes that are missing or blank', () => {
    expect(readCalendarOptions(reader({}), TODAY)).toEqual({ missing: ['api-base', 'workspace'] });
    expect(readCalendarOptions(reader({ 'api-base': '/s', workspace: ' ' }), TODAY)).toEqual({
      missing: ['workspace'],
    });
  });

  it('reads every attribute', () => {
    const attributes = {
      'api-base': ' https://api.example.com/scheduler ',
      workspace: ' w1 ',
      locale: 'de-AT',
      theme: 'auto',
      view: ' Agenda ',
      date: '2027-02-03',
      credentials: 'include',
      'time-zone': ' America/New_York ',
      live: 'off',
      controls: 'false',
      resources: ' r1, r2 ,,r1 ',
      'confirm-moves': '',
      deletable: 'off',
    };
    expect(readCalendarOptions(reader(attributes), TODAY)).toEqual({
      options: {
        apiBase: 'https://api.example.com/scheduler',
        workspaceId: 'w1',
        locale: 'de-AT', // the whole tag (M5 spec §15.1)
        theme: 'auto',
        view: 'agenda',
        date: new Date(2027, 1, 3),
        dateGiven: true,
        credentials: 'include',
        timeZone: 'America/New_York',
        live: false,
        controls: false,
        resources: ['r1', 'r2'],
        confirmMoves: true,
        deletable: false,
      },
    });
  });

  it('knows the five views; another view is no view, so the width decides (week, or agenda when narrow)', () => {
    expect(CALENDAR_VIEWS).toEqual(['day', 'week', 'month', 'year', 'agenda']);
    for (const view of CALENDAR_VIEWS) {
      const read = readCalendarOptions(reader({ ...REQUIRED, view }), TODAY);
      expect('options' in read && read.options.view).toBe(view);
    }
    const unknown = readCalendarOptions(reader({ ...REQUIRED, view: 'timeline' }), TODAY);
    expect('options' in unknown && unknown.options.view).toBeNull();
  });

  it('reads an empty resources attribute, or one of commas only, as all resources; an impossible date as today', () => {
    for (const resources of ['', ' , ,']) {
      const read = readCalendarOptions(reader({ ...REQUIRED, resources }), TODAY);
      expect('options' in read && read.options.resources).toEqual([]);
    }
    const read = readCalendarOptions(reader({ ...REQUIRED, date: '2027-02-30' }), TODAY);
    expect('options' in read && read.options).toMatchObject({ date: new Date(2026, 11, 16), dateGiven: false });
  });

  it('opens on today in the zone the page names', () => {
    const night = new Date('2026-12-16T04:30:00Z'); // still the 15th in New York
    const read = readCalendarOptions(reader({ ...REQUIRED, 'time-zone': 'America/New_York' }), night);
    expect('options' in read && read.options.date).toEqual(new Date(2026, 11, 15));
  });

  it('observes every attribute it reads', () => {
    expect([...CALENDAR_ATTRIBUTES].sort()).toEqual([
      'api-base',
      'confirm-moves',
      'controls',
      'credentials',
      'date',
      'deletable',
      'live',
      'locale',
      'resources',
      'theme',
      'time-zone',
      'view',
      'workspace',
    ]);
  });
});
