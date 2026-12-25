/**
 * A workspace's tree: its entries drawn as the server keeps them,
 * the moves by action and by drag (the same `PATCH` either way), adding resources and groups, removing, the server's
 * refusals, names past a `cut` read, and a person who may only look.
 */
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { dropTarget, moveTarget, treeRows } from '../src/admin/tree-shape';
import type { NodeOut } from '../src/api/types';
import { adminApi, resourceOut, sent, workspaceOut } from './admin';
import { choose, mouse } from './controls';
import { type FakeRequest, type Handler, json, refused } from './fake-api';
import { renderApp } from './render';

const LAB = workspaceOut('w-lab', 'Lab');

function node(id: string, parent: string | null, position: number, kind: { label?: string; resource?: string }) {
  return {
    id,
    workspace_id: 'w-lab',
    parent_id: parent,
    position,
    label: kind.label ?? null,
    resource_id: kind.resource ?? null,
  };
}

/** Site A → (Lab 1 → (Microscope 1, Microscope 2), Centrifuge); Spare. */
function tree(): NodeOut[] {
  return [
    node('spare', null, 1, { label: 'Spare' }),
    node('m2', 'lab', 1, { resource: 'r-m2' }),
    node('site', null, 0, { label: 'Site A' }),
    node('c1', 'site', 1, { resource: 'r-c' }),
    node('lab', 'site', 0, { label: 'Lab 1' }),
    node('m1', 'lab', 0, { resource: 'r-m1' }),
  ];
}

const RESOURCES = [
  resourceOut({ id: 'r-m1', name: 'Microscope 1', resource_type_id: 'rt' }),
  resourceOut({ id: 'r-m2', name: 'Microscope 2', resource_type_id: 'rt' }),
  resourceOut({ id: 'r-c', name: 'Centrifuge', resource_type_id: 'rt' }),
  resourceOut({ id: 'r-m3', name: 'Microscope 3', resource_type_id: 'rt' }),
];
const NAMES = new Map(RESOURCES.map((resource) => [resource.id, resource.name]));

/** The library's move (service/nodes.py): close the gap, insert among the new siblings without the node itself. */
function serverMove(nodes: NodeOut[], id: string, parent: string | null, position: number): NodeOut[] {
  const moved = nodes.find((item) => item.id === id);
  if (!moved) throw new Error(id);
  const rest = nodes.filter((item) => item.id !== id).map((item) => ({ ...item }));
  for (const item of rest) {
    if (item.parent_id === moved.parent_id && item.position > moved.position) item.position -= 1;
  }
  const siblings = rest.filter((item) => item.parent_id === parent);
  const target = Math.min(position, siblings.length);
  for (const item of siblings) if (item.position >= target) item.position += 1;
  return [...rest, { ...moved, parent_id: parent, position: target }];
}

/** A server keeping the tree in memory; `routes` replace its answers. */
function api(options: { admin?: boolean } = {}, routes: Record<string, Handler> = {}) {
  let nodes = tree();
  const fake = adminApi({
    'GET /api/v1/workspaces': () =>
      json({ items: [LAB], next_cursor: null, actions: { 'w-lab': options.admin === false ? ['view'] : ['admin'] } }),
    'GET /api/v1/workspaces/{workspace_id}': () => json(LAB),
    'GET /api/v1/workspaces/{workspace_id}/nodes': () => json(nodes),
    'GET /api/v1/resources': (request) => {
      const q = request.query.get('q');
      const found = q ? RESOURCES.filter((item) => item.name.toLowerCase().includes(q.toLowerCase())) : RESOURCES;
      return json({ items: found, next_cursor: null });
    },
    'PATCH /api/v1/nodes/{node_id}': (request) => {
      const body = request.body as { label?: string; parent_id?: string | null; position?: number };
      const id = request.params.node_id ?? '';
      if (body.label !== undefined) {
        nodes = nodes.map((item) => (item.id === id ? { ...item, label: body.label ?? null } : item));
      } else {
        nodes = serverMove(nodes, id, body.parent_id ?? null, body.position ?? 0);
      }
      return json(nodes.find((item) => item.id === id));
    },
    'POST /api/v1/workspaces/{workspace_id}/nodes': (request) => {
      const body = request.body as { parent_id: string | null; resource_id?: string; label?: string };
      const position = nodes.filter((item) => item.parent_id === body.parent_id).length;
      const added = node(`n-${nodes.length}`, body.parent_id, position, {
        label: body.label,
        resource: body.resource_id,
      });
      nodes = [...nodes, added];
      return json(added, 201);
    },
    'DELETE /api/v1/nodes/{node_id}': (request) => {
      const gone = new Set([request.params.node_id]);
      for (let grew = true; grew; ) {
        grew = false;
        for (const item of nodes) {
          if (item.parent_id && gone.has(item.parent_id) && !gone.has(item.id)) {
            gone.add(item.id);
            grew = true;
          }
        }
      }
      nodes = nodes.filter((item) => !gone.has(item.id));
      return new Response(null, { status: 204 });
    },
    ...routes,
  });
  return fake;
}

function entry(name: string): HTMLElement {
  const found = screen
    .getAllByText(name, { selector: '.tree-name' })
    .map((element) => element.closest<HTMLElement>('li[data-node]'))
    .find(Boolean);
  if (!found) throw new Error(`no entry ${name}`);
  return found;
}

/** The entry's own row (its name, its actions), not its children's. */
function row(name: string): HTMLElement {
  const own = entry(name).querySelector<HTMLElement>(':scope > .tree-entry');
  if (!own) throw new Error(`no row for ${name}`);
  return own;
}

async function openActions(name: string) {
  fireEvent.click(within(row(name)).getByRole('button', { name: `Actions for ${name}` }));
}

function patches(requests: readonly FakeRequest[]) {
  return requests.filter((request) => request.method === 'PATCH').map((request) => [request.path, request.body]);
}

function dataTransfer() {
  const data = new Map<string, string>();
  return {
    dropEffect: 'none',
    effectAllowed: 'all',
    types: [] as string[],
    setData(type: string, value: string) {
      data.set(type, value);
    },
    getData: (type: string) => data.get(type) ?? '',
  };
}

function drag(from: HTMLElement, to: HTMLElement) {
  const transfer = dataTransfer();
  fireEvent.dragStart(from, { dataTransfer: transfer });
  fireEvent.dragEnter(to, { dataTransfer: transfer });
  fireEvent.dragOver(to, { dataTransfer: transfer });
  fireEvent.drop(to, { dataTransfer: transfer });
  fireEvent.dragEnd(from, { dataTransfer: transfer });
}

/** Drag `from` and drop it on the target `name` (shown only while dragging). */
function dragOnto(from: HTMLElement, target: string) {
  const transfer = dataTransfer();
  fireEvent.dragStart(from, { dataTransfer: transfer });
  const to = screen.getByText(target, { selector: '.drop-target' });
  fireEvent.dragOver(to, { dataTransfer: transfer });
  fireEvent.drop(to, { dataTransfer: transfer });
  fireEvent.dragEnd(from, { dataTransfer: transfer });
}

const PATH = '/o/a/admin/advanced/workspaces/w-lab/tree';

/** The tree's status line (the resource search has one of its own). */
function statusLine(): HTMLElement {
  const found = document.querySelector<HTMLElement>('p.tree-status');
  if (!found) throw new Error('no status line');
  return found;
}

describe('treeRows, moveTarget and dropTarget', () => {
  it('orders the entries depth first by position, each with its depth and name', () => {
    const rows = treeRows(tree(), NAMES);
    expect(rows.map((item) => [item.name, item.depth, item.group])).toEqual([
      ['Site A', 0, true],
      ['Lab 1', 1, true],
      ['Microscope 1', 2, false],
      ['Microscope 2', 2, false],
      ['Centrifuge', 1, false],
      ['Spare', 0, true],
    ]);
  });

  // a, b, c at the top; a holds a1; b holds b1, b2, b3.
  const flat = [
    node('a', null, 0, { label: 'a' }),
    node('b', null, 1, { label: 'b' }),
    node('c', null, 2, { label: 'c' }),
    node('a1', 'a', 0, { resource: 'r1' }),
    node('b1', 'b', 0, { resource: 'r2' }),
    node('b2', 'b', 1, { resource: 'r3' }),
    node('b3', 'b', 2, { resource: 'r4' }),
  ];

  it('moves within the siblings, into the entry above, and out of the parent', () => {
    expect(moveTarget(flat, 'a', 'down')).toEqual({ parent_id: null, position: 1 });
    expect(moveTarget(flat, 'b', 'up')).toEqual({ parent_id: null, position: 0 });
    expect(moveTarget(flat, 'b2', 'down')).toEqual({ parent_id: 'b', position: 2 });
    expect(moveTarget(flat, 'b', 'in')).toEqual({ parent_id: 'a', position: 1 });
    expect(moveTarget(flat, 'b2', 'in')).toEqual({ parent_id: 'b1', position: 0 });
    expect(moveTarget(flat, 'b3', 'out')).toEqual({ parent_id: null, position: 2 });
    expect(moveTarget(flat, 'a1', 'out')).toEqual({ parent_id: null, position: 1 });
  });

  it('has nowhere to go at the edges', () => {
    expect(moveTarget(flat, 'a', 'up')).toBeNull();
    expect(moveTarget(flat, 'c', 'down')).toBeNull();
    expect(moveTarget(flat, 'b3', 'down')).toBeNull();
    expect(moveTarget(flat, 'a', 'in')).toBeNull();
    expect(moveTarget(flat, 'b1', 'in')).toBeNull();
    expect(moveTarget(flat, 'a', 'out')).toBeNull();
    expect(moveTarget(flat, 'gone', 'up')).toBeNull();
  });

  it('puts a dropped entry before its target, into it, or last at the top', () => {
    expect(dropTarget(flat, 'a', 'c', false)).toEqual({ parent_id: null, position: 1 });
    expect(dropTarget(flat, 'c', 'a', false)).toEqual({ parent_id: null, position: 0 });
    expect(dropTarget(flat, 'b1', 'b3', false)).toEqual({ parent_id: 'b', position: 1 });
    expect(dropTarget(flat, 'a1', 'b2', false)).toEqual({ parent_id: 'b', position: 1 });
    expect(dropTarget(flat, 'a1', 'c', true)).toEqual({ parent_id: 'c', position: 0 });
    expect(dropTarget(flat, 'a1', 'b', true)).toEqual({ parent_id: 'b', position: 3 });
    expect(dropTarget(flat, 'b1', 'b', true)).toEqual({ parent_id: 'b', position: 2 });
    expect(dropTarget(flat, 'b1', null, false)).toEqual({ parent_id: null, position: 3 });
    expect(dropTarget(flat, 'a', null, false)).toEqual({ parent_id: null, position: 2 });
  });

  it('sends nothing for a drop on itself, and calls a drop below itself a cycle', () => {
    expect(dropTarget(flat, 'a', 'a', false)).toBeNull();
    expect(dropTarget(flat, 'b', 'b2', false)).toEqual({ cycle: true });
    expect(dropTarget(flat, 'b', 'b1', true)).toEqual({ cycle: true });
    expect(dropTarget(flat, 'b', 'b', true)).toEqual({ cycle: true });
  });
});

describe('the tree page', () => {
  it('draws the entries nested as the server keeps them', async () => {
    renderApp(PATH, api());
    expect(await screen.findByRole('heading', { level: 1, name: 'Tree' })).toBeTruthy();
    await screen.findByText('Microscope 1', { selector: '.tree-name' });
    expect(entry('Site A').contains(entry('Lab 1'))).toBe(true);
    expect(entry('Lab 1').contains(entry('Microscope 2'))).toBe(true);
    expect(entry('Lab 1').contains(entry('Centrifuge'))).toBe(false);
    expect(entry('Site A').contains(entry('Spare'))).toBe(false);
    const names = [...document.querySelectorAll('.tree-name')].map((element) => element.textContent);
    expect(names).toEqual(['Site A', 'Lab 1', 'Microscope 1', 'Microscope 2', 'Centrifuge', 'Spare']);
  });

  it('renames a group with its label alone, and offers no renaming for a resource', async () => {
    const fake = api();
    renderApp(PATH, fake);
    await screen.findByText('Lab 1', { selector: '.tree-name' });
    await openActions('Microscope 1');
    expect(within(row('Microscope 1')).queryByRole('button', { name: 'Rename' })).toBeNull();
    await openActions('Lab 1');
    fireEvent.click(within(row('Lab 1')).getByRole('button', { name: 'Rename' }));
    const field = (await screen.findByLabelText('Name of Lab 1')) as HTMLInputElement;
    expect(field.value).toBe('Lab 1');
    fireEvent.change(field, { target: { value: 'Lab North' } });
    fireEvent.click(within(entry('Lab 1')).getByRole('button', { name: 'Save' }));
    await screen.findByText('Lab North', { selector: '.tree-name' });
    expect(patches(fake.requests)).toEqual([['/api/v1/nodes/lab', { label: 'Lab North' }]]);
    expect(statusLine().textContent).toBe('Renamed Lab North.');
  });

  it.each([
    ['Microscope 2', 'Move up', { parent_id: 'lab', position: 0 }, 'Move down'],
    ['Microscope 1', 'Move down', { parent_id: 'lab', position: 1 }, 'Move up'],
    ['Centrifuge', 'Move into the entry above', { parent_id: 'lab', position: 2 }, 'Move into the entry above'],
    ['Lab 1', 'Move out', { parent_id: null, position: 1 }, 'Rename'],
  ])('moves %s by "%s", reads the tree again and keeps the focus in its actions', async (name, action, body, focus) => {
    const fake = api();
    renderApp(PATH, fake);
    await screen.findByText(name, { selector: '.tree-name' });
    await openActions(name);
    const reads = sent(fake.requests, 'GET', '/api/v1/workspaces/w-lab/nodes').length;
    fireEvent.click(within(row(name)).getByRole('button', { name: action }));
    await waitFor(() => expect(statusLine().textContent).toBe(`Moved ${name}.`));
    expect(patches(fake.requests)).toEqual([[`/api/v1/nodes/${entry(name).dataset.node}`, body]]);
    expect(sent(fake.requests, 'GET', '/api/v1/workspaces/w-lab/nodes').length).toBe(reads + 1);
    await waitFor(() => expect((document.activeElement as HTMLElement).textContent).toBe(focus));
    expect(row(name).contains(document.activeElement)).toBe(true);
  });

  it('turns off a move with nowhere to go', async () => {
    renderApp(PATH, api());
    await screen.findByText('Microscope 1', { selector: '.tree-name' });
    await openActions('Microscope 1');
    const actions = within(row('Microscope 1'));
    const off = (label: string) => (actions.getByRole('button', { name: label }) as HTMLButtonElement).disabled;
    expect([off('Move up'), off('Move down'), off('Move into the entry above'), off('Move out')]).toEqual([
      true,
      false,
      true,
      false,
    ]);
  });

  it('sends the same move for a drag as for the matching action', async () => {
    const fake = api();
    renderApp(PATH, fake);
    await screen.findByText('Microscope 2', { selector: '.tree-name' });
    drag(row('Microscope 2'), row('Microscope 1'));
    await waitFor(() => expect(patches(fake.requests)).toHaveLength(1));
    await waitFor(() => expect(statusLine().textContent).toBe('Moved Microscope 2.'));
    dragOnto(row('Centrifuge'), 'Into Lab 1');
    await waitFor(() => expect(patches(fake.requests)).toHaveLength(2));
    dragOnto(row('Microscope 1'), 'At the end');
    await waitFor(() => expect(patches(fake.requests)).toHaveLength(3));
    expect(patches(fake.requests)).toEqual([
      ['/api/v1/nodes/m2', { parent_id: 'lab', position: 0 }],
      ['/api/v1/nodes/c1', { parent_id: 'lab', position: 2 }],
      ['/api/v1/nodes/m1', { parent_id: null, position: 2 }],
    ]);
    await waitFor(() =>
      expect([...document.querySelectorAll('.tree-name')].map((element) => element.textContent)).toEqual([
        'Site A',
        'Lab 1',
        'Microscope 2',
        'Centrifuge',
        'Spare',
        'Microscope 1',
      ]),
    );
  });

  it('sends nothing for a drop on itself or below itself, and says why for below', async () => {
    const fake = api();
    renderApp(PATH, fake);
    await screen.findByText('Microscope 1', { selector: '.tree-name' });
    drag(row('Lab 1'), row('Lab 1'));
    drag(row('Site A'), row('Microscope 1'));
    expect(await screen.findByText('An entry can’t be moved below itself.')).toBeTruthy();
    dragOnto(row('Lab 1'), 'Into Microscope 1');
    expect(patches(fake.requests)).toEqual([]);
  });

  it('moves nothing on the page when a drag starts: each "Into" target lies on its entry, "At the end" below the tree', async () => {
    renderApp(PATH, api());
    await screen.findByText('Microscope 1', { selector: '.tree-name' });
    const items = () => [...document.querySelectorAll('.tree-entries li')];
    const before = items();
    const transfer = dataTransfer();
    fireEvent.dragStart(row('Microscope 2'), { dataTransfer: transfer });
    // The only new row is the last one: nothing above it moves.
    expect(items().slice(0, -1)).toEqual(before);
    expect(items().at(-1)?.textContent).toBe('At the end');
    const into = screen.getByText('Into Lab 1', { selector: '.drop-target' });
    expect(into.closest('.tree-entry')).toBe(row('Lab 1'));
    // None for the entry being dragged: a drop into itself would do nothing.
    expect(screen.queryByText('Into Microscope 2', { selector: '.drop-target' })).toBeNull();
    // The target under the pointer is marked, and only that one.
    fireEvent.dragOver(into, { dataTransfer: transfer });
    expect([...document.querySelectorAll('.drop-over')]).toEqual([into]);
    fireEvent.dragOver(row('Centrifuge'), { dataTransfer: transfer });
    expect([...document.querySelectorAll('.drop-over')]).toEqual([row('Centrifuge')]);
    // Marked as the pointer enters it, before the browser's next "over" (Chromium sends that later).
    fireEvent.dragEnter(row('Spare'), { dataTransfer: transfer });
    expect([...document.querySelectorAll('.drop-over')]).toEqual([row('Spare')]);
    fireEvent.dragEnd(row('Microscope 2'), { dataTransfer: transfer });
    expect(document.querySelectorAll('.drop-target, .drop-over')).toHaveLength(0);
  });

  it('adds a resource under the chosen place, a resource entry too, and doesn’t offer one already there', async () => {
    const fake = api();
    renderApp(PATH, fake);
    await screen.findByText('Microscope 1', { selector: '.tree-name' });
    const place = screen.getByLabelText('Add under') as HTMLSelectElement;
    expect([...place.options].map((option) => [option.value, option.textContent?.trim()])).toEqual([
      ['', 'Top level'],
      ['site', 'Site A'],
      ['lab', 'Lab 1'],
      ['m1', 'Microscope 1'],
      ['m2', 'Microscope 2'],
      ['c1', 'Centrifuge'],
      ['spare', 'Spare'],
    ]);
    fireEvent.change(place, { target: { value: 'lab' } });
    fireEvent.change(screen.getByLabelText('Find a resource'), { target: { value: 'micro' } });
    const listbox = await screen.findByRole('listbox', { name: 'Find a resource' });
    expect(
      within(listbox)
        .getByRole('option', { name: /Microscope 1/ })
        .getAttribute('aria-disabled'),
    ).toBe('true');
    expect(within(listbox).getByRole('option', { name: /Microscope 1/ }).textContent).toContain('In the tree');
    fireEvent.click(within(listbox).getByRole('option', { name: 'Microscope 3' }));
    await screen.findByText('Microscope 3', { selector: '.tree-name' });
    expect(entry('Lab 1').contains(entry('Microscope 3'))).toBe(true);
    expect(statusLine().textContent).toBe('Added Microscope 3.');
    fireEvent.change(screen.getByLabelText('Add under'), { target: { value: 'c1' } });
    fireEvent.change(screen.getByLabelText('Find a resource'), { target: { value: 'micro' } });
    const again = await screen.findByRole('listbox', { name: 'Find a resource' });
    expect(within(again).queryByRole('option', { name: 'Microscope 3' })).toBeNull();
    const posts = sent(fake.requests, 'POST', '/api/v1/workspaces/w-lab/nodes').map((request) => request.body);
    expect(posts).toEqual([{ resource_id: 'r-m3', parent_id: 'lab' }]);
  });

  it('takes the place from its list with a mouse', async () => {
    mouse();
    const fake = api();
    renderApp(PATH, fake);
    await screen.findByText('Microscope 1', { selector: '.tree-name' });
    await choose(screen.getByLabelText('Add under'), 'Lab 1');
    fireEvent.change(screen.getByLabelText('Find a resource'), { target: { value: 'micro' } });
    fireEvent.click(await screen.findByRole('option', { name: 'Microscope 3' }));
    await screen.findByText('Microscope 3', { selector: '.tree-name' });
    const posts = sent(fake.requests, 'POST', '/api/v1/workspaces/w-lab/nodes').map((request) => request.body);
    expect(posts).toEqual([{ resource_id: 'r-m3', parent_id: 'lab' }]);
  });

  it('adds a group with a name at the top level', async () => {
    const fake = api();
    renderApp(PATH, fake);
    await screen.findByText('Spare', { selector: '.tree-name' });
    const form = screen.getByRole('form', { name: 'Add a group' });
    fireEvent.change(within(form).getByLabelText('Name'), { target: { value: 'Bench' } });
    fireEvent.click(within(form).getByRole('button', { name: 'Add' }));
    await screen.findByText('Bench', { selector: '.tree-name' });
    expect(sent(fake.requests, 'POST', '/api/v1/workspaces/w-lab/nodes').map((request) => request.body)).toEqual([
      { label: 'Bench', parent_id: null },
    ]);
    const fresh = screen.getByRole('form', { name: 'Add a group' });
    expect((within(fresh).getByLabelText('Name') as HTMLInputElement).value).toBe('');
  });

  it('asks before removing an entry and everything under it', async () => {
    const fake = api();
    renderApp(PATH, fake);
    await screen.findByText('Lab 1', { selector: '.tree-name' });
    await openActions('Lab 1');
    fireEvent.click(within(row('Lab 1')).getByRole('button', { name: 'Remove' }));
    expect(
      within(row('Lab 1')).getByText(
        'Removes it and everything under it from this workspace’s tree; the resources themselves stay.',
      ),
    ).toBeTruthy();
    expect(sent(fake.requests, 'DELETE', '/api/v1/nodes/lab')).toHaveLength(0);
    fireEvent.click(within(row('Lab 1')).getByRole('button', { name: 'Remove it' }));
    await waitFor(() => expect(screen.queryByText('Microscope 1', { selector: '.tree-name' })).toBeNull());
    expect(sent(fake.requests, 'DELETE', '/api/v1/nodes/lab')).toHaveLength(1);
    expect(statusLine().textContent).toBe('Removed Lab 1.');
  });

  it.each([
    [
      'DELETE /api/v1/nodes/{node_id}',
      'Remove',
      409,
      'node.in_use',
      'A resource in this part of the tree still has bookings in this workspace.',
    ],
    ['PATCH /api/v1/nodes/{node_id}', 'Move down', 422, 'node.cycle', 'An entry can’t be moved below itself.'],
    ['PATCH /api/v1/nodes/{node_id}', 'Move down', 404, 'not_found', 'This item doesn’t exist (any more).'],
    ['PATCH /api/v1/nodes/{node_id}', 'Move down', 403, 'forbidden', 'You don’t have permission to do that.'],
  ])(
    'shows %s’s refusal %s %s in the status line and reads the tree again',
    async (route, action, status, code, text) => {
      const fake = api({}, { [route]: () => refused(status, code) });
      renderApp(PATH, fake);
      await screen.findByText('Microscope 1', { selector: '.tree-name' });
      const reads = sent(fake.requests, 'GET', '/api/v1/workspaces/w-lab/nodes').length;
      await openActions('Microscope 1');
      fireEvent.click(within(row('Microscope 1')).getByRole('button', { name: action }));
      if (action === 'Remove') fireEvent.click(within(row('Microscope 1')).getByRole('button', { name: 'Remove it' }));
      await waitFor(() => expect(statusLine().textContent).toContain(text));
      await waitFor(() => expect(sent(fake.requests, 'GET', '/api/v1/workspaces/w-lab/nodes').length).toBe(reads + 1));
      const names = [...document.querySelectorAll('.tree-name')].map((element) => element.textContent);
      expect(names).toEqual(['Site A', 'Lab 1', 'Microscope 1', 'Microscope 2', 'Centrifuge', 'Spare']);
    },
  );

  it('names every entry when the organization has more resources than one read gives', async () => {
    const fake = api(
      {},
      {
        'GET /api/v1/resources': () => json({ items: [], next_cursor: 'more' }),
        'GET /api/v1/resources/{resource_id}': (request) => {
          const found = RESOURCES.find((item) => item.id === request.params.resource_id);
          return found ? json(found) : refused(404, 'not_found');
        },
      },
    );
    renderApp(PATH, fake);
    await screen.findByText('Centrifuge', { selector: '.tree-name' }, { timeout: 3000 });
    expect(screen.getByText('Microscope 2', { selector: '.tree-name' })).toBeTruthy();
    const one = sent(fake.requests, 'GET', '/api/v1/resources/r-m1');
    expect(one).toHaveLength(1);
  });

  it('turns everything off for someone who may only look', async () => {
    renderApp(PATH, api({ admin: false }));
    await screen.findByText('Microscope 1', { selector: '.tree-name' });
    expect(screen.getByText('Only this workspace’s administrators can change it.')).toBeTruthy();
    expect(row('Microscope 1').getAttribute('draggable')).toBe('false');
    await openActions('Lab 1');
    for (const label of ['Rename', 'Move down', 'Move out', 'Remove']) {
      expect((within(row('Lab 1')).getByRole('button', { name: label }) as HTMLButtonElement).disabled).toBe(true);
    }
    expect((screen.getByLabelText('Find a resource') as HTMLInputElement).disabled).toBe(true);
    expect((screen.getByLabelText('Add under') as HTMLSelectElement).disabled).toBe(true);
    const form = screen.getByRole('form', { name: 'Add a group' });
    expect((within(form).getByRole('button', { name: 'Add' }) as HTMLButtonElement).disabled).toBe(true);
  });
});
