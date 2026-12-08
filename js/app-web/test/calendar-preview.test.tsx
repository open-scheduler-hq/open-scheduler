/**
 * A calendar's month preview (part H1 plan, Task 6, decision 8, Review Focus 4): `daysOf` places the answer's UTC
 * instants in the answer's time zone, never the browser's; the table, the months, and a reread after a save.
 */
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { daysOf } from '../src/admin/calendar-preview';
import type { WorkingTimeOut } from '../src/api/types';
import { adminApi, calendarOut, page, sent } from './admin';
import { type Handler, json } from './fake-api';
import { renderApp } from './render';

const ZONE = process.env.TZ;

beforeAll(() => {
  process.env.TZ = 'Europe/Berlin';
});

afterAll(() => {
  process.env.TZ = ZONE;
});

function answer(timeZone: string, working: [string, string][], nonWorking: WorkingTimeOut['non_working'] = []) {
  return {
    calendar_id: 'c-1',
    time_zone: timeZone,
    working: working.map(([start, end]) => ({ start, end })),
    non_working: nonWorking,
  } as WorkingTimeOut;
}

function day(days: ReturnType<typeof daysOf>, date: string) {
  const found = days.find((item) => item.date === date);
  if (!found) throw new Error(`no ${date}`);
  return found;
}

describe('daysOf', () => {
  it('places New York’s 9 to 5 at 9 to 5 across both zones’ clock changes', () => {
    const days = daysOf(
      answer('America/New_York', [
        ['2026-03-06T14:00:00Z', '2026-03-06T22:00:00Z'],
        ['2026-03-09T13:00:00Z', '2026-03-09T21:00:00Z'],
        ['2026-03-27T13:00:00Z', '2026-03-27T21:00:00Z'],
        ['2026-03-30T13:00:00Z', '2026-03-30T21:00:00Z'],
      ]),
      '2026-03',
    );
    expect(days).toHaveLength(31);
    for (const date of ['2026-03-06', '2026-03-09', '2026-03-27', '2026-03-30']) {
      expect(day(days, date).hours).toEqual([{ start: '09:00', end: '17:00' }]);
    }
    expect(day(days, '2026-03-08').hours).toEqual([]);
  });

  it('splits a calendar open around the clock into whole days, the short one too', () => {
    const days = daysOf(answer('America/New_York', [['2026-02-28T00:00:00Z', '2026-04-02T00:00:00Z']]), '2026-03');
    expect(days.map((item) => item.hours)).toEqual(days.map(() => [{ start: '00:00', end: '24:00' }]));
    expect(days[0]?.date).toBe('2026-03-01');
    expect(days.at(-1)?.date).toBe('2026-03-31');
  });

  it('uses the zone the answer names, as for an inheriting child', () => {
    const days = daysOf(answer('Asia/Tokyo', [['2026-03-02T00:00:00Z', '2026-03-02T08:00:00Z']]), '2026-03');
    expect(day(days, '2026-03-02').hours).toEqual([{ start: '09:00', end: '17:00' }]);
  });

  it('gives a day shortened by an exception its hours and the exception’s name, and a day off its reason', () => {
    const days = daysOf(
      answer(
        'Europe/Berlin',
        [['2026-12-24T08:00:00Z', '2026-12-24T11:00:00Z']],
        [
          {
            calendar_id: 'c-1',
            start: '2026-12-23T23:00:00Z',
            end: '2026-12-24T08:00:00Z',
            kind: 'off',
            name: '',
          },
          {
            calendar_id: 'c-1',
            start: '2026-12-24T11:00:00Z',
            end: '2026-12-24T23:00:00Z',
            kind: 'exception',
            name: 'Christmas Eve',
          },
          {
            calendar_id: 'c-1',
            start: '2026-12-25T23:00:00Z',
            end: '2026-12-26T23:00:00Z',
            kind: 'off',
            name: '',
          },
          {
            calendar_id: 'c-1',
            start: '2026-12-24T23:00:00Z',
            end: '2026-12-25T23:00:00Z',
            kind: 'holiday',
            name: 'Christmas Day',
          },
        ],
      ),
      '2026-12',
    );
    expect(day(days, '2026-12-24')).toEqual({
      date: '2026-12-24',
      hours: [{ start: '09:00', end: '12:00' }],
      reasons: [{ kind: 'exception', name: 'Christmas Eve' }],
    });
    expect(day(days, '2026-12-25').reasons).toEqual([{ kind: 'holiday', name: 'Christmas Day' }]);
    expect(day(days, '2026-12-26').reasons).toEqual([{ kind: 'off', name: '' }]);
  });
});

describe('the preview on a calendar’s page', () => {
  const OFFICE = calendarOut({ id: 'c-office', name: 'Office' });

  function api(routes: Record<string, Handler> = {}) {
    return adminApi({
      'GET /api/v1/calendars': () => page([OFFICE]),
      'GET /api/v1/calendars/{calendar_id}': () => json(OFFICE),
      'GET /api/v1/holidays/countries': () => json([]),
      'GET /api/v1/calendars/{calendar_id}/working-time': (request) =>
        request.query.get('from') === '2026-02-28T00:00:00Z'
          ? json(
              answer(
                'Europe/Berlin',
                [['2026-03-02T08:00:00Z', '2026-03-02T16:00:00Z']],
                [
                  {
                    calendar_id: 'c-office',
                    start: '2026-03-01T00:00:00Z',
                    end: '2026-03-02T08:00:00Z',
                    kind: 'off',
                    name: '',
                  },
                ],
              ),
            )
          : json(answer('Europe/Berlin', [])),
      'PATCH /api/v1/calendars/{calendar_id}': (request) => json({ ...OFFICE, ...(request.body as object) }),
      ...routes,
    });
  }

  afterEach(() => vi.useRealTimers());

  it('shows the month’s hours and reasons, reads the next month, and reads again after a save', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-03-15T12:00:00Z'));
    const fake = api();
    renderApp('/o/a/admin/calendars/c-office', fake);
    const table = await screen.findByRole('table', { name: 'March 2026' });
    const rows = within(table).getAllByRole('row').slice(1);
    expect(rows).toHaveLength(31);
    expect([...(rows[0]?.querySelectorAll('td') ?? [])].map((cell) => cell.textContent)).toEqual([
      'No working hours',
      'Day off',
    ]);
    expect([...(rows[1]?.querySelectorAll('td') ?? [])].map((cell) => cell.textContent)).toEqual(['09:00–17:00', '']);
    const reads = () => sent(fake.requests, 'GET', '/api/v1/calendars/c-office/working-time');
    expect(Object.fromEntries(reads()[0]?.query ?? [])).toEqual({
      from: '2026-02-28T00:00:00Z',
      to: '2026-04-02T00:00:00Z',
      locale: 'en',
    });
    fireEvent.click(screen.getByRole('button', { name: 'Next month' }));
    await screen.findByRole('table', { name: 'April 2026' });
    expect(reads().at(-1)?.query.get('from')).toBe('2026-03-31T00:00:00Z');
    expect(reads().at(-1)?.query.get('to')).toBe('2026-05-02T00:00:00Z');
    const before = reads().length;
    fireEvent.change(screen.getByLabelText('Name', { selector: 'input[name="name"]' }), {
      target: { value: 'Office 5' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await screen.findByText('Saved.');
    await waitFor(() => expect(reads().length).toBe(before + 1));
    expect(reads().at(-1)?.query.get('from')).toBe('2026-03-31T00:00:00Z');
  });
});
