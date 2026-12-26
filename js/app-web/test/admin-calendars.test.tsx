/**
 * The calendars: the list, a new calendar's defaults, its parent and time zone, the three ways of working weeks, the
 * week patterns and their hours, the refusals at their fields, and editing one. The form is over the list.
 */

import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { adminApi, calendarOut, page, sent } from './admin';
import { choose, mouse, setDay, setTime } from './controls';
import { type Handler, json, problem, refused } from './fake-api';
import { closedSaying, opened } from './over-list';
import { mediaOf } from './pointer';
import { renderApp, sessionOut } from './render';

const NINE_TO_FIVE = [{ start: '09:00', end: '17:00' }];
const OFFICE = calendarOut({ id: 'c-office', name: 'Office' });
const LAB = calendarOut({ id: 'c-lab', name: 'Lab', parent_id: 'c-office', time_zone: null, weeks: [] });
const NIGHT = calendarOut({
  id: 'c-night',
  name: 'Night shift',
  parent_id: 'c-gone',
  time_zone: 'UTC',
  weeks: [{ from: null, days: { mon: [{ start: '22:00', end: '24:00' }] } }],
});
const CALENDARS = [OFFICE, LAB, NIGHT];

function api(routes: Record<string, Handler> = {}, options: Parameters<typeof adminApi>[1] = {}) {
  return adminApi(
    {
      'GET /api/v1/calendars': () => page(CALENDARS),
      'GET /api/v1/calendars/{calendar_id}': (request) => {
        const found = CALENDARS.find((item) => item.id === request.params.calendar_id);
        return found ? json(found) : refused(404, 'not_found');
      },
      'GET /api/v1/calendars/{calendar_id}/working-time': () =>
        json({ time_zone: 'Europe/Berlin', working: [], non_working: [] }),
      'GET /api/v1/holidays/countries': () => json([]),
      ...routes,
    },
    options,
  );
}

function created(fake: ReturnType<typeof api>) {
  return sent(fake.requests, 'POST', '/api/v1/calendars')[0]?.body as Record<string, unknown> | undefined;
}

function creating() {
  return api({
    'POST /api/v1/calendars': (request) =>
      json(calendarOut({ id: 'c-new', ...(request.body as { name: string }) }), 201),
  });
}

function pattern(name: string) {
  return within(screen.getByRole('group', { name }));
}

function day(scope: ReturnType<typeof pattern>, name: string) {
  return within(scope.getByRole('group', { name }));
}

function cells(row: HTMLElement): string[] {
  return [...row.querySelectorAll('td')].slice(0, 3).map((cell) => cell.textContent ?? '');
}

function rowOf(name: string): HTMLElement {
  const row = screen.getByRole('link', { name }).closest('tr');
  if (!row) throw new Error(`no row for ${name}`);
  return row;
}

async function newCalendar(fake: ReturnType<typeof api>) {
  const app = renderApp('/o/a/admin/advanced/calendars/new', fake);
  fireEvent.change(await screen.findByLabelText('Name'), { target: { value: 'Office 2' } });
  return app;
}

beforeEach(() => {
  vi.spyOn(Intl.DateTimeFormat.prototype, 'resolvedOptions').mockReturnValue({
    ...new Intl.DateTimeFormat('en', { timeZone: 'UTC' }).resolvedOptions(),
    timeZone: 'Europe/Berlin',
  });
});

afterEach(() => vi.restoreAllMocks());

describe('the calendars', () => {
  it('lists each with its parent and time zone', async () => {
    renderApp('/o/a/admin/advanced/calendars', api());
    await screen.findByRole('link', { name: 'Office' });
    expect(cells(rowOf('Office'))).toEqual(['Office', 'None', 'Europe/Berlin']);
    expect(cells(rowOf('Lab'))).toEqual(['Lab', 'Office', 'Inherited']);
    expect(cells(rowOf('Night shift'))).toEqual(['Night shift', 'A calendar that’s gone', 'UTC']);
    expect(screen.getByRole('link', { name: 'New calendar' }).getAttribute('href')).toBe(
      '/o/a/admin/advanced/calendars/new',
    );
  });

  it('starts a new one with its own weeks, Monday to Friday 9 to 5, in the browser’s zone, and lists it', async () => {
    const list = [...CALENDARS];
    const fake = api({
      'GET /api/v1/calendars': () => page(list),
      'POST /api/v1/calendars': (request) => {
        const made = calendarOut({ id: 'c-new', ...(request.body as { name: string }) });
        list.push(made);
        return json(made, 201);
      },
    });
    const app = await newCalendar(fake);
    expect(await opened('New calendar')).toBeTruthy();
    expect((screen.getByLabelText('Its own working weeks') as HTMLInputElement).checked).toBe(true);
    expect((screen.getByLabelText('Time zone') as HTMLSelectElement).value).toBe('Europe/Berlin');
    expect(pattern('Always').queryByLabelText('From')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Create calendar' }));
    await closedSaying('Added Office 2.', 'Office 2');
    expect(app.location()).toBe('/o/a/admin/advanced/calendars');
    expect(created(fake)).toEqual({
      name: 'Office 2',
      description: null,
      parent_id: null,
      time_zone: 'Europe/Berlin',
      weeks: [
        {
          from: null,
          days: { mon: NINE_TO_FIVE, tue: NINE_TO_FIVE, wed: NINE_TO_FIVE, thu: NINE_TO_FIVE, fri: NINE_TO_FIVE },
        },
      ],
      holidays: [],
      exceptions: [],
    });
  });

  it('inherits the parent’s weeks and time zone once a new one has a parent', async () => {
    const fake = creating();
    await newCalendar(fake);
    expect(screen.queryByLabelText('Inherit the parent’s')).toBeNull();
    fireEvent.change(screen.getByLabelText('Parent'), { target: { value: 'c-office' } });
    expect(((await screen.findByLabelText('Inherit the parent’s')) as HTMLInputElement).checked).toBe(true);
    expect(screen.queryByLabelText('Open around the clock')).toBeNull();
    const zone = screen.getByLabelText('Time zone') as HTMLSelectElement;
    expect([zone.value, zone.selectedOptions[0]?.text]).toEqual(['', 'Inherit from the parent']);
    fireEvent.click(screen.getByRole('button', { name: 'Create calendar' }));
    await waitFor(() => expect(created(fake)).toBeDefined());
    expect(created(fake)).toMatchObject({ parent_id: 'c-office', time_zone: null, weeks: [] });
  });

  it('sends no weeks for a calendar open around the clock', async () => {
    const fake = creating();
    await newCalendar(fake);
    fireEvent.click(screen.getByLabelText('Open around the clock'));
    expect(screen.queryByRole('group', { name: 'Always' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Create calendar' }));
    await waitFor(() => expect(created(fake)).toBeDefined());
    expect(created(fake)).toMatchObject({ parent_id: null, time_zone: 'Europe/Berlin', weeks: [] });
  });

  it('adds and removes hours, copies Monday to Tuesday–Friday, and leaves out a day off', async () => {
    const fake = creating();
    await newCalendar(fake);
    const always = pattern('Always');
    const monday = day(always, 'Monday');
    fireEvent.change(monday.getByLabelText('End'), { target: { value: '12:00' } });
    fireEvent.click(monday.getByRole('button', { name: 'Add hours' }));
    const starts = monday.getAllByLabelText('Start');
    fireEvent.change(starts[1] as HTMLElement, { target: { value: '13:00' } });
    fireEvent.change(monday.getAllByLabelText('End')[1] as HTMLElement, { target: { value: '00:00' } });
    fireEvent.click(always.getByRole('button', { name: 'Copy Monday to Tuesday–Friday' }));
    fireEvent.click(day(always, 'Friday').getAllByRole('button', { name: 'Remove hours' })[1] as HTMLElement);
    fireEvent.click(day(always, 'Saturday').getByRole('button', { name: 'Add hours' }));
    fireEvent.click(day(always, 'Saturday').getByRole('button', { name: 'Remove hours' }));
    fireEvent.click(screen.getByRole('button', { name: 'Create calendar' }));
    await waitFor(() => expect(created(fake)).toBeDefined());
    const split = [
      { start: '09:00', end: '12:00' },
      { start: '13:00', end: '24:00' },
    ];
    expect(created(fake)?.weeks).toEqual([
      { from: null, days: { mon: split, tue: split, wed: split, thu: split, fri: [{ start: '09:00', end: '12:00' }] } },
    ]);
  });

  it('names each time in its day, though nobody sees "Start" and "End" over it', async () => {
    await newCalendar(creating());
    const monday = day(pattern('Always'), 'Monday');
    for (const name of ['Start', 'End']) {
      const field = monday.getByLabelText(name).closest('.field') as HTMLElement;
      const { position, width } = getComputedStyle(within(field).getByText(name));
      expect([name, position, width]).toEqual([name, 'absolute', '1px']);
    }
  });

  it('adds hours with one button a day, which keeps the focus and shows its words on a day off alone', async () => {
    await newCalendar(creating());
    const saturday = day(pattern('Always'), 'Saturday');
    const add = saturday.getByRole('button', { name: 'Add hours' });
    const words = () => getComputedStyle(within(add).getByText('Add hours')).position;
    expect(words()).not.toBe('absolute');
    expect(saturday.getByText('Day off.')).toBeTruthy();
    add.focus();
    fireEvent.click(add);
    expect(saturday.queryByText('Day off.')).toBeNull();
    expect(saturday.getAllByLabelText('Start')).toHaveLength(1);
    expect(words()).toBe('absolute');
    expect(add.title).toBe('Add hours');
    fireEvent.click(add);
    expect(saturday.getAllByLabelText('Start')).toHaveLength(2);
    expect(document.activeElement).toBe(add);
    fireEvent.click(saturday.getAllByRole('button', { name: 'Remove hours' })[0] as HTMLElement);
    expect(saturday.getByRole('button', { name: 'Add hours' })).toBe(add);
  });

  it('is gone through as it is read: the button after a day’s hours, on a phone after its name', async () => {
    const order = () =>
      [...screen.getByRole('group', { name: 'Monday' }).querySelectorAll('input:not([type="hidden"]), button')].map(
        (control) => control.getAttribute('name') ?? control.getAttribute('aria-label') ?? control.textContent,
      );
    const times = ['weeks.0.days.mon.0.start', 'weeks.0.days.mon.0.end', 'Remove hours'];
    const { unmount } = await newCalendar(creating());
    expect(order()).toEqual([...times, 'Add hours']);
    unmount();
    vi.spyOn(window, 'matchMedia').mockImplementation(mediaOf((query) => query.includes('max-width')));
    await newCalendar(creating());
    expect(order()).toEqual(['Add hours', ...times]);
  });

  it('takes a pattern’s first day and hours, and an exception’s days and hours, typed with a mouse', async () => {
    mouse();
    const fake = api(
      {
        'POST /api/v1/calendars': (request) =>
          json(calendarOut({ id: 'c-new', ...(request.body as { name: string }) }), 201),
      },
      { session: sessionOut({ user: { ...sessionOut().user, locale: 'de-DE' } }) },
    );
    renderApp('/o/a/admin/advanced/calendars/new', fake);
    fireEvent.change(await screen.findByRole('textbox', { name: 'Name' }), { target: { value: 'Büro' } });
    const monday = day(pattern('Immer'), 'Montag');
    await setTime(monday.getByLabelText('Beginn'), '07:30');
    fireEvent.click(monday.getByRole('button', { name: 'Zeiten hinzufügen' }));
    await setTime(monday.getAllByLabelText('Beginn')[1] as HTMLElement, '18:00');
    await setTime(monday.getAllByLabelText('Ende')[1] as HTMLElement, '20:15');
    fireEvent.click(screen.getByRole('button', { name: 'Muster ab einem Datum hinzufügen' }));
    await setDay(pattern('Ab einem Datum').getByLabelText('Ab'), '2027-01-04');
    fireEvent.click(screen.getByRole('button', { name: 'Ausnahme hinzufügen' }));
    const exception = pattern('Ausnahme 1');
    await setDay(exception.getByLabelText('Erster Tag'), '2026-12-24');
    // The last day follows the first until it has one of its own.
    await setDay(exception.getByLabelText('Letzter Tag'), '2026-12-31');
    fireEvent.click(exception.getByLabelText('Zu diesen Zeiten geöffnet'));
    await setTime(exception.getByLabelText('Ende'), '12:00');
    fireEvent.click(screen.getByRole('button', { name: 'Kalender anlegen' }));
    await waitFor(() => expect(created(fake)).toBeDefined());
    const weeks = created(fake)?.weeks as { from: string | null; days: Record<string, unknown> }[];
    expect(weeks.map((week) => week.from)).toEqual([null, '2027-01-04']);
    expect(weeks[0]?.days.mon).toEqual([
      { start: '07:30', end: '17:00' },
      { start: '18:00', end: '20:15' },
    ]);
    expect(created(fake)?.exceptions).toMatchObject([
      { start_date: '2026-12-24', end_date: '2026-12-31', hours: [{ start: '09:00', end: '12:00' }] },
    ]);
  });

  it('takes its parent and time zone from their lists with a mouse, and keeps its own weeks', async () => {
    mouse();
    const fake = creating();
    await newCalendar(fake);
    const monday = () => day(within(screen.getByRole('group', { name: 'Always' })), 'Monday');
    await setTime(monday().getByRole('group', { name: 'Start' }), '07:30');
    await choose(screen.getByLabelText('Parent'), 'Office');
    // With a parent it starts with the parent's weeks and time zone; its own are kept, only hidden.
    expect((screen.getByLabelText('Inherit the parent’s') as HTMLInputElement).checked).toBe(true);
    expect(screen.getByText('Always').closest('[hidden]')).not.toBeNull();
    expect(screen.queryByLabelText('Open around the clock')).toBeNull();
    await choose(screen.getByLabelText('Time zone'), 'Europe/Berlin');
    fireEvent.click(screen.getByLabelText('Its own working weeks'));
    expect(screen.getByText('Always').closest('[hidden]')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Create calendar' }));
    await waitFor(() => expect(created(fake)).toBeDefined());
    expect(created(fake)).toMatchObject({
      parent_id: 'c-office',
      time_zone: 'Europe/Berlin',
      weeks: [{ from: null, days: { mon: [{ start: '07:30', end: '17:00' }] } }],
    });
  });

  it('asks a later pattern for its first day, before sending', async () => {
    const fake = creating();
    await newCalendar(fake);
    fireEvent.click(screen.getByRole('button', { name: 'Add a pattern from a date' }));
    const from = pattern('From a date').getByLabelText('From');
    fireEvent.click(screen.getByRole('button', { name: 'Create calendar' }));
    await waitFor(() => expect(from.getAttribute('aria-invalid')).toBe('true'));
    expect(screen.getByText('Enter the first day this pattern applies.')).toBeTruthy();
    expect(created(fake)).toBeUndefined();
    fireEvent.change(from, { target: { value: '2027-01-04' } });
    fireEvent.click(pattern('From a date').getByRole('button', { name: 'Remove pattern' }));
    expect(screen.queryByRole('group', { name: 'From a date' })).toBeNull();
  });

  it('shows a stored midnight end as 00:00 and sends it back as 24:00', async () => {
    const fake = api({
      'PATCH /api/v1/calendars/{calendar_id}': (request) => json({ ...NIGHT, ...(request.body as object) }),
    });
    renderApp('/o/a/admin/advanced/calendars/c-night', fake);
    const monday = day(within(await screen.findByRole('group', { name: 'Always' })), 'Monday');
    expect((monday.getByLabelText('End') as HTMLInputElement).value).toBe('00:00');
    fireEvent.change(monday.getByLabelText('Start'), { target: { value: '21:00' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await screen.findByText('Saved.');
    expect(sent(fake.requests, 'PATCH', '/api/v1/calendars/c-night')[0]?.body).toEqual({
      weeks: [{ from: null, days: { mon: [{ start: '21:00', end: '24:00' }] } }],
    });
  });

  it('shows a stored base week first wherever it is stored, and a rename sends no weeks', async () => {
    const summer = { from: '2026-06-01', days: { mon: [{ start: '08:00', end: '14:00' }] } };
    const base = { from: null, days: { mon: NINE_TO_FIVE } };
    const swapped = { ...OFFICE, id: 'c-swapped', weeks: [summer, base] };
    const fake = api({
      'GET /api/v1/calendars/{calendar_id}': () => json(swapped),
      'PATCH /api/v1/calendars/{calendar_id}': (request) => json({ ...swapped, ...(request.body as object) }),
    });
    renderApp('/o/a/admin/advanced/calendars/c-swapped', fake);
    const always = day(within(await screen.findByRole('group', { name: 'Always' })), 'Monday');
    expect((always.getByLabelText('Start') as HTMLInputElement).value).toBe('09:00');
    const later = within(screen.getByRole('group', { name: 'From a date' }));
    expect((later.getByLabelText('From') as HTMLInputElement).value).toBe('2026-06-01');
    expect((day(later, 'Monday').getByLabelText('Start') as HTMLInputElement).value).toBe('08:00');
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Office 2' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await screen.findByText('Saved.');
    expect(sent(fake.requests, 'PATCH', '/api/v1/calendars/c-swapped').map((request) => request.body)).toEqual([
      { name: 'Office 2' },
    ]);
  });

  it('never offers a calendar as its own parent', async () => {
    renderApp('/o/a/admin/advanced/calendars/c-office', api());
    const parent = (await screen.findByLabelText('Parent')) as HTMLSelectElement;
    expect([...parent.options].map((option) => option.text)).toEqual(['None', 'Lab', 'Night shift']);
  });

  it('opens one over the list, sends only what changed, and starts again from what is stored', async () => {
    let stored = OFFICE;
    const fake = api({
      'GET /api/v1/calendars': () => page([stored, LAB]),
      'GET /api/v1/calendars/{calendar_id}': () => json(stored),
      'PATCH /api/v1/calendars/{calendar_id}': (request) => {
        stored = { ...stored, ...(request.body as object) };
        return json(stored);
      },
    });
    const app = renderApp('/o/a/admin/advanced/calendars', fake);
    const rename = async (from: string, to: string) => {
      const row = await screen.findByRole('link', { name: from });
      row.focus();
      fireEvent.click(row);
      expect(await opened(`Edit ${from}`)).toBeTruthy();
      expect(app.location()).toBe('/o/a/admin/advanced/calendars/c-office');
      expect(row.isConnected).toBe(true); // the list is under it
      fireEvent.change(await screen.findByLabelText('Name'), { target: { value: to } });
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));
      await closedSaying('Saved.', to);
      expect(app.location()).toBe('/o/a/admin/advanced/calendars');
    };
    await rename('Office', 'Office hours');
    await rename('Office hours', 'Office');
    expect(sent(fake.requests, 'PATCH', '/api/v1/calendars/c-office').map((request) => request.body)).toEqual([
      { name: 'Office hours' },
      { name: 'Office' },
    ]);
  });

  it('sends nothing for a form in which nothing was changed, and goes back to the row', async () => {
    const fake = api();
    renderApp('/o/a/admin/advanced/calendars', fake);
    const row = await screen.findByRole('link', { name: 'Office' });
    row.focus();
    fireEvent.click(row);
    await screen.findByLabelText('Name');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await closedSaying('Nothing changed.', 'Office');
    expect(fake.requests.filter((request) => request.method === 'PATCH')).toEqual([]);
  });

  it('says so over the list when a calendar was deleted meanwhile', async () => {
    let list = CALENDARS;
    renderApp(
      '/o/a/admin/advanced/calendars',
      api({
        'GET /api/v1/calendars': () => page(list),
        'PATCH /api/v1/calendars/{calendar_id}': () => {
          list = [LAB, NIGHT];
          return refused(404, 'not_found');
        },
      }),
    );
    fireEvent.click(await screen.findByRole('link', { name: 'Office' }));
    fireEvent.change(await screen.findByLabelText('Name'), { target: { value: 'Office 3' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await closedSaying('This calendar is gone.');
    expect(screen.queryByRole('link', { name: 'Office' })).toBeNull();
  });

  it.each([
    [
      { code: 'value.invalid', path: ['body', 'time_zone'], params: { reason: 'required_without_parent' } },
      'Time zone',
      'A calendar without a parent needs a time zone.',
    ],
    [
      { code: 'calendar.cycle', path: ['body', 'parent_id'], params: { parent_id: 'c-lab' } },
      'Parent',
      'A calendar can’t inherit from itself or from a calendar that inherits from it.',
    ],
    [
      { code: 'calendar.too_deep', path: ['body', 'parent_id'], params: { max: 8 } },
      'Parent',
      'Calendars can inherit from each other at most 8 levels deep.',
    ],
  ])('shows %o at its field', async (error, label, text) => {
    const fake = api({
      'PATCH /api/v1/calendars/{calendar_id}': () => json(problem(422, 'validation_failed', { errors: [error] }), 422),
    });
    renderApp('/o/a/admin/advanced/calendars/c-office', fake);
    fireEvent.change(await screen.findByLabelText('Name'), { target: { value: 'Office 3' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText(text)).toBeTruthy();
    expect(screen.getByLabelText(label).getAttribute('aria-invalid')).toBe('true');
    expect((screen.getByLabelText('Name') as HTMLInputElement).value).toBe('Office 3');
  });

  it('shows the week refusals at the weeks, the day and the date', async () => {
    const fake = api({
      'PATCH /api/v1/calendars/{calendar_id}': () =>
        json(
          problem(422, 'validation_failed', {
            errors: [
              { code: 'value.invalid', path: ['body', 'weeks'], params: { reason: 'missing_base_week' } },
              { code: 'calendar.hours_overlap', path: ['body', 'weeks', 0, 'days', 'tue', 1], params: {} },
              { code: 'calendar.duplicate_week', path: ['body', 'weeks', 1, 'from'], params: { from: '2027-01-04' } },
            ],
          }),
          422,
        ),
    });
    renderApp('/o/a/admin/advanced/calendars/c-office', fake);
    await screen.findByRole('group', { name: 'Always' });
    fireEvent.click(screen.getByRole('button', { name: 'Add a pattern from a date' }));
    fireEvent.change(pattern('From a date').getByLabelText('From'), { target: { value: '2027-01-04' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(
      await screen.findByText('Exactly one working week must apply from the start, without a “From” date.'),
    ).toBeTruthy();
    expect(screen.getByRole('group', { name: 'Working weeks' }).getAttribute('aria-invalid')).toBe('true');
    const tuesday = pattern('Always').getByRole('group', { name: 'Tuesday' });
    expect(tuesday.getAttribute('aria-invalid')).toBe('true');
    expect(within(tuesday).getByText('The working hours of a day must be in order and must not overlap.')).toBeTruthy();
    expect(pattern('From a date').getByLabelText('From').getAttribute('aria-invalid')).toBe('true');
    expect(screen.getByText('Two week patterns start on the same date.')).toBeTruthy();
  });

  it('keeps a calendar that’s in use, saying what uses it', async () => {
    renderApp(
      '/o/a/admin/advanced/calendars',
      api({
        'DELETE /api/v1/calendars/{calendar_id}': () =>
          refused(409, 'calendar.in_use', { params: { used_by: 'resource_type' } }),
      }),
    );
    await screen.findByRole('link', { name: 'Office' });
    fireEvent.click(within(rowOf('Office')).getByRole('button', { name: 'Delete' }));
    fireEvent.click(await within(rowOf('Office')).findByRole('button', { name: 'Delete this calendar' }));
    expect(
      await within(rowOf('Office')).findByText('A resource type still uses this calendar, so it can’t be deleted.'),
    ).toBeTruthy();
  });

  it('says a calendar that’s gone is gone, over the list', async () => {
    const app = renderApp('/o/a/admin/advanced/calendars/c-nope', api());
    const dialog = await opened('Calendars');
    expect(await within(dialog).findByText('This calendar is gone.')).toBeTruthy();
    fireEvent.click(within(dialog).getAllByRole('button', { name: 'Close' })[0] as HTMLElement);
    expect(await screen.findByRole('link', { name: 'Office' })).toBeTruthy();
    expect(app.location()).toBe('/o/a/admin/advanced/calendars');
  });
});
