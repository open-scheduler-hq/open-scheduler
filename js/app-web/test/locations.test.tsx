/**
 * Locations (M10 spec §4.1): where people work, each with its public holidays, time zone, working week and days off.
 * Those who may change them add and edit them in a dialog, reorder and delete them; everyone else reads the list.
 */

import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { choose, mouse, setDay, setTime } from './controls';
import { type Handler, json, refused } from './fake-api';
import { BERLIN, LOCATIONS, locationOut, MUNICH, peopleWorld } from './people';
import { pageHeadings, renderApp, sessionOut } from './render';

const LOCATIONS_PATH = '/api/v1/plugins/products/locations';
const WRITER = ['products.location_write'];

function world(can: string[], more: Record<string, Handler> = {}) {
  return peopleWorld({
    can,
    more: {
      'GET /api/v1/plugins/products/locations': () =>
        json({
          items: [
            { ...LOCATIONS[1], people: 0 },
            { ...LOCATIONS[0], people: 3 },
          ],
        }),
      'GET /api/v1/holidays/countries': () => json([{ code: 'DE' }, { code: 'AT' }]),
      'GET /api/v1/holidays/countries/{code}': (request) =>
        json({
          code: request.params.code,
          categories: [],
          languages: [],
          regions:
            request.params.code === 'DE'
              ? [
                  { code: 'BY', name: 'Bayern' },
                  { code: 'BE', name: 'Berlin' },
                ]
              : [],
        }),
      ...more,
    },
  });
}

/** A location's row; its buttons come once what the person may change is read, beside the locations. */
const rowOf = (name: string) => screen.getByRole('heading', { level: 2, name }).closest('li') as HTMLElement;
const sent = (api: ReturnType<typeof world>, method: string) =>
  api.requests.filter((request) => request.method === method && request.path.startsWith(LOCATIONS_PATH));

const closed = () => waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

describe('locations', () => {
  it('lists the locations in their order, with how many people work there', async () => {
    renderApp('/o/a/locations', world(WRITER));
    const headings = await pageHeadings();
    expect(headings.map((heading) => heading.textContent)).toEqual(['Berlin', 'Munich']);
    expect(within(rowOf('Berlin')).getByText('3 people')).toBeTruthy();
    expect(within(rowOf('Berlin')).getByText(/Europe\/Berlin/)).toBeTruthy();
    // Whose public holidays: by the region's name, not its code.
    expect(await within(rowOf('Munich')).findByText('Public holidays: Germany, Bayern')).toBeTruthy();
  });

  it('sets the time zone also by the country a new location starts with', async () => {
    const lists = { 'GET /api/v1/holidays/countries': () => json([{ code: 'DE' }, { code: 'JP' }]) };
    const session = sessionOut({ user: { ...sessionOut().user, locale: 'ja-JP' } });
    renderApp('/o/a/locations', world(WRITER, { ...lists, 'GET /api/app/v1/session': () => json(session) }));
    fireEvent.click(await screen.findByRole('button', { name: 'Add a location' }));
    const form = within(screen.getByRole('dialog', { name: 'Add a location' }));
    const country = await form.findByRole('combobox', { name: 'Country (public holidays)' });
    expect((country as HTMLSelectElement).value).toBe('JP');
    const zone = () => (form.getByRole('combobox', { name: 'Time zone' }) as HTMLSelectElement).value;
    await waitFor(() => expect(zone()).toBe('Asia/Tokyo'));
  });

  it('says that a location without a country has no public holidays', async () => {
    const more = {
      [`GET ${LOCATIONS_PATH}`]: () =>
        json({ items: [locationOut('loc-sea', 'At sea', { country: null, region: null })] }),
    };
    renderApp('/o/a/locations', world(WRITER, more));
    await screen.findByRole('heading', { level: 2, name: 'At sea' });
    expect(within(rowOf('At sea')).getByText('No public holidays')).toBeTruthy();
  });

  it('sets the time zone of a new location by its country, where that has one, until it is chosen', async () => {
    renderApp(
      '/o/a/locations',
      world(WRITER, { 'GET /api/v1/holidays/countries': () => json([{ code: 'AT' }, { code: 'JP' }, { code: 'US' }]) }),
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Add a location' }));
    const form = within(screen.getByRole('dialog', { name: 'Add a location' }));
    const country = await form.findByRole('combobox', { name: 'Country (public holidays)' });
    const zone = () => (form.getByRole('combobox', { name: 'Time zone' }) as HTMLSelectElement).value;
    const before = zone();
    fireEvent.change(country, { target: { value: 'US' } });
    expect(zone()).toBe(before); // several: the person chooses
    fireEvent.change(country, { target: { value: 'JP' } });
    expect(zone()).toBe('Asia/Tokyo');
    fireEvent.change(country, { target: { value: 'US' } });
    expect(zone()).toBe(before); // Tokyo's was only Japan's
    fireEvent.change(form.getByRole('combobox', { name: 'Time zone' }), { target: { value: 'Europe/Rome' } });
    fireEvent.change(country, { target: { value: 'AT' } });
    expect(zone()).toBe('Europe/Rome');
  });

  it('adds a location: name, country, region, time zone, an office week', async () => {
    const api = world(WRITER, {
      [`POST ${LOCATIONS_PATH}`]: () => json(locationOut('loc-vienna', 'Vienna', { country: 'AT', region: null }), 201),
    });
    renderApp('/o/a/locations', api);
    fireEvent.click(await screen.findByRole('button', { name: 'Add a location' }));
    const form = screen.getByRole('dialog', { name: 'Add a location' });
    fireEvent.change(within(form).getByRole('textbox', { name: 'Name' }), { target: { value: 'Vienna' } });
    fireEvent.change(await within(form).findByRole('combobox', { name: 'Country (public holidays)' }), {
      target: { value: 'AT' },
    });
    fireEvent.change(within(form).getByRole('combobox', { name: 'Time zone' }), { target: { value: 'Europe/Vienna' } });
    fireEvent.click(within(form).getByRole('button', { name: 'Add' }));
    await waitFor(() => expect(sent(api, 'POST')).toHaveLength(1));
    expect(sent(api, 'POST')[0]?.body).toMatchObject({
      name: 'Vienna',
      country: 'AT',
      region: null,
      time_zone: 'Europe/Vienna',
      days_off: [],
    });
    const body = sent(api, 'POST')[0]?.body as { weeks: { days: Record<string, unknown[]> }[] } | undefined;
    expect(body?.weeks[0]?.days.mon).toEqual([{ start: '09:00', end: '17:00' }]);
  });

  it('keeps the list while it is read again, and gives the focus to the location that was added or changed', async () => {
    const vienna = locationOut('loc-vienna', 'Vienna', { position: 2 });
    let items = LOCATIONS;
    const held: (() => void)[] = [];
    /** Answers the list's next reading, once it is asked for. */
    const answer = async () => {
      await waitFor(() => expect(held).toHaveLength(1));
      held.pop()?.();
    };
    const api = world(WRITER, {
      [`GET ${LOCATIONS_PATH}`]: () =>
        items === LOCATIONS
          ? json({ items })
          : new Promise<Response>((resolve) => {
              held.push(() => resolve(json({ items })));
            }),
      [`POST ${LOCATIONS_PATH}`]: () => {
        items = [...LOCATIONS, vienna];
        return json(vienna, 201);
      },
      'PATCH /api/v1/plugins/products/locations/{location_id}': () => json(vienna),
    });
    renderApp('/o/a/locations', api);
    await pageHeadings();
    const berlin = rowOf('Berlin');
    fireEvent.click(await screen.findByRole('button', { name: 'Add a location' }));
    const form = within(await screen.findByRole('dialog', { name: 'Add a location' }));
    fireEvent.change(form.getByRole('textbox', { name: 'Name' }), { target: { value: 'Vienna' } });
    fireEvent.click(form.getByRole('button', { name: 'Add' }));
    await closed();
    expect(berlin.isConnected).toBe(true);
    expect(screen.getByText('Vienna was added.')).toBeTruthy();
    await answer();
    const edit = await waitFor(() => within(rowOf('Vienna')).getByRole('button', { name: 'Edit' }));
    await waitFor(() => expect(document.activeElement).toBe(edit));

    fireEvent.click(edit);
    const again = within(await screen.findByRole('dialog', { name: 'Edit Vienna' }));
    fireEvent.change(again.getByRole('textbox', { name: 'Name' }), { target: { value: 'Wien' } });
    fireEvent.click(again.getByRole('button', { name: 'Save' }));
    await closed();
    await answer();
    await waitFor(() => expect(rowOf('Vienna').contains(document.activeElement)).toBe(true));
    expect(screen.getByText('Saved.')).toBeTruthy();
    expect(berlin.isConnected).toBe(true);
  });

  it('takes a location picked and typed with a mouse', async () => {
    mouse();
    const api = world(WRITER, {
      'GET /api/app/v1/session': () => json(sessionOut({ user: { ...sessionOut().user, locale: 'de-DE' } })),
      [`POST ${LOCATIONS_PATH}`]: () => json(locationOut('loc-hamburg', 'Hamburg'), 201),
    });
    renderApp('/o/a/locations', api);
    fireEvent.click(await screen.findByRole('button', { name: 'Standort hinzufügen' }));
    const form = within(screen.getByRole('dialog', { name: 'Standort hinzufügen' }));
    fireEvent.change(form.getByRole('textbox', { name: 'Name' }), { target: { value: 'Hamburg' } });
    await choose(await form.findByRole('combobox', { name: 'Land (Feiertage)' }), 'Österreich');
    const friday = within(form.getByRole('group', { name: 'Freitag' }));
    await setTime(friday.getByLabelText('Ende'), '14:30');
    fireEvent.click(form.getByRole('button', { name: 'Freien Tag hinzufügen' }));
    await setDay(form.getByLabelText('Erster Tag', { selector: '[role="group"]' }), '2027-05-07');
    fireEvent.click(form.getByRole('button', { name: 'Hinzufügen' }));
    await waitFor(() => expect(sent(api, 'POST')).toHaveLength(1));
    const body = sent(api, 'POST')[0]?.body as { weeks: { days: Record<string, unknown> }[] };
    expect(body).toMatchObject({
      name: 'Hamburg',
      country: 'AT',
      region: null,
      days_off: [{ start_date: '2027-05-07', end_date: '2027-05-07' }],
    });
    expect(body.weeks[0]?.days.fri).toEqual([{ start: '09:00', end: '14:30' }]);
    // The list read again doesn't have it yet: the focus is where it is said.
    await waitFor(() => expect(document.activeElement?.textContent).toBe('Hamburg wurde hinzugefügt.'));
  });

  it('sends only what an edit changed', async () => {
    const api = world(WRITER, {
      'PATCH /api/v1/plugins/products/locations/{location_id}': () => json(LOCATIONS[0]),
    });
    renderApp('/o/a/locations', api);
    await pageHeadings();
    fireEvent.click(await within(rowOf('Berlin')).findByRole('button', { name: 'Edit' }));
    const form = screen.getByRole('dialog', { name: 'Edit Berlin' });
    expect(((await within(form).findByRole('combobox', { name: 'Region' })) as HTMLSelectElement).value).toBe('BY');
    fireEvent.change(within(form).getByRole('textbox', { name: 'Name' }), { target: { value: 'Berlin HQ' } });
    fireEvent.change(within(form).getByRole('combobox', { name: 'Region' }), { target: { value: 'BE' } });
    fireEvent.click(within(form).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(sent(api, 'PATCH')).toHaveLength(1));
    expect(sent(api, 'PATCH')[0]?.path).toBe(`${LOCATIONS_PATH}/${BERLIN}`);
    expect(sent(api, 'PATCH')[0]?.body).toEqual({ name: 'Berlin HQ', region: 'BE' });
  });

  it.each([
    ['en', 'Edit', 'Company days off and special hours', 'Add a day off', 'Day off 1', 'Remove day off'],
    [
      'de',
      'Bearbeiten',
      'Betriebsfreie Tage und besondere Zeiten',
      'Freien Tag hinzufügen',
      'Freier Tag 1',
      'Freien Tag entfernen',
    ],
  ] as const)('names the company’s days off in %s', async (language, edit, title, add, row, remove) => {
    const session = { ...sessionOut(), user: { ...sessionOut().user, locale: language } };
    renderApp('/o/a/locations', world(WRITER, { 'GET /api/app/v1/session': () => json(session) }));
    await screen.findByRole('heading', { level: 2, name: 'Berlin' });
    fireEvent.click(await within(rowOf('Berlin')).findByRole('button', { name: edit }));
    const days = within(await screen.findByRole('group', { name: title }));
    fireEvent.click(days.getByRole('button', { name: add }));
    const first = within(days.getByRole('group', { name: row }));
    fireEvent.click(first.getByRole('button', { name: remove }));
    expect(days.queryByRole('group', { name: row })).toBeNull();
    expect(days.queryByText(/exception|ausnahme/i)).toBeNull();
  });

  it('keeps the country and region when the list of countries can’t be read', async () => {
    const api = world(WRITER, {
      'GET /api/v1/holidays/countries': () => refused(500, 'internal'),
      'PATCH /api/v1/plugins/products/locations/{location_id}': () => json(LOCATIONS[0]),
    });
    renderApp('/o/a/locations', api);
    await pageHeadings();
    fireEvent.click(await within(rowOf('Berlin')).findByRole('button', { name: 'Edit' }));
    const form = screen.getByRole('dialog', { name: 'Edit Berlin' });
    fireEvent.change(within(form).getByRole('textbox', { name: 'Name' }), { target: { value: 'Berlin HQ' } });
    fireEvent.click(within(form).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(sent(api, 'PATCH')).toHaveLength(1));
    expect(sent(api, 'PATCH')[0]?.body).toEqual({ name: 'Berlin HQ' });
  });

  it('offers no new location while the list couldn’t be read again', async () => {
    let fails = false;
    renderApp(
      '/o/a/locations',
      world(WRITER, {
        'GET /api/v1/plugins/products/locations': () => (fails ? refused(500, 'internal') : json({ items: LOCATIONS })),
        'PATCH /api/v1/plugins/products/locations/{location_id}': () => json(LOCATIONS[0]),
      }),
    );
    expect(await screen.findByRole('button', { name: 'Add a location' })).toBeTruthy();
    fails = true;
    fireEvent.click(screen.getByRole('button', { name: 'Move Berlin down' }));
    const again = await screen.findByRole('button', { name: 'Try again' });
    expect(screen.queryByRole('button', { name: 'Add a location' })).toBeNull();
    fails = false;
    fireEvent.click(again);
    fireEvent.click(await screen.findByRole('button', { name: 'Add a location' }));
    expect(screen.getByRole('dialog', { name: 'Add a location' })).toBeTruthy();
  });

  it('keeps the region when the country is changed and changed back', async () => {
    const regions: Record<string, { code: string; name: string }[]> = {
      DE: [
        { code: 'BY', name: 'Bayern' },
        { code: 'BE', name: 'Berlin' },
      ],
      AT: [{ code: '9', name: 'Wien' }],
    };
    const api = world(WRITER, {
      'GET /api/v1/holidays/countries/{code}': (request) =>
        json({ code: request.params.code, categories: [], languages: [], regions: regions[request.params.code ?? ''] }),
      'PATCH /api/v1/plugins/products/locations/{location_id}': () => json(LOCATIONS[0]),
    });
    renderApp('/o/a/locations', api);
    await pageHeadings();
    fireEvent.click(await within(rowOf('Berlin')).findByRole('button', { name: 'Edit' }));
    const form = screen.getByRole('dialog', { name: 'Edit Berlin' });
    const region = () => within(form).queryByRole<HTMLSelectElement>('combobox', { name: 'Region' });
    const country = await within(form).findByRole('combobox', { name: 'Country (public holidays)' });
    await waitFor(() => expect(region()?.value).toBe('BY'));
    fireEvent.change(country, { target: { value: 'AT' } });
    expect(region(), 'no other country’s regions while its own are read').toBeNull();
    await within(form).findByRole('option', { name: 'Wien' });
    fireEvent.change(country, { target: { value: 'DE' } });
    await within(form).findByRole('option', { name: 'Bayern' });
    expect(region()?.value).toBe('BY');
    fireEvent.change(within(form).getByRole('textbox', { name: 'Name' }), { target: { value: 'Berlin HQ' } });
    fireEvent.click(within(form).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(sent(api, 'PATCH')).toHaveLength(1));
    expect(sent(api, 'PATCH')[0]?.body).toEqual({ name: 'Berlin HQ' });
  });

  it('moves a location down', async () => {
    const api = world(WRITER, {
      'PATCH /api/v1/plugins/products/locations/{location_id}': () => json(LOCATIONS[0]),
    });
    renderApp('/o/a/locations', api);
    await pageHeadings();
    expect(
      ((await within(rowOf('Munich')).findByRole('button', { name: 'Move Munich down' })) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
    fireEvent.click(within(rowOf('Berlin')).getByRole('button', { name: 'Move Berlin down' }));
    await waitFor(() => expect(sent(api, 'PATCH')[0]?.body).toEqual({ position: 1 }));
  });

  it('shows no arrows for the only location there is', async () => {
    renderApp('/o/a/locations', world(WRITER, { [`GET ${LOCATIONS_PATH}`]: () => json({ items: [LOCATIONS[0]] }) }));
    await screen.findByRole('button', { name: 'Edit' });
    expect(screen.queryByRole('button', { name: /^Move / })).toBeNull();
  });

  it('keeps the focus on a moved location’s arrows, to press on', async () => {
    const order = [BERLIN, MUNICH, 'loc-vienna'];
    const api = world(WRITER, {
      [`GET ${LOCATIONS_PATH}`]: () =>
        json({
          items: order.map((id, position) =>
            locationOut(id, id === BERLIN ? 'Berlin' : id === MUNICH ? 'Munich' : 'Vienna', { position }),
          ),
        }),
      'PATCH /api/v1/plugins/products/locations/{location_id}': (request) => {
        const id = request.params.location_id ?? '';
        order.splice(order.indexOf(id), 1);
        order.splice((request.body as { position: number }).position, 0, id);
        return json(LOCATIONS[0]);
      },
    });
    renderApp('/o/a/locations', api);
    const names = async () => (await pageHeadings()).map((heading) => heading.textContent);
    const press = (name: string) => {
      const button = screen.getByRole('button', { name });
      button.focus();
      fireEvent.click(button);
    };
    const focused = () => document.activeElement?.getAttribute('aria-label');
    await screen.findByRole('button', { name: 'Move Berlin down' });
    press('Move Berlin down');
    await waitFor(async () => expect(await names()).toEqual(['Munich', 'Berlin', 'Vienna']));
    expect(focused()).toBe('Move Berlin down');
    press('Move Berlin down');
    await waitFor(async () => expect(await names()).toEqual(['Munich', 'Vienna', 'Berlin']));
    // Nothing is below it any more: the arrow beside it.
    expect(focused()).toBe('Move Berlin up');
  });

  it('says at the row why a location can’t be deleted', async () => {
    renderApp(
      '/o/a/locations',
      world(WRITER, {
        'DELETE /api/v1/plugins/products/locations/{location_id}': () => refused(409, 'products.location_in_use'),
      }),
    );
    await pageHeadings();
    fireEvent.click(await within(rowOf('Berlin')).findByRole('button', { name: 'Delete' }));
    fireEvent.click(within(rowOf('Berlin')).getByRole('button', { name: 'Delete Berlin' }));
    expect(
      await within(rowOf('Berlin')).findByText('People work at this location: move them to another one first.'),
    ).toBeTruthy();
  });

  it('shows others the list only', async () => {
    renderApp('/o/a/locations', world([]));
    await pageHeadings();
    expect(screen.queryByRole('button', { name: 'Add a location' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Delete' })).toBeNull();
  });
});
