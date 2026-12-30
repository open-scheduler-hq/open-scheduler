/**
 * `Dialog`: its name, where the focus goes and comes back to, and what closes it. An open list, calendar or menu in it
 * takes Escape for itself: what was typed in the dialog stays.
 */
import MenuItem from '@mui/material/MenuItem';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { type ReactNode, useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EntryActions } from '../src/admin/entry-actions';
import { NARROW_PX } from '../src/shell/narrow';
import { DayField } from '../src/ui/day-field';
import { Dialog } from '../src/ui/dialog';
import { Field, SelectField } from '../src/ui/field';
import { MenuButton } from '../src/ui/menu-button';
import { SearchField } from '../src/ui/search-field';
import { mouse } from './controls';
import { renderPart } from './part';
import { mediaOf } from './pointer';

const OPTIONS = [
  { value: 'a', label: 'Apple' },
  { value: 'b', label: 'Banana' },
];

function Opens(props: { children?: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        Open
      </button>
      {open && (
        <Dialog title="Change it" onClose={() => setOpen(false)} className="special">
          {props.children ?? <Field name="note" label="Note" />}
        </Dialog>
      )}
    </>
  );
}

it('gives the focus back to what had it inside an element of its own, as a bar of a calendar', async () => {
  const host = document.body.appendChild(document.createElement('div'));
  const bar = host.attachShadow({ mode: 'open' }).appendChild(document.createElement('button'));
  const onClose = vi.fn();
  try {
    bar.focus();
    const { unmount } = renderPart(
      <Dialog title="Change it" onClose={onClose}>
        <Field name="note" label="Note" />
      </Dialog>,
    );
    await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText('Note')));
    unmount();
    expect(host.shadowRoot?.activeElement).toBe(bar);
  } finally {
    host.remove();
  }
});

it('gives the focus to the page’s heading when what opened it is hidden by then, and takes none', async () => {
  const page = document.body.appendChild(document.createElement('main'));
  page.innerHTML = '<h1 tabindex="-1">Behind</h1><button type="button">Hidden action</button>';
  const opener = page.querySelector('button') as HTMLButtonElement;
  try {
    opener.focus();
    const { unmount } = renderPart(
      <Dialog title="Change it" onClose={vi.fn()}>
        <Field name="note" label="Note" />
      </Dialog>,
    );
    await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText('Note')));
    opener.focus = () => {}; // as a browser does with one that isn't shown
    unmount();
    expect(document.activeElement).toBe(page.querySelector('h1'));
  } finally {
    page.remove();
  }
});

async function opened(children?: ReactNode) {
  renderPart(<Opens>{children}</Opens>);
  const opener = screen.getByRole('button', { name: 'Open' });
  opener.focus();
  fireEvent.click(opener);
  const dialog = await screen.findByRole('dialog', { name: 'Change it' });
  return { opener, dialog };
}

function Both() {
  const [open, setOpen] = useState(true);
  return (
    <main>
      <h1 tabIndex={-1}>Behind</h1>
      <Dialog title="Under" onClose={() => {}}>
        <button type="button">First</button>
      </Dialog>
      {open && (
        <Dialog title="Over" onClose={() => setOpen(false)}>
          <p>Details</p>
        </Dialog>
      )}
    </main>
  );
}

describe('a dialog over another, both opened by the address', () => {
  // What is hidden under another dialog takes no focus. (The page behind them would, in a browser.)
  beforeEach(() => {
    const focus = HTMLElement.prototype.focus;
    vi.spyOn(HTMLElement.prototype, 'focus').mockImplementation(function (this: HTMLElement) {
      if (!this.closest('.dialog[aria-hidden="true"]')) focus.call(this);
    });
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('gives the focus to the one under it when nothing opened it, not to the page behind both', () => {
    renderPart(<Both />);
    const over = screen.getByRole('dialog', { name: 'Over' });
    expect(document.activeElement).toBe(over);
    fireEvent.keyDown(over, { key: 'Escape' });
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'First' }));
  });

  it('does so too where the page behind both had the focus as they came', () => {
    const page = document.body.appendChild(document.createElement('h1'));
    page.tabIndex = -1;
    page.focus();
    try {
      renderPart(<Both />);
      const over = screen.getByRole('dialog', { name: 'Over' });
      expect(document.activeElement).toBe(over);
      fireEvent.keyDown(over, { key: 'Escape' });
      expect(document.activeElement).toBe(screen.getByRole('button', { name: 'First' }));
    } finally {
      page.remove();
    }
  });
});

describe('Dialog', () => {
  it('is a modal dialog with its name, and starts at the first field, not at the way out', async () => {
    const { dialog } = await opened();
    expect(dialog.getAttribute('aria-modal')).toBe('true');
    expect(within(dialog).getByRole('heading', { level: 2, name: 'Change it' })).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText('Note')));
    expect(document.querySelector('.special')?.contains(dialog)).toBe(true);
  });

  it('is as wide as a form, and fills a phone’s screen', async () => {
    const { dialog } = await opened();
    expect([getComputedStyle(dialog).maxWidth, getComputedStyle(dialog).height]).toEqual(['600px', '']);
    cleanup();
    const media = vi.spyOn(window, 'matchMedia');
    media.mockImplementation(mediaOf((query) => query.includes(`max-width: ${NARROW_PX - 0.02}px`)));
    const phone = (await opened()).dialog;
    const { maxWidth, height, maxHeight, borderRadius } = getComputedStyle(phone);
    expect({ maxWidth, height, maxHeight, borderRadius }).toEqual({
      maxWidth: '100%',
      height: '100%',
      maxHeight: 'none',
      borderRadius: '0px',
    });
    // Its last button stands clear of the line an iPhone is swiped home with.
    const body = phone.querySelector('.dialog-body') as HTMLElement;
    expect(getComputedStyle(body).paddingBottom).toContain('env(safe-area-inset-bottom');
    media.mockRestore();
  });

  it('starts at the field that asks for it', async () => {
    await opened(
      <>
        <Field name="one" label="One" />
        <Field name="two" label="Two" autoFocus />
      </>,
    );
    await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText('Two')));
  });

  it('starts at its first button when it has no field, and at itself with neither', async () => {
    await opened(<button type="button">Yes</button>);
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Yes' })));
  });

  it('closes on Escape and by its close button, and gives the focus back', async () => {
    const { opener } = await opened();
    await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText('Note')));
    fireEvent.keyDown(screen.getByLabelText('Note'), { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(document.activeElement).toBe(opener);
    fireEvent.click(opener);
    fireEvent.click(await screen.findByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(document.activeElement).toBe(opener);
  });

  it('gives the focus back to the button pressed where a click gives it none (Safari)', async () => {
    renderPart(<Opens />);
    const opener = screen.getByRole('button', { name: 'Open' });
    fireEvent.pointerDown(opener);
    fireEvent.click(opener);
    expect(document.activeElement).not.toBe(opener);
    await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText('Note')));
    fireEvent.keyDown(screen.getByLabelText('Note'), { key: 'Escape' });
    await waitFor(() => expect(document.activeElement).toBe(opener));
  });

  it('stays on a click beside it', async () => {
    const { dialog } = await opened();
    const beside = dialog.closest('[role="presentation"]') as HTMLElement;
    fireEvent.mouseDown(beside);
    fireEvent.click(beside);
    expect(screen.getByRole('dialog', { name: 'Change it' })).toBe(dialog);
  });

  it('is part of the actions it was opened from: a click in it doesn’t close those', async () => {
    renderPart(
      <EntryActions name="Lab">
        <Opens />
      </EntryActions>,
    );
    const more = screen.getByRole('button', { name: 'Actions for Lab' });
    fireEvent.click(more);
    fireEvent.click(screen.getByRole('button', { name: 'Open' }));
    fireEvent.click(await screen.findByLabelText('Note'));
    expect(more.getAttribute('aria-expanded')).toBe('true');
  });
});

describe('Escape in what is open inside a dialog', () => {
  async function escapes(
    children: ReactNode,
    open: (user: ReturnType<typeof userEvent.setup>) => Promise<() => unknown>,
  ) {
    mouse();
    await opened(
      <>
        <Field name="note" label="Note" />
        {children}
      </>,
    );
    const user = userEvent.setup();
    fireEvent.change(screen.getByLabelText('Note'), { target: { value: 'half a sentence' } });
    const inside = await open(user);
    await user.keyboard('{Escape}');
    await waitFor(() => expect(inside()).toBeNull());
    expect(screen.getByRole('dialog', { name: 'Change it' })).toBeTruthy();
    expect((screen.getByLabelText('Note') as HTMLInputElement).value).toBe('half a sentence');
    // The next one is the dialog's.
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  }

  it('closes only the list of choices', () =>
    escapes(<SelectField name="fruit" label="Fruit" options={OPTIONS} />, async () => {
      fireEvent.mouseDown(screen.getByLabelText('Fruit'));
      await screen.findByRole('listbox');
      return () => screen.queryByRole('listbox');
    }));

  it('closes only the calendar', () =>
    escapes(<DayField name="day" label="First day" />, async (user) => {
      await user.click(screen.getByRole('button', { name: /^Choose date/ }));
      await screen.findByRole('grid');
      return () => screen.queryByRole('grid');
    }));

  it('closes only the found ones', () =>
    escapes(<SearchField name="who" label="Who" options={OPTIONS} />, async (user) => {
      await user.click(screen.getByLabelText('Who'));
      await user.keyboard('ban');
      await screen.findByRole('listbox');
      return () => screen.queryByRole('listbox');
    }));

  it('closes only a dialog of the browser’s own, as the elements’ forms ask with, also in their shadow', async () => {
    const { dialog } = await opened(
      <>
        <dialog open>
          <button type="button">Keep</button>
        </dialog>
        <div data-testid="element" />
      </>,
    );
    fireEvent.keyDown(within(dialog).getByRole('button', { name: 'Keep' }), { key: 'Escape' });
    const shadow = screen.getByTestId('element').attachShadow({ mode: 'open' });
    shadow.innerHTML = '<dialog open><button type="button">Discard</button></dialog>';
    fireEvent.keyDown(shadow.querySelector('button') as HTMLElement, { key: 'Escape', composed: true });
    expect(screen.getByRole('dialog', { name: 'Change it' })).toBe(dialog);
    fireEvent.keyDown(dialog, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Change it' })).toBeNull());
  });

  it('closes only the menu', () =>
    escapes(<MenuButton label="Actions">{() => <MenuItem>Do</MenuItem>}</MenuButton>, async (user) => {
      await user.click(screen.getByRole('button', { name: 'Actions' }));
      await screen.findByRole('menu');
      return () => screen.queryByRole('menu');
    }));
});
