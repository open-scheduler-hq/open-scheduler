/**
 * The dialog `<os-timeline>` opens for plugins (M4 spec §10.3): a modal `<dialog>` with a title, a body and a row of
 * buttons. Strings go in with `textContent`, so nothing in them is read as HTML; nodes, which the plugin built, go in
 * as they are, so a plugin can ask for input and read it once the dialog answers.
 */
import type { DialogOptions } from '@open-scheduler/core';

let dialogs = 0;

/**
 * Opens the dialog in `host` and answers the id of the action whose button closed it, the primary action's when the
 * form is submitted (Enter in a field), or `null` when it closes any other way (Escape). Buttons in the body are the
 * plugin's: they run its handlers and never answer the dialog (one without a type is made a plain button). `signal`
 * takes it away unanswered; aborted already, nothing opens.
 */
export function openDialog(
  host: ShadowRoot | HTMLElement,
  options: DialogOptions,
  signal?: AbortSignal,
): Promise<string | null> {
  if (signal?.aborted) return Promise.resolve(null);
  const document = host.ownerDocument ?? globalThis.document;
  const dialog = document.createElement('dialog');
  dialog.className = 'os-dialog';
  const title = document.createElement('h2');
  title.id = `os-dialog-title-${++dialogs}`;
  title.textContent = options.title;
  dialog.setAttribute('aria-labelledby', title.id);
  const form = document.createElement('form');
  form.method = 'dialog';
  const body = document.createElement('div');
  body.className = 'os-dialog-body';
  const parts: readonly (string | Node)[] = options.body === undefined ? [] : [options.body].flat();
  for (const part of parts) {
    if (typeof part !== 'string') {
      plainButtons(part);
      body.append(part);
      continue;
    }
    const paragraph = document.createElement('p');
    paragraph.textContent = part;
    body.append(paragraph);
  }
  const buttons = document.createElement('div');
  buttons.className = 'os-dialog-buttons';
  let answer: string | null = null;
  let primaryButton: HTMLButtonElement | undefined;
  for (const action of options.actions) {
    const button = document.createElement('button');
    if (action.primary) primaryButton ??= button;
    button.type = action.primary ? 'submit' : 'button';
    button.className = action.primary ? 'os-dialog-primary' : 'os-dialog-action';
    button.textContent = action.text;
    button.autofocus = action.focused === true;
    button.addEventListener('click', (event) => {
      event.preventDefault();
      answer = action.id;
      dialog.close();
    });
    buttons.append(button);
  }
  form.append(title, body, buttons);
  dialog.append(form);
  const primary = options.actions.find((action) => action.primary);
  return new Promise((resolve) => {
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      // Enter in a field answers with the primary action (none: it stays open); a submit button of the plugin's doesn't.
      const submitter = (event as SubmitEvent).submitter ?? null;
      if (!primary || (submitter !== null && submitter !== primaryButton)) return;
      answer = primary.id;
      dialog.close();
    });
    dialog.addEventListener(
      'close',
      () => {
        dialog.remove();
        resolve(answer);
      },
      { once: true },
    );
    signal?.addEventListener('abort', () => dialog.close(), { once: true });
    host.append(dialog);
    dialog.showModal();
  });
}

/** A button without a type of its own submits the form it's in: in the dialog's body, it's a plain button. */
function plainButtons(node: Node): void {
  const buttons: Element[] = node.nodeName === 'BUTTON' ? [node as Element] : [];
  if ('querySelectorAll' in node) buttons.push(...(node as ParentNode).querySelectorAll('button'));
  for (const button of buttons) if (!button.hasAttribute('type')) button.setAttribute('type', 'button');
}

/** A sheet `openSheet` put up: `closed` settles once it's gone, however it closed. */
export interface Sheet {
  readonly closed: Promise<void>;
  /** Closes it; once it's closed, does nothing. */
  close(): void;
  /** Another name for assistive technology: what it shows has changed. */
  rename(label: string): void;
}

/**
 * Puts `element` in a modal `<dialog>` in `host` (M5 spec §6), e.g. a booking form: `close()` takes it away, and Escape
 * calls `leave`, by default the same. Whatever the element shows decides its size; the dialog only frames it. `label`
 * names it for assistive technology: a title inside the element's shadow root can't (`aria-labelledby` doesn't cross
 * it).
 */
export function openSheet(
  host: ShadowRoot | HTMLElement,
  element: HTMLElement,
  cover?: Element,
  label?: string,
  leave?: () => void,
): Sheet {
  const document = host.ownerDocument ?? globalThis.document;
  const dialog = document.createElement('dialog');
  dialog.className = 'os-sheet';
  if (label) dialog.setAttribute('aria-label', label);
  dialog.append(element);
  let open = true;
  const closed = new Promise<void>((resolve) => {
    dialog.addEventListener(
      'close',
      () => {
        open = false;
        dialog.remove();
        resolve();
      },
      { once: true },
    );
  });
  const close = (): void => {
    if (open) dialog.close();
  };
  // Escape, made explicit so every way out goes through `leave`. The key itself: the browser gives `cancel` only to the
  // first of two in a row, and closes the dialog at the second. Not one that something in the element took, nor one for
  // a dialog of the element's own.
  const left = (event: Event): void => {
    event.preventDefault();
    (leave ?? close)();
  };
  const isEscape = (event: KeyboardEvent): boolean =>
    event.key === 'Escape' && !event.isComposing && !event.defaultPrevented;
  dialog.addEventListener('keydown', (event) => {
    const path = event.composedPath();
    const inside = path.slice(0, path.indexOf(dialog));
    if (isEscape(event) && !inside.some((node) => (node as Element).localName === 'dialog')) left(event);
  });
  // The key goes to the page while nothing has the focus: a button that had it is disabled, as "Save" while it saves.
  const pressedOnPage = (event: KeyboardEvent): void => {
    const nowhere = event.target === document.body || event.target === document.documentElement;
    if (!nowhere || !dialog.isConnected || !isEscape(event)) return;
    const over = [host, element, element.shadowRoot].flatMap((root) => [...(root?.querySelectorAll('dialog') ?? [])]);
    if (!over.some((other) => other !== dialog && other.open) && !isCovered(dialog)) left(event);
  };
  document.addEventListener('keydown', pressedOnPage);
  void closed.then(() => document.removeEventListener('keydown', pressedOnPage));
  // Any other request to close it, such as Back on Android.
  dialog.addEventListener('cancel', left);
  host.append(dialog);
  dialog.showModal();
  if (cover) {
    const stop = followBox(dialog, cover);
    void closed.then(stop);
  }
  return { closed, close, rename: (name) => dialog.setAttribute('aria-label', name) };
}

/**
 * Whether a modal dialog opened after `dialog` is over it, wherever in the page: the page's own, or another view's
 * sheet. The browser has no list of them, but nothing in `dialog` can be hit then. Its middle and its corners are
 * tried, since what isn't modal, such as a message of the page's, covers only a part of it.
 */
function isCovered(dialog: HTMLDialogElement): boolean {
  const { left, top, width, height } = dialog.getBoundingClientRect();
  const places = [
    [0.5, 0.5],
    [0.1, 0.1],
    [0.9, 0.1],
    [0.1, 0.9],
    [0.9, 0.9],
  ] as const;
  const hit = places
    .map(([x, y]) => elementAt(dialog.ownerDocument, left + x * width, top + y * height))
    .filter((element) => element !== null);
  return hit.length > 0 && !hit.some((element) => dialogOf(element) === dialog);
}

/** The element the page shows at a place, inside the shadow roots too. */
function elementAt(root: Document | ShadowRoot, x: number, y: number): Element | null {
  const found = root.elementFromPoint(x, y);
  const inside = found?.shadowRoot && found.shadowRoot !== root ? elementAt(found.shadowRoot, x, y) : null;
  return inside ?? found;
}

/** The nearest dialog `element` is in, out through the shadow roots. */
function dialogOf(element: Element): Element | null {
  const root = element.getRootNode();
  return element.closest('dialog') ?? (root instanceof ShadowRoot ? dialogOf(root.host) : null);
}

/**
 * Keeps the sheet over `target` while it's open: a turned phone resizes the window, and the page's layout
 * may move or resize the view itself. Answers the function that stops following.
 */
function followBox(dialog: HTMLDialogElement, target: Element): () => void {
  const window = target.ownerDocument.defaultView ?? globalThis;
  const follow = (): void => coverBox(dialog, target);
  follow();
  window.addEventListener('resize', follow);
  const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(follow) : undefined;
  observer?.observe(target);
  return () => {
    window.removeEventListener('resize', follow);
    observer?.disconnect();
  };
}

/**
 * Below this share of the window's height, the view's visible part is a sliver too low for a sheet: it takes the
 * window's. The demo's own page shows its timeline in 44% of a phone turned on its side, which stays the view's.
 */
const LOWEST_COVER = 1 / 3;

/**
 * Puts the sheet over `target`'s box, clipped to the window: a narrow view's sheet fills the view, and on a phone,
 * where the view is about the screen, the screen (M5 spec §16.1). A view scrolled mostly off the screen shows only a
 * sliver: the sheet then takes the window's height, so the form stays usable.
 */
function coverBox(dialog: HTMLDialogElement, target: Element): void {
  const window = target.ownerDocument.defaultView ?? globalThis;
  const box = target.getBoundingClientRect();
  const left = Math.max(0, box.left);
  const right = Math.min(window.innerWidth, box.right);
  const sliver = Math.min(window.innerHeight, box.bottom) - Math.max(0, box.top) < LOWEST_COVER * window.innerHeight;
  const top = sliver ? 0 : Math.max(0, box.top);
  const bottom = sliver ? window.innerHeight : Math.min(window.innerHeight, box.bottom);
  dialog.classList.add('os-sheet-cover');
  dialog.style.left = `${left}px`;
  dialog.style.top = `${top}px`;
  dialog.style.width = `${Math.max(0, right - left)}px`;
  dialog.style.height = `${Math.max(0, bottom - top)}px`;
}
