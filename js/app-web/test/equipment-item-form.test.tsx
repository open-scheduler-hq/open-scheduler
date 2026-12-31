/**
 * An item's dialog over the Catalogue (M10 spec §6.3): a new item made and placed in one write; a saved one changed
 * with only what changed, its own mark through the plugin and its place through its node; its last day; deleting it,
 * which an item with bookings turns into giving it a last day; the focus on its row afterwards, in a list that never
 * went blank; a category added from it, in a dialog over it; and none of the engine's words.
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
  LOANS,
  OUTAGE,
  QUALIFICATIONS,
} from './equipment';
import { ADMIN_NODES, ADMIN_RESOURCES, adminWorld, pageText, resourcesAnswer } from './equipment-admin';
import { json, refused } from './fake-api';
import { renderApp } from './render';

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

/**
 * An admin's world whose items, tree and marked items the writes change, as the server would. `laptop`: more of the
 * laptop's field values.
 */
function world(options: EquipmentWorld = {}, laptop: Record<string, unknown> = {}) {
  const resources = ADMIN_RESOURCES.map((resource) =>
    resource.id === 'r-laptop' ? { ...resource, fields: { serial_number: 'L-5', ...laptop } } : resource,
  );
  const nodes = [...ADMIN_NODES];
  const required = [...EQUIPMENT_STATE.required_items];
  const gone = (id: string | undefined) => {
    resources.splice(
      resources.findIndex((resource) => resource.id === id),
      1,
    );
    return new Response(null, { status: 204 });
  };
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
          : gone(request.params.resource_id),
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

const dialog = () => screen.getByRole('dialog');

async function open(search: string, api = world()) {
  const view = renderApp(`${CATALOGUE}${search}`, api);
  await screen.findByRole('dialog');
  await loaded();
  return view;
}

/** The dialog has closed, on the Catalogue's own address, whose list says `said`. */
async function closed(view: { location(): string }, said: string) {
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(view.location()).toBe(CATALOGUE);
  const line = within(screen.getByRole('region', { name: 'Items' })).getByText(said);
  expect(line.closest('[role="status"]')).toBeTruthy();
}

const itemLink = (name: string) => screen.getByRole('link', { name });

const select = (label: string) => screen.getByLabelText(label) as HTMLSelectElement;
const input = (label: string) => screen.getByLabelText(label) as HTMLInputElement;
const optionsOf = (element: HTMLSelectElement) => [...element.options].map((option) => option.textContent);
const writes = (api: ReturnType<typeof world>) =>
  api.requests.filter((request) => request.method !== 'GET').map((request) => [request.method, request.path]);

describe('a new item', () => {
  it('is made in its category, placed where it was asked for and marked, in one write', async () => {
    const api = world();
    const view = await open('?item=new&place=n-lab', api);
    expect(screen.getByRole('dialog', { name: 'New item' })).toBeTruthy();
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
    await closed(view, 'Added Camera.');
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
    // Its row, once the tree is read with it, has the focus.
    await waitFor(() => expect(document.activeElement).toBe(itemLink('Camera')));
  });

  it('is in the list with its own mark once made, and its dialog shows it ticked', async () => {
    const api = world();
    const view = await open('?item=new&place=n-lab', api);
    fireEvent.change(select('Category'), { target: { value: 'rt-loan' } });
    fireEvent.click(input('Needs a qualification'));
    fireEvent.change(input('Name'), { target: { value: 'Camera' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add the item' }));
    await closed(view, 'Added Camera.');
    const link = await screen.findByRole('link', { name: 'Camera' });
    await waitFor(() => expect(link.closest('[data-entry]')?.textContent).toContain('Needs a qualification'));
    fireEvent.click(itemLink('Camera'));
    expect(await screen.findByRole('dialog', { name: 'Edit Camera' })).toBeTruthy();
    expect(view.location()).toBe(`${CATALOGUE}?item=r-new`);
    expect(input('Name').value).toBe('Camera');
    expect(input('Needs a qualification').checked).toBe(true);
    expect(input('Needs a qualification').disabled).toBe(false);
  });

  it('goes in the first category that takes items, and is offered only those', async () => {
    const archived = BOOKING_TYPES.map((type) => (type.id === INSTRUMENTS.id ? { ...type, archived: true } : type));
    await open('?item=new', world({ more: { 'GET /api/v1/booking-types': () => onePage(archived) } }));
    expect(optionsOf(select('Category'))).toEqual(['Loan items', 'Meeting rooms']);
    expect(select('Category').value).toBe('rt-loan');
    expect(input('Needs a qualification').disabled).toBe(false);
  });

  it('says to add a category first when there is none, and can’t be saved', async () => {
    const api = world({
      more: {
        'GET /api/v1/plugins/products/equipment': () =>
          json({ ...EQUIPMENT_STATE, categories: [], can: [CATALOGUE_ACTION, QUALIFICATIONS, OUTAGE] }),
      },
    });
    await open('?item=new', api);
    expect(screen.getByText('An item needs a category: add one first.')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Add the item' }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.queryByLabelText('Name')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Add a category' }));
    expect(screen.getByRole('dialog', { name: 'New category' })).toBeTruthy();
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

  it('goes in the only site there is, so that choosing the site finds it', async () => {
    const oneSite = ADMIN_NODES.filter((node) => node.id === 'n-main' || node.id === 'n-lab');
    const api = world({ more: { 'GET /api/v1/workspaces/{workspace_id}/nodes': () => json(oneSite) } });
    await open('?item=new', api);
    expect(select('Place').value).toBe('n-main');
    fireEvent.change(input('Name'), { target: { value: 'Projector' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add the item' }));
    await waitFor(() => expect(sent(api.requests, 'POST', '/api/v1/plugins/products/equipment/items')).toHaveLength(1));
    expect(sent(api.requests, 'POST', '/api/v1/plugins/products/equipment/items')[0]?.body).toMatchObject({
      parent_id: 'n-main',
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
    expect(screen.getByRole('dialog', { name: 'Edit Laptop' })).toBeTruthy();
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

  it('sends only what changed, and its row has the focus then', async () => {
    const api = world();
    const view = await open('?item=r-laptop', api);
    fireEvent.change(input('Name'), { target: { value: 'Laptop 2' } });
    fireEvent.change(input('How many'), { target: { value: '6' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await closed(view, 'Saved.');
    expect(writes(api)).toEqual([['PATCH', '/api/v1/resources/r-laptop']]);
    expect(sent(api.requests, 'PATCH', '/api/v1/resources/r-laptop')[0]?.body).toEqual({
      name: 'Laptop 2',
      capacity: 6,
    });
    await waitFor(() => expect(document.activeElement).toBe(itemLink('Laptop 2')));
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

describe('an item’s last day, and deleting it', () => {
  it('leaves the dialog its one main button, “Save”', async () => {
    await open('?item=r-laptop');
    const main = screen.getAllByRole('button').filter((button) => button.className.includes('MuiButton-contained'));
    expect(main.map((button) => button.textContent)).toEqual(['Save']);
  });

  it('asks a new one for no last day, and offers no Delete', async () => {
    await open('?item=new');
    expect(screen.queryByLabelText('Last day it’s offered')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Delete the item' })).toBeNull();
  });

  it('is no longer offered after a day, and offered again', async () => {
    const api = world();
    const view = await open('?item=r-laptop', api);
    expect(input('Last day it’s offered').value).toBe('');
    fireEvent.change(input('Last day it’s offered'), { target: { value: '2027-04-30' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await closed(view, 'Saved.');
    expect(sent(api.requests, 'PATCH', '/api/v1/resources/r-laptop').map((request) => request.body)).toEqual([
      { active_until: '2027-04-30' },
    ]);
    expect(await screen.findByText('No longer offered after Apr 30, 2027')).toBeTruthy();
    fireEvent.click(itemLink('Laptop'));
    await screen.findByRole('dialog');
    expect(input('Last day it’s offered').value).toBe('2027-04-30');
    fireEvent.change(input('Last day it’s offered'), { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(sent(api.requests, 'PATCH', '/api/v1/resources/r-laptop')).toHaveLength(2));
    expect(sent(api.requests, 'PATCH', '/api/v1/resources/r-laptop')[1]?.body).toEqual({ active_until: null });
    await waitFor(() => expect(screen.queryByText('No longer offered after Apr 30, 2027')).toBeNull());
  });

  it('shows the last day of a retired item', async () => {
    await open('?item=r-old');
    expect(input('Last day it’s offered').value).toBe('2026-06-30');
  });

  it('keeps an item with bookings, says so and goes to its last day', async () => {
    const api = world();
    await open('?item=r-microscope', api);
    fireEvent.click(screen.getByRole('button', { name: 'Delete the item' }));
    fireEvent.click(screen.getByRole('button', { name: 'Yes, delete it' }));
    expect((await within(dialog()).findByRole('alert')).textContent).toBe(
      'It has bookings, so it can’t be deleted. Give it a last day instead.',
    );
    await waitFor(() => expect(document.activeElement).toBe(input('Last day it’s offered')));
    expect(sent(api.requests, 'DELETE', '/api/v1/resources/r-microscope')).toHaveLength(1);
    expect(forbiddenIn(pageText(document.body), 'en')).toEqual([]);
  });

  it('deletes an item after one question: the list says so, and has the focus', async () => {
    const api = world();
    const view = await open('?item=r-outside', api);
    fireEvent.click(screen.getByRole('button', { name: 'Delete the item' }));
    fireEvent.click(screen.getByRole('button', { name: 'Yes, delete it' }));
    await closed(view, 'Deleted Spare cable.');
    expect(sent(api.requests, 'DELETE', '/api/v1/resources/r-outside')).toHaveLength(1);
    await waitFor(() => expect(screen.queryByRole('link', { name: 'Spare cable' })).toBeNull());
    await waitFor(() => expect(document.activeElement?.textContent).toBe('Deleted Spare cable.'));
  });

  it('closes without a question once it is deleted, whatever was entered before', async () => {
    const view = await open('?item=r-outside');
    fireEvent.change(input('Name'), { target: { value: 'Another cable' } });
    fireEvent.click(screen.getByRole('button', { name: 'Delete the item' }));
    fireEvent.click(screen.getByRole('button', { name: 'Yes, delete it' }));
    await closed(view, 'Deleted Spare cable.');
  });
});

describe('the Catalogue under the dialog', () => {
  it('stays as it is while an item is opened, and while it is read again after saving', async () => {
    let answer = () => {};
    let waiting = Promise.resolve();
    const api = world({
      more: { 'GET /api/v1/workspaces/{workspace_id}/nodes': () => waiting.then(() => json(ADMIN_NODES)) },
    });
    const view = renderApp(CATALOGUE, api);
    const link = await screen.findByRole('link', { name: 'Laptop' });
    const entry = link.closest('[data-entry]') as HTMLElement;
    fireEvent.click(link);
    await screen.findByRole('dialog', { name: 'Edit Laptop' });
    expect(view.location()).toBe(`${CATALOGUE}?item=r-laptop`);
    expect(entry.isConnected).toBe(true);
    // The tree's next answer waits.
    const nodes = `/api/v1/workspaces/${EQUIPMENT_WORKSPACE}/nodes`;
    const before = sent(api.requests, 'GET', nodes).length;
    waiting = new Promise((resolve) => {
      answer = resolve;
    });
    fireEvent.change(input('Name'), { target: { value: 'Laptop 2' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await closed(view, 'Saved.');
    await waitFor(() => expect(sent(api.requests, 'GET', nodes).length).toBeGreaterThan(before));
    expect(entry.isConnected).toBe(true);
    answer();
    await waitFor(() => expect(document.activeElement).toBe(itemLink('Laptop 2')));
    expect(entry.isConnected).toBe(true);
  });

  it('shows what was stored when the rest of a save is refused, and saving again sends the rest', async () => {
    let refuse = true;
    const api = world({
      more: {
        'PATCH /api/v1/plugins/products/equipment/items/{resource_id}': (request) =>
          refuse ? refused(403, 'forbidden') : json(request.body),
      },
    });
    const view = await open('?item=r-laptop', api);
    fireEvent.change(input('Name'), { target: { value: 'Laptop 2' } });
    fireEvent.click(input('Needs a qualification'));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await within(dialog()).findByRole('alert');
    await waitFor(() => expect(screen.getByRole('link', { name: 'Laptop 2', hidden: true })).toBeTruthy());
    expect(input('Name').value).toBe('Laptop 2');
    expect(input('Needs a qualification').checked).toBe(false);
    refuse = false;
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await closed(view, 'Saved.');
    expect(writes(api)).toEqual([
      ['PATCH', '/api/v1/resources/r-laptop'],
      ['PATCH', '/api/v1/plugins/products/equipment/items/r-laptop'],
      ['PATCH', '/api/v1/plugins/products/equipment/items/r-laptop'],
    ]);
  });

  it('gives the focus back to what opened the dialog, once it is cancelled', async () => {
    const view = renderApp(CATALOGUE, world());
    const link = await screen.findByRole('link', { name: 'Add an item inside Lab' });
    link.focus();
    fireEvent.click(link);
    await screen.findByRole('dialog', { name: 'New item' });
    expect(view.location()).toBe(`${CATALOGUE}?item=new&place=n-lab`);
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(view.location()).toBe(CATALOGUE));
    await waitFor(() => expect(document.activeElement).toBe(link));
  });
});

it('an address that names an item and a category opens the item alone', async () => {
  await open('?item=r-laptop&category=rt-instrument');
  expect(screen.getAllByRole('dialog', { hidden: true })).toHaveLength(1);
  expect(screen.getByRole('dialog', { name: 'Edit Laptop' })).toBeTruthy();
});

it('and closes to the list, not to the category’s dialog', async () => {
  const view = await open('?item=r-laptop&category=new');
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  await waitFor(() => expect(view.location()).toBe(CATALOGUE));
  expect(screen.queryByRole('dialog')).toBeNull();
});

describe('a category added from a new item’s dialog', () => {
  /** A world whose new categories are there from then on. */
  function growing() {
    const types = [...TYPES];
    const bookingTypes = [...BOOKING_TYPES];
    const state = { ...EQUIPMENT_STATE, categories: [...EQUIPMENT_STATE.categories] };
    return world({
      more: {
        'GET /api/v1/plugins/products/equipment': () =>
          json({ ...state, can: [CATALOGUE_ACTION, QUALIFICATIONS, OUTAGE] }),
        'GET /api/v1/resource-types': () => onePage(types),
        'GET /api/v1/booking-types': () => onePage(bookingTypes),
        'POST /api/v1/plugins/products/equipment/categories': (request) => {
          const { name } = request.body as { name: string };
          const made = {
            resource_type_id: 'rt-camera',
            booking_type_id: 'bt-camera',
            preset: 'loan' as const,
            qualification_required: false,
            own_hours: false,
          };
          types.push(resourceTypeOut({ id: 'rt-camera', name, field_defs: [field('lens', 'Lens', 'text')] }));
          bookingTypes.push({ ...LOANS, id: 'bt-camera', name });
          state.categories.push(made);
          return json({ ...made, name }, 201);
        },
      },
    });
  }
  async function addCameras() {
    fireEvent.click(screen.getByRole('button', { name: 'Add a category' }));
    const over = screen.getByRole('dialog', { name: 'New category' });
    fireEvent.change(within(over).getByLabelText('Name'), { target: { value: 'Cameras' } });
    fireEvent.click(within(over).getByRole('button', { name: 'Add the category' }));
    await waitFor(() => expect(screen.getByRole('dialog').textContent).toContain('New item'));
  }

  it('is made in a dialog over it, and chosen in it, with all that was entered still there', async () => {
    const api = growing();
    const view = await open('?item=new&place=n-lab', api);
    fireEvent.change(input('Name'), { target: { value: 'Camera X1' } });
    await addCameras();
    expect(view.location()).toBe(`${CATALOGUE}?item=new&place=n-lab`);
    expect(input('Name').value).toBe('Camera X1');
    expect(select('Category').value).toBe('rt-camera');
    expect(document.activeElement).toBe(select('Category'));
    // Its fields, once Equipment is read with it.
    fireEvent.input(await screen.findByLabelText('Lens'), { target: { value: '50 mm' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add the item' }));
    await closed(view, 'Added Camera X1.');
    expect(sent(api.requests, 'POST', '/api/v1/plugins/products/equipment/items')[0]?.body).toMatchObject({
      category_id: 'rt-camera',
      name: 'Camera X1',
      parent_id: 'n-lab',
      fields: { lens: '50 mm' },
    });
  });

  it('is chosen by itself once, not again after the reader took another one', async () => {
    await open('?item=new', growing());
    await addCameras();
    await screen.findByLabelText('Lens');
    await choose(select('Category'), 'Loan items');
    fireEvent.input(await screen.findByLabelText('Serial number'), { target: { value: 'S-1' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add a category' }));
    const over = screen.getByRole('dialog', { name: 'New category' });
    fireEvent.click(within(over).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'New category' })).toBeNull());
    expect(chosen(select('Category'))).toBe('Loan items');
    expect(input('Serial number').value).toBe('S-1');
  });

  it('leaves the item’s dialog as it was when it is cancelled', async () => {
    await open('?item=new');
    fireEvent.change(input('Name'), { target: { value: 'Camera X1' } });
    const add = screen.getByRole('button', { name: 'Add a category' });
    add.focus();
    fireEvent.click(add);
    const over = screen.getByRole('dialog', { name: 'New category' });
    fireEvent.click(within(over).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.getByRole('dialog', { name: 'New item' })).toBeTruthy());
    expect(screen.queryByRole('dialog', { name: 'New category' })).toBeNull();
    expect(input('Name').value).toBe('Camera X1');
    expect(select('Category').value).toBe('rt-instrument');
    await waitFor(() => expect(document.activeElement).toBe(add));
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

  it('gives it a last day typed key by key, and offers it on once that is cleared', async () => {
    mouse();
    const api = world();
    const view = await open('?item=r-laptop', api);
    const day = () => screen.getByLabelText('Last day it’s offered', { selector: '[role="group"]' });
    await setDay(day(), '2027-04-30');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await closed(view, 'Saved.');
    await screen.findByText('No longer offered after Apr 30, 2027');
    fireEvent.click(itemLink('Laptop'));
    await screen.findByRole('dialog');
    expect(dayOf(day())).toBe('2027-04-30');
    fireEvent.click(within(day().parentElement as HTMLElement).getByTitle('Clear'));
    expect(dayOf(day())).toBe('');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(sent(api.requests, 'PATCH', '/api/v1/resources/r-laptop').map((request) => request.body)).toEqual([
        { active_until: '2027-04-30' },
        { active_until: null },
      ]),
    );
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

describe('its category’s fields', () => {
  afterEach(() => {
    removeSheets();
  });

  it('are labelled, spaced and have the picture’s Remove as the rest of the form', async () => {
    await open('?item=r-laptop', world({}, { image: 'f-1' }));
    await screen.findByLabelText('Serial number');
    addSheet();
    const fields = dialog().querySelector('.custom-fields') as HTMLElement;
    const picture = within(fields).getByText('Picture', { selector: 'legend' });
    const name = document.querySelector(`label[for="${input('Name').id}"]`) as HTMLElement;
    expect(getComputedStyle(picture).fontWeight).toBe(getComputedStyle(name).fontWeight);
    const part = fields.parentElement as HTMLElement;
    expect(getComputedStyle(fields).display).toBe('grid');
    expect(getComputedStyle(fields).rowGap).toBe(getComputedStyle(part).rowGap);
    const remove = fields.querySelector('.os-image-field button') as HTMLButtonElement;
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
