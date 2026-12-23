/**
 * Locations (M10 spec §4.1): where people work, each with its public holidays, time zone, working week and days off.
 * Those who may change them add, edit, reorder and delete them; everyone else reads the list.
 */

import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { type Handler, json, refused } from './fake-api';
import { BERLIN, LOCATIONS, locationOut, peopleWorld } from './people';
import { renderApp } from './render';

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

describe('locations', () => {
  it('lists the locations in their order, with how many people work there', async () => {
    renderApp('/o/a/locations', world(WRITER));
    const headings = await screen.findAllByRole('heading', { level: 2 });
    expect(headings.map((heading) => heading.textContent)).toEqual(['Berlin', 'Munich']);
    expect(within(rowOf('Berlin')).getByText('3 people')).toBeTruthy();
    expect(within(rowOf('Berlin')).getByText(/Europe\/Berlin/)).toBeTruthy();
  });

  it('adds a location: name, country, region, time zone, an office week', async () => {
    const api = world(WRITER, {
      [`POST ${LOCATIONS_PATH}`]: () => json(locationOut('loc-vienna', 'Vienna', { country: 'AT', region: null }), 201),
    });
    renderApp('/o/a/locations', api);
    fireEvent.click(await screen.findByRole('button', { name: 'Add a location' }));
    const form = screen.getByRole('form', { name: 'Add a location' });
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

  it('sends only what an edit changed', async () => {
    const api = world(WRITER, {
      'PATCH /api/v1/plugins/products/locations/{location_id}': () => json(LOCATIONS[0]),
    });
    renderApp('/o/a/locations', api);
    await screen.findAllByRole('heading', { level: 2 });
    fireEvent.click(await within(rowOf('Berlin')).findByRole('button', { name: 'Edit' }));
    const form = screen.getByRole('form', { name: 'Edit Berlin' });
    expect(((await within(form).findByRole('combobox', { name: 'Region' })) as HTMLSelectElement).value).toBe('BY');
    fireEvent.change(within(form).getByRole('textbox', { name: 'Name' }), { target: { value: 'Berlin HQ' } });
    fireEvent.change(within(form).getByRole('combobox', { name: 'Region' }), { target: { value: 'BE' } });
    fireEvent.click(within(form).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(sent(api, 'PATCH')).toHaveLength(1));
    expect(sent(api, 'PATCH')[0]?.path).toBe(`${LOCATIONS_PATH}/${BERLIN}`);
    expect(sent(api, 'PATCH')[0]?.body).toEqual({ name: 'Berlin HQ', region: 'BE' });
  });

  it('keeps the country and region when the list of countries can’t be read', async () => {
    const api = world(WRITER, {
      'GET /api/v1/holidays/countries': () => refused(500, 'internal'),
      'PATCH /api/v1/plugins/products/locations/{location_id}': () => json(LOCATIONS[0]),
    });
    renderApp('/o/a/locations', api);
    await screen.findAllByRole('heading', { level: 2 });
    fireEvent.click(await within(rowOf('Berlin')).findByRole('button', { name: 'Edit' }));
    const form = screen.getByRole('form', { name: 'Edit Berlin' });
    fireEvent.change(within(form).getByRole('textbox', { name: 'Name' }), { target: { value: 'Berlin HQ' } });
    fireEvent.click(within(form).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(sent(api, 'PATCH')).toHaveLength(1));
    expect(sent(api, 'PATCH')[0]?.body).toEqual({ name: 'Berlin HQ' });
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
    await screen.findAllByRole('heading', { level: 2 });
    fireEvent.click(await within(rowOf('Berlin')).findByRole('button', { name: 'Edit' }));
    const form = screen.getByRole('form', { name: 'Edit Berlin' });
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
    await screen.findAllByRole('heading', { level: 2 });
    expect(
      ((await within(rowOf('Munich')).findByRole('button', { name: 'Move Munich down' })) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
    fireEvent.click(within(rowOf('Berlin')).getByRole('button', { name: 'Move Berlin down' }));
    await waitFor(() => expect(sent(api, 'PATCH')[0]?.body).toEqual({ position: 1 }));
  });

  it('says at the row why a location can’t be deleted', async () => {
    renderApp(
      '/o/a/locations',
      world(WRITER, {
        'DELETE /api/v1/plugins/products/locations/{location_id}': () => refused(409, 'products.location_in_use'),
      }),
    );
    await screen.findAllByRole('heading', { level: 2 });
    fireEvent.click(await within(rowOf('Berlin')).findByRole('button', { name: 'Delete' }));
    fireEvent.click(within(rowOf('Berlin')).getByRole('button', { name: 'Delete Berlin' }));
    expect(
      await within(rowOf('Berlin')).findByText('People work at this location: move them to another one first.'),
    ).toBeTruthy();
  });

  it('shows others the list only', async () => {
    renderApp('/o/a/locations', world([]));
    await screen.findAllByRole('heading', { level: 2 });
    expect(screen.queryByRole('button', { name: 'Add a location' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Delete' })).toBeNull();
  });
});
