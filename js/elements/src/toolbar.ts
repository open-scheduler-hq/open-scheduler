/**
 * `<os-timeline>`'s toolbar (M4 spec §10.3, M5 spec §10): a row above the timeline, our own markup and not Bryntum's.
 * Our controls come first (navigation, grouping, filter), then the plugins' buttons; it hides when it shows neither.
 * Button texts go in with `textContent`.
 */

export interface ToolbarItem {
  /** Keeps a button (and its focus) across renders while the id and text stay the same. */
  readonly id: string;
  readonly text: string;
  run(): void;
}

export class Toolbar {
  readonly #bar: HTMLElement;
  readonly #controls: HTMLElement;
  readonly #actions: HTMLElement;
  #items: readonly ToolbarItem[] = [];

  /** Puts the (hidden) toolbar into `parent`, before `before`. */
  constructor(parent: ShadowRoot | HTMLElement, before: Element) {
    const document = parent.ownerDocument ?? globalThis.document;
    this.#bar = document.createElement('div');
    this.#bar.className = 'os-toolbar';
    this.#bar.setAttribute('role', 'toolbar');
    this.#bar.hidden = true;
    this.#controls = document.createElement('div');
    this.#controls.className = 'os-toolbar-controls';
    this.#controls.hidden = true;
    this.#actions = document.createElement('div');
    this.#actions.className = 'os-toolbar-actions';
    this.#bar.append(this.#controls, this.#actions);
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

  /** Shows a button per item; `label` names the toolbar for assistive technology. */
  render(items: readonly ToolbarItem[], label: string): void {
    const same =
      items.length === this.#items.length &&
      items.every((item, index) => item.id === this.#items[index]?.id && item.text === this.#items[index]?.text);
    this.#items = items;
    this.#bar.setAttribute('aria-label', label);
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

  #syncHidden(): void {
    this.#actions.hidden = this.#items.length === 0;
    this.#bar.hidden = this.#items.length === 0 && this.#controls.hidden;
  }
}
