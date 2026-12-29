/**
 * The calendar's resource picker (M5 spec §11.1, Decision 4): a popover under its button, built like the form's picker
 * (spec §4.3): a search, then the workspace's tree with its groups as headings and a checkbox per resource, under "All
 * resources". Ticking resources narrows the calendar to them, in the tree's order; none ticked shows them all. A
 * non-modal popover, as the filter's panel: every change applies at once; Escape closes it and gives focus back to the
 * button, a click outside closes it.
 */
import type { Timeline } from '@open-scheduler/core';
import type { Translate } from './controls';
import { matching, type PickerItem, pickerItems } from './form/resources';
import { holdFocus } from './hold-focus';
import { placeUnder } from './place-under';

/** How far each level of the tree is indented. */
const INDENT_PX = 14;

let pickers = 0;

export class ResourcePicker {
  readonly #onChange: (resources: string[]) => void;
  readonly #t: Translate;
  readonly #id = `os-resources-${++pickers}`;
  #panel: HTMLElement | undefined;
  #anchor: HTMLElement | undefined;
  #letGo: (() => void) | undefined;
  #items: PickerItem[] = [];

  constructor(onChange: (resources: string[]) => void, t: Translate) {
    this.#onChange = onChange;
    this.#t = t;
  }

  get isOpen(): boolean {
    return this.#panel !== undefined;
  }

  toggle(anchor: HTMLElement, picked: readonly string[], read: Pick<Timeline, 'nodes' | 'resources'>): void {
    if (this.isOpen) this.close();
    else this.open(anchor, picked, read);
  }

  open(anchor: HTMLElement, picked: readonly string[], read: Pick<Timeline, 'nodes' | 'resources'>): void {
    this.close();
    this.#anchor = anchor;
    this.#items = pickerItems(read);
    const document = anchor.ownerDocument;
    const panel = document.createElement('div');
    panel.className = 'os-filter-panel os-resource-picker';
    panel.id = this.#id;
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-label', this.#t('ui.resources.title'));
    panel.addEventListener('keydown', this.#onKey);
    panel.addEventListener('input', (event) => {
      if ((event.target as HTMLInputElement).type === 'search') this.#search();
    });
    panel.addEventListener('change', this.#onTick);
    this.#panel = panel;
    this.#build(panel);
    this.sync(picked);
    anchor.after(panel);
    this.#letGo = placeUnder(anchor, panel);
    anchor.setAttribute('aria-expanded', 'true');
    anchor.setAttribute('aria-controls', this.#id);
    document.addEventListener('pointerdown', this.#onOutside, true);
    panel.querySelector<HTMLInputElement>('[name="resource-search"]')?.focus();
  }

  close(): void {
    const panel = this.#panel;
    if (!panel) return;
    this.#panel = undefined;
    this.#letGo?.();
    panel.ownerDocument.removeEventListener('pointerdown', this.#onOutside, true);
    panel.remove();
    this.#anchor?.setAttribute('aria-expanded', 'false');
  }

  /**
   * The rows the open picker offers, anew: the workspace was read, or with `words` the element's texts came, after it
   * was opened. It stays open, with its search and where the focus is.
   */
  offer(picked: readonly string[], read: Pick<Timeline, 'nodes' | 'resources'>, words = false): void {
    const [panel, anchor] = [this.#panel, this.#anchor];
    const items = pickerItems(read);
    if (!panel || !anchor || (!words && JSON.stringify(items) === JSON.stringify(this.#items))) return;
    const focus = holdFocus(panel);
    const typed = panel.querySelector<HTMLInputElement>('[name="resource-search"]')?.value ?? '';
    this.#items = items;
    panel.setAttribute('aria-label', this.#t('ui.resources.title'));
    panel.replaceChildren();
    this.#build(panel);
    this.sync(picked);
    const search = panel.querySelector<HTMLInputElement>('[name="resource-search"]');
    if (search) search.value = typed;
    this.#search();
    this.#letGo?.();
    this.#letGo = placeUnder(anchor, panel); // as wide as its rows now
    focus();
  }

  /** Shows `picked` in the open picker (a pick the page made while it's open); none picked: "All resources". */
  sync(picked: readonly string[]): void {
    const chosen = new Set(picked);
    for (const input of this.#boxes()) input.checked = chosen.has(input.value);
    const all = this.#panel?.querySelector<HTMLInputElement>('[name="resource-all"]');
    if (all) all.checked = !this.#boxes().some((input) => input.checked);
  }

  #boxes(): HTMLInputElement[] {
    return [...(this.#panel?.querySelectorAll<HTMLInputElement>('[name="resource"]') ?? [])];
  }

  #build(panel: HTMLElement): void {
    const document = panel.ownerDocument;
    const t = this.#t;
    const search = document.createElement('input');
    search.type = 'search';
    search.name = 'resource-search';
    search.placeholder = t('ui.filter.search');
    search.setAttribute('aria-label', t('ui.filter.search'));
    const choice = (name: string, value: string, label: string) => {
      const row = document.createElement('label');
      row.className = 'os-filter-choice';
      const input = document.createElement('input');
      input.type = 'checkbox';
      input.name = name;
      input.value = value;
      row.append(input, document.createTextNode(label));
      return row;
    };
    const list = document.createElement('div');
    list.className = 'os-picker-list';
    for (const item of this.#items) {
      let element: HTMLElement;
      if (item.kind === 'group') {
        element = document.createElement('div');
        element.className = 'os-picker-heading';
        element.setAttribute('role', 'heading');
        element.setAttribute('aria-level', String(Math.min(6, 3 + item.depth)));
        element.textContent = item.name;
      } else {
        element = choice('resource', item.id, item.name);
      }
      element.classList.add('os-picker-item');
      element.dataset.id = item.id;
      element.style.paddingInlineStart = `${item.depth * INDENT_PX}px`;
      list.append(element);
    }
    const empty = document.createElement('p');
    empty.className = 'os-picker-empty';
    empty.textContent = t('ui.resources.none_found');
    empty.hidden = true;
    panel.append(search, choice('resource-all', '', t('ui.resources.all')), list, empty);
  }

  /** Shows the items the search finds, with the headings above them; the picks stay. */
  #search(): void {
    const panel = this.#panel;
    if (!panel) return;
    const text = panel.querySelector<HTMLInputElement>('[name="resource-search"]')?.value ?? '';
    const kept = new Set(matching(this.#items, text).map((item) => item.id));
    for (const element of panel.querySelectorAll<HTMLElement>('.os-picker-item')) {
      element.hidden = !kept.has(element.dataset.id ?? '');
    }
    const empty = panel.querySelector<HTMLElement>('.os-picker-empty');
    if (empty) empty.hidden = kept.size > 0;
  }

  #onTick = (event: Event): void => {
    const input = event.target as HTMLInputElement;
    if (input.type !== 'checkbox') return;
    if (input.name === 'resource-all') {
      // "All resources" clears the ticks; it can't be unticked by itself.
      const had = this.#boxes().some((box) => box.checked);
      input.checked = true;
      for (const box of this.#boxes()) box.checked = false;
      if (had) this.#onChange([]);
      return;
    }
    const picked = this.#boxes()
      .filter((box) => box.checked)
      .map((box) => box.value);
    const all = this.#panel?.querySelector<HTMLInputElement>('[name="resource-all"]');
    if (all) all.checked = picked.length === 0;
    this.#onChange(picked);
  };

  #onKey = (event: KeyboardEvent): void => {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    event.stopPropagation(); // not Bryntum's, nor a dialog's
    const anchor = this.#anchor;
    this.close();
    anchor?.focus();
  };

  #onOutside = (event: Event): void => {
    const path = event.composedPath();
    if ((this.#panel && path.includes(this.#panel)) || (this.#anchor && path.includes(this.#anchor))) return;
    this.close();
  };
}
