/** `useFocusRow`: after a dialog has saved, the focus goes to the row of what it saved, once the list shows it. */
import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { useRef, useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { AdminList } from '../src/admin/list';
import { Field } from '../src/ui/field';
import { useFocusRow } from '../src/ui/focus-row';
import { FormDialog } from '../src/ui/form-dialog';
import { renderPart } from './part';

interface Row {
  id: string;
  name: string;
}

/** What the test does when it wants to: the list comes anew, the server has saved. */
interface Ways {
  shows(): void;
  saves(): void;
}

/** A list whose dialog adds "c", which then shows, or doesn't (`without`); `line`: the page says what was done. */
function List(props: { ways: Ways; without: boolean; line: boolean }) {
  const { ways } = props;
  const [rows, setRows] = useState<Row[]>([
    { id: 'a', name: 'Ann' },
    { id: 'b/"2"', name: 'Ben' },
  ]);
  const [open, setOpen] = useState(false);
  const line = useRef<HTMLParagraphElement>(null);
  const focusRow = useFocusRow(rows, props.line ? line : undefined);
  ways.shows = () => setRows((old) => [...old, ...(props.without ? [] : [{ id: 'c', name: 'Cem' }])]);
  return (
    <main>
      <button type="button" onClick={() => setOpen(true)}>
        Add
      </button>
      <button type="button" onClick={() => focusRow('b/"2"')}>
        Touch Ben
      </button>
      <p ref={line} tabIndex={-1}>
        Added Cem.
      </p>
      <AdminList
        caption="People"
        empty="None"
        rows={rows}
        rowKey={(row) => row.id}
        columns={[
          {
            key: 'name',
            label: 'Name',
            cell: (row) => <a href={`#${row.name}`}>{row.name}</a>,
          },
        ]}
      />
      <input aria-label="Search" />
      {open && (
        <FormDialog
          title="Add one"
          submit="Save"
          onClose={() => setOpen(false)}
          onSubmit={() =>
            new Promise((done) => {
              focusRow('c');
              ways.saves = () => done(undefined);
            })
          }
        >
          <Field name="name" label="Name" />
        </FormDialog>
      )}
    </main>
  );
}

function world({ without = false, line = false } = {}): Ways {
  const ways: Ways = { shows: () => undefined, saves: () => undefined };
  renderPart(<List ways={ways} without={without} line={line} />);
  return ways;
}

async function saving() {
  const opener = screen.getByRole('button', { name: 'Add' });
  opener.focus();
  fireEvent.click(opener);
  fireEvent.click(await screen.findByRole('button', { name: 'Save' }));
  return opener;
}
const closes = (ways: Ways) => act(async () => ways.saves());
const row = (name: string) => screen.getByRole('link', { name });

describe('useFocusRow', () => {
  it('waits for the list to show the new row, and brings it into view', async () => {
    const into = vi.spyOn(Element.prototype, 'scrollIntoView');
    const ways = world();
    const opener = await saving();
    await closes(ways);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(document.activeElement).toBe(opener);
    act(() => ways.shows());
    expect(document.activeElement).toBe(row('Cem'));
    expect(into.mock.contexts.at(-1)).toBe(row('Cem'));
    into.mockRestore();
  });

  it('waits for the dialog to go, when the list was faster', async () => {
    const ways = world();
    await saving();
    act(() => ways.shows());
    await closes(ways);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(document.activeElement).toBe(row('Cem'));
  });

  it('leaves the focus to who has gone on to another dialog before the list came', async () => {
    const ways = world();
    const opener = await saving();
    await closes(ways);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    fireEvent.click(opener); // as a screen reader does: no press, no key
    fireEvent.keyDown(await screen.findByRole('textbox', { name: 'Name' }), { key: 'D' });
    act(() => ways.shows());
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(document.activeElement).toBe(opener);
  });

  it('takes the second press of a double click on “Save” for no going on', async () => {
    const ways = world();
    await saving();
    fireEvent.pointerDown(screen.getByRole('button', { name: /^Save/ }));
    await closes(ways);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    act(() => ways.shows());
    expect(document.activeElement).toBe(row('Cem'));
  });

  it('leaves the reader alone who has gone on meanwhile', async () => {
    const ways = world();
    await saving();
    await closes(ways);
    const search = screen.getByLabelText('Search');
    fireEvent.pointerDown(search);
    search.focus();
    act(() => ways.shows());
    expect(document.activeElement).toBe(search);
  });

  it('leaves the focus where the dialog gave it without such a line', async () => {
    const ways = world({ without: true });
    const opener = await saving();
    await closes(ways);
    act(() => ways.shows());
    expect(document.activeElement).toBe(opener);
  });

  it('goes to that line too when the row can’t take the focus, as in a part that is folded', async () => {
    const ways = world({ line: true });
    await saving();
    await closes(ways);
    // A browser gives nothing the focus that is `visibility: hidden`; happy-dom does.
    const focus = HTMLElement.prototype.focus;
    const refuses = vi.spyOn(HTMLElement.prototype, 'focus').mockImplementation(function (this: HTMLElement, options) {
      if (this.textContent !== 'Cem') focus.call(this, options);
    });
    act(() => ways.shows());
    refuses.mockRestore();
    expect(row('Cem')).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByText('Added Cem.'));
  });

  it('goes to the line that says what was done when the list doesn’t show the row', async () => {
    const ways = world({ without: true, line: true });
    await saving();
    await closes(ways);
    act(() => ways.shows());
    expect(document.activeElement).toBe(screen.getByText('Added Cem.'));
  });

  it('finds a row whatever its key is made of', async () => {
    const ways = world();
    fireEvent.click(screen.getByRole('button', { name: 'Touch Ben' }));
    act(() => ways.shows());
    expect(document.activeElement).toBe(row('Ben'));
  });
});
