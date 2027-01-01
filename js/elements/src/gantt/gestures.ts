/**
 * What the three gestures of our own share (pulling a bar's start, moving a row, drawing a new task): following the
 * pointer until it's let go. They're for the mouse and the pen; a finger scrolls the chart.
 */

export interface Point {
  x: number;
  y: number;
}

/** What scrolls when the pointer is held at its edge. */
export interface Edges {
  /** What the edges are of. */
  box: () => DOMRect;
  scrollBy: (x: number, y: number) => void;
  /** The directions it scrolls in. */
  along: 'x' | 'y';
}

export interface Follow {
  /** Pixels the pointer moves before it counts as more than a click. */
  threshold?: number;
  edges?: Edges;
  /** It began to move. */
  start?: () => void;
  move: (at: Point) => void;
  drop: () => void;
  /** After it all, however it ended: let go, Escape, or lost. */
  end: (dropped: boolean) => void;
}

const EDGE = 36;
/** Pixels a frame at the very edge. */
const SPEED = 18;

/** Whether `event` may start a gesture of ours: the main button of a mouse or a pen. */
export function starts(event: PointerEvent): boolean {
  return event.button === 0 && event.pointerType !== 'touch' && !event.ctrlKey;
}

/** How far to scroll for a pointer at `at` between `from` and `to`: faster towards the edge, and beyond it. */
export function pull(at: number, from: number, to: number): number {
  const near = Math.min(EDGE, (to - from) / 4);
  if (at < from + near) return -Math.ceil(SPEED * Math.min(1, (from + near - at) / near));
  if (at > to - near) return Math.ceil(SPEED * Math.min(1, (at - to + near) / near));
  return 0;
}

/** Follows the pointer that `down` pressed. Returns what ends it, as Escape does. */
export function follow(down: PointerEvent, options: Follow): () => void {
  const { threshold = 4, edges } = options;
  const view = window;
  let at: Point = { x: down.clientX, y: down.clientY };
  let moving = false;
  let frame: number | undefined;

  const scroll = () => {
    frame = undefined;
    if (!edges || !moving) return;
    const box = edges.box();
    const by = edges.along === 'x' ? pull(at.x, box.left, box.right) : pull(at.y, box.top, box.bottom);
    if (by !== 0) {
      edges.scrollBy(edges.along === 'x' ? by : 0, edges.along === 'y' ? by : 0);
      options.move(at); // the pointer stands still, but not over the same place
    }
    frame = view.requestAnimationFrame(scroll);
  };
  const move = (event: PointerEvent) => {
    if (event.pointerId !== down.pointerId) return;
    // The button was let go where nobody told us: outside the window, or over another page's frame.
    if (event.buttons === 0) return stop(false);
    at = { x: event.clientX, y: event.clientY };
    if (!moving) {
      if (Math.hypot(at.x - down.clientX, at.y - down.clientY) < threshold) return;
      moving = true;
      options.start?.();
      if (edges) frame = view.requestAnimationFrame(scroll);
    }
    options.move(at);
  };
  const up = (event: PointerEvent) => {
    if (event.pointerId === down.pointerId) stop(moving);
  };
  const cancel = () => stop(false);
  const key = (event: KeyboardEvent) => {
    if (event.key !== 'Escape') return;
    if (moving) event.stopPropagation(); // it ends the gesture, not the dialog the chart is in
    stop(false);
  };
  const stop = (dropped: boolean) => {
    view.removeEventListener('pointermove', move, true);
    view.removeEventListener('pointerup', up, true);
    view.removeEventListener('pointercancel', cancel, true);
    view.removeEventListener('blur', cancel);
    view.removeEventListener('keydown', key, true);
    if (frame !== undefined) view.cancelAnimationFrame(frame);
    frame = undefined;
    if (!moving) return;
    moving = false;
    if (dropped) options.drop();
    options.end(dropped);
  };
  view.addEventListener('pointermove', move, true);
  view.addEventListener('pointerup', up, true);
  view.addEventListener('pointercancel', cancel, true);
  view.addEventListener('blur', cancel);
  view.addEventListener('keydown', key, true);
  return cancel;
}
