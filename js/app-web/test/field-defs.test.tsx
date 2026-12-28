/**
 * `FieldDefsEditor`: rows of custom field definitions, their keys made from their
 * labels, the types (core and plugins'), options and settings, moving and removing rows, the server's errors at their
 * controls, and `fieldDefsOf`: an untouched row is sent as the object that was read.
 */
import type { FieldDef } from '@open-scheduler/core';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { Route, Routes } from 'react-router';
import { afterEach, describe, expect, it } from 'vitest';
import { FieldDefsEditor, fieldDefsOf, keyFrom, sameFieldDefs, useFieldTypes } from '../src/admin/field-defs';
import { ApiProblem } from '../src/api/problems';
import { Form } from '../src/ui/form';
import { pluginOut } from './admin';
import { choose, mouse } from './controls';
import { json } from './fake-api';
import { apiFor, renderTree, sessionOut } from './render';

let sent: FieldDef[] | null = null;

function Harness(props: { stored: FieldDef[]; refuse?: ApiProblem; disabled?: boolean; principals?: boolean }) {
  const { types } = useFieldTypes({ principalsAllowed: props.principals });
  return (
    <Form
      submit="Save"
      onSubmit={async (data) => {
        sent = fieldDefsOf(data, 'field_defs', props.stored);
        if (props.refuse) throw props.refuse;
      }}
    >
      <FieldDefsEditor
        name="field_defs"
        legend="Fields"
        defaultValue={props.stored}
        types={types}
        disabled={props.disabled}
      />
    </Form>
  );
}

function show(
  stored: FieldDef[] = [],
  options: { plugins?: unknown[]; refuse?: ApiProblem; disabled?: boolean; principals?: boolean } = {},
) {
  return renderTree(
    '/o/a/x',
    apiFor(sessionOut(), undefined, { 'GET /api/v1/plugins': () => json(options.plugins ?? []) }),
    <Routes>
      <Route
        path="/o/:org/x"
        element={
          <Harness
            stored={stored}
            refuse={options.refuse}
            disabled={options.disabled}
            principals={options.principals}
          />
        }
      />
    </Routes>,
  );
}

function row(n: number) {
  return within(screen.getByRole('group', { name: `Field ${n}` }));
}

function type(element: HTMLElement, text: string) {
  fireEvent.input(element, { target: { value: text } });
  fireEvent.change(element, { target: { value: text } });
}

async function save() {
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(sent).not.toBeNull());
  return sent ?? [];
}

const SERIAL: FieldDef = { key: 'serial', label: 'Serial', type: 'text', required: true, private: false };
const ROOM: FieldDef = {
  key: 'room',
  label: 'Room',
  type: 'select',
  required: false,
  private: true,
  description: 'Where it stands',
  options: [
    { value: 'a', label: 'Room A' },
    { value: 'Lab', label: 'Lab' },
  ],
};
const TICKET: FieldDef = {
  key: 'ticket',
  label: 'Ticket',
  type: 'demo.ticket',
  required: false,
  private: false,
  settings: { project: 'APO' },
};
const GONE: FieldDef = { key: 'kind', label: 'Kind', type: 'gone.kind', settings: {} };

afterEach(() => {
  sent = null;
});

describe('keyFrom', () => {
  it.each([
    ['Serial number', 'serial_number'],
    ['Größe (cm)', 'grosse_cm'],
    ['Ärger über Öl', 'arger_uber_ol'],
    ['2nd shift', 'f_2nd_shift'],
    ['★', ''],
    ['  --Room--  ', 'room'],
  ])('makes %s into “%s”', (label, key) => {
    expect(keyFrom(label)).toBe(key);
  });

  it('cuts a long label’s key to 64 characters, never ending in _', () => {
    expect(keyFrom('a'.repeat(100))).toBe('a'.repeat(64));
    expect(keyFrom(`${'a'.repeat(63)} b`)).toBe('a'.repeat(63));
    expect(keyFrom('x'.repeat(100))).toMatch(/^[a-z][a-z0-9_]{0,63}$/);
  });
});

describe('FieldDefsEditor', () => {
  it('fills a new row’s key from its label until the key is edited', async () => {
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Add a field' }));
    const label = row(1).getByLabelText('Label');
    const key = row(1).getByLabelText('Key') as HTMLInputElement;
    type(label, 'Serial number');
    expect(key.value).toBe('serial_number');
    type(key, 'sn');
    type(label, 'Serial no.');
    expect(key.value).toBe('sn');
    expect(row(1).getByText('What other programs call this field, in the API and in imported files.')).toBeTruthy();
    expect(row(1).queryByText(/Values saved under the old key/)).toBeNull();
  });

  it('folds the description and the key, which few people change, and sends them all the same', async () => {
    show([ROOM]);
    await screen.findByRole('group', { name: 'Field 1' });
    const fold = row(1).getByRole('button', { name: 'Description and key' });
    const folded = document.getElementById(fold.getAttribute('aria-controls') ?? '') as HTMLElement;
    const inIt = () => [...folded.querySelectorAll('input')].map((input) => input.name);
    expect([fold.getAttribute('aria-expanded'), folded.hidden]).toEqual(['false', true]);
    expect(inIt()).toEqual(['field_defs.0.description', 'field_defs.0.key']);
    fireEvent.click(fold);
    expect([fold.getAttribute('aria-expanded'), folded.hidden]).toEqual(['true', false]);
    type(row(1).getByLabelText('Description'), 'Its door');
    fireEvent.click(fold);
    expect(folded.hidden).toBe(true);
    expect(await save()).toEqual([{ ...ROOM, description: 'Its door' }]);
  });

  it('shows the options of a choice list only', async () => {
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Add a field' }));
    expect(row(1).queryByRole('textbox', { name: 'Options' })).toBeNull();
    fireEvent.change(row(1).getByLabelText('Type'), { target: { value: 'select' } });
    expect(row(1).getByRole('textbox', { name: 'Options' })).toBeTruthy();
    expect(row(1).queryByRole('textbox', { name: 'Settings (JSON)' })).toBeNull();
  });

  it('offers the core types by name, then each plugin’s under its name, with settings', async () => {
    show([], { plugins: [pluginOut('demo', { field_types: ['demo.ticket'] })] });
    fireEvent.click(await screen.findByRole('button', { name: 'Add a field' }));
    const select = row(1).getByLabelText('Type') as HTMLSelectElement;
    await waitFor(() => expect(select.querySelector('optgroup[label="demo"]')).not.toBeNull());
    expect([...select.options].map((option) => option.text)).toEqual([
      'Text',
      'Number',
      'Yes or no',
      'Date',
      'Choice list',
      'demo.ticket',
    ]);
    fireEvent.change(select, { target: { value: 'demo.ticket' } });
    expect(row(1).getByRole('textbox', { name: 'Settings (JSON)' })).toBeTruthy();
  });

  it('asks for no settings where a plugin’s type takes none, and sends none that were typed before', async () => {
    const adds = {
      field_types: ['demo.ticket', 'demo.place'],
      field_types_without_settings: ['demo.place'],
      rule_kinds: ['demo.ticket'], // a rule may have a type's name
      rule_kinds_without_settings: ['demo.ticket'],
    };
    show([], { plugins: [pluginOut('demo', adds)] });
    fireEvent.click(await screen.findByRole('button', { name: 'Add a field' }));
    const select = row(1).getByLabelText('Type');
    await waitFor(() => expect(select.querySelector('option[value="demo.place"]')).not.toBeNull());
    type(row(1).getByLabelText('Label'), 'Place');
    fireEvent.change(select, { target: { value: 'demo.ticket' } });
    type(row(1).getByLabelText('Settings (JSON)'), '{"project": "A"}');
    fireEvent.change(select, { target: { value: 'demo.place' } });
    expect(row(1).queryByRole('textbox', { name: 'Settings (JSON)' })).toBeNull();
    expect(await save()).toEqual([
      { key: 'place', label: 'Place', type: 'demo.place', required: false, private: false },
    ]);
  });

  it('asks for settings with a server that doesn’t say which types take none', async () => {
    const {
      field_types_without_settings: _types,
      rule_kinds_without_settings: _kinds,
      ...older
    } = pluginOut('demo', {
      field_types: ['demo.ticket'],
    });
    show([{ key: 'ticket', label: 'Ticket', type: 'demo.ticket', settings: { project: 'A' } }], {
      plugins: [older as ReturnType<typeof pluginOut>],
    });
    await waitFor(() =>
      expect(
        row(1).getByLabelText('Type').querySelector('option[value="demo.ticket"]')?.closest('optgroup'),
      ).not.toBeNull(),
    );
    expect((row(1).getByLabelText('Settings (JSON)') as HTMLTextAreaElement).value).toContain('project');
  });

  it('names the type of a field that points to a resource, which has no settings and isn’t offered to others', async () => {
    show([
      { key: 'manager', label: 'Manager', type: 'resource', resource_type_ids: ['rt-1'] },
      { key: 'note', label: 'Note', type: 'text' },
    ]);
    const chosen = (await screen.findByRole('group', { name: 'Field 1' })).querySelector('select');
    expect(chosen?.selectedOptions[0]?.text).toBe('Resource');
    expect(row(1).queryByRole('textbox', { name: 'Settings (JSON)' })).toBeNull();
    const other = row(2).getByLabelText('Type') as HTMLSelectElement;
    expect([...other.options].map((option) => option.value)).not.toContain('resource');
  });

  it('calls a plugin’s group and its types by the names it brings, a type without one by its own', async () => {
    show([], { plugins: [pluginOut('products', { field_types: ['products.location', 'products.other'] })] });
    fireEvent.click(await screen.findByRole('button', { name: 'Add a field' }));
    const select = row(1).getByLabelText('Type');
    await waitFor(() => expect(select.querySelector('optgroup[label="Products"]')).not.toBeNull());
    const offered = [...select.querySelectorAll<HTMLOptionElement>('optgroup option')];
    expect(offered.map((option) => [option.value, option.text])).toEqual([
      ['products.location', 'Location'],
      ['products.other', 'products.other'],
    ]);
  });

  it('sends what each kind of row holds', async () => {
    show([], { plugins: [pluginOut('demo', { field_types: ['demo.ticket'] })] });
    const add = await screen.findByRole('button', { name: 'Add a field' });
    fireEvent.click(add);
    fireEvent.click(add);
    fireEvent.click(add);
    await waitFor(() => expect(row(3).getByLabelText('Type').querySelector('optgroup[label="demo"]')).not.toBeNull());
    type(row(1).getByLabelText('Label'), 'Serial');
    fireEvent.click(row(1).getByLabelText('Required'));
    type(row(2).getByLabelText('Label'), 'Room');
    fireEvent.click(row(2).getByLabelText('Private'));
    type(row(2).getByLabelText('Description'), ' Where it stands ');
    fireEvent.change(row(2).getByLabelText('Type'), { target: { value: 'select' } });
    type(row(2).getByLabelText('Options'), 'a = Room A\n\n  Lab  \n');
    type(row(3).getByLabelText('Label'), 'Ticket');
    fireEvent.change(row(3).getByLabelText('Type'), { target: { value: 'demo.ticket' } });
    type(row(3).getByLabelText('Settings (JSON)'), '{"project": "APO"}');
    expect(await save()).toEqual([SERIAL, ROOM, TICKET]);
  });

  it('takes a row’s type from its list with a mouse, a saved row’s too, and counts it as touched', async () => {
    mouse();
    show([SERIAL]);
    await screen.findByRole('group', { name: 'Field 1' });
    await choose(row(1).getByLabelText('Type'), 'Date');
    fireEvent.click(screen.getByRole('button', { name: 'Add a field' }));
    type(row(2).getByLabelText('Label'), 'Room');
    await choose(row(2).getByLabelText('Type'), 'Choice list');
    type(row(2).getByLabelText('Options'), 'a = Room A');
    expect(await save()).toEqual([
      { ...SERIAL, type: 'date' },
      {
        key: 'room',
        label: 'Room',
        type: 'select',
        required: false,
        private: false,
        options: [{ value: 'a', label: 'Room A' }],
      },
    ]);
  });

  it('sends rows it was given and nobody touched exactly as they were read', async () => {
    const stored = [SERIAL, ROOM, TICKET];
    show(stored, { plugins: [pluginOut('demo', { field_types: ['demo.ticket'] })] });
    await screen.findByRole('group', { name: 'Field 3' });
    const result = await save();
    expect(result).toEqual(stored);
    for (const [index, def] of result.entries()) expect(def).toBe(stored[index]);
  });

  it('reads a touched row the same as it was given when it holds the same', async () => {
    show([SERIAL, ROOM, TICKET], { plugins: [pluginOut('demo', { field_types: ['demo.ticket'] })] });
    await screen.findByRole('group', { name: 'Field 3' });
    for (const n of [1, 2, 3]) {
      const required = row(n).getByLabelText('Required');
      fireEvent.click(required);
      fireEvent.click(required);
    }
    expect(await save()).toEqual([SERIAL, ROOM, TICKET]);
  });

  it.each([['[1]'], ['not json'], ['null']])('refuses settings %s at their field', async (text) => {
    show([TICKET], { plugins: [pluginOut('demo', { field_types: ['demo.ticket'] })] });
    await screen.findByRole('group', { name: 'Field 1' });
    const settings = row(1).getByLabelText('Settings (JSON)');
    type(settings, text);
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(settings.getAttribute('aria-invalid')).toBe('true'));
    expect(row(1).getByText('Enter the settings as a JSON object, or leave them empty.')).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(settings));
  });

  it('moves and removes rows, keeping what each holds and naming its controls by place', async () => {
    show([SERIAL, ROOM]);
    await screen.findByRole('group', { name: 'Field 2' });
    type(row(1).getByLabelText('Label'), 'Serial no.');
    fireEvent.click(row(2).getByRole('button', { name: 'Move up' }));
    expect((row(1).getByLabelText('Label') as HTMLInputElement).value).toBe('Room');
    expect((row(2).getByLabelText('Label') as HTMLInputElement).value).toBe('Serial no.');
    expect(row(1).getByLabelText('Label').getAttribute('name')).toBe('field_defs.0.label');
    expect(row(2).getByLabelText('Label').getAttribute('name')).toBe('field_defs.1.label');
    fireEvent.click(row(1).getByRole('button', { name: 'Move down' }));
    expect((row(1).getByLabelText('Label') as HTMLInputElement).value).toBe('Serial no.');
    fireEvent.click(row(1).getByRole('button', { name: 'Remove field' }));
    expect(screen.queryByRole('group', { name: 'Field 2' })).toBeNull();
    expect((row(1).getByLabelText('Label') as HTMLInputElement).value).toBe('Room');
    expect(row(1).getByLabelText('Label').getAttribute('name')).toBe('field_defs.0.label');
    const result = await save();
    expect(result).toEqual([ROOM]);
    expect(result[0]).toBe(ROOM);
  });

  it('says what happens to the values of a saved field when its key changes', async () => {
    show([SERIAL]);
    await screen.findByRole('group', { name: 'Field 1' });
    const key = row(1).getByLabelText('Key') as HTMLInputElement;
    expect(document.getElementById(key.getAttribute('aria-describedby') ?? '')?.textContent).toBe(
      'What other programs call this field, in the API and in imported files. ' +
        'Values saved under the old key stay behind when it changes.',
    );
    type(row(1).getByLabelText('Label'), 'Serial number');
    expect(key.value).toBe('serial');
  });

  it('shows the server’s errors at the controls they name', async () => {
    const refuse = new ApiProblem({
      status: 422,
      title: '',
      code: 'validation_failed',
      detail: '',
      params: {},
      errors: [
        { code: 'value.invalid', path: ['body', 'field_defs', 1, 'options'], params: { reason: 'options_required' } },
        { code: 'value.invalid', path: ['body', 'field_defs', 0, 'key'], params: { reason: 'duplicate_key' } },
      ],
    } as ConstructorParameters<typeof ApiProblem>[0]);
    show([SERIAL, ROOM], { refuse });
    await screen.findByRole('group', { name: 'Field 2' });
    const fold = (n: number) => row(n).getByRole('button', { name: 'Description and key' });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    const key = row(1).getByLabelText('Key');
    await waitFor(() => expect(key.getAttribute('aria-invalid')).toBe('true'));
    expect(row(2).getByLabelText('Options').getAttribute('aria-invalid')).toBe('true');
    // Its fold opens for it, so that it can be seen and take the focus; the other row's stays.
    expect([fold(1), fold(2)].map((button) => button.getAttribute('aria-expanded'))).toEqual(['true', 'false']);
    expect(key.closest('[hidden]')).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(key));
  });

  it('keeps a field of a plugin that’s off as it was read while another row changes', async () => {
    show([GONE, SERIAL]);
    await screen.findByRole('group', { name: 'Field 1' });
    const select = row(1).getByLabelText('Type') as HTMLSelectElement;
    expect([select.value, select.selectedOptions[0]?.text]).toEqual(['gone.kind', 'gone.kind']);
    type(row(2).getByLabelText('Label'), 'Serial no.');
    const result = await save();
    expect(result[0]).toBe(GONE);
    expect(result[1]).toEqual({ ...SERIAL, label: 'Serial no.' });
  });
});

describe('unique and resource fields (M10 spec §3.4)', () => {
  const UNIQUE: FieldDef = { ...SERIAL, unique: true };
  const LEAD: FieldDef = {
    key: 'lead',
    label: 'Lead',
    type: 'resource',
    required: false,
    private: false,
    resource_type_ids: ['rt-member'],
  };

  it('keeps a field’s uniqueness and a resource field’s types when the row is edited', async () => {
    show([UNIQUE, LEAD], { principals: true });
    await screen.findByRole('group', { name: 'Field 2' });
    type(row(1).getByLabelText('Label'), 'Serial no.');
    type(row(2).getByLabelText('Label'), 'Team lead');
    expect(await save()).toEqual([
      { ...UNIQUE, label: 'Serial no.' },
      { ...LEAD, label: 'Team lead' },
    ]);
  });

  it('drops them when the row’s type changes to one that can’t hold them', async () => {
    show([LEAD], { principals: true });
    await screen.findByRole('group', { name: 'Field 1' });
    fireEvent.change(row(1).getByLabelText('Type'), { target: { value: 'number' } });
    const [def] = await save();
    expect(def).toEqual({ key: 'lead', label: 'Lead', type: 'number', required: false, private: false });
  });
});

describe('lists of values (M8 spec §2.1, §2.2)', () => {
  it('offers "People and groups" only where it’s allowed (resource types), without settings', async () => {
    show([], { principals: true });
    fireEvent.click(await screen.findByRole('button', { name: 'Add a field' }));
    const select = row(1).getByLabelText('Type') as HTMLSelectElement;
    expect([...select.options].map((option) => option.text)).toContain('People and groups');
    fireEvent.change(select, { target: { value: 'principals' } });
    expect(row(1).queryByRole('textbox', { name: 'Settings (JSON)' })).toBeNull();
    type(row(1).getByLabelText('Label'), 'Qualified');
    expect(await save()).toEqual([
      { key: 'qualified', label: 'Qualified', type: 'principals', required: false, private: false },
    ]);
  });

  it('doesn’t offer it elsewhere (booking types)', async () => {
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Add a field' }));
    const select = row(1).getByLabelText('Type') as HTMLSelectElement;
    expect([...select.options].map((option) => option.text)).not.toContain('People and groups');
    expect([...select.options].map((option) => option.text)).not.toContain('Picture');
  });

  it('offers "Picture" on resource types, without settings (M8 spec §6.1)', async () => {
    show([], { principals: true });
    fireEvent.click(await screen.findByRole('button', { name: 'Add a field' }));
    const select = row(1).getByLabelText('Type') as HTMLSelectElement;
    fireEvent.change(select, { target: { value: 'image' } });
    expect(select.selectedOptions[0]?.text).toBe('Picture');
    expect(row(1).queryByRole('textbox', { name: 'Settings (JSON)' })).toBeNull();
    type(row(1).getByLabelText('Label'), 'Photo');
    expect(await save()).toEqual([{ key: 'photo', label: 'Photo', type: 'image', required: false, private: false }]);
  });

  it('sends "Several values" on a choice list only', async () => {
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Add a field' }));
    expect(row(1).queryByRole('checkbox', { name: 'Several values' })).toBeNull();
    type(row(1).getByLabelText('Label'), 'Skills');
    fireEvent.change(row(1).getByLabelText('Type'), { target: { value: 'select' } });
    type(row(1).getByLabelText('Options'), 'a\nb');
    fireEvent.click(row(1).getByRole('checkbox', { name: 'Several values' }));
    expect(await save()).toEqual([
      {
        key: 'skills',
        label: 'Skills',
        type: 'select',
        required: false,
        private: false,
        multiple: true,
        options: [
          { value: 'a', label: 'a' },
          { value: 'b', label: 'b' },
        ],
      },
    ]);
  });

  it('shows the server’s field.shape_change at "Several values"', async () => {
    const refuse = new ApiProblem({
      status: 422,
      title: '',
      code: 'validation_failed',
      detail: '',
      params: {},
      errors: [{ code: 'field.shape_change', path: ['body', 'field_defs', 0, 'multiple'], params: { key: 'room' } }],
    } as ConstructorParameters<typeof ApiProblem>[0]);
    show([ROOM], { refuse });
    await screen.findByRole('group', { name: 'Field 1' });
    fireEvent.click(row(1).getByRole('checkbox', { name: 'Several values' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    const box = row(1).getByRole('checkbox', { name: 'Several values' });
    await waitFor(() => expect(box.getAttribute('aria-invalid')).toBe('true'));
    expect(row(1).getByText(/“room” has stored values/)).toBeTruthy();
  });

  it('reads a missing "Several values" as one value', () => {
    expect(sameFieldDefs([ROOM], [{ ...ROOM, multiple: false }])).toBe(true);
    expect(sameFieldDefs([ROOM], [{ ...ROOM, multiple: true }])).toBe(false);
  });
});

describe('a disabled editor', () => {
  it('turns off every control and "Add a field", but what opens a fold', async () => {
    show([SERIAL, ROOM], { disabled: true });
    await screen.findByRole('group', { name: 'Field 2' });
    const fold = row(2).getByRole('button', { name: 'Description and key' });
    fireEvent.click(fold);
    expect(fold.getAttribute('aria-expanded')).toBe('true');
    const controls = [
      ...screen
        .getByRole('group', { name: 'Fields' })
        .querySelectorAll('input, select, textarea, button:not([aria-expanded])'),
    ].filter((element) => !(element instanceof HTMLInputElement && element.type === 'hidden'));
    expect(controls.length).toBeGreaterThan(10);
    for (const control of controls) expect((control as HTMLInputElement).disabled).toBe(true);
  });
});
