// @vitest-environment happy-dom
/**
 * The ways out of the form a view opens in a sheet (`openBookingForm`): Escape and the form's own Close ask before what
 * was entered goes, as the app's dialogs do; the view's own close, and a save, don't.
 */
import { defaultRegistry } from '@open-scheduler/core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openBookingForm } from '../src/form/open';
import type { FormContext } from '../src/form/os-booking-form';

/** The form as the sheet sees it. */
class FakeForm extends HTMLElement {
  edited = false;
  saving = false;
}

describe('leaving a view’s form', () => {
  let root: ShadowRoot;

  beforeEach(() => {
    if (!customElements.get('os-booking-form')) customElements.define('os-booking-form', FakeForm);
    const host = document.createElement('div');
    document.body.append(host);
    root = host.attachShadow({ mode: 'open' });
  });
  afterEach(() => document.body.replaceChildren());

  function open(locale = 'en') {
    const sheet = openBookingForm({
      host: root,
      locale,
      theme: 'light',
      registry: defaultRegistry,
      context: {} as FormContext,
      request: { draft: {} },
      saved: () => undefined,
      deleted: () => undefined,
      seriesSaved: () => undefined,
      seriesDeleted: () => undefined,
      failed: () => undefined,
    });
    return { sheet, form: sheet.form as FakeForm };
  }

  const isOpen = () => root.querySelector('dialog.os-sheet') !== null;
  const question = () => root.querySelector('dialog.os-dialog');
  const answer = async (text: string) => {
    const buttons = [...(question()?.querySelectorAll('button') ?? [])];
    buttons.find((button) => button.textContent === text)?.click();
    await new Promise((done) => setTimeout(done, 0));
  };
  const pressEscape = () => {
    const event = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true, composed: true });
    root.querySelector('dialog.os-sheet')?.firstElementChild?.dispatchEvent(event);
    return event;
  };
  /** Escape with the focus on nothing, as after the focused button was disabled: the key goes to the page. */
  const pressOnPage = (more: KeyboardEventInit = {}) => {
    const event = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true, ...more });
    document.body.dispatchEvent(event);
    return event;
  };
  const ways: Record<string, (form: FakeForm) => void> = {
    Escape: () => void pressEscape(),
    'Escape while nothing has the focus': () => void pressOnPage(),
    'the browser’s own close request, as Back on Android': () =>
      void root.querySelector('dialog.os-sheet')?.dispatchEvent(new Event('cancel', { cancelable: true })),
    'the form’s Close': (form) => void form.dispatchEvent(new CustomEvent('os-close')),
  };

  it.each(Object.keys(ways))('closes at once with %s where nothing was entered', (way) => {
    const { form } = open();
    ways[way]?.(form);
    expect([isOpen(), question()]).toEqual([false, null]);
  });

  it.each(Object.keys(ways))('asks with %s before what was entered goes', async (way) => {
    const { form } = open();
    form.edited = true;
    ways[way]?.(form);
    expect(isOpen()).toBe(true);
    expect(question()?.querySelector('h2')?.textContent).toBe('Discard your changes?');
    ways[way]?.(form); // asked already
    expect(root.querySelectorAll('dialog.os-dialog')).toHaveLength(1);
    await answer('Keep editing');
    expect([isOpen(), question()]).toEqual([true, null]);
    ways[way]?.(form);
    await answer('Discard');
    expect([isOpen(), question()]).toEqual([false, null]);
  });

  it('keeps Escape from the browser, whose second one in a row would close the sheet unasked', () => {
    const { form } = open();
    form.edited = true;
    expect(pressEscape().defaultPrevented).toBe(true);
  });

  it('keeps an Escape on the page from the browser too, but not one for a dialog over the sheet', async () => {
    const { form } = open();
    form.edited = true;
    expect(pressOnPage({ isComposing: true }).defaultPrevented).toBe(false); // it ends what an IME composes
    expect(question()).toBeNull();
    expect(pressOnPage().defaultPrevented).toBe(true);
    expect(pressOnPage().defaultPrevented).toBe(false); // the browser closes the question with it
    await answer('Keep editing');
    const own = document.createElement('dialog');
    form.attachShadow({ mode: 'open' }).append(own);
    own.showModal();
    expect(pressOnPage().defaultPrevented).toBe(false);
    expect(question()).toBeNull();
  });

  it.each(['the page’s own dialog', 'another view’s sheet'])('leaves an Escape on the page to %s over it', (which) => {
    open();
    const other = document.createElement('dialog');
    const holder = document.body.appendChild(document.createElement('div'));
    (which === 'the page’s own dialog' ? holder : holder.attachShadow({ mode: 'open' })).append(other);
    // What the browser shows on top, which a test's page without a layout can't tell.
    const shown = (top: Element | null) => (_x: number, _y: number) => top;
    const hits = (top: Element) => {
      const within = top.getRootNode();
      document.elementFromPoint = shown(within instanceof ShadowRoot ? within.host : top);
      if (within instanceof ShadowRoot) within.elementFromPoint = shown(top);
    };
    try {
      hits(other);
      expect([pressOnPage().defaultPrevented, isOpen()]).toEqual([false, true]);
      hits(root.querySelector('dialog.os-sheet')?.firstElementChild as Element);
      expect([pressOnPage().defaultPrevented, isOpen()]).toEqual([true, false]);
    } finally {
      Reflect.deleteProperty(document, 'elementFromPoint');
    }
  });

  it('no longer takes the page’s Escape once it is gone, also when it went with its view', async () => {
    const { sheet } = open();
    sheet.close();
    await sheet.closed;
    expect(pressOnPage().defaultPrevented).toBe(false);
    open().form.edited = true;
    document.body.replaceChildren();
    expect(pressOnPage().defaultPrevented).toBe(false);
  });

  it('leaves an Escape alone that is for something else on the page', () => {
    open();
    const other = document.body.appendChild(document.createElement('input'));
    const event = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    other.dispatchEvent(event);
    expect([event.defaultPrevented, isOpen()]).toEqual([false, true]);
  });

  it('leaves an Escape alone that ends what an IME composes', () => {
    const { form } = open();
    const event = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true, isComposing: true });
    form.dispatchEvent(event);
    expect([event.defaultPrevented, isOpen()]).toEqual([false, true]);
  });

  it('leaves an Escape alone that something in the form took, such as a list it closed', () => {
    const { form } = open();
    const inner = document.createElement('input');
    form.append(inner);
    inner.addEventListener('keydown', (event) => event.preventDefault());
    inner.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    expect(isOpen()).toBe(true);
  });

  it('leaves an Escape alone that answers a dialog of the form’s own', () => {
    const { form } = open();
    const asked = document.createElement('dialog');
    form.append(asked);
    asked.showModal();
    asked.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    expect(isOpen()).toBe(true);
  });

  it('stays while what was entered is saved', () => {
    const { form } = open();
    Object.assign(form, { edited: true, saving: true });
    for (const way of Object.values(ways)) way(form);
    expect([isOpen(), question()]).toEqual([true, null]);
  });

  it('goes unasked when it was saved, or when the view closes it, and its question with it', async () => {
    const saved = open();
    saved.form.edited = true;
    saved.form.dispatchEvent(new CustomEvent('os-booking-saved', { detail: {} }));
    expect([isOpen(), question()]).toEqual([false, null]);
    const closed = open();
    closed.form.edited = true;
    pressEscape();
    closed.sheet.close();
    await closed.sheet.closed;
    expect([isOpen(), question()]).toEqual([false, null]);
  });

  it('asks in the view’s language', () => {
    const { form } = open('de');
    form.edited = true;
    pressEscape();
    expect(question()?.textContent).toBe('Änderungen verwerfen?Weiter bearbeitenVerwerfen');
  });
});
