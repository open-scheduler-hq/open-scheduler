/** The admin screens' shared pieces. */
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Checkboxes, checked } from '../src/admin/checkboxes';
import { EntryActions } from '../src/admin/entry-actions';
import { AdminList, CutNotice, RowActions, RowRefusal } from '../src/admin/list';
import { PersonPicker } from '../src/admin/person-picker';
import { ApiProblem } from '../src/api/problems';
import type { PersonOut } from '../src/api/types';
import { usePaged } from '../src/api/use-paged';
import { ConfirmButton } from '../src/ui/confirm-button';
import { Field, FieldGroup } from '../src/ui/field';
import { Form } from '../src/ui/form';
import { ShownOnce } from '../src/ui/shown-once';
import { json, problem } from './fake-api';
import { described, renderPart } from './part';
import { apiFor, renderTree, sessionOut } from './render';

interface Row {
  id: string;
  name: string;
  email: string;
}

const rows: Row[] = [
  { id: '1', name: 'Alice', email: 'alice@x.example' },
  { id: '2', name: 'Bob', email: 'bob@x.example' },
];

function api(routes: Parameters<typeof apiFor>[2] = {}) {
  return apiFor(sessionOut(), undefined, routes);
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('CutNotice', () => {
  it('says that some don’t show, but not beside a list that can’t be read', () => {
    const { again } = renderPart(<CutNotice cut problem={null} />);
    expect(screen.getByText(/too many to list here/)).toBeTruthy();
    again(<CutNotice cut problem={problem(403, 'organization.not_member')} />);
    expect(screen.queryByText(/too many to list here/)).toBeNull();
    again(<CutNotice cut={undefined} problem={null} />);
    expect(screen.queryByText(/too many to list here/)).toBeNull();
  });
});

describe('AdminList', () => {
  it('is a table with a caption and column headers, each cell carrying its column for the narrow layout', async () => {
    renderTree(
      '/',
      api(),
      <AdminList
        caption="People"
        empty="Nobody yet."
        rows={rows}
        rowKey={(row) => row.id}
        columns={[
          { key: 'name', label: 'Name', cell: (row) => row.name },
          { key: 'email', label: 'Email', cell: (row) => row.email },
        ]}
        actions={(row) => (
          <button type="button" className="button">
            Edit {row.name}
          </button>
        )}
      />,
    );
    const table = await screen.findByRole('table', { name: 'People' });
    expect(
      within(table)
        .getAllByRole('columnheader')
        .map((cell) => cell.textContent),
    ).toEqual(['Name', 'Email', 'Actions']);
    const cells = within(table).getAllByRole('cell');
    expect(cells.map((cell) => cell.getAttribute('data-label'))).toEqual([
      'Name',
      'Email',
      'Actions',
      'Name',
      'Email',
      'Actions',
    ]);
    expect(within(table).getByRole('button', { name: 'Edit Bob' })).toBeTruthy();
  });

  it('keeps the room a column asks for, for words that belong beside each other', () => {
    const columns = [
      { key: 'name', label: 'Name', cell: (row: { id: string }) => row.id },
      { key: 'role', label: 'Role', room: '14rem', cell: () => 'Approver in Team' },
    ];
    renderPart(
      <AdminList caption="People" columns={columns} rows={[{ id: 'Bob' }]} rowKey={(row) => row.id} empty="-" />,
    );
    expect(getComputedStyle(screen.getByText('Approver in Team')).minWidth).toBe('224px');
  });

  it('says when it is empty', async () => {
    renderTree('/', api(), <AdminList caption="People" empty="Nobody yet." rows={[]} rowKey={() => ''} columns={[]} />);
    expect(await screen.findByText('Nobody yet.')).toBeTruthy();
    expect(screen.queryByRole('table')).toBeNull();
  });
});

describe('RowActions', () => {
  it('leaves two actions as they are and folds three into a menu', async () => {
    const third = vi.fn();
    const first = renderTree(
      '/',
      api(),
      <RowActions name="Bob">
        <button type="button">One</button>
        <button type="button">Two</button>
      </RowActions>,
    );
    expect(await screen.findByRole('button', { name: 'One' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Actions for Bob' })).toBeNull();
    first.unmount();
    renderTree(
      '/',
      api(),
      <RowActions name="Bob">
        <button type="button">One</button>
        <button type="button" disabled>
          Two
        </button>
        <button type="button" onClick={() => third()}>
          Three
        </button>
      </RowActions>,
    );
    const toggle = await screen.findByRole('button', { name: 'Actions for Bob' });
    expect(screen.queryByRole('menuitem', { name: 'Three' })).toBeNull();
    const user = userEvent.setup();
    await user.click(toggle);
    const menu = await screen.findByRole('menu', { name: 'Actions for Bob' });
    expect(
      within(menu)
        .getAllByRole('menuitem')
        .map((item) => [item.textContent, item.getAttribute('aria-disabled')]),
    ).toEqual([
      ['One', null],
      ['Two', 'true'],
      ['Three', null],
    ]);
    await user.click(within(menu).getByRole('menuitem', { name: 'Three' }));
    expect(third).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
    expect(document.activeElement).toBe(toggle);
  });

  it('asks in the menu, by keys alone: it stays open for the answer, and for another choice when it was no', async () => {
    const remove = vi.fn();
    renderTree(
      '/',
      api(),
      <RowActions name="Bob">
        <button type="button">One</button>
        <button type="button">Two</button>
        <ConfirmButton label="Delete" confirm="Yes, delete it" question="His bookings go too." onConfirm={remove} />
      </RowActions>,
    );
    const toggle = await screen.findByRole('button', { name: 'Actions for Bob' });
    const user = userEvent.setup();
    toggle.focus();
    await user.keyboard('{Enter}');
    await screen.findByRole('menu');
    await user.keyboard('{End}{Enter}');
    const yes = await screen.findByRole('menuitem', { name: 'Yes, delete it' });
    expect(document.activeElement).toBe(yes);
    expect(described(yes)).toBe('His bookings go too.');
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    await user.keyboard('{ArrowDown}{Enter}');
    expect(remove).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(screen.getByRole('menuitem', { name: 'Delete' }));
    await user.keyboard('{Enter}');
    await screen.findByRole('menuitem', { name: 'Yes, delete it' });
    await user.keyboard('{Enter}');
    expect(remove).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
    expect(document.activeElement).toBe(toggle);
  });

  it('names the answer that changes nothing where there is nothing to keep, in the menu as beside the button', async () => {
    const give = <ConfirmButton label="Give" confirm="Yes, give it" no="No" onConfirm={() => undefined} />;
    renderTree(
      '/',
      api(),
      <>
        {give}
        <RowActions name="Bob" menu>
          {give}
        </RowActions>
      </>,
    );
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Give' }));
    expect(screen.queryByRole('button', { name: 'Keep it' })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'No' }));
    // One action alone is an entry of a menu too, where the list's other rows have more.
    await user.click(screen.getByRole('button', { name: 'Actions for Bob' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Give' }));
    expect(screen.queryByRole('menuitem', { name: 'Keep it' })).toBeNull();
    await user.click(screen.getByRole('menuitem', { name: 'No' }));
    expect(document.activeElement).toBe(screen.getByRole('menuitem', { name: 'Give' }));
  });
});

describe('RowRefusal', () => {
  it('comes into view, and to where it stays clear of the bars: a row may stand at the window’s foot', async () => {
    const shown = vi.spyOn(Element.prototype, 'scrollIntoView');
    renderPart(<RowRefusal>Not this one.</RowRefusal>);
    const refusal = await screen.findByRole('alert');
    expect(shown.mock.instances).toEqual([refusal]);
    expect(shown.mock.calls).toEqual([[{ block: 'nearest' }]]);
    // The frame gives the margins to what has an id.
    expect(refusal.id).not.toBe('');
    shown.mockRestore();
  });
});

describe('EntryActions', () => {
  const actions = (
    <EntryActions name="Lab">
      <button type="button">One</button>
      <span data-testid="slot" />
    </EntryActions>
  );
  const open = () => screen.getByRole('button', { name: 'Actions for Lab' }).getAttribute('aria-expanded');

  it('stays open when what was clicked in it is replaced during the click, as a question replaces its button', async () => {
    // A browser commits React's change before the click reaches the document, so the clicked button is gone from
    // the page by then; a listener on the button stands in for that commit here.
    renderTree('/', api(), actions);
    fireEvent.click(await screen.findByRole('button', { name: 'Actions for Lab' }));
    const replaced = document.createElement('button');
    replaced.textContent = 'Delete';
    replaced.addEventListener('click', () => replaced.replaceWith(document.createElement('span')));
    screen.getByTestId('slot').append(replaced);
    fireEvent.click(replaced);
    expect(open()).toBe('true');
    fireEvent.click(document.body);
    expect(open()).toBe('false');
  });

  it('are buttons that Tab goes through; Escape closes them and gives the focus back', async () => {
    renderTree('/', api(), actions);
    const button = await screen.findByRole('button', { name: 'Actions for Lab' });
    expect(screen.queryByRole('button', { name: 'One' })).toBeNull();
    const user = userEvent.setup();
    button.focus();
    await user.keyboard('{Enter}');
    await user.tab();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'One' }));
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('button', { name: 'One' })).toBeNull();
    expect(document.activeElement).toBe(button);
  });
});

describe('Checkboxes', () => {
  it('round-trips through checked(), and a disabled option is neither changeable nor sent', async () => {
    let sent: string[] | null = null;
    renderTree(
      '/',
      api(),
      <Form
        submit="Save"
        onSubmit={async (data) => {
          sent = checked(data, 'groups');
        }}
      >
        <Checkboxes
          name="groups"
          legend="Groups"
          defaultValues={['g-1', 'g-3']}
          options={[
            { value: 'g-1', label: 'Crew' },
            { value: 'g-2', label: 'Lab' },
            { value: 'g-3', label: 'Synced', disabled: true, hint: 'From Test ID' },
          ]}
        />
      </Form>,
    );
    const group = await screen.findByRole('group', { name: 'Groups' });
    const synced = within(group).getByRole('checkbox', { name: /Synced/ }) as HTMLInputElement;
    expect(synced.disabled).toBe(true);
    expect(synced.checked).toBe(true);
    fireEvent.click(within(group).getByRole('checkbox', { name: 'Lab' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(sent).toEqual(['g-1', 'g-2']));
  });

  it("shows its field's error, tied to the group", async () => {
    renderTree(
      '/',
      api(),
      <Form
        submit="Save"
        onSubmit={async () => {
          throw new ApiProblem(
            problem(422, 'validation_failed', {
              errors: [{ code: 'group.not_found', path: ['body', 'groups', 1], params: {} }],
            }),
          );
        }}
      >
        <Checkboxes name="groups" legend="Groups" defaultValues={[]} options={[{ value: 'g-1', label: 'Crew' }]} />
      </Form>,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Save' }));
    const group = await screen.findByRole('group', { name: 'Groups' });
    await waitFor(() => expect(group.getAttribute('aria-describedby')).toBeTruthy());
    const error = document.getElementById(group.getAttribute('aria-describedby') ?? '');
    expect(error?.textContent).toBeTruthy();
    expect(group.getAttribute('aria-invalid')).toBe('true');
    await waitFor(() => expect(document.activeElement).toBe(group));
  });
});

describe("Form's field errors", () => {
  it('puts an indexed path at the field it is about, and anything about no shown field in the summary', async () => {
    renderTree(
      '/',
      api(),
      <Form
        submit="Save"
        onSubmit={async () => {
          throw new ApiProblem(
            problem(422, 'validation_failed', {
              errors: [
                { code: 'domain.invalid', path: ['body', 'auto_join_domains', 1], params: {} },
                { code: 'value.invalid', path: ['invitation_days'], params: {} },
                { code: 'reference.not_found', path: ['body', 'roles', 0, 'role_id'], params: {} },
                { code: 'value.invalid', path: [], params: {} },
                { code: 'field.required', path: ['other'], params: {} },
              ],
            }),
          );
        }}
      >
        <Field name="auto_join_domains" label="Domains" />
        <Field name="invitation_days" label="Days" />
        <FieldGroup name="roles" legend="Roles">
          {null}
        </FieldGroup>
      </Form>,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Save' }));
    const domains = await screen.findByLabelText('Domains');
    await waitFor(() => expect(domains.getAttribute('aria-invalid')).toBe('true'));
    expect(screen.getByLabelText('Days').getAttribute('aria-invalid')).toBe('true');
    const summary = screen.getByRole('alert');
    expect(summary.querySelectorAll('p')).toHaveLength(2);
    expect(document.querySelector('[data-field="roles"] .field-error')?.textContent).toBeTruthy();
  });
});

describe('PersonPicker', () => {
  function pickerApi(seen: string[]) {
    return api({
      'GET /api/app/v1/organization/people': (request) => {
        seen.push(request.query.get('q') ?? '');
        return json({
          items: [
            { id: 'u-bob', display_name: 'Bob' },
            { id: 'u-bea', display_name: 'Bea' },
            { id: 'u-alice', display_name: 'Alice' },
          ],
          next_cursor: null,
        });
      },
    });
  }

  it('searches once typing stops, lists the answers but those left out, and picks by click', async () => {
    const seen: string[] = [];
    const picked: PersonOut[] = [];
    renderTree(
      '/',
      pickerApi(seen),
      <PersonPicker label="Add a member" exclude={new Set(['u-alice'])} onPick={(person) => picked.push(person)} />,
    );
    const box = await screen.findByRole('combobox', { name: 'Add a member' });
    fireEvent.change(box, { target: { value: 'b' } });
    fireEvent.change(box, { target: { value: 'be' } });
    const list = await screen.findByRole('listbox');
    expect(seen).toEqual(['be']);
    expect(
      within(list)
        .getAllByRole('option')
        .map((option) => option.textContent),
    ).toEqual(['Bob', 'Bea']);
    fireEvent.click(within(list).getByRole('option', { name: 'Bea' }));
    expect(picked).toEqual([{ id: 'u-bea', display_name: 'Bea' }]);
    expect(screen.queryByRole('listbox')).toBeNull();
  });

  it('picks by keyboard without sending the form it is in, and closes on Escape', async () => {
    const seen: string[] = [];
    const picked: string[] = [];
    const submitted = vi.fn(async () => undefined);
    renderTree(
      '/',
      pickerApi(seen),
      <Form submit="Save" onSubmit={submitted}>
        <PersonPicker label="Add a member" onPick={(person) => picked.push(person.id)} />
      </Form>,
    );
    const box = await screen.findByRole('combobox', { name: 'Add a member' });
    fireEvent.change(box, { target: { value: 'b' } });
    await screen.findByRole('listbox');
    fireEvent.keyDown(box, { key: 'ArrowDown' });
    fireEvent.keyDown(box, { key: 'ArrowDown' });
    const active = box.getAttribute('aria-activedescendant');
    expect(document.getElementById(active ?? '')?.textContent).toBe('Bea');
    fireEvent.keyDown(box, { key: 'Enter' });
    expect(picked).toEqual(['u-bea']);
    expect(submitted).not.toHaveBeenCalled();
    fireEvent.change(box, { target: { value: 'a' } });
    await screen.findByRole('listbox');
    fireEvent.keyDown(box, { key: 'Escape' });
    expect(screen.queryByRole('listbox')).toBeNull();
  });

  it('finds by name and, where the search knows it, by email, with keys alone', async () => {
    const people = [
      { id: 'u-ana', display_name: 'Ana', email: 'a.silva@x.example' },
      { id: 'u-ben', display_name: 'Ben', email: 'ben@x.example' },
    ];
    const search = async (query: string) => ({
      people: people
        .filter((one) => one.display_name.toLowerCase().includes(query) || one.email.includes(query))
        .map(({ id, display_name }) => ({ id, display_name })),
      more: false,
    });
    const picked: string[] = [];
    renderTree(
      '/',
      api(),
      <PersonPicker label="Owner" search={search} onPick={(person) => picked.push(person.display_name)} />,
    );
    const box = await screen.findByRole('combobox', { name: 'Owner' });
    const user = userEvent.setup();
    await user.tab();
    expect(document.activeElement).toBe(box);
    await user.keyboard('be');
    await screen.findByRole('option', { name: 'Ben' });
    await user.keyboard('{ArrowDown}{Enter}');
    expect(picked).toEqual(['Ben']);
    expect((box as HTMLInputElement).value).toBe('');
    // Her name holds nothing of what is typed: the search found her by her email, and the picker leaves that to it.
    await user.keyboard('silva');
    await screen.findByRole('option', { name: 'Ana' });
    await user.keyboard('{ArrowDown}{Enter}');
    expect(picked).toEqual(['Ben', 'Ana']);
    expect(document.activeElement).toBe(box);
  });

  it('asks for more of the name when everyone on the page found is left out and more may exist', async () => {
    const people = Array.from({ length: 20 }, (_, index) => ({ id: `u-${index}`, display_name: `Ben ${index}` }));
    renderTree(
      '/',
      api({ 'GET /api/app/v1/organization/people': () => json({ items: people, next_cursor: 'next' }) }),
      <PersonPicker
        label="Add a member"
        exclude={new Set(people.map((person) => person.id))}
        onPick={() => undefined}
      />,
    );
    fireEvent.change(await screen.findByRole('combobox', { name: 'Add a member' }), { target: { value: 'ben' } });
    expect(await screen.findByText(/Type more of the name/)).toBeTruthy();
    expect(screen.queryByText('No one found.')).toBeNull();
  });

  it('closes its list when the focus leaves it', async () => {
    renderTree(
      '/',
      pickerApi([]),
      <>
        <PersonPicker label="Add a member" onPick={() => undefined} />
        <button type="button">Elsewhere</button>
      </>,
    );
    const box = await screen.findByRole('combobox', { name: 'Add a member' });
    box.focus();
    fireEvent.change(box, { target: { value: 'b' } });
    await screen.findByRole('listbox');
    fireEvent.blur(box, { relatedTarget: screen.getByRole('button', { name: 'Elsewhere' }) });
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(box.getAttribute('aria-expanded')).toBe('false');
  });

  it('stays closed when the answer comes after the focus has left, and opens on an arrow key back in it', async () => {
    const seen: string[] = [];
    renderTree(
      '/',
      pickerApi(seen),
      <>
        <PersonPicker label="Add a member" onPick={() => undefined} />
        <button type="button">Elsewhere</button>
      </>,
    );
    const box = await screen.findByRole('combobox', { name: 'Add a member' });
    box.focus();
    fireEvent.change(box, { target: { value: 'b' } });
    screen.getByRole('button', { name: 'Elsewhere' }).focus(); // before the typing has stopped for long enough
    await waitFor(() => expect(seen).toEqual(['b']));
    await act(async () => new Promise((resolve) => setTimeout(resolve, 20)));
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(box.getAttribute('aria-expanded')).toBe('false');
    box.focus();
    fireEvent.keyDown(box, { key: 'ArrowDown' });
    expect(screen.getByRole('listbox')).toBeTruthy();
  });

  it('keeps the focus, and so the list, on a press on the list itself: its scrollbar or its edge', async () => {
    renderTree('/', pickerApi([]), <PersonPicker label="Add a member" onPick={() => undefined} />);
    const box = await screen.findByRole('combobox', { name: 'Add a member' });
    fireEvent.change(box, { target: { value: 'b' } });
    // false: the press's default, which takes the focus from the input, is prevented.
    expect(fireEvent.mouseDown(await screen.findByRole('listbox'))).toBe(false);
    expect(fireEvent.mouseDown(screen.getByRole('option', { name: 'Bea' }))).toBe(false);
  });

  it('asks for more of the name whenever more people match than it lists, while it lists them', async () => {
    renderTree(
      '/',
      api({
        'GET /api/app/v1/organization/people': (request) =>
          json({
            items: [{ id: 'u-ben', display_name: 'Ben' }],
            next_cursor: request.query.get('q') === 'b' ? 'next' : null,
          }),
      }),
      <PersonPicker label="Add a member" onPick={() => undefined} />,
    );
    const box = await screen.findByRole('combobox', { name: 'Add a member' });
    fireEvent.change(box, { target: { value: 'b' } });
    await screen.findByRole('option', { name: 'Ben' });
    expect(screen.getByRole('status').textContent).toBe('More people match. Type more of the name.');
    fireEvent.keyDown(box, { key: 'Escape' });
    expect(screen.getByRole('status').textContent).toBe('');
    fireEvent.change(box, { target: { value: 'ben' } });
    await screen.findByRole('option', { name: 'Ben' });
    expect(screen.getByRole('status').textContent).toBe('');
  });

  it('asks for more of the name with a search of its own too, also when none of its page can be offered', async () => {
    const search = async (query: string) => ({
      people: query === 'b' ? [{ id: 'u-ben', display_name: 'Ben' }] : [],
      more: true,
    });
    renderTree('/', api(), <PersonPicker label="Owner" search={search} onPick={() => undefined} />);
    const box = await screen.findByRole('combobox', { name: 'Owner' });
    fireEvent.change(box, { target: { value: 'b' } });
    await screen.findByRole('option', { name: 'Ben' });
    expect(screen.getByRole('status').textContent).toBe('More people match. Type more of the name.');
    fireEvent.change(box, { target: { value: 'be' } });
    await waitFor(() => expect(screen.queryByRole('option')).toBeNull());
    expect(screen.getByRole('status').textContent).toBe('More people match. Type more of the name.');
  });

  it('says when nobody is found', async () => {
    renderTree(
      '/',
      api({ 'GET /api/app/v1/organization/people': () => json({ items: [], next_cursor: null }) }),
      <PersonPicker label="Add a member" onPick={() => undefined} />,
    );
    fireEvent.change(await screen.findByRole('combobox', { name: 'Add a member' }), { target: { value: 'zed' } });
    expect(await screen.findByText('No one found.')).toBeTruthy();
  });
});

/** A button that makes a link shown once, a new one at each click. */
function MadeLink() {
  const [value, setValue] = useState<string | null>(null);
  return (
    <>
      <button type="button" onClick={() => setValue(`https://x.example/r#code=${value ? '2' : '1'}`)}>
        Make a link
      </button>
      {value && <ShownOnce label="Reset link" value={value} note="Shown once." />}
    </>
  );
}

describe('ShownOnce', () => {
  it('copies its value', async () => {
    const writeText = vi.fn(async () => undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    renderTree('/', api(), <ShownOnce label="Invitation link" value="https://x.example/i#c=1" note="Shown once." />);
    expect(((await screen.findByLabelText('Invitation link')) as HTMLInputElement).readOnly).toBe(true);
    expect(screen.getByText('Shown once.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Copy' }));
    await screen.findByText('Copied.');
    expect(writeText).toHaveBeenCalledWith('https://x.example/i#c=1');
  });

  it('takes the focus when it appears and with each new value, whose "Copied." is gone', async () => {
    // A link shown at the top of a long page, or a phone's, was out of view and unannounced; M1: "Copied."
    // stayed beside a new, uncopied value.
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: async () => undefined }, configurable: true });
    renderTree('/', api(), <MadeLink />);
    const make = await screen.findByRole('button', { name: 'Make a link' });
    make.focus();
    fireEvent.click(make);
    const field = (await screen.findByLabelText('Reset link')) as HTMLInputElement;
    await waitFor(() => expect(document.activeElement).toBe(field));
    fireEvent.click(screen.getByRole('button', { name: 'Copy' }));
    await screen.findByText('Copied.');
    make.focus();
    fireEvent.click(make);
    await waitFor(() => expect((screen.getByLabelText('Reset link') as HTMLInputElement).value).toMatch(/code=2$/));
    await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText('Reset link')));
    expect(screen.queryByText('Copied.')).toBeNull();
  });

  it('selects the text and says so when the clipboard refuses', async () => {
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: async () => Promise.reject(new Error('no')) },
      configurable: true,
    });
    renderTree('/', api(), <ShownOnce label="Invitation link" value="https://x.example/i#c=1" note="Shown once." />);
    fireEvent.click(await screen.findByRole('button', { name: 'Copy' }));
    expect(await screen.findByText(/Couldn't copy/)).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText('Invitation link')));
  });
});

describe('ConfirmButton', () => {
  it('gives the focus back to its button when the question is cancelled', async () => {
    renderTree('/', api(), <ConfirmButton label="Remove" confirm="Yes, remove" onConfirm={() => undefined} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Remove' }));
    fireEvent.click(screen.getByRole('button', { name: 'Keep it' }));
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Remove' })));
  });

  it('gives the focus back to its button after acting, when it is still there', async () => {
    renderTree('/', api(), <ConfirmButton label="Remove" confirm="Yes, remove" onConfirm={() => undefined} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Remove' }));
    fireEvent.click(screen.getByRole('button', { name: 'Yes, remove' }));
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Remove' })));
  });
});

function Pages() {
  const [log] = useState<string[]>([]);
  const state = usePaged<Row>(
    async (cursor) =>
      cursor === null ? { items: [rows[0] as Row], next_cursor: 'c2' } : { items: [rows[1] as Row], next_cursor: null },
    [],
    (row) => row.id,
  );
  return (
    <div>
      <p data-testid="names">{(state.items ?? []).map((row) => row.name).join(',')}</p>
      <p data-testid="log">{log.join(',')}</p>
      <button type="button" onClick={state.showMore}>
        More
      </button>
      <button type="button" onClick={() => state.replace({ id: '1', name: 'Alicia', email: 'a@x.example' })}>
        Rename
      </button>
      <button type="button" onClick={() => state.remove('2')}>
        Drop
      </button>
    </div>
  );
}

describe('usePaged', () => {
  it('replaces and removes one row and keeps the pages already shown', async () => {
    renderTree('/', api(), <Pages />);
    await waitFor(() => expect(screen.getByTestId('names').textContent).toBe('Alice'));
    fireEvent.click(screen.getByRole('button', { name: 'More' }));
    await waitFor(() => expect(screen.getByTestId('names').textContent).toBe('Alice,Bob'));
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Rename' })));
    expect(screen.getByTestId('names').textContent).toBe('Alicia,Bob');
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Drop' })));
    expect(screen.getByTestId('names').textContent).toBe('Alicia');
  });
});
