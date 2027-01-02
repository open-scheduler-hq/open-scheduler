/**
 * Asking for a row's menu (M12 spec §5.1): with the right button, the menu key or Shift+F10, or a finger held on a row
 * or its bar. The element has no menu of its own: it says for which tasks and where, and the page shows one.
 */
import { isTap } from '../touch';
import type { Chart } from './chart';
import type { OsGanttEventMap } from './types';

export type MenuAsked = OsGanttEventMap['os-gantt-menu'];

/** How long a finger is held: as long as Android's own event takes, which iOS doesn't have. */
export const HOLD_MS = 500;
/** So far a finger moves without meaning to. */
const STILL_PX = 10;
/** Some browsers send an event of their own after the menu key, a moment later. */
const ECHO_MS = 500;
/** Held with a button, and then they repeat themselves: no key that does something by itself. */
const MODIFIERS = new Set(['Control', 'Shift', 'Alt', 'Meta']);

interface Press {
  pointer: number;
  x: number;
  y: number;
  /** What was chosen before the press: it may change that. */
  chosen: string[];
  /** A finger's hold, while it may still become one. */
  hold?: ReturnType<typeof setTimeout>;
  /** What the page said to this press's question. */
  taken?: boolean;
}

/** Calls `ask` whenever the menu is asked for. It answers whether the page shows one: only then the browser doesn't. */
export function watchMenu(chart: Chart, ask: (asked: MenuAsked) => boolean, signal: AbortSignal): void {
  const { element } = chart.gantt;
  const first = { capture: true, signal };
  let press: Press | undefined;
  let keyed = Number.NEGATIVE_INFINITY;

  /** None on a heading, which is no task. */
  const taskAt = (event: Event) => {
    const at = event.target as Element;
    const task = at.closest('.b-editor') ? undefined : chart.taskAt(at);
    return task?.heading ? undefined : task;
  };
  const tell = (id: string, among: string[], x: number, y: number) =>
    ask({ id, ids: among.includes(id) ? among.filter((one) => chart.task(one)) : [id], x, y });
  const letGo = () => {
    clearTimeout(press?.hold);
    if (press) press.hold = undefined;
  };
  /** The press is over, and what was chosen before it is no longer what counts. */
  const forget = () => {
    letGo();
    press = undefined;
  };
  signal.addEventListener('abort', letGo);

  element.addEventListener(
    'pointerdown',
    (event) => {
      const second = isTap(event) && press?.hold !== undefined; // another finger: it zooms
      letGo();
      const { pointerId: pointer, clientX: x, clientY: y } = event;
      const now: Press = { pointer, x, y, chosen: chart.selected() };
      press = now;
      const task = isTap(event) && !second ? taskAt(event) : undefined;
      if (!task) return;
      now.hold = setTimeout(() => {
        now.hold = undefined;
        now.taken = tell(task.id, now.chosen, x, y);
      }, HOLD_MS);
    },
    first,
  );
  element.addEventListener(
    'pointermove',
    (event) => {
      if (press?.hold === undefined || event.pointerId !== press.pointer) return;
      if (Math.hypot(event.clientX - press.x, event.clientY - press.y) > STILL_PX) letGo();
    },
    first,
  );
  for (const type of ['pointerup', 'pointercancel'] as const) element.addEventListener(type, letGo, first);

  element.addEventListener(
    'contextmenu',
    (event) => {
      // Bryntum makes one of its own after Shift+F10 and a finger's hold, which ask here by themselves. It stays in the
      // shadow root, unlike a browser's.
      if (!event.composed) return stop(event);
      const pressed = press;
      if (isTap(event) && pressed?.taken !== undefined) {
        if (pressed.taken) stop(event); // the hold has asked already
        return;
      }
      if (!event.pointerType && event.timeStamp - keyed < ECHO_MS) return stop(event);
      const task = taskAt(event);
      if (!task) return;
      letGo();
      const { clientX: x, clientY: y } = event;
      const among = pressed?.chosen ?? chart.selected();
      const taken = tell(task.id, among, x, y);
      if (isTap(event) && pressed) pressed.taken = taken;
      else press = undefined;
      if (taken) stop(event);
    },
    first,
  );
  // The finger that asked goes up over the menu: as a tap it would close it, or open the task.
  for (const type of ['touchend', 'click'] as const) {
    element.addEventListener(
      type,
      (event) => {
        if (type === 'click' && !isTap(event)) return forget();
        if (!press?.taken) return;
        stop(event);
        if (type === 'click') press = undefined;
      },
      { ...first, passive: false },
    );
  }

  element.addEventListener(
    'keydown',
    (event) => {
      if (!MODIFIERS.has(event.key)) forget();
      const asks = event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey);
      if (!asks || chart.editing || chart.focusGoes) return;
      const at = (event.target as Element).closest('.b-gantt-task-wrap, .b-grid-cell');
      const task = at && taskAt(event);
      if (!task) return;
      // At its lower left corner, or as near to it as is in view.
      const [own, seen] = [at.getBoundingClientRect(), element.getBoundingClientRect()];
      const x = Math.min(Math.max(own.left, seen.left), seen.right);
      const y = Math.min(Math.max(own.bottom, seen.top), seen.bottom);
      if (!tell(task.id, chart.selected(), x, y)) return;
      keyed = event.timeStamp;
      stop(event);
    },
    first,
  );
}

function stop(event: Event): void {
  if (event.cancelable) event.preventDefault();
  event.stopImmediatePropagation();
}
