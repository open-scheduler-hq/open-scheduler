/**
 * The filter's panel under the Filter button (M5 spec §8.2): a search box, a list of values per resource field with
 * "None", the booking types with their colors (under their categories when they have any, M8 spec §7.2), "Show
 * archived types" when some are, "Only mine", "Hide tentative" where types take tentative bookings, and "Clear". A
 * non-modal popover: every change applies at once; Escape closes it and gives focus back to the button, a click
 * outside closes it.
 */
import type { BookingType, Filter, FilterField } from '@open-scheduler/core';
import type { Translate } from './controls';
import { holdFocus } from './hold-focus';
import { placeUnder } from './place-under';

export interface FilterChoices {
  readonly fields: readonly FilterField[];
  readonly types: readonly Pick<BookingType, 'id' | 'name' | 'color' | 'category' | 'archived' | 'tentative'>[];
}

let panels = 0;

export class FilterPanel {
  readonly #onChange: (filter: Filter) => void;
  readonly #t: Translate;
  #panel: HTMLElement | undefined;
  #anchor: HTMLElement | undefined;
  #letGo: (() => void) | undefined;
  #choices: FilterChoices = { fields: [], types: [] };
  /** "Show archived types": a setting of the panel, not part of the filter. */
  #showArchived = false;
  /**
   * The archived types the filter leaves out: offered, unticked, whatever the setting, so they can be ticked again.
   * Every other archived type counts as ticked.
   */
  #left: ReadonlySet<string> = new Set();
  /** The filter the panel last showed: its `fields` keys the panel has no list for are kept as they are. */
  #shown: Filter = {};
  /** The text the search box was given, or reported last. It holds another one while the page is yet to hear of it. */
  #text = '';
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
    panel.addEventListener('keydown', this.#onKey);
    // The search box reports as the user types, a box when it's ticked: each once (a click sends both events).
    panel.addEventListener('input', (event) => {
      if ((event.target as HTMLInputElement).type === 'search') this.#report();
    });
    panel.addEventListener('change', (event) => {
      const input = event.target as HTMLInputElement;
      if (input.name === 'filter-archived') this.#offerArchived(input.checked);
      else if (input.type === 'checkbox') this.#report();
    });
    this.#left = this.#leftOut(filter);
    this.#panel = panel;
    this.#text = '';
    this.#build(panel, filter);
    this.sync(filter);
    anchor.after(panel);
    this.#letGo = placeUnder(anchor, panel);
    anchor.setAttribute('aria-expanded', 'true');
    anchor.setAttribute('aria-controls', this.#id);
    document.addEventListener('pointerdown', this.#onOutside, true);
    panel.querySelector<HTMLInputElement>('[name="filter-text"]')?.focus();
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
   * What the open panel has to offer, anew: the workspace was read, or with `words` the element's texts came, after it
   * was opened. It stays open, with what is typed and ticked and where the focus is.
   */
  offer(filter: Filter, choices: FilterChoices, words = false): void {
    const [panel, anchor] = [this.#panel, this.#anchor];
    if (!panel || !anchor || (!words && JSON.stringify(choices) === JSON.stringify(this.#choices))) return;
    const focus = holdFocus(panel);
    this.#choices = choices;
    this.#left = this.#leftOut(filter);
    panel.setAttribute('aria-label', this.#t('ui.filter.title'));
    this.#rebuild(panel, filter);
    this.sync(filter);
    this.#letGo?.();
    this.#letGo = placeUnder(anchor, panel); // as wide as its lists now
    focus();
  }

  /** Shows `filter` in the open panel's controls (a filter the page set while it's open). */
  sync(filter: Filter): void {
    const panel = this.#panel;
    if (!panel) return;
    this.#shown = filter;
    const left = this.#leftOut(filter);
    if (!sameSet(left, this.#left)) {
      // Another set of archived types to offer: the type boxes change.
      this.#left = left;
      this.#rebuild(panel, filter);
    }
    const text = panel.querySelector<HTMLInputElement>('[name="filter-text"]');
    // Safari can draw an answer between a text going in and its `input`: that text stays, and is reported next.
    if (text && text.value === this.#text) {
      text.value = filter.text ?? '';
      this.#text = text.value;
    }
    for (const field of this.#choices.fields) {
      const chosen = filter.fields?.[field.key] ?? [];
      for (const input of this.#inputs(`filter-field-${field.key}`)) input.checked = chosen.includes(input.value);
    }
    for (const input of this.#inputs('filter-type')) {
      input.checked = filter.bookingTypes === undefined || filter.bookingTypes.includes(input.value);
    }
    const mine = panel.querySelector<HTMLInputElement>('[name="filter-mine"]');
    if (mine) mine.checked = filter.mine === true;
    const tentative = panel.querySelector<HTMLInputElement>('[name="filter-tentative"]');
    if (tentative) tentative.checked = filter.hideTentative === true;
  }

  /** The archived types `filter` leaves out of its `bookingTypes`. */
  #leftOut(filter: Filter): ReadonlySet<string> {
    const kept = filter.bookingTypes;
    if (kept === undefined) return new Set();
    return new Set(
      this.#choices.types.filter((type) => type.archived === true && !kept.includes(type.id)).map((type) => type.id),
    );
  }

  /** The types the panel offers: all but the archived, unless shown or left out by the filter. */
  #offered(): FilterChoices['types'] {
    return this.#choices.types.filter(
      (type) => type.archived !== true || this.#showArchived || this.#left.has(type.id),
    );
  }

  /** Shows or hides the archived types, keeping the filter as it is. */
  #offerArchived(on: boolean): void {
    const panel = this.#panel;
    if (!panel) return;
    const filter = this.#read();
    this.#showArchived = on;
    this.#left = this.#leftOut(filter);
    this.#rebuild(panel, filter);
    this.sync(filter);
    // Built again: the focus goes back to the box the user ticked, not to the page.
    panel.querySelector<HTMLInputElement>('[name="filter-archived"]')?.focus();
  }

  #inputs(name: string): HTMLInputElement[] {
    return [...(this.#panel?.querySelectorAll<HTMLInputElement>(`[name="${name}"]`) ?? [])];
  }

  /** The controls made anew, with what is typed in the search box. */
  #rebuild(panel: HTMLElement, filter: Filter): void {
    const typed = panel.querySelector<HTMLInputElement>('[name="filter-text"]')?.value ?? '';
    panel.replaceChildren();
    this.#build(panel, filter);
    const text = panel.querySelector<HTMLInputElement>('[name="filter-text"]');
    if (text) text.value = typed;
  }

  #build(panel: HTMLElement, filter: Filter = {}): void {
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
    const offered = this.#offered();
    if (offered.length > 0) {
      const typeBox = (type: FilterChoices['types'][number]) => box('filter-type', type.id, type.name, type.color);
      const rows = offered.some((type) => type.category)
        ? this.#categories(offered, typeBox, group)
        : offered.map(typeBox);
      panel.append(group(t('ui.filter.types'), rows));
    }
    if (this.#choices.types.some((type) => type.archived === true)) {
      const archived = box('filter-archived', 'true', t('ui.filter.archived'));
      const input = archived.querySelector('input');
      if (input) input.checked = this.#showArchived;
      panel.append(archived);
    }
    panel.append(box('filter-mine', 'true', t('ui.filter.mine')));
    if (filter.hideTentative === true || this.#choices.types.some((type) => type.tentative === true)) {
      panel.append(box('filter-tentative', 'true', t('ui.filter.hideTentative')));
    }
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

  /**
   * The types under a heading per category, as typed (M8 spec §7.2), sorted by the locale's collation; types without
   * one under "Other", last.
   */
  #categories(
    types: FilterChoices['types'],
    typeBox: (type: FilterChoices['types'][number]) => HTMLElement,
    group: (legend: string, rows: HTMLElement[]) => HTMLFieldSetElement,
  ): HTMLElement[] {
    const by = new Map<string, FilterChoices['types'][number][]>();
    const other: FilterChoices['types'][number][] = [];
    for (const type of types) {
      if (type.category) by.set(type.category, [...(by.get(type.category) ?? []), type]);
      else other.push(type);
    }
    const sets = [...by.keys()]
      .sort((a, b) => a.localeCompare(b))
      .map((category) => group(category, (by.get(category) ?? []).map(typeBox)));
    if (other.length > 0) sets.push(group(this.#t('ui.filter.other'), other.map(typeBox)));
    for (const set of sets) set.classList.add('os-filter-category');
    return sets;
  }

  /** The filter the panel's controls show. */
  #read(): Filter {
    const panel = this.#panel;
    if (!panel) return {};
    const text = panel.querySelector<HTMLInputElement>('[name="filter-text"]')?.value ?? '';
    // A part of the filter the panel can't show (a field it has no list for, e.g. a text field) stays as it was.
    const listed = new Set(this.#choices.fields.map((field) => field.key));
    const fields: Record<string, string[]> = Object.fromEntries(
      Object.entries(this.#shown.fields ?? {}).filter(([key]) => !listed.has(key)),
    ) as Record<string, string[]>;
    for (const field of this.#choices.fields) {
      const chosen = this.#inputs(`filter-field-${field.key}`)
        .filter((input) => input.checked)
        .map((input) => input.value);
      if (chosen.length > 0) fields[field.key] = chosen;
    }
    const types = this.#inputs('filter-type');
    const kept = types.filter((input) => input.checked).map((input) => input.value);
    // Before the workspace is read there are none to tick: the page's choice of types stays as it was.
    const unread = types.length === 0 ? this.#shown.bookingTypes : undefined;
    // Types the panel doesn't offer count as ticked: unticking one never hides them.
    const offered = new Set(types.map((input) => input.value));
    const unoffered = this.#choices.types.filter((type) => !offered.has(type.id)).map((type) => type.id);
    const mine = panel.querySelector<HTMLInputElement>('[name="filter-mine"]')?.checked === true;
    const tentative = panel.querySelector<HTMLInputElement>('[name="filter-tentative"]')?.checked === true;
    return {
      ...(text === '' ? {} : { text }),
      ...(Object.keys(fields).length > 0 ? { fields } : {}),
      ...(kept.length < types.length ? { bookingTypes: [...kept, ...unoffered] } : {}),
      ...(unread ? { bookingTypes: [...unread] } : {}),
      ...(mine ? { mine: true } : {}),
      ...(tentative ? { hideTentative: true } : {}),
    };
  }

  #report = (): void => {
    const filter = this.#read();
    this.#text = filter.text ?? '';
    this.#onChange(filter);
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

function sameSet(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  return a.size === b.size && [...a].every((item) => b.has(item));
}
