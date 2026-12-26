/** A calendar's public holidays and exceptions. */
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { adminApi, calendarOut, page, sent } from './admin';
import { choose, mouse } from './controls';
import { type Handler, json, problem } from './fake-api';
import { closedSaying } from './over-list';
import { renderApp, sessionOut } from './render';

const OFFICE = calendarOut({
  id: 'c-office',
  name: 'Office',
  holidays: [{ country: 'DE', subdivision: 'BY', categories: [], observed: false }],
  exceptions: [{ start_date: '2026-12-24', end_date: '2026-12-24', hours: [], name: 'Christmas Eve', day_value: 0.25 }],
});
const DE = {
  code: 'DE',
  categories: ['public', 'catholic', 'mystery'],
  languages: ['de'],
  regions: [
    { code: 'BY', name: 'Bayern' },
    { code: 'BE', name: 'Berlin' },
  ],
};

function api(routes: Record<string, Handler> = {}, session = sessionOut()) {
  return adminApi(
    {
      'GET /api/v1/calendars': () => page([OFFICE]),
      'GET /api/v1/calendars/{calendar_id}': () => json(OFFICE),
      'GET /api/v1/calendars/{calendar_id}/working-time': () =>
        json({ calendar_id: 'c-office', time_zone: 'Europe/Berlin', working: [], non_working: [] }),
      'GET /api/v1/holidays/countries': () => json([{ code: 'US' }, { code: 'DE' }, { code: 'AT' }]),
      'GET /api/v1/holidays/countries/{code}': (request) =>
        request.params.code === 'DE'
          ? json(DE)
          : json({ code: request.params.code, categories: ['public'], languages: [], regions: [] }),
      'POST /api/v1/calendars': (request) =>
        json(calendarOut({ id: 'c-new', ...(request.body as { name: string }) }), 201),
      ...routes,
    },
    { session },
  );
}

function group(name: string, scope: HTMLElement | Document = document) {
  return within(within(scope as HTMLElement).getByRole('group', { name }));
}

function created(fake: ReturnType<typeof api>) {
  return sent(fake.requests, 'POST', '/api/v1/calendars')[0]?.body as Record<string, unknown> | undefined;
}

async function newCalendar(fake: ReturnType<typeof api>) {
  renderApp('/o/a/admin/advanced/calendars/new', fake);
  fireEvent.change(await screen.findByLabelText('Name'), { target: { value: 'Office 2' } });
}

beforeEach(() => {
  vi.spyOn(Intl.DateTimeFormat.prototype, 'resolvedOptions').mockReturnValue({
    ...new Intl.DateTimeFormat('en', { timeZone: 'UTC' }).resolvedOptions(),
    timeZone: 'Europe/Berlin',
  });
});

afterEach(() => vi.restoreAllMocks());

describe('a calendar’s public holidays', () => {
  it('names the countries in the UI’s language, sorted', async () => {
    await newCalendar(api());
    fireEvent.click(screen.getByRole('button', { name: 'Add public holidays' }));
    const country = group('Holidays 1').getByLabelText('Country') as HTMLSelectElement;
    await waitFor(() => expect(country.options.length).toBe(4));
    expect([...country.options].map((option) => option.text).slice(1)).toEqual(['Austria', 'Germany', 'United States']);
  });

  it('names them in German under German', async () => {
    renderApp(
      '/o/a/admin/advanced/calendars/new',
      api({}, sessionOut({ user: { ...sessionOut().user, locale: 'de-DE' } })),
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Feiertage hinzufügen' }));
    const country = group('Feiertage 1').getByLabelText('Land') as HTMLSelectElement;
    await waitFor(() => expect(country.options.length).toBe(4));
    expect([...country.options].map((option) => option.text).slice(1)).toEqual([
      'Deutschland',
      'Österreich',
      'Vereinigte Staaten',
    ]);
    fireEvent.change(country, { target: { value: 'DE' } });
    const shown = within(await screen.findByRole('group', { name: 'Kategorien' }));
    await shown.findByRole('checkbox', { name: 'mystery' }); // the country's own, read once it is chosen
    const categories = shown.getAllByRole('checkbox');
    expect(categories.map((box) => box.closest('label')?.textContent?.trim())).toEqual([
      'Gesetzliche Feiertage',
      'Katholische Feiertage',
      'mystery',
    ]);
  });

  it('offers a country’s regions and categories, read once, with public holidays checked on a new row', async () => {
    const fake = api();
    await newCalendar(fake);
    fireEvent.click(screen.getByRole('button', { name: 'Add public holidays' }));
    fireEvent.click(screen.getByRole('button', { name: 'Add public holidays' }));
    const first = group('Holidays 1');
    await waitFor(() => expect((first.getByLabelText('Country') as HTMLSelectElement).options.length).toBe(4));
    fireEvent.change(first.getByLabelText('Country'), { target: { value: 'DE' } });
    fireEvent.change(group('Holidays 2').getByLabelText('Country'), { target: { value: 'DE' } });
    await waitFor(() =>
      expect([...(first.getByLabelText('Region') as HTMLSelectElement).options].map((option) => option.text)).toEqual([
        'Whole country',
        'Bayern',
        'Berlin',
      ]),
    );
    expect((first.getByLabelText('Public holidays') as HTMLInputElement).checked).toBe(true);
    expect((first.getByLabelText('Catholic holidays') as HTMLInputElement).checked).toBe(false);
    expect((first.getByLabelText('mystery') as HTMLInputElement).checked).toBe(false); // a category without a name
    expect((first.getByLabelText('Move to a weekday when it falls on a weekend') as HTMLInputElement).checked).toBe(
      true,
    );
    expect(sent(fake.requests, 'GET', '/api/v1/holidays/countries/DE')).toHaveLength(1);
    fireEvent.change(group('Holidays 2').getByLabelText('Region'), { target: { value: 'BE' } });
    fireEvent.click(group('Holidays 2').getByLabelText('Public holidays'));
    fireEvent.click(screen.getByRole('button', { name: 'Create calendar' }));
    await waitFor(() => expect(created(fake)).toBeDefined());
    expect(created(fake)?.holidays).toEqual([
      { country: 'DE', subdivision: null, categories: ['public'], observed: true },
      { country: 'DE', subdivision: 'BE', observed: true },
    ]);
  });

  it('takes the country and the region from their lists with a mouse', async () => {
    mouse();
    const fake = api();
    await newCalendar(fake);
    fireEvent.click(screen.getByRole('button', { name: 'Add public holidays' }));
    const row = group('Holidays 1');
    await waitFor(() => expect(row.getByLabelText('Country').getAttribute('aria-disabled')).not.toBe('true'));
    await choose(row.getByLabelText('Country'), 'Germany');
    await row.findByLabelText('Catholic holidays');
    await choose(row.getByLabelText('Region'), 'Bayern');
    fireEvent.click(row.getByLabelText('Catholic holidays'));
    fireEvent.click(screen.getByRole('button', { name: 'Create calendar' }));
    await waitFor(() => expect(created(fake)).toBeDefined());
    expect(created(fake)?.holidays).toEqual([
      { country: 'DE', subdivision: 'BY', categories: ['public', 'catholic'], observed: true },
    ]);
  });

  it('shows an unknown region at its row and keeps the rest', async () => {
    const fake = api({
      'PATCH /api/v1/calendars/{calendar_id}': () =>
        json(
          problem(422, 'validation_failed', {
            errors: [
              {
                code: 'calendar.unknown_region',
                path: ['body', 'holidays', 0, 'subdivision'],
                params: { part: 'subdivision', value: 'BY' },
              },
            ],
          }),
          422,
        ),
    });
    renderApp('/o/a/admin/advanced/calendars/c-office', fake);
    const row = await screen.findByRole('group', { name: 'Holidays 1' });
    await waitFor(() => expect((within(row).getByLabelText('Region') as HTMLSelectElement).value).toBe('BY'));
    fireEvent.click(within(row).getByLabelText('Move to a weekday when it falls on a weekend'));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await within(row).findByText('“BY” isn’t a known region of this country.')).toBeTruthy();
    expect(sent(fake.requests, 'PATCH', '/api/v1/calendars/c-office')[0]?.body).toEqual({
      holidays: [{ country: 'DE', subdivision: 'BY', observed: true }],
    });
  });
});

describe('a calendar’s exceptions', () => {
  it('sends a closed day and a day with hours, each counting as typed', async () => {
    const fake = api();
    await newCalendar(fake);
    fireEvent.click(screen.getByRole('button', { name: 'Add an exception' }));
    fireEvent.click(screen.getByRole('button', { name: 'Add an exception' }));
    const closed = group('Exception 1');
    fireEvent.change(closed.getByLabelText('First day'), { target: { value: '2026-12-24' } });
    fireEvent.change(closed.getByLabelText('Last day'), { target: { value: '2026-12-26' } });
    fireEvent.change(closed.getByLabelText('Name'), { target: { value: 'Holidays' } });
    const short = group('Exception 2');
    fireEvent.change(short.getByLabelText('First day'), { target: { value: '2026-12-31' } });
    fireEvent.change(short.getByLabelText('Last day'), { target: { value: '2026-12-31' } });
    fireEvent.click(short.getByLabelText('Open these hours'));
    fireEvent.change(short.getByLabelText('End'), { target: { value: '12:00' } });
    fireEvent.change(short.getByLabelText('Counts as'), { target: { value: '0.5' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create calendar' }));
    await waitFor(() => expect(created(fake)).toBeDefined());
    expect(created(fake)?.exceptions).toEqual([
      { start_date: '2026-12-24', end_date: '2026-12-26', name: 'Holidays', hours: [], day_value: 1 },
      {
        start_date: '2026-12-31',
        end_date: '2026-12-31',
        name: '',
        hours: [{ start: '09:00', end: '12:00' }],
        day_value: 0.5,
      },
    ]);
  });

  it('keeps a stored day value, and sends the exceptions only when they changed', async () => {
    const fake = api({
      'PATCH /api/v1/calendars/{calendar_id}': (request) => json({ ...OFFICE, ...(request.body as object) }),
    });
    renderApp('/o/a/admin/advanced/calendars/c-office', fake);
    const row = within(await screen.findByRole('group', { name: 'Exception 1' }));
    expect((row.getByLabelText('Counts as') as HTMLInputElement).value).toBe('0.25');
    fireEvent.change(screen.getByLabelText('Name', { selector: 'input[name="name"]' }), {
      target: { value: 'Office 4' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await closedSaying('Saved.', 'Office');
    fireEvent.click(screen.getByRole('link', { name: 'Office' }));
    fireEvent.change(within(await screen.findByRole('group', { name: 'Exception 1' })).getByLabelText('Name'), {
      target: { value: 'Heiligabend' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(sent(fake.requests, 'PATCH', '/api/v1/calendars/c-office')).toHaveLength(2));
    expect(sent(fake.requests, 'PATCH', '/api/v1/calendars/c-office').map((request) => request.body)).toEqual([
      { name: 'Office 4' },
      {
        exceptions: [
          { start_date: '2026-12-24', end_date: '2026-12-24', name: 'Heiligabend', hours: [], day_value: 0.25 },
        ],
      },
    ]);
  });

  it('shows overlapping exceptions at the second, and a last day before the first at its field', async () => {
    const fake = api({
      'POST /api/v1/calendars': () =>
        json(
          problem(422, 'validation_failed', {
            errors: [
              { code: 'calendar.exceptions_overlap', path: ['body', 'exceptions', 1], params: {} },
              {
                code: 'value.invalid',
                path: ['body', 'exceptions', 0, 'end_date'],
                params: { reason: 'before_start_date' },
              },
            ],
          }),
          422,
        ),
    });
    await newCalendar(fake);
    fireEvent.click(screen.getByRole('button', { name: 'Add an exception' }));
    fireEvent.click(screen.getByRole('button', { name: 'Add an exception' }));
    for (const name of ['Exception 1', 'Exception 2']) {
      fireEvent.change(group(name).getByLabelText('First day'), { target: { value: '2026-12-24' } });
      fireEvent.change(group(name).getByLabelText('Last day'), { target: { value: '2026-12-23' } });
    }
    fireEvent.click(screen.getByRole('button', { name: 'Create calendar' }));
    expect(await group('Exception 2').findByText('Two exceptions cover the same day.')).toBeTruthy();
    expect(screen.getByRole('group', { name: 'Exception 2' }).getAttribute('aria-invalid')).toBe('true');
    const last = group('Exception 1').getByLabelText('Last day');
    expect(last.getAttribute('aria-invalid')).toBe('true');
    expect(group('Exception 1').getByText('The last day can’t be before the first day.')).toBeTruthy();
  });
});
