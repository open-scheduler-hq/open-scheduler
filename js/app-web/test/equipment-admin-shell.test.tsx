/**
 * Equipment & rooms' second step (M10 spec §6.3, §9): the admin's pages and Rooms in the app, the Catalogue's views by
 * its query, Equipment's tree as the admin's pages read and change it, and the engine's words no page of it says.
 */
import { createApiClient, type Schemas } from '@open-scheduler/core';
import { screen, waitFor, within } from '@testing-library/react';
import createClient from 'openapi-fetch';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { paths as ProductsPaths } from '../src/api/products-schema';
import { createAppTranslator } from '../src/i18n';
import { forbiddenIn } from '../src/products/equipment/admin-words';
import { useEquipment } from '../src/products/equipment/data';
import { EQUIPMENT_PAGES } from '../src/products/equipment/pages';
import {
  addGroup,
  buildTree,
  moveNode,
  removeGroup,
  renameGroup,
  useEquipmentTree,
} from '../src/products/equipment/tree';
import { resourceOut } from './admin';
import { BORROWER, DESK, EQUIPMENT, EQUIPMENT_WORKSPACE, ITEMS, NODES } from './equipment';
import {
  ACCOUNT,
  ADMIN_NODES,
  ADMIN_RESOURCES,
  adminWorld,
  EQUIPMENT_DATA,
  OUTSIDE,
  pageText,
  RETIRED,
  resourcesAnswer,
} from './equipment-admin';
import { fakeApi, type Handler, json, refused } from './fake-api';
import { renderApp, renderTree } from './render';

vi.mock('@open-scheduler/react', () => {
  const view = (name: string) => () => <div data-testid={name} />;
  return { Timeline: view('timeline'), BookingList: view('list'), BookingForm: view('form'), Balances: view('b') };
});
vi.mock('@open-scheduler/react/calendar', () => ({ Calendar: () => <div data-testid="calendar" /> }));

beforeEach(() => window.localStorage.clear());

const ADMIN_PAGES = [
  ['catalogue', 'Catalogue'],
  ['qualifications', 'Qualifications'],
  ['reports', 'Reports'],
  ['settings', 'Settings'],
] as const;
const NEW_PAGES = [...ADMIN_PAGES, ['calendar', 'Rooms'], ['all', 'All bookings']] as const;
const LANGUAGES = ['en', 'de'] as const;

const ARCHIVED = {
  en: 'This category is archived and takes no new bookings.',
  de: 'Diese Kategorie ist archiviert und nimmt keine neuen Buchungen an.',
} as const;

const loaded = () => waitFor(() => expect(document.querySelector('[aria-busy="true"]')).toBeNull());

describe('the admin’s pages and Rooms', () => {
  it('has a page for each one the product declares', () => {
    const declared = EQUIPMENT.pages.map((page) => (page.delivery as { page: string }).page);
    expect(declared.filter((page) => !(page in EQUIPMENT_PAGES))).toEqual([]);
  });

  it.each(NEW_PAGES.flatMap(([page, title]) => LANGUAGES.map((language) => [page, title, language] as const)))(
    'draws /equipment/%s for an admin (%s, %s), without the engine’s words',
    async (page, title, language) => {
      renderApp(`/o/a/equipment/${page}`, adminWorld({ language }));
      // The fake plugin's texts are English only: its pages' titles too.
      expect(await screen.findByRole('heading', { level: 1, name: title })).toBeTruthy();
      await loaded();
      expect(forbiddenIn(pageText(document.body), language)).toEqual([]);
    },
  );

  it.each(NEW_PAGES.flatMap(([page]) => LANGUAGES.map((language) => [page, language] as const)))(
    'says what went wrong on /equipment/%s in Equipment’s words (%s)',
    async (page, language) => {
      // Any problem Equipment's words replace: the engine's text says "booking type".
      const world = adminWorld({
        language,
        more: { 'GET /api/v1/plugins/products/equipment': () => refused(409, 'booking_type.archived') },
      });
      renderApp(`/o/a/equipment/${page}`, world);
      expect(await screen.findByText(ARCHIVED[language])).toBeTruthy();
      expect(forbiddenIn(pageText(document.body), language)).toEqual([]);
    },
  );

  it('shows a borrower Rooms, second, and none of the admin’s pages', async () => {
    renderApp('/o/a/equipment', adminWorld({ held: BORROWER }));
    const nav = await screen.findByRole('navigation', { name: 'Navigation' });
    const rooms = await within(nav).findByRole('link', { name: 'Rooms' });
    expect(rooms.getAttribute('href')).toBe('/o/a/equipment/calendar');
    const names = within(nav)
      .getAllByRole('link')
      .map((link) => link.textContent);
    expect(names.indexOf('Rooms')).toBe(names.indexOf('Find & book') + 1);
    for (const [, title] of ADMIN_PAGES) expect(within(nav).queryByRole('link', { name: title })).toBeNull();
  });

  it('shows an admin the four admin pages too, after the desk', async () => {
    renderApp('/o/a/equipment', adminWorld());
    const nav = await screen.findByRole('navigation', { name: 'Navigation' });
    await within(nav).findByRole('link', { name: 'Settings' }); // the pages for everyone show first
    const shown = within(nav)
      .getAllByRole('link')
      .map((link) => [link.textContent, link.getAttribute('href')]);
    const titles = [
      'Find & book',
      'Rooms',
      'My bookings',
      'Today at the desk',
      'All bookings',
      ...ADMIN_PAGES.map(([, title]) => title),
    ];
    expect(shown.filter(([name]) => titles.includes(name ?? '')).map(([name]) => name)).toEqual(titles);
    for (const [page, title] of ADMIN_PAGES) expect(shown).toContainEqual([title, `/o/a/equipment/${page}`]);
  });

  it.each(ADMIN_PAGES)('shows a borrower the not-found page at /equipment/%s', async (page) => {
    renderApp(`/o/a/equipment/${page}`, adminWorld({ held: BORROWER }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Page not found' })).toBeTruthy();
  });

  it('shows desk staff the not-found page at the catalogue, and Rooms', async () => {
    const desk = renderApp('/o/a/equipment/catalogue', adminWorld({ held: DESK }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Page not found' })).toBeTruthy();
    desk.unmount();
    renderApp('/o/a/equipment/calendar', adminWorld({ held: DESK }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Rooms' })).toBeTruthy();
  });
});

describe('the Catalogue’s views', () => {
  it.each([
    ['', 'Catalogue', 'Catalogue'], // the server's text, which the test's gives in English alone
    ['?import=rt-loan', 'Import a CSV file', 'CSV-Datei importieren'],
    ['?qr=all', 'QR codes', 'QR-Codes'],
    ['?qr=n-lab', 'QR codes', 'QR-Codes'],
  ])('draws the view of %j, the page’s heading its name', async (search, english, german) => {
    const en = renderApp(`/o/a/equipment/catalogue${search}`, adminWorld());
    expect(await screen.findByRole('heading', { level: 1, name: english })).toBeTruthy();
    await waitFor(() => expect(document.title).toBe(`${english} · Open Scheduler`));
    await waitFor(() => expect(document.querySelector('[aria-busy="true"]')).toBeNull());
    expect(screen.queryByRole('heading', { level: 2, name: english })).toBeNull();
    en.unmount();
    renderApp(`/o/a/equipment/catalogue${search}`, adminWorld({ language: 'de' }));
    expect(await screen.findByRole('heading', { level: 1, name: german })).toBeTruthy();
    expect(forbiddenIn(pageText(document.body), 'de')).toEqual([]);
  });

  it.each([
    ['?item=new&place=n-lab', 'New item', 'Neuer Gegenstand'],
    ['?item=r-microscope', 'Edit Microscope', 'Microscope bearbeiten'],
    ['?category=new', 'New category', 'Neue Kategorie'],
    ['?category=rt-loan', 'Edit Loan items', 'Loan items bearbeiten'],
  ])('draws the dialog of %j over the first view', async (search, english, german) => {
    for (const [language, name] of [
      ['en', english],
      ['de', german],
    ] as const) {
      const view = renderApp(`/o/a/equipment/catalogue${search}`, adminWorld({ language }));
      expect(await screen.findByRole('dialog', { name })).toBeTruthy();
      await waitFor(() => expect(document.querySelectorAll('main [data-entry]').length).toBeGreaterThan(5));
      expect(forbiddenIn(pageText(document.body), language)).toEqual([]);
      view.unmount();
    }
  });
});

describe('forbiddenIn', () => {
  it.each([
    ['Pick a workspace', ['workspace']],
    ['Workspaces and their RESOURCES', ['Workspaces', 'RESOURCES']],
    ['Resources', ['Resources']],
    ['a resource type', ['resource']],
    ['Its booking types', ['booking types']],
    ['Booking type', ['Booking type']],
    ['“Resource”', ['Resource']],
    ['the workspace’s items', ['workspace']],
    ['Responsible', []],
    ['Bookings of the item, by type', []],
    ['unresourceful', []],
    ['', []],
  ])('finds in English %j: %j', (text, found) => {
    expect(forbiddenIn(text, 'en')).toEqual(found);
  });

  it.each([
    ['Ein Arbeitsbereich', ['Arbeitsbereich']],
    ['die Arbeitsbereiche', ['Arbeitsbereiche']],
    ['ressourcen', ['ressourcen']],
    ['Ressource', ['Ressource']],
    ['Der Ressourcentyp', ['Ressourcentyp']],
    ['BUCHUNGSART', ['BUCHUNGSART']],
    ['Buchungstypen und Buchungsarten', ['Buchungstypen', 'Buchungsarten']],
    ['„Ressourcen“', ['Ressourcen']],
    ['Verantwortlich', []],
    ['Die Buchung des Gegenstands', []],
    ['Ausleihe, Kategorie, Standort, Einweisung', []],
    ['Gegenstandsressource', []],
  ])('finds in German %j: %j', (text, found) => {
    expect(forbiddenIn(text, 'de')).toEqual(found);
  });

  it('looks in English for the English words, in German for both languages’ words', () => {
    expect(forbiddenIn('Ressource, Arbeitsbereich', 'en')).toEqual([]);
    // An English text left in the German page is a word the page mustn't say either.
    expect(forbiddenIn('workspace, booking type', 'de')).toEqual(['workspace', 'booking type']);
    expect(forbiddenIn('Die Resource des Arbeitsbereichs', 'de')).toEqual(['Resource', 'Arbeitsbereichs']);
    expect(forbiddenIn('Gegenstände, Buchungsgrenzen', 'de')).toEqual([]);
  });

  it('reads what a page says in its labels, titles, placeholders and pictures’ texts too', () => {
    const root = document.createElement('div');
    root.innerHTML =
      '<p>Items</p><button aria-label="Remove the resource">×</button><span title="Workspace"></span>' +
      '<input placeholder="Find a resource"><img alt="Booking type">';
    expect(forbiddenIn(pageText(root), 'en')).toEqual(['resource', 'Workspace', 'resource', 'Booking type']);
  });
});

// --- Equipment's tree ------------------------------------------------------------------------------------------------

const ORDER = [
  ['n-main', 0],
  ['n-lab', 1],
  ['n-microscope', 2],
  ['n-old', 2],
  ['n-laptop', 1],
  ['n-north', 0],
  ['n-anna', 1],
  ['n-ada', 0],
];

describe('buildTree', () => {
  const tree = buildTree(ADMIN_NODES, ADMIN_RESOURCES, EQUIPMENT_DATA);

  it('puts the nodes in tree order, parents first, siblings by position, with their depth', () => {
    expect(tree.nodes.map((node) => [node.id, node.depth])).toEqual(ORDER);
    expect(tree.nodes[0]).toEqual({
      id: 'n-main',
      parentId: null,
      label: 'Main',
      resourceId: null,
      position: 0,
      depth: 0,
    });
    expect(tree.nodes.find((node) => node.id === 'n-microscope')).toEqual({
      id: 'n-microscope',
      parentId: 'n-lab',
      label: null,
      resourceId: 'r-microscope',
      position: 0,
      depth: 2,
    });
  });

  it('gives the items in it in tree order, then those outside it, with their own mark and the path to them', () => {
    expect([...tree.items.keys()]).toEqual(['r-microscope', 'r-old', 'r-laptop', 'r-ada', 'r-outside']);
    expect(tree.items.get('r-laptop')).toEqual({
      id: 'r-laptop',
      name: 'Laptop',
      categoryId: 'rt-loan',
      capacity: 5,
      fields: {},
      activeUntil: null,
      required: true,
      path: ['Main'],
      externalId: null,
      description: null,
      calendarId: null,
      node: 'n-laptop',
      createdAt: '2026-01-01T00:00:00Z',
    });
    expect(tree.items.get('r-microscope')).toMatchObject({ required: false, path: ['Main', 'Lab'], capacity: 1 });
    expect(tree.items.get('r-old')).toMatchObject({ activeUntil: '2026-06-30', path: ['Main', 'Lab'], node: 'n-old' });
    expect(tree.items.get('r-ada')).toMatchObject({ categoryId: 'rt-room', path: [], node: 'n-ada' });
    expect(tree.items.get('r-outside')).toMatchObject({ categoryId: 'rt-loan', path: [], node: null });
  });

  it('carries an item’s external id, description and calendar', () => {
    const described = resourceOut({
      ...RETIRED,
      external_id: 'INV-7',
      description: 'In the cold room',
      calendar_id: 'c-own',
    });
    expect(buildTree(ADMIN_NODES, [described], EQUIPMENT_DATA).items.get('r-old')).toMatchObject({
      externalId: 'INV-7',
      description: 'In the cold room',
      calendarId: 'c-own',
    });
  });

  it('keeps an account’s node, without an item', () => {
    expect(tree.nodes.find((node) => node.id === 'n-anna')?.resourceId).toBe(ACCOUNT.id);
    expect(tree.items.has(ACCOUNT.id)).toBe(false);
  });

  it('gives the items of every category, archived ones too, and of no other', () => {
    const archived = {
      ...EQUIPMENT_DATA,
      categories: EQUIPMENT_DATA.categories.filter((category) => category.id !== 'rt-loan'),
      allCategories: EQUIPMENT_DATA.allCategories.map((category) =>
        category.id === 'rt-loan' ? { ...category, archived: true } : category,
      ),
    };
    expect(buildTree(ADMIN_NODES, ADMIN_RESOURCES, archived).items.has('r-laptop')).toBe(true);
    const rooms = { ...EQUIPMENT_DATA, allCategories: EQUIPMENT_DATA.allCategories.slice(2) };
    expect([...buildTree(NODES, [...ITEMS, OUTSIDE], rooms).items.keys()]).toEqual(['r-ada']);
  });

  it('names a group by its label and an item above others by its name, keeps equal positions apart by id', () => {
    const at = (id: string, parent: string | null, resource: string | null, label: string | null) => ({
      id,
      workspace_id: EQUIPMENT_WORKSPACE,
      parent_id: parent,
      resource_id: resource,
      label,
      position: 0,
    });
    const found = buildTree(
      [at('n-b', null, null, 'B'), at('n-a', null, 'r-ada', null), at('n-c', 'n-a', 'r-laptop', null)],
      ITEMS,
      EQUIPMENT_DATA,
    );
    expect(found.nodes.map((node) => node.id)).toEqual(['n-a', 'n-c', 'n-b']);
    expect(found.items.get('r-laptop')?.path).toEqual(['Room Ada']);
  });
});

function TreeProbe() {
  const equipment = useEquipment(EQUIPMENT_WORKSPACE);
  return equipment.data ? <Tree data={equipment.data} /> : <output>reading</output>;
}

function Tree(props: { data: Parameters<typeof useEquipmentTree>[1] }) {
  const tree = useEquipmentTree(EQUIPMENT_WORKSPACE, props.data);
  if (tree.problem) return <output>{`problem ${tree.problem.code}`}</output>;
  if (!tree.data) return <output>reading</output>;
  return (
    <output>
      {JSON.stringify({ nodes: tree.data.nodes.map((node) => node.id), items: [...tree.data.items.keys()] })}
    </output>
  );
}

describe('useEquipmentTree', () => {
  const said = () => screen.getByRole('status').textContent;

  it('reads the tree and every page of each category’s items, retired ones too', async () => {
    const world = adminWorld({
      more: { 'GET /api/v1/resources': resourcesAnswer(ADMIN_RESOURCES, { pageSize: 1 }) },
    });
    renderTree('/o/a/equipment/catalogue', world, <TreeProbe />);
    await waitFor(() => expect(said()).not.toBe('reading'));
    expect(JSON.parse(said() ?? '')).toEqual({
      nodes: ORDER.map(([id]) => id),
      items: ['r-microscope', 'r-old', 'r-laptop', 'r-ada', 'r-outside'],
    });
    const asked = world.requests.filter((request) => request.path === '/api/v1/resources');
    expect(new Set(asked.map((request) => request.query.get('resource_type_id')))).toEqual(
      new Set(['rt-instrument', 'rt-loan', 'rt-room']),
    );
    expect(asked.filter((request) => request.query.get('resource_type_id') === 'rt-instrument')).toHaveLength(2);
    expect(world.requests.some((request) => request.path === `/api/v1/workspaces/${EQUIPMENT_WORKSPACE}/nodes`)).toBe(
      true,
    );
  });

  it('says what went wrong', async () => {
    renderTree(
      '/o/a/equipment/catalogue',
      adminWorld({ more: { 'GET /api/v1/resources': () => refused(403, 'forbidden') } }),
      <TreeProbe />,
    );
    await waitFor(() => expect(said()).toBe('problem forbidden'));
  });
});

// --- The tree's groups -----------------------------------------------------------------------------------------------

function clientsOver(routes: Record<string, Handler>) {
  const api = fakeApi(routes);
  return {
    api,
    library: createApiClient({ baseUrl: 'http://localhost/api', fetch: api.fetch }),
    products: createClient<ProductsPaths>({ baseUrl: 'http://localhost/api', fetch: api.fetch }),
  };
}

const node = (overrides: Partial<Schemas['NodeOut']>): Schemas['NodeOut'] => ({
  id: 'n-new',
  workspace_id: EQUIPMENT_WORKSPACE,
  parent_id: null,
  resource_id: null,
  label: 'Shelf',
  position: 0,
  ...overrides,
});

describe('the groups of Equipment’s tree', () => {
  const nodes = buildTree(ADMIN_NODES, ADMIN_RESOURCES, EQUIPMENT_DATA).nodes;

  it('adds a group inside another or at the top', async () => {
    const { api, library } = clientsOver({
      'POST /api/v1/workspaces/{workspace_id}/nodes': (request) =>
        json(node({ ...(request.body as object), id: 'n-shelf' }), 201),
    });
    expect(await addGroup(library, EQUIPMENT_WORKSPACE, 'n-lab', 'Shelf 2')).toMatchObject({
      id: 'n-shelf',
      parent_id: 'n-lab',
      label: 'Shelf 2',
    });
    await addGroup(library, EQUIPMENT_WORKSPACE, null, 'South');
    expect(api.requests.map((request) => [request.path, request.body])).toEqual([
      [`/api/v1/workspaces/${EQUIPMENT_WORKSPACE}/nodes`, { label: 'Shelf 2', parent_id: 'n-lab' }],
      [`/api/v1/workspaces/${EQUIPMENT_WORKSPACE}/nodes`, { label: 'South', parent_id: null }],
    ]);
  });

  it('renames a group', async () => {
    const { api, library } = clientsOver({
      'PATCH /api/v1/nodes/{node_id}': (request) => json(node({ id: request.params.node_id, label: 'Lab A' })),
    });
    expect(await renameGroup(library, 'n-lab', 'Lab A')).toMatchObject({ id: 'n-lab', label: 'Lab A' });
    expect(api.requests.map((request) => [request.path, request.body])).toEqual([
      ['/api/v1/nodes/n-lab', { label: 'Lab A' }],
    ]);
  });

  it.each(['Lab B / Shelf 2', 'Lab B /'])(
    'refuses the name “%s”, which a CSV file’s Place would split, and sends nothing',
    async (label) => {
      const { api, library } = clientsOver({});
      const refusal = {
        problem: { code: 'validation_failed', errors: [{ path: ['label'], code: 'app.equipment.tree.separator' }] },
      };
      await expect(addGroup(library, EQUIPMENT_WORKSPACE, 'n-lab', label)).rejects.toMatchObject(refusal);
      await expect(renameGroup(library, 'n-lab', label)).rejects.toMatchObject(refusal);
      expect(api.requests).toEqual([]);
    },
  );

  it.each(LANGUAGES)('says why a group’s name can’t hold “ / ”, in Equipment’s words (%s)', (language) => {
    const { t } = createAppTranslator(language);
    const said = t('app.equipment.tree.separator');
    expect(said).not.toBe('app.equipment.tree.separator');
    expect(said).toContain(' / ');
    expect(forbiddenIn(said, language)).toEqual([]);
  });

  it('takes a name with a bare “/”, which a Place keeps', async () => {
    const { api, library } = clientsOver({
      'POST /api/v1/workspaces/{workspace_id}/nodes': (request) => json(node({ ...(request.body as object) }), 201),
      'PATCH /api/v1/nodes/{node_id}': (request) => json(node({ id: request.params.node_id, label: 'I/O' })),
    });
    await addGroup(library, EQUIPMENT_WORKSPACE, null, 'I/O');
    await renameGroup(library, 'n-lab', 'A/B');
    expect(api.requests.map((request) => request.body)).toEqual([{ label: 'I/O', parent_id: null }, { label: 'A/B' }]);
  });

  it.each([
    ['n-north', 'up', { parent_id: null, position: 0 }],
    ['n-main', 'down', { parent_id: null, position: 1 }],
    ['n-laptop', 'in', { parent_id: 'n-lab', position: 2 }],
    ['n-lab', 'out', { parent_id: null, position: 1 }],
  ] as const)('moves %s %s in one write', async (id, move, place) => {
    const { api, library } = clientsOver({
      'PATCH /api/v1/nodes/{node_id}': (request) => json(node({ id: request.params.node_id, ...place })),
    });
    expect(await moveNode(library, nodes, id, move)).toMatchObject({ id, ...place });
    expect(api.requests.map((request) => [request.path, request.body])).toEqual([[`/api/v1/nodes/${id}`, place]]);
  });

  it.each([
    ['n-main', 'up'],
    ['n-ada', 'down'],
    ['n-main', 'in'],
    ['n-north', 'out'],
  ] as const)('sends nothing when %s can’t move %s', async (id, move) => {
    const { api, library } = clientsOver({});
    expect(await moveNode(library, nodes, id, move)).toBeNull();
    expect(api.requests).toEqual([]);
  });

  it('removes an empty group through the plugin, and says how many entries are in one that isn’t', async () => {
    const { api, products } = clientsOver({
      'DELETE /api/v1/plugins/products/equipment/groups/{node_id}': (request) =>
        request.params.node_id === 'n-lab'
          ? refused(409, 'products.group_not_empty', { params: { entries: 2 } })
          : new Response(null, { status: 204 }),
    });
    await removeGroup(products, 'n-empty');
    await expect(removeGroup(products, 'n-lab')).rejects.toMatchObject({
      problem: { code: 'products.group_not_empty', params: { entries: 2 } },
    });
    expect(api.requests.map((request) => [request.method, request.path])).toEqual([
      ['DELETE', '/api/v1/plugins/products/equipment/groups/n-empty'],
      ['DELETE', '/api/v1/plugins/products/equipment/groups/n-lab'],
    ]);
  });
});
