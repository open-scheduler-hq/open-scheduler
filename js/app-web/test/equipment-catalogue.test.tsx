/**
 * The Catalogue's first view and a category's dialog (M10 spec §6.3): Equipment's tree in its order with each item's
 * notes, then the items in no place of it; each row's actions in a menu, a group's "Add an item inside" in view, at any
 * width and by keyboard; a site or a group added and renamed in a dialog; a group removed only when empty; the
 * categories with their kinds, counts, CSV and deletion; adding and renaming a category and changing its fields; and
 * none of the engine's words, in English and German.
 */
import type { Schemas } from '@open-scheduler/core';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { forbiddenIn } from '../src/products/equipment/admin-words';
import { NARROW_PX } from '../src/shell/narrow';
import { page as onePage, resourceTypeOut, sent } from './admin';
import { choose, menuEntry, mouse, openRowMenu, pressInMenu } from './controls';
import {
  BOOKING_TYPES,
  CATALOGUE as CATALOGUE_ACTION,
  EQUIPMENT_STATE,
  EQUIPMENT_WORKSPACE,
  type EquipmentWorld,
  LOANS,
  OUTAGE,
  QUALIFICATIONS,
  RESOURCE_TYPES,
} from './equipment';
import { ADMIN_NODES, ADMIN_RESOURCES, adminWorld, pageText, resourcesAnswer } from './equipment-admin';
import { type FakeRequest, json, refused } from './fake-api';
import { mediaOf } from './pointer';
import { pageHeadings, renderApp } from './render';

vi.mock('@open-scheduler/react', () => {
  const view = (name: string) => () => <div data-testid={name} />;
  return { Timeline: view('timeline'), BookingList: view('list'), BookingForm: view('form'), Balances: view('b') };
});
vi.mock('@open-scheduler/react/calendar', () => ({ Calendar: () => <div data-testid="calendar" /> }));

beforeEach(() => window.localStorage.clear());
afterEach(() => vi.restoreAllMocks());

const CATALOGUE = '/o/a/equipment/catalogue';
const LANGUAGES = ['en', 'de'] as const;

type NodeOut = Schemas['NodeOut'];

/** An empty shelf in the lab, last. */
const SHELF: NodeOut = {
  id: 'n-shelf',
  workspace_id: EQUIPMENT_WORKSPACE,
  parent_id: 'n-lab',
  resource_id: null,
  label: 'Shelf',
  position: 2,
};

function nodeAnswer(request: FakeRequest, place: Partial<NodeOut>): Response {
  const found = [...ADMIN_NODES, SHELF].find((node) => node.id === request.params.node_id);
  return json({ ...(found ?? SHELF), ...place, ...(request.body as object) });
}

/** An admin's world where the tree's writes answer as the library does; `nodes`: the tree, `ADMIN_NODES` by default. */
function world(options: EquipmentWorld & { nodes?: NodeOut[] } = {}) {
  return adminWorld({
    ...options,
    more: {
      ...(options.nodes ? { 'GET /api/v1/workspaces/{workspace_id}/nodes': () => json(options.nodes) } : {}),
      'PATCH /api/v1/nodes/{node_id}': (request) => nodeAnswer(request, {}),
      'POST /api/v1/workspaces/{workspace_id}/nodes': (request) =>
        json({ ...SHELF, id: 'n-made', position: 0, ...(request.body as object) }, 201),
      'DELETE /api/v1/plugins/products/equipment/groups/{node_id}': (request) =>
        request.params.node_id === 'n-shelf'
          ? new Response(null, { status: 204 })
          : refused(409, 'products.group_not_empty', {
              params: { entries: request.params.node_id === 'n-lab' ? 2 : 1 },
            }),
      'DELETE /api/v1/plugins/products/equipment/categories/{resource_type_id}': (request) =>
        request.params.resource_type_id === 'rt-room'
          ? new Response(null, { status: 204 })
          : refused(409, 'products.category_in_use'),
      ...(options.more ?? {}),
    },
  });
}

const loaded = () => waitFor(() => expect(document.querySelector('[aria-busy="true"]')).toBeNull());

/** The section of the view named `name` (its heading). */
const section = (name: string) => screen.getByRole('region', { name });

/** The tree's entry (its own line, not what is under it) named `name`. */
function entry(name: string): HTMLElement {
  const found = [...document.querySelectorAll<HTMLElement>('[data-entry]')].find(
    (element) => element.querySelector('[data-name]')?.textContent === name,
  );
  if (!found) throw new Error(`no entry ${name}`);
  return found;
}

/** The tree's entry `name`'s actions, shown. */
function actions(name: string) {
  const scope = within(entry(name));
  const menu = scope.getByRole('button', { name: `Actions for ${name}` });
  if (menu.getAttribute('aria-expanded') !== 'true') fireEvent.click(menu);
  return scope;
}

const names = (root: HTMLElement) =>
  [...root.querySelectorAll('[data-entry] [data-name]')].map((element) => element.textContent);

async function openCatalogue(api = world()) {
  const view = renderApp(CATALOGUE, api);
  await pageHeadings();
  await loaded();
  await waitFor(() => expect(document.querySelector('[data-entry]')).not.toBeNull());
  return view;
}

function narrowScreen() {
  vi.spyOn(window, 'matchMedia').mockImplementation(
    mediaOf((query) => query.includes(`max-width: ${NARROW_PX - 0.02}px`)),
  );
}

describe('the tree', () => {
  it('lists sites, groups and items in the tree’s order, then the items in no place of it', async () => {
    await openCatalogue();
    expect(names(section('Items')).slice(0, 8)).toEqual([
      'Main',
      'Lab',
      'Microscope',
      'Old microscope',
      'Laptop',
      'North',
      'An entry that isn’t an item',
      'Room Ada',
    ]);
    const outside = section('Not placed');
    expect(names(outside)).toEqual(['Spare cable']);
    expect(within(outside).getByRole('link', { name: 'Spare cable' }).getAttribute('href')).toBe(
      `${CATALOGUE}?item=r-outside`,
    );
  });

  it('says of each item its category, its units, whether it needs a qualification and its last day', async () => {
    await openCatalogue();
    expect(within(entry('Laptop')).getByRole('link', { name: 'Laptop' }).getAttribute('href')).toBe(
      `${CATALOGUE}?item=r-laptop`,
    );
    const laptop = entry('Laptop').textContent ?? '';
    expect(laptop).toContain('Loan items');
    expect(laptop).toContain('5 units');
    expect(laptop).toContain('Needs a qualification'); // its own mark
    const microscope = entry('Microscope').textContent ?? '';
    expect(microscope).toContain('Instruments');
    expect(microscope).toContain('Needs a qualification'); // its category's switch
    expect(microscope).not.toContain('units');
    expect(entry('Old microscope').textContent).toContain('No longer offered after Jun 30, 2026');
    const room = entry('Room Ada').textContent ?? '';
    expect(room).toContain('Meeting rooms');
    expect(room).not.toContain('Needs a qualification');
    expect(room).not.toContain('No longer offered');
  });

  it('moves an entry in one write, says so and reads the tree again', async () => {
    const api = world();
    await openCatalogue(api);
    const lab = actions('Lab');
    expect((lab.getByRole('button', { name: 'Move up' }) as HTMLButtonElement).disabled).toBe(true);
    const reads = sent(api.requests, 'GET', `/api/v1/workspaces/${EQUIPMENT_WORKSPACE}/nodes`).length;
    fireEvent.click(lab.getByRole('button', { name: 'Out of its group' }));
    expect(await screen.findByText('Moved Lab.')).toBeTruthy();
    expect(sent(api.requests, 'PATCH', '/api/v1/nodes/n-lab').map((request) => request.body)).toEqual([
      { parent_id: null, position: 1 },
    ]);
    await waitFor(() =>
      expect(sent(api.requests, 'GET', `/api/v1/workspaces/${EQUIPMENT_WORKSPACE}/nodes`).length).toBeGreaterThan(
        reads,
      ),
    );
    // The same action again, once the tree is read anew.
    await waitFor(() =>
      expect(document.activeElement).toBe(within(entry('Lab')).getByRole('button', { name: 'Out of its group' })),
    );
  });

  it('moves an item into the group above it', async () => {
    const api = world();
    await openCatalogue(api);
    fireEvent.click(actions('Laptop').getByRole('button', { name: 'Into the entry above' }));
    expect(await screen.findByText('Moved Laptop.')).toBeTruthy();
    expect(sent(api.requests, 'PATCH', '/api/v1/nodes/n-laptop').map((request) => request.body)).toEqual([
      { parent_id: 'n-lab', position: 2 },
    ]);
  });

  it('offers to move an entry into the one above only when that is a group', async () => {
    await openCatalogue();
    const into = (name: string) =>
      (actions(name).getByRole('button', { name: 'Into the entry above' }) as HTMLButtonElement).disabled;
    expect(into('Old microscope')).toBe(true); // the microscope above it is an item
    expect(into('Laptop')).toBe(false); // the lab
    expect(into('Room Ada')).toBe(false); // North
    expect(into('North')).toBe(false); // Main
  });

  it('adds a site, and a group inside another, each in a dialog; its row has the focus then', async () => {
    const nodes = [...ADMIN_NODES];
    const api = world({
      nodes,
      more: {
        'POST /api/v1/workspaces/{workspace_id}/nodes': (request) => {
          const made = { ...SHELF, id: `n-made-${nodes.length}`, position: 9, ...(request.body as object) };
          nodes.push(made);
          return json(made, 201);
        },
      },
    });
    await openCatalogue(api);
    fireEvent.click(screen.getByRole('button', { name: 'Add a site' }));
    const site = screen.getByRole('dialog', { name: 'New site' });
    fireEvent.change(within(site).getByLabelText('Name of the new site'), { target: { value: ' South ' } });
    fireEvent.click(within(site).getByRole('button', { name: 'Add' }));
    expect(await screen.findByText('Added South.')).toBeTruthy();
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(entry('South').contains(document.activeElement)).toBe(true));
    fireEvent.click(actions('Lab').getByRole('button', { name: 'Add a group inside' }));
    const group = screen.getByRole('dialog', { name: 'New group' });
    fireEvent.change(within(group).getByLabelText('Name of the new group in Lab'), { target: { value: 'Shelf 2' } });
    fireEvent.click(within(group).getByRole('button', { name: 'Add' }));
    expect(await screen.findByText('Added Shelf 2.')).toBeTruthy();
    await waitFor(() => expect(entry('Shelf 2').contains(document.activeElement)).toBe(true));
    expect(
      sent(api.requests, 'POST', `/api/v1/workspaces/${EQUIPMENT_WORKSPACE}/nodes`).map((request) => request.body),
    ).toEqual([
      { label: 'South', parent_id: null },
      { label: 'Shelf 2', parent_id: 'n-lab' },
    ]);
  });

  it('refuses a group without a name, sending nothing', async () => {
    const api = world();
    await openCatalogue(api);
    fireEvent.click(screen.getByRole('button', { name: 'Add a site' }));
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    const field = screen.getByLabelText('Name of the new site');
    await waitFor(() => expect(field.getAttribute('aria-invalid')).toBe('true'));
    expect(screen.getByText('Enter a name.')).toBeTruthy();
    expect(sent(api.requests, 'POST', `/api/v1/workspaces/${EQUIPMENT_WORKSPACE}/nodes`)).toEqual([]);
  });

  it('says at the name’s field that a group’s name can’t hold “ / ”, sending nothing', async () => {
    const api = world();
    await openCatalogue(api);
    fireEvent.click(actions('Lab').getByRole('button', { name: 'Rename' }));
    const field = screen.getByLabelText('New name of Lab');
    fireEvent.change(field, { target: { value: 'Lab B / Shelf 2' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(field.getAttribute('aria-invalid')).toBe('true'));
    expect(screen.getByText(/A name can’t contain “ \/ ”/)).toBeTruthy();
    expect(sent(api.requests, 'PATCH', '/api/v1/nodes/n-lab')).toEqual([]);
  });

  it('renames a site and reads Equipment’s sites again', async () => {
    const api = world();
    await openCatalogue(api);
    const reads = sent(api.requests, 'GET', '/api/v1/plugins/products/equipment').length;
    fireEvent.click(actions('North').getByRole('button', { name: 'Rename' }));
    const field = screen.getByLabelText('New name of North') as HTMLInputElement;
    expect(field.value).toBe('North');
    fireEvent.change(field, { target: { value: 'South' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Renamed to South.')).toBeTruthy();
    expect(sent(api.requests, 'PATCH', '/api/v1/nodes/n-north').map((request) => request.body)).toEqual([
      { label: 'South' },
    ]);
    await waitFor(() =>
      expect(sent(api.requests, 'GET', '/api/v1/plugins/products/equipment').length).toBeGreaterThan(reads),
    );
  });

  it('links a group’s QR codes and an item added inside it, and the toolbar’s', async () => {
    await openCatalogue();
    const lab = actions('Lab');
    expect(lab.getByRole('link', { name: 'QR codes' }).getAttribute('href')).toBe(`${CATALOGUE}?qr=n-lab`);
    expect(lab.getByRole('link', { name: 'Add an item inside Lab' }).getAttribute('href')).toBe(
      `${CATALOGUE}?item=new&place=n-lab`,
    );
    expect(screen.getByRole('link', { name: 'Add an item' }).getAttribute('href')).toBe(`${CATALOGUE}?item=new`);
    expect(screen.getByRole('link', { name: 'Print QR codes' }).getAttribute('href')).toBe(`${CATALOGUE}?qr=all`);
    // An item's entry only moves.
    expect(actions('Laptop').queryByRole('button', { name: 'Rename' })).toBeNull();
    expect(actions('Laptop').queryByRole('button', { name: 'Remove' })).toBeNull();
  });

  it.each([
    ['Lab', '2 entries are still in this group: move or remove them first.'],
    ['North', 'One entry is still in this group: move or remove them first.'],
  ])('keeps the group %s that has entries, and says how many', async (name, said) => {
    const api = world();
    await openCatalogue(api);
    fireEvent.click(actions(name).getByRole('button', { name: 'Remove' }));
    fireEvent.click(within(entry(name)).getByRole('button', { name: 'Yes, remove it' }));
    expect((await screen.findByRole('alert')).textContent).toBe(said);
    expect(names(section('Items'))).toContain(name);
  });

  it('removes an empty group and reads the tree again', async () => {
    const api = world({ nodes: [...ADMIN_NODES, SHELF] });
    await openCatalogue(api);
    const reads = sent(api.requests, 'GET', `/api/v1/workspaces/${EQUIPMENT_WORKSPACE}/nodes`).length;
    fireEvent.click(actions('Shelf').getByRole('button', { name: 'Remove' }));
    fireEvent.click(within(entry('Shelf')).getByRole('button', { name: 'Yes, remove it' }));
    expect(await screen.findByText('Removed Shelf.')).toBeTruthy();
    expect(sent(api.requests, 'DELETE', '/api/v1/plugins/products/equipment/groups/n-shelf')).toHaveLength(1);
    await waitFor(() =>
      expect(sent(api.requests, 'GET', `/api/v1/workspaces/${EQUIPMENT_WORKSPACE}/nodes`).length).toBeGreaterThan(
        reads,
      ),
    );
  });

  it('says so when the tree is empty', async () => {
    renderApp(CATALOGUE, world({ nodes: [] }));
    expect(
      await screen.findByText('There are no sites, groups or items yet. Add a site, then the items in it.'),
    ).toBeTruthy();
    // The next step, once on the page: the site's form opens from it.
    fireEvent.click(screen.getByRole('button', { name: 'Add a site' }));
    expect(document.activeElement).toBe(screen.getByLabelText('Name of the new site'));
  });

  it('offers the first item beside the first site when there is nothing at all', async () => {
    renderApp(CATALOGUE, world({ nodes: [], more: { 'GET /api/v1/resources': resourcesAnswer([]) } }));
    await screen.findByText('There are no sites, groups or items yet. Add a site, then the items in it.');
    // An item can stand outside the sites, so it needn't wait for one.
    expect(screen.getByRole('link', { name: 'Add an item' }).getAttribute('href')).toContain('item=new');
    expect(screen.getAllByRole('button', { name: 'Add a site' })).toHaveLength(1);
  });

  it.each([
    ['a wide screen', false],
    ['a phone', true],
  ])('keeps each row’s actions in a menu on %s, a group’s “Add an item inside” in view', async (_, phone) => {
    if (phone) narrowScreen();
    const api = world();
    await openCatalogue(api);
    const lab = within(entry('Lab'));
    expect(lab.getByRole('link', { name: 'Add an item inside Lab' }).closest('[hidden]')).toBeNull();
    const menu = lab.getByRole('button', { name: 'Actions for Lab' });
    expect(menu.getAttribute('aria-expanded')).toBe('false');
    expect(lab.queryByRole('button', { name: 'Move down' })).toBeNull(); // hidden until opened
    expect(lab.queryByRole('button', { name: 'Remove' })).toBeNull();
    fireEvent.click(menu);
    expect(menu.getAttribute('aria-expanded')).toBe('true');
    expect(
      within(document.getElementById(menu.getAttribute('aria-controls') ?? '') as HTMLElement)
        .getAllByRole('listitem')
        .map((item) => item.textContent),
    ).toEqual([
      'Add a group inside',
      'Rename',
      'QR codes',
      'Move up',
      'Move down',
      'Into the entry above',
      'Out of its group',
      'Remove',
    ]);
    fireEvent.click(lab.getByRole('button', { name: 'Move down' }));
    expect(await screen.findByText('Moved Lab.')).toBeTruthy();
    expect(sent(api.requests, 'PATCH', '/api/v1/nodes/n-lab').map((request) => request.body)).toEqual([
      { parent_id: 'n-main', position: 1 },
    ]);
    // An item's entry: its name opens it, its moves are in its menu.
    const laptop = within(entry('Laptop'));
    expect(laptop.getAllByRole('link').map((link) => link.textContent)).toEqual(['Laptop']);
    expect(laptop.queryByRole('button', { name: 'Move up' })).toBeNull();
    expect(laptop.getByRole('button', { name: 'Actions for Laptop' })).toBeTruthy();
    // The categories' rows too: their name opens the category, the rest is in the menu.
    const categories = section('Categories');
    const loans = within(categories).getAllByRole('row')[2] as HTMLElement;
    expect(within(loans).getByRole('link', { name: 'Loan items' })).toBeTruthy();
    expect(screen.queryByText('Import CSV')).toBeNull();
    expect(screen.queryByText('Download CSV')).toBeNull();
    await openRowMenu(loans);
    expect(menuEntry('Import CSV')).toBeTruthy();
  });

  it.each([
    ['en', 'Add an item inside', (name: string) => `Add an item inside ${name}`],
    ['de', 'Gegenstand darin hinzufügen', (name: string) => `Gegenstand darin hinzufügen: ${name}`],
  ] as const)('names each group’s “Add an item inside” for the group to a screen reader (%s)', async (...row) => {
    const [language, text, named] = row;
    await openCatalogue(world({ language }));
    const groups = [...document.querySelectorAll('[data-entry="group"] [data-name]')].map((name) => name.textContent);
    expect(groups.length).toBeGreaterThan(2);
    for (const name of groups) {
      const link = within(entry(name ?? '')).getByRole('link', { name: named(name ?? '') });
      expect(link.textContent).toBe(text);
    }
  });

  it.each([
    ['Rename', 'New name of Lab'],
    ['Add a group inside', 'Name of the new group in Lab'],
  ])(
    'closes the menu when %s opens its dialog, though the click gave the entry no focus (Safari)',
    async (name, field) => {
      await openCatalogue();
      const menu = within(entry('Lab')).getByRole('button', { name: 'Actions for Lab' });
      // fireEvent's clicks move no focus, as Safari's don't: the menu never had it to lose.
      fireEvent.click(menu);
      fireEvent.click(within(entry('Lab')).getByRole('button', { name }));
      expect(menu.getAttribute('aria-expanded')).toBe('false');
      expect(document.activeElement).toBe(screen.getByLabelText(field));
      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
      await waitFor(() => expect(document.activeElement).toBe(menu));
    },
  );

  it('works by keyboard: Escape and leaving the menu close it, a dialog opened from it takes the focus', async () => {
    const user = userEvent.setup();
    await openCatalogue();
    const menu = within(entry('Lab')).getByRole('button', { name: 'Actions for Lab' });
    menu.focus();
    await user.keyboard('{Enter}');
    expect(menu.getAttribute('aria-expanded')).toBe('true');
    await user.tab();
    expect(document.activeElement?.textContent).toBe('Add a group inside');
    await user.keyboard('{Escape}');
    expect(menu.getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(menu);
    // Rename: the menu closes, the name's field has the focus; Cancel gives it back to the menu.
    await user.keyboard('{Enter}');
    await user.tab();
    await user.tab();
    expect(document.activeElement?.textContent).toBe('Rename');
    await user.keyboard('{Enter}');
    expect(document.activeElement).toBe(screen.getByLabelText('New name of Lab'));
    expect(menu.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(document.activeElement).toBe(menu));
    // Leaving the open menu for the next row closes it.
    await user.keyboard('{Enter}');
    expect(menu.getAttribute('aria-expanded')).toBe('true');
    // Its entries that are on (a move that can't be made is off), then the next row's name.
    for (const name of ['Add a group inside', 'Rename', 'QR codes', 'Move down', 'Out of its group', 'Remove']) {
      await user.tab();
      expect(document.activeElement?.textContent).toBe(name);
    }
    await user.tab();
    expect(document.activeElement).toBe(within(entry('Microscope')).getByRole('link', { name: 'Microscope' }));
    expect(menu.getAttribute('aria-expanded')).toBe('false');
  });
});

describe('the categories', () => {
  it('lists each with its kind, its items, its qualification, its CSV and its form', async () => {
    await openCatalogue();
    const categories = section('Categories');
    const rows = within(categories).getAllByRole('row').slice(1);
    expect(rows.map((row) => within(row).getAllByRole('cell')[0]?.textContent)).toEqual([
      'InstrumentsNeeds a qualification',
      'Loan items',
      'Meeting rooms',
    ]);
    const [instruments, loans, rooms] = rows as [HTMLElement, HTMLElement, HTMLElement];
    expect(within(instruments).getByRole('link', { name: 'Instruments' }).getAttribute('href')).toBe(
      `${CATALOGUE}?category=rt-instrument`,
    );
    expect(within(instruments).getAllByRole('cell')[1]?.textContent).toBe('Instruments');
    expect(within(loans).getAllByRole('cell')[1]?.textContent).toBe('Loan items');
    expect(within(rooms).getAllByRole('cell')[1]?.textContent).toBe('Meeting rooms');
    // Retired items count; the one outside the tree too.
    expect(within(instruments).getAllByRole('cell')[2]?.textContent).toBe('2 items');
    expect(within(loans).getAllByRole('cell')[2]?.textContent).toBe('2 items');
    expect(within(rooms).getAllByRole('cell')[2]?.textContent).toBe('1 item');
    expect(within(categories).getByRole('link', { name: 'Add a category' }).getAttribute('href')).toBe(
      `${CATALOGUE}?category=new`,
    );
    await openRowMenu(loans);
    expect(menuEntry('Import CSV')?.getAttribute('href')).toBe(`${CATALOGUE}?import=rt-loan`);
    expect(menuEntry('Download CSV')).toBeTruthy();
  });

  it('says of a category that has items to empty it first, and asks nothing', async () => {
    const api = world();
    await openCatalogue(api);
    const row = within(section('Categories')).getAllByRole('row')[2] as HTMLElement;
    await openRowMenu(row);
    await pressInMenu('Delete');
    expect(screen.getByText('It still has 2 items: move or delete them first.')).toBeTruthy();
    expect(menuEntry('Yes, delete it')).toBeNull();
    fireEvent.click(menuEntry('Keep it') as HTMLElement); // back to the actions
    expect(menuEntry('Delete')).toBeTruthy();
    expect(sent(api.requests, 'DELETE', '/api/v1/plugins/products/equipment/categories/rt-loan')).toHaveLength(0);
  });

  it('keeps a category that still has bookings, and says so', async () => {
    const api = world({
      more: {
        'GET /api/v1/resources': resourcesAnswer(ADMIN_RESOURCES.filter((item) => item.resource_type_id !== 'rt-loan')),
      },
    });
    await openCatalogue(api);
    const row = within(section('Categories')).getAllByRole('row')[2] as HTMLElement;
    await openRowMenu(row);
    await pressInMenu('Delete');
    await pressInMenu('Yes, delete it');
    expect((await within(row).findByRole('alert')).textContent).toBe(
      'This category still has items or bookings: move or delete them first.',
    );
    expect(sent(api.requests, 'DELETE', '/api/v1/plugins/products/equipment/categories/rt-loan')).toHaveLength(1);
  });

  it('deletes a category after one question and reads Equipment again', async () => {
    const api = world({
      more: {
        'GET /api/v1/resources': resourcesAnswer(ADMIN_RESOURCES.filter((item) => item.resource_type_id !== 'rt-room')),
      },
    });
    await openCatalogue(api);
    const reads = sent(api.requests, 'GET', '/api/v1/plugins/products/equipment').length;
    const row = within(section('Categories')).getAllByRole('row')[3] as HTMLElement;
    await openRowMenu(row);
    await pressInMenu('Delete');
    expect(
      screen.getByText(
        'Deletes the category with its rules, opening hours, qualifications and its limits per person and per group.',
      ),
    ).toBeTruthy();
    await pressInMenu('Yes, delete it');
    expect(await screen.findByText('Deleted the category Meeting rooms.')).toBeTruthy();
    await waitFor(() =>
      expect(sent(api.requests, 'GET', '/api/v1/plugins/products/equipment').length).toBeGreaterThan(reads),
    );
  });
});

describe('the engine’s words', () => {
  it.each(LANGUAGES)('aren’t said on the catalogue (%s)', async (language) => {
    await openCatalogue(world({ language }));
    expect(forbiddenIn(pageText(document.body), language)).toEqual([]);
  });

  it('calls the items in no place “Ohne Ort” in German, as the CSV calls an item’s place', async () => {
    await openCatalogue(world({ language: 'de' }));
    expect(names(section('Ohne Ort'))).toEqual(['Spare cable']);
  });

  it.each(LANGUAGES)('aren’t said in the phone’s menus either (%s)', async (language) => {
    narrowScreen();
    await openCatalogue(world({ language }));
    // The menus' labels; what is folded in them is in the page's text too.
    expect(within(entry('Lab')).getByRole('button', { expanded: false })).toBeTruthy();
    expect(forbiddenIn(pageText(document.body), language)).toEqual([]);
  });
});

// --- A category's form -----------------------------------------------------------------------------------------------

const LOAN_FIELDS: Schemas['FieldDef'][] = [
  { key: 'image', label: 'Picture', type: 'image', required: false, private: false },
  { key: 'serial_number', label: 'Serial number', type: 'text', required: false, private: false },
  { key: 'responsible', label: 'Responsible', type: 'principals', required: false, private: false },
];

const LOAN_TYPE = resourceTypeOut({ id: 'rt-loan', name: 'Loan items', field_defs: LOAN_FIELDS });

function categoryOut(overrides: Partial<(typeof EQUIPMENT_STATE.categories)[number]> & { name: string }) {
  return { ...EQUIPMENT_STATE.categories[1], ...overrides };
}

/** A world whose added category is Equipment's then, as the server's would be. */
function categoryWorld(options: EquipmentWorld & { taken?: string } = {}) {
  const state = { ...EQUIPMENT_STATE, categories: [...EQUIPMENT_STATE.categories] };
  const resourceTypes = [...RESOURCE_TYPES];
  const bookingTypes = [...BOOKING_TYPES];
  return world({
    ...options,
    more: {
      'GET /api/v1/plugins/products/equipment': () =>
        json({ ...state, can: [CATALOGUE_ACTION, QUALIFICATIONS, OUTAGE] }),
      'GET /api/v1/resource-types': () => onePage(resourceTypes),
      'GET /api/v1/booking-types': () => onePage(bookingTypes),
      'GET /api/v1/resource-types/{resource_type_id}': () => json(LOAN_TYPE),
      'POST /api/v1/plugins/products/equipment/categories': (request) => {
        const body = request.body as { name: string; preset: 'loan' };
        if (body.name === options.taken) {
          return refused(409, 'products.category_name_taken', { params: { name: body.name } });
        }
        const made = categoryOut({ resource_type_id: 'rt-camera', booking_type_id: 'bt-camera', ...body });
        state.categories.push({
          resource_type_id: 'rt-camera',
          booking_type_id: 'bt-camera',
          preset: body.preset,
          qualification_required: false,
          own_hours: false,
        });
        resourceTypes.push(resourceTypeOut({ id: 'rt-camera', name: body.name }));
        bookingTypes.push({ ...LOANS, id: 'bt-camera', name: body.name });
        return json(made, 201);
      },
      'PATCH /api/v1/plugins/products/equipment/categories/{resource_type_id}': (request) => {
        const body = request.body as { name: string };
        if (body.name === options.taken) {
          return refused(409, 'products.category_name_taken', { params: { name: body.name } });
        }
        return json(categoryOut({ name: body.name }));
      },
      'PATCH /api/v1/resource-types/{resource_type_id}': (request) =>
        json({ ...LOAN_TYPE, ...(request.body as object) }),
      ...(options.more ?? {}),
    },
  });
}

async function openCategory(search: string, api = categoryWorld()) {
  const view = renderApp(`${CATALOGUE}${search}`, api);
  await loaded();
  return view;
}

/** The fields' part of a category's dialog. */
const fieldsOf = () => screen.findByRole('group', { name: 'Its fields' });
const save = () => fireEvent.click(screen.getByRole('button', { name: 'Save' }));

describe('a new category', () => {
  it('is added with its name, its kind and the page’s language; its row has the focus then', async () => {
    const api = categoryWorld({ language: 'de' });
    const view = await openCategory('?category=new', api);
    fireEvent.change(await screen.findByLabelText('Name'), { target: { value: ' Kameras ' } });
    const kind = screen.getByLabelText('Art') as HTMLSelectElement;
    expect([...kind.options].map((option) => option.textContent)).toEqual([
      'Geräte',
      'Leihgeräte',
      'Besprechungsräume',
    ]);
    fireEvent.change(kind, { target: { value: 'room' } });
    fireEvent.click(screen.getByRole('button', { name: 'Kategorie hinzufügen' }));
    await waitFor(() => expect(view.location()).toBe(CATALOGUE));
    expect(
      sent(api.requests, 'POST', '/api/v1/plugins/products/equipment/categories').map((request) => request.body),
    ).toEqual([{ name: 'Kameras', preset: 'room', language: 'de' }]);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    const said = 'Kategorie Kameras hinzugefügt. Öffnen Sie sie, um ihre Felder zu ändern.';
    expect(within(section('Kategorien')).getByText(said).closest('[role="status"]')).toBeTruthy();
    const made = await screen.findByRole('link', { name: 'Kameras' });
    await waitFor(() => expect(document.activeElement).toBe(made));
    expect(made.getAttribute('href')).toBe(`${CATALOGUE}?category=rt-camera`);
  });

  it('says at its field that another category has the name', async () => {
    await openCategory('?category=new', categoryWorld({ taken: 'Instruments' }));
    const name = await screen.findByLabelText('Name');
    fireEvent.change(name, { target: { value: 'Instruments' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add the category' }));
    await waitFor(() => expect(name.getAttribute('aria-invalid')).toBe('true'));
    expect(screen.getByText('The name “Instruments” is in use already. Choose another name.')).toBeTruthy();
  });
});

describe('with a mouse', () => {
  it('adds a category of the kind picked from its list', async () => {
    mouse();
    const api = categoryWorld();
    await openCategory('?category=new', api);
    fireEvent.change(await screen.findByLabelText('Name'), { target: { value: 'Studios' } });
    await choose(screen.getByLabelText('Kind'), 'Meeting rooms');
    fireEvent.click(screen.getByRole('button', { name: 'Add the category' }));
    await waitFor(() =>
      expect(
        sent(api.requests, 'POST', '/api/v1/plugins/products/equipment/categories').map((request) => request.body),
      ).toEqual([{ name: 'Studios', preset: 'room', language: 'en' }]),
    );
  });
});

describe('a category’s dialog', () => {
  it('renames it and reads Equipment again', async () => {
    const api = categoryWorld();
    await openCategory('?category=rt-loan', api);
    const reads = sent(api.requests, 'GET', '/api/v1/plugins/products/equipment').length;
    const name = (await screen.findByLabelText('Name')) as HTMLInputElement;
    expect(screen.getByRole('dialog', { name: 'Edit Loan items' })).toBeTruthy();
    expect(name.value).toBe('Loan items');
    // Its name first, not the link to its rules.
    await waitFor(() => expect(document.activeElement).toBe(name));
    expect(screen.getByText('Kind: Loan items')).toBeTruthy();
    fireEvent.change(name, { target: { value: 'Lending' } });
    save();
    expect(await screen.findByText('Saved.')).toBeTruthy();
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    // Its fields, which nobody changed, aren't sent.
    expect(sent(api.requests, 'PATCH', '/api/v1/resource-types/rt-loan')).toEqual([]);
    expect(
      sent(api.requests, 'PATCH', '/api/v1/plugins/products/equipment/categories/rt-loan').map(
        (request) => request.body,
      ),
    ).toEqual([{ name: 'Lending' }]);
    await waitFor(() =>
      expect(sent(api.requests, 'GET', '/api/v1/plugins/products/equipment').length).toBeGreaterThan(reads),
    );
  });

  it('says at its field that another category has the name', async () => {
    const api = categoryWorld({ taken: 'Instruments' });
    await openCategory('?category=rt-loan', api);
    const name = await screen.findByLabelText('Name');
    fireEvent.change(name, { target: { value: 'Instruments' } });
    save();
    await waitFor(() => expect(name.getAttribute('aria-invalid')).toBe('true'));
    expect(screen.getByText('The name “Instruments” is in use already. Choose another name.')).toBeTruthy();
  });

  it('saves its fields through its type, only the definitions', async () => {
    const api = categoryWorld();
    await openCategory('?category=rt-loan', api);
    const fields = await fieldsOf();
    fireEvent.click(
      within(within(fields).getByRole('group', { name: 'Field 2' })).getByRole('button', { name: 'Remove field' }),
    );
    save();
    expect(await screen.findByText('Saved.')).toBeTruthy();
    expect(sent(api.requests, 'PATCH', '/api/v1/resource-types/rt-loan').map((request) => request.body)).toEqual([
      { field_defs: [LOAN_FIELDS[0], LOAN_FIELDS[2]] },
    ]);
  });

  it('keeps the new name when its fields are refused after it, and sends it once', async () => {
    let refuse = true;
    const api = categoryWorld({
      more: {
        'PATCH /api/v1/resource-types/{resource_type_id}': (request) =>
          refuse ? refused(403, 'forbidden') : json({ ...LOAN_TYPE, ...(request.body as object) }),
      },
    });
    await openCategory('?category=rt-loan', api);
    fireEvent.change(await screen.findByLabelText('Name'), { target: { value: 'Lending' } });
    const fields = await fieldsOf();
    fireEvent.click(
      within(within(fields).getByRole('group', { name: 'Field 2' })).getByRole('button', { name: 'Remove field' }),
    );
    save();
    expect(await screen.findByText('This change needs the organization’s administrators.')).toBeTruthy();
    expect((screen.getByLabelText('Name') as HTMLInputElement).value).toBe('Lending');
    refuse = false;
    save();
    expect(await screen.findByText('Saved.')).toBeTruthy();
    expect(sent(api.requests, 'PATCH', '/api/v1/plugins/products/equipment/categories/rt-loan')).toHaveLength(1);
    expect(sent(api.requests, 'PATCH', '/api/v1/resource-types/rt-loan')).toHaveLength(2);
  });

  it('says that a refused change of its fields needs the organization’s administrators', async () => {
    const api = categoryWorld({
      more: { 'PATCH /api/v1/resource-types/{resource_type_id}': () => refused(403, 'forbidden') },
    });
    await openCategory('?category=rt-loan', api);
    const fields = await fieldsOf();
    fireEvent.click(
      within(within(fields).getByRole('group', { name: 'Field 2' })).getByRole('button', { name: 'Remove field' }),
    );
    save();
    expect(await within(fields).findByText('This change needs the organization’s administrators.')).toBeTruthy();
  });

  it.each(['type-person', 'rt-nothing'])('says there is no such category for %s', async (id) => {
    const api = categoryWorld({
      more: {
        'GET /api/v1/resource-types/{resource_type_id}': (request) =>
          request.params.resource_type_id === 'type-person'
            ? json(resourceTypeOut({ id: 'type-person', name: 'Person' }))
            : refused(404, 'not_found'),
      },
    });
    await openCategory(`?category=${id}`, api);
    expect(await screen.findByText('There’s no such category.')).toBeTruthy();
    expect(screen.queryByLabelText('Name')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
  });

  it('keeps the picture’s and Responsible’s key and type, and offers no Remove for them; the rest stays editable', async () => {
    const api = categoryWorld();
    await openCategory('?category=rt-loan', api);
    const fields = await fieldsOf();
    const row = (n: number) => within(within(fields).getByRole('group', { name: `Field ${n}` }));
    const kept = 'Every category has this field: it can’t be removed, and its key and type stay.';
    for (const n of [1, 3]) {
      expect((row(n).getByRole('button', { name: 'Remove field' }) as HTMLButtonElement).disabled).toBe(true);
      expect((row(n).getByLabelText('Type') as HTMLSelectElement).disabled).toBe(true);
      expect((row(n).getByLabelText('Key') as HTMLInputElement).disabled).toBe(true);
      for (const label of ['Label', 'Description', 'Required', 'Private']) {
        expect((row(n).getByLabelText(label) as HTMLInputElement).disabled).toBe(false);
      }
      expect(row(n).getByText(kept)).toBeTruthy();
    }
    expect((row(1).getByRole('button', { name: 'Move down' }) as HTMLButtonElement).disabled).toBe(false);
    expect((row(3).getByRole('button', { name: 'Move up' }) as HTMLButtonElement).disabled).toBe(false);
    expect((row(2).getByRole('button', { name: 'Remove field' }) as HTMLButtonElement).disabled).toBe(false);
    expect((row(2).getByLabelText('Type') as HTMLSelectElement).disabled).toBe(false);
    expect((row(2).getByLabelText('Key') as HTMLInputElement).disabled).toBe(false);
    expect(row(2).queryByText(kept)).toBeNull();

    // Its label changes and Responsible moves up: the picture's key and type are still sent.
    fireEvent.change(row(1).getByLabelText('Label'), { target: { value: 'Photo' } });
    fireEvent.input(row(1).getByLabelText('Label'), { target: { value: 'Photo' } });
    fireEvent.click(row(3).getByRole('button', { name: 'Move up' }));
    save();
    expect(await screen.findByText('Saved.')).toBeTruthy();
    expect(sent(api.requests, 'PATCH', '/api/v1/resource-types/rt-loan').map((request) => request.body)).toEqual([
      {
        field_defs: [
          { key: 'image', label: 'Photo', type: 'image', required: false, private: false },
          LOAN_FIELDS[2],
          LOAN_FIELDS[1],
        ],
      },
    ]);
  });

  it('locks only the picture and Responsible, not a field whose key an object has anyway', async () => {
    const odd = { key: 'constructor', label: 'Constructor', type: 'text', required: false, private: false };
    const api = categoryWorld({
      more: {
        'GET /api/v1/resource-types/{resource_type_id}': () =>
          json({ ...LOAN_TYPE, field_defs: [...LOAN_FIELDS, odd] }),
      },
    });
    await openCategory('?category=rt-loan', api);
    const fields = await fieldsOf();
    const row = within(within(fields).getByRole('group', { name: `Field ${LOAN_FIELDS.length + 1}` }));
    expect((row.getByRole('button', { name: 'Remove field' }) as HTMLButtonElement).disabled).toBe(false);
    expect((row.getByLabelText('Key') as HTMLInputElement).disabled).toBe(false);
  });

  it('lets Responsible given another type in Advanced be set back to its own', async () => {
    const other = LOAN_FIELDS.map((def) => (def.key === 'responsible' ? { ...def, type: 'text' } : def));
    const api = categoryWorld({
      more: {
        'GET /api/v1/resource-types/{resource_type_id}': () => json({ ...LOAN_TYPE, field_defs: other }),
      },
    });
    await openCategory('?category=rt-loan', api);
    const fields = await fieldsOf();
    const row = within(within(fields).getByRole('group', { name: 'Field 3' }));
    expect((row.getByLabelText('Type') as HTMLSelectElement).disabled).toBe(false);
    expect((row.getByRole('button', { name: 'Remove field' }) as HTMLButtonElement).disabled).toBe(true);
    expect((row.getByLabelText('Key') as HTMLInputElement).disabled).toBe(true);
  });

  it('shows the server’s refusal to take away the picture or Responsible at the fields', async () => {
    const api = categoryWorld({
      more: {
        'PATCH /api/v1/resource-types/{resource_type_id}': () =>
          refused(409, 'products.field_kept', { params: { key: 'image' } }),
      },
    });
    await openCategory('?category=rt-loan', api);
    const fields = await fieldsOf();
    // Another administrator's change in between, say: the server has the last word.
    fireEvent.click(
      within(within(fields).getByRole('group', { name: 'Field 2' })).getByRole('button', { name: 'Remove field' }),
    );
    save();
    expect(
      await within(fields).findByText(
        'The picture and the Responsible field belong to every category: they can’t be removed or given another type.',
      ),
    ).toBeTruthy();
  });

  it('links its booking rules and opening hours in Settings', async () => {
    await openCategory('?category=rt-loan');
    expect(
      (await screen.findByRole('link', { name: 'Its booking rules and opening hours' })).getAttribute('href'),
    ).toBe('/o/a/equipment/settings?category=rt-loan');
  });

  it.each(LANGUAGES.flatMap((language) => ['?category=rt-loan', '?category=new'].map((search) => [search, language])))(
    'says none of the engine’s words on %s (%s)',
    async (search, language) => {
      await openCategory(search, categoryWorld({ language: language as 'en' | 'de' }));
      await screen.findAllByRole('button', {
        name: language === 'en' ? /Save|Add the category/ : /Speichern|Kategorie/,
      });
      expect(forbiddenIn(pageText(document.body), language as 'en' | 'de')).toEqual([]);
    },
  );
});
