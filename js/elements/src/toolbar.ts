/**
 * `<os-timeline>`'s toolbar (M4 spec §10.3, M5 spec §10): a row above the timeline, our own markup and not Bryntum's.
 * Our controls come first (navigation, grouping, filter), then the plugins' buttons; it hides when it shows neither.
 * Button texts go in with `textContent`. It's a labelled `group`, not a `toolbar`: that role promises arrow keys between
 * its controls, which its selects need for themselves; Tab reaches each control.
 *
 * Narrow (M5 spec §16.1), the row is the controls marked `data-keep` (Today, Back and Forward, the period's title) and a
 * "⋯" button whose menu holds every other control and button, stacked. Escape, a click outside, a press on what stayed
 * in the row, or anything run from it closes the menu; a button that opens a panel of its own (`aria-haspopup`:
 * Filter, the resource picker) keeps it open, its panel shows in it, and what the user does in the panel keeps it open
 * too.
 *
 * Wider than that but too narrow for one row, the "⋯" button stands at the row's end and lists what there is no room for:
 * first the plugins' buttons, then the controls marked `data-fold`, the lowest number first. Then the word before the
 * grouping goes, for the eye alone, and what still doesn't fit wraps, all of it as one row. The buttons themselves stay
 * where they are, unseen: the menu's run them.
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

/** An element narrower than this, on a phone 340 px wide or less, gets smaller buttons where its row wraps. */
const SMALL_PX = 330;

export class Toolbar {
  readonly #bar: HTMLElement;
  readonly #menu: HTMLElement;
  readonly #controls: HTMLElement;
  readonly #actions: HTMLElement;
  /** Narrow: the controls that stay in the row, and the element they are at the start of otherwise. */
  readonly #kept: HTMLElement;
  #home: HTMLElement | null = null;
  #items: readonly ToolbarItem[] = [];
  #more: HTMLButtonElement | undefined;
  #moreLabel = '';
  #narrow = false;
  /** While the menu is open: the page's listeners that close it. */
  #open: AbortController | undefined;
  /** What the row has no room for, in its order. */
  #folded: readonly HTMLElement[] = [];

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
    this.#kept = document.createElement('div');
    this.#kept.className = 'os-toolbar-kept';
    this.#kept.addEventListener('click', () => this.#close());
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
    // The row's own size follows what is folded: a line of no height has the width alone.
    const ruler = document.createElement('div');
    ruler.className = 'os-toolbar-ruler';
    parent.insertBefore(ruler, this.#bar);
    new ResizeObserver(() => this.#fit()).observe(ruler);
    new MutationObserver(() => this.#fit()).observe(this.#menu, {
      attributeFilter: ['hidden'],
      characterData: true,
      childList: true,
      subtree: true,
    });
    void document.fonts?.ready.then(() => this.#fit()); // measured in the page's own font
  }

  /** Where our own controls go: before the plugins' buttons, hidden until `showControls(true)`. */
  get controls(): HTMLElement {
    return this.#controls;
  }

  showControls(on: boolean): void {
    this.#controls.hidden = !on;
    this.#kept.hidden = !on;
    this.#syncHidden();
    this.#fit();
  }

  /** Narrow, the row folds into the "⋯" menu but for what stays; a change either way closes the menu. */
  set narrow(narrow: boolean) {
    if (narrow === this.#narrow) return;
    this.#keepingFocus(() => {
      this.#narrow = narrow;
      this.#close();
      if (narrow) {
        this.#bar.prepend(this.#moreButton());
        const kept = [...this.#controls.querySelectorAll<HTMLElement>('[data-keep]')];
        this.#home = kept[0]?.parentElement ?? null;
        this.#kept.append(...kept);
        if (kept.length > 0) this.#bar.prepend(this.#kept);
      } else {
        this.#home?.prepend(...this.#kept.children);
        this.#kept.remove();
      }
      this.#bar.classList.toggle('os-toolbar-narrow', narrow);
      if (this.#more) this.#more.hidden = !narrow;
      this.#fit();
    });
  }

  get narrow(): boolean {
    return this.#narrow;
  }

  /**
   * Shows a button per item; `label` names the toolbar for assistive technology, `more` the "⋯" button that holds
   * what isn't in the row.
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
    if (!same) {
      // The buttons run whatever `#items` holds now.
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
    this.#fit();
  }

  /**
   * Folds what the row has no room for, and unfolds what it has room for again. The "⋯" button stays where it is
   * meanwhile, and isn't counted: hidden for a moment, it would lose the focus.
   */
  #fit(): void {
    this.#keepingFocus(() => this.#fold());
  }

  #fold(): void {
    const marked = [...this.#controls.querySelectorAll<HTMLElement>('[data-fold]')];
    for (const element of [this.#actions, ...marked]) element.classList.remove('os-folded');
    this.#bar.classList.remove('os-toolbar-tight', 'os-toolbar-small');
    const folded: HTMLElement[] = [];
    if (!this.#narrow && !this.#bar.hidden) {
      this.#bar.classList.add('os-toolbar-measured');
      const steps = new Map<string, HTMLElement[]>([['', [this.#actions]]]);
      const later = marked.filter((element) => !element.hidden && !this.#controls.hidden);
      later.sort((one, other) => Number(one.dataset.fold) - Number(other.dataset.fold));
      for (const element of later) {
        const step = element.dataset.fold ?? '';
        steps.set(step, [...(steps.get(step) ?? []), element]);
      }
      for (const elements of steps.values()) {
        if (this.#fits(folded.length > 0)) break;
        if (elements.every((element) => element.hidden)) continue;
        for (const element of elements) element.classList.add('os-folded');
        folded.push(...elements);
        const button = this.#moreButton();
        if (button.previousElementSibling !== this.#menu) this.#menu.after(button); // moved, it would lose the focus
        button.hidden = false;
      }
      const tight = !this.#fits(folded.length > 0);
      this.#bar.classList.toggle('os-toolbar-tight', tight);
      this.#bar.classList.toggle('os-toolbar-small', tight && this.#bar.clientWidth < SMALL_PX);
      this.#bar.classList.remove('os-toolbar-measured');
      if (this.#more && folded.length === 0) this.#more.hidden = true;
    }
    const changed =
      folded.length !== this.#folded.length || folded.some((element, index) => element !== this.#folded[index]);
    this.#folded = folded;
    this.#bar.classList.toggle('os-toolbar-folds', folded.length > 0);
    if (changed) this.#close();
    this.#placeMenu();
  }

  /**
   * Runs `change`, which may move what has the focus or take it out of the row, and keeps the focus: on the same
   * control where it still shows, on the "⋯" button where that now holds it, and where the "⋯" button is gone, on the
   * first of what came out of its menu.
   */
  #keepingFocus(change: () => void): void {
    const root = this.#bar.getRootNode() as ShadowRoot;
    const focused = root.activeElement;
    const had = focused instanceof HTMLElement && this.#shows(focused);
    const held = had ? this.#held() : [];
    change();
    if (!had) return;
    const next = [focused, this.#more, ...held].find((element) => element && this.#shows(element));
    if (next && next !== root.activeElement) next.focus();
  }

  /** What the "⋯" button's menu holds: when narrow all but what stays in the row, else what is folded. */
  #held(): HTMLElement[] {
    const controls = [...this.#menu.querySelectorAll<HTMLElement>(':is(button, input, select):not(:disabled)')];
    return this.#narrow ? controls : controls.filter((control) => control.closest('.os-folded'));
  }

  /** Whether a control stands in the row, or in the open menu. */
  #shows(control: HTMLElement): boolean {
    if (!this.#bar.contains(control) || control.closest('[hidden], .os-folded')) return false;
    return !this.#narrow || this.#open !== undefined || !this.#menu.contains(control);
  }

  /**
   * The menu of what is folded ends where its button does, as the row may have room left beside it; but it stays within
   * the row, where a button that had to wrap stands at the start.
   */
  #placeMenu(): void {
    const list = this.#bar.querySelector<HTMLElement>('.os-toolbar-folded');
    if (!list || !this.#more) return;
    const [row, button] = [this.#bar.getBoundingClientRect(), this.#more.getBoundingClientRect()];
    const rtl = getComputedStyle(this.#bar).direction === 'rtl';
    const end = rtl ? button.left - row.left : row.right - button.right;
    list.style.insetInlineEnd = `${Math.max(0, Math.min(end, row.width - list.getBoundingClientRect().width))}px`;
  }

  /** Whether the row's parts, the "⋯" button only `withMore`, stand side by side in it: measured while none wraps. */
  #fits(withMore: boolean): boolean {
    const parts = [this.#controls, this.#actions, withMore ? this.#more : undefined].filter(
      (part) => part && !part.hidden && !part.classList.contains('os-folded'),
    );
    const boxes = parts.map((part) => (part as HTMLElement).getBoundingClientRect());
    if (boxes.length === 0) return true;
    const style = getComputedStyle(this.#bar);
    const room = this.#bar.clientWidth - (parseFloat(style.paddingLeft) || 0) - (parseFloat(style.paddingRight) || 0);
    const width = Math.max(...boxes.map((box) => box.right)) - Math.min(...boxes.map((box) => box.left));
    return width <= room + 0.5; // whole pixels and parts of one
  }

  /** The menu of what is folded: a button for each, which runs the row's own. */
  #listFolded(): HTMLElement {
    const list = this.#bar.ownerDocument.createElement('div');
    list.className = 'os-toolbar-folded';
    const buttons = [...this.#menu.querySelectorAll<HTMLButtonElement>('button')].filter(
      (button) => !button.hidden && button.closest('.os-folded'),
    );
    for (const button of buttons) {
      const copy = button.cloneNode(true) as HTMLButtonElement;
      copy.classList.remove('os-folded');
      copy.addEventListener('click', () => {
        this.#close();
        this.#more?.focus(); // before it runs: a dialog gives the focus back to what had it
        button.click();
      });
      list.append(copy);
    }
    list.addEventListener('focusout', (event) => {
      const next = event.relatedTarget;
      // Tab went on past it. A press outside closes it too, and has nothing here to say where it went.
      if (next instanceof Node && next !== this.#more && !list.contains(next)) this.#close();
    });
    return list;
  }

  #moreButton(): HTMLButtonElement {
    this.#more ??= this.#makeMore();
    return this.#more;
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
    return button;
  }

  #openMenu(): void {
    if (this.#open) return;
    const listening = new AbortController();
    this.#open = listening;
    if (this.#narrow) this.#bar.classList.add('os-toolbar-open');
    else {
      this.#bar.append(this.#listFolded());
      this.#placeMenu();
    }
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
    this.#bar.querySelector('.os-toolbar-folded')?.remove();
    this.#more?.setAttribute('aria-expanded', 'false');
  }

  #syncHidden(): void {
    this.#actions.hidden = this.#items.length === 0;
    this.#bar.hidden = this.#items.length === 0 && this.#controls.hidden;
  }
}
