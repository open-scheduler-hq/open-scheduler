/**
 * A plugin's dialog where the app runs its action itself (`usePluginDialogs`): the app's own, in its look, and else what
 * the elements' does (`openDialog`; js/elements/test/dialog.test.ts asks the same of that one).
 */
import type { DialogOptions } from '@open-scheduler/core';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { StrictMode } from 'react';
import { describe, expect, it } from 'vitest';
import { usePluginDialogs } from '../src/plugins/dialog';
import { addSheet, removeSheets } from './css';
import { renderPart } from './part';

type Open = (options: DialogOptions) => Promise<string | null>;

function Host({ gives }: { gives(open: Open): void }) {
  const { dialog, dialogs } = usePluginDialogs();
  gives(dialog);
  return (
    <>
      <button type="button">Opens it</button>
      {dialogs}
    </>
  );
}

/** A page that opens such dialogs with `open`, from its button. */
function page() {
  let dialog: Open = () => Promise.reject(new Error('not drawn yet'));
  const gives = (given: Open) => {
    dialog = given;
  };
  const { unmount } = renderPart(
    <StrictMode>
      <Host gives={gives} />
    </StrictMode>,
  );
  const opener = screen.getByRole('button', { name: 'Opens it' });
  opener.focus();
  const open = (options: Partial<DialogOptions> = {}) => {
    let answer: Promise<string | null> = Promise.resolve(null);
    act(() => {
      answer = dialog({ title: 'T', actions: [], ...options });
    });
    return answer;
  };
  return { open, opener, unmount };
}

const shown = () => screen.getByRole('dialog');
const bodyOf = (dialog: HTMLElement) => dialog.querySelector('.os-plugin-dialog') as HTMLElement;
const field = (name: string) => {
  const label = document.createElement('label');
  label.append(name, document.createElement('input'));
  return label;
};
const BACK = { id: 'back', text: 'Back' };
const ADD = { id: 'add', text: 'Add', primary: true };

describe('a plugin’s dialog', () => {
  it('shows its title, body and buttons as text, and the nodes it’s given as they are', () => {
    const input = document.createElement('input');
    void page().open({
      title: '<b>Comments</b>',
      body: ['<i>First</i>', input, 'Second'],
      actions: [{ id: 'close', text: '<u>Close</u>' }],
    });
    expect(screen.getByRole('dialog', { name: '<b>Comments</b>' })).toBeTruthy();
    expect([...bodyOf(shown()).children].map((part) => part.textContent || part)).toEqual([
      '<i>First</i>',
      input,
      'Second',
    ]);
    expect(within(shown()).getByRole('button', { name: '<u>Close</u>' })).toBeTruthy();
    expect(shown().querySelector('b, i, u')).toBeNull();
  });

  it('takes one string, one node or a fragment as its body, or none', async () => {
    const { open } = page();
    const list = document.createElement('ul');
    const fragment = document.createDocumentFragment();
    fragment.append(document.createElement('hr'), 'and text');
    for (const [body, html] of [
      ['Only this', '<p>Only this</p>'],
      [list, '<ul></ul>'],
      [fragment, '<hr>and text'],
      [undefined, ''],
    ] as const) {
      const answer = open(body === undefined ? {} : { body });
      expect(bodyOf(shown()).innerHTML).toBe(html);
      fireEvent.keyDown(shown(), { key: 'Escape' });
      await answer;
    }
  });

  it('answers the id of the action pressed, and goes; the primary one stands at the right end', async () => {
    const { open } = page();
    for (const [name, id] of [
      ['Add', 'add'],
      ['Back', 'back'],
    ] as const) {
      const answer = open({ actions: [ADD, { id: 'more', text: 'More' }, BACK] });
      // The row runs from the right (ui/actions.tsx).
      const row = within(shown().querySelector('.actions') as HTMLElement).getAllByRole('button');
      expect(row.map((button) => button.textContent)).toEqual(['Add', 'Back', 'More']);
      fireEvent.click(within(shown()).getByRole('button', { name }));
      expect(await answer).toBe(id);
      expect(screen.queryByRole('dialog')).toBeNull();
    }
  });

  it('answers null when it closes otherwise: by Escape, by its close button, with its page', async () => {
    const { open, unmount } = page();
    const escaped = open({ actions: [ADD] });
    fireEvent.keyDown(shown(), { key: 'Escape' });
    expect(await escaped).toBeNull();
    expect(screen.queryByRole('dialog')).toBeNull();
    const closed = open({ actions: [ADD] });
    fireEvent.click(within(shown()).getByRole('button', { name: 'Close' }));
    expect(await closed).toBeNull();
    const left = open({ actions: [ADD] });
    unmount();
    expect(await left).toBeNull();
    expect(await open()).toBeNull(); // one that comes too late, after a slow answer
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('leaves the buttons in its body to their own handlers: none of them answers it, not even a submit button', async () => {
    const user = userEvent.setup();
    let copies = 0;
    const copy = document.createElement('button'); // no type: in the dialog's form, it would submit it
    copy.textContent = 'Copy';
    copy.addEventListener('click', () => {
      copies += 1;
    });
    const send = document.createElement('button');
    send.type = 'submit';
    send.textContent = 'Send';
    const nested = document.createElement('div');
    nested.append(document.createElement('button'));
    const answer = page().open({ body: [copy, send, nested], actions: [ADD] });
    expect([copy.type, nested.querySelector('button')?.type, send.type]).toEqual(['button', 'button', 'submit']);
    await user.click(copy);
    expect(copies).toBe(1);
    await user.click(send);
    expect(shown()).toBeTruthy();
    await user.click(within(shown()).getByRole('button', { name: 'Add' }));
    expect(await answer).toBe('add');
  });

  it('answers the primary action at Enter in a field, whatever the field holds, and stays open without one', async () => {
    const user = userEvent.setup();
    const { open } = page();
    const required = field('Name');
    (required.querySelector('input') as HTMLInputElement).required = true;
    const answer = open({ body: [document.createElement('button'), required], actions: [BACK, ADD] });
    await user.type(within(shown()).getByLabelText('Name'), '{Enter}');
    expect(await answer).toBe('add');
    const second = open({ body: field('Name'), actions: [BACK] });
    await user.type(within(shown()).getByLabelText('Name'), '{Enter}');
    expect(shown()).toBeTruthy();
    fireEvent.click(within(shown()).getByRole('button', { name: 'Back' }));
    expect(await second).toBe('back');
  });

  it('starts at its first field and gives the focus back to what opened it', async () => {
    const { open, opener } = page();
    const answer = open({ body: ['Which one?', field('Name')], actions: [BACK, ADD] });
    await waitFor(() => expect(document.activeElement).toBe(within(shown()).getByLabelText('Name')));
    fireEvent.click(within(shown()).getByRole('button', { name: 'Back' }));
    await answer;
    expect(document.activeElement).toBe(opener);
  });

  it('may open another over it, each with its own answer', async () => {
    const { open } = page();
    const under = open({ title: 'Under', actions: [ADD] });
    const over = open({ title: 'Over', actions: [BACK] });
    fireEvent.click(within(screen.getByRole('dialog', { name: 'Over' })).getByRole('button', { name: 'Back' }));
    expect(await over).toBe('back');
    fireEvent.click(within(screen.getByRole('dialog', { name: 'Under' })).getByRole('button', { name: 'Add' }));
    expect(await under).toBe('add');
  });

  it('gives the plugin’s plain controls the app’s look: a field as wide as the dialog, a box before its text', () => {
    addSheet().append(':root { --mui-palette-control-border: #888888; }');
    try {
      const box = field('Only mine');
      box.prepend(box.querySelector('input') as HTMLInputElement);
      (box.querySelector('input') as HTMLInputElement).type = 'checkbox';
      void page().open({ body: [field('Name'), box], actions: [ADD] });
      const text = getComputedStyle(within(shown()).getByLabelText('Name'));
      expect([text.width, text.paddingLeft, text.borderLeftWidth]).toEqual(['100%', '12px', '1px']);
      expect(getComputedStyle(within(shown()).getByLabelText('Only mine')).width).not.toBe('100%');
      expect(getComputedStyle(box).display).toBe('flex');
    } finally {
      removeSheets();
    }
  });
});
