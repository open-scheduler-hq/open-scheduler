/**
 * The views' own controls in their toolbars (M5 spec §8.2, §9, §10, §12.2): Today, Back and Forward, the period's
 * title, the view, "Group by", Expand all and Collapse all, and the Filter button. A view shows the parts it has (the
 * list: its window's navigation and the Filter; the inbox: the title and the Filter). Plain markup, texts by
 * `textContent`; every render takes the texts again, so a change of language shows at the next render.
 */
import type { GroupBy } from '@open-scheduler/core';
import { VIEWS } from './options';

export type Translate = (code: string, params?: Record<string, unknown>) => string;

export interface ControlsState {
  /** The view shown, one of the parts' `views` (the list's is `list`, which no picker offers). */
  readonly view: string;
  readonly title: string;
  readonly groupBy?: GroupBy;
  readonly groupings?: readonly { readonly value: GroupBy; readonly label: string }[];
  readonly filterCount: number;
  /** Whether any row has rows below it: Expand all and Collapse all show only then. */
  readonly expandable?: boolean;
}

export interface ControlsHandlers {
  today(): void;
  back(): void;
  forward(): void;
  view?(view: string): void;
  groupBy?(groupBy: GroupBy): void;
  expandAll?(): void;
  collapseAll?(): void;
  toggleFilter(anchor: HTMLButtonElement): void;
}

/** Which controls a view has; the timeline's by default. */
export interface ControlsParts {
  /** Today, Back and Forward (the title always shows). */
  readonly navigation: boolean;
  /** The views the picker offers, as `ui.view.<view>` names them; none: no picker. */
  readonly views: readonly string[];
  /** "Group by", Expand all and Collapse all. */
  readonly grouping: boolean;
}

const TIMELINE_PARTS: ControlsParts = { navigation: true, views: VIEWS, grouping: true };

export class Controls {
  readonly element: HTMLElement;
  readonly #t: Translate;
  readonly #today: HTMLButtonElement;
  readonly #back: HTMLButtonElement;
  readonly #forward: HTMLButtonElement;
  readonly #title: HTMLElement;
  readonly #view: HTMLSelectElement;
  readonly #groupLabel: HTMLLabelElement;
  readonly #group: HTMLSelectElement;
  readonly #expand: HTMLButtonElement;
  readonly #collapse: HTMLButtonElement;
  readonly #filter: HTMLButtonElement;
  readonly #grouping: HTMLElement;
  #parts: ControlsParts;
  #groupings = '';

  constructor(parent: HTMLElement, handlers: ControlsHandlers, t: Translate, parts: ControlsParts = TIMELINE_PARTS) {
    this.#t = t;
    this.#parts = parts;
    const document = parent.ownerDocument;
    const button = (name: string, run: () => void, text = '') => {
      const element = document.createElement('button');
      element.type = 'button';
      element.name = name;
      element.className = 'os-toolbar-button';
      element.textContent = text;
      element.addEventListener('click', run);
      return element;
    };
    this.element = document.createElement('div');
    this.element.className = 'os-controls';
    const nav = document.createElement('div');
    nav.className = 'os-nav';
    this.#today = button('today', () => handlers.today());
    this.#back = button('back', () => handlers.back(), '‹');
    this.#forward = button('forward', () => handlers.forward(), '›');
    this.#title = document.createElement('span');
    this.#title.className = 'os-period';
    this.#title.setAttribute('aria-live', 'polite');
    this.#view = document.createElement('select');
    this.#view.name = 'view';
    this.#view.addEventListener('change', () => handlers.view?.(this.#view.value));
    nav.append(this.#today, this.#back, this.#forward, this.#title, this.#view);
    const grouping = document.createElement('div');
    grouping.className = 'os-grouping';
    this.#grouping = grouping;
    this.#groupLabel = document.createElement('label');
    this.#group = document.createElement('select');
    this.#group.name = 'group-by';
    this.#group.addEventListener('change', () => handlers.groupBy?.(this.#group.value));
    this.#groupLabel.append(document.createElement('span'), this.#group);
    this.#expand = button('expand-all', () => handlers.expandAll?.());
    this.#collapse = button('collapse-all', () => handlers.collapseAll?.());
    grouping.append(this.#groupLabel, this.#expand, this.#collapse);
    this.#filter = button('filter', () => handlers.toggleFilter(this.#filter));
    this.#filter.setAttribute('aria-haspopup', 'dialog');
    this.#filter.setAttribute('aria-expanded', 'false');
    this.element.append(nav, grouping, this.#filter);
    parent.append(this.element);
  }

  /** Which controls show, from the next render (the list's navigation goes in the inbox). */
  set parts(value: ControlsParts) {
    this.#parts = value;
  }

  /** The Filter button, which the panel opens under. */
  get filterButton(): HTMLButtonElement {
    return this.#filter;
  }

  render(state: ControlsState): void {
    const t = this.#t;
    const parts = this.#parts;
    for (const button of [this.#today, this.#back, this.#forward]) button.hidden = !parts.navigation;
    this.#view.hidden = parts.views.length === 0;
    this.#grouping.hidden = !parts.grouping;
    this.#today.textContent = t('ui.nav.today');
    this.#back.setAttribute('aria-label', t('ui.nav.back'));
    this.#back.title = t('ui.nav.back');
    this.#forward.setAttribute('aria-label', t('ui.nav.forward'));
    this.#forward.title = t('ui.nav.forward');
    this.#title.textContent = state.title;
    this.#view.setAttribute('aria-label', t('ui.nav.view'));
    this.#options(
      this.#view,
      parts.views.map((view) => ({ value: view, label: t(`ui.view.${view}`) })),
    );
    this.#view.value = state.view;
    const caption = this.#groupLabel.firstElementChild;
    if (caption) caption.textContent = t('ui.group.by');
    const groupings = JSON.stringify(state.groupings ?? []);
    if (groupings !== this.#groupings) {
      this.#groupings = groupings;
      this.#options(this.#group, state.groupings ?? []);
    }
    this.#group.value = state.groupBy ?? '';
    this.#expand.textContent = t('ui.group.expand_all');
    this.#collapse.textContent = t('ui.group.collapse_all');
    this.#expand.hidden = !state.expandable;
    this.#collapse.hidden = !state.expandable;
    this.#filter.textContent = t('ui.filter.button', { count: state.filterCount });
  }

  #options(select: HTMLSelectElement, items: readonly { value: string; label: string }[]): void {
    const same =
      select.options.length === items.length &&
      items.every(
        (item, index) => select.options[index]?.value === item.value && select.options[index]?.text === item.label,
      );
    if (same) return;
    const document = select.ownerDocument;
    select.replaceChildren(
      ...items.map((item) => {
        const option = document.createElement('option');
        option.value = item.value;
        option.textContent = item.label;
        return option;
      }),
    );
  }
}
