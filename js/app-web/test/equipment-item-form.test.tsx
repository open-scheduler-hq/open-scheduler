/**
 * An item's form in the Catalogue (M10 spec §6.3): a new item made and placed in one write; a saved one changed with
 * only what changed, its own mark through the plugin and its place through its node; retiring it, offering it again,
 * and deleting it, which an item with bookings turns into retiring it; and none of the engine's words.
 */

import type { Schemas } from '@open-scheduler/core';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { forbiddenIn } from '../src/products/equipment/admin-words';
import { page as onePage, resourceOut, resourceTypeOut, sent } from './admin';
import { choose, chosen, dayOf, mouse, setDay } from './controls';
import { addSheet, removeSheets } from './css';
import {
  BOOKING_TYPES,
  CATALOGUE as CATALOGUE_ACTION,
  EQUIPMENT_STATE,
  EQUIPMENT_WORKSPACE,
  type EquipmentWorld,
  INSTRUMENTS,
  OUTAGE,
  QUALIFICATIONS,
} from './equipment';
import { ADMIN_NODES, ADMIN_RESOURCES, adminWorld, pageText, resourcesAnswer } from './equipment-admin';
import { json, refused } from './fake-api';
import { pageHeadings, renderApp } from './render';

vi.mock('@open-scheduler/react', () => {
  const view = (name: string) => () => <div data-testid={name} />;
  return { Timeline: view('timeline'), BookingList: view('list'), BookingForm: view('form'), Balances: view('b') };
});
vi.mock('@open-scheduler/react/calendar', () => ({ Calendar: () => <div data-testid="calendar" /> }));

beforeEach(() => window.localStorage.clear());

const CATALOGUE = '/o/a/equipment/catalogue';
const LANGUAGES = ['en', 'de'] as const;

type FieldDef = Schemas['FieldDef'];

const field = (key: string, label: string, type: string): FieldDef => ({
  key,
  label,
  type,
  required: false,
  private: false,
});
const THING = [
  field('image', 'Picture', 'image'),
  field('serial_number', 'Serial number', 'text'),
  field('location', 'Location', 'text'),
  field('responsible', 'Responsible', 'principals'),
];
const TYPES = [
  resourceTypeOut({ id: 'rt-instrument', name: 'Instruments', field_defs: THING }),
  resourceTypeOut({ id: 'rt-loan', name: 'Loan items', field_defs: THING }),
  resourceTypeOut({
    id: 'rt-room',
    name: 'Meeting rooms',
    field_defs: [field('image', 'Picture', 'image'), field('seats', 'Seats', 'number')],
  }),
  resourceTypeOut({ id: 'type-person', name: 'Person' }),
];

/** An admin's world whose items, tree and marked items the writes change, as the server would. */
/** `laptop`: more of the laptop's field values. */
function world(options: EquipmentWorld = {}, laptop: Record<string, unknown> = {}) {
  const resources = ADMIN_RESOURCES.map((resource) =>
    resource.id === 'r-laptop' ? { ...resource, fields: { serial_number: 'L-5', ...laptop } } : resource,
  );
  const nodes = [...ADMIN_NODES];
  const required = [...EQUIPMENT_STATE.required_items];
  return adminWorld({
    ...options,
    more: {
      'GET /api/v1/plugins/products/equipment': () =>
        json({ ...EQUIPMENT_STATE, required_items: [...required], can: [CATALOGUE_ACTION, QUALIFICATIONS, OUTAGE] }),
      'GET /api/v1/resource-types': () => onePage(TYPES),
      'GET /api/v1/workspaces/{workspace_id}/nodes': () => json(nodes),
      'GET /api/v1/resources': resourcesAnswer(resources),
      'POST /api/v1/plugins/products/equipment/items': (request) => {
        const body = request.body as Schemas['ResourceIn'] & {
          category_id: string;
          parent_id: string | null;
          qualification_required: boolean;
        };
        const made = resourceOut({
          id: 'r-new',
          name: body.name,
          resource_type_id: body.category_id,
          capacity: body.capacity ?? 1,
          fields: body.fields ?? {},
          description: body.description ?? null,
          external_id: 'eq-0123456789',
        });
        resources.push(made);
        if (body.qualification_required) required.push(made.id);
        nodes.push({
          id: 'n-new',
          workspace_id: EQUIPMENT_WORKSPACE,
          parent_id: body.parent_id,
          resource_id: made.id,
          label: null,
          position: 9,
        });
        return json(made, 201);
      },
      'PATCH /api/v1/resources/{resource_id}': (request) => {
        const at = resources.findIndex((resource) => resource.id === request.params.resource_id);
        const changed = { ...(resources[at] as Schemas['ResourceOut']), ...(request.body as object) };
        resources[at] = changed;
        return json(changed);
      },
      'DELETE /api/v1/resources/{resource_id}': (request) =>
        request.params.resource_id === 'r-microscope'
          ? refused(409, 'resource.in_use')
          : new Response(null, { status: 204 }),
      'PATCH /api/v1/plugins/products/equipment/items/{resource_id}': (request) => json(request.body),
      'PATCH /api/v1/nodes/{node_id}': (request) =>
        json({ ...nodes.find((node) => node.id === request.params.node_id), ...(request.body as object) }),
      'POST /api/v1/workspaces/{workspace_id}/nodes': (request) =>
        json(
          { id: 'n-made', workspace_id: EQUIPMENT_WORKSPACE, label: null, position: 0, ...(request.body as object) },
          201,
        ),
      ...(options.more ?? {}),
    },
  });
}

const loaded = () => waitFor(() => expect(document.querySelector('[aria-busy="true"]')).toBeNull());

async function open(search: string, api = world()) {
  const view = renderApp(`${CATALOGUE}${search}`, api);
  await pageHeadings();
  await loaded();
  return view;
}

const select = (label: string) => screen.getByLabelText(label) as HTMLSelectElement;
const input = (label: string) => screen.getByLabelText(label) as HTMLInputElement;
const optionsOf = (element: HTMLSelectElement) => [...element.options].map((option) => option.textContent);
const writes = (api: ReturnType<typeof world>) =>
  api.requests.filter((request) => request.method !== 'GET').map((request) => [request.method, request.path]);

describe('a new item', () => {
  it('is made in its category, placed where it was asked for and marked, in one write', async () => {
    const api = world();
    const view = await open('?item=new&place=n-lab', api);
    expect(screen.getByRole('heading', { level: 2, name: 'New item' })).toBeTruthy();
    const category = select('Category');
    expect(optionsOf(category)).toEqual(['Instruments', 'Loan items', 'Meeting rooms']);
    expect(category.value).toBe('rt-instrument');
    const place = select('Place');
    expect(place.value).toBe('n-lab');
    expect(optionsOf(place)).toEqual(['At the top, in no site', 'Main', 'Main / Lab', 'North']);
    // Every instrument needs a qualification: the mark shows it, and is fixed.
    expect(input('Needs a qualification').checked).toBe(true);
    expect(input('Needs a qualification').disabled).toBe(true);
    fireEvent.change(category, { target: { value: 'rt-loan' } });
    expect(input('Needs a qualification').checked).toBe(false);
    fireEvent.click(input('Needs a qualification'));
    fireEvent.change(input('Name'), { target: { value: ' Camera ' } });
    fireEvent.change(input('How many'), { target: { value: '3' } });
    fireEvent.change(screen.getByLabelText('Description'), { target: { value: 'With a strap' } });
    fireEvent.input(await screen.findByLabelText('Serial number'), { target: { value: 'C-1' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add the item' }));
    await waitFor(() => expect(view.location()).toBe(`${CATALOGUE}?item=r-new`));
    expect(sent(api.requests, 'POST', '/api/v1/plugins/products/equipment/items').map((r) => r.body)).toEqual([
      {
        category_id: 'rt-loan',
        name: 'Camera',
        capacity: 3,
        description: 'With a strap',
        fields: { serial_number: 'C-1' },
        parent_id: 'n-lab',
        qualification_required: true,
      },
    ]);
    expect(writes(api)).toEqual([['POST', '/api/v1/plugins/products/equipment/items']]);
    expect(await screen.findByText('Added Camera.')).toBeTruthy();
    expect(await screen.findByRole('heading', { level: 2, name: 'Item' })).toBeTruthy();
    expect(((await screen.findByLabelText('Name')) as HTMLInputElement).value).toBe('Camera');
  });

  it('opens with its own mark ticked once made, and the catalogue’s row says it', async () => {
    const api = world();
    const view = await open('?item=new&place=n-lab', api);
    fireEvent.change(select('Category'), { target: { value: 'rt-loan' } });
    fireEvent.click(input('Needs a qualification'));
    fireEvent.change(input('Name'), { target: { value: 'Camera' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add the item' }));
    await waitFor(() => expect(view.location()).toBe(`${CATALOGUE}?item=r-new`));
    await screen.findByRole('heading', { level: 2, name: 'Item' });
    // The form, once it shows, shows the mark it was made with.
    await screen.findByLabelText('Name');
    expect(input('Name').value).toBe('Camera');
    expect(input('Needs a qualification').checked).toBe(true);
    expect(input('Needs a qualification').disabled).toBe(false);
    fireEvent.click(screen.getByRole('link', { name: 'Back to the catalogue' }));
    const row = (await screen.findByRole('link', { name: 'Camera' })).closest('[data-entry]');
    expect(row?.textContent).toContain('Needs a qualification');
  });

  it('goes in the first category that takes items, and is offered only those', async () => {
    const archived = BOOKING_TYPES.map((type) => (type.id === INSTRUMENTS.id ? { ...type, archived: true } : type));
    await open('?item=new', world({ more: { 'GET /api/v1/booking-types': () => onePage(archived) } }));
    expect(optionsOf(select('Category'))).toEqual(['Loan items', 'Meeting rooms']);
    expect(select('Category').value).toBe('rt-loan');
    expect(input('Needs a qualification').disabled).toBe(false);
  });

  it('says to add a category first when there is none, and offers no Save', async () => {
    const api = world({
      more: {
        'GET /api/v1/plugins/products/equipment': () =>
          json({ ...EQUIPMENT_STATE, categories: [], can: [CATALOGUE_ACTION, QUALIFICATIONS, OUTAGE] }),
      },
    });
    await open('?item=new', api);
    expect(screen.getByText('An item needs a category: add one first.')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Add a category' }).getAttribute('href')).toBe(`${CATALOGUE}?category=new`);
    expect(screen.queryByRole('button', { name: 'Add the item' })).toBeNull();
    expect(screen.queryByLabelText('Name')).toBeNull();
  });

  it('is placed in a group only, never in an item', async () => {
    await open('?item=new&place=n-ada');
    expect(select('Place').value).toBe('top');
    expect(optionsOf(select('Place'))).toEqual(['At the top, in no site', 'Main', 'Main / Lab', 'North']);
  });

  it('goes at the top when no place is asked for', async () => {
    const api = world();
    await open('?item=new', api);
    expect(select('Place').value).toBe('top');
    fireEvent.change(input('Name'), { target: { value: 'Projector' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add the item' }));
    await waitFor(() => expect(sent(api.requests, 'POST', '/api/v1/plugins/products/equipment/items')).toHaveLength(1));
    expect(sent(api.requests, 'POST', '/api/v1/plugins/products/equipment/items')[0]?.body).toMatchObject({
      capacity: 1,
      parent_id: null,
      qualification_required: false,
      description: null,
    });
  });

  it.each(['0', '1.5', '', 'zwei'])('refuses %j pieces at their field, sending nothing', async (value) => {
    const api = world();
    await open('?item=new', api);
    fireEvent.change(input('Name'), { target: { value: 'Projector' } });
    fireEvent.change(input('How many'), { target: { value } });
    fireEvent.click(screen.getByRole('button', { name: 'Add the item' }));
    await waitFor(() => expect(input('How many').getAttribute('aria-invalid')).toBe('true'));
    expect(screen.getByText('Enter a whole number of 1 or more.')).toBeTruthy();
    expect(writes(api)).toEqual([]);
  });

  it('refuses an item without a name', async () => {
    const api = world();
    await open('?item=new', api);
    fireEvent.click(screen.getByRole('button', { name: 'Add the item' }));
    await waitFor(() => expect(input('Name').getAttribute('aria-invalid')).toBe('true'));
    expect(writes(api)).toEqual([]);
  });
});

describe('a saved item', () => {
  it('shows what it is, where it is and its link to its rules', async () => {
    await open('?item=r-laptop');
    expect(screen.getByRole('heading', { level: 2, name: 'Item' })).toBeTruthy();
    expect(screen.getByText('Main / Laptop')).toBeTruthy();
    expect(input('Name').value).toBe('Laptop');
    expect(input('How many').value).toBe('5');
    expect(select('Category').value).toBe('rt-loan');
    expect(select('Place').value).toBe('n-main');
    expect(input('Needs a qualification').checked).toBe(true);
    expect(input('Needs a qualification').disabled).toBe(false);
    expect(((await screen.findByLabelText('Serial number')) as HTMLInputElement).value).toBe('L-5');
    expect(screen.getByRole('link', { name: 'Its booking rules and opening hours' }).getAttribute('href')).toBe(
      '/o/a/equipment/settings?item=r-laptop',
    );
  });

  it('sends only what changed', async () => {
    const api = world();
    await open('?item=r-laptop', api);
    fireEvent.change(input('Name'), { target: { value: 'Laptop 2' } });
    fireEvent.change(input('How many'), { target: { value: '6' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Saved.')).toBeTruthy();
    expect(writes(api)).toEqual([['PATCH', '/api/v1/resources/r-laptop']]);
    expect(sent(api.requests, 'PATCH', '/api/v1/resources/r-laptop')[0]?.body).toEqual({
      name: 'Laptop 2',
      capacity: 6,
    });
  });

  it('says when nothing changed', async () => {
    const api = world();
    await open('?item=r-laptop', api);
    await screen.findByLabelText('Serial number');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Nothing changed.')).toBeTruthy();
    expect(writes(api)).toEqual([]);
  });

  it('changes its fields', async () => {
    const api = world();
    await open('?item=r-laptop', api);
    fireEvent.input(await screen.findByLabelText('Serial number'), { target: { value: 'L-6' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Saved.')).toBeTruthy();
    expect(sent(api.requests, 'PATCH', '/api/v1/resources/r-laptop')[0]?.body).toEqual({
      fields: { serial_number: 'L-6' },
    });
  });

  it('takes away its own mark through the plugin', async () => {
    const api = world();
    await open('?item=r-laptop', api);
    fireEvent.click(input('Needs a qualification'));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Saved.')).toBeTruthy();
    expect(writes(api)).toEqual([['PATCH', '/api/v1/plugins/products/equipment/items/r-laptop']]);
    expect(sent(api.requests, 'PATCH', '/api/v1/plugins/products/equipment/items/r-laptop')[0]?.body).toEqual({
      qualification_required: false,
    });
  });

  it('shows the mark of an item whose category needs a qualification ticked and fixed', async () => {
    await open('?item=r-microscope');
    expect(input('Needs a qualification').checked).toBe(true);
    expect(input('Needs a qualification').disabled).toBe(true);
    expect(screen.getByText('Every item of its category needs one: that is set in Settings.')).toBeTruthy();
  });

  it('moves to another place through its node', async () => {
    const api = world();
    await open('?item=r-laptop', api);
    fireEvent.change(select('Place'), { target: { value: 'n-lab' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Saved.')).toBeTruthy();
    expect(writes(api)).toEqual([['PATCH', '/api/v1/nodes/n-laptop']]);
    expect(sent(api.requests, 'PATCH', '/api/v1/nodes/n-laptop')[0]?.body).toEqual({
      parent_id: 'n-lab',
      position: 2,
    });
  });

  it('places an item that is in no place yet', async () => {
    const api = world();
    await open('?item=r-outside', api);
    const place = select('Place');
    expect(place.value).toBe('none');
    expect(optionsOf(place)[0]).toBe('Not placed');
    fireEvent.change(place, { target: { value: 'n-north' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Saved.')).toBeTruthy();
    expect(
      sent(api.requests, 'POST', `/api/v1/workspaces/${EQUIPMENT_WORKSPACE}/nodes`).map((request) => request.body),
    ).toEqual([{ resource_id: 'r-outside', parent_id: 'n-north' }]);
  });

  it.each([
    ['r-microscope', ['Instruments', 'Loan items', 'Meeting rooms']],
    ['r-laptop', ['Loan items', 'Meeting rooms']],
  ])('of %s is offered an archived category only when it is in it', async (id, offered) => {
    const archived = BOOKING_TYPES.map((type) => (type.id === INSTRUMENTS.id ? { ...type, archived: true } : type));
    await open(`?item=${id}`, world({ more: { 'GET /api/v1/booking-types': () => onePage(archived) } }));
    expect(optionsOf(select('Category'))).toEqual(offered);
  });

  it('moves to another category with its fields', async () => {
    const api = world();
    await open('?item=r-laptop', api);
    await screen.findByLabelText('Serial number');
    const behind =
      'Its values in fields the new category doesn’t have, and its own booking rules, stay behind with the old one.';
    expect(screen.queryByText(behind)).toBeNull();
    fireEvent.change(select('Category'), { target: { value: 'rt-instrument' } });
    expect(screen.getByText(behind)).toBeTruthy();
    // Every instrument needs one: its own mark is left as it is.
    expect(input('Needs a qualification').disabled).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Saved.')).toBeTruthy();
    expect(writes(api)).toEqual([['PATCH', '/api/v1/resources/r-laptop']]);
    expect(sent(api.requests, 'PATCH', '/api/v1/resources/r-laptop')[0]?.body).toEqual({
      resource_type_id: 'rt-instrument',
      fields: { serial_number: 'L-5' },
    });
  });

  it('shows a refusal of a field’s value at the field, by its label', async () => {
    const api = world({
      more: {
        // As the library refuses it (`validate_values`): its path, no params.
        'PATCH /api/v1/resources/{resource_id}': () =>
          refused(422, 'validation_failed', {
            errors: [{ code: 'field.required', path: ['fields', 'serial_number'], params: {}, overridable: false }],
          }),
      },
    });
    await open('?item=r-laptop', api);
    const serial = await screen.findByLabelText('Serial number');
    fireEvent.input(serial, { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(serial.getAttribute('aria-invalid')).toBe('true'));
    const said = serial.getAttribute('aria-describedby')?.split(' ') ?? [];
    expect(said.map((id) => document.getElementById(id)?.textContent)).toContain('“Serial number” is required.');
  });

  it('calls its place “Ort” in German', async () => {
    await open('?item=r-outside', world({ language: 'de' }));
    expect(select('Ort').value).toBe('none');
    expect(optionsOf(select('Ort'))[0]).toBe('Ohne Ort');
  });

  it('says there is no such item', async () => {
    await open('?item=r-nothing');
    expect(await screen.findByText('There’s no such item.')).toBeTruthy();
  });
});

describe('retiring and deleting an item', () => {
  it('leaves the page its one main button, “Save”', async () => {
    await open('?item=r-laptop');
    await screen.findByRole('button', { name: 'No longer offer it after this day' });
    const main = screen.getAllByRole('button').filter((button) => button.className.includes('MuiButton-contained'));
    expect(main.map((button) => button.textContent)).toEqual(['Save']);
  });

  it('is no longer offered after a day, and offered again', async () => {
    const api = world();
    await open('?item=r-laptop', api);
    fireEvent.change(input('Last day it’s offered'), { target: { value: '2027-04-30' } });
    fireEvent.click(screen.getByRole('button', { name: 'No longer offer it after this day' }));
    expect(await screen.findByText('Saved.')).toBeTruthy();
    expect(sent(api.requests, 'PATCH', '/api/v1/resources/r-laptop').map((request) => request.body)).toEqual([
      { active_until: '2027-04-30' },
    ]);
    expect(await screen.findByText('No longer offered after Apr 30, 2027')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Offer it again' }));
    await waitFor(() => expect(sent(api.requests, 'PATCH', '/api/v1/resources/r-laptop')).toHaveLength(2));
    expect(sent(api.requests, 'PATCH', '/api/v1/resources/r-laptop')[1]?.body).toEqual({ active_until: null });
    await waitFor(() => expect(screen.queryByText(/No longer offered after/)).toBeNull());
  });

  it('shows the last day of a retired item', async () => {
    await open('?item=r-old');
    expect(screen.getByText('No longer offered after Jun 30, 2026')).toBeTruthy();
    expect(input('Last day it’s offered').value).toBe('2026-06-30');
  });

  it('keeps an item with bookings and offers to retire it instead', async () => {
    const api = world();
    await open('?item=r-microscope', api);
    const area = screen.getByRole('region', { name: 'No longer offer it, or delete it' });
    fireEvent.click(within(area).getByRole('button', { name: 'Delete the item' }));
    fireEvent.click(within(area).getByRole('button', { name: 'Yes, delete it' }));
    expect((await within(area).findByRole('alert')).textContent).toBe(
      'It has bookings, so it is kept: retire it instead.',
    );
    await waitFor(() => expect(document.activeElement).toBe(input('Last day it’s offered')));
    expect(sent(api.requests, 'DELETE', '/api/v1/resources/r-microscope')).toHaveLength(1);
    expect(forbiddenIn(pageText(document.body), 'en')).toEqual([]);
  });

  it('deletes an item after one question, and goes back to the catalogue', async () => {
    const api = world();
    const view = await open('?item=r-outside', api);
    fireEvent.click(screen.getByRole('button', { name: 'Delete the item' }));
    fireEvent.click(screen.getByRole('button', { name: 'Yes, delete it' }));
    await waitFor(() => expect(view.location()).toBe(CATALOGUE));
    expect(await screen.findByText('Deleted Spare cable.')).toBeTruthy();
    expect(sent(api.requests, 'DELETE', '/api/v1/resources/r-outside')).toHaveLength(1);
  });
});

describe('with a mouse', () => {
  it('makes an item with its category and its place picked from their lists', async () => {
    mouse();
    const api = world();
    await open('?item=new', api);
    await choose(screen.getByLabelText('Category'), 'Meeting rooms');
    await choose(screen.getByLabelText('Place'), 'Main / Lab');
    expect([chosen(screen.getByLabelText('Category')), chosen(screen.getByLabelText('Place'))]).toEqual([
      'Meeting rooms',
      'Main / Lab',
    ]);
    fireEvent.change(input('Name'), { target: { value: 'Room Grace' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add the item' }));
    await waitFor(() =>
      expect(sent(api.requests, 'POST', '/api/v1/plugins/products/equipment/items').map((r) => r.body)).toEqual([
        expect.objectContaining({ category_id: 'rt-room', name: 'Room Grace', parent_id: 'n-lab' }),
      ]),
    );
  });

  it('retires it after a day typed key by key, and asks for one that was cleared', async () => {
    mouse();
    const api = world();
    await open('?item=r-laptop', api);
    const day = () => screen.getByLabelText('Last day it’s offered', { selector: '[role="group"]' });
    const retire = () => fireEvent.click(screen.getByRole('button', { name: 'No longer offer it after this day' }));
    fireEvent.click(within(day().parentElement as HTMLElement).getByTitle('Clear'));
    expect(dayOf(day())).toBe('');
    retire();
    expect(await screen.findByText('Pick a day.')).toBeTruthy();
    expect(sent(api.requests, 'PATCH', '/api/v1/resources/r-laptop')).toEqual([]);
    await setDay(day(), '2027-04-30');
    retire();
    expect(await screen.findByText('Saved.')).toBeTruthy();
    expect(sent(api.requests, 'PATCH', '/api/v1/resources/r-laptop').map((request) => request.body)).toEqual([
      { active_until: '2027-04-30' },
    ]);
  });
});

describe('the engine’s words', () => {
  it.each(
    LANGUAGES.flatMap((language) => ['?item=new&place=n-lab', '?item=r-laptop'].map((search) => [search, language])),
  )('aren’t said on %s (%s)', async (search, language) => {
    await open(search, world({ language: language as 'en' | 'de' }));
    await screen.findByLabelText('Serial number');
    expect(forbiddenIn(pageText(document.body), language as 'en' | 'de')).toEqual([]);
  });
});

describe('the item’s details', () => {
  afterEach(() => {
    removeSheets();
  });

  it('label their fields, space them and style the picture’s Remove as the form above does', async () => {
    await open('?item=r-laptop', world({}, { image: 'f-1' }));
    await screen.findByLabelText('Serial number');
    addSheet();
    const details = screen.getByRole('group', { name: 'Details' });
    const picture = within(details).getByText('Picture', { selector: 'legend' });
    const name = document.querySelector(`label[for="${input('Name').id}"]`) as HTMLElement;
    expect(getComputedStyle(picture).fontWeight).toBe(getComputedStyle(name).fontWeight);
    const fields = details.querySelector('.custom-fields') as HTMLElement;
    const form = screen.getByRole('form', { name: 'The item’s details' });
    expect(getComputedStyle(fields).display).toBe('grid');
    expect(getComputedStyle(fields).rowGap).toBe(getComputedStyle(form).rowGap);
    const remove = details.querySelector('.os-image-field button') as HTMLButtonElement;
    expect(remove.textContent).toBe('Remove');
    const button = screen.getByRole('button', { name: 'Delete the item' });
    // The theme says its padding by `padding-block` and `padding-inline`, which happy-dom doesn't read as the sides'.
    const padding = (style: CSSStyleDeclaration) =>
      `${style.getPropertyValue('padding-block')} ${style.getPropertyValue('padding-inline')}`;
    const of = getComputedStyle(button);
    expect(padding(of)).toBe('6px 14px');
    expect(padding(getComputedStyle(remove))).toBe(padding(of));
    for (const property of [
      'borderTopWidth',
      'borderTopStyle',
      'borderTopColor',
      'borderTopLeftRadius',
      'backgroundColor',
      'minHeight',
      'fontWeight',
      'cursor',
    ] as const) {
      expect([property, getComputedStyle(remove)[property]]).toEqual([property, getComputedStyle(button)[property]]);
    }
  });
});
