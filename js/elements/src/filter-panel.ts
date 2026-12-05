/**
 * The filter's panel under the Filter button (M5 spec §8.2): a search box, a list of values per resource field with
 * "None", the booking types with their colors, "Only mine" and "Clear". A non-modal popover: every change applies at
 * once; Escape closes it and gives focus back to the button, a click outside closes it.
 */
import type { BookingType, Filter, FilterField } from '@open-scheduler/core';
import type { Translate } from './controls';

export interface FilterChoices {
  readonly fields: readonly FilterField[];
  readonly types: readonly Pick<BookingType, 'id' | 'name' | 'color'>[];
}

let panels = 0;

export class FilterPanel {
  readonly #onChange: (filter: Filter) => void;
  readonly #t: Translate;
  #panel: HTMLElement | undefined;
  #anchor: HTMLElement | undefined;
  #choices: FilterChoices = { fields: [], types: [] };
  readonly #id = `os-filter-${++panels}`;

  constructor(onChange: (filter: Filter) => void, t: Translate) {
    this.#onChange = onChange;
    this.#t = t;
  }

  get isOpen(): boolean {
    return this.#panel !== undefined;
  }

  toggle(anchor: HTMLElement, filter: Filter, choices: FilterChoices): void {
    if (this.isOpen) this.close();
    else this.open(anchor, filter, choices);
  }

  open(anchor: HTMLElement, filter: Filter, choices: FilterChoices): void {
    this.close();
    this.#anchor = anchor;
    this.#choices = choices;
    const document = anchor.ownerDocument;
    const panel = document.createElement('div');
    panel.className = 'os-filter-panel';
    panel.id = this.#id;
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-label', this.#t('ui.filter.title'));
    panel.style.left = `${anchor.offsetLeft}px`;
    panel.addEventListener('keydown', this.#onKey);
    // The search box reports as the user types, a box when it's ticked: each once (a click sends both events).
    panel.addEventListener('input', (event) => {
      if ((event.target as HTMLInputElement).type === 'search') this.#report();
    });
    panel.addEventListener('change', (event) => {
      if ((event.target as HTMLInputElement).type === 'checkbox') this.#report();
    });
    this.#panel = panel;
    this.#build(panel);
    this.sync(filter);
    anchor.after(panel);
    anchor.setAttribute('aria-expanded', 'true');
    anchor.setAttribute('aria-controls', this.#id);
    document.addEventListener('pointerdown', this.#onOutside, true);
    panel.querySelector<HTMLInputElement>('[name="filter-text"]')?.focus();
  }

  close(): void {
    const panel = this.#panel;
    if (!panel) return;
    this.#panel = undefined;
    panel.ownerDocument.removeEventListener('pointerdown', this.#onOutside, true);
    panel.remove();
    this.#anchor?.setAttribute('aria-expanded', 'false');
  }

  /** Shows `filter` in the open panel's controls (a filter the page set while it's open). */
  sync(filter: Filter): void {
    const panel = this.#panel;
    if (!panel) return;
    const text = panel.querySelector<HTMLInputElement>('[name="filter-text"]');
    if (text) text.value = filter.text ?? '';
    for (const field of this.#choices.fields) {
      const chosen = filter.fields?.[field.key] ?? [];
      for (const input of this.#inputs(`filter-field-${field.key}`)) input.checked = chosen.includes(input.value);
    }
    for (const input of this.#inputs('filter-type')) {
      input.checked = filter.bookingTypes === undefined || filter.bookingTypes.includes(input.value);
    }
    const mine = panel.querySelector<HTMLInputElement>('[name="filter-mine"]');
    if (mine) mine.checked = filter.mine === true;
  }

  #inputs(name: string): HTMLInputElement[] {
    return [...(this.#panel?.querySelectorAll<HTMLInputElement>(`[name="${name}"]`) ?? [])];
  }

  #build(panel: HTMLElement): void {
    const document = panel.ownerDocument;
    const t = this.#t;
    const text = document.createElement('input');
    text.type = 'search';
    text.name = 'filter-text';
    text.placeholder = t('ui.filter.search');
    text.setAttribute('aria-label', t('ui.filter.search'));
    panel.append(text);
    const box = (name: string, value: string, label: string, swatch?: string) => {
      const row = document.createElement('label');
      row.className = 'os-filter-choice';
      const input = document.createElement('input');
      input.type = 'checkbox';
      input.name = name;
      input.value = value;
      row.append(input);
      if (swatch) {
        const color = document.createElement('span');
        color.className = 'os-filter-swatch';
        color.style.background = swatch;
        row.append(color);
      }
      row.append(document.createTextNode(label));
      return row;
    };
    const group = (legend: string, rows: HTMLElement[]) => {
      const set = document.createElement('fieldset');
      const caption = document.createElement('legend');
      caption.textContent = legend;
      set.append(caption, ...rows);
      return set;
    };
    for (const field of this.#choices.fields) {
      const name = `filter-field-${field.key}`;
      panel.append(
        group(field.label, [
          ...field.options.map((option) => box(name, option.value, option.label)),
          box(name, '', t('ui.filter.none')),
        ]),
      );
    }
    if (this.#choices.types.length > 0) {
      panel.append(
        group(
          t('ui.filter.types'),
          this.#choices.types.map((type) => box('filter-type', type.id, type.name, type.color)),
        ),
      );
    }
    panel.append(box('filter-mine', 'true', t('ui.filter.mine')));
    const clear = document.createElement('button');
    clear.type = 'button';
    clear.name = 'filter-clear';
    clear.className = 'os-toolbar-button';
    clear.textContent = t('ui.filter.clear');
    clear.addEventListener('click', () => {
      this.sync({});
      this.#onChange({});
    });
    panel.append(clear);
  }

  /** The filter the panel's controls show. */
  #read(): Filter {
    const panel = this.#panel;
    if (!panel) return {};
    const text = panel.querySelector<HTMLInputElement>('[name="filter-text"]')?.value ?? '';
    const fields: Record<string, string[]> = {};
    for (const field of this.#choices.fields) {
      const chosen = this.#inputs(`filter-field-${field.key}`)
        .filter((input) => input.checked)
        .map((input) => input.value);
      if (chosen.length > 0) fields[field.key] = chosen;
    }
    const types = this.#inputs('filter-type');
    const kept = types.filter((input) => input.checked).map((input) => input.value);
    const mine = panel.querySelector<HTMLInputElement>('[name="filter-mine"]')?.checked === true;
    return {
      ...(text === '' ? {} : { text }),
      ...(Object.keys(fields).length > 0 ? { fields } : {}),
      ...(kept.length < types.length ? { bookingTypes: kept } : {}),
      ...(mine ? { mine: true } : {}),
    };
  }

  #report = (): void => {
    this.#onChange(this.#read());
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
