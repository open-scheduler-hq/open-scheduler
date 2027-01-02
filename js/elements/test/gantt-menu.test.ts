// @vitest-environment happy-dom
/** Asking for a row's menu (M12 spec §5.1): the right button, the menu key, Shift+F10, and a finger held on a row. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Chart } from '../src/gantt/chart';
import { HOLD_MS, type MenuAsked, watchMenu } from '../src/gantt/menu';
import type { GanttTask } from '../src/gantt/types';

const task = (id: string) => ({ id, name: id, ...(id === 'done' && { heading: true }) }) as GanttTask;

/** A chart with the rows `dig`, `paint`, `done`, a heading, and `last`, which is no task; `dig` has a bar too. */
function view(taken = true) {
  document.body.innerHTML = '';
  const element = document.body.appendChild(document.createElement('div'));
  element.innerHTML = `
    <div class="b-grid-headers"><b id="header"></b></div>
    <div class="b-grid-row" data-id="dig"><div class="b-grid-cell" tabindex="0" id="dig"></div></div>
    <div class="b-grid-row" data-id="paint"><div class="b-grid-cell" tabindex="0" id="paint"><i class="b-editor"><input></i></div></div>
    <div class="b-grid-row" data-id="done"><div class="b-grid-cell" tabindex="0" id="done"></div></div>
    <div class="b-grid-row" data-id="last"><div class="b-grid-cell" tabindex="0" id="last"></div></div>
    <div class="b-gantt-task-wrap" data-task-id="dig" tabindex="0" id="bar"></div>`;
  const at = (id: string) => element.querySelector(`#${id}`) as HTMLElement;
  const state = { selected: [] as string[], editing: false, focusGoes: false };
  const chart = {
    gantt: { element },
    selected: () => state.selected,
    get editing() {
      return state.editing;
    },
    get focusGoes() {
      return state.focusGoes;
    },
    scroller: element,
    taskAt: (from: Element) => {
      const row = from.closest<HTMLElement>('.b-gantt-task-wrap, .b-grid-row');
      const id = row?.dataset.taskId ?? row?.dataset.id;
      return id && id !== 'last' ? task(id) : undefined;
    },
    task: (id: string) => (id === 'last' ? undefined : task(id)),
  } as unknown as Chart;
  const asked: MenuAsked[] = [];
  const gone = new AbortController();
  watchMenu(
    chart,
    (detail) => {
      asked.push(detail);
      return taken;
    },
    gone.signal,
  );
  const send = (to: HTMLElement, event: Event) => {
    to.dispatchEvent(event);
    return event.defaultPrevented;
  };
  const point = (type: string, pointerType: string, x = 0, y = 0, more: PointerEventInit = {}) =>
    new PointerEvent(type, {
      pointerType,
      clientX: x,
      clientY: y,
      pointerId: 1,
      bubbles: true,
      cancelable: true,
      composed: true,
      ...more,
    });
  const key = (name: string, more: KeyboardEventInit = {}) =>
    new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true, composed: true, ...more });
  return { at, state, asked, gone, send, point, key };
}

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

describe('the event Bryntum makes itself', () => {
  // After Shift+F10 and after a finger's hold (its GlobalEvents.js); it stays in the shadow root, and a browser's doesn't.
  const made = () => new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 7, clientY: 7 });

  it('asks for nothing, as the key and the finger have asked already', () => {
    const { at, asked, send, point, key } = view();
    expect(send(at('dig'), made())).toBe(true);
    send(at('dig'), key('F10', { shiftKey: true }));
    send(at('dig'), made());
    expect(asked).toHaveLength(1);
    send(at('paint'), point('pointerdown', 'touch', 5, 5));
    vi.advanceTimersByTime(HOLD_MS);
    send(at('paint'), made());
    expect(asked.map(({ id }) => id)).toEqual(['dig', 'paint']);
  });
});

describe('the right button', () => {
  it('asks for the menu of a row or a bar, where the pointer is, and keeps the browser’s away', () => {
    const { at, asked, send, point } = view();
    expect(send(at('paint'), point('contextmenu', 'mouse', 40, 50))).toBe(true);
    expect(send(at('bar'), point('contextmenu', 'mouse', 90, 20))).toBe(true);
    expect(asked).toEqual([
      { id: 'paint', ids: ['paint'], x: 40, y: 50 },
      { id: 'dig', ids: ['dig'], x: 90, y: 20 },
    ]);
  });

  it('leaves the browser’s menu where the page doesn’t take the event', () => {
    const { at, asked, send, point } = view(false);
    expect(send(at('paint'), point('contextmenu', 'mouse', 40, 50))).toBe(false);
    expect(asked).toHaveLength(1);
  });

  it('asks for nothing on a heading over tasks, by no way', () => {
    const { at, asked, send, point, key } = view();
    expect(send(at('done'), point('contextmenu', 'mouse'))).toBe(false);
    expect(send(at('done'), key('F10', { shiftKey: true }))).toBe(false);
    send(at('done'), point('pointerdown', 'touch', 5, 5));
    vi.advanceTimersByTime(HOLD_MS);
    expect(asked).toEqual([]);
  });

  it('asks for nothing over the columns, at the last row or in an editor, and leaves the browser’s menu there', () => {
    const { at, asked, send, point } = view();
    for (const place of [at('header'), at('last'), at('paint').querySelector('input') as HTMLElement]) {
      expect(send(place, point('contextmenu', 'mouse'))).toBe(false);
    }
    expect(asked).toEqual([]);
  });

  it('brings all chosen rows if it was pressed on one of them, as they were before the press', () => {
    const { at, state, asked, send, point } = view();
    state.selected = ['dig', 'paint', 'last'];
    send(at('paint'), point('pointerdown', 'mouse', 1, 1, { button: 0, ctrlKey: true })); // a Mac's other way
    state.selected = ['dig'];
    send(at('paint'), point('contextmenu', 'mouse', 1, 1));
    state.selected = ['dig'];
    send(at('paint'), point('pointerdown', 'mouse', 1, 1, { button: 2 }));
    send(at('paint'), point('contextmenu', 'mouse', 1, 1));
    expect(asked.map(({ ids }) => ids)).toEqual([['dig', 'paint'], ['paint']]);
  });

  it('brings those chosen now, however it was asked, once the press before is over', () => {
    const { at, state, asked, send, point, key } = view();
    const presses = {
      click: () => send(at('dig'), point('click', 'mouse')),
      key: () => send(at('dig'), key('ArrowDown')),
    };
    for (const end of Object.values(presses)) {
      state.selected = ['dig', 'paint'];
      send(at('dig'), point('pointerdown', 'mouse', 1, 1, { button: 0 }));
      state.selected = ['dig'];
      end();
      // A screen reader's own command for it: no press of a button, and no key that the page hears.
      send(at('dig'), new MouseEvent('contextmenu', { bubbles: true, cancelable: true, composed: true }));
      expect(asked.at(-1)?.ids).toEqual(['dig']);
    }
  });

  it('keeps what was chosen before the press while Ctrl is held, which repeats itself', () => {
    const { at, state, asked, send, point, key } = view();
    state.selected = ['dig', 'paint'];
    send(at('paint'), point('pointerdown', 'mouse', 1, 1, { button: 2, ctrlKey: true }));
    state.selected = ['dig'];
    send(at('paint'), key('Control', { ctrlKey: true, repeat: true }));
    send(at('paint'), point('contextmenu', 'mouse', 1, 1));
    expect(asked.at(-1)?.ids).toEqual(['dig', 'paint']);
  });
});

describe('the keyboard', () => {
  it('asks with the menu key and with Shift+F10 at the cell or the bar itself', () => {
    const { at, asked, send, key } = view();
    const box = (to: HTMLElement, left: number, top: number, width: number, height: number) => {
      to.getBoundingClientRect = () => new DOMRect(left, top, width, height);
    };
    box(at('paint').ownerDocument.body.firstElementChild as HTMLElement, 0, 0, 800, 400);
    box(at('paint'), 20, 72, 180, 36);
    box(at('bar'), 300, 36, 90, 20);
    at('paint').focus();
    expect(send(at('paint'), key('ContextMenu'))).toBe(true);
    at('bar').focus();
    expect(send(at('bar'), key('F10', { shiftKey: true }))).toBe(true);
    expect(asked).toEqual([
      { id: 'paint', ids: ['paint'], x: 20, y: 108 },
      { id: 'dig', ids: ['dig'], x: 300, y: 56 },
    ]);
  });

  it('asks inside the chart, where the cell is partly out of its view', () => {
    const { at, asked, send, key } = view();
    const chart = at('paint').ownerDocument.body.firstElementChild as HTMLElement;
    chart.getBoundingClientRect = () => new DOMRect(10, 20, 800, 400);
    at('bar').getBoundingClientRect = () => new DOMRect(-300, 410, 900, 20); // begins before it, ends below it
    at('paint').getBoundingClientRect = () => new DOMRect(900, -40, 90, 20);
    send(at('bar'), key('ContextMenu'));
    send(at('paint'), key('ContextMenu'));
    expect(asked.map(({ x, y }) => [x, y])).toEqual([
      [10, 420],
      [810, 20],
    ]);
  });

  it('asks once, though the browser then sends its own event too', () => {
    const { at, asked, send, key, point } = view();
    at('paint').focus();
    send(at('paint'), key('ContextMenu'));
    expect(send(at('paint'), point('contextmenu', '', 300, 300, { pointerId: -1 }))).toBe(true);
    expect(asked).toHaveLength(1);
    vi.advanceTimersByTime(1000);
    send(at('paint'), point('contextmenu', 'mouse', 3, 3));
    expect(asked).toHaveLength(2);
  });

  it('leaves the keys to a page that doesn’t take them, to an editor, and F10 alone', () => {
    const none = view(false);
    none.at('paint').focus();
    expect(none.send(none.at('paint'), none.key('ContextMenu'))).toBe(false);
    const { at, state, asked, send, key } = view();
    at('paint').focus();
    expect(send(at('paint'), key('F10'))).toBe(false);
    state.editing = true;
    expect(send(at('paint'), key('ContextMenu'))).toBe(false);
    expect(asked).toEqual([]);
  });

  it('asks nothing for a task that is just being deleted', () => {
    const { at, state, asked, send, key } = view();
    at('paint').focus();
    state.focusGoes = true;
    send(at('paint'), key('ContextMenu'));
    expect(asked).toEqual([]);
  });
});

describe('a finger', () => {
  it('asks once it was held on a row, and what it does on going up is nothing more', () => {
    const { at, asked, send, point } = view();
    const click = vi.fn();
    at('dig').addEventListener('click', click);
    send(at('dig'), point('pointerdown', 'touch', 30, 40));
    vi.advanceTimersByTime(HOLD_MS - 1);
    expect(asked).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(asked).toEqual([{ id: 'dig', ids: ['dig'], x: 30, y: 40 }]);
    // Android's own event comes too, and the browser would make a click of the finger's way up.
    expect(send(at('dig'), point('contextmenu', 'touch', 30, 40))).toBe(true);
    send(at('dig'), point('pointerup', 'touch', 30, 40));
    expect(send(at('dig'), new Event('touchend', { bubbles: true, cancelable: true }))).toBe(true);
    send(at('dig'), point('click', 'touch', 30, 40));
    expect(asked).toHaveLength(1);
    expect(click).not.toHaveBeenCalled();
    // The next tap is a tap again.
    send(at('dig'), point('pointerdown', 'touch', 30, 40));
    send(at('dig'), point('pointerup', 'touch', 30, 40));
    expect(send(at('dig'), new Event('touchend', { bubbles: true, cancelable: true }))).toBe(false);
    send(at('dig'), point('click', 'touch', 30, 40));
    expect(click).toHaveBeenCalledTimes(1);
  });

  it('asks where the browser’s own event comes first, and not again', () => {
    const { at, asked, send, point } = view();
    send(at('dig'), point('pointerdown', 'touch', 30, 40));
    vi.advanceTimersByTime(HOLD_MS - 100);
    expect(send(at('dig'), point('contextmenu', 'touch', 30, 40))).toBe(true);
    vi.advanceTimersByTime(1000);
    expect(asked).toHaveLength(1);
  });

  it('asks nothing when it moved, went up or became a scroll', () => {
    const { at, asked, send, point } = view();
    for (const [type, x] of [
      ['pointermove', 41],
      ['pointerup', 30],
      ['pointercancel', 30],
    ] as const) {
      send(at('dig'), point('pointerdown', 'touch', 30, 40));
      send(at('dig'), point(type, 'touch', x, 40));
      vi.advanceTimersByTime(1000);
    }
    expect(asked).toEqual([]);
    send(at('dig'), point('pointerdown', 'touch', 30, 40));
    send(at('dig'), point('pointermove', 'touch', 38, 44)); // nobody holds still
    vi.advanceTimersByTime(1000);
    expect(asked).toHaveLength(1);
  });

  it('leaves a second finger to the browser, which zooms with it', () => {
    const { at, asked, send, point } = view();
    send(at('dig'), point('pointerdown', 'touch', 30, 40));
    send(at('dig'), point('pointerdown', 'touch', 90, 40, { pointerId: 2 }));
    vi.advanceTimersByTime(1000);
    expect(asked).toEqual([]);
  });

  it('still is a tap after a hold that the page didn’t take', () => {
    const { at, send, point } = view(false);
    const click = vi.fn();
    at('dig').addEventListener('click', click);
    send(at('dig'), point('pointerdown', 'touch', 30, 40));
    vi.advanceTimersByTime(1000);
    send(at('dig'), point('pointerup', 'touch', 30, 40));
    send(at('dig'), point('click', 'touch', 30, 40));
    expect(click).toHaveBeenCalledTimes(1);
  });
});

it('hears nothing once the chart is gone', () => {
  const { at, asked, gone, send, point } = view();
  send(at('dig'), point('pointerdown', 'touch', 30, 40));
  gone.abort();
  vi.advanceTimersByTime(1000);
  send(at('dig'), point('contextmenu', 'mouse'));
  expect(asked).toEqual([]);
});
