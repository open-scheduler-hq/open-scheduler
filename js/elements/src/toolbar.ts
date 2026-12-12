/**
 * `<os-timeline>`'s toolbar (M4 spec §10.3, M5 spec §10): a row above the timeline, our own markup and not Bryntum's.
 * Our controls come first (navigation, grouping, filter), then the plugins' buttons; it hides when it shows neither.
 * Button texts go in with `textContent`. It's a labelled `group`, not a `toolbar`: that role promises arrow keys between
 * its controls, which its selects need for themselves; Tab reaches each control.
 *
 * Narrow (M5 spec §16.1), the row is one "⋯" button whose menu holds every control and button, stacked. Escape, a
 * click outside, or anything run from it closes the menu; a button that opens a panel of its own (`aria-haspopup`:
 * Filter, the resource picker) keeps it open, its panel shows in it, and what the user does in the panel keeps it open
 * too.
 */

export interface ToolbarItem {
  /** Keeps a button (and its focus) across renders while the id and text stay the same. */
  readonly id: string;
  readonly text: string;
  run(): void;
}

/** Whether `target` is in a panel a toolbar button opened (the filter's, the resource picker's): a `role="dialog"`. */
function inPanel(target: Element | null): boolean {
  return Boolean(target?.closest?.('[role="dialog"]'));
}

export class Toolbar {
  readonly #bar: HTMLElement;
  readonly #menu: HTMLElement;
  readonly #controls: HTMLElement;
  readonly #actions: HTMLElement;
  #items: readonly ToolbarItem[] = [];
  #more: HTMLButtonElement | undefined;
  #moreLabel = '';
  #narrow = false;
  /** While the menu is open: the page's listeners that close it. */
  #open: AbortController | undefined;

  /** Puts the (hidden) toolbar into `parent`, before `before`. */
  constructor(parent: ShadowRoot | HTMLElement, before: Element) {
    const document = parent.ownerDocument ?? globalThis.document;
    this.#bar = document.createElement('div');
    this.#bar.className = 'os-toolbar';
    this.#bar.setAttribute('role', 'group');
    this.#bar.hidden = true;
    this.#menu = document.createElement('div');
    this.#menu.className = 'os-toolbar-menu';
    this.#controls = document.createElement('div');
    this.#controls.className = 'os-toolbar-controls';
    this.#controls.hidden = true;
    this.#actions = document.createElement('div');
    this.#actions.className = 'os-toolbar-actions';
    this.#menu.append(this.#controls, this.#actions);
    this.#bar.append(this.#menu);
    // Anything run from the open menu closes it, after it ran; a button with a panel of its own keeps it open, and so
    // does what the user does in that panel (Filter's Clear, its boxes).
    this.#menu.addEventListener('click', (event) => {
      const target = event.target as Element | null;
      const button = target?.closest?.('button');
      if (button && !button.hasAttribute('aria-haspopup') && !inPanel(target)) this.#close();
    });
    this.#menu.addEventListener('change', (event) => {
      const target = event.target as Element | null;
      if (target?.closest?.('select') && !inPanel(target)) this.#close();
    });
    parent.insertBefore(this.#bar, before);
  }

  /** Where our own controls go: before the plugins' buttons, hidden until `showControls(true)`. */
  get controls(): HTMLElement {
    return this.#controls;
  }

  showControls(on: boolean): void {
    this.#controls.hidden = !on;
    this.#syncHidden();
  }

  /** Narrow, the row folds into the "⋯" menu; a change either way closes the menu. */
  set narrow(narrow: boolean) {
    if (narrow === this.#narrow) return;
    this.#narrow = narrow;
    this.#close();
    if (narrow && !this.#more) this.#more = this.#makeMore();
    this.#bar.classList.toggle('os-toolbar-narrow', narrow);
    if (this.#more) this.#more.hidden = !narrow;
  }

  get narrow(): boolean {
    return this.#narrow;
  }

  /**
   * Shows a button per item; `label` names the toolbar for assistive technology, `more` the "⋯" button that holds
   * everything when the element is narrow.
   */
  render(items: readonly ToolbarItem[], label: string, more = label): void {
    const same =
      items.length === this.#items.length &&
      items.every((item, index) => item.id === this.#items[index]?.id && item.text === this.#items[index]?.text);
    this.#items = items;
    this.#bar.setAttribute('aria-label', label);
    this.#moreLabel = more;
    this.#more?.setAttribute('aria-label', more);
    if (this.#more) this.#more.title = more;
    this.#syncHidden();
    if (same) return; // the buttons run whatever `#items` holds now
    const document = this.#bar.ownerDocument;
    this.#actions.replaceChildren(
      ...items.map((item) => {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'os-toolbar-button';
        button.textContent = item.text;
        button.addEventListener('click', () => this.#items.find((current) => current.id === item.id)?.run());
        return button;
      }),
    );
  }

  #makeMore(): HTMLButtonElement {
    const button = this.#bar.ownerDocument.createElement('button');
    button.type = 'button';
    button.className = 'os-toolbar-button os-toolbar-more';
    button.textContent = '⋯';
    button.setAttribute('aria-label', this.#moreLabel);
    button.title = this.#moreLabel;
    button.setAttribute('aria-haspopup', 'true');
    button.setAttribute('aria-expanded', 'false');
    button.addEventListener('click', () => (this.#open ? this.#close() : this.#openMenu()));
    this.#bar.prepend(button);
    return button;
  }

  #openMenu(): void {
    if (!this.#narrow || this.#open) return;
    const listening = new AbortController();
    this.#open = listening;
    this.#bar.classList.add('os-toolbar-open');
    this.#more?.setAttribute('aria-expanded', 'true');
    const document = this.#bar.ownerDocument;
    document.addEventListener(
      'keydown',
      (event) => {
        if (event.key !== 'Escape') return;
        this.#close();
        this.#more?.focus();
      },
      { signal: listening.signal },
    );
    document.addEventListener(
      'pointerdown',
      (event) => {
        if (!event.composedPath().includes(this.#bar)) this.#close();
      },
      { capture: true, signal: listening.signal },
    );
  }

  #close(): void {
    if (!this.#open) return;
    this.#open.abort();
    this.#open = undefined;
    this.#bar.classList.remove('os-toolbar-open');
    this.#more?.setAttribute('aria-expanded', 'false');
  }

  #syncHidden(): void {
    this.#actions.hidden = this.#items.length === 0;
    this.#bar.hidden = this.#items.length === 0 && this.#controls.hidden;
  }
}
