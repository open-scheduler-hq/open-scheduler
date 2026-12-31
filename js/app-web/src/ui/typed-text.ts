/**
 * Text that goes into a field stays there. Safari can let an answer wait until the page next runs a script: what waits
 * for it runs as soon as the first listener is done. Were that a listener of `input`, the text would be in the field
 * already and React not know of it yet: drawing the answer, it would write the field's old value back, and the text
 * would be lost. So the page listens to `beforeinput` too, and what waits is drawn before the text goes in.
 */
export function keepTypedText(page: Document): void {
  page.addEventListener('beforeinput', () => {}, { capture: true, passive: true });
}
