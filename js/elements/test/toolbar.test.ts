// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Toolbar } from '../src/toolbar';

describe('Toolbar', () => {
  let root: ShadowRoot;
  let timeline: HTMLElement;
  let toolbar: Toolbar;

  beforeEach(() => {
    const host = document.createElement('div');
    document.body.append(host);
    root = host.attachShadow({ mode: 'open' });
    timeline = document.createElement('div');
    root.append(timeline);
    toolbar = new Toolbar(root, timeline);
  });

  afterEach(() => {
    document.body.replaceChildren();
  });

  function bar(): HTMLElement {
    const found = root.querySelector<HTMLElement>('.os-toolbar');
    if (!found) throw new Error('no toolbar');
    return found;
  }

  function texts(): (string | null)[] {
    return [...bar().querySelectorAll('button')].map((button) => button.textContent);
  }

  it('is a row before the timeline, hidden until it has actions', () => {
    expect(bar().nextElementSibling).toBe(timeline);
    // A labelled group, not a `toolbar`: that role promises arrow keys between its controls, and its selects use them.
    expect(bar().getAttribute('role')).toBe('group');
    expect(bar().hidden).toBe(true);
    toolbar.render([], 'Actions');
    expect(bar().hidden).toBe(true);
  });

  it('shows a button per action, as text, that runs it', () => {
    const run = vi.fn();
    toolbar.render([{ id: 'csv', text: '<b>CSV</b>', run }], 'Actions');
    expect(bar().hidden).toBe(false);
    expect(bar().getAttribute('aria-label')).toBe('Actions');
    expect(texts()).toEqual(['<b>CSV</b>']);
    expect(bar().querySelector('b')).toBeNull();
    expect(bar().querySelector('button')?.type).toBe('button');
    bar().querySelector('button')?.click();
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('keeps its buttons, and so the focus, when the same actions render again, and runs the latest', () => {
    const first = vi.fn();
    const second = vi.fn();
    toolbar.render([{ id: 'csv', text: 'CSV', run: first }], 'Actions');
    const button = bar().querySelector('button');
    toolbar.render([{ id: 'csv', text: 'CSV', run: second }], 'Aktionen');
    expect(bar().querySelector('button')).toBe(button);
    expect(bar().getAttribute('aria-label')).toBe('Aktionen');
    button?.click();
    expect([first.mock.calls.length, second.mock.calls.length]).toEqual([0, 1]);
  });

  it('follows the actions when they change, and hides when they’re gone', () => {
    const run = vi.fn();
    toolbar.render([{ id: 'a', text: 'A', run }], 'Actions');
    toolbar.render(
      [
        { id: 'b', text: 'B', run },
        { id: 'a', text: 'A', run },
      ],
      'Actions',
    );
    expect(texts()).toEqual(['B', 'A']);
    toolbar.render([{ id: 'a', text: 'A2', run }], 'Actions');
    expect(texts()).toEqual(['A2']);
    toolbar.render([], 'Actions');
    expect(bar().hidden).toBe(true);
    expect(texts()).toEqual([]);
  });

  it('holds our controls before the plugins’ buttons, and shows while they show', () => {
    const slot = toolbar.controls;
    const ours = document.createElement('button');
    ours.textContent = 'Today';
    slot.append(ours);
    expect(bar().querySelector('.os-toolbar-menu')?.firstElementChild).toBe(slot); // the menu holds it all when narrow
    expect(bar().hidden).toBe(true); // the slot starts hidden
    toolbar.showControls(true);
    expect([bar().hidden, slot.hidden]).toEqual([false, false]);
    toolbar.render([{ id: 'csv', text: 'CSV', run: vi.fn() }], 'Actions');
    expect(texts()).toEqual(['Today', 'CSV']);
    toolbar.showControls(false);
    expect([bar().hidden, slot.hidden]).toEqual([false, true]); // the plugin's button still shows
    toolbar.render([], 'Actions');
    expect(bar().hidden).toBe(true);
  });
  describe('narrow (M5 spec §16.1)', () => {
    function more(): HTMLButtonElement {
      const found = bar().querySelector<HTMLButtonElement>('.os-toolbar-more');
      if (!found) throw new Error('no ⋯ button');
      return found;
    }

    function menu(): HTMLElement {
      const found = bar().querySelector<HTMLElement>('.os-toolbar-menu');
      if (!found) throw new Error('no menu');
      return found;
    }

    function narrowToolbar(run = vi.fn()) {
      const today = document.createElement('button');
      today.name = 'today';
      const filter = document.createElement('button');
      filter.name = 'filter';
      filter.setAttribute('aria-haspopup', 'dialog');
      const view = document.createElement('select');
      view.name = 'view';
      toolbar.controls.append(today, filter, view);
      toolbar.showControls(true);
      toolbar.render([{ id: 'export', text: 'Export', run }], 'Actions', 'More');
      toolbar.narrow = true;
      return { today, filter, view, run };
    }

    it('shows one ⋯ button, named, whose menu holds every control and button', () => {
      const { today, view } = narrowToolbar();
      expect(more().hidden).toBe(false);
      expect(more().textContent).toBe('⋯');
      expect(more().getAttribute('aria-label')).toBe('More');
      expect(more().getAttribute('aria-expanded')).toBe('false');
      expect(bar().classList.contains('os-toolbar-narrow')).toBe(true);
      expect(bar().classList.contains('os-toolbar-open')).toBe(false);
      more().click();
      expect(more().getAttribute('aria-expanded')).toBe('true');
      expect(bar().classList.contains('os-toolbar-open')).toBe(true);
      expect(menu().contains(today)).toBe(true);
      expect(menu().contains(view)).toBe(true);
      expect([...menu().querySelectorAll('.os-toolbar-actions button')].map((b) => b.textContent)).toEqual(['Export']);
      more().click();
      expect(bar().classList.contains('os-toolbar-open')).toBe(false);
    });

    it('closes on Escape and on a click outside, not on a click inside', () => {
      narrowToolbar();
      more().click();
      menu().dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, composed: true }));
      expect(bar().classList.contains('os-toolbar-open')).toBe(true);
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      expect(bar().classList.contains('os-toolbar-open')).toBe(false);
      more().click();
      document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, composed: true }));
      expect(bar().classList.contains('os-toolbar-open')).toBe(false);
      expect(more().getAttribute('aria-expanded')).toBe('false');
    });

    it('closes when an action runs or a choice changes; a button that opens a panel keeps it open', () => {
      const { today, filter, view, run } = narrowToolbar();
      more().click();
      filter.click();
      expect(bar().classList.contains('os-toolbar-open')).toBe(true);
      today.click();
      expect(bar().classList.contains('os-toolbar-open')).toBe(false);
      more().click();
      view.dispatchEvent(new Event('change', { bubbles: true }));
      expect(bar().classList.contains('os-toolbar-open')).toBe(false);
      more().click();
      (menu().querySelector('.os-toolbar-actions button') as HTMLButtonElement).click();
      expect(run).toHaveBeenCalledOnce();
      expect(bar().classList.contains('os-toolbar-open')).toBe(false);
    });

    it('stays open for what the user does in a panel shown in it: Filter’s Clear, a box, a choice', () => {
      const { filter } = narrowToolbar();
      more().click();
      filter.click();
      const panel = document.createElement('div');
      panel.setAttribute('role', 'dialog');
      const clear = document.createElement('button');
      clear.type = 'button';
      const box = document.createElement('input');
      box.type = 'checkbox';
      const choice = document.createElement('select');
      panel.append(clear, box, choice);
      filter.after(panel);
      clear.click();
      box.click();
      choice.dispatchEvent(new Event('change', { bubbles: true }));
      expect(bar().classList.contains('os-toolbar-open')).toBe(true);
    });

    describe('with controls that stay in the row', () => {
      function keeping() {
        const nav = document.createElement('div');
        const [today, title] = [document.createElement('button'), document.createElement('span')];
        for (const element of [today, title]) element.dataset.keep = '';
        const view = document.createElement('select');
        nav.append(today, title, view);
        toolbar.controls.append(nav);
        toolbar.showControls(true);
        toolbar.render([{ id: 'export', text: 'Export', run: vi.fn() }], 'Actions', 'More');
        return { nav, today, title, view };
      }

      it('shows them before the ⋯ button, and the rest in its menu', () => {
        const { today, title, view } = keeping();
        toolbar.narrow = true;
        expect([...bar().children]).toEqual([today.parentElement, more(), menu()]);
        expect([...(today.parentElement?.children ?? [])]).toEqual([today, title]);
        expect(menu().contains(view)).toBe(true);
      });

      it('puts them back in their place as it widens, and keeps the focus on them either way', () => {
        const { nav, today, title, view } = keeping();
        today.focus();
        toolbar.narrow = true;
        expect(root.activeElement).toBe(today);
        toolbar.narrow = false;
        expect([...nav.children]).toEqual([today, title, view]);
        expect(bar().querySelector('.os-toolbar-kept')).toBeNull();
        expect(root.activeElement).toBe(today);
      });

      it('closes the menu when one of them is pressed', () => {
        const { today } = keeping();
        toolbar.narrow = true;
        more().click();
        today.click();
        expect(bar().classList.contains('os-toolbar-open')).toBe(false);
      });

      it('hides them with the controls: the page has its own', () => {
        const { today } = keeping();
        toolbar.narrow = true;
        toolbar.showControls(false);
        expect(today.closest('[hidden]')).not.toBeNull();
        toolbar.showControls(true);
        expect(today.closest('[hidden]')).toBeNull();
      });
    });

    it('widening shows the row again and closes the menu; the ⋯ button hides', () => {
      narrowToolbar();
      more().click();
      toolbar.narrow = false;
      expect(bar().classList.contains('os-toolbar-narrow')).toBe(false);
      expect(bar().classList.contains('os-toolbar-open')).toBe(false);
      expect(more().hidden).toBe(true);
      toolbar.narrow = true;
      expect(bar().classList.contains('os-toolbar-open')).toBe(false);
    });

    it('hands the focus over as it widens, from the ⋯ button that goes to the first of what its menu held', () => {
      const { today } = narrowToolbar();
      more().focus();
      toolbar.narrow = false;
      expect(root.activeElement).toBe(today);
    });

    it('hands the focus over as it narrows, from what goes into the menu to the ⋯ button', () => {
      const { filter } = narrowToolbar();
      toolbar.narrow = false;
      filter.focus();
      toolbar.narrow = true;
      expect(root.activeElement).toBe(more());
    });

    it('takes no focus that isn’t in the row', () => {
      narrowToolbar();
      const elsewhere = document.createElement('button');
      document.body.append(elsewhere);
      elsewhere.focus();
      toolbar.narrow = false;
      expect(document.activeElement).toBe(elsewhere);
      elsewhere.remove();
    });
  });

  describe('too wide for its row', () => {
    /** Each control and button 100 px wide, and the row as wide as said: the test's page lays nothing out. */
    let room = 1000;

    beforeEach(() => {
      room = 1000;
      const shown = (element: Element) => !element.closest('[hidden], .os-folded');
      vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(() => room);
      vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
        // Side by side from 0 on: the controls, the actions, the ⋯ button.
        const row = [...bar().querySelectorAll('button, select')].filter(shown);
        const own = row.filter((element) => this.contains(element));
        const left = own[0] ? row.indexOf(own[0]) * 100 : 0;
        return new DOMRect(left, 0, own.length * 100, 32);
      });
    });

    afterEach(() => vi.restoreAllMocks());

    /** Today, Expand, Collapse and Utilization, then the plugins' CSV and Subscribe: 600 px in all. */
    function wideToolbar() {
      const runs: string[] = [];
      const button = (name: string, fold?: number) => {
        const made = document.createElement('button');
        made.textContent = name;
        made.addEventListener('click', () => runs.push(name));
        if (fold) made.dataset.fold = String(fold);
        toolbar.controls.append(made);
        return made;
      };
      const controls = [button('Today'), button('Expand', 1), button('Collapse', 1), button('Utilization', 2)];
      toolbar.showControls(true);
      const items = ['CSV', 'Subscribe'].map((text) => ({ id: text, text, run: () => void runs.push(text) }));
      toolbar.render(items, 'Actions', 'More');
      return { controls, items, runs };
    }

    const more = () => bar().querySelector<HTMLButtonElement>('.os-toolbar-more:not([hidden])');
    const menu = () => bar().querySelector<HTMLElement>('.os-toolbar-folded');
    /** The row's own buttons that show, without the ⋯ and its menu. */
    const row = () =>
      [...bar().querySelectorAll('.os-toolbar-menu button')]
        .filter((button) => !button.closest('[hidden], .os-folded'))
        .map((button) => button.textContent);
    const listed = () => [...(menu()?.querySelectorAll('button') ?? [])].map((button) => button.textContent);

    it('leaves everything in the row while it fits', () => {
      wideToolbar();
      expect(row()).toEqual(['Today', 'Expand', 'Collapse', 'Utilization', 'CSV', 'Subscribe']);
      expect(more()).toBeNull();
      expect(menu()).toBeNull();
    });

    it('puts the plugins’ buttons into a ⋯ menu first, then the controls that may go, in their order', () => {
      room = 550;
      const { items } = wideToolbar();
      expect(row()).toEqual(['Today', 'Expand', 'Collapse', 'Utilization']);
      expect(more()?.getAttribute('aria-label')).toBe('More');
      expect(more()?.getAttribute('aria-expanded')).toBe('false');
      expect(bar().lastElementChild).toBe(more()); // after what it holds the rest of
      room = 450;
      toolbar.render(items, 'Actions', 'More');
      expect(row()).toEqual(['Today', 'Utilization']);
      room = 250;
      toolbar.render(items, 'Actions', 'More');
      expect(row()).toEqual(['Today']);
      more()?.click();
      expect(listed()).toEqual(['Expand', 'Collapse', 'Utilization', 'CSV', 'Subscribe']);
      expect(more()?.getAttribute('aria-expanded')).toBe('true');
      room = 600;
      toolbar.render(items, 'Actions', 'More');
      expect(row()).toHaveLength(6);
      expect(more()).toBeNull();
      expect(menu()).toBeNull();
    });

    it('runs what is chosen from the menu, which closes and gives the ⋯ button the focus', () => {
      room = 450;
      const { runs } = wideToolbar();
      more()?.click();
      const chosen = [...(menu()?.querySelectorAll('button') ?? [])];
      chosen.find((button) => button.textContent === 'Subscribe')?.click();
      expect(runs).toEqual(['Subscribe']);
      expect(menu()).toBeNull();
      expect(more()?.getAttribute('aria-expanded')).toBe('false');
      expect(root.activeElement).toBe(more());
      more()?.click();
      [...(menu()?.querySelectorAll('button') ?? [])].find((button) => button.textContent === 'Expand')?.click();
      expect(runs).toEqual(['Subscribe', 'Expand']);
    });

    it('says in the menu which of them is on, and leaves out what doesn’t show', () => {
      room = 250;
      const { controls } = wideToolbar();
      controls[3]?.setAttribute('aria-pressed', 'true');
      if (controls[1]) controls[1].hidden = true;
      more()?.click();
      expect(listed()).toEqual(['Collapse', 'Utilization', 'CSV', 'Subscribe']);
      expect(menu()?.querySelector('[aria-pressed="true"]')?.textContent).toBe('Utilization');
    });

    it('closes the menu on Escape, with the focus on the ⋯ button, and on a click outside', () => {
      room = 450;
      wideToolbar();
      more()?.click();
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      expect(menu()).toBeNull();
      expect(root.activeElement).toBe(more());
      more()?.click();
      document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, composed: true }));
      expect(menu()).toBeNull();
    });

    it('closes the menu when Tab leaves it, and keeps it open from one entry to the next and back to the button', () => {
      room = 450;
      wideToolbar();
      more()?.focus();
      more()?.click();
      const [first, second] = menu()?.querySelectorAll('button') ?? [];
      first?.focus();
      second?.focus();
      more()?.focus();
      expect(menu()).not.toBeNull();
      second?.focus();
      const after = document.createElement('button');
      root.append(after);
      after.focus();
      expect(menu()).toBeNull();
      expect(root.activeElement).toBe(after);
    });

    it('fits again once a control’s text or its showing has changed', async () => {
      room = 600;
      const { controls } = wideToolbar();
      expect(more()).toBeNull();
      const another = document.createElement('button');
      another.textContent = 'Filter';
      toolbar.controls.append(another);
      await vi.waitFor(() => expect(row()).toEqual(['Today', 'Expand', 'Collapse', 'Utilization', 'Filter']));
      if (controls[0]) controls[0].hidden = true;
      await vi.waitFor(() => expect(more()).toBeNull());
    });

    it('ends its menu under its button, and keeps all of it within the row', () => {
      room = 450;
      wideToolbar(); // Today, Utilization and, from 200 to 300, the ⋯ button
      const laidOut = vi.mocked(HTMLElement.prototype.getBoundingClientRect).getMockImplementation();
      let width = 0;
      vi.mocked(HTMLElement.prototype.getBoundingClientRect).mockImplementation(function (this: HTMLElement) {
        if (this === bar()) return new DOMRect(0, 0, room, 32);
        if (this === menu()) return new DOMRect(0, 0, width, 200);
        return laidOut?.call(this) ?? new DOMRect();
      });
      const endsAt = (menuWidth: number) => {
        width = menuWidth;
        more()?.click();
        const end = menu()?.style.insetInlineEnd;
        more()?.click();
        return end;
      };
      expect(endsAt(120)).toBe('150px');
      expect(endsAt(380)).toBe('70px'); // from the row's start on
      expect(endsAt(500)).toBe('0px');
      bar().style.direction = 'rtl';
      expect(endsAt(120)).toBe('200px');
      expect(endsAt(380)).toBe('70px');
    });

    it('leaves out the word before the grouping where the row is still too long with all of them in the menu', () => {
      const tight = () => bar().classList.contains('os-toolbar-tight');
      room = 200;
      const { items } = wideToolbar();
      expect(row()).toEqual(['Today']); // and the ⋯ button
      expect(tight()).toBe(false);
      room = 150;
      toolbar.render(items, 'Actions', 'More');
      expect(tight()).toBe(true);
      room = 200;
      toolbar.render(items, 'Actions', 'More');
      expect(tight()).toBe(false);
      room = 150;
      toolbar.render(items, 'Actions', 'More');
      toolbar.narrow = true; // stacked, there's room for the word
      expect(tight()).toBe(false);
    });

    it('has smaller buttons where it wraps on the narrowest phones, and only there', () => {
      const { items } = wideToolbar();
      for (const name of ['Resources', 'Filter', 'Year']) {
        const stays = document.createElement('button');
        stays.textContent = name;
        toolbar.controls.append(stays);
      }
      const small = (width: number) => {
        room = width;
        toolbar.render(items, 'Actions', 'More');
        return bar().classList.contains('os-toolbar-small');
      };
      expect([296, 316, 336, 390].map(small)).toEqual([true, true, false, false]); // 320, 340, 360 and 414 px phones
      room = 296;
      toolbar.narrow = true;
      expect(small(296)).toBe(false);
    });

    it('keeps the focus on the ⋯ button as the element gets narrow and wide again', () => {
      room = 450;
      wideToolbar();
      more()?.focus();
      toolbar.narrow = true;
      expect(root.activeElement).toBe(more());
      toolbar.narrow = false;
      expect(more()).not.toBeNull();
      expect(root.activeElement).toBe(more());
    });

    it('hands the focus over between the ⋯ button and what it folds, as the row gets room and loses it', () => {
      room = 450;
      const { items } = wideToolbar();
      more()?.focus();
      room = 600;
      toolbar.render(items, 'Actions', 'More');
      expect(more()).toBeNull();
      expect(root.activeElement?.textContent).toBe('Expand'); // the first that came out of the menu
      room = 450;
      toolbar.render(items, 'Actions', 'More');
      expect(root.activeElement).toBe(more());
    });

    it('is the one ⋯ button of a narrow element, which holds everything', () => {
      room = 450;
      const { controls } = wideToolbar();
      toolbar.narrow = true;
      expect(bar().querySelectorAll('.os-toolbar-more')).toHaveLength(1);
      expect(bar().firstElementChild).toBe(more());
      expect(bar().querySelector('.os-folded')).toBeNull();
      more()?.click();
      expect(bar().classList.contains('os-toolbar-open')).toBe(true);
      expect(menu()).toBeNull();
      expect(
        bar()
          .querySelector('.os-toolbar-menu')
          ?.contains(controls[1] as Node),
      ).toBe(true);
      toolbar.narrow = false;
      expect(row()).toEqual(['Today', 'Utilization']);
      expect(bar().lastElementChild).toBe(more());
    });
  });
});
