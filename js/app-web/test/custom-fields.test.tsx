/**
 * `CustomFields`: a resource's or a template's custom field values with the booking
 * form's editors (`@open-scheduler/elements/fields`): core types, plugins' editors, the JSON fallback, read-only fields
 * of a plugin that's off, labelled, with their errors, and rebuilt when the definitions change.
 */
import { createRegistry, type FieldDef, type FieldEditorContribution, type Registry } from '@open-scheduler/core';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { useRef, useState } from 'react';
import { Route, Routes } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CustomFields, type CustomFieldsHandle } from '../src/admin/custom-fields';
import { formProblem } from '../src/admin/refusal';
import { Form } from '../src/ui/form';
import { pluginOut } from './admin';
import { json } from './fake-api';
import { apiFor, renderTree, sessionOut } from './render';

const DEFS: FieldDef[] = [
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
];

let handle: CustomFieldsHandle | null = null;

function Harness(props: { defs: FieldDef[]; next?: FieldDef[]; values?: Record<string, unknown>; refuse?: boolean }) {
  const ref = useRef<CustomFieldsHandle>(null);
  const [defs, setDefs] = useState(props.defs);
  handle = null;
  return (
    <Form
      submit="Save"
      onSubmit={async () => {
        if (props.refuse) throw formProblem([{ path: ['fields', 'size'], code: 'field.required' }]);
      }}
      actions={
        props.next && (
          <button type="button" onClick={() => setDefs(props.next ?? [])}>
            Switch
          </button>
        )
      }
    >
      <CustomFields
        defs={defs}
        values={props.values ?? {}}
        name="fields"
        handle={(value: CustomFieldsHandle | null) => {
          ref.current = value;
          handle = value;
        }}
      />
    </Form>
  );
}

function show(
  props: Parameters<typeof Harness>[0],
  plugins: unknown[] = [],
  registry: Registry = createRegistry(),
  routes: Parameters<typeof apiFor>[2] = {},
) {
  return renderTree(
    '/o/a/x',
    apiFor(sessionOut(), undefined, { 'GET /api/v1/plugins': () => json(plugins), ...routes }),
    <Routes>
      <Route path="/o/:org/x" element={<Harness {...props} />} />
    </Routes>,
    { plugins: { registry } },
  );
}

function ticketEditor(create: FieldEditorContribution['create']): FieldEditorContribution {
  return { id: 'ticket', plugin: 'demo', type: 'demo.ticket', create };
}

afterEach(() => {
  handle = null;
  vi.restoreAllMocks();
});

describe('CustomFields', () => {
  it('gives each definition its labelled editor and reads every value back', async () => {
    const values = { serial: 'S-1', size: 3, portable: true, bought: '2026-01-02', room: 'b' };
    show({ defs: DEFS, values });
    expect(((await screen.findByLabelText('Serial')) as HTMLInputElement).value).toBe('S-1');
    for (const label of ['Size', 'Portable', 'Bought', 'Room']) expect(screen.getByLabelText(label)).toBeTruthy();
    expect(handle?.read()).toEqual(values);
  });

  it('takes a multiple value stored in another order as the same, unchanged and not unfit', async () => {
    const tags: FieldDef = {
      key: 'tags',
      label: 'Tags',
      type: 'select',
      multiple: true,
      options: [
        { value: 'a', label: 'A' },
        { value: 'b', label: 'B' },
      ],
    };
    show({ defs: [tags], values: { tags: ['b', 'a'] } });
    await screen.findByText('Tags');
    expect(screen.queryByText(/isn’t one this field offers any more/)).toBeNull();
    expect(handle?.changed()).toBe(false);
  });

  it('counts nothing as changed until an editor changes, an unset boolean being false', async () => {
    show({ defs: DEFS, values: { serial: 'S-1' } });
    const serial = (await screen.findByLabelText('Serial')) as HTMLInputElement;
    expect(handle?.changed()).toBe(false);
    serial.value = 'S-2';
    fireEvent.input(serial);
    expect(handle?.changed()).toBe(true);
    expect(handle?.read().serial).toBe('S-2');
  });

  describe('a required yes or no', () => {
    const asked: FieldDef = { key: 'size', label: 'Insured', type: 'boolean', required: true };
    const answers = async () => {
      const group = await screen.findByRole('radiogroup', { name: 'Insured' });
      return ['Yes', 'No'].map((name) => within(group).getByRole('radio', { name }) as HTMLInputElement);
    };

    it('has no answer until one is picked, and No is one', async () => {
      show({ defs: [asked] });
      const [yes, no] = (await answers()) as [HTMLInputElement, HTMLInputElement];
      expect([yes.checked, no.checked, handle?.read(), handle?.changed()]).toEqual([false, false, {}, false]);
      fireEvent.click(no);
      expect([handle?.read(), handle?.changed()]).toEqual([{ size: false }, true]);
    });

    it('shows a stored answer as picked', async () => {
      show({ defs: [asked], values: { size: false } });
      const [yes, no] = (await answers()) as [HTMLInputElement, HTMLInputElement];
      expect([yes.checked, no.checked, handle?.changed()]).toEqual([false, true, false]);
    });

    it('gets the focus when the server says it’s required', async () => {
      show({ defs: [asked], refuse: true });
      const [yes] = (await answers()) as [HTMLInputElement, HTMLInputElement];
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));
      expect(await screen.findByText('“size” is required.')).toBeTruthy();
      await waitFor(() => expect(document.activeElement).toBe(yes));
      expect(screen.getByRole('radiogroup').getAttribute('aria-invalid')).toBe('true');
    });

    it('isn’t answered by the untouched checkbox of another type’s field of its key', async () => {
      const ticked: FieldDef = { key: 'size', label: 'Insured?', type: 'boolean' };
      show({ defs: [ticked], next: [asked] });
      expect((await screen.findByLabelText('Insured?')) as HTMLInputElement).toHaveProperty('type', 'checkbox');
      fireEvent.click(screen.getByRole('button', { name: 'Switch' }));
      const [yes, no] = (await answers()) as [HTMLInputElement, HTMLInputElement];
      expect([yes.checked, no.checked, handle?.read(), handle?.changed()]).toEqual([false, false, {}, false]);
    });
  });

  it('uses a plugin’s editor for its type', async () => {
    const element = document.createElement('input');
    const registry = createRegistry();
    registry.add(
      'fieldEditors',
      ticketEditor(() => ({ element, value: 'APO-7', focus: () => element.focus(), onChange: () => undefined })),
    );
    show(
      { defs: [{ key: 'ticket', label: 'Ticket', type: 'demo.ticket' }] },
      [pluginOut('demo', { field_types: ['demo.ticket'] })],
      registry,
    );
    expect(await screen.findByLabelText('Ticket')).toBe(element);
    expect(handle?.read()).toEqual({ ticket: 'APO-7' });
  });

  it('shows a plugin type without an editor as JSON, and says so', async () => {
    show({ defs: [{ key: 'ticket', label: 'Ticket', type: 'demo.ticket' }], values: { ticket: { id: 7 } } }, [
      pluginOut('demo', { field_types: ['demo.ticket'] }),
    ]);
    expect(await screen.findByText('This field’s editor isn’t installed, so its value shows as JSON.')).toBeTruthy();
    expect(handle?.read()).toEqual({ ticket: { id: 7 } });
  });

  it('keeps a field of a plugin that’s off read-only, with its value unchanged', async () => {
    show({ defs: [{ key: 'kind', label: 'Kind', type: 'gone.kind' }], values: { kind: { a: 1 } } });
    const editor = (await screen.findByLabelText('Kind')) as HTMLInputElement;
    expect(editor.disabled).toBe(true);
    expect(screen.getByText('The plugin of this field is off, so it can’t be changed.')).toBeTruthy();
    expect(handle?.read()).toEqual({ kind: { a: 1 } });
    expect(handle?.changed()).toBe(false);
  });

  it('reads the stored values of its definitions, unchanged, until its editors are there', async () => {
    renderTree(
      '/o/a/x',
      apiFor(sessionOut(), undefined, { 'GET /api/v1/plugins': () => new Promise<Response>(() => undefined) }),
      <Routes>
        <Route path="/o/:org/x" element={<Harness defs={DEFS} values={{ serial: 'S-1', bought: null, gone: 1 }} />} />
      </Routes>,
    );
    await screen.findByRole('button', { name: 'Save' });
    expect(screen.queryByLabelText('Serial')).toBeNull();
    expect(handle?.read()).toEqual({ serial: 'S-1' });
    expect(handle?.changed()).toBe(false);
  });

  it('builds nothing before the server’s plugins are read', async () => {
    // Loading reads the plugins twice in turn (their UI modules, then the server's): both wait until `released`.
    let released = false;
    const waiting: ((response: Response) => void)[] = [];
    renderTree(
      '/o/a/x',
      apiFor(sessionOut(), undefined, {
        'GET /api/v1/plugins': () => (released ? json([]) : new Promise<Response>((resolve) => waiting.push(resolve))),
      }),
      <Routes>
        <Route path="/o/:org/x" element={<Harness defs={DEFS} />} />
      </Routes>,
    );
    await screen.findByRole('button', { name: 'Save' });
    expect(screen.queryByLabelText('Serial')).toBeNull();
    await act(async () => {
      released = true;
      for (const resolve of waiting) resolve(json([]));
    });
    expect(await screen.findByLabelText('Serial')).toBeTruthy();
  });

  it('shows the server’s error at its field, marks the editor and focuses it', async () => {
    show({ defs: DEFS, refuse: true });
    const size = await screen.findByLabelText('Size');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(size.getAttribute('aria-invalid')).toBe('true'));
    const described = size.getAttribute('aria-describedby') ?? '';
    expect(described.split(' ').some((id) => (document.getElementById(id)?.textContent ?? '') !== '')).toBe(true);
    await waitFor(() => expect(document.activeElement).toBe(size));
  });

  it('destroys its editors when it goes away', async () => {
    const destroy = vi.fn();
    const registry = createRegistry();
    registry.add(
      'fieldEditors',
      ticketEditor(() => ({
        element: document.createElement('input'),
        value: 'T',
        focus: () => undefined,
        onChange: () => undefined,
        destroy,
      })),
    );
    const { unmount } = show(
      { defs: [{ key: 'ticket', label: 'Ticket', type: 'demo.ticket' }] },
      [pluginOut('demo', { field_types: ['demo.ticket'] })],
      registry,
    );
    await screen.findByLabelText('Ticket');
    unmount();
    expect(destroy).toHaveBeenCalledTimes(1);
  });

  it('builds again when the definitions change, keeping the values of keys both have', async () => {
    const destroy = vi.fn();
    const registry = createRegistry();
    registry.add(
      'fieldEditors',
      ticketEditor(() => {
        const element = document.createElement('input');
        return { element, value: 'T', focus: () => undefined, onChange: () => undefined, destroy };
      }),
    );
    const next: FieldDef[] = [
      { key: 'serial', label: 'Serial', type: 'text' },
      { key: 'colour', label: 'Colour', type: 'text' },
    ];
    show(
      { defs: [...DEFS, { key: 'ticket', label: 'Ticket', type: 'demo.ticket' }], next },
      [pluginOut('demo', { field_types: ['demo.ticket'] })],
      registry,
    );
    const serial = (await screen.findByLabelText('Serial')) as HTMLInputElement;
    serial.value = 'X';
    fireEvent.input(serial);
    fireEvent.click(screen.getByRole('button', { name: 'Switch' }));
    await screen.findByLabelText('Colour');
    expect(destroy).toHaveBeenCalledTimes(1);
    expect((screen.getByLabelText('Serial') as HTMLInputElement).value).toBe('X');
    expect(screen.queryByLabelText('Size')).toBeNull();
    expect(handle?.read()).toEqual({ serial: 'X' });
  });
});

describe('people and groups (M8 spec §2.1)', () => {
  const PEOPLE = [
    { kind: 'user', id: 'u-ann', name: 'Ann' },
    { kind: 'user', id: 'u-bob', name: 'Bob' },
  ];
  const routes = {
    'GET /api/v1/principals': (request: { query: URLSearchParams }) => {
      const named = request.query.getAll('principal');
      if (named.length > 0) return json(PEOPLE.filter((p) => named.includes(`${p.kind}:${p.id}`)));
      const query = (request.query.get('query') ?? '').toLowerCase();
      return json(PEOPLE.filter((p) => p.name.toLowerCase().startsWith(query)));
    },
  };

  it('names the stored people and finds more through the library’s search', async () => {
    const defs: FieldDef[] = [{ key: 'qualified', label: 'Qualified', type: 'principals' }];
    show({ defs, values: { qualified: [{ kind: 'user', id: 'u-ann' }] } }, [], createRegistry(), routes);
    await screen.findByText('Ann');
    const search = document.querySelector<HTMLInputElement>('.osf-principals-search');
    expect(search).not.toBeNull();
    fireEvent.input(search as HTMLInputElement, { target: { value: 'bo' } });
    fireEvent.click(await screen.findByRole('button', { name: 'Bob' }, { timeout: 2000 }));
    expect(handle?.read()).toEqual({
      qualified: [
        { kind: 'user', id: 'u-ann' },
        { kind: 'user', id: 'u-bob' },
      ],
    });
    expect(handle?.changed()).toBe(true);
  });
});
