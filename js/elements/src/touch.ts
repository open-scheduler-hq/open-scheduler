/**
 * Touch (M5 spec §16.2). A tap on a booking opens it, as a double click does with a mouse: a touch screen gives a tap
 * a `click` whose `pointerType` is `touch` (`watchTaps` sees to it), and no `dblclick`. Holds and drags are Bryntum's
 * own (docs/bryntum.md).
 */
export function isTap(event: Event | undefined): boolean {
  return (event as PointerEvent | undefined)?.pointerType === 'touch';
}

/**
 * Makes a finger's click in the shadow root `root` say so. Chromium's does; in Playwright's WebKit it says `mouse`, and
 * a browser whose clicks are plain mouse events says nothing. So a click that follows a finger's `pointerdown` gets its `pointerType`
 * pinned to it, before Bryntum reads it: one click a touch, and none once the touch became a scroll.
 */
export function watchTaps(root: ShadowRoot): void {
  let touched = false;
  const capture = { capture: true };
  root.addEventListener(
    'pointerdown',
    (event) => {
      touched = isTap(event);
    },
    capture,
  );
  root.addEventListener(
    'pointercancel',
    () => {
      touched = false;
    },
    capture,
  );
  root.addEventListener(
    'click',
    (event) => {
      if (touched && !isTap(event)) Object.defineProperty(event, 'pointerType', { value: 'touch', configurable: true });
      touched = false;
    },
    capture,
  );
}
