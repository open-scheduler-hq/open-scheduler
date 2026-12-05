/**
 * Touch (M5 spec §16.2). A tap on a booking opens it, as a double click does with a mouse: a touch screen gives a tap
 * a `click` whose `pointerType` is `touch`, and no `dblclick`. Holds and drags are Bryntum's own (docs/bryntum.md).
 */
export function isTap(event: Event | undefined): boolean {
  return (event as PointerEvent | undefined)?.pointerType === 'touch';
}
