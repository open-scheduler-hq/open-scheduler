/**
 * The resources: the paged list with its search and type filter, a new one and editing one in a dialog over it (only
 * what changed is sent; `fields` whole when a value changed), its person, its custom field values of every kind, and the
 * refusals.
 */

import { createRegistry, type FieldDef, type FieldEditorContribution } from '@open-scheduler/core';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import {
  adminApi,
  calendarOut,
  memberOut,
  namesRoutes,
  page,
  pluginOut,
  resourceOut,
  resourceTypeOut,
  sent,
} from './admin';
import { choose, mouse } from './controls';
import { type Handler, json, problem, refused } from './fake-api';
import { closedSaying, opened } from './over-list';
import { renderApp } from './render';

const DEVICE_DEFS: FieldDef[] = [
  { key: 'serial', label: 'Serial', type: 'text' },
  { key: 'size', label: 'Size', type: 'number', required: true },
  { key: 'portable', label: 'Portable', type: 'boolean' },
  { key: 'bought', label: 'Bought', type: 'date' },
  {
    key: 'room',
    label: 'Room',
    type: 'select',
    options: [
      { value: 'a', label: 'Room A' },
      { value: 'b', label: 'Room B' },
    ],
  },
  { key: 'ticket', label: 'Ticket', type: 'demo.ticket' },
  { key: 'note', label: 'Note', type: 'demo.note' },
  { key: 'kind', label: 'Kind', type: 'gone.kind' },
];
const TYPES = [
  resourceTypeOut({
    id: 'rt-person',
    name: 'Person',
    capacity_unit: 'hours',
    capacity_unit_texts: { en: { one: 'hour', other: 'hours' }, de: { one: 'Stunde', other: 'Stunden' } },
    default_capacity: 8,
    field_defs: [{ key: 'team', label: 'Team', type: 'text' }],
  }),
  resourceTypeOut({ id: 'rt-device', name: 'Device', field_defs: DEVICE_DEFS }),
  resourceTypeOut({
    id: 'rt-bench',
    name: 'Bench',
    capacity_unit: 'seats',
    field_defs: [
      { key: 'serial', label: 'Serial', type: 'text' },
      { key: 'seats', label: 'Seats', type: 'number' },
    ],
  }),
];
const CALENDARS = [calendarOut({ id: 'c-lab', name: 'Lab' })];
const SCOPE_FIELDS = {
  serial: 'S-1',
  size: 3,
  portable: true,
  bought: '2026-01-02',
  room: 'a',
  ticket: 'APO-7',
  note: { id: 7 },
  kind: { a: 1 },
};
const RESOURCES = [
  resourceOut({ id: 'r-ana', name: 'Ana', resource_type_id: 'rt-person', capacity: 8, user_id: 'u-ana' }),
  resourceOut({
    id: 'r-scope',
    name: 'Microscope 1',
    resource_type_id: 'rt-device',
    calendar_id: 'c-lab',
    fields: SCOPE_FIELDS,
  }),
  resourceOut({ id: 'r-old', name: 'Old', resource_type_id: 'rt-gone', capacity: 2, user_id: 'u-gone' }),
];

function api(routes: Record<string, Handler> = {}) {
  return adminApi({
    ...namesRoutes([memberOut({ id: 'u-ana', display_name: 'Ana' }), memberOut({ id: 'u-bob', display_name: 'Bob' })]),
    'GET /api/v1/plugins': () => json([pluginOut('demo', { field_types: ['demo.ticket', 'demo.note'] })]),
    'GET /api/v1/resource-types': () => page(TYPES),
    'GET /api/v1/calendars': () => page(CALENDARS),
    'GET /api/v1/resources': (request) => {
      const q = request.query.get('q');
      const type = request.query.get('resource_type_id');
      if (q || type) {
        return page(
          RESOURCES.filter(
            (item) => (!q || item.name.toLowerCase().includes(q)) && (!type || item.resource_type_id === type),
          ),
        );
      }
      return request.query.get('cursor') === 'c2'
        ? json({ items: RESOURCES.slice(2), next_cursor: null })
        : json({ items: RESOURCES.slice(0, 2), next_cursor: 'c2' });
    },
    'GET /api/v1/resources/{resource_id}': (request) => {
      const found = RESOURCES.find((item) => item.id === request.params.resource_id);
      return found ? json(found) : refused(404, 'not_found');
    },
    'GET /api/app/v1/organization/people': () =>
      json({ items: [{ id: 'u-bob', display_name: 'Bob' }], next_cursor: null }),
    ...routes,
  });
}

/** A registry with an editor for `demo.ticket` (none for `demo.note`, which shows as JSON). */
function plugins() {
  const registry = createRegistry();
  const ticket: FieldEditorContribution = {
    id: 'ticket',
    plugin: 'demo',
    type: 'demo.ticket',
    create: () => {
      const element = document.createElement('input');
      return {
        element,
        get value() {
          return element.value || null;
        },
        set value(next: unknown) {
          element.value = String(next ?? '');
        },
        focus: () => element.focus(),
        onChange: (listener: () => void) => element.addEventListener('input', listener),
      };
    },
  };
  registry.add('fieldEditors', ticket);
  return { registry };
}

function cells(row: HTMLElement): string[] {
  return [...row.querySelectorAll('td')].slice(0, 5).map((cell) => cell.textContent ?? '');
}

function rowOf(name: string): HTMLElement {
  const row = screen.getByRole('link', { name }).closest('tr');
  if (!row) throw new Error(`no row for ${name}`);
  return row;
}

function person() {
  return within(screen.getByRole('group', { name: 'This resource is a person' }));
}

/** The person's group, once the page shows it. */
async function personOnceShown() {
  return within(await screen.findByRole('group', { name: 'This resource is a person' }));
}

function patches(fake: ReturnType<typeof api>, id: string) {
  return sent(fake.requests, 'PATCH', `/api/v1/resources/${id}`).map((request) => request.body);
}

async function save() {
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
}

describe('the resources', () => {
  it('list each with its type, capacity in its unit, calendar and person, a page at a time', async () => {
    renderApp('/o/a/admin/advanced/resources', api());
    await screen.findByRole('link', { name: 'Microscope 1' });
    await waitFor(() => expect(cells(rowOf('Ana'))).toEqual(['Ana', 'Person', '8 hours', 'The type’s', 'Ana']));
    expect(cells(rowOf('Microscope 1'))).toEqual(['Microscope 1', 'Device', '1 units', 'Lab', '']);
    fireEvent.click(screen.getByRole('button', { name: 'Show more' }));
    await screen.findByRole('link', { name: 'Old' });
    expect(cells(rowOf('Old'))).toEqual(['Old', 'A type that’s gone', '2', 'The type’s', 'Former member']);
    expect(screen.getByRole('link', { name: 'Ana' }).getAttribute('href')).toBe('/o/a/admin/advanced/resources/r-ana');
  });

  it('are searched and filtered by type on the server', async () => {
    const fake = api();
    renderApp('/o/a/admin/advanced/resources', fake);
    await screen.findByRole('link', { name: 'Ana' });
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search resources' }), { target: { value: 'micro' } });
    await waitFor(() => expect(screen.queryByRole('link', { name: 'Ana' })).toBeNull());
    expect(await screen.findByRole('link', { name: 'Microscope 1' })).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'Ana' })).toBeNull();
    const type = screen.getByLabelText('Type');
    await within(type).findByRole('option', { name: 'Person' }); // the types are read beside the list
    fireEvent.change(type, { target: { value: 'rt-person' } });
    await waitFor(() => expect(screen.queryByRole('link', { name: 'Microscope 1' })).toBeNull());
    const reads = sent(fake.requests, 'GET', '/api/v1/resources');
    expect(reads.map((request) => [request.query.get('q'), request.query.get('resource_type_id')])).toContainEqual([
      'micro',
      'rt-person',
    ]);
    expect(reads.map((request) => request.query.get('q'))).toContain('micro');
  });

  it('creates one with its person and fields, leaving an empty capacity to its type, and lists it', async () => {
    const fake = api({
      'POST /api/v1/resources': (request) =>
        json(resourceOut({ id: 'r-new', ...(request.body as { name: string; resource_type_id: string }) }), 201),
    });
    const app = renderApp('/o/a/admin/advanced/resources/new', fake);
    expect(await opened('New resource')).toBeTruthy();
    const capacity = (await screen.findByLabelText('Capacity')) as HTMLInputElement;
    expect(capacity.placeholder).toBe('8');
    expect(capacity.required).toBe(false);
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Bob' } });
    fireEvent.input(await screen.findByLabelText('Team'), { target: { value: 'Core' } });
    fireEvent.change(person().getByRole('combobox', { name: 'Find a member' }), { target: { value: 'bo' } });
    fireEvent.click(await screen.findByRole('option', { name: 'Bob' }));
    expect(await person().findByText('Bob')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Create resource' }));
    await closedSaying('Added Bob.', 'Bob');
    expect(app.location()).toBe('/o/a/admin/advanced/resources');
    // On top, whichever page it is on, and the list isn't read again.
    expect(screen.getAllByRole('row')[1]).toBe(rowOf('Bob'));
    expect(sent(fake.requests, 'GET', '/api/v1/resources')).toHaveLength(1);
    expect(sent(fake.requests, 'POST', '/api/v1/resources')[0]?.body).toEqual({
      resource_type_id: 'rt-person',
      name: 'Bob',
      calendar_id: null,
      user_id: 'u-bob',
      description: null,
      fields: { team: 'Core' },
    });
  });

  it('takes its type and calendar, and the list’s type, from their lists with a mouse', async () => {
    mouse();
    const fake = api({
      'POST /api/v1/resources': (request) =>
        json(resourceOut({ id: 'r-new', ...(request.body as { name: string; resource_type_id: string }) }), 201),
    });
    const app = renderApp('/o/a/admin/advanced/resources', fake);
    await screen.findByRole('link', { name: 'Ana' });
    await waitFor(() => expect(rowOf('Ana').textContent).toContain('Person')); // the types are read beside the list
    await choose(screen.getByLabelText('Type'), 'Device');
    await waitFor(() => expect(screen.queryByRole('link', { name: 'Ana' })).toBeNull());
    fireEvent.click(screen.getByRole('link', { name: 'New resource' }));
    await waitFor(() => expect(app.location()).toBe('/o/a/admin/advanced/resources/new'));
    // The list's own "Type" is behind it.
    await choose(await within(await opened('New resource')).findByLabelText('Type'), 'Bench');
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Bench 4' } });
    await choose(screen.getByLabelText('Calendar'), 'Lab');
    fireEvent.click(screen.getByRole('button', { name: 'Create resource' }));
    await waitFor(() => expect(sent(fake.requests, 'POST', '/api/v1/resources')).toHaveLength(1));
    expect(sent(fake.requests, 'POST', '/api/v1/resources')[0]?.body).toMatchObject({
      resource_type_id: 'rt-bench',
      name: 'Bench 4',
      calendar_id: 'c-lab',
    });
  });

  it('keeps the values of the keys both types have when a new resource’s type changes', async () => {
    renderApp('/o/a/admin/advanced/resources/new', api(), { plugins: plugins() });
    const type = await within(await opened('New resource')).findByLabelText('Type');
    fireEvent.change(type, { target: { value: 'rt-device' } });
    const serial = (await screen.findByLabelText('Serial')) as HTMLInputElement;
    fireEvent.input(serial, { target: { value: 'S-9' } });
    fireEvent.change(type, { target: { value: 'rt-bench' } });
    await screen.findByLabelText('Seats');
    expect((screen.getByLabelText('Serial') as HTMLInputElement).value).toBe('S-9');
    expect(screen.queryByLabelText('Size')).toBeNull();
    expect((screen.getByLabelText('Capacity') as HTMLInputElement).placeholder).toBe('1');
  });

  it('sends only what changed, and no fields while none changed', async () => {
    const fake = api({
      'PATCH /api/v1/resources/{resource_id}': (request) => json({ ...RESOURCES[1], ...(request.body as object) }),
    });
    const app = renderApp('/o/a/admin/advanced/resources', fake, { plugins: plugins() });
    const link = await screen.findByRole('link', { name: 'Microscope 1' });
    link.focus();
    fireEvent.click(link);
    expect(await opened('Edit Microscope 1')).toBeTruthy();
    expect(app.location()).toBe('/o/a/admin/advanced/resources/r-scope');
    expect(link.isConnected).toBe(true); // the list is under it
    await screen.findByLabelText('Serial');
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Microscope A' } });
    await save();
    await closedSaying('Saved.', 'Microscope A');
    expect(app.location()).toBe('/o/a/admin/advanced/resources');
    expect(patches(fake, 'r-scope')).toEqual([{ name: 'Microscope A' }]);
  });

  it.each([
    ['', false],
    [', under StrictMode as main.tsx renders it', true],
  ])('uploads a picture for an image field and saves its file id%s', async (_, strict) => {
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:picture');
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
    const withPhoto = TYPES.map((type) =>
      type.id === 'rt-device'
        ? { ...type, field_defs: [...DEVICE_DEFS, { key: 'photo', label: 'Photo', type: 'image' }] }
        : type,
    );
    const fake = api({
      'GET /api/v1/resource-types': () => page(withPhoto),
      'POST /api/v1/files': () =>
        json({ id: 'f-9', content_type: 'image/png', size: 4, created_at: '2026-12-10T09:00:00Z' }, 201),
      'GET /api/v1/files/{file_id}': () =>
        new Response(new Uint8Array([137, 80, 78, 71]), { headers: { 'content-type': 'image/png' } }),
      'PATCH /api/v1/resources/{resource_id}': (request) => json({ ...RESOURCES[1], ...(request.body as object) }),
    });
    renderApp('/o/a/admin/advanced/resources/r-scope', fake, { plugins: plugins(), strict });
    const input = (await screen.findByLabelText('Choose a picture')) as HTMLInputElement;
    const file = new File([new Uint8Array([137, 80, 78, 71])], 'scope.png', { type: 'image/png' });
    fireEvent.change(input, { target: { files: [file] } });
    await waitFor(() => expect(sent(fake.requests, 'POST', '/api/v1/files')).toHaveLength(1));
    expect(sent(fake.requests, 'POST', '/api/v1/files')[0]?.headers.get('content-type')).toBe('image/png');
    await waitFor(() =>
      expect(document.querySelector<HTMLImageElement>('.os-image-field img')?.getAttribute('src')).toBe('blob:picture'),
    );
    await save();
    await screen.findByText('Saved.');
    expect((patches(fake, 'r-scope')[0] as { fields: Record<string, unknown> }).fields.photo).toBe('f-9');
  });

  it('sends every value of every kind when one changed, a disabled plugin’s unchanged', async () => {
    const fake = api({
      'PATCH /api/v1/resources/{resource_id}': (request) => json({ ...RESOURCES[1], ...(request.body as object) }),
    });
    renderApp('/o/a/admin/advanced/resources/r-scope', fake, { plugins: plugins() });
    const serial = (await screen.findByLabelText('Serial')) as HTMLInputElement;
    expect(serial.value).toBe('S-1');
    expect((screen.getByLabelText('Ticket') as HTMLInputElement).value).toBe('APO-7');
    expect(screen.getByText('This field’s editor isn’t installed, so its value shows as JSON.')).toBeTruthy();
    expect((screen.getByLabelText('Kind') as HTMLInputElement).disabled).toBe(true);
    fireEvent.input(serial, { target: { value: 'S-2' } });
    await save();
    await screen.findByText('Saved.');
    expect(patches(fake, 'r-scope')).toEqual([{ fields: { ...SCOPE_FIELDS, serial: 'S-2' } }]);
  });

  it('keeps a stored value that no longer fits its field, says so, and sends no fields for a rename', async () => {
    const stale = { ...RESOURCES[1], id: 'r-stale', fields: { ...SCOPE_FIELDS, room: 'gone' } };
    const fake = api({
      'GET /api/v1/resources/{resource_id}': () => json(stale),
      'PATCH /api/v1/resources/{resource_id}': (request) => json({ ...stale, ...(request.body as object) }),
    });
    renderApp('/o/a/admin/advanced/resources/r-stale', fake, { plugins: plugins() });
    await screen.findByLabelText('Serial');
    const room = screen.getByLabelText('Room');
    const note = document.getElementById(room.getAttribute('aria-describedby')?.split(' ').at(-1) ?? '');
    expect(note?.textContent).toBe('Its saved value, “gone”, isn’t one this field offers any more.');
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Scope 2' } });
    await save();
    await screen.findByText('Saved.');
    expect(patches(fake, 'r-stale')).toEqual([{ name: 'Scope 2' }]);
  });

  it('sends a stored value that no longer fits back as it was when another value changes', async () => {
    const stale = { ...RESOURCES[1], id: 'r-stale', fields: { ...SCOPE_FIELDS, room: 'gone' } };
    const fake = api({
      'GET /api/v1/resources/{resource_id}': () => json(stale),
      'PATCH /api/v1/resources/{resource_id}': (request) => json({ ...stale, ...(request.body as object) }),
    });
    renderApp('/o/a/admin/advanced/resources/r-stale', fake, { plugins: plugins() });
    fireEvent.input(await screen.findByLabelText('Serial'), { target: { value: 'S-2' } });
    await save();
    await screen.findByText('Saved.');
    expect(patches(fake, 'r-stale')).toEqual([{ fields: { ...SCOPE_FIELDS, room: 'gone', serial: 'S-2' } }]);
  });

  it('shows a field’s refusal at the field and focuses it', async () => {
    const fake = api({
      'PATCH /api/v1/resources/{resource_id}': () =>
        json(
          problem(422, 'validation_failed', {
            errors: [{ code: 'field.required', path: ['body', 'fields', 'size'], params: {} }],
          }),
          422,
        ),
    });
    renderApp('/o/a/admin/advanced/resources/r-scope', fake, { plugins: plugins() });
    const serial = await screen.findByLabelText('Serial');
    fireEvent.input(serial, { target: { value: 'S-2' } });
    await save();
    const size = screen.getByLabelText('Size');
    await waitFor(() => expect(size.getAttribute('aria-invalid')).toBe('true'));
    await waitFor(() => expect(document.activeElement).toBe(size));
    expect((screen.getByLabelText('Serial') as HTMLInputElement).value).toBe('S-2');
  });

  it('unlinks its person', async () => {
    const fake = api({
      'PATCH /api/v1/resources/{resource_id}': (request) => json({ ...RESOURCES[0], ...(request.body as object) }),
    });
    renderApp('/o/a/admin/advanced/resources/r-ana', fake);
    expect(await (await personOnceShown()).findByText('Ana')).toBeTruthy();
    fireEvent.click(person().getByRole('button', { name: 'Remove' }));
    await save();
    await screen.findByText('Saved.');
    expect(patches(fake, 'r-ana')).toEqual([{ user_id: null }]);
  });

  it("says a capacity is in the type's unit, promising the type's default only for a new one", async () => {
    renderApp('/o/a/admin/advanced/resources/r-ana', api());
    const capacity = (await screen.findByLabelText('Capacity')) as HTMLInputElement;
    await waitFor(() => expect(capacity.value).toBe('8'));
    const hint = document.getElementById(capacity.getAttribute('aria-describedby')?.split(' ')[0] ?? '');
    expect(hint?.textContent).toBe('In hours.');
    expect(capacity.hasAttribute('min')).toBe(false); // 0 is refused: the spinner mustn't offer it as the floor
  });

  it('refuses an emptied capacity before sending', async () => {
    const fake = api();
    renderApp('/o/a/admin/advanced/resources/r-ana', fake);
    const capacity = await screen.findByLabelText('Capacity');
    fireEvent.change(capacity, { target: { value: '' } });
    await save();
    await waitFor(() => expect(capacity.getAttribute('aria-invalid')).toBe('true'));
    expect(screen.getByText('Enter a capacity above 0.')).toBeTruthy();
    expect(patches(fake, 'r-ana')).toEqual([]);
  });

  it.each([
    ['resource.user_id_taken', 409, 'Another resource already belongs to this user.'],
    ['forbidden', 403, 'Linking a person needs permission to see private details across the organization.'],
  ])('shows %s at the person', async (code, status, text) => {
    const fake = api({ 'PATCH /api/v1/resources/{resource_id}': () => refused(status, code) });
    renderApp('/o/a/admin/advanced/resources/r-scope', fake);
    fireEvent.change((await personOnceShown()).getByRole('combobox', { name: 'Find a member' }), {
      target: { value: 'bo' },
    });
    fireEvent.click(await screen.findByRole('option', { name: 'Bob' }));
    await save();
    expect(await person().findByText(text)).toBeTruthy();
    expect(screen.getByRole('group', { name: 'This resource is a person' }).getAttribute('aria-invalid')).toBe('true');
    expect(person().getByText('Bob')).toBeTruthy();
  });

  it('shows forbidden in core’s words when no person was linked', async () => {
    const fake = api({ 'PATCH /api/v1/resources/{resource_id}': () => refused(403, 'forbidden') });
    renderApp('/o/a/admin/advanced/resources/r-ana', fake);
    fireEvent.change(await screen.findByLabelText('Name'), { target: { value: 'Ana B.' } });
    await save();
    expect(await screen.findByText('You don’t have permission to do that.')).toBeTruthy();
  });

  it('keeps a resource that has bookings, saying why in its row', async () => {
    renderApp(
      '/o/a/admin/advanced/resources',
      api({ 'DELETE /api/v1/resources/{resource_id}': () => refused(409, 'resource.in_use') }),
    );
    await screen.findByRole('link', { name: 'Ana' });
    fireEvent.click(within(rowOf('Ana')).getByRole('button', { name: 'Delete' }));
    fireEvent.click(await within(rowOf('Ana')).findByRole('button', { name: 'Delete this resource' }));
    expect(
      await within(rowOf('Ana')).findByText('This resource still has bookings, so it can’t be deleted.'),
    ).toBeTruthy();
  });

  it('deletes one, moving the focus to the next row', async () => {
    renderApp(
      '/o/a/admin/advanced/resources',
      api({ 'DELETE /api/v1/resources/{resource_id}': () => new Response(null, { status: 204 }) }),
    );
    await screen.findByRole('link', { name: 'Ana' });
    fireEvent.click(within(rowOf('Ana')).getByRole('button', { name: 'Delete' }));
    fireEvent.click(await within(rowOf('Ana')).findByRole('button', { name: 'Delete this resource' }));
    await waitFor(() => expect(screen.queryByRole('link', { name: 'Ana' })).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('link', { name: 'Microscope 1' })));
  });

  it('says a resource that’s gone is gone, over the list', async () => {
    const app = renderApp('/o/a/admin/advanced/resources/r-nope', api());
    const dialog = await opened('Resources');
    expect(await within(dialog).findByText('This resource is gone.')).toBeTruthy();
    fireEvent.click(within(dialog).getAllByRole('button', { name: 'Close' })[0] as HTMLElement);
    expect(await screen.findByRole('link', { name: 'Ana' })).toBeTruthy();
    expect(app.location()).toBe('/o/a/admin/advanced/resources');
  });

  it('says so over the list when a resource was deleted while it was open', async () => {
    renderApp(
      '/o/a/admin/advanced/resources',
      api({ 'PATCH /api/v1/resources/{resource_id}': () => refused(404, 'not_found') }),
    );
    fireEvent.click(await screen.findByRole('link', { name: 'Ana' }));
    fireEvent.change(await screen.findByLabelText('Name'), { target: { value: 'Ana B.' } });
    await save();
    await closedSaying('This resource is gone.');
    expect(screen.queryByRole('link', { name: 'Ana' })).toBeNull();
  });

  it('asks before a person picked or taken away is lost', async () => {
    renderApp('/o/a/admin/advanced/resources', api());
    fireEvent.click(await screen.findByRole('link', { name: 'Ana' }));
    fireEvent.click((await personOnceShown()).getByRole('button', { name: 'Remove' }));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.getByRole('button', { name: 'Keep editing' })).toBeTruthy();
  });

  it('makes the first type from a new resource, and goes on with it', async () => {
    let types: typeof TYPES = [];
    const fake = api({
      'GET /api/v1/resource-types': () => page(types),
      'POST /api/v1/resource-types': (request) => {
        const made = resourceTypeOut({ id: 'rt-new', name: (request.body as { name: string }).name });
        types = [made, resourceTypeOut({ id: 'rt-other', name: 'Another’s' })].reverse();
        return json(made, 201);
      },
      'POST /api/v1/resources': (request) =>
        json(resourceOut({ id: 'r-new', ...(request.body as { name: string; resource_type_id: string }) }), 201),
    });
    const app = renderApp('/o/a/admin/advanced/resources/new', fake);
    expect(await screen.findByText('Create a resource type first.')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Create resource' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'New resource type' }));
    const dialog = within(await opened('New resource type'));
    fireEvent.change(await dialog.findByLabelText('Name'), { target: { value: 'Scooter' } });
    fireEvent.click(dialog.getByRole('button', { name: 'Create resource type' }));
    const form = within(await opened('New resource'));
    expect(((await form.findByLabelText('Type')) as HTMLSelectElement).value).toBe('rt-new');
    expect(document.activeElement).toBe(screen.getByLabelText('Name'));
    expect(app.location()).toBe('/o/a/admin/advanced/resources/new');
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Scooter 1' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create resource' }));
    await closedSaying('Added Scooter 1.', 'Scooter 1');
  });
});
