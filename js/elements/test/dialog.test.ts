// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openDialog, openSheet } from '../src/dialog';

describe('openDialog', () => {
  let root: ShadowRoot;

  beforeEach(() => {
    const host = document.createElement('div');
    document.body.append(host);
    root = host.attachShadow({ mode: 'open' });
  });

  afterEach(() => {
    document.body.replaceChildren();
  });

  function dialog(): HTMLDialogElement {
    const found = root.querySelector('dialog');
    if (!found) throw new Error('no dialog');
    return found;
  }

  function submit(): void {
    dialog()
      .querySelector('form')
      ?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  }

  it('shows its title, body and buttons as text, and the nodes it’s given as they are', () => {
    const input = document.createElement('input');
    void openDialog(root, {
      title: '<b>Comments</b>',
      body: ['<i>First</i>', input, 'Second'],
      actions: [{ id: 'close', text: '<u>Close</u>' }],
    });
    expect(dialog().open).toBe(true);
    expect(dialog().querySelector('h2')?.textContent).toBe('<b>Comments</b>');
    expect([...dialog().querySelectorAll('.os-dialog-body p')].map((p) => p.textContent)).toEqual([
      '<i>First</i>',
      'Second',
    ]);
    expect(dialog().querySelector('.os-dialog-body input')).toBe(input);
    expect(dialog().querySelector('button')?.textContent).toBe('<u>Close</u>');
    expect(dialog().querySelector('b, i, u')).toBeNull();
    expect(dialog().getAttribute('aria-labelledby')).toBe(dialog().querySelector('h2')?.id);
  });

  it('takes one string or one node as its body', () => {
    void openDialog(root, { title: 'T', body: 'Only this', actions: [] });
    expect(dialog().querySelector('.os-dialog-body')?.textContent).toBe('Only this');
    dialog().close();
    const list = document.createElement('ul');
    void openDialog(root, { title: 'T', body: list, actions: [] });
    expect(dialog().querySelector('.os-dialog-body ul')).toBe(list);
  });

  it('starts on the button that asks for it, which Enter then presses; else on the first', () => {
    void openDialog(root, {
      title: 'T',
      actions: [
        { id: 'cancel', text: 'Cancel' },
        { id: 'move', text: 'Move', primary: true, focused: true },
      ],
    });
    const marked = [...dialog().querySelectorAll('button')].map((button) => button.autofocus);
    expect(marked).toEqual([false, true]);
  });

  it('answers the id of the action clicked, and goes', async () => {
    const answer = openDialog(root, {
      title: 'T',
      actions: [
        { id: 'back', text: 'Back' },
        { id: 'add', text: 'Add', primary: true },
      ],
    });
    const buttons = [...dialog().querySelectorAll('button')];
    expect(buttons.map((b) => [b.textContent, b.type])).toEqual([
      ['Back', 'button'],
      ['Add', 'submit'],
    ]);
    buttons[1]?.click();
    expect(await answer).toBe('add');
    expect(root.querySelector('dialog')).toBeNull();
  });

  it('answers null when it closes otherwise, e.g. with Escape', async () => {
    const answer = openDialog(root, { title: 'T', actions: [{ id: 'ok', text: 'OK' }] });
    dialog().close();
    expect(await answer).toBeNull();
    expect(root.querySelector('dialog')).toBeNull();
  });

  it('leaves the buttons in its body to their own handlers: none of them answers it, not even a submit button', async () => {
    let copies = 0;
    const copy = document.createElement('button'); // no type: in the dialog's form, it would submit it
    copy.textContent = 'Copy';
    copy.addEventListener('click', () => copies++);
    const send = document.createElement('button');
    send.type = 'submit';
    send.textContent = 'Send';
    const nested = document.createElement('div');
    nested.append(document.createElement('button'));
    const answer = openDialog(root, {
      title: 'T',
      body: [copy, send, nested],
      actions: [{ id: 'add', text: 'Add', primary: true }],
    });
    expect([copy.type, nested.querySelector('button')?.type, send.type]).toEqual(['button', 'button', 'submit']);
    copy.click();
    expect(copies).toBe(1);
    dialog().querySelector('form')?.requestSubmit(send);
    expect(dialog().open).toBe(true);
    submit(); // Enter in a field
    expect(await answer).toBe('add');
  });

  it('answers the primary action when its form is submitted (Enter), and stays open without one', async () => {
    const answer = openDialog(root, {
      title: 'T',
      body: document.createElement('input'),
      actions: [
        { id: 'back', text: 'Back' },
        { id: 'add', text: 'Add', primary: true },
      ],
    });
    submit();
    expect(await answer).toBe('add');
    const second = openDialog(root, { title: 'T', actions: [{ id: 'back', text: 'Back' }] });
    submit();
    expect(dialog().open).toBe(true);
    dialog().close();
    expect(await second).toBeNull();
  });
});

describe('openSheet', () => {
  let root: ShadowRoot;

  beforeEach(() => {
    const host = document.createElement('div');
    document.body.append(host);
    root = host.attachShadow({ mode: 'open' });
  });

  afterEach(() => {
    document.body.replaceChildren();
  });

  it('holds the element in a modal dialog until close(), then goes', async () => {
    const element = document.createElement('section');
    const sheet = openSheet(root, element);
    const dialog = root.querySelector<HTMLDialogElement>('dialog.os-sheet');
    expect(dialog?.open).toBe(true);
    expect(dialog?.contains(element)).toBe(true);
    sheet.close();
    await sheet.closed;
    expect(root.querySelector('dialog')).toBeNull();
    sheet.close(); // again: nothing
  });

  it('is named by its label, for assistive technology', () => {
    openSheet(root, document.createElement('section'), undefined, 'New booking');
    expect(root.querySelector('dialog.os-sheet')?.getAttribute('aria-label')).toBe('New booking');
  });

  it('closes on Escape', async () => {
    const sheet = openSheet(root, document.createElement('section'));
    root.querySelector('dialog')?.dispatchEvent(new Event('cancel', { cancelable: true }));
    await sheet.closed;
    expect(root.querySelector('dialog')).toBeNull();
  });

  it('covers a narrow view’s box, clipped to the window (M5 spec §16.1)', () => {
    const view = document.createElement('div');
    document.body.append(view);
    view.getBoundingClientRect = () =>
      ({ left: -10, top: 40, right: 380, bottom: 1200, width: 390, height: 1160 }) as DOMRect;
    vi.stubGlobal('innerWidth', 390);
    vi.stubGlobal('innerHeight', 844);
    try {
      openSheet(root, document.createElement('section'), view);
      const dialog = root.querySelector<HTMLDialogElement>('dialog.os-sheet');
      expect(dialog?.classList.contains('os-sheet-cover')).toBe(true);
      expect([dialog?.style.left, dialog?.style.top, dialog?.style.width, dialog?.style.height]).toEqual([
        '0px',
        '40px',
        '380px',
        '804px',
      ]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('takes the window’s height when only a sliver of the view shows, scrolled mostly off the screen', () => {
    const view = document.createElement('div');
    document.body.append(view);
    view.getBoundingClientRect = () =>
      ({ left: 0, top: -2000, right: 390, bottom: 120, width: 390, height: 2120 }) as DOMRect;
    vi.stubGlobal('innerWidth', 390);
    vi.stubGlobal('innerHeight', 844);
    try {
      openSheet(root, document.createElement('section'), view);
      const dialog = root.querySelector<HTMLDialogElement>('dialog.os-sheet');
      expect([dialog?.style.left, dialog?.style.top, dialog?.style.width, dialog?.style.height]).toEqual([
        '0px',
        '0px',
        '390px',
        '844px',
      ]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('follows the view while open: a rotated phone or a resized view moves the sheet', async () => {
    const view = document.createElement('div');
    document.body.append(view);
    let box = { left: 0, top: 0, right: 390, bottom: 844, width: 390, height: 844 };
    view.getBoundingClientRect = () => box as DOMRect;
    const observers: { callback: ResizeObserverCallback; targets: Element[]; connected: boolean }[] = [];
    vi.stubGlobal(
      'ResizeObserver',
      class {
        readonly entry: (typeof observers)[number];
        constructor(callback: ResizeObserverCallback) {
          this.entry = { callback, targets: [], connected: true };
          observers.push(this.entry);
        }
        observe(target: Element) {
          this.entry.targets.push(target);
        }
        unobserve() {}
        disconnect() {
          this.entry.connected = false;
        }
      },
    );
    vi.stubGlobal('innerWidth', 390);
    vi.stubGlobal('innerHeight', 844);
    const size = (dialog: HTMLDialogElement | null) => [dialog?.style.width, dialog?.style.height];
    try {
      const sheet = openSheet(root, document.createElement('section'), view);
      const dialog = root.querySelector<HTMLDialogElement>('dialog.os-sheet');
      expect(size(dialog)).toEqual(['390px', '844px']);
      // The phone turns: the window and the view are wide and low now.
      box = { left: 0, top: 0, right: 844, bottom: 390, width: 844, height: 390 };
      vi.stubGlobal('innerWidth', 844);
      vi.stubGlobal('innerHeight', 390);
      window.dispatchEvent(new Event('resize'));
      expect(size(dialog)).toEqual(['844px', '390px']);
      // The view alone changes (the page's layout moved it): its observer says so.
      box = { left: 0, top: 100, right: 600, bottom: 390, width: 600, height: 290 };
      const watching = observers.filter((entry) => entry.targets.includes(view) && entry.connected);
      expect(watching).toHaveLength(1);
      watching[0]?.callback([], {} as ResizeObserver);
      expect([dialog?.style.top, ...size(dialog)]).toEqual(['100px', '600px', '290px']);
      sheet.close();
      await sheet.closed;
      expect(watching[0]?.connected).toBe(false);
      box = { left: 0, top: 0, right: 10, bottom: 10, width: 10, height: 10 };
      window.dispatchEvent(new Event('resize'));
      expect(size(dialog)).toEqual(['600px', '290px']); // closed: left alone
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('stays the centred sheet over a wide view', () => {
    openSheet(root, document.createElement('section'));
    const dialog = root.querySelector<HTMLDialogElement>('dialog.os-sheet');
    expect(dialog?.classList.contains('os-sheet-cover')).toBe(false);
    expect(dialog?.style.width).toBe('');
  });
});
