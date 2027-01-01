/**
 * `FormDialog`: a form over the page. What was entered is never lost without a question, whichever way out is taken;
 * where nothing was touched, nothing is asked.
 */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { type ReactNode, useEffect, useState } from 'react';
import { BrowserRouter, Link, Route, Routes, useNavigate } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '../src/i18n/provider';
import { AppTheme } from '../src/theme/provider';
import { ConfirmButton } from '../src/ui/confirm-button';
import { DayField } from '../src/ui/day-field';
import { CheckboxField, Field, SelectField } from '../src/ui/field';
import { useFormState } from '../src/ui/form';
import { FormDialog, useDialogDone, useDialogLeave } from '../src/ui/form-dialog';
import { Loaded } from '../src/ui/loaded';
import { choose, mouse, setDay } from './controls';
import { REFUSED, refusal, renderPart } from './part';

const OPTIONS = [
  { value: 'a', label: 'Apple' },
  { value: 'b', label: 'Banana' },
];

type Props = Partial<Parameters<typeof FormDialog>[0]>;

function Opens(props: Props & { closed?(): void }) {
  const { closed, ...dialog } = props;
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        Open
      </button>
      {open && (
        <FormDialog
          title="Change it"
          submit="Save"
          onSubmit={async () => undefined}
          onClose={() => {
            closed?.();
            setOpen(false);
          }}
          {...dialog}
        >
          {props.children ?? <Field name="note" label="Note" />}
        </FormDialog>
      )}
    </>
  );
}

/** Rows that a button takes away. */
function Rows() {
  const [rows, setRows] = useState([1, 2]);
  return (
    <>
      {rows.map((row) => (
        <input key={row} type="hidden" name={`row.${row}`} value={row} />
      ))}
      <button type="button" onClick={() => setRows(rows.slice(1))}>
        Remove
      </button>
    </>
  );
}

/** An editor whose value is nowhere in the form. */
function Own() {
  const { edited } = useFormState();
  return (
    <button type="button" onClick={edited}>
      Upload
    </button>
  );
}

/** A part of a dialog that does something by itself. */
function DeleteIt() {
  const done = useDialogDone();
  return (
    <button type="button" onClick={done}>
      Delete it
    </button>
  );
}
function Deletes() {
  return (
    <>
      <Field name="note" label="Note" />
      <DeleteIt />
    </>
  );
}

/** A part of a dialog that leads to something else in its place. */
function LeadsAway(props: { go(): void }) {
  const leave = useDialogLeave();
  return (
    <>
      <Field name="note" label="Note" />
      <button type="button" onClick={() => leave(props.go)}>
        Swap it
      </button>
    </>
  );
}

/** A value of the server's comes into the form when the test says so. */
let arrive = (): void => undefined;
function Late() {
  const [value, setValue] = useState('');
  useEffect(() => {
    arrive = () => setValue('from the server');
  }, []);
  return (
    <>
      <input type="hidden" name="late" value={value} />
      <button type="button">Show more</button>
    </>
  );
}

/** A dialog whose fields come when the test says so. */
let ready = (): void => undefined;
function Reads() {
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    ready = () => setLoading(false);
  }, []);
  return (
    <FormDialog
      title="Change it"
      submit="Save"
      onSubmit={async () => undefined}
      onClose={() => undefined}
      reading={{ loading, problem: null, reload: () => undefined }}
    >
      {!loading && <Field name="note" label="Note" />}
    </FormDialog>
  );
}

/** A dialog that finds, once it has read, that there can be no form yet. */
function NothingYet(props: { onClose(): void }) {
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    ready = () => setLoading(false);
  }, []);
  return (
    <FormDialog
      title="Change it"
      submit="Save"
      onSubmit={async () => undefined}
      onClose={props.onClose}
      reading={{ loading, problem: null, reload: () => undefined }}
      instead={
        !loading && (
          <>
            <p>There is nobody yet.</p>
            <button type="button">Add somebody</button>
          </>
        )
      }
    >
      <Field name="note" label="Note" />
    </FormDialog>
  );
}

/** What a dialog edits goes while it is open: the save finds nothing any more, or reading it again fails. */
function Vanishes(props: { how: 'gone' | 'problem'; onClose(): void }) {
  const [lost, setLost] = useState(false);
  const problem = { status: 500, title: '', code: 'network.error', detail: 'x', params: {} };
  return (
    <FormDialog
      title="Change it"
      submit="Save"
      onSubmit={async () => {
        setLost(true);
        return false;
      }}
      onClose={props.onClose}
      gone={props.how === 'gone' && lost && 'There’s no such thing.'}
      reading={{ loading: false, problem: props.how === 'problem' && lost ? problem : null, reload: () => undefined }}
    >
      <Field name="note" label="Note" />
    </FormDialog>
  );
}

/** A dialog that has an address, over its page, with another page before that. */
function Address(props: { save?(): Promise<unknown> }) {
  const navigate = useNavigate();
  const [over, setOver] = useState(false);
  return (
    <Routes>
      <Route path="/before" element={<Link to="/list">To the list</Link>} />
      <Route path="/list" element={<Link to="/list/one">One</Link>} />
      <Route
        path="/list/one"
        element={
          <>
            <FormDialog
              title="Change it"
              submit="Save"
              onSubmit={props.save ?? (async () => undefined)}
              onClose={() => navigate(-1)}
            >
              <Field name="note" label="Note" />
              <button type="button" onClick={() => setOver(true)}>
                Add a kind
              </button>
            </FormDialog>
            {over && (
              <FormDialog title="A kind" submit="Add" onSubmit={async () => undefined} onClose={() => setOver(false)}>
                <Field name="kind" label="Kind" />
              </FormDialog>
            )}
          </>
        }
      />
    </Routes>
  );
}

/** A dialog whose form is sent off and written on elsewhere, until there is something to save again. */
function Handed(props: { onSubmit(): Promise<unknown>; onClose(): void; kept?: boolean }) {
  const [sent, setSent] = useState(false);
  return (
    <FormDialog
      title="Change it"
      submit={sent ? null : 'Write it'}
      onSubmit={async () => {
        await props.onSubmit();
        setSent(true);
        return false;
      }}
      onClose={props.onClose}
    >
      {sent && (
        <button type="button" onClick={() => setSent(false)}>
          Again
        </button>
      )}
      {(!sent || props.kept) && <Field name="note" label="Note" />}
    </FormDialog>
  );
}

async function opened(props: Props = {}) {
  const closed = vi.fn();
  renderPart(<Opens closed={closed} {...props} />);
  const opener = screen.getByRole('button', { name: 'Open' });
  opener.focus();
  fireEvent.click(opener);
  const dialog = await screen.findByRole('dialog', { name: 'Change it' });
  return { opener, dialog, closed };
}

const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
const pressEscape = () => fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
const write = (text: string) => fireEvent.change(screen.getByLabelText('Note'), { target: { value: text } });
const note = () => (screen.getByLabelText('Note') as HTMLInputElement).value;
const question = () => screen.queryByRole('group', { name: 'Discard your changes?' });
const isOpen = () => screen.queryByRole('dialog', { name: 'Change it' }) !== null;

const WAYS: [string, () => unknown][] = [
  ['Escape', pressEscape],
  ['its close button', () => press('Close')],
  ['“Cancel”', () => press('Cancel')],
];

afterEach(() => {
  window.history.replaceState(null, '', '/');
});

describe('FormDialog', () => {
  it('has its buttons under the part that scrolls: the saving one first for the keyboard, then “Cancel”', async () => {
    const { dialog } = await opened();
    await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText('Note')));
    const body = dialog.querySelector('.dialog-body') as HTMLElement;
    expect(within(body).queryAllByRole('button')).toEqual([]);
    const buttons = within(dialog).getAllByRole('button');
    expect(buttons.map((button) => button.getAttribute('aria-label') ?? button.textContent)).toEqual([
      'Save',
      'Cancel',
      'Close',
    ]);
    // All of it is one form, so Enter in a field sends it.
    expect((buttons[0] as HTMLButtonElement).form).toBe(body.closest('form'));
  });

  it.each(WAYS)('closes by %s at once when nothing was changed, and gives the focus back', async (_, leave) => {
    const { opener, closed } = await opened();
    await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText('Note')));
    fireEvent.click(screen.getByLabelText('Note'));
    fireEvent.keyDown(screen.getByLabelText('Note'), { key: 'Tab' });
    leave();
    await waitFor(() => expect(isOpen()).toBe(false));
    expect(closed).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(opener);
  });

  it.each(WAYS)('asks before %s drops what was entered', async (_, leave) => {
    const { opener, closed } = await opened();
    await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText('Note')));
    write('half a sentence');
    leave();
    expect(question()).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Keep editing' }));
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
    press('Keep editing');
    expect(question()).toBeNull();
    expect(note()).toBe('half a sentence');
    expect(document.activeElement).toBe(screen.getByLabelText('Note'));
    expect(closed).not.toHaveBeenCalled();
    leave();
    press('Discard');
    await waitFor(() => expect(isOpen()).toBe(false));
    expect(closed).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(opener);
  });

  it('leads back to the first field when the focus was outside the fields', async () => {
    await opened();
    write('half a sentence');
    const close = screen.getByRole('button', { name: 'Close' });
    close.focus();
    fireEvent.click(close);
    press('Keep editing');
    expect(document.activeElement).toBe(screen.getByLabelText('Note'));
  });

  it('takes a second Escape as “Keep editing”, and so a return to the fields', async () => {
    await opened();
    await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText('Note')));
    write('half a sentence');
    pressEscape();
    expect(question()).toBeTruthy();
    pressEscape();
    expect(question()).toBeNull();
    expect(isOpen()).toBe(true);
    pressEscape();
    act(() => screen.getByLabelText('Note').focus());
    expect(question()).toBeNull();
    expect(screen.getByRole('button', { name: 'Save' })).toBeTruthy();
  });

  it('asks before a link in it leads away, and follows it once told to', async () => {
    const seen = vi.fn((event: MouseEvent) => event.preventDefault());
    const link = (
      <>
        <Field name="note" label="Note" />
        <a href="/elsewhere" onClick={(event) => seen(event.nativeEvent)}>
          Its rules
        </a>
      </>
    );
    await opened({ children: link });
    fireEvent.click(screen.getByRole('link', { name: 'Its rules' }));
    expect(seen).toHaveBeenCalledTimes(1);
    write('half a sentence');
    fireEvent.click(screen.getByRole('link', { name: 'Its rules' }));
    expect(seen).toHaveBeenCalledTimes(1);
    press('Discard');
    expect(seen).toHaveBeenCalledTimes(2);
  });
});

describe('a FormDialog with nothing to send', () => {
  const foot = () =>
    within(screen.getByRole('dialog').querySelector('.dialog-body')?.nextElementSibling as HTMLElement);
  const names = () =>
    foot()
      .getAllByRole('button')
      .map((button) => button.textContent);

  it('has only a way out, which reads “Close” and asks nothing: what was entered is sent', async () => {
    const [onSubmit, onClose] = [vi.fn(async () => undefined), vi.fn()];
    renderPart(<Handed onSubmit={onSubmit} onClose={onClose} />);
    write('half a sentence');
    expect(names()).toEqual(['Write it', 'Cancel']);
    press('Write it');
    const again = await screen.findByRole('button', { name: 'Again' });
    expect(names()).toEqual(['Close']);
    // Enter in what is left of the form.
    await act(async () => again.closest('form')?.requestSubmit());
    expect(onSubmit).toHaveBeenCalledTimes(1);
    fireEvent.click(foot().getByRole('button', { name: 'Close' }));
    expect(question()).toBeNull();
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('asks nothing either when the fields that were sent are still there', async () => {
    const onClose = vi.fn();
    renderPart(<Handed kept onSubmit={async () => undefined} onClose={onClose} />);
    write('half a sentence');
    press('Write it');
    await screen.findByRole('button', { name: 'Again' });
    fireEvent.click(foot().getByRole('button', { name: 'Close' }));
    expect(question()).toBeNull();
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('asks again once there is something to lose again', async () => {
    const onClose = vi.fn();
    renderPart(<Handed onSubmit={async () => undefined} onClose={onClose} />);
    write('half a sentence');
    press('Write it');
    fireEvent.click(await screen.findByRole('button', { name: 'Again' }));
    write('another');
    press('Cancel');
    expect(question()).toBeTruthy();
    expect(onClose).not.toHaveBeenCalled();
  });
});

it('a FormDialog that has saved asks nothing while it is still there, whatever its fields then do', async () => {
  const onClose = vi.fn(); // the browser takes a moment to go back: it stays drawn meanwhile
  renderPart(
    <FormDialog title="Change it" submit="Save" onSubmit={async () => undefined} onClose={onClose}>
      <Field name="note" label="Note" />
    </FormDialog>,
  );
  fireEvent.input(screen.getByLabelText('Note'), { target: { value: 'one' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  fireEvent.input(screen.getByLabelText('Note'), { target: { value: 'two' } });
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  expect(screen.queryByText('Discard your changes?')).toBeNull();
  expect(onClose).toHaveBeenCalledTimes(2);
});

it('a FormDialog shows a refusal only for what it was about', async () => {
  const dialog = (about: string) => (
    <FormDialog
      title="Change it"
      submit="Save"
      about={about}
      onSubmit={async () => {
        throw refusal('note');
      }}
      onClose={() => undefined}
    >
      <Field name="note" label="Note" />
    </FormDialog>
  );
  const { again } = renderPart(dialog('one'));
  press('Save');
  expect(await screen.findByText(REFUSED)).toBeTruthy();
  again(dialog('two'));
  expect(screen.queryByText(REFUSED)).toBeNull();
});

describe('a second way to act in a FormDialog’s foot', () => {
  const link = (seen: (event: MouseEvent) => void) => (
    <a href="/elsewhere" onClick={(event) => seen(event.nativeEvent)}>
      Its page
    </a>
  );

  it('stands with the buttons under what scrolls, last for the keyboard, and goes while the question is asked', async () => {
    const { dialog } = await opened({ more: <button type="button">Remove</button> });
    const body = dialog.querySelector('.dialog-body') as HTMLElement;
    expect(within(body).queryAllByRole('button')).toEqual([]);
    const names = () =>
      within(dialog)
        .getAllByRole('button')
        .map((button) => button.getAttribute('aria-label') ?? button.textContent);
    expect(names()).toEqual(['Save', 'Cancel', 'Remove', 'Close']);
    write('half a sentence');
    press('Cancel');
    expect(names()).toEqual(['Discard', 'Keep editing', 'Close']);
    press('Keep editing');
    expect(names()).toEqual(['Save', 'Cancel', 'Remove', 'Close']);
  });

  it('is off while the form is sent, a link too, and on again after a refusal', async () => {
    let refuse = (): void => undefined;
    const onSubmit = () =>
      new Promise((_, no) => {
        refuse = () => no(refusal('note'));
      });
    await opened({ onSubmit, more: link(() => undefined) });
    const off = () => screen.getByRole('link', { name: 'Its page' }).closest('[inert]') !== null;
    expect(off()).toBe(false);
    press('Save');
    expect(off()).toBe(true);
    await act(async () => refuse());
    expect(off()).toBe(false);
  });

  it('asks before a link there leads away with something entered', async () => {
    const seen = vi.fn((event: MouseEvent) => event.preventDefault());
    await opened({ more: link(seen) });
    fireEvent.click(screen.getByRole('link', { name: 'Its page' }));
    expect(seen).toHaveBeenCalledTimes(1);
    write('half a sentence');
    fireEvent.click(screen.getByRole('link', { name: 'Its page' }));
    expect(question()).toBeTruthy();
    expect(seen).toHaveBeenCalledTimes(1);
    press('Discard');
    expect(seen).toHaveBeenCalledTimes(2);
  });

  it('closes without a question for what it did by itself', async () => {
    const { closed } = await opened({ more: <DeleteIt /> });
    write('half a sentence');
    press('Delete it');
    await waitFor(() => expect(isOpen()).toBe(false));
    expect(closed).toHaveBeenCalledTimes(1);
  });
});

describe('a second way to act that asks first', () => {
  const ASKED = 'Nobody finds it any more.';
  const remove = (onConfirm: () => void, props: { question?: string; no?: string } = { question: ASKED }) => (
    <ConfirmButton label="Remove it" confirm="Yes, remove it" onConfirm={onConfirm} {...props} />
  );
  const names = () =>
    within(screen.getByRole('dialog'))
      .getAllByRole('button')
      .map((button) => button.getAttribute('aria-label') ?? button.textContent);
  const FOOT = ['Save', 'Cancel', 'Remove it', 'Close'];
  const asks = (name = ASKED) => screen.queryByRole('group', { name });

  it('asks in the place of the buttons, and “Keep it” brings them back with the focus on it', async () => {
    const removed = vi.fn();
    const { dialog } = await opened({ more: remove(removed) });
    expect(names()).toEqual(FOOT);
    press('Remove it');
    // The one that does it stands outermost, first for the keyboard, and the focus is on the other.
    expect(names()).toEqual(['Yes, remove it', 'Keep it', 'Close']);
    const asked = asks() as HTMLElement;
    expect(within(asked).getByText(ASKED)).toBeTruthy();
    expect((dialog.querySelector('.dialog-body') as HTMLElement).contains(asked)).toBe(false);
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Keep it' }));
    press('Keep it');
    expect(asks()).toBeNull();
    expect(names()).toEqual(FOOT);
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Remove it' }));
    expect(removed).not.toHaveBeenCalled();
  });

  it('does it once told to, and the buttons are back', async () => {
    const removed = vi.fn();
    await opened({ more: remove(removed) });
    write('half a sentence');
    press('Remove it');
    press('Yes, remove it');
    expect(removed).toHaveBeenCalledTimes(1);
    expect(names()).toEqual(FOOT);
    expect(question()).toBeNull();
    expect(note()).toBe('half a sentence');
  });

  it('saves nothing unseen while the question stands', async () => {
    const onSubmit = vi.fn(async () => undefined);
    const { dialog } = await opened({ more: remove(() => undefined), onSubmit });
    write('half a sentence');
    press('Remove it');
    const form = dialog.querySelector('form') as HTMLFormElement;
    await act(async () => form.requestSubmit());
    expect(onSubmit).not.toHaveBeenCalled();
    expect(asks()).toBeTruthy();
    press('Keep it');
    await act(async () => form.requestSubmit());
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });

  it('says what the button does where there is no sentence for it, and its own “no”', async () => {
    await opened({ more: remove(() => undefined, { no: 'Leave it' }) });
    press('Remove it');
    expect(asks('Remove it')).toBeTruthy();
    expect(names()).toEqual(['Yes, remove it', 'Leave it', 'Close']);
  });

  it('takes Escape as “Keep it”, and so a return to the fields', async () => {
    const { closed } = await opened({ more: remove(() => undefined) });
    press('Remove it');
    pressEscape();
    expect(names()).toEqual(FOOT);
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Remove it' }));
    press('Remove it');
    act(() => screen.getByLabelText('Note').focus());
    expect(names()).toEqual(FOOT);
    expect(document.activeElement).toBe(screen.getByLabelText('Note'));
    expect(closed).not.toHaveBeenCalled();
  });

  it('closes by the close button when nothing was entered', async () => {
    const { closed } = await opened({ more: remove(() => undefined) });
    press('Remove it');
    press('Close');
    await waitFor(() => expect(isOpen()).toBe(false));
    expect(closed).toHaveBeenCalledTimes(1);
  });

  it('gives way to the question about what was entered', async () => {
    const removed = vi.fn();
    const { closed } = await opened({ more: remove(removed) });
    write('half a sentence');
    press('Remove it');
    press('Close');
    expect(asks()).toBeNull();
    expect(question()).toBeTruthy();
    expect(names()).toEqual(['Discard', 'Keep editing', 'Close']);
    press('Keep editing');
    // One question at a time: the first one doesn't come back.
    expect(names()).toEqual(FOOT);
    expect(document.activeElement).toBe(screen.getByLabelText('Note'));
    expect([closed.mock.calls.length, removed.mock.calls.length]).toEqual([0, 0]);
  });

  it('acts on what is there when it is answered, and asks no longer once its button is gone', async () => {
    const [first, second] = [vi.fn(), vi.fn()];
    const { again } = renderPart(<Opens more={remove(first)} />);
    press('Open');
    await screen.findByRole('dialog');
    press('Remove it');
    again(<Opens more={remove(second)} />);
    press('Yes, remove it');
    expect([first.mock.calls.length, second.mock.calls.length]).toEqual([0, 1]);
    press('Remove it');
    again(<Opens />);
    expect(asks()).toBeNull();
    expect(names()).toEqual(['Save', 'Cancel', 'Close']);
  });

  it('asks where it stands when that is among the fields', async () => {
    await opened({ children: remove(() => undefined) });
    press('Remove it');
    expect(names()).toEqual(['Yes, remove it', 'Keep it', 'Save', 'Cancel', 'Close']);
  });
});

describe('a button in a FormDialog that leads to something else', () => {
  it('goes there at once, and asks first when something was entered', async () => {
    const go = vi.fn();
    await opened({ children: <LeadsAway go={go} /> });
    press('Swap it');
    expect(go).toHaveBeenCalledTimes(1);
    write('half a sentence');
    press('Swap it');
    expect(question()).toBeTruthy();
    expect(go).toHaveBeenCalledTimes(1);
    press('Keep editing');
    expect(note()).toBe('half a sentence');
    press('Swap it');
    press('Discard');
    expect(go).toHaveBeenCalledTimes(2);
  });
});

describe('what counts as changed', () => {
  async function asks(children: ReactNode, change: () => unknown) {
    await opened({ children });
    press('Cancel');
    await waitFor(() => expect(isOpen()).toBe(false));
    press('Open');
    await screen.findByRole('dialog');
    await change();
    // What a press changed is seen once it is drawn.
    await act(() => new Promise((done) => setTimeout(done, 5)));
    press('Cancel');
    expect(question()).toBeTruthy();
  }

  it.each([
    ['a mouse', mouse],
    ['a finger', () => undefined],
  ] as [string, () => void][])('a choice of a list, with %s', async (_, using) => {
    using();
    await asks(<SelectField name="fruit" label="Fruit" options={OPTIONS} />, () =>
      choose(screen.getByLabelText('Fruit'), 'Banana'),
    );
  });

  it.each([
    ['a mouse', mouse],
    ['a finger', () => undefined],
  ] as [string, () => void][])('a day, with %s', async (_, using) => {
    using();
    await asks(<DayField name="day" label="First day" />, () =>
      setDay(screen.getByLabelText('First day'), '2027-03-04'),
    );
  });

  it('a day chosen in the calendar', async () => {
    mouse();
    await asks(<DayField name="day" label="First day" defaultValue="2027-03-04" />, async () => {
      const user = userEvent.setup();
      await user.click(screen.getByRole('button', { name: /^Choose date/ }));
      await user.click(await screen.findByRole('gridcell', { name: '9' }));
      await waitFor(() => expect(screen.queryByRole('grid')).toBeNull());
    });
  });

  it('a switch', () =>
    asks(<CheckboxField name="on" label="On" />, () => fireEvent.click(screen.getByLabelText('On'))));

  it('a row that was added or taken away by a button', () => {
    return asks(<Rows />, () => press('Remove'));
  });

  it('a value that is in no field of the form, once its editor says so', () => {
    return asks(<Own />, () => press('Upload'));
  });

  it('not a button that changes nothing, nor a value that came by itself', async () => {
    await opened({ children: <Late /> });
    press('Show more');
    await act(() => new Promise((done) => setTimeout(done, 5)));
    act(() => arrive());
    press('Cancel');
    await waitFor(() => expect(isOpen()).toBe(false));
  });
});

describe('saving in a FormDialog', () => {
  /** An answer the test gives when it wants to. */
  function held() {
    let settle = { ok: (_: unknown) => undefined as undefined, no: (_: unknown) => undefined as undefined };
    const onSubmit = vi.fn(
      (_: FormData) =>
        new Promise<unknown>((ok, no) => {
          settle = { ok: (value) => void ok(value) as undefined, no: (reason) => void no(reason) as undefined };
        }),
    );
    return {
      onSubmit,
      ok: (value?: unknown) => act(async () => settle.ok(value)),
      no: (reason: unknown) => act(async () => settle.no(reason)),
    };
  }

  it('sends the fields, waits with every way out closed, then closes without a question', async () => {
    const answer = held();
    const { closed, opener } = await opened({ onSubmit: answer.onSubmit });
    write('done');
    press('Save');
    expect(answer.onSubmit.mock.calls[0]?.[0].get('note')).toBe('done');
    expect(screen.getByRole('button', { name: 'Save' }).getAttribute('aria-busy')).toBe('true');
    expect((screen.getByRole('button', { name: 'Cancel' }) as HTMLButtonElement).disabled).toBe(true);
    pressEscape();
    press('Close');
    expect(question()).toBeNull();
    expect(closed).not.toHaveBeenCalled();
    await answer.ok();
    await waitFor(() => expect(isOpen()).toBe(false));
    expect(closed).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(opener);
  });

  it('is saved once, also when it is pressed again before the page has closed it', async () => {
    const onSubmit = vi.fn(async (_: FormData) => undefined);
    const onClose = vi.fn(); // the browser’s Back, still on its way
    await opened({ onSubmit, onClose });
    write('done');
    press('Save');
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    press('Save');
    await act(async () => undefined);
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });

  it('stays with a refusal at its field, and still asks before it goes', async () => {
    const answer = held();
    const { closed } = await opened({ onSubmit: answer.onSubmit });
    write('x');
    press('Save');
    await answer.no(refusal('note'));
    expect(screen.getByText(REFUSED)).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByLabelText('Note'));
    pressEscape();
    expect(question()).toBeTruthy();
    expect(closed).not.toHaveBeenCalled();
  });

  it('stays open when the page went on by itself (`false`)', async () => {
    const answer = held();
    const { closed } = await opened({ onSubmit: answer.onSubmit });
    press('Save');
    await answer.ok(false);
    expect(closed).not.toHaveBeenCalled();
  });

  it('stays open on what it saved (`stay`), asks nothing then, and again once something else was entered', async () => {
    const save = vi.fn(async () => 'stay' as const);
    const { closed } = await opened({ onSubmit: save });
    write('kept');
    press('Save');
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    await waitFor(() =>
      expect((screen.getByRole('button', { name: 'Cancel' }) as HTMLButtonElement).disabled).toBe(false),
    );
    expect(isOpen()).toBe(true);
    write('more');
    press('Cancel');
    expect(question()).toBeTruthy();
    press('Keep editing');
    press('Save');
    await waitFor(() => expect(save).toHaveBeenCalledTimes(2));
    await waitFor(() =>
      expect((screen.getByRole('button', { name: 'Cancel' }) as HTMLButtonElement).disabled).toBe(false),
    );
    press('Cancel');
    await waitFor(() => expect(isOpen()).toBe(false));
    expect(closed).toHaveBeenCalledTimes(1);
  });

  it('closes without a question for what a part of it did by itself', async () => {
    const { closed } = await opened({ children: <Deletes /> });
    write('half a sentence');
    press('Delete it');
    await waitFor(() => expect(isOpen()).toBe(false));
    expect(closed).toHaveBeenCalledTimes(1);
  });

  it('is sent by its own fields alone, not by a form drawn over it', async () => {
    const [outer, inner] = [vi.fn(async () => undefined), vi.fn(async () => undefined)];
    const over = (
      <FormDialog title="Another" submit="Add" onSubmit={inner} onClose={() => undefined}>
        <Field name="name" label="Name" />
      </FormDialog>
    );
    renderPart(<Opens onSubmit={outer}>{over}</Opens>);
    press('Open');
    fireEvent.click(await screen.findByRole('button', { name: 'Add' }));
    await waitFor(() => expect(inner).toHaveBeenCalledTimes(1));
    expect(outer).not.toHaveBeenCalled();
  });
});

describe('a FormDialog that reads first', () => {
  const problem = { status: 500, title: '', code: 'network.error', detail: 'x', params: {} };

  it('can be closed meanwhile, and starts at the first field once it is there', async () => {
    renderPart(<Reads />);
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).queryByRole('button', { name: 'Save' })).toBeNull();
    expect(within(dialog).getByRole('button', { name: 'Cancel' })).toBeTruthy();
    expect(dialog.querySelector('[aria-busy="true"]')).toBeTruthy();
    act(() => ready());
    await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText('Note')));
    expect(within(dialog).getByRole('button', { name: 'Save' })).toBeTruthy();
  });

  it('says what went wrong, with a way to try again', async () => {
    const reload = vi.fn();
    await opened({ reading: { loading: false, problem, reload } });
    press('Try again');
    expect(reload).toHaveBeenCalledTimes(1);
    expect(screen.queryByLabelText('Note')).toBeNull();
    press('Cancel');
    await waitFor(() => expect(isOpen()).toBe(false));
  });
});

describe('a FormDialog without its form', () => {
  it('says why in its place, with the ways on that it is given, and takes the focus once it was read', async () => {
    const closed = vi.fn();
    renderPart(<NothingYet onClose={closed} />);
    const dialog = await screen.findByRole('dialog');
    expect(dialog.querySelector('[aria-busy="true"]')).toBeTruthy();
    act(() => ready());
    expect(within(dialog).getByText('There is nobody yet.')).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Add somebody' })));
    expect(screen.queryByLabelText('Note')).toBeNull();
    for (const name of ['Save', 'Cancel']) expect(screen.queryByRole('button', { name })).toBeNull();
    pressEscape();
    expect(closed).toHaveBeenCalledTimes(1);
  });
});

describe('a FormDialog about what isn’t there any more', () => {
  it('says so in the place of the form, and only closes', async () => {
    const problem = { status: 404, title: '', code: 'not_found', detail: 'x', params: {} };
    const reading = { loading: false, problem, reload: () => undefined };
    const { dialog } = await opened({ reading, gone: 'There’s no such thing.' });
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
    expect(within(dialog).getByText('There’s no such thing.')).toBeTruthy();
    expect(screen.queryByLabelText('Note')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
    fireEvent.click(screen.getByText('Close', { selector: 'button' }));
    await waitFor(() => expect(isOpen()).toBe(false));
  });

  it.each([
    ['gone', 'its close button'],
    ['gone', 'Escape'],
    ['problem', 'its close button'],
    ['problem', 'Escape'],
    ['problem', 'Cancel'],
  ] as const)('has nothing left to ask about once the form went after an edit (%s): %s closes it', async (...row) => {
    const [how, way] = row;
    const closed = vi.fn();
    renderPart(<Vanishes how={how} onClose={closed} />);
    const dialog = await screen.findByRole('dialog');
    fireEvent.input(screen.getByLabelText('Note'), { target: { value: 'half a sentence' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.queryByLabelText('Note')).toBeNull());
    expect(closed).not.toHaveBeenCalled();
    if (way === 'Escape') fireEvent.keyDown(dialog, { key: 'Escape' });
    else if (way === 'Cancel') fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    else fireEvent.click(within(dialog).getByLabelText('Close'));
    expect(closed).toHaveBeenCalledTimes(1);
  });
});

describe('the list under a FormDialog', () => {
  const failed = { status: 500, title: '', code: 'network.error', detail: 'x', params: {} };
  const read = (state: { loading: boolean; problem: typeof failed | null; kept: boolean }) => (
    <Loaded {...state} reload={() => undefined}>
      <p>The rows</p>
    </Loaded>
  );

  it('stays while it is read again, also when that fails', () => {
    const { again } = renderPart(read({ loading: true, problem: null, kept: false }));
    expect(screen.queryByText('The rows')).toBeNull();
    again(read({ loading: false, problem: null, kept: true }));
    const rows = screen.getByText('The rows');
    again(read({ loading: true, problem: null, kept: true }));
    expect(screen.getByText('The rows')).toBe(rows);
    expect(document.querySelector('[aria-busy]')).toBeNull();
    again(read({ loading: false, problem: failed, kept: true }));
    expect(screen.getByText('The rows')).toBe(rows);
    expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy();
  });
});

describe('the browser’s Back over a FormDialog', () => {
  async function there(save?: () => Promise<unknown>) {
    window.history.replaceState(null, '', '/before');
    render(
      <BrowserRouter>
        <I18nProvider tag="en-US" timeZone="Europe/Berlin">
          <AppTheme>
            <Address {...(save ? { save } : {})} />
          </AppTheme>
        </I18nProvider>
      </BrowserRouter>,
    );
    fireEvent.click(screen.getByRole('link', { name: 'To the list' }));
    fireEvent.click(await screen.findByRole('link', { name: 'One' }));
    await screen.findByRole('dialog');
  }
  const back = (steps = 1) => act(async () => window.history.go(-steps));
  const where = () => window.location.pathname;

  it('closes it when nothing was changed', async () => {
    await there();
    await back();
    await waitFor(() => expect(isOpen()).toBe(false));
    expect(where()).toBe('/list');
  });

  it('asks when something was: the address stays, and “Keep editing” keeps all of it', async () => {
    await there();
    write('half a sentence');
    // What listens after it, as the router does.
    const heard = vi.fn();
    window.addEventListener('popstate', heard);
    await back();
    expect(question()).toBeTruthy();
    expect(where()).toBe('/list/one');
    // Again: still the one question.
    await back();
    expect(where()).toBe('/list/one');
    window.removeEventListener('popstate', heard);
    expect(heard).not.toHaveBeenCalled();
    press('Keep editing');
    expect(note()).toBe('half a sentence');
    await back();
    expect(question()).toBeTruthy();
    press('Discard');
    await waitFor(() => expect(isOpen()).toBe(false));
    expect(where()).toBe('/list');
  });

  it('waits with it while the form is sent: no question, and the address stays', async () => {
    let sent = (): void => undefined;
    await there(
      () =>
        new Promise<void>((ok) => {
          sent = ok;
        }),
    );
    write('done');
    press('Save');
    await back();
    expect([where(), isOpen(), question()]).toEqual(['/list/one', true, null]);
    await act(async () => sent());
    await waitFor(() => expect(isOpen()).toBe(false));
    expect(where()).toBe('/list');
  });

  it('goes as far back as was asked, once told to discard', async () => {
    await there();
    write('half a sentence');
    await back(2);
    expect(where()).toBe('/list/one');
    press('Discard');
    await screen.findByRole('link', { name: 'To the list' });
    expect(where()).toBe('/before');
  });

  it('closes only the upper one of two, which asks for itself', async () => {
    await there();
    write('half a sentence');
    press('Add a kind');
    const upper = () => screen.queryByRole('dialog', { name: 'A kind' });
    await waitFor(() => expect(upper()).toBeTruthy());
    await back();
    await waitFor(() => expect(upper()).toBeNull());
    expect([where(), note(), question()]).toEqual(['/list/one', 'half a sentence', null]);
    press('Add a kind');
    fireEvent.change(await screen.findByLabelText('Kind'), { target: { value: 'x' } });
    await back();
    expect(question()).toBeTruthy();
    press('Discard');
    await waitFor(() => expect(upper()).toBeNull());
    expect([where(), note(), question()]).toEqual(['/list/one', 'half a sentence', null]);
  });

  it('lets the dialog’s own way out pass, and holds nothing once it has gone', async () => {
    await there();
    write('half a sentence');
    press('Cancel');
    press('Discard');
    await waitFor(() => expect(isOpen()).toBe(false));
    expect(where()).toBe('/list');
    await back();
    await screen.findByRole('link', { name: 'To the list' });
    cleanup();
  });
});
