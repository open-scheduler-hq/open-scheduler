/**
 * The mouse wheel scrolls the page. Over a number field that has the focus, browsers change the number instead, which
 * is easily not seen: such a field gives the focus up, and the browser scrolls.
 */
export function keepNumbersFromTheWheel(page: Document): void {
  page.addEventListener(
    'wheel',
    (event) => {
      const over = event.composedPath()[0]; // in one of our elements, its own field
      if (!(over instanceof HTMLInputElement) || over.type !== 'number') return;
      if ((over.getRootNode() as Document | ShadowRoot).activeElement === over) over.blur();
    },
    { capture: true, passive: true },
  );
}
