/**
 * `<os-timeline>`'s toolbar (M4 spec §10.3): a row of buttons above the timeline, our own markup and not Bryntum's,
 * hidden when it has none, so a page without plugins looks as before. Button texts go in with `textContent`.
 */

export interface ToolbarItem {
  /** Keeps a button (and its focus) across renders while the id and text stay the same. */
  readonly id: string;
  readonly text: string;
  run(): void;
}

export class Toolbar {
  readonly #bar: HTMLElement;
  #items: readonly ToolbarItem[] = [];

  /** Puts the (hidden) toolbar into `parent`, before `before`. */
  constructor(parent: ShadowRoot | HTMLElement, before: Element) {
    const document = parent.ownerDocument ?? globalThis.document;
    this.#bar = document.createElement('div');
    this.#bar.className = 'os-toolbar';
    this.#bar.setAttribute('role', 'toolbar');
    this.#bar.hidden = true;
    parent.insertBefore(this.#bar, before);
  }

  /** Shows a button per item; `label` names the toolbar for assistive technology. */
  render(items: readonly ToolbarItem[], label: string): void {
    const same =
      items.length === this.#items.length &&
      items.every((item, index) => item.id === this.#items[index]?.id && item.text === this.#items[index]?.text);
    this.#items = items;
    this.#bar.setAttribute('aria-label', label);
    this.#bar.hidden = items.length === 0;
    if (same) return; // the buttons run whatever `#items` holds now
    const document = this.#bar.ownerDocument;
    this.#bar.replaceChildren(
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
}
