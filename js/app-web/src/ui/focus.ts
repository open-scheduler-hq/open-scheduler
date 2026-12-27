/** Where the focus goes: the first control of something that appears, and back to what opened it. */

const CONTROLS = 'a[href], button, input, select, textarea, summary, [tabindex], [contenteditable="true"]';

/** The first control in `root` that Tab would reach, or null. */
export function firstControl(root: Element): HTMLElement | null {
  for (const control of root.querySelectorAll<HTMLElement>(CONTROLS)) {
    // A picker's parts stand in one that takes the focus while none of them has it, but no typing.
    if (control.matches(':disabled, [type="hidden"], [tabindex^="-"], [contenteditable="false"]')) continue;
    if (control.closest('[hidden], [aria-hidden="true"]')) continue;
    return control;
  }
  return null;
}

/** The control pressed last. A browser that gives a clicked button no focus (Safari) can't say otherwise. */
let pressed: HTMLElement | null = null;

if (typeof document !== 'undefined') {
  document.addEventListener(
    'pointerdown',
    (event) => {
      const target = event.target instanceof Element ? event.target : null;
      pressed = target?.closest<HTMLElement>(CONTROLS) ?? null;
    },
    true,
  );
  document.addEventListener(
    'keydown',
    () => {
      pressed = null;
    },
    true,
  );
}

/** What has the focus: a bar of a calendar, or a field of the booking form, inside its element, which can't take it. */
export function focusedNow(): HTMLElement | null {
  let active = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  for (let inner = active?.shadowRoot?.activeElement; inner instanceof HTMLElement; ) {
    active = inner;
    inner = inner.shadowRoot?.activeElement;
  }
  return active;
}

/** What opens something now: the element with the focus, or the button pressed where the click gave it none. */
export function openerNow(): HTMLElement | null {
  const active = focusedNow();
  if (pressed?.isConnected && pressed !== active && (!active || active.contains(pressed))) return pressed;
  return active === document.body ? null : active;
}
