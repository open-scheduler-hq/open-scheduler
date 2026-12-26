/**
 * What a timeline without a row says in its rows' place, in the element's own words and not Bryntum's "No records to
 * display": that there are no resources, or that the reader's filter leaves none, with a button that clears it.
 */
import type { Translate } from './controls';

/** Why there is no row; null while there are some, and before a read has said so. */
export type NoRows = 'empty' | 'filtered' | null;

export class EmptyRows {
  readonly #t: Translate;
  /** Always there: a screen reader reads a line it knows already when its text changes. */
  readonly #text: HTMLParagraphElement;
  readonly #clear: HTMLButtonElement;

  constructor(parent: HTMLElement, clear: () => void, t: Translate) {
    this.#t = t;
    const document = parent.ownerDocument;
    const element = document.createElement('div');
    element.className = 'os-empty';
    this.#text = document.createElement('p');
    this.#text.setAttribute('role', 'status');
    this.#clear = document.createElement('button');
    this.#clear.type = 'button';
    this.#clear.name = 'clear-filter';
    this.#clear.className = 'os-toolbar-button';
    this.#clear.hidden = true;
    this.#clear.addEventListener('click', clear);
    element.append(this.#text, this.#clear);
    parent.append(element);
  }

  /** `clears`: whether the filter is the reader's to clear here. */
  show(why: NoRows, clears = true): void {
    const text = why === null ? '' : this.#t(why === 'filtered' ? 'ui.timeline.no_match' : 'ui.timeline.empty');
    if (this.#text.textContent !== text) this.#text.textContent = text;
    this.#clear.hidden = why !== 'filtered' || !clears;
    const label = this.#t('ui.timeline.clear_filter');
    if (this.#clear.textContent !== label) this.#clear.textContent = label;
  }
}
