/** The resource types: the list, a new one and editing one in a dialog over it, deleting, and the refusals. */

import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { adminApi, calendarOut, page, resourceTypeOut, sent } from './admin';
import { choose, mouse } from './controls';
import { type Handler, json, problem, refused } from './fake-api';
import { closedSaying, opened, openRow } from './over-list';
import { renderApp, sessionOut } from './render';

const ROOM_FIELD = { key: 'room', label: 'Room', type: 'text', required: false, private: false };
const TYPES = [
  resourceTypeOut({
    id: 'rt-person',
    name: 'Person',
    capacity_unit: 'hours',
    default_capacity: 8,
    calendar_id: 'c-office',
  }),
  resourceTypeOut({ id: 'rt-device', name: 'Device', field_defs: [ROOM_FIELD], calendar_id: 'c-gone' }),
  resourceTypeOut({ id: 'rt-room', name: 'Room', capacity_unit: 'seats', default_capacity: 10 }),
];
const CALENDARS = [calendarOut({ id: 'c-office', name: 'Office hours' }), calendarOut({ id: 'c-lab', name: 'Lab' })];

function apiRoutes(routes: Record<string, Handler> = {}): Record<string, Handler> {
  return {
    'GET /api/v1/resource-types': () => page(TYPES),
    'GET /api/v1/calendars': () => page(CALENDARS),
    'GET /api/v1/resource-types/{resource_type_id}': (request) => {
      const found = TYPES.find((type) => type.id === request.params.resource_type_id);
      return found ? json(found) : refused(404, 'not_found');
    },
    ...routes,
  };
}

function api(routes: Record<string, Handler> = {}) {
  return adminApi(apiRoutes(routes));
}

async function table() {
  return screen.findByRole('table', { name: 'Resource types' });
}

function rowOf(name: string): HTMLElement {
  const link = screen.getByRole('link', { name });
  const row = link.closest('tr');
  if (!row) throw new Error(`no row for ${name}`);
  return row;
}

function cells(row: HTMLElement): string[] {
  return [...row.querySelectorAll('td')].slice(0, 5).map((cell) => cell.textContent ?? '');
}

function unit(name = 'Capacity unit') {
  return within(screen.getByRole('group', { name }));
}

/** The unit's four texts: English, its singular, German, its singular. */
function unitValues(name?: string): string[] {
  return (unit(name).getAllByRole('textbox') as HTMLInputElement[]).map((input) => input.value);
}

function setUnit(label: string, value: string): void {
  fireEvent.change(unit().getByLabelText(label), { target: { value } });
}

async function deleteRow(name: string) {
  fireEvent.click(within(rowOf(name)).getByRole('button', { name: 'Delete' }));
  fireEvent.click(await within(rowOf(name)).findByRole('button', { name: 'Delete this resource type' }));
}

describe('the resource types', () => {
  it('lists each with its unit, default capacity, calendar and fields', async () => {
    renderApp('/o/a/admin/advanced/resource-types', api());
    await table();
    expect(cells(rowOf('Person'))).toEqual(['Person', 'hours', '8', 'Office hours', '0 fields']);
    expect(cells(rowOf('Device'))).toEqual(['Device', 'units', '1', 'A calendar that’s gone', '1 field']);
    expect(cells(rowOf('Room'))).toEqual(['Room', 'seats', '10', 'None', '0 fields']);
    expect(screen.getByRole('link', { name: 'Device' }).getAttribute('href')).toBe(
      '/o/a/admin/advanced/resource-types/rt-device',
    );
    expect(screen.getByRole('link', { name: 'New resource type' }).getAttribute('href')).toBe(
      '/o/a/admin/advanced/resource-types/new',
    );
  });

  it('lists each unit in the reader’s language', async () => {
    const units = { en: { one: 'seat', other: 'seats' }, de: { one: 'Platz', other: 'Plätze' } };
    const type = resourceTypeOut({ id: 'rt-room', name: 'Room', capacity_unit: 'seats', capacity_unit_texts: units });
    const routes = apiRoutes({ 'GET /api/v1/resource-types': () => page([type]) });
    const german = sessionOut({ user: { ...sessionOut().user, locale: 'de' } });
    renderApp('/o/a/admin/advanced/resource-types', adminApi(routes, { session: german }));
    await screen.findByRole('table', { name: 'Ressourcentypen' });
    expect(cells(rowOf('Room'))[1]).toBe('Plätze');
  });

  it('creates one with its unit in English and German, and lists it', async () => {
    const list = [...TYPES];
    const fake = api({
      'GET /api/v1/resource-types': () => page(list),
      'POST /api/v1/resource-types': (request) => {
        const made = resourceTypeOut({ id: 'rt-new', ...(request.body as { name: string }) });
        list.push(resourceTypeOut({ id: made.id, name: made.name }));
        return json(made, 201);
      },
    });
    const app = renderApp('/o/a/admin/advanced/resource-types/new', fake);
    expect(await opened('New resource type')).toBeTruthy();
    fireEvent.change(await screen.findByLabelText('Name'), { target: { value: ' Microscope ' } });
    expect(unitValues()).toEqual(['units', 'unit', 'Stück', '']);
    setUnit('English', 'slots');
    setUnit('English, for exactly 1', ' slot ');
    setUnit('German', 'Termine');
    fireEvent.change(screen.getByLabelText('Default capacity'), { target: { value: '2.5' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create resource type' }));
    await closedSaying('Added Microscope.', 'Microscope');
    expect(app.location()).toBe('/o/a/admin/advanced/resource-types');
    expect(sent(fake.requests, 'POST', '/api/v1/resource-types')[0]?.body).toEqual({
      name: 'Microscope',
      capacity_unit: { en: { one: 'slot', other: 'slots' }, de: 'Termine' },
      default_capacity: 2.5,
      calendar_id: null,
      description: null,
      field_defs: [],
    });
  });

  it('takes its calendar and a field’s type from their lists with a mouse', async () => {
    mouse();
    const fake = api({
      'POST /api/v1/resource-types': (request) =>
        json(resourceTypeOut({ id: 'rt-new', ...(request.body as { name: string }) }), 201),
    });
    renderApp('/o/a/admin/advanced/resource-types/new', fake);
    fireEvent.change(await screen.findByLabelText('Name'), { target: { value: 'Microscope' } });
    await choose(screen.getByLabelText('Calendar'), 'Lab');
    fireEvent.click(screen.getByRole('button', { name: 'Add a field' }));
    const field = within(screen.getByRole('group', { name: 'Field 1' }));
    fireEvent.input(field.getByLabelText('Label'), { target: { value: 'Bought on' } });
    await choose(field.getByLabelText('Type'), 'Date');
    fireEvent.click(screen.getByRole('button', { name: 'Create resource type' }));
    await waitFor(() => expect(sent(fake.requests, 'POST', '/api/v1/resource-types')).toHaveLength(1));
    expect(sent(fake.requests, 'POST', '/api/v1/resource-types')[0]?.body).toMatchObject({
      name: 'Microscope',
      calendar_id: 'c-lab',
      field_defs: [{ key: 'bought_on', label: 'Bought on', type: 'date' }],
    });
  });

  it('starts a new one with the same unit in both languages for a German reader', async () => {
    const german = sessionOut({ user: { ...sessionOut().user, locale: 'de' } });
    renderApp('/o/a/admin/advanced/resource-types/new', adminApi(apiRoutes(), { session: german }));
    await screen.findByRole('group', { name: 'Kapazitätseinheit' });
    expect(unitValues('Kapazitätseinheit')).toEqual(['units', 'unit', 'Stück', '']);
  });

  it('shows a unit that is one text in the reader’s language, and keeps it unless it’s changed', async () => {
    const fake = api({
      'PATCH /api/v1/resource-types/{resource_type_id}': (request) =>
        json({ ...TYPES[2], ...(request.body as { name?: string }) }),
    });
    renderApp('/o/a/admin/advanced/resource-types/rt-room', fake);
    fireEvent.change(await screen.findByLabelText('Name'), { target: { value: 'Hall' } });
    expect(unitValues()).toEqual(['seats', '', '', '']);
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await closedSaying('Saved.', 'Room');
    await openRow('Room');
    setUnit('German', 'Plätze');
    setUnit('German, for exactly 1', 'Platz');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(sent(fake.requests, 'PATCH', '/api/v1/resource-types/rt-room')).toHaveLength(2));
    expect(sent(fake.requests, 'PATCH', '/api/v1/resource-types/rt-room').map((request) => request.body)).toEqual([
      { name: 'Hall' },
      { capacity_unit: { en: 'seats', de: { one: 'Platz', other: 'Plätze' } } },
    ]);
  });

  it('keeps a unit’s other languages when English or German changes', async () => {
    const type = resourceTypeOut({
      id: 'rt-room',
      name: 'Room',
      capacity_unit: 'seats',
      capacity_unit_texts: { en: { one: 'seat', other: 'seats' }, fr: { one: 'place', other: 'places' } },
    });
    const fake = api({
      'GET /api/v1/resource-types/{resource_type_id}': () => json(type),
      'PATCH /api/v1/resource-types/{resource_type_id}': () => json(type),
    });
    renderApp('/o/a/admin/advanced/resource-types/rt-room', fake);
    await screen.findByLabelText('Name');
    setUnit('English, for exactly 1', '');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(sent(fake.requests, 'PATCH', '/api/v1/resource-types/rt-room')).toHaveLength(1));
    expect(sent(fake.requests, 'PATCH', '/api/v1/resource-types/rt-room')[0]?.body).toEqual({
      capacity_unit: { en: 'seats', fr: { one: 'place', other: 'places' } },
    });
  });

  it('puts a refusal of a unit’s text at that text, and of no text at all at the unit', async () => {
    let path: (string | number)[] = ['capacity_unit', 'de', 'other'];
    const fake = api({
      'POST /api/v1/resource-types': () =>
        json(
          problem(422, 'validation_failed', {
            errors: [{ code: 'value.invalid', path, params: { reason: 'string_too_short' } }],
          }),
          422,
        ),
    });
    renderApp('/o/a/admin/advanced/resource-types/new', fake);
    await screen.findByLabelText('Name');
    setUnit('German', '');
    setUnit('German, for exactly 1', 'Stück');
    fireEvent.click(screen.getByRole('button', { name: 'Create resource type' }));
    await waitFor(() => expect(unit().getByLabelText('German').getAttribute('aria-invalid')).toBe('true'));
    path = ['capacity_unit'];
    for (const label of ['English', 'English, for exactly 1', 'German, for exactly 1']) setUnit(label, '');
    fireEvent.click(screen.getByRole('button', { name: 'Create resource type' }));
    const group = screen.getByRole('group', { name: 'Capacity unit' });
    await waitFor(() => expect(group.getAttribute('aria-invalid')).toBe('true'));
    const bodies = sent(fake.requests, 'POST', '/api/v1/resource-types').map((request) => request.body);
    expect(bodies.map((body) => (body as { capacity_unit: unknown }).capacity_unit)).toEqual([
      { en: { one: 'unit', other: 'units' }, de: { one: 'Stück', other: '' } },
      '',
    ]);
  });

  it('opens one over the list, sends only what changed, and starts again from what is stored', async () => {
    let stored = TYPES[0];
    const fake = api({
      'GET /api/v1/resource-types': () => page([stored]),
      'GET /api/v1/resource-types/{resource_type_id}': () => json(stored),
      'PATCH /api/v1/resource-types/{resource_type_id}': (request) => {
        stored = { ...stored, ...(request.body as object) } as typeof stored;
        return json(stored);
      },
    });
    const app = renderApp('/o/a/admin/advanced/resource-types', fake);
    const list = await table();
    await openRow('Person');
    expect(app.location()).toBe('/o/a/admin/advanced/resource-types/rt-person');
    expect(list.isConnected).toBe(true); // under the dialog
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'People' } });
    fireEvent.change(screen.getByLabelText('Calendar'), { target: { value: 'c-lab' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await closedSaying('Saved.', 'People');
    expect(app.location()).toBe('/o/a/admin/advanced/resource-types');
    await openRow('People');
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Person' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(sent(fake.requests, 'PATCH', '/api/v1/resource-types/rt-person')).toHaveLength(2));
    expect(sent(fake.requests, 'PATCH', '/api/v1/resource-types/rt-person').map((request) => request.body)).toEqual([
      { name: 'People', calendar_id: 'c-lab' },
      { name: 'Person' },
    ]);
  });

  it('sends the field definitions only when they differ', async () => {
    const fake = api({
      'PATCH /api/v1/resource-types/{resource_type_id}': (request) =>
        json({ ...TYPES[1], ...(request.body as object) }),
    });
    renderApp('/o/a/admin/advanced/resource-types/rt-device', fake);
    const description = await screen.findByLabelText('Description', { selector: 'textarea[name="description"]' });
    fireEvent.change(description, { target: { value: 'Things' } });
    const required = within(screen.getByRole('group', { name: 'Field 1' })).getByLabelText('Required');
    fireEvent.click(required);
    fireEvent.click(required);
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await closedSaying('Saved.', 'Device');
    await openRow('Device');
    fireEvent.click(within(screen.getByRole('group', { name: 'Field 1' })).getByLabelText('Required'));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(sent(fake.requests, 'PATCH', '/api/v1/resource-types/rt-device')).toHaveLength(2));
    expect(sent(fake.requests, 'PATCH', '/api/v1/resource-types/rt-device').map((request) => request.body)).toEqual([
      { description: 'Things' },
      { field_defs: [{ ...ROOM_FIELD, required: true }] },
    ]);
  });

  it('says when nothing changed', async () => {
    const fake = api();
    renderApp('/o/a/admin/advanced/resource-types', fake);
    await openRow('Person');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await closedSaying('Nothing changed.', 'Person');
    expect(sent(fake.requests, 'PATCH', '/api/v1/resource-types/rt-person')).toHaveLength(0);
  });

  it('shows an unknown field type and a duplicate key at their controls', async () => {
    const fake = api({
      'PATCH /api/v1/resource-types/{resource_type_id}': () =>
        json(
          problem(422, 'validation_failed', {
            errors: [
              { code: 'field.unknown_type', path: ['body', 'field_defs', 0, 'type'], params: { type: 'demo.x' } },
            ],
          }),
          422,
        ),
    });
    renderApp('/o/a/admin/advanced/resource-types/rt-device', fake);
    const label = within(await screen.findByRole('group', { name: 'Field 1' })).getByLabelText('Label');
    fireEvent.change(label, { target: { value: 'Rooms' } });
    fireEvent.input(label, { target: { value: 'Rooms' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('“demo.x” isn’t a field type this server has.')).toBeTruthy();
    expect(
      within(screen.getByRole('group', { name: 'Field 1' }))
        .getByLabelText('Type')
        .getAttribute('aria-invalid'),
    ).toBe('true');
    expect(
      (
        screen
          .getByRole('group', { name: 'Field 1' })
          .querySelector('input[name="field_defs.0.label"]') as HTMLInputElement
      ).value,
    ).toBe('Rooms');
  });

  it('says a duplicate key in its own words', async () => {
    const fake = api({
      'PATCH /api/v1/resource-types/{resource_type_id}': () =>
        json(
          problem(422, 'validation_failed', {
            errors: [
              {
                code: 'value.invalid',
                path: ['body', 'field_defs', 1, 'key'],
                params: { reason: 'duplicate_key' },
              },
            ],
          }),
          422,
        ),
    });
    renderApp('/o/a/admin/advanced/resource-types/rt-device', fake);
    fireEvent.click(await screen.findByRole('button', { name: 'Add a field' }));
    fireEvent.input(within(screen.getByRole('group', { name: 'Field 2' })).getByLabelText('Label'), {
      target: { value: 'Room' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    const key = within(screen.getByRole('group', { name: 'Field 2' })).getByLabelText('Key');
    await waitFor(() => expect(key.getAttribute('aria-invalid')).toBe('true'));
    expect(
      within(screen.getByRole('group', { name: 'Field 2' })).getByText('Two fields have the same key.'),
    ).toBeTruthy();
  });

  it('keeps a type that’s in use, saying why in its row', async () => {
    const fake = api({
      'DELETE /api/v1/resource-types/{resource_type_id}': () => refused(409, 'resource_type.in_use'),
    });
    renderApp('/o/a/admin/advanced/resource-types', fake);
    await table();
    await deleteRow('Person');
    expect(
      await within(rowOf('Person')).findByText('Resources still use this resource type, so it can’t be deleted.'),
    ).toBeTruthy();
  });

  it('moves the focus to the next row once one is deleted, and to the status line after the last', async () => {
    const fake = api({ 'DELETE /api/v1/resource-types/{resource_type_id}': () => new Response(null, { status: 204 }) });
    renderApp('/o/a/admin/advanced/resource-types', fake);
    await table();
    await deleteRow('Device');
    await waitFor(() => expect(screen.queryByRole('link', { name: 'Device' })).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('link', { name: 'Room' })));
    await deleteRow('Room');
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('link', { name: 'Person' })));
    await deleteRow('Person');
    await waitFor(() => expect(document.activeElement?.textContent).toBe('Deleted.'));
    expect(screen.getByText('No resource types yet.')).toBeTruthy();
  });

  it('says a type that’s gone is gone, over the list', async () => {
    const app = renderApp('/o/a/admin/advanced/resource-types/rt-nope', api());
    const dialog = await opened('Resource types');
    expect(await within(dialog).findByText('This resource type is gone.')).toBeTruthy();
    fireEvent.click(within(dialog).getAllByRole('button', { name: 'Close' })[0] as HTMLElement);
    expect(await table()).toBeTruthy();
    expect(app.location()).toBe('/o/a/admin/advanced/resource-types');
  });

  it('says so over the list when a type was deleted while it was open', async () => {
    let list = TYPES;
    const fake = api({
      'GET /api/v1/resource-types': () => page(list),
      'PATCH /api/v1/resource-types/{resource_type_id}': () => {
        list = TYPES.slice(1);
        return refused(404, 'not_found');
      },
    });
    renderApp('/o/a/admin/advanced/resource-types', fake);
    await openRow('Person');
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'People' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await closedSaying('This resource type is gone.');
    expect(screen.queryByRole('link', { name: 'Person' })).toBeNull();
  });

  it('shows a refusal in core’s words, without the line about giving roles', async () => {
    const fake = api({ 'PATCH /api/v1/resource-types/{resource_type_id}': () => refused(403, 'forbidden') });
    renderApp('/o/a/admin/advanced/resource-types/rt-person', fake);
    fireEvent.change(await screen.findByLabelText('Name'), { target: { value: 'People' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('You don’t have permission to do that.')).toBeTruthy();
    expect(screen.queryByText(/You can only give/)).toBeNull();
  });
});
